/**
 * Regression tests for the red-team review of the first portfolio dashboard
 * build (vendor retail, stale product windows, report state machine, health
 * per marketplace, history, cutoffs). Fixed dates only; no clock reads.
 */
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_CONFIG, addDays, evaluateAccount, type AccountInput } from './rules.js';
import { advanceReports, marketplaceIdFor, parseSellerPerformance, type ReportDeps, type ReportJob } from './reports.js';
import { cutoffFraction } from './queries.js';
import { assembleData, buildTimelineView, normalizeHistory } from './snapshot.js';

const TODAY = '2026-12-17';

function daily(end: string, days: number, v: number) {
  const ads = new Map<string, { spend: number; ad_sales: number }>();
  const retail = new Map<string, { sales: number; units: number }>();
  for (let i = 0; i < days; i++) {
    ads.set(addDays(end, -i), { spend: v, ad_sales: v * 4 });
    retail.set(addDays(end, -i), { sales: v * 10, units: v });
  }
  return { ads, retail };
}

function account(over: Partial<AccountInput> = {}): AccountInput {
  const d = daily('2026-12-15', 40, 100);
  return {
    seller_id: 7, brand_slug: 'b', brand_name: 'B', account_name: 'Acct', marketplace: 'US', account_type: 'SC',
    ads_active: true, retail_active: true,
    through: { ads: '2026-12-15', retail: '2026-12-15', inventory: '2026-12-17' },
    ads_daily: d.ads, retail_daily: d.retail, limits: { sales: null, spend: null },
    skus: [], health: null, suppressed: null, active_events: [], actions: [],
    ...over,
  };
}

describe('rules after review', () => {
  it('never calls a vendor account\'s retail stopped (vendor retail is not read)', () => {
    const r = evaluateAccount(account({ account_type: 'VC', retail_daily: new Map(), through: { ads: '2026-12-15', retail: null, inventory: null } }), { ...DEFAULT_CONFIG }, TODAY);
    expect(r.stale.retail).toBe(false);
    expect(r.alerts.filter((a) => a.rule === 'data_stopped')).toEqual([]);
  });

  it('skips product rules when the account\'s retail data is stale, and cover rules when inventory is late', () => {
    const skus = [{ asin: 'B000000001', units_7d: 1, units_28d: 280, sales_28d: 5000, buybox_7d: 10, fulfillable: 0 }];
    const staleRetail = evaluateAccount(account({ skus, through: { ads: '2026-12-15', retail: '2026-12-01', inventory: '2026-12-17' } }), { ...DEFAULT_CONFIG }, TODAY);
    expect(staleRetail.alerts.map((a) => a.rule).filter((r) => ['low_cover', 'buybox', 'slow_mover'].includes(r))).toEqual([]);
    const lateInventory = evaluateAccount(account({ skus, through: { ads: '2026-12-15', retail: '2026-12-15', inventory: '2026-12-10' } }), { ...DEFAULT_CONFIG }, TODAY);
    expect(lateInventory.alerts.find((a) => a.rule === 'low_cover')).toBeUndefined();
    expect(lateInventory.alerts.find((a) => a.rule === 'data_stopped')?.title).toBe('Inventory data is late');
  });

  it('gives a new account no spend range (too few days of data) instead of false spikes', () => {
    const d = daily('2026-12-15', 6, 100);
    const r = evaluateAccount(account({ ads_daily: d.ads, retail_daily: d.retail }), { ...DEFAULT_CONFIG }, TODAY);
    expect(r.normal).toEqual({ sales: null, spend: null });
    expect(r.alerts.find((a) => a.rule === 'spend_spike' || a.rule === 'sales_drop')).toBeUndefined();
  });
});

describe('cutoffs', () => {
  it('reads stored percentile levels as percents, always', () => {
    expect(cutoffFraction(97.5, 0.9)).toBeCloseTo(0.975);
    expect(cutoffFraction(1, 0.9)).toBeCloseTo(0.01);
    expect(cutoffFraction(0.5, 0.9)).toBeCloseTo(0.005);
    expect(cutoffFraction(null, 0.9)).toBe(0.9);
    expect(cutoffFraction(250, 0.9)).toBe(0.9);
  });
});

function deps(over: Partial<ReportDeps> = {}): ReportDeps & { starts: number[] } {
  let t = 1_000_000;
  const starts: number[] = [];
  return {
    starts,
    now: () => t,
    sleep: async (ms) => { t += ms; },
    startReport: async (i) => { starts.push(Number(i.legacySellerId)); t += 100; return { ok: true, runId: `r${starts.length}` }; },
    pollReport: async () => { t += 100; return { ok: true, ready: true, status: 'DONE' }; },
    getReportDocument: async () => ({ ok: true, ready: true, document: '{"performanceMetrics":[]}' }),
    ...over,
  };
}

