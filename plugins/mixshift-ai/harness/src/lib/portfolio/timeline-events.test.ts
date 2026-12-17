import { describe, expect, it, vi } from 'vitest';
import {
  MAX_ATTEMPTS,
  eventFor,
  flushTransitions,
  planTransitions,
  stageTransitions,
  trackKey,
  type FlushDeps,
  type StakeTrack,
  type TransitionInput,
} from './timeline-events.js';

const input = (over: Partial<TransitionInput> = {}): TransitionInput => ({
  brand_slug: 'northfield',
  seller_id: 7,
  account_name: 'Northfield',
  marketplace: 'US',
  top_asins: ['B000000001', 'B000000002'],
  inventory: { snap: '2026-12-16', byAsin: new Map([['B000000001', 0], ['B000000002', 40], ['B000000009', 0]]) },
  suppressed: null,
  ...over,
});
const inv = (snap: string, units: number) => ({ snap, byAsin: new Map([['B000000001', units]]) });

const track = (o: Partial<StakeTrack> = {}): StakeTrack => ({
  key: trackKey('northfield', 7, 'US', 'B000000001', 'stockout', '2026-12-12'),
  kind: 'stockout', brand_slug: 'northfield', seller_id: 7, account_name: 'Northfield', marketplace: 'US',
  asin: 'B000000001', start: '2026-12-12', end: null, posted: true, event_id: 'ev-1', attempts: 0, ...o,
});
const keyed = (t: StakeTrack) => ({ [t.key]: t });

describe('planTransitions', () => {
  it('opens a stock-out for a top seller only, keyed by brand, seller, marketplace, ASIN and start', () => {
    const p = planTransitions({}, [input()]);
    expect(p.opens.map((t) => t.key)).toEqual(['northfield:7:US:B000000001:stockout:2026-12-16']);
    expect(p.closes).toEqual([]);
  });

  it('needs two readings in a row to close, and a flap cancels the first', () => {
    const t = track();
    expect(planTransitions(keyed(t), [input()]).opens).toEqual([]); // still out: no reopen
    const first = planTransitions(keyed(t), [input({ inventory: inv('2026-12-17', 5) })]);
    expect(first.closes).toEqual([]);
    expect(first.updates).toEqual([{ ...t, back_since: '2026-12-17' }]);
    const pending = { ...t, back_since: '2026-12-17' };
    expect(planTransitions(keyed(pending), [input({ inventory: inv('2026-12-17', 5) })]).closes).toEqual([]); // same-day rerun
    expect(planTransitions(keyed(pending), [input({ inventory: inv('2026-12-18', 5) })]).closes).toEqual([{ ...pending, end: '2026-12-17' }]);
    expect(planTransitions(keyed(pending), [input({ inventory: inv('2026-12-18', 0) })]).updates).toEqual([{ ...pending, back_since: null }]);
  });

  it('plans nothing from stale data', () => {
    expect(planTransitions(keyed(track()), [input({ inventory: null })])).toEqual({ opens: [], closes: [], updates: [] });
  });

  it('opens and closes suppressions of top sellers from the suppressed-listings reading', () => {
    const sup = (asins: string[], day: string) => ({ rows: asins.map((a) => ({ sku: `S-${a}`, asin: a, reason: 'Missing main image' })), checked_at: `${day}T00:05:00Z` });
    const first = planTransitions({}, [input({ inventory: null, suppressed: sup(['B000000002', 'B000000009'], '2026-12-17') })]);
    expect(first.opens.map((t) => [t.key, t.reason])).toEqual([['northfield:7:US:B000000002:suppressed:2026-12-17', 'Missing main image']]);
    const s = { ...first.opens[0]!, posted: true, event_id: 'ev-s' };
    const gone1 = planTransitions(keyed(s), [input({ inventory: null, suppressed: sup([], '2026-12-18') })]);
    expect(gone1.updates.map((t) => t.back_since)).toEqual(['2026-12-18']);
    const gone2 = planTransitions(keyed({ ...s, back_since: '2026-12-18' }), [input({ inventory: null, suppressed: sup([], '2026-12-19') })]);
    expect(gone2.closes.map((t) => t.end)).toEqual(['2026-12-18']);
  });
});

describe('stageTransitions and eventFor', () => {
  it('stages opens, closes and updates over the saved tracks', () => {
    const t = track();
    const staged = stageTransitions(keyed(t), { opens: [track({ key: 'k2', posted: false, event_id: null })], closes: [{ ...t, end: '2026-12-17' }], updates: [] });
    expect(Object.keys(staged).sort()).toEqual(['k2', t.key].sort());
    expect(staged[t.key]!.end).toBe('2026-12-17');
  });

  it('is a system stake with evidence naming the snapshot, the skill and a first-seen start', () => {
    const e = eventFor(track(), 'run-1');
    expect(e).toMatchObject({
      family: 'structural', kind: 'structural.stockout', category: 'stockout', source: 'system', ts: '2026-12-12T00:00:00Z',
      affects: ['asin:B000000001', 'marketplace:US'], tags: ['portfolio-dashboard'], skill_id: 'mx-portfolio-dashboard',
      idempotency_key: 'northfield:7:US:B000000001:stockout:2026-12-12',
      evidence: { skill: 'mx-portfolio-dashboard', snapshot_start: '2026-12-12', run_id: 'run-1' },
    });
    expect(e.end_ts).toBeUndefined();
    expect(String((e.evidence as Record<string, unknown>).start_is)).toMatch(/first day/);
    expect(e.interpretation).not.toMatch(/\u2014/);
  });
});

