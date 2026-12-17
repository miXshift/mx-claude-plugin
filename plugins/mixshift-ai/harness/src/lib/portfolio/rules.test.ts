import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CONFIG,
  addDays,
  evaluateAccount,
  markActedOn,
  normalRange,
  normalizeCutoff,
  percentile,
  type AccountInput,
  type PortfolioConfig,
  type SkuStat,
} from './rules.js';

// Fixed dates only: rules never read the clock; `today` is passed in.
const TODAY = '2026-12-17';
const ADS_END = '2026-12-15';
const RETAIL_END = '2026-12-15';

function series(end: string, days: number, f: (i: number) => number): Map<string, number> {
  const m = new Map<string, number>();
  for (let i = 0; i < days; i++) m.set(addDays(end, -i), f(i));
  return m;
}

function account(over: Partial<AccountInput> = {}, opts: { sales?: (i: number) => number; spend?: (i: number) => number; adSales?: (i: number) => number } = {}): AccountInput {
  const sales = series(RETAIL_END, 40, opts.sales ?? ((i) => 1000 + (i % 5) * 20));
  const spend = series(ADS_END, 40, opts.spend ?? ((i) => 100 + (i % 3) * 5));
  const adSales = series(ADS_END, 40, opts.adSales ?? (() => 400));
  const ads = new Map<string, { spend: number; ad_sales: number }>();
  for (const [d, v] of spend) ads.set(d, { spend: v, ad_sales: adSales.get(d) ?? 0 });
  const retail = new Map<string, { sales: number; units: number }>();
  for (const [d, v] of sales) retail.set(d, { sales: v, units: Math.round(v / 20) });
  return {
    seller_id: 7,
    brand_slug: 'northfield',
    brand_name: 'Northfield Pantry',
    account_name: 'Northfield',
    marketplace: 'US',
    account_type: 'SC',
    ads_active: true,
    retail_active: true,
    through: { ads: ADS_END, retail: RETAIL_END, inventory: '2026-12-17' },
    ads_daily: ads,
    retail_daily: retail,
    limits: { sales: { lo: 0.025, hi: 0.975 }, spend: { lo: 0.025, hi: 0.975 } },
    skus: [],
    health: null,
    suppressed: null,
    active_events: [],
    actions: [],
    ...over,
  };
}

const sku = (asin: string, s: Partial<SkuStat> = {}): SkuStat => ({
  asin,
  units_7d: 70,
  units_28d: 280,
  sales_28d: 5600,
  buybox_7d: 98,
  fulfillable: 600,
  ...s,
});

const cfg = (over: Partial<PortfolioConfig> = {}): PortfolioConfig => ({ ...DEFAULT_CONFIG, ...over });

describe('normal range helpers', () => {
  it('interpolates percentiles and accepts cutoffs as fractions or percents', () => {
    expect(percentile([1, 2, 3, 4, 5], 0.5)).toBe(3);
    expect(percentile([0, 10], 0.25)).toBe(2.5);
    expect(normalizeCutoff(97.5, 0.9)).toBeCloseTo(0.975);
    expect(normalizeCutoff(0.025, 0.9)).toBe(0.025);
    expect(normalizeCutoff(null, 0.9)).toBe(0.9);
  });
  it('needs 14 days before it gives a range', () => {
    expect(normalRange([1, 2, 3], null)).toBeNull();
    expect(normalRange(Array.from({ length: 30 }, (_, i) => i), null)).toEqual({ lo: 0.73, hi: 28.28 });
  });
});

