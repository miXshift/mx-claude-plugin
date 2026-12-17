/**
 * On-demand SP-API reports for the portfolio dashboard: suppressed listings
 * (GET_MERCHANTS_LISTINGS_FYP_REPORT) and account health
 * (GET_V2_SELLER_PERFORMANCE_REPORT), one of each per seller account per run.
 *
 * Resumable by design: chat surfaces cap a shell call at about 45 s, so
 * `advanceReports` does what fits in its time budget and returns; the caller
 * saves the jobs and calls again. Rules:
 *  - a start that Amazon throttled is never re-sent in the same run (D-391):
 *    the job fails and the account keeps its last good reading;
 *  - `paced` (MixShift held the call back) waits for retryAfterMs, then retries;
 *  - at most `maxInFlight` reports are open at once.
 * Run these outside the account's SP-API cron window so they do not compete
 * for the seller's request quota (plans/portfolio-dashboard-skill-2026-12-17.md).
 */

import type { HealthReading, SuppressedRow } from './rules.js';
import type {
  GetReportDocumentResult,
  PollReportResult,
  ReportFailure,
  StartReportInput,
  StartReportResult,
} from '../amazon/reports.js';

export type ReportKind = 'suppressed' | 'health';

export const REPORT_TYPES: Record<ReportKind, string> = {
  suppressed: 'GET_MERCHANTS_LISTINGS_FYP_REPORT',
  health: 'GET_V2_SELLER_PERFORMANCE_REPORT',
};

export interface ReportJob {
  seller_id: number;
  kind: ReportKind;
  status: 'pending' | 'started' | 'done' | 'failed';
  run_id?: string;
  started_at?: string;
  finished_at?: string;
  /** ISO time before which a paced start must not be retried. */
  retry_after?: string;
  error_kind?: string;
  error?: string;
  suppressed?: SuppressedRow[];
  health?: HealthReading;
}

export interface ReportDeps {
  startReport(input: StartReportInput): Promise<StartReportResult | ReportFailure>;
  pollReport(runId: string): Promise<PollReportResult | ReportFailure>;
  getReportDocument(runId: string): Promise<GetReportDocumentResult | ReportFailure>;
  now(): number;
  sleep(ms: number): Promise<void>;
}

export interface AdvanceOptions {
  budgetMs: number;
  /** Absolute epoch ms after which open jobs are given up for this run. */
  deadlineMs: number;
  maxInFlight?: number;
  pollIntervalMs?: number;
}

const isFailure = (x: { ok: boolean }): x is ReportFailure => x.ok === false;

/** Advance every job as far as the budget allows. Mutates and returns `jobs`. */
export async function advanceReports(
  jobs: ReportJob[],
  deps: ReportDeps,
  opts: AdvanceOptions,
): Promise<ReportJob[]> {
  const started = deps.now();
  const maxInFlight = opts.maxInFlight ?? 4;
  const pollEvery = opts.pollIntervalMs ?? 5_000;
  const timeLeft = (): number => opts.budgetMs - (deps.now() - started);

  const fail = (j: ReportJob, kind: string, message: string): void => {
    j.status = 'failed';
    j.error_kind = kind;
    j.error = message;
    j.finished_at = new Date(deps.now()).toISOString();
  };

  while (timeLeft() > 0) {
    if (deps.now() >= opts.deadlineMs) {
      for (const j of jobs) if (j.status === 'pending' || j.status === 'started') fail(j, 'timed_out', 'The report did not finish in time for this run.');
      break;
    }

    // 1. Poll open reports; fetch and parse the ready ones.
    for (const j of jobs) {
      if (timeLeft() <= 0) break;
      if (j.status !== 'started' || !j.run_id) continue;
      const p = await deps.pollReport(j.run_id);
      if (isFailure(p)) {
        if (p.kind === 'throttled' || p.kind === 'paced' || p.kind === 'host_unreachable') continue; // a poll is safe to repeat
        fail(j, p.kind, p.friendly);
        continue;
      }
      if (!p.ready) {
        if (p.status === 'FATAL' || p.status === 'CANCELLED') fail(j, 'report_fatal', `Amazon returned ${p.status} for this report.`);
        continue;
      }
      const doc = await deps.getReportDocument(j.run_id);
      if (isFailure(doc)) {
        if (doc.kind === 'throttled' || doc.kind === 'host_unreachable') continue;
        fail(j, doc.kind, doc.friendly);
        continue;
      }
      if (!doc.ready || typeof doc.document !== 'string') continue;
      try {
        const checkedAt = new Date(deps.now()).toISOString();
        if (j.kind === 'suppressed') j.suppressed = parseSuppressedTsv(doc.document);
        else j.health = parseSellerPerformance(doc.document, checkedAt);
        j.status = 'done';
        j.finished_at = checkedAt;
      } catch (err) {
        fail(j, 'parse_error', err instanceof Error ? err.message : String(err));
      }
    }

    // 2. Start pending reports, up to the in-flight cap.
    let inFlight = jobs.filter((j) => j.status === 'started').length;
    for (const j of jobs) {
      if (timeLeft() <= 0 || inFlight >= maxInFlight) break;
      if (j.status !== 'pending') continue;
      if (j.retry_after && Date.parse(j.retry_after) > deps.now()) continue;
      const r = await deps.startReport({ legacySellerId: j.seller_id, reportType: REPORT_TYPES[j.kind] } as StartReportInput);
      if (isFailure(r)) {
        if (r.kind === 'paced') {
          j.retry_after = new Date(deps.now() + (r.retryAfterMs ?? 30_000)).toISOString();
          continue;
        }
        // throttled: never re-send a start Amazon refused (D-391).
        fail(j, r.kind, r.friendly);
        continue;
      }
      j.status = 'started';
      j.run_id = r.runId;
      j.started_at = new Date(deps.now()).toISOString();
      inFlight++;
    }

    if (jobs.every((j) => j.status === 'done' || j.status === 'failed')) break;
    const wait = Math.min(pollEvery, timeLeft());
    if (wait <= 0) break;
    await deps.sleep(wait);
  }
  return jobs;
}

