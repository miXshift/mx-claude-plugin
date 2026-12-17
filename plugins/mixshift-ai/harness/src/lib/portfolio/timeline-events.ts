/**
 * Stock-out and suppressed-listing events on the brand timeline, written by
 * the portfolio dashboard (Sam's go 2026-12-17) so the health check, the
 * monthly report, forecasting and next year's recap see "out of stock Dec
 * 12-15" without anyone logging it. Guardrails (brand context and timeline
 * audit, 2026-12-17):
 *
 *  1. ONE event per stock-out (or suppression), as a range: the stake is
 *     posted when it starts, and closed with an end date through
 *     `corroborate` (the documented way to close a range) when it ends.
 *  2. A fixed key per transition:
 *     `<brand>:<seller>:<marketplace>:<asin>:<kind>:<start>`, so no run or
 *     second producer posts it twice.
 *  3. Evidence naming the data snapshot and the skill (and that the start is
 *     the first day the dashboard saw it).
 *  4. Top sellers only, fresh data only; a close needs two readings in a row
 *     (so stock flapping between 0 and a few units does not post a new event
 *     each time). Data outages and account health stay off the timeline.
 *
 * Three steps: `planTransitions` (pure) decides opens, closes and track
 * updates; `stageTransitions` (pure) applies them to the saved tracks, which
 * the caller writes to history BEFORE posting (a killed run retries the same
 * key instead of opening a new one); `flushTransitions` posts within a
 * deadline and a cap, never throws, and gives up on a post that cannot
 * succeed (missing scope, bad request) or failed three times.
 */

import type {
  CorroborateEventInput,
  CorroborateEventResult,
  PostTimelineEventInput,
  PostTimelineEventResult,
} from '../timeline/types.js';
import type { SuppressedRow } from './rules.js';

export type TrackKind = 'stockout' | 'suppressed';

export interface StakeTrack {
  key: string;
  kind: TrackKind;
  brand_slug: string;
  seller_id: number;
  account_name: string;
  marketplace: string;
  asin: string;
  /** YYYY-MM-DD the dashboard first saw the condition. */
  start: string;
  /** YYYY-MM-DD the condition was gone (two readings in a row); set when the close is due. */
  end: string | null;
  /** First reading the condition was gone; a later second reading confirms the close. */
  back_since?: string | null;
  /** The opening stake is on the timeline, with this id. */
  posted: boolean;
  event_id?: string | null;
  /** Failed post or close attempts; the track gives up at MAX_ATTEMPTS or on a failure that cannot succeed. */
  attempts: number;
  gave_up?: boolean;
  /** Short reason for a suppression (from the report), for the event text. */
  reason?: string;
}

export interface TransitionInput {
  brand_slug: string;
  seller_id: number;
  account_name: string;
  marketplace: string;
  /** Top sellers by the account's own rules (ignored ASINs already removed). */
  top_asins: string[];
  /** Latest FBA snapshot (all ASINs), only when it is fresh. */
  inventory: { snap: string; byAsin: ReadonlyMap<string, number> } | null;
  /** Latest suppressed-listings reading, only when it is fresh. */
  suppressed: { rows: SuppressedRow[]; checked_at: string } | null;
}

export const MAX_ATTEMPTS = 3;
const NOT_RETRYABLE = new Set(['insufficient_scope', 'bad_params', 'reserved_kind', 'too_large', 'not_found']);

export function trackKey(brand: string, seller: number, marketplace: string, asin: string, kind: TrackKind, start: string): string {
  return `${brand}:${seller}:${marketplace}:${asin}:${kind}:${start}`;
}

export interface Plan {
  opens: StakeTrack[];
  /** Tracks whose close is now due (end set). */
  closes: StakeTrack[];
  /** Tracks with a changed back_since (first "gone" reading, or a flap cancelled). */
  updates: StakeTrack[];
}