describe('report state machine after review', () => {
  it('reads a cancelled suppressed-listings report as nothing suppressed', async () => {
    const d = deps({ pollReport: async () => ({ ok: true, ready: false, status: 'CANCELLED' }) });
    const jobs: ReportJob[] = [{ seller_id: 1, kind: 'suppressed', status: 'pending' }];
    await advanceReports(jobs, d, { budgetMs: 30_000, deadlineMs: Infinity, pollIntervalMs: 1000 });
    expect(jobs[0]).toMatchObject({ status: 'done', suppressed: [] });
  });

  it('defers the seller\'s other report after a throttled start, and never re-sends a start that threw', async () => {
    let n = 0;
    const d = deps({
      startReport: async (i) => {
        n++;
        if (Number(i.legacySellerId) === 1) return { ok: false, kind: 'throttled', friendly: 'slow down' };
        if (Number(i.legacySellerId) === 2) throw new Error('socket hang up');
        return { ok: true, runId: `r${n}` };
      },
    });
    const jobs: ReportJob[] = [
      { seller_id: 1, kind: 'suppressed', status: 'pending' },
      { seller_id: 1, kind: 'health', status: 'pending' },
      { seller_id: 2, kind: 'suppressed', status: 'pending' },
      { seller_id: 3, kind: 'health', status: 'pending' },
    ];
    await advanceReports(jobs, d, { budgetMs: 30_000, deadlineMs: Infinity, pollIntervalMs: 1000 });
    expect(jobs.map((j) => j.error_kind ?? j.status)).toEqual(['throttled', 'deferred_after_throttle', 'start_error', 'done']);
    expect(n).toBe(3); // seller 1 once, seller 2 once (threw), seller 3 once: nothing re-sent
  });

  it('gives up at the deadline even with no budget left, and saves after every change', async () => {
    const save = vi.fn(async () => undefined);
    const jobs: ReportJob[] = [{ seller_id: 1, kind: 'health', status: 'started', run_id: 'x' }];
    await advanceReports(jobs, deps(), { budgetMs: 0, deadlineMs: 0, onProgress: save });
    expect(jobs[0]!.error_kind).toBe('timed_out');
    expect(save).toHaveBeenCalled();

    const save2 = vi.fn(async () => undefined);
    const jobs2: ReportJob[] = [{ seller_id: 1, kind: 'health', status: 'pending' }];
    await advanceReports(jobs2, deps(), { budgetMs: 30_000, deadlineMs: Infinity, pollIntervalMs: 1000, onProgress: save2 });
    expect(save2.mock.calls.length).toBeGreaterThanOrEqual(2); // after the start, after the result
  });
});

describe('health per marketplace', () => {
  it('reads the account\'s own marketplace entry from a regional report', () => {
    const doc = JSON.stringify({
      accountStatuses: [{ marketplaceId: 'ATVPDKIKX0DER', status: 'NORMAL' }, { marketplaceId: 'A2EUQ1WTGCTBG2', status: 'AT_RISK' }],
      performanceMetrics: [
        { marketplaceId: 'A2EUQ1WTGCTBG2', accountHealthRating: { ahrStatus: 'AT_RISK' } },
        { marketplaceId: 'ATVPDKIKX0DER', accountHealthRating: { ahrStatus: 'GREAT' } },
      ],
    });
    const us = parseSellerPerformance(doc, '2026-12-17T00:00:00Z', marketplaceIdFor('US'));
    expect(us).toMatchObject({ status: 'GOOD', standing_issue: null });
    const ca = parseSellerPerformance(doc, '2026-12-17T00:00:00Z', marketplaceIdFor('Canada'));
    expect(ca).toMatchObject({ status: 'AT_RISK', standing_issue: 'at risk' });
  });
});

describe('history after review', () => {
  it('loads a partial or damaged history file', () => {
    expect(normalizeHistory({ alerts_open: { a: '2026-12-01' } })).toEqual({ alerts_open: { a: '2026-12-01' }, last_reports: {}, timeline_tracks: {} });
    expect(normalizeHistory(null)).toEqual({ alerts_open: {}, last_reports: {}, timeline_tracks: {} });
    expect(normalizeHistory({ alerts_open: [], last_reports: 'x' })).toEqual({ alerts_open: {}, last_reports: {}, timeline_tracks: {} });
  });

  it('keeps alert open dates for accounts outside a --brand run', () => {
    const { history } = assembleData({
      run_id: 'r', generated_at: '2026-12-17T00:00:00Z', today: TODAY, accounts: [], rules: [],
      timeline: buildTimelineView([], [], [], Date.parse('2026-12-17T00:00:00Z')),
      history: { alerts_open: { '9:acos': '2026-12-10' }, last_reports: {} }, warnings: [],
    });
    expect(history.alerts_open).toEqual({ '9:acos': '2026-12-10' });
  });
});
