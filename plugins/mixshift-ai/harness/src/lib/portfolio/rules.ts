/**
 * Portfolio dashboard rules (mx-portfolio-dashboard).
 *
 * Pure evaluation: given one account's already-fetched data and its brand's
 * effective config, return the account's alerts and headline numbers. No I/O,
 * no clock reads (the caller passes `today`), so a rerun over the same inputs
 * gives the same answer and every rule is unit-testable.
 *
 * Severity follows the prototype: 0 Clear, 1 Watch, 2 Act today. Context only
 * interprets (D-047): an active structural event lowers Act today to Watch and
 * is named on the alert, but the numbers are never changed or hidden.
 */

export type Severity = 0 | 1 | 2;

export const RULE_IDS = [
  'data_stopped',
  'sales_drop',
  'spend_spike',
  'acos',
  'tacos',
  'low_cover',
  'buybox',
  'slow_mover',
  'suppressed',
  'account_health',
] as const;
export type RuleId = (typeof RULE_IDS)[number];

export const RULE_TEXT: Record<RuleId, { name: string; description: string }> = {
  data_stopped: { name: 'Data stopped', description: 'Ads, retail or inventory data has not arrived on time, or retail data is not switched on.' },
  sales_drop: { name: 'Sales drop', description: 'Daily sales fell below the account’s normal range.' },
  spend_spike: { name: 'Ad spend spike', description: 'Daily ad spend rose above the account’s normal range.' },
  acos: { name: 'ACoS over target', description: 'Last 7 days of ACoS is above the target.' },
  tacos: { name: 'TACoS over goal', description: 'Last 7 days of TACoS is above the goal.' },
  low_cover: { name: 'Low inventory', description: 'A top seller is out of stock or has few days of FBA cover left.' },
  buybox: { name: 'Buy Box share low', description: 'A top seller’s Buy Box share in the last 7 days is under the floor.' },
  slow_mover: { name: 'Slow mover', description: 'A top seller’s units in the last 7 days fell well below its rate in the 3 weeks before.' },
  suppressed: { name: 'Suppressed listing', description: 'A top seller’s listing is suppressed. Act today when it is one of the two best sellers.' },
  account_health: { name: 'Account health', description: 'Amazon rates the account’s health below good, or the account is not in normal standing.' },
};

/** Effective per-brand config, in skill units (percents are whole numbers). */
export interface PortfolioConfig {
  acos_target: number | null;
  /** 'default' marks a bootstrap placeholder target (brand context acos_target_source). */
  acos_target_source: 'context' | 'config' | 'default' | null;
  tacos_goal: number | null;
  cover_watch_days: number;
  cover_act_days: number;
  top_skus: number;
  buybox_floor: number;
  slow_mover_drop: number;
  rules_off: RuleId[];
  ignored_asins: string[];
}

export const DEFAULT_CONFIG: PortfolioConfig = {
  acos_target: null,
  acos_target_source: null,
  tacos_goal: null,
  cover_watch_days: 21,
  cover_act_days: 7,
  top_skus: 10,
  buybox_floor: 90,
  slow_mover_drop: 40,
  rules_off: [],
  ignored_asins: [],
};

/** Days after which a family counts as stopped (today minus its last day). */
export const STALE_DAYS = { ads: 2, retail: 4, inventory: 2 } as const;

/** Smallest 28-day unit count before a SKU can be called a slow mover. */
const SLOW_MOVER_MIN_UNITS_28D = 14;

export interface Range {
  lo: number;
  hi: number;
}

export interface SkuStat {
  asin: string;
  units_7d: number;
  units_28d: number;
  sales_28d: number;
  /** Buy Box share as a whole percent, page-view weighted; null when no page views. */
  buybox_7d: number | null;
  /** FBA fulfillable units on the latest snapshot; null when the ASIN is not in FBA. */
  fulfillable: number | null;
}