export function planTransitions(open: Readonly<Record<string, StakeTrack>>, inputs: TransitionInput[]): Plan {
  const plan: Plan = { opens: [], closes: [], updates: [] };
  const live = Object.values(open).filter((t) => t.end === null);
  const openFor = (seller: number, asin: string, kind: TrackKind): StakeTrack | undefined =>
    live.find((t) => t.seller_id === seller && t.asin === asin && t.kind === kind);

  // A condition is still there, or gone on this reading (two readings in a row close it).
  const observe = (t: StakeTrack, present: boolean, day: string): void => {
    if (present) {
      if (t.back_since) plan.updates.push({ ...t, back_since: null });
      return;
    }
    if (!t.back_since) plan.updates.push({ ...t, back_since: day });
    else if (t.back_since !== day) plan.closes.push({ ...t, end: t.back_since });
  };

  for (const inp of inputs) {
    const base = { brand_slug: inp.brand_slug, seller_id: inp.seller_id, account_name: inp.account_name, marketplace: inp.marketplace };

    if (inp.inventory) {
      const { snap, byAsin } = inp.inventory;
      for (const asin of inp.top_asins) {
        if (byAsin.get(asin) === 0 && !openFor(inp.seller_id, asin, 'stockout')) {
          plan.opens.push({ ...base, key: trackKey(inp.brand_slug, inp.seller_id, inp.marketplace, asin, 'stockout', snap), kind: 'stockout', asin, start: snap, end: null, posted: false, attempts: 0 });
        }
      }
      for (const t of live) {
        if (t.kind !== 'stockout' || t.seller_id !== inp.seller_id) continue;
        const units = byAsin.get(t.asin);
        if (units === undefined) continue; // not in this snapshot: no reading either way
        observe(t, units === 0, snap);
      }
    }

    if (inp.suppressed) {
      const day = inp.suppressed.checked_at.slice(0, 10);
      const now = new Map<string, SuppressedRow>();
      for (const r of inp.suppressed.rows) if (r.asin) now.set(r.asin.toUpperCase(), r);
      for (const asin of inp.top_asins) {
        const row = now.get(asin);
        if (row && !openFor(inp.seller_id, asin, 'suppressed')) {
          plan.opens.push({ ...base, key: trackKey(inp.brand_slug, inp.seller_id, inp.marketplace, asin, 'suppressed', day), kind: 'suppressed', asin, start: day, end: null, posted: false, attempts: 0, reason: row.reason.slice(0, 160) });
        }
      }
      for (const t of live) {
        if (t.kind !== 'suppressed' || t.seller_id !== inp.seller_id) continue;
        observe(t, now.has(t.asin), day);
      }
    }
  }
  return plan;
}

/** Apply a plan to the saved tracks. The caller writes the result to history before posting. */
export function stageTransitions(open: Readonly<Record<string, StakeTrack>>, plan: Plan): Record<string, StakeTrack> {
  const next: Record<string, StakeTrack> = { ...open };
  for (const t of plan.updates) next[t.key] = t;
  for (const t of plan.closes) next[t.key] = t;
  for (const t of plan.opens) next[t.key] = t;
  return next;
}

export function eventFor(t: StakeTrack, runId: string): PostTimelineEventInput {
  const where = `${t.account_name} ${t.marketplace}`.trim();
  const stock = t.kind === 'stockout';
  return {
    brand_slug: t.brand_slug,
    family: 'structural',
    kind: stock ? 'structural.stockout' : 'structural.listing_suppressed',
    category: stock ? 'stockout' : 'other',
    source: 'system',
    ts: `${t.start}T00:00:00Z`,
    ...(t.end ? { end_ts: `${t.end}T00:00:00Z` } : {}),
    affects: [`asin:${t.asin}`, `marketplace:${t.marketplace}`],
    tags: stock ? ['portfolio-dashboard'] : ['portfolio-dashboard', 'suppressed-listing'],
    interpretation: stock
      ? `${t.asin}, one of the account's top sellers, was out of stock in FBA at ${where}.`
      : `${t.asin}, one of the account's top sellers, was suppressed at ${where}${t.reason ? `: ${t.reason}` : ''}.`,
    evidence: {
      skill: 'mx-portfolio-dashboard',
      data: stock ? 'FBA inventory snapshot (fulfillable units)' : 'Amazon suppressed listings report',
      start_is: 'the first day the dashboard saw it (it may have started earlier)',
      snapshot_start: t.start,
      seller_id: t.seller_id,
      run_id: runId,
    },
    skill_id: 'mx-portfolio-dashboard',
    idempotency_key: t.key,
  };
}

function closeFor(t: StakeTrack, runId: string): CorroborateEventInput {
  return {
    end_ts: `${t.end}T00:00:00Z`,
    note: t.kind === 'stockout' ? 'Back in stock (portfolio dashboard).' : 'No longer suppressed (portfolio dashboard).',
    evidence: { skill: 'mx-portfolio-dashboard', snapshot_end: t.end, run_id: runId },
  };
}

