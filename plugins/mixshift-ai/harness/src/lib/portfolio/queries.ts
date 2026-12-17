/**
 * Portfolio dashboard warehouse reads: ONE query per data family across all
 * of the org's sellers (`SellerID IN (...)` at every level), each over a
 * bounded window, so the cost stays flat as accounts are added (no
 * per-account loop). The five families run in parallel.
 *
 * Grain rules carried over from the SQL library:
 *  - mws_inventory_history repeats a pool's quantities on every SKU row of the
 *    pool: take MAX per (ASIN, FNSKU, InventoryCondition), then add pools up
 *    (LIB-INVENTORY-01). Merchant-fulfilled channels are not FBA stock.
 *  - business_reports_dpst_sku repeats traffic columns (PageViews,
 *    BuyBoxPercentage) on every SKU row of an ASIN-day: MAX them per ASIN-day,
 *    SUM the sales columns; Buy Box is weighted by page views and stored as a
 *    fraction (LIB-TRAFFIC-01). Each seller's windows end on that seller's own
 *    latest day, so one lagging account does not distort the others.
 *  - campaignmetric totals already include Full-Funnel and Review Requests
 *    rows where they are loaded.
 *  - anomaly_detection_settings stores percentile levels as percents
 *    (97.50 / 2.50), always divided by 100 (as the daily health check does).
 *
 * Retail here is Seller Central (business reports). Vendor Central retail is
 * not read yet: the rules treat a vendor account's retail as not checked.
 *
 * Values are inlined only after validation (integer ids, YYYY-MM-DD dates).
 */

import { runQuery } from '../data/query-runner.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const FBA = "(h.FulfillmentChannel IS NULL OR h.FulfillmentChannel NOT IN ('DEFAULT', 'Merchant', 'MFN', 'FBM'))";

/** Days of history each family reads. */
export const WINDOW_DAYS = 45;

function ids(list: number[]): string {
  const clean = [...new Set(list)].filter((n) => Number.isInteger(n) && n > 0);
  if (!clean.length) throw new Error('No seller ids to query.');
  return clean.join(',');
}

function day(d: string): string {
  if (!DAY.test(d)) throw new Error(`Not a date: ${d}`);
  return `'${d}'`;
}

export function sqlAdsDaily(sellerIds: number[], start: string): string {
  return `SELECT SellerID AS seller_id, DATE_FORMAT(DateTime, '%Y-%m-%d') AS d,
  SUM(Cost) AS spend, SUM(Sales) AS ad_sales
FROM campaignmetric
WHERE SellerID IN (${ids(sellerIds)}) AND DateTime >= ${day(start)}
GROUP BY SellerID, DATE_FORMAT(DateTime, '%Y-%m-%d')`;
}

export function sqlRetailDaily(sellerIds: number[], start: string): string {
  return `SELECT SellerID AS seller_id, DATE_FORMAT(DateTime, '%Y-%m-%d') AS d,
  SUM(SalesAmount) AS sales, SUM(UnitsOrdered) AS units
FROM business_reports_dpst_date
WHERE SellerID IN (${ids(sellerIds)}) AND DateTime >= ${day(start)}
GROUP BY SellerID, DATE_FORMAT(DateTime, '%Y-%m-%d')`;
}

export function sqlAnomalyLimits(sellerIds: number[]): string {
  return `SELECT SellerID AS seller_id, Metric AS metric,
  LowerSensitivityLimit AS lo, UpperSensitivityLimit AS hi
FROM anomaly_detection_settings
WHERE SellerID IN (${ids(sellerIds)}) AND Metric IN ('Sales', 'Spend')`;
}

