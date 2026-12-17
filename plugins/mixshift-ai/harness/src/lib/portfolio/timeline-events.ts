/**
 * Stock-out and suppressed-listing events on the brand timeline, written by
 * the portfolio dashboard (Sam's go 2026-12-17) so the health check, the
 * monthly report, forecasting and next year's recap see "out of stock Dec
 * 12-15" without anyone logging it. Guardrails (brand context and timeline
 * audit, 2026-12-17):
 *
 *  1. ONE event per stock-out (or suppression), as a range: posted when it
 *     starts, then re-posted with the same key and an end date when it ends
 *     (the gateway updates a re-posted stake in place). On a gateway that
 *     answers `duplicate` without updating, a second "ended" event closes it.
 *  2. A fixed key per transition: `<brand>:<marketplace>:<asin>:stockout:<start>`
 *     (marketplace included: the same ASIN sells in several), so no producer
 *     can post the same stock-out twice.
 *  3. Evidence naming the data snapshot and the skill.
 *  4. Top sellers only, and only from fresh data; data outages and account
 *     health stay off the timeline.
 *
 * `planTransitions` is pure; `postTransitions` does the writes and never
 * throws (a failed post is retried on the next run).
 */

import type { PostTimelineEventInput, PostTimelineEventResult } from '../timeline/types.js';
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
  /** YYYY-MM-DD the condition was first seen. */
  start: string;
  /** YYYY-MM-DD it was first seen gone; set when the close is planned. */
  end: string | null;
  /** The opening event is on the timeline. */
  posted: boolean;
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

export function trackKey(brand: string, marketplace: string, asin: string, kind: TrackKind, start: string): string {
  return `${brand}:${marketplace}:${asin}:${kind}:${start}`;
}

/**
 * Open a track for each new condition on a top seller; close each open track
 * whose condition is gone. Returns the tracks to post (opens and closes) and
 * the full next set of open tracks (closed ones leave once their close posts).
 */
export function planTransitions(
  open: Readonly<Record<string, StakeTrack>>,
  inputs: TransitionInput[],
): { opens: StakeTrack[]; closes: StakeTrack[] } {
  const opens: StakeTrack[] = [];
  const closes: StakeTrack[] = [];
  const openFor = (seller: number, asin: string, kind: TrackKind): StakeTrack | undefined =>
    Object.values(open).find((t) => t.seller_id === seller && t.asin === asin && t.kind === kind && t.end === null);

  for (const inp of inputs) {
    const base = { brand_slug: inp.brand_slug, seller_id: inp.seller_id, account_name: inp.account_name, marketplace: inp.marketplace };

    if (inp.inventory) {
      const { snap, byAsin } = inp.inventory;
      for (const asin of inp.top_asins) {
        if (byAsin.get(asin) === 0 && !openFor(inp.seller_id, asin, 'stockout')) {
          opens.push({ ...base, key: trackKey(inp.brand_slug, inp.marketplace, asin, 'stockout', snap), kind: 'stockout', asin, start: snap, end: null, posted: false });
        }
      }
      for (const t of Object.values(open)) {
        if (t.kind !== 'stockout' || t.seller_id !== inp.seller_id || t.end !== null) continue;
        const units = byAsin.get(t.asin);
        if (units !== undefined && units > 0) closes.push({ ...t, end: snap });
      }
    }

    if (inp.suppressed) {
      const day = inp.suppressed.checked_at.slice(0, 10);
      const now = new Map<string, SuppressedRow>();
      for (const r of inp.suppressed.rows) if (r.asin) now.set(r.asin.toUpperCase(), r);
      for (const asin of inp.top_asins) {
        const row = now.get(asin);
        if (row && !openFor(inp.seller_id, asin, 'suppressed')) {
          opens.push({ ...base, key: trackKey(inp.brand_slug, inp.marketplace, asin, 'suppressed', day), kind: 'suppressed', asin, start: day, end: null, posted: false, reason: row.reason.slice(0, 160) });
        }
      }
      for (const t of Object.values(open)) {
        if (t.kind !== 'suppressed' || t.seller_id !== inp.seller_id || t.end !== null) continue;
        if (!now.has(t.asin)) closes.push({ ...t, end: day });
      }
    }
  }
  return { opens, closes };
}

