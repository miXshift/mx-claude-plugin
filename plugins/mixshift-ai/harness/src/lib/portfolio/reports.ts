/**
 * On-demand SP-API reports for the portfolio dashboard: suppressed listings
 * (GET_MERCHANTS_LISTINGS_FYP_REPORT) and account health
 * (GET_V2_SELLER_PERFORMANCE_REPORT), one of each per seller account per run.
 *
 * Resumable by design: chat surfaces cap a shell call at about 45 s, so
 * `advanceReports` does what fits in its time budget and returns, and the
 * caller saves the jobs after every change (`onProgress`). Rules:
 *  - a start that Amazon throttled, or that failed without a clear answer, is
 *    never re-sent in the same run (D-391); the seller's other report waits for
 *    the next run too, since Amazon limits report creation per account;
 *  - `paced` (MixShift held the call back) waits for retryAfterMs, then retries;
 *  - a poll or download that fails is safe to repeat;
 *  - at most `maxInFlight` reports are open at once.
 * Schedule runs outside the account's own daily data pull so these do not
 * compete for the seller's request quota.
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
  /** Amazon marketplace id of the account, used to read its own health entry. */
  marketplace_id?: string | null;
  /** `starting` is saved BEFORE a start is sent; one still `starting` on resume was cut off mid-send. */
  status: 'pending' | 'starting' | 'started' | 'done' | 'failed';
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
  /** Called after every job change so a killed process loses nothing. */
  onProgress?: () => Promise<void>;
}