/** FBA fulfillable units per ASIN on each seller's latest FBA snapshot since `start`. */
export function sqlInventoryLatest(sellerIds: number[], start: string): string {
  const list = ids(sellerIds);
  return `SELECT p.seller_id, p.snap AS snap, p.asin, SUM(p.fulfillable) AS fulfillable
FROM (
  SELECT h.SellerID AS seller_id, DATE_FORMAT(h.DateTime, '%Y-%m-%d') AS snap, h.ASIN AS asin,
    MAX(h.FulfillableQuantity) AS fulfillable
  FROM mws_inventory_history h
  JOIN (
    SELECT h.SellerID, MAX(h.DateTime) AS md
    FROM mws_inventory_history h
    WHERE h.SellerID IN (${list}) AND h.DateTime >= ${day(start)} AND ${FBA}
    GROUP BY h.SellerID
  ) m ON m.SellerID = h.SellerID AND h.DateTime = m.md
  WHERE h.SellerID IN (${list}) AND ${FBA}
  GROUP BY h.SellerID, DATE_FORMAT(h.DateTime, '%Y-%m-%d'), h.ASIN, h.FNSKU, h.InventoryCondition
) p
GROUP BY p.seller_id, p.snap, p.asin`;
}

/**
 * Per seller and ASIN: units and sales over the 28 days to the seller's own
 * latest day in the SKU table, units over the last 7 of them, and Buy Box
 * share over those 7 days weighted by page views.
 */
export function sqlSkuWindows(sellerIds: number[], start: string): string {
  const list = ids(sellerIds);
  return `SELECT t.seller_id, MAX(t.end_d) AS end_d, t.asin,
  SUM(CASE WHEN t.in7 = 1 THEN t.units ELSE 0 END) AS units_7d,
  SUM(t.units) AS units_28d,
  SUM(t.sales) AS sales_28d,
  SUM(CASE WHEN t.in7 = 1 THEN t.bb * t.pv ELSE 0 END) AS bb_pv_7d,
  SUM(CASE WHEN t.in7 = 1 THEN t.pv ELSE 0 END) AS pv_7d
FROM (
  SELECT s.SellerID AS seller_id, s.ChildAsin AS asin, DATE_FORMAT(e.md, '%Y-%m-%d') AS end_d,
    CASE WHEN DATE(s.DateTime) > DATE_SUB(DATE(e.md), INTERVAL 7 DAY) THEN 1 ELSE 0 END AS in7,
    SUM(s.UnitsOrdered) AS units, SUM(s.Amount) AS sales,
    MAX(s.BuyBoxPercentage) AS bb, MAX(s.PageViews) AS pv
  FROM business_reports_dpst_sku s
  JOIN (
    SELECT SellerID, MAX(DateTime) AS md
    FROM business_reports_dpst_sku
    WHERE SellerID IN (${list}) AND DateTime >= ${day(start)}
    GROUP BY SellerID
  ) e ON e.SellerID = s.SellerID
  WHERE s.SellerID IN (${list}) AND s.DateTime >= ${day(start)}
    AND DATE(s.DateTime) > DATE_SUB(DATE(e.md), INTERVAL 28 DAY) AND DATE(s.DateTime) <= DATE(e.md)
  GROUP BY s.SellerID, s.ChildAsin, DATE(s.DateTime), DATE_FORMAT(e.md, '%Y-%m-%d'),
    CASE WHEN DATE(s.DateTime) > DATE_SUB(DATE(e.md), INTERVAL 7 DAY) THEN 1 ELSE 0 END
) t
GROUP BY t.seller_id, t.asin`;
}

export interface WarehouseData {
  ads: Map<number, Map<string, { spend: number; ad_sales: number }>>;
  retail: Map<number, Map<string, { sales: number; units: number }>>;
  limits: Map<number, { sales: { lo: number; hi: number } | null; spend: { lo: number; hi: number } | null }>;
  inventory: Map<number, { snap: string; byAsin: Map<string, number> }>;
  skus: Map<number, Array<{ asin: string; units_7d: number; units_28d: number; sales_28d: number; buybox_7d: number | null }>>;
  /** Each seller's own last day in the SKU table (the product windows end there). */
  skuEnd: Map<number, string>;
  /** Query failures by family, so a partial board says what is missing instead of failing whole. */
  errors: Array<{ family: string; message: string }>;
}

const num = (v: unknown): number => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** Percentile level stored as a percent (97.5), returned as a fraction; fallback when missing or out of range. */
export function cutoffFraction(v: unknown, fallback: number): number {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n) || n <= 0 || n > 100) return fallback;
  return n / 100;
}