export function eventFor(t: StakeTrack, runId: string, opts: { ended?: boolean } = {}): PostTimelineEventInput {
  const where = `${t.account_name} ${t.marketplace}`.trim();
  const stock = t.kind === 'stockout';
  const evidence = {
    skill: 'mx-portfolio-dashboard',
    data: stock ? 'FBA inventory snapshot (fulfillable units)' : 'Amazon suppressed listings report',
    snapshot_start: t.start,
    ...(t.end ? { snapshot_end: t.end } : {}),
    seller_id: t.seller_id,
    run_id: runId,
  };
  const common = {
    brand_slug: t.brand_slug,
    family: 'structural' as const,
    category: (stock ? 'stockout' : 'other') as PostTimelineEventInput['category'],
    source: 'system' as const,
    affects: [`asin:${t.asin}`, `marketplace:${t.marketplace}`],
    tags: stock ? ['portfolio-dashboard'] : ['portfolio-dashboard', 'suppressed-listing'],
    evidence,
    skill_id: 'mx-portfolio-dashboard',
  };
  if (opts.ended) {
    // Fallback close for a gateway that cannot update a stake in place.
    return {
      ...common,
      kind: stock ? 'structural.stockout_ended' : 'structural.listing_restored',
      ts: `${t.end}T00:00:00Z`,
      interpretation: stock
        ? `${t.asin} was back in stock in FBA at ${where} (out of stock since ${t.start}).`
        : `${t.asin} was no longer suppressed at ${where} (suppressed since ${t.start}).`,
      idempotency_key: `${t.key}:ended`,
    };
  }
  return {
    ...common,
    kind: stock ? 'structural.stockout' : 'structural.listing_suppressed',
    ts: `${t.start}T00:00:00Z`,
    ...(t.end ? { end_ts: `${t.end}T00:00:00Z` } : {}),
    interpretation: stock
      ? `${t.asin}, one of the account's top sellers, was out of stock in FBA at ${where}.`
      : `${t.asin}, one of the account's top sellers, was suppressed at ${where}${t.reason ? `: ${t.reason}` : ''}.`,
    idempotency_key: t.key,
  };
}

export interface PostOutcome {
  /** The next open set to keep in history. */
  open: Record<string, StakeTrack>;
  posted: number;
  failed: number;
}

/**
 * Post opens and closes. A close re-posts the stake with its end date; when
 * the gateway answers `duplicate` without `updated` (no update in place), a
 * second "ended" event closes it. A failed post keeps the track for the next run.
 */
export async function postTransitions(
  open: Readonly<Record<string, StakeTrack>>,
  plan: { opens: StakeTrack[]; closes: StakeTrack[] },
  post: (input: PostTimelineEventInput) => Promise<PostTimelineEventResult>,
  runId: string,
): Promise<PostOutcome> {
  const next: Record<string, StakeTrack> = { ...open };
  let posted = 0;
  let failed = 0;
  const send = async (input: PostTimelineEventInput): Promise<(PostTimelineEventResult & { updated?: boolean }) | null> => {
    try {
      return (await post(input)) as PostTimelineEventResult & { updated?: boolean };
    } catch {
      return null;
    }
  };

  // Retry opens that failed on an earlier run.
  const retries = Object.values(open).filter((t) => !t.posted && t.end === null);
  for (const t of [...retries, ...plan.opens]) {
    const r = await send(eventFor(t, runId));
    if (r && r.ok) {
      next[t.key] = { ...t, posted: true };
      posted++;
    } else {
      next[t.key] = { ...t, posted: false };
      failed++;
    }
  }

  // Closes planned now, plus closes that failed on an earlier run (they keep their end date).
  const pendingCloses = Object.values(open).filter((t) => t.end !== null && !plan.closes.some((c) => c.key === t.key));
  for (const t of [...pendingCloses, ...plan.closes]) {
    // Never posted: write the whole range in one event.
    const r = await send(eventFor(t, runId));
    if (!r || !r.ok) {
      next[t.key] = { ...t };
      failed++;
      continue;
    }
    if (t.posted && r.duplicate && !r.updated) {
      const e = await send(eventFor(t, runId, { ended: true }));
      if (!e || !e.ok) {
        next[t.key] = { ...t };
        failed++;
        continue;
      }
    }
    delete next[t.key];
    posted++;
  }
  return { open: next, posted, failed };
}