export interface FlushDeps {
  post(input: PostTimelineEventInput): Promise<PostTimelineEventResult>;
  corroborate(eventId: string, input: CorroborateEventInput): Promise<CorroborateEventResult>;
  now(): number;
}

export interface FlushOutcome {
  open: Record<string, StakeTrack>;
  posted: number;
  failed: number;
  /** Work left for the next run (deadline, cap, or the host unreachable). */
  stopped: boolean;
}

/**
 * Post the staged work: closes first, then opens (new ones and earlier
 * failures). Stops at the deadline, the cap, or the first unreachable host;
 * what is left stays for the next run.
 */
export async function flushTransitions(
  staged: Readonly<Record<string, StakeTrack>>,
  deps: FlushDeps,
  runId: string,
  opts: { deadlineMs: number; maxCalls: number },
): Promise<FlushOutcome> {
  const next: Record<string, StakeTrack> = { ...staged };
  let posted = 0;
  let failed = 0;
  let calls = 0;
  let stopped = false;

  const canCall = (): boolean => {
    if (deps.now() >= opts.deadlineMs || calls >= opts.maxCalls) {
      stopped = true;
      return false;
    }
    calls++;
    return true;
  };
  const failKind = (r: { ok: boolean } | null): string => (r && !r.ok ? String((r as { kind?: string }).kind ?? 'unknown') : 'thrown');
  const miss = (t: StakeTrack, kind: string, dropWhenGivenUp: boolean): void => {
    failed++;
    const attempts = (t.attempts ?? 0) + 1;
    const giveUp = NOT_RETRYABLE.has(kind) || attempts >= MAX_ATTEMPTS;
    if (giveUp && dropWhenGivenUp) delete next[t.key];
    else next[t.key] = { ...t, attempts, gave_up: giveUp || t.gave_up };
    if (kind === 'host_unreachable') stopped = true;
  };
  const tryPost = async (input: PostTimelineEventInput): Promise<PostTimelineEventResult | null> => {
    try {
      return await deps.post(input);
    } catch {
      return null;
    }
  };
  const tryClose = async (id: string, input: CorroborateEventInput): Promise<CorroborateEventResult | null> => {
    try {
      return await deps.corroborate(id, input);
    } catch {
      return null;
    }
  };

  const tracks = Object.values(staged);
  const closes = tracks.filter((t) => t.end !== null);
  const opens = tracks.filter((t) => t.end === null && !t.posted && !t.gave_up);

  for (const t of closes) {
    if (stopped) break;
    if (!t.posted) {
      // Never on the timeline: post the whole range once, or drop it if that already failed for good.
      if (t.gave_up) {
        delete next[t.key];
        continue;
      }
      if (!canCall()) break;
      const r = await tryPost(eventFor(t, runId));
      if (r && r.ok && r.duplicate) {
        // The open had landed (an earlier post timed out after the server stored it): the key returns
        // that row unchanged, so close it with the end date instead.
        if (!canCall()) {
          next[t.key] = { ...t, posted: true, event_id: r.id };
          break;
        }
        const c = await tryClose(r.id, closeFor(t, runId));
        if (c && c.ok) {
          delete next[t.key];
          posted++;
        } else miss({ ...t, posted: true, event_id: r.id }, failKind(c), true);
      } else if (r && r.ok) {
        delete next[t.key];
        posted++;
      } else miss(t, failKind(r), true);
      continue;
    }
    let id = t.event_id ?? null;
    if (!id) {
      // Posted by an older run without its id: the same key answers with the existing event's id.
      if (!canCall()) break;
      const r = await tryPost(eventFor({ ...t, end: null }, runId));
      if (!r || !r.ok) {
        miss(t, failKind(r), true);
        continue;
      }
      id = r.id;
    }
    if (!canCall()) break;
    const c = await tryClose(id, closeFor(t, runId));
    if (c && c.ok) {
      delete next[t.key];
      posted++;
    } else miss({ ...t, event_id: id }, failKind(c), true);
  }

  for (const t of opens) {
    if (stopped || !canCall()) break;
    const r = await tryPost(eventFor(t, runId));
    if (r && r.ok) {
      next[t.key] = { ...t, posted: true, event_id: r.id, attempts: 0 };
      posted++;
    } else miss(t, failKind(r), false);
  }
  return { open: next, posted, failed, stopped };
}
