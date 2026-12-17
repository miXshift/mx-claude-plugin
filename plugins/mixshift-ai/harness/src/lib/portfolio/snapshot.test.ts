import { describe, expect, it } from 'vitest';
import type { IndexBrand } from '../clients/index-schema.js';
import { sqlInventoryLatest, sqlSkuWindows, sqlAdsDaily } from './queries.js';
import { DEFAULT_CONFIG, addDays, type AccountInput } from './rules.js';
import { assembleData, boardAccounts, buildTimelineView, configFromEffective, currencyFor } from './snapshot.js';
import type { WireTimelineEvent } from '../timeline/types.js';

const acct = (seller_id: number, o: Record<string, unknown> = {}) =>
  ({
    seller_id,
    seller_name: `Seller ${seller_id}`,
    merchant_alias: '',
    account_type: 'SC',
    marketplace: 'US',
    region: 'NA',
    is_active: true,
    is_mws_user: true,
    ads_active: true,
    retail_active: true,
    ...o,
  }) as IndexBrand['accounts'][number];

const brand = (slug: string, accounts: IndexBrand['accounts']): IndexBrand =>
  ({ slug, display_name: slug.toUpperCase(), ads_active: true, retail_active: true, is_dormant: false, cold_started: false, accounts }) as IndexBrand;

describe('boardAccounts', () => {
  it('lists active SC/VC accounts once, drops retired ones and inactive rows', () => {
    const brands = [
      brand('beta', [acct(2), acct(3, { ads_active: false, retail_active: false }), acct(4, { account_type: 'DSP' })]),
      brand('alpha', [acct(1), acct(2)]),
      brand('gone', [acct(9)]),
    ];
    const retired = new Map<string, Set<number> | 'all'>([['alpha', new Set([1])], ['gone', 'all']]);
    expect(boardAccounts(brands, retired).map((a) => [a.seller_id, a.brand_slug])).toEqual([[2, 'alpha']]);
    expect(boardAccounts(brands, new Map(), new Set(['beta'])).map((a) => a.seller_id)).toEqual([2]);
  });
});

describe('configFromEffective', () => {
  it('maps the skill config, drops unknown rule ids, and keeps a missing target null', () => {
    const c = configFromEffective({ acos_target: 32, cover_watch_days: 30, top_skus: 500, rules_off: 'buybox, nonsense,slow_mover', ignored_asins: ['B000000001'] }, 'context');
    expect(c).toMatchObject({ acos_target: 32, acos_target_source: 'context', cover_watch_days: 30, top_skus: 50, rules_off: ['buybox', 'slow_mover'], ignored_asins: ['B000000001'] });
    expect(configFromEffective({}, 'context')).toMatchObject({ acos_target: null, acos_target_source: null, cover_act_days: DEFAULT_CONFIG.cover_act_days });
  });
});

describe('buildTimelineView', () => {
  const ev = (o: Partial<WireTimelineEvent>): WireTimelineEvent =>
    ({ id: 'e', brand_slug: 'alpha', family: 'action', kind: 'action.ads_change_committed', ts: '2026-12-16T10:00:00Z', actor: 'a@x.com', client_id: 'plugin', payload: {}, sensitivity: 'normal', ...o }) as WireTimelineEvent;
  const now = Date.parse('2026-12-17T00:10:00Z');
  it('sorts actions newest first, splits active from upcoming stakes, and keeps the latest note', () => {
    const v = buildTimelineView(
      [ev({ ts: '2026-12-15T10:00:00Z', payload: { summary: 'older' } }), ev({ payload: { summary: 'newer', surface: 'ppc-engine' } })],
      [
        ev({ family: 'structural', kind: 'structural.promo', ts: '2026-12-15T00:00:00Z', end_ts: '2026-12-20T00:00:00Z', interpretation: 'Holiday promo' }),
        ev({ family: 'structural', kind: 'structural.promo', ts: '2027-01-10T00:00:00Z', interpretation: 'January sale' }),
        ev({ family: 'structural', kind: 'structural.price_change', ts: '2026-11-01T00:00:00Z' }),
      ],
      [ev({ family: 'comment', kind: 'comment', ts: '2026-12-14T00:00:00Z', payload: { note: 'old note' } }), ev({ family: 'comment', kind: 'comment', payload: { note: 'new note' } })],
      now,
    );
    expect(v.actions.get('alpha')!.map((a) => [a.summary, a.surface])).toEqual([['newer', 'ppc-engine'], ['older', 'plugin']]);
    expect(v.active.get('alpha')).toEqual(['Holiday promo']);
    expect(v.upcoming.get('alpha')!.map((u) => u.label)).toEqual(['January sale']);
    expect(v.notes.get('alpha')!.text).toBe('new note');
  });
});