export interface HealthReading {
  /** Normalized: GOOD | FAIR | AT_RISK | CRITICAL | UNKNOWN. */
  status: 'GOOD' | 'FAIR' | 'AT_RISK' | 'CRITICAL' | 'UNKNOWN';
  /** Account standing is something other than normal (e.g. under review, suspended). */
  standing_issue: string | null;
  summary: string;
  checked_at: string;
}

export interface SuppressedRow {
  sku: string;
  asin: string | null;
  reason: string;
}

export interface ActivityEvent {
  ts: string;
  actor: string;
  surface: string | null;
  summary: string;
  /** Timeline event kind, e.g. action.ads_change_committed (used to group rows). */
  kind?: string;
}

export interface AccountInput {
  seller_id: number;
  brand_slug: string;
  brand_name: string;
  account_name: string;
  marketplace: string;
  account_type: string;
  ads_active: boolean;
  retail_active: boolean;
  /** Last day with rows in the window, YYYY-MM-DD, or null. */
  /** `products` is the SKU table's own last day for the account (optional). */
  through: { ads: string | null; retail: string | null; inventory: string | null; products?: string | null };
  /** Daily ads totals keyed YYYY-MM-DD. */
  ads_daily: ReadonlyMap<string, { spend: number; ad_sales: number }>;
  /** Daily retail totals keyed YYYY-MM-DD. */
  retail_daily: ReadonlyMap<string, { sales: number; units: number }>;
  /** Percentile cutoffs from anomaly_detection_settings, as fractions (0.025 / 0.975). */
  limits: { sales: { lo: number; hi: number } | null; spend: { lo: number; hi: number } | null };
  skus: SkuStat[];
  health: HealthReading | null;
  suppressed: SuppressedRow[] | null;
  /** Labels of structural events active today for the brand. */
  active_events: string[];
  /** Brand timeline action events, newest first. */
  actions: ActivityEvent[];
}

export interface Alert {
  id: string;
  seller_id: number;
  brand_slug: string;
  account_name: string;
  marketplace: string;
  rule: RuleId;
  severity: 1 | 2;
  title: string;
  detail: string;
  money_at_stake: number | null;
  money_basis: string | null;
  explained_by: { label: string } | null;
  prompt: string;
}

export interface AccountKpis {
  sales_7d: number | null;
  sales_prev_7d: number | null;
  sales_vs_normal: 'above' | 'within' | 'below' | null;
  spend_7d: number | null;
  ad_sales_7d: number | null;
  acos_7d: number | null;
  acos_target: number | null;
  acos_target_source: PortfolioConfig['acos_target_source'];
  tacos_7d: number | null;
  cover_days_min: number | null;
  out_of_stock_n: number;
  suppressed_n: number | null;
  buybox_low_n: number;
}

export interface TopSku {
  asin: string;
  units_7d: number;
  units_rate_28d: number;
  sales_28d: number;
  fulfillable: number | null;
  cover_days: number | null;
  buybox_pct: number | null;
}

export interface AccountResult {
  severity: Severity;
  alerts: Alert[];
  kpis: AccountKpis;
  stale: { ads: boolean; retail: boolean; inventory: boolean };
  normal: { sales: Range | null; spend: Range | null };
  top_skus: TopSku[];
}

// ---------------------------------------------------------------------------
// Date helpers (date-only strings, compared as UTC days)
// ---------------------------------------------------------------------------

function dayNumber(d: string): number {
  return Math.floor(Date.parse(`${d}T00:00:00Z`) / 86_400_000);
}

export function daysBetween(from: string, to: string): number {
  return dayNumber(to) - dayNumber(from);
}

export function addDays(d: string, n: number): string {
  return new Date((dayNumber(d) + n) * 86_400_000).toISOString().slice(0, 10);
}

function round(n: number, places = 2): number {
  const f = 10 ** places;
  return Math.round(n * f) / f;
}