type QueryResult = { ok: true; rows: Record<string, unknown>[] } | { ok: false; friendly?: string; message?: string };
export type Runner = (sql: string) => Promise<QueryResult>;

const defaultRunner = (dataDirOverride?: string): Runner => async (sql) => {
  const r = await runQuery<Record<string, unknown>>(sql, [], { dataDirOverride, query_id: 'portfolio-snapshot' });
  return r.ok ? { ok: true, rows: r.rows } : { ok: false, friendly: r.friendly, message: r.message };
};

export async function fetchWarehouse(
  sellerIds: number[],
  today: string,
  opts: { dataDirOverride?: string; runner?: Runner } = {},
): Promise<WarehouseData> {
  const run = opts.runner ?? defaultRunner(opts.dataDirOverride);
  const out: WarehouseData = { ads: new Map(), retail: new Map(), limits: new Map(), inventory: new Map(), skus: new Map(), skuEnd: new Map(), errors: [] };
  const start = addDaysIso(today, -WINDOW_DAYS);
  const safe = async (sql: string): Promise<QueryResult> => {
    try {
      return await run(sql);
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
  };
  const note = (family: string, r: QueryResult): void => {
    if (!r.ok) out.errors.push({ family, message: r.friendly ?? r.message ?? 'query failed' });
  };

  const [ads, retail, lim, inv, sku] = await Promise.all([
    safe(sqlAdsDaily(sellerIds, start)),
    safe(sqlRetailDaily(sellerIds, start)),
    safe(sqlAnomalyLimits(sellerIds)),
    safe(sqlInventoryLatest(sellerIds, start)),
    safe(sqlSkuWindows(sellerIds, start)),
  ]);

  note('ads', ads);
  if (ads.ok) {
    for (const r of ads.rows) {
      const id = num(r.seller_id);
      const m = out.ads.get(id) ?? new Map();
      m.set(String(r.d), { spend: num(r.spend), ad_sales: num(r.ad_sales) });
      out.ads.set(id, m);
    }
  }

  note('retail', retail);
  if (retail.ok) {
    for (const r of retail.rows) {
      const id = num(r.seller_id);
      const m = out.retail.get(id) ?? new Map();
      m.set(String(r.d), { sales: num(r.sales), units: num(r.units) });
      out.retail.set(id, m);
    }
  }

  note('normal ranges', lim);
  if (lim.ok) {
    for (const r of lim.rows) {
      const id = num(r.seller_id);
      const cur = out.limits.get(id) ?? { sales: null, spend: null };
      const pair = { lo: cutoffFraction(r.lo, 0.025), hi: cutoffFraction(r.hi, 0.975) };
      if (String(r.metric) === 'Sales') cur.sales = pair;
      if (String(r.metric) === 'Spend') cur.spend = pair;
      out.limits.set(id, cur);
    }
  }

  note('inventory', inv);
  if (inv.ok) {
    for (const r of inv.rows) {
      const id = num(r.seller_id);
      const cur = out.inventory.get(id) ?? { snap: String(r.snap), byAsin: new Map<string, number>() };
      cur.byAsin.set(String(r.asin).toUpperCase(), num(r.fulfillable));
      out.inventory.set(id, cur);
    }
  }

  note('products', sku);
  if (sku.ok) {
    for (const r of sku.rows) {
      const id = num(r.seller_id);
      const list = out.skus.get(id) ?? [];
      if (r.end_d) out.skuEnd.set(id, String(r.end_d));
      const pv = num(r.pv_7d);
      list.push({
        asin: String(r.asin).toUpperCase(),
        units_7d: num(r.units_7d),
        units_28d: num(r.units_28d),
        sales_28d: num(r.sales_28d),
        buybox_7d: pv > 0 ? Math.round((num(r.bb_pv_7d) / pv) * 1000) / 10 : null,
      });
      out.skus.set(id, list);
    }
  }

  return out;
}

function addDaysIso(d: string, n: number): string {
  return new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}