describe('assembleData', () => {
  const daily = (end: string, v: number) => {
    const m = new Map<string, { spend: number; ad_sales: number }>();
    for (let i = 0; i < 40; i++) m.set(addDays(end, -i), { spend: v, ad_sales: v * 4 });
    return m;
  };
  const input = (seller_id: number, through: AccountInput['through']): AccountInput => ({
    seller_id,
    brand_slug: 'alpha',
    brand_name: 'ALPHA',
    account_name: `Seller ${seller_id}`,
    marketplace: 'UK',
    account_type: 'SC',
    ads_active: true,
    retail_active: true,
    through,
    ads_daily: daily('2026-12-15', 100),
    retail_daily: new Map(),
    limits: { sales: null, spend: null },
    skus: [],
    health: null,
    suppressed: null,
    active_events: [],
    actions: [],
  });

  it('builds meta, accounts, alerts and history, carrying an alert open date forward', () => {
    const accounts = [
      { seller_id: 1, brand_slug: 'alpha', brand_name: 'ALPHA', account_name: 'Seller 1', marketplace: 'UK', account_type: 'SC', ads_active: true, retail_active: true, input: input(1, { ads: '2026-12-15', retail: null, inventory: null }), config: { ...DEFAULT_CONFIG }, managers: ['maria@x.com'] },
      { seller_id: 2, brand_slug: 'alpha', brand_name: 'ALPHA', account_name: 'Seller 2', marketplace: 'UK', account_type: 'SC', ads_active: true, retail_active: false, input: { ...input(2, { ads: '2026-12-15', retail: null, inventory: null }), retail_active: false }, config: { ...DEFAULT_CONFIG }, managers: [] },
    ];
    const { data, history } = assembleData({
      run_id: 'r1',
      generated_at: '2026-12-17T00:12:00Z',
      today: '2026-12-17',
      accounts,
      rules: [],
      timeline: buildTimelineView([], [], [], Date.parse('2026-12-17T00:12:00Z')),
      history: { alerts_open: { '1:data_stopped:feed': '2026-12-14' }, last_reports: {} },
      warnings: [],
    });
    const meta = data.meta as { counts: Record<string, number>; data_through: Record<string, unknown> };
    expect(meta.counts).toEqual({ act: 1, watch: 1, clear: 0, stopped: 1 });
    expect(meta.data_through).toEqual({ ads: '2026-12-15', retail: null, inventory: null });
    const alerts = data.alerts as Array<Record<string, unknown>>;
    expect(alerts[0]).toMatchObject({ id: '1:data_stopped:feed', opened_on: '2026-12-14', currency: 'GBP', acted_on: null });
    expect(alerts[1]).toMatchObject({ id: '2:data_stopped:retail_off', opened_on: '2026-12-17' });
    expect(history.alerts_open).toEqual({ '1:data_stopped:feed': '2026-12-14', '2:data_stopped:retail_off': '2026-12-17' });
    const first = (data.accounts as Array<Record<string, any>>)[0]!;
    expect(first.series).toHaveLength(14);
    expect(first.series.at(-1)).toEqual({ d: '2026-12-15', sales: null, spend: 100, ad_sales: 400 });
    expect(first.managers).toEqual(['maria@x.com']);
  });
});

describe('queries', () => {
  it('inlines only validated ids and dates', () => {
    expect(sqlAdsDaily([3, 3, 1], '2026-11-02')).toContain('SellerID IN (3,1)');
    expect(() => sqlAdsDaily([], '2026-11-02')).toThrow(/No seller ids/);
    expect(() => sqlAdsDaily([1], "2026-11-02' OR 1=1 --")).toThrow(/Not a date/);
    expect(sqlInventoryLatest([1], '2026-12-10')).toContain("NOT IN ('DEFAULT', 'Merchant', 'MFN', 'FBM')");
    expect(sqlSkuWindows([1], '2026-12-15', '2026-11-18', '2026-12-09')).toContain('MAX(BuyBoxPercentage)');
  });
  it('maps marketplaces to currencies', () => {
    expect([currencyFor('US'), currencyFor('United Kingdom'), currencyFor('Australia'), currencyFor('??')]).toEqual(['USD', 'GBP', 'AUD', 'USD']);
  });
});
