import { describe, expect, it, vi } from 'vitest';
import { eventFor, planTransitions, postTransitions, trackKey, type StakeTrack, type TransitionInput } from './timeline-events.js';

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

const open = (o: Partial<StakeTrack> = {}): StakeTrack => ({
  key: trackKey('northfield', 'US', 'B000000001', 'stockout', '2026-12-12'),
  kind: 'stockout', brand_slug: 'northfield', seller_id: 7, account_name: 'Northfield', marketplace: 'US',
  asin: 'B000000001', start: '2026-12-12', end: null, posted: true, ...o,
});

describe('planTransitions', () => {
  it('opens a stock-out for a top seller only, keyed by brand, marketplace, ASIN and start', () => {
    const { opens, closes } = planTransitions({}, [input()]);
    expect(opens.map((t) => t.key)).toEqual(['northfield:US:B000000001:stockout:2026-12-16']); // B000000009 is not a top seller
    expect(closes).toEqual([]);
  });

  it('does not reopen an open stock-out, and closes it when stock returns', () => {
    const t = open();
    expect(planTransitions({ [t.key]: t }, [input()]).opens).toEqual([]);
    const back = input({ inventory: { snap: '2026-12-17', byAsin: new Map([['B000000001', 12]]) } });
    expect(planTransitions({ [t.key]: t }, [back]).closes).toEqual([{ ...t, end: '2026-12-17' }]);
  });

  it('plans nothing from stale data (null inventory or suppressed reading)', () => {
    const t = open();
    expect(planTransitions({ [t.key]: t }, [input({ inventory: null })])).toEqual({ opens: [], closes: [] });
  });

  it('opens and closes suppressions of top sellers from the suppressed-listings reading', () => {
    const sup = (asins: string[]) => ({ rows: asins.map((a) => ({ sku: `S-${a}`, asin: a, reason: 'Missing main image' })), checked_at: '2026-12-17T00:05:00Z' });
    const first = planTransitions({}, [input({ inventory: null, suppressed: sup(['B000000002', 'B000000009']) })]);
    expect(first.opens.map((t) => [t.key, t.reason])).toEqual([['northfield:US:B000000002:suppressed:2026-12-17', 'Missing main image']]);
    const s = first.opens[0]!;
    const gone = planTransitions({ [s.key]: { ...s, posted: true } }, [input({ inventory: null, suppressed: sup([]) })]);
    expect(gone.closes.map((t) => t.end)).toEqual(['2026-12-17']);
  });
});

describe('eventFor', () => {
  it('is a system stake with evidence naming the snapshot and the skill, and a range when closed', () => {
    const e = eventFor({ ...open(), end: '2026-12-15' }, 'run-1');
    expect(e).toMatchObject({
      family: 'structural', kind: 'structural.stockout', category: 'stockout', source: 'system',
      ts: '2026-12-12T00:00:00Z', end_ts: '2026-12-15T00:00:00Z', idempotency_key: 'northfield:US:B000000001:stockout:2026-12-12',
      affects: ['asin:B000000001', 'marketplace:US'], skill_id: 'mx-portfolio-dashboard',
      evidence: { skill: 'mx-portfolio-dashboard', snapshot_start: '2026-12-12', snapshot_end: '2026-12-15', run_id: 'run-1' },
    });
    expect(e.interpretation).not.toMatch(/\u2014/); // no em dash in event text
  });
});

describe('postTransitions', () => {
  it('posts opens, closes a range in place, and falls back to an "ended" event when the gateway cannot update', async () => {
    const t = open();
    const closePlan = { opens: [], closes: [{ ...t, end: '2026-12-17' }] };

    const inPlace = vi.fn(async () => ({ ok: true as const, id: 'e1', duplicate: true, updated: true }));
    const a = await postTransitions({ [t.key]: t }, closePlan, inPlace, 'r');
    expect(a).toMatchObject({ posted: 1, failed: 0, open: {} });
    expect(inPlace).toHaveBeenCalledTimes(1);

    const noUpdate = vi.fn(async (_input: unknown) => ({ ok: true as const, id: 'e1', duplicate: true }));
    const b = await postTransitions({ [t.key]: t }, closePlan, noUpdate, 'r');
    expect(b.open).toEqual({});
    expect(noUpdate).toHaveBeenCalledTimes(2);
    expect(noUpdate.mock.calls[1]![0]).toMatchObject({ kind: 'structural.stockout_ended', idempotency_key: `${t.key}:ended` });
  });

  it('keeps a failed open or close for the next run and retries it', async () => {
    const fresh = { ...open({ posted: false }), key: 'k-open' };
    const failing = vi.fn(async () => ({ ok: false as const, kind: 'insufficient_scope' as const, message: 'no', friendly: 'no' }));
    const r1 = await postTransitions({}, { opens: [fresh], closes: [] }, failing, 'r');
    expect(r1).toMatchObject({ posted: 0, failed: 1 });
    expect(r1.open['k-open']).toMatchObject({ posted: false });

    const ok = vi.fn(async () => ({ ok: true as const, id: 'e2' }));
    const r2 = await postTransitions(r1.open, { opens: [], closes: [] }, ok, 'r');
    expect(r2.open['k-open']).toMatchObject({ posted: true });

    const closing = { ...open(), end: '2026-12-17' };
    const r3 = await postTransitions({}, { opens: [], closes: [closing] }, failing, 'r');
    expect(r3.open[closing.key]).toMatchObject({ end: '2026-12-17' });
    const r4 = await postTransitions(r3.open, { opens: [], closes: [] }, vi.fn(async () => ({ ok: true as const, id: 'e3', duplicate: true, updated: true })), 'r');
    expect(r4.open).toEqual({});
  });

  it('never throws when the post throws', async () => {
    const boom = vi.fn(async () => {
      throw new Error('network');
    });
    await expect(postTransitions({}, { opens: [open({ posted: false })], closes: [] }, boom, 'r')).resolves.toMatchObject({ failed: 1 });
  });
});