export function reportsComplete(jobs: ReportJob[]): boolean {
  return jobs.every((j) => j.status === 'done' || j.status === 'failed');
}

// ---------------------------------------------------------------------------
// Parsers
// ---------------------------------------------------------------------------

function norm(h: string): string {
  return h.trim().toLowerCase().replace(/[\s_]+/g, '-');
}

/**
 * Suppressed Listings (Fix Your Products) TSV. Column names vary by
 * marketplace and report version, so columns are found by name: the SKU
 * (`sku` / `seller-sku`), the ASIN, and the reason (`reason`, `issue-description`
 * or `alert-name`). When a status column exists, only suppressed rows count.
 */
export function parseSuppressedTsv(tsv: string): SuppressedRow[] {
  const lines = tsv.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim() !== '');
  if (lines.length === 0) return [];
  const header = lines[0]!.split('\t').map(norm);
  const find = (...names: string[]): number => header.findIndex((h) => names.includes(h));
  const iSku = find('sku', 'seller-sku', 'merchant-sku');
  const iAsin = find('asin', 'asin1');
  const iReason = find('reason', 'issue-description', 'alert-name', 'suppression-reason', 'issue');
  const iStatus = find('status', 'listing-status');
  if (iSku < 0) throw new Error('Suppressed listings report has no SKU column.');
  const out: SuppressedRow[] = [];
  for (const line of lines.slice(1)) {
    const c = line.split('\t');
    if (iStatus >= 0 && c[iStatus] !== undefined && !/suppress|inactive|incomplete/i.test(c[iStatus]!)) continue;
    const sku = (c[iSku] ?? '').trim();
    if (!sku) continue;
    out.push({
      sku,
      asin: iAsin >= 0 && c[iAsin] ? c[iAsin]!.trim().toUpperCase() : null,
      reason: iReason >= 0 ? (c[iReason] ?? '').trim().slice(0, 300) : '',
    });
  }
  return out;
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

function pct(rate: unknown): string | null {
  const n = typeof rate === 'number' ? rate : Number(rate);
  if (!Number.isFinite(n)) return null;
  return `${Math.round((n <= 1 ? n * 100 : n) * 100) / 100}%`;
}

/**
 * Seller Performance v2 (JSON, current-state snapshot). Reads the account
 * health rating and the account standing defensively: fields Amazon omits are
 * skipped, and an unrecognized rating reads UNKNOWN (no alert), never GOOD.
 */
export function parseSellerPerformance(json: string, checkedAt: string): HealthReading {
  const root = obj(JSON.parse(json));
  if (!root) throw new Error('Seller performance report is not a JSON object.');

  let standing: string | null = null;
  for (const s of arr(root.accountStatuses)) {
    const st = String(obj(s)?.status ?? '').toUpperCase();
    if (st && st !== 'NORMAL') standing = st.replace(/_/g, ' ').toLowerCase();
  }

  const metrics = arr(root.performanceMetrics).map(obj).filter((m): m is Json => m !== null);
  const m = metrics.find((x) => obj(x.accountHealthRating)) ?? metrics[0] ?? null;
  const ahr = obj(m?.accountHealthRating);
  const raw = String(ahr?.ahrStatus ?? '').toUpperCase();
  const status: HealthReading['status'] =
    raw === 'GREAT' || raw === 'GOOD' ? 'GOOD'
      : raw === 'FAIR' ? 'FAIR'
        : raw === 'AT_RISK' ? 'AT_RISK'
          : raw === 'CRITICAL' || raw === 'BAD' ? 'CRITICAL'
            : 'UNKNOWN';

  const parts: string[] = [];
  if (raw) parts.push(`Account health rating ${raw.replace(/_/g, ' ').toLowerCase()}${ahr?.ahrScore !== undefined ? ` (score ${String(ahr.ahrScore)})` : ''}.`);
  const odr = obj(m?.orderDefectRate);
  const odrRate = pct(obj(odr?.afn)?.rate ?? obj(odr?.mfn)?.rate ?? odr?.rate);
  if (odrRate) parts.push(`Order defect rate ${odrRate}.`);
  const lsr = pct(obj(m?.lateShipmentRate)?.rate);
  if (lsr) parts.push(`Late shipment rate ${lsr}.`);
  if (standing) parts.push(`Account standing: ${standing}.`);
  if (!parts.length) parts.push('Amazon returned no account health rating for this account.');

  return { status, standing_issue: standing, summary: parts.join(' '), checked_at: checkedAt };
}