// ---------------------------------------------------------------------------
// Normal range: percentile cutoffs over the 30 days before the evaluated day
// (linear interpolation), the same method as the daily health check.
// ---------------------------------------------------------------------------

export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return NaN;
  const pos = (sorted.length - 1) * Math.min(Math.max(p, 0), 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

/** Days with fewer than this many days of real data in the 30-day window get no normal range. */
export const MIN_RANGE_DAYS = 14;

/**
 * Percentile cutoffs over the window (missing days count as zero, a real
 * no-sales day); `daysWithData` guards new accounts, whose zero-filled window
 * would otherwise make every normal day look like a spike.
 */
export function normalRange(
  values: number[],
  limits: { lo: number; hi: number } | null,
  daysWithData: number = values.length,
): Range | null {
  if (values.length === 0 || daysWithData < MIN_RANGE_DAYS) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const lo = percentile(sorted, limits?.lo ?? 0.025);
  const hi = percentile(sorted, limits?.hi ?? 0.975);
  return { lo: round(lo), hi: round(hi) };
}

function windowValues(
  daily: ReadonlyMap<string, number>,
  endInclusive: string,
  days: number,
): number[] {
  const out: number[] = [];
  for (let i = days - 1; i >= 0; i--) {
    out.push(daily.get(addDays(endInclusive, -i)) ?? 0);
  }
  return out;
}

function daysPresent(daily: ReadonlyMap<string, number>, endInclusive: string, days: number): number {
  let n = 0;
  for (let i = 0; i < days; i++) if (daily.has(addDays(endInclusive, -i))) n++;
  return n;
}

function sumWindow(daily: ReadonlyMap<string, number>, endInclusive: string, days: number): number {
  return windowValues(daily, endInclusive, days).reduce((a, b) => a + b, 0);
}

// ---------------------------------------------------------------------------
// Copy
// ---------------------------------------------------------------------------

function where(a: AccountInput): string {
  return `${a.account_name} ${a.marketplace}`.trim();
}

function listAsins(skus: Array<{ asin: string }>, max = 3): string {
  const shown = skus.slice(0, max).map((s) => s.asin);
  const more = skus.length - shown.length;
  return more > 0 ? `${shown.join(', ')} and ${more} more` : shown.join(', ');
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

// ---------------------------------------------------------------------------
// Evaluation
// ---------------------------------------------------------------------------

/** The account's top sellers by the last 28 days of sales (ignored ASINs and SKUs with no units left out). */
export function rankTopSkus(skus: SkuStat[], cfg: PortfolioConfig): SkuStat[] {
  const ignored = new Set(cfg.ignored_asins.map((x) => x.trim().toUpperCase()));
  return [...skus]
    .filter((s) => !ignored.has(s.asin.toUpperCase()) && s.units_28d > 0)
    .sort((x, y) => y.sales_28d - x.sales_28d || x.asin.localeCompare(y.asin))
    .slice(0, Math.max(1, cfg.top_skus));
}

export function evaluateAccount(
  a: AccountInput,
  cfg: PortfolioConfig,
  today: string,
): AccountResult {
  const fmtMoney = (n: number): string => money(n, currencyFor(a.marketplace));
  const off = new Set<RuleId>(cfg.rules_off);
  const alerts: Alert[] = [];
  const add = (
    rule: RuleId,
    severity: 1 | 2,
    title: string,
    detail: string,
    prompt: string,
    money: number | null = null,
    basis: string | null = null,
    key = '',
  ): void => {
    if (off.has(rule)) return;
    alerts.push({
      id: `${a.seller_id}:${rule}${key ? `:${key}` : ''}`,
      seller_id: a.seller_id,
      brand_slug: a.brand_slug,
      account_name: a.account_name,
      marketplace: a.marketplace,
      rule,
      severity,
      title,
      detail,
      money_at_stake: money !== null && Number.isFinite(money) && money > 0 ? round(money, 0) : null,
      money_basis: money !== null && money > 0 ? basis : null,
      explained_by: null,
      prompt,
    });
  };

  const isSeller = a.account_type === 'SC';

  // --- freshness ------------------------------------------------------------
  // Retail is Seller Central business reports; a vendor account's retail is not read yet (not checked, never "stopped").
  const stale = {
    ads: a.ads_active && (a.through.ads === null || daysBetween(a.through.ads, today) > STALE_DAYS.ads),
    retail: isSeller && a.retail_active && (a.through.retail === null || daysBetween(a.through.retail, today) > STALE_DAYS.retail),
    inventory:
      a.retail_active && isSeller && a.through.inventory !== null && daysBetween(a.through.inventory, today) > STALE_DAYS.inventory,
  };
  if (stale.ads || stale.retail) {
    const fams = [stale.ads ? 'ads' : '', stale.retail ? 'retail' : ''].filter(Boolean).join(' and ');
    const last = [stale.ads ? `ads ${a.through.ads ?? 'none in the last 45 days'}` : '', stale.retail ? `retail ${a.through.retail ?? 'none in the last 45 days'}` : '']
      .filter(Boolean)
      .join(', ');
    add(
      'data_stopped',
      2,
      `Data stopped: ${fams}`,
      `No new ${fams} data has arrived on time (last day: ${last}). Amazon access may have expired, or the marketplace has no activity.`,
      `Using MixShift, check why ${where(a)} stopped getting ${fams} data and how to reconnect it.`,
      null,
      null,
      'feed',
    );
  } else if (stale.inventory) {
    add(
      'data_stopped',
      1,
      'Inventory data is late',
      `The latest FBA inventory snapshot is from ${a.through.inventory}.`,
      `Using MixShift, check why ${where(a)} FBA inventory data is late.`,
      null,
      null,
      'inventory',
    );
  }
  if (a.ads_active && !a.retail_active && isSeller) {
    add(
      'data_stopped',
      1,
      'Retail data is not switched on',
      'Ads data is coming in but retail data is not activated, so sales, inventory, Buy Box and TACoS are missing for this account.',
      `Using MixShift, explain how to activate retail data for ${where(a)}.`,
      null,
      null,
      'retail_off',
    );
  }

  // --- sales vs normal --------------------------------------------------------
  const sales = new Map<string, number>();
  for (const [d, v] of a.retail_daily) sales.set(d, v.sales);
  const spend = new Map<string, number>();
  const adSales = new Map<string, number>();
  for (const [d, v] of a.ads_daily) {
    spend.set(d, v.spend);
    adSales.set(d, v.ad_sales);
  }

  let salesNormal: Range | null = null;
  let salesVsNormal: AccountKpis['sales_vs_normal'] = null;
  if (a.through.retail && !stale.retail) {
    // Judge no later than T-2: Seller Central's newest day can still be short (as in the daily health check).
    const cap = addDays(today, -2);
    const end = a.through.retail > cap ? cap : a.through.retail;
    salesNormal = normalRange(windowValues(sales, addDays(end, -1), 30), a.limits.sales, daysPresent(sales, addDays(end, -1), 30));
    if (salesNormal) {
      const latest = sales.get(end) ?? 0;
      salesVsNormal = latest < salesNormal.lo ? 'below' : latest > salesNormal.hi ? 'above' : 'within';
      if (salesVsNormal === 'below') {
        const last3 = windowValues(sales, end, 3);
        const lowDays = last3.filter((v) => v < salesNormal!.lo).length;
        const median = percentile([...windowValues(sales, addDays(end, -1), 30)].sort((x, y) => x - y), 0.5);
        add(
          'sales_drop',
          lowDays >= 2 ? 2 : 1,
          `Sales below normal on ${end}`,
          `Sales were ${fmtMoney(latest)} against a normal range of ${fmtMoney(salesNormal.lo)} to ${fmtMoney(salesNormal.hi)}${lowDays >= 2 ? `, and ${lowDays} of the last 3 days were below it` : ''}.`,
          `Using MixShift, explain why ${where(a)} sales fell below the normal range on ${end}, by ASIN and by ad campaign.`,
          median - latest,
          'below a normal day',
        );
      }
    }
  }

  let spendNormal: Range | null = null;
  if (a.through.ads && !stale.ads) {
    const end = a.through.ads;
    spendNormal = normalRange(windowValues(spend, addDays(end, -1), 30), a.limits.spend, daysPresent(spend, addDays(end, -1), 30));
    const latest = spend.get(end) ?? 0;
    if (spendNormal && latest > spendNormal.hi) {
      const last3 = windowValues(spend, end, 3);
      const highDays = last3.filter((v) => v > spendNormal!.hi).length;
      add(
        'spend_spike',
        highDays >= 2 ? 2 : 1,
        `Ad spend above normal on ${end}`,
        `Ad spend was ${fmtMoney(latest)} against a normal range of ${fmtMoney(spendNormal.lo)} to ${fmtMoney(spendNormal.hi)}${highDays >= 2 ? `, and ${highDays} of the last 3 days were above it` : ''}.`,
        `Using MixShift, show which campaigns drove the ad spend increase on ${where(a)} on ${end}.`,
        latest - spendNormal.hi,
        'above the normal range',
      );
    }
  }

  // --- ACoS / TACoS (last 7 days) -------------------------------------------
  let spend7: number | null = null;
  let adSales7: number | null = null;
  let acos7: number | null = null;
  if (a.through.ads) {
    spend7 = round(sumWindow(spend, a.through.ads, 7));
    adSales7 = round(sumWindow(adSales, a.through.ads, 7));
    acos7 = adSales7 > 0 ? round((spend7 / adSales7) * 100, 1) : null;
  }
  const target = cfg.acos_target;
  const placeholder = cfg.acos_target_source === 'default';
  if (target !== null && acos7 !== null && spend7 !== null && adSales7 !== null && acos7 > target && !stale.ads) {
    const over = acos7 - target;
    add(
      'acos',
      over > 10 && !placeholder ? 2 : 1,
      `ACoS ${acos7}% vs ${target}% target`,
      `Over the last 7 days ACoS was ${acos7}%, ${round(over, 1)} points over the ${placeholder ? 'placeholder ' : ''}target of ${target}%.${placeholder ? ' Confirm the real target with Claude to sharpen this alert.' : ''}`,
      `Using MixShift, find the campaigns and keywords driving ACoS above ${target}% on ${where(a)} over the last 7 days and suggest bid changes.`,
      spend7 - adSales7 * (target / 100),
      'ad spend above target, last 7 days',
    );
  }

  let tacos7: number | null = null;
  let sales7: number | null = null;
  let salesPrev7: number | null = null;
  // Retail windows end no later than T-2 (the newest Seller Central day can still be short).
  const retailCap = addDays(today, -2);
  const retailEnd = a.through.retail === null ? null : a.through.retail > retailCap ? retailCap : a.through.retail;
  if (retailEnd) {
    sales7 = round(sumWindow(sales, retailEnd, 7));
    salesPrev7 = round(sumWindow(sales, addDays(retailEnd, -7), 7));
  }
  if (a.through.ads && retailEnd) {
    // Align both sides on the latest day that both families have.
    const end = daysBetween(a.through.ads, retailEnd) < 0 ? retailEnd : a.through.ads;
    const s = sumWindow(sales, end, 7);
    const sp = sumWindow(spend, end, 7);
    tacos7 = s > 0 ? round((sp / s) * 100, 1) : null;
    const goal = cfg.tacos_goal;
    if (goal !== null && tacos7 !== null && tacos7 > goal && !stale.ads && !stale.retail) {
      add(
        'tacos',
        tacos7 - goal > 5 ? 2 : 1,
        `TACoS ${tacos7}% vs ${goal}% goal`,
        `Over the 7 days to ${end}, ad spend was ${tacos7}% of total sales, ${round(tacos7 - goal, 1)} points over the goal of ${goal}%.`,
        `Using MixShift, explain why TACoS is above ${goal}% on ${where(a)} over the last 7 days, split by ad spend and total sales.`,
        sp - s * (goal / 100),
        'ad spend above goal, last 7 days',
      );
    }
  }

  // --- SKU rules (top sellers) ----------------------------------------------
  const top = rankTopSkus(a.skus, cfg);
  const rank = new Map(top.map((s, i) => [s.asin.toUpperCase(), i]));
  const daily = (s: SkuStat): number => s.sales_28d / 28;
  const coverOf = (s: SkuStat): number | null => {
    if (s.fulfillable === null) return null;
    const rate = s.units_28d / 28;
    if (rate <= 0) return null;
    return round(s.fulfillable / rate, 1);
  };

  const topSkus: TopSku[] = top.map((s) => ({
    asin: s.asin,
    units_7d: s.units_7d,
    units_rate_28d: round(s.units_28d / 28, 2),
    sales_28d: round(s.sales_28d),
    fulfillable: s.fulfillable,
    cover_days: coverOf(s),
    buybox_pct: s.buybox_7d,
  }));

  // Product rules need fresh retail windows (and, for cover, a current FBA snapshot).
  const productsFresh =
    isSeller &&
    a.retail_active &&
    !stale.retail &&
    (a.through.products == null || daysBetween(a.through.products, today) <= STALE_DAYS.retail);
  let outOfStockN = 0;
  let coverMin: number | null = null;
  if (productsFresh && a.through.inventory !== null && !stale.inventory) {
    const oos = top.filter((s) => s.fulfillable === 0);
    const low = top.filter((s) => {
      const c = coverOf(s);
      return s.fulfillable !== null && s.fulfillable > 0 && c !== null && c < cfg.cover_watch_days;
    });
    outOfStockN = oos.length;
    for (const s of top) {
      const c = s.fulfillable === 0 ? 0 : coverOf(s);
      if (c !== null) coverMin = coverMin === null ? c : Math.min(coverMin, c);
    }
    const critical = low.filter((s) => (coverOf(s) ?? Infinity) < cfg.cover_act_days);
    if (oos.length > 0 || low.length > 0) {
      const act = oos.length > 0 || critical.length > 0;
      const parts: string[] = [];
      if (oos.length) parts.push(`${plural(oos.length, 'top seller')} out of stock (${listAsins(oos)})`);
      if (low.length) {
        const lows = [...low].sort((x, y) => (coverOf(x) ?? 0) - (coverOf(y) ?? 0));
        parts.push(`${plural(low.length, 'top seller')} under ${cfg.cover_watch_days} days of cover (${lows.slice(0, 3).map((s) => `${s.asin} ${coverOf(s)} days`).join(', ')}${lows.length > 3 ? ` and ${lows.length - 3} more` : ''})`);
      }
      const atRisk = [...oos, ...critical];
      add(
        'low_cover',
        act ? 2 : 1,
        oos.length ? `Out of stock: ${plural(oos.length, 'top seller')}` : `Low cover: ${plural(low.length, 'top seller')}`,
        `${parts.join('; ')}. Cover is FBA fulfillable units over the last 28 days' daily unit rate.`,
        `Using MixShift, check FBA inventory and inbound shipments for ${listAsins([...oos, ...low])} on ${where(a)} and estimate when each runs out.`,
        atRisk.reduce((acc, s) => acc + daily(s) * 7, 0),
        'a week of sales',
      );
    }
  }

  let buyboxLowN = 0;
  if (productsFresh) {
    const lowBb = top.filter((s) => s.buybox_7d !== null && s.buybox_7d < cfg.buybox_floor);
    buyboxLowN = lowBb.length;
    if (lowBb.length) {
      add(
        'buybox',
        1,
        `Buy Box share under ${cfg.buybox_floor}% on ${plural(lowBb.length, 'top seller')}`,
        `Last 7 days: ${lowBb.slice(0, 3).map((s) => `${s.asin} ${s.buybox_7d}%`).join(', ')}${lowBb.length > 3 ? ` and ${lowBb.length - 3} more` : ''}. Shoppers who click Add to Cart may be buying from another seller.`,
        `Using MixShift, check who holds the featured offer on ${listAsins(lowBb)} on ${where(a)} and at what price compared with ours.`,
        lowBb.reduce((acc, s) => acc + daily(s) * 7 * (1 - (s.buybox_7d ?? 100) / 100), 0),
        'a week of sales without the Buy Box',
      );
    }
  }

  if (productsFresh) {
    const slow = top.filter((s) => {
      if (s.fulfillable === 0) return false; // a stock-out explains it; low_cover owns that
      if (s.units_28d < SLOW_MOVER_MIN_UNITS_28D) return false;
      const prevRate = (s.units_28d - s.units_7d) / 21;
      const rate7 = s.units_7d / 7;
      return prevRate > 0 && rate7 < prevRate * (1 - cfg.slow_mover_drop / 100);
    });
    if (slow.length) {
      add(
        'slow_mover',
        1,
        `Slow mover: ${plural(slow.length, 'top seller')}`,
        `${slow.slice(0, 3).map((s) => `${s.asin} sold ${s.units_7d} units in 7 days vs about ${round(((s.units_28d - s.units_7d) / 21) * 7, 0)} the weeks before`).join('; ')}${slow.length > 3 ? `; and ${slow.length - 3} more` : ''}.`,
        `Using MixShift, explain why sales of ${listAsins(slow)} on ${where(a)} slowed in the last 7 days: traffic, conversion, price and ads.`,
        slow.reduce((acc, s) => {
          const price = s.units_28d > 0 ? s.sales_28d / s.units_28d : 0;
          const prevRate = (s.units_28d - s.units_7d) / 21;
          return acc + Math.max(0, prevRate * 7 - s.units_7d) * price;
        }, 0),
        'a week of sales at the earlier rate',
      );
    }
  }

  // --- on-demand reports ----------------------------------------------------
  let suppressedN: number | null = null;
  if (isSeller && a.suppressed !== null) {
    suppressedN = a.suppressed.length;
    const hits = a.suppressed
      .filter((r) => r.asin !== null && rank.has(r.asin.toUpperCase()))
      .sort((x, y) => (rank.get(x.asin!.toUpperCase()) ?? 99) - (rank.get(y.asin!.toUpperCase()) ?? 99));
    if (hits.length) {
      const best = rank.get(hits[0]!.asin!.toUpperCase()) ?? 99;
      const money = hits.reduce((acc, r) => {
        const s = top.find((t) => t.asin.toUpperCase() === r.asin!.toUpperCase());
        return acc + (s ? daily(s) * 7 : 0);
      }, 0);
      add(
        'suppressed',
        best <= 1 ? 2 : 1,
        `${hits.length === 1 ? 'Top seller' : plural(hits.length, 'top seller')} suppressed`,
        `${hits.slice(0, 3).map((r) => `${r.sku}${r.asin ? ` (${r.asin})` : ''}: ${r.reason || 'reason not given'}`).join('; ')}${hits.length > 3 ? `; and ${hits.length - 3} more` : ''}. Suppressed listings are hidden from search.`,
        `Using MixShift, show why the ${where(a)} listings ${hits.slice(0, 3).map((r) => r.sku).join(', ')} are suppressed and what to fix on each.`,
        money,
        'a week of sales',
      );
    }
  }

  if (isSeller && a.health) {
    const h = a.health;
    const act = h.status === 'AT_RISK' || h.status === 'CRITICAL' || h.standing_issue !== null;
    const watch = h.status === 'FAIR';
    if (act || watch) {
      add(
        'account_health',
        act ? 2 : 1,
        h.standing_issue ? `Account standing: ${h.standing_issue}` : `Account health ${h.status.replace('_', ' ').toLowerCase()}`,
        h.summary,
        `Using MixShift, review the account health issues on ${where(a)} and what to fix first.`,
      );
    }
  }

  // --- context: an active structural event explains performance alerts ------
  if (a.active_events.length) {
    const label = a.active_events[0]!;
    for (const al of alerts) {
      if (al.rule === 'sales_drop' || al.rule === 'spend_spike' || al.rule === 'acos' || al.rule === 'tacos') {
        al.explained_by = { label };
        if (al.severity === 2) al.severity = 1;
      }
    }
  }

  alerts.sort((x, y) => y.severity - x.severity || (y.money_at_stake ?? 0) - (x.money_at_stake ?? 0) || x.id.localeCompare(y.id));
  const severity: Severity = alerts.reduce<Severity>((m, al) => (al.severity > m ? al.severity : m), 0);

  return {
    severity,
    alerts,
    stale,
    normal: { sales: salesNormal, spend: spendNormal },
    top_skus: topSkus,
    kpis: {
      sales_7d: sales7,
      sales_prev_7d: salesPrev7,
      sales_vs_normal: salesVsNormal,
      spend_7d: spend7,
      ad_sales_7d: adSales7,
      acos_7d: acos7,
      acos_target: target,
      acos_target_source: cfg.acos_target_source,
      tacos_7d: tacos7,
      cover_days_min: coverMin,
      out_of_stock_n: outOfStockN,
      suppressed_n: suppressedN,
      buybox_low_n: buyboxLowN,
    },
  };
}

/** Attach "acted on" to alerts: the newest brand action at or after the day the alert opened. */
export function markActedOn(
  alert: Alert & { opened_on: string },
  actions: ActivityEvent[],
): { ts: string; actor: string; summary: string } | null {
  const opened = Date.parse(`${alert.opened_on}T00:00:00Z`);
  const hit = actions.find((e) => Date.parse(e.ts) >= opened);
  return hit ? { ts: hit.ts, actor: hit.actor, summary: hit.summary } : null;
}

const CURRENCY: Record<string, string> = {
  US: 'USD', 'UNITED STATES': 'USD', CA: 'CAD', CANADA: 'CAD', MX: 'MXN', MEXICO: 'MXN', BR: 'BRL', BRAZIL: 'BRL',
  UK: 'GBP', GB: 'GBP', 'UNITED KINGDOM': 'GBP', DE: 'EUR', GERMANY: 'EUR', FR: 'EUR', FRANCE: 'EUR', IT: 'EUR', ITALY: 'EUR',
  ES: 'EUR', SPAIN: 'EUR', NL: 'EUR', NETHERLANDS: 'EUR', BE: 'EUR', BELGIUM: 'EUR', IE: 'EUR', IRELAND: 'EUR',
  SE: 'SEK', SWEDEN: 'SEK', PL: 'PLN', POLAND: 'PLN', TR: 'TRY', TURKEY: 'TRY', AU: 'AUD', AUSTRALIA: 'AUD',
  JP: 'JPY', JAPAN: 'JPY', SG: 'SGD', SINGAPORE: 'SGD', AE: 'AED', 'UNITED ARAB EMIRATES': 'AED', SA: 'SAR',
  'SAUDI ARABIA': 'SAR', IN: 'INR', INDIA: 'INR',
};

/** Currency of a marketplace given as a code (US) or a name (United States); USD when unknown. */
export const currencyFor = (marketplace: string): string => CURRENCY[marketplace.trim().toUpperCase()] ?? 'USD';

function money(n: number, currency: string): string {
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: 0 }).format(n);
  } catch {
    return `${Math.round(n).toLocaleString('en-US')} ${currency}`;
  }
}