const isFailure = (x: { ok: boolean }): x is ReportFailure => x.ok === false;
const RETRYABLE = new Set(['throttled', 'paced', 'host_unreachable']);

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
  const save = async (): Promise<void> => {
    if (opts.onProgress) await opts.onProgress();
  };
  const open = (j: ReportJob): boolean => j.status === 'pending' || j.status === 'started';

  const fail = (j: ReportJob, kind: string, message: string): void => {
    j.status = 'failed';
    j.error_kind = kind;
    j.error = message;
    j.finished_at = new Date(deps.now()).toISOString();
  };
  const finishSuppressedEmpty = (j: ReportJob): void => {
    // Amazon cancels a suppressed-listings report that has no rows: nothing is suppressed.
    j.status = 'done';
    j.suppressed = [];
    j.finished_at = new Date(deps.now()).toISOString();
  };

  // A start cut off mid-send (process killed): Amazon may have it. Never re-send (D-391).
  let cut = false;
  for (const j of jobs) {
    if (j.status === 'starting') {
      fail(j, 'start_unclear', 'The previous call stopped while sending this report; it waits for the next run.');
      cut = true;
    }
  }
  if (cut) await save();

  if (deps.now() >= opts.deadlineMs) {
    let changed = false;
    for (const j of jobs) if (open(j)) { fail(j, 'timed_out', 'The report did not finish in time for this run.'); changed = true; }
    if (changed) await save();
    return jobs;
  }

  while (timeLeft() > 0) {
    if (deps.now() >= opts.deadlineMs) {
      for (const j of jobs) if (open(j)) fail(j, 'timed_out', 'The report did not finish in time for this run.');
      await save();
      break;
    }

    // 1. Poll open reports; fetch and parse the ready ones.
    for (const j of jobs) {
      if (timeLeft() <= 0) break;
      if (j.status !== 'started' || !j.run_id) continue;
      let p: PollReportResult | ReportFailure;
      try {
        p = await deps.pollReport(j.run_id);
      } catch {
        continue; // a poll is safe to repeat
      }
      if (isFailure(p)) {
        if (RETRYABLE.has(p.kind)) continue;
        if (j.kind === 'suppressed' && p.kind === 'report_fatal' && p.status === 'CANCELLED') finishSuppressedEmpty(j);
        else fail(j, p.kind, p.friendly);
        await save();
        continue;
      }
      if (!p.ready) {
        if (p.status === 'CANCELLED' && j.kind === 'suppressed') {
          finishSuppressedEmpty(j);
          await save();
        } else if (p.status === 'FATAL' || p.status === 'CANCELLED') {
          fail(j, 'report_fatal', `Amazon returned ${p.status} for this report.`);
          await save();
        }
        continue;
      }
      let doc: GetReportDocumentResult | ReportFailure;
      try {
        doc = await deps.getReportDocument(j.run_id);
      } catch {
        continue; // a download is safe to repeat
      }
      if (isFailure(doc)) {
        if (RETRYABLE.has(doc.kind)) continue;
        fail(j, doc.kind, doc.friendly);
        await save();
        continue;
      }
      if (!doc.ready || typeof doc.document !== 'string') continue;
      try {
        const checkedAt = new Date(deps.now()).toISOString();
        if (j.kind === 'suppressed') j.suppressed = parseSuppressedTsv(doc.document);
        else j.health = parseSellerPerformance(doc.document, checkedAt, j.marketplace_id ?? null);
        j.status = 'done';
        j.finished_at = checkedAt;
      } catch (err) {
        fail(j, 'parse_error', err instanceof Error ? err.message : String(err));
      }
      await save();
    }

    // 2. Start pending reports, up to the in-flight cap.
    let inFlight = jobs.filter((j) => j.status === 'started').length;
    for (const j of jobs) {
      if (timeLeft() <= 0 || inFlight >= maxInFlight) break;
      if (j.status !== 'pending') continue;
      if (j.retry_after && Date.parse(j.retry_after) > deps.now()) continue;
      let r: StartReportResult | ReportFailure;
      j.status = 'starting';
      await save();
      try {
        r = await deps.startReport({ legacySellerId: j.seller_id, reportType: REPORT_TYPES[j.kind] } as StartReportInput);
      } catch (err) {
        // No clear answer: Amazon may have received it. Never re-send (D-391).
        fail(j, 'start_error', err instanceof Error ? err.message : String(err));
        await save();
        continue;
      }
      if (isFailure(r)) {
        if (r.kind === 'paced') {
          // MixShift held it back before sending: nothing reached Amazon, so it may be sent later.
          j.status = 'pending';
          j.retry_after = new Date(deps.now() + (r.retryAfterMs ?? 30_000)).toISOString();
          await save();
          continue;
        }
        fail(j, r.kind, r.friendly);
        if (r.kind === 'throttled') {
          // Amazon limits report creation per account: the seller's other report waits too.
          for (const other of jobs) {
            if (other !== j && other.seller_id === j.seller_id && other.status === 'pending') {
              fail(other, 'deferred_after_throttle', 'Amazon was rate limiting this account; this report waits for the next run.');
            }
          }
        }
        await save();
        continue;
      }
      j.status = 'started';
      j.run_id = r.runId;
      j.started_at = new Date(deps.now()).toISOString();
      inFlight++;
      await save();
    }

    if (!jobs.some(open)) break;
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
// Marketplace ids (the seller performance report covers a whole region)
// ---------------------------------------------------------------------------

const MARKETPLACE_IDS: Record<string, string> = {
  US: 'ATVPDKIKX0DER', 'UNITED STATES': 'ATVPDKIKX0DER', CA: 'A2EUQ1WTGCTBG2', CANADA: 'A2EUQ1WTGCTBG2',
  MX: 'A1AM78C64UM0Y8', MEXICO: 'A1AM78C64UM0Y8', BR: 'A2Q3Y263D00KWC', BRAZIL: 'A2Q3Y263D00KWC',
  UK: 'A1F83G8C2ARO7P', GB: 'A1F83G8C2ARO7P', 'UNITED KINGDOM': 'A1F83G8C2ARO7P', DE: 'A1PA6795UKMFR9', GERMANY: 'A1PA6795UKMFR9',
  FR: 'A13V1IB3VIYZZH', FRANCE: 'A13V1IB3VIYZZH', IT: 'APJ6JRA9NG5V4', ITALY: 'APJ6JRA9NG5V4', ES: 'A1RKKUPIHCS9HS', SPAIN: 'A1RKKUPIHCS9HS',
  NL: 'A1805IZSGTT6HS', NETHERLANDS: 'A1805IZSGTT6HS', SE: 'A2NODRKZP88ZB9', SWEDEN: 'A2NODRKZP88ZB9', PL: 'A1C3SOZRARQ6R3', POLAND: 'A1C3SOZRARQ6R3',
  TR: 'A33AVAJ2PDY3EV', TURKEY: 'A33AVAJ2PDY3EV', BE: 'AMEN7PMS3EDWL', BELGIUM: 'AMEN7PMS3EDWL', IE: 'A28R8C7NBKEWEA', IRELAND: 'A28R8C7NBKEWEA',
  AU: 'A39IBJ37TRP1C6', AUSTRALIA: 'A39IBJ37TRP1C6', JP: 'A1VC38T7YXB528', JAPAN: 'A1VC38T7YXB528', SG: 'A19VAU5U5O7RUS', SINGAPORE: 'A19VAU5U5O7RUS',
  AE: 'A2VIGQ35RCS4UG', 'UNITED ARAB EMIRATES': 'A2VIGQ35RCS4UG', SA: 'A17E79C6D8DWNP', 'SAUDI ARABIA': 'A17E79C6D8DWNP', IN: 'A21TJRUUN4KGV', INDIA: 'A21TJRUUN4KGV',
};

export const marketplaceIdFor = (marketplace: string): string | null => MARKETPLACE_IDS[marketplace.trim().toUpperCase()] ?? null;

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
 * Seller Performance v2 (JSON, current-state snapshot for the account's whole
 * region). Reads the entries for `marketplaceId` when it is known and present,
 * else the first entry. Fields Amazon omits are skipped, and an unrecognized
 * rating reads UNKNOWN (no alert), never GOOD.
 */
export function parseSellerPerformance(json: string, checkedAt: string, marketplaceId: string | null = null): HealthReading {
  const root = obj(JSON.parse(json));
  if (!root) throw new Error('Seller performance report is not a JSON object.');
  const mine = (x: Json | null): boolean => marketplaceId === null || !x || x.marketplaceId === undefined || x.marketplaceId === marketplaceId;

  let standing: string | null = null;
  const statuses = arr(root.accountStatuses).map(obj).filter((s): s is Json => s !== null);
  const ownStatuses = statuses.some((s) => s.marketplaceId === marketplaceId) ? statuses.filter((s) => s.marketplaceId === marketplaceId) : statuses.filter(mine);
  for (const s of ownStatuses) {
    const st = String(s.status ?? '').toUpperCase();
    if (st && st !== 'NORMAL') standing = st.replace(/_/g, ' ').toLowerCase();
  }

  const metrics = arr(root.performanceMetrics).map(obj).filter((m): m is Json => m !== null);
  const exact = metrics.filter((x) => marketplaceId !== null && x.marketplaceId === marketplaceId);
  const pool = exact.length ? exact : metrics;
  const m = pool.find((x) => obj(x.accountHealthRating)) ?? pool[0] ?? null;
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