function deps(over: Partial<FlushDeps> = {}): FlushDeps & { post: ReturnType<typeof vi.fn>; corroborate: ReturnType<typeof vi.fn> } {
  return {
    post: vi.fn(async (_i: unknown) => ({ ok: true as const, id: 'ev-new' })),
    corroborate: vi.fn(async (_id: string, _i: unknown) => ({ ok: true as const, event: {} as never, corroboration_id: 'c1' })),
    now: () => 1_000,
    ...over,
  } as never;
}
const opts = { deadlineMs: 10_000, maxCalls: 30 };

describe('flushTransitions', () => {
  it('posts an open and keeps its event id', async () => {
    const t = track({ posted: false, event_id: null });
    const d = deps();
    const r = await flushTransitions(keyed(t), d, 'r', opts);
    expect(r.open[t.key]).toMatchObject({ posted: true, event_id: 'ev-new' });
    expect(r.posted).toBe(1);
  });

  it('closes a posted range through corroborate with the end date, never a second stake', async () => {
    const t = track({ end: '2026-12-17' });
    const d = deps();
    const r = await flushTransitions(keyed(t), d, 'r', opts);
    expect(d.corroborate).toHaveBeenCalledWith('ev-1', expect.objectContaining({ end_ts: '2026-12-17T00:00:00Z' }));
    expect(d.post).not.toHaveBeenCalled();
    expect(r.open).toEqual({});
  });

  it('finds the id by its key when an older run did not keep it, and posts the whole range for a never-posted track', async () => {
    const noId = track({ end: '2026-12-17', event_id: null });
    const d = deps({ post: vi.fn(async () => ({ ok: true as const, id: 'ev-old', duplicate: true })) as never });
    await flushTransitions(keyed(noId), d, 'r', opts);
    expect(d.corroborate).toHaveBeenCalledWith('ev-old', expect.anything());

    const never = track({ end: '2026-12-17', posted: false, event_id: null });
    const d2 = deps();
    const r2 = await flushTransitions(keyed(never), d2, 'r', opts);
    expect(d2.post.mock.calls[0]![0]).toMatchObject({ end_ts: '2026-12-17T00:00:00Z' });
    expect(r2.open).toEqual({});
  });

  it('closes a range whose open had landed unseen (the post answers duplicate) through corroborate', async () => {
    const t = track({ end: '2026-12-17', posted: false, event_id: null });
    const d = deps({ post: vi.fn(async () => ({ ok: true as const, id: 'ev-landed', duplicate: true })) as never });
    const r = await flushTransitions(keyed(t), d, 'r', opts);
    expect(d.corroborate).toHaveBeenCalledWith('ev-landed', expect.objectContaining({ end_ts: '2026-12-17T00:00:00Z' }));
    expect(r.open).toEqual({});
  });

  it('gives up on a post that cannot succeed, and after three failures, so history stays small', async () => {
    const t = track({ posted: false, event_id: null });
    const scope = deps({ post: vi.fn(async () => ({ ok: false as const, kind: 'insufficient_scope' as const, message: 'x', friendly: 'x' })) as never });
    const r = await flushTransitions(keyed(t), scope, 'r', opts);
    expect(r.open[t.key]).toMatchObject({ gave_up: true });
    const again = await flushTransitions(r.open, scope, 'r', opts);
    expect(scope.post).toHaveBeenCalledTimes(1); // not retried
    expect(again.posted + again.failed).toBe(0);

    const flaky = deps({ post: vi.fn(async () => ({ ok: false as const, kind: 'unknown' as const, message: 'x', friendly: 'x' })) as never });
    let state = keyed(t);
    for (let i = 0; i < MAX_ATTEMPTS; i++) state = (await flushTransitions(state, flaky, 'r', opts)).open;
    expect(state[t.key]).toMatchObject({ gave_up: true, attempts: MAX_ATTEMPTS });
    const ended = await flushTransitions({ [t.key]: { ...state[t.key]!, end: '2026-12-18' } }, flaky, 'r', opts);
    expect(ended.open).toEqual({}); // a given-up track leaves when its condition ends
  });

  it('stops at the deadline, the call cap, or an unreachable host, and keeps the rest', async () => {
    const a = track({ key: 'a', posted: false, event_id: null });
    const b = track({ key: 'b', posted: false, event_id: null });
    const late = await flushTransitions({ a, b }, deps({ now: () => 20_000 }), 'r', opts);
    expect(late).toMatchObject({ stopped: true, posted: 0 });
    expect(Object.keys(late.open)).toEqual(['a', 'b']);

    const capped = await flushTransitions({ a, b }, deps(), 'r', { deadlineMs: 10_000, maxCalls: 1 });
    expect(capped.posted).toBe(1);
    expect(capped.stopped).toBe(true);

    const down = deps({ post: vi.fn(async () => ({ ok: false as const, kind: 'host_unreachable' as const, message: 'x', friendly: 'x' })) as never });
    const r = await flushTransitions({ a, b }, down, 'r', opts);
    expect(down.post).toHaveBeenCalledTimes(1);
    expect(r.stopped).toBe(true);
  });

  it('never throws when a call throws', async () => {
    const boom = deps({ post: vi.fn(async () => { throw new Error('network'); }) as never });
    await expect(flushTransitions(keyed(track({ posted: false, event_id: null })), boom, 'r', opts)).resolves.toMatchObject({ failed: 1 });
  });
});