describe('evaluateAccount', () => {
  it('is clear when every number sits inside its range and target', () => {
    const r = evaluateAccount(account({ skus: [sku('B000000001')] }), cfg({ acos_target: 30, acos_target_source: 'context' }), TODAY);
    expect(r.alerts).toEqual([]);
    expect(r.severity).toBe(0);
    expect(r.kpis.acos_7d).toBe(26.1); // spend 730 over ad sales 2800
    expect(r.kpis.sales_vs_normal).toBe('within');
  });

  it('acts on stopped ads and retail data, and watches retail that is not switched on', () => {
    const stopped = evaluateAccount(account({ through: { ads: '2026-12-10', retail: '2026-12-11', inventory: null } }), cfg(), TODAY);
    expect(stopped.alerts[0]).toMatchObject({ rule: 'data_stopped', severity: 2, title: 'Data stopped: ads and retail' });
    expect(stopped.stale).toEqual({ ads: true, retail: true, inventory: false });

    const off = evaluateAccount(account({ retail_active: false, retail_daily: new Map(), through: { ads: ADS_END, retail: null, inventory: null } }), cfg(), TODAY);
    expect(off.alerts.map((a) => [a.rule, a.severity, a.title])).toEqual([['data_stopped', 1, 'Retail data is not switched on']]);
  });

  it('lets normal retail lag pass (retail two days behind is on time)', () => {
    const r = evaluateAccount(account(), cfg(), TODAY);
    expect(r.stale.retail).toBe(false);
  });

  it('watches one low sales day and acts on two of three', () => {
    const one = evaluateAccount(account({}, { sales: (i) => (i === 0 ? 100 : 1000 + (i % 5) * 20) }), cfg(), TODAY);
    expect(one.alerts.find((a) => a.rule === 'sales_drop')).toMatchObject({ severity: 1, money_basis: 'below a normal day' });
    const two = evaluateAccount(account({}, { sales: (i) => (i <= 1 ? 100 : 1000 + (i % 5) * 20) }), cfg(), TODAY);
    expect(two.alerts.find((a) => a.rule === 'sales_drop')?.severity).toBe(2);
  });

  it('acts on ACoS more than 10 points over target, but never on a placeholder target', () => {
    const hot = { adSales: () => 200, spend: () => 100 }; // ACoS 50%
    const real = evaluateAccount(account({}, hot), cfg({ acos_target: 30, acos_target_source: 'context' }), TODAY);
    expect(real.alerts.find((a) => a.rule === 'acos')).toMatchObject({ severity: 2, money_at_stake: 280 });
    const placeholder = evaluateAccount(account({}, hot), cfg({ acos_target: 30, acos_target_source: 'default' }), TODAY);
    const al = placeholder.alerts.find((a) => a.rule === 'acos')!;
    expect(al.severity).toBe(1);
    expect(al.detail).toContain('placeholder target');
  });

  it('computes TACoS on the latest day both families have', () => {
    const r = evaluateAccount(
      account({ through: { ads: '2026-12-16', retail: RETAIL_END, inventory: '2026-12-17' } }, { spend: () => 300 }),
      cfg({ tacos_goal: 10 }),
      TODAY,
    );
    expect(r.kpis.tacos_7d).toBeGreaterThan(10);
    expect(r.alerts.find((a) => a.rule === 'tacos')?.title).toMatch(/^TACoS .* vs 10% goal$/);
  });

  it('acts on a top seller out of stock, watches low cover, and ignores listed ASINs', () => {
    const skus = [
      sku('B000000001', { sales_28d: 9000, fulfillable: 0 }),
      sku('B000000002', { sales_28d: 8000, fulfillable: 150 }), // 15 days of cover
      sku('B000000003', { sales_28d: 7000, fulfillable: 0 }),
    ];
    const r = evaluateAccount(account({ skus }), cfg({ ignored_asins: ['b000000003'] }), TODAY);
    const cover = r.alerts.find((a) => a.rule === 'low_cover')!;
    expect(cover).toMatchObject({ severity: 2, title: 'Out of stock: 1 top seller' });
    expect(cover.detail).toContain('B000000002 15 days');
    expect(cover.detail).not.toContain('B000000003');
    expect(r.kpis).toMatchObject({ out_of_stock_n: 1, cover_days_min: 0 });
    expect(r.top_skus.map((s) => s.asin)).toEqual(['B000000001', 'B000000002']);
  });

  it('watches a low Buy Box share and a slow mover, but leaves a stock-out to the inventory alert', () => {
    const skus = [
      sku('B000000001', { buybox_7d: 72 }),
      sku('B000000002', { sales_28d: 4000, units_28d: 280, units_7d: 20 }),
      sku('B000000003', { sales_28d: 3000, units_28d: 280, units_7d: 10, fulfillable: 0 }),
    ];
    const r = evaluateAccount(account({ skus }), cfg(), TODAY);
    expect(r.alerts.find((a) => a.rule === 'buybox')).toMatchObject({ severity: 1 });
    const slow = r.alerts.find((a) => a.rule === 'slow_mover')!;
    expect(slow.detail).toContain('B000000002');
    expect(slow.detail).not.toContain('B000000003');
  });

  it('acts when one of the two best sellers is suppressed', () => {
    const skus = [sku('B000000001', { sales_28d: 9000 }), sku('B000000002', { sales_28d: 5000 }), sku('B000000003', { sales_28d: 1000 })];
    const top2 = evaluateAccount(account({ skus, suppressed: [{ sku: 'NP-02', asin: 'B000000002', reason: 'Missing main image' }] }), cfg(), TODAY);
    expect(top2.alerts.find((a) => a.rule === 'suppressed')).toMatchObject({ severity: 2 });
    const third = evaluateAccount(account({ skus, suppressed: [{ sku: 'NP-03', asin: 'B000000003', reason: 'Price' }] }), cfg(), TODAY);
    expect(third.alerts.find((a) => a.rule === 'suppressed')?.severity).toBe(1);
    expect(third.kpis.suppressed_n).toBe(1);
  });

  it('acts on poor account health or standing, watches fair, ignores unknown', () => {
    const h = (status: 'GOOD' | 'FAIR' | 'AT_RISK' | 'UNKNOWN', standing: string | null = null) =>
      evaluateAccount(account({ health: { status, standing_issue: standing, summary: 's', checked_at: '2026-12-17T00:05:00Z' } }), cfg(), TODAY).alerts.find(
        (a) => a.rule === 'account_health',
      );
    expect(h('AT_RISK')?.severity).toBe(2);
    expect(h('GOOD', 'under review')?.title).toBe('Account standing: under review');
    expect(h('FAIR')?.severity).toBe(1);
    expect(h('UNKNOWN')).toBeUndefined();
    expect(h('GOOD')).toBeUndefined();
  });

  it('lowers performance alerts to Watch and names an active event, keeping the numbers', () => {
    const r = evaluateAccount(
      account({ active_events: ['Holiday promo'] }, { adSales: () => 200, spend: () => 100 }),
      cfg({ acos_target: 30, acos_target_source: 'context' }),
      TODAY,
    );
    const al = r.alerts.find((a) => a.rule === 'acos')!;
    expect(al.severity).toBe(1);
    expect(al.explained_by).toEqual({ label: 'Holiday promo' });
    expect(r.kpis.acos_7d).toBe(50);
  });

  it('skips rules the brand turned off', () => {
    const r = evaluateAccount(account({ skus: [sku('B000000001', { buybox_7d: 50 })] }), cfg({ rules_off: ['buybox'] }), TODAY);
    expect(r.alerts.find((a) => a.rule === 'buybox')).toBeUndefined();
    expect(r.kpis.buybox_low_n).toBe(1);
  });

  it('never applies seller-only rules to a vendor account', () => {
    const r = evaluateAccount(
      account({ account_type: 'VC', skus: [sku('B000000001', { fulfillable: 0, buybox_7d: 10 })], suppressed: [{ sku: 'x', asin: 'B000000001', reason: '' }] }),
      cfg(),
      TODAY,
    );
    expect(r.alerts.map((a) => a.rule)).not.toEqual(expect.arrayContaining(['low_cover']));
    expect(r.alerts.map((a) => a.rule)).not.toEqual(expect.arrayContaining(['buybox', 'suppressed']));
  });
});

describe('markActedOn', () => {
  it('takes the newest brand action on or after the day the alert opened', () => {
    const actions = [
      { ts: '2026-12-16T14:00:00Z', actor: 'maria@example.com', surface: 'plugin', summary: '14 bids changed' },
      { ts: '2026-12-10T09:00:00Z', actor: 'jo@example.com', surface: 'ppc-engine', summary: 'budget raised' },
    ];
    const base = { id: '7:acos', seller_id: 7, brand_slug: 'northfield', account_name: 'N', marketplace: 'US', rule: 'acos' as const, severity: 1 as const, title: '', detail: '', money_at_stake: null, money_basis: null, explained_by: null, prompt: '' };
    expect(markActedOn({ ...base, opened_on: '2026-12-15' }, actions)?.actor).toBe('maria@example.com');
    expect(markActedOn({ ...base, opened_on: '2026-12-17' }, actions)).toBeNull();
  });
});
