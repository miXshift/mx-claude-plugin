/**
 * Portfolio dashboard warehouse reads: ONE query per data family across all
 * of the org's sellers (`SellerID IN (...)`), each over a bounded window, so
 * the cost stays flat as accounts are added (no per-account loop).
 *
 * Grain rules carried over from the SQL library:
 *  - mws_inventory_history repeats a pool's quantities on every SKU row of the
 *    pool: take MAX per (ASIN, FNSKU, InventoryCondition), then add pools up
 *    (LIB-INVENTORY-01). Merchant-fulfilled channels are not FBA stock.
 *  - business_reports_dpst_sku repeats traffic columns (PageViews,
 *    BuyBoxPercentage) on every SKU row of an ASIN-day: MAX them per ASIN-day,
 *    SUM the sales columns; Buy Box is weighted by page views and stored as a
 *    fraction (LIB-TRAFFIC-01).
 *  - campaignmetric totals already include Full-Funnel and Review Requests
 *    rows where they are loaded.
 *
 * Values are inlined only after validation (integer ids, YYYY-MM-DD dates).
 */

import { runQuery } from '../data/query-runner.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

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

/** FBA fulfillable units per ASIN on each seller's latest snapshot in the last 7 days. */
export function sqlInventoryLatest(sellerIds: number[], start: string): string {
  return `SELECT p.seller_id, p.snap AS snap, p.asin, SUM(p.fulfillable) AS fulfillable
FROM (
  SELECT h.SellerID AS seller_id, DATE_FORMAT(h.DateTime, '%Y-%m-%d') AS snap, h.ASIN AS asin,
    MAX(h.FulfillableQuantity) AS fulfillable
  FROM mws_inventory_history h
  JOIN (
    SELECT SellerID, MAX(DateTime) AS md
    FROM mws_inventory_history
    WHERE SellerID IN (${ids(sellerIds)}) AND DateTime >= ${day(start)}
    GROUP BY SellerID
  ) m ON m.SellerID = h.SellerID AND h.DateTime = m.md
  WHERE (h.FulfillmentChannel IS NULL OR h.FulfillmentChannel NOT IN ('DEFAULT', 'Merchant', 'MFN', 'FBM'))
  GROUP BY h.SellerID, DATE_FORMAT(h.DateTime, '%Y-%m-%d'), h.ASIN, h.FNSKU, h.InventoryCondition
) p
GROUP BY p.seller_id, p.snap, p.asin`;
}

/** Per ASIN: units and sales over 7 and 28 days, and page-view-weighted Buy Box over 7 days, ending `end`. */
export function sqlSkuWindows(sellerIds: number[], end: string, start28: string, start7: string): string {
  return `SELECT t.seller_id, t.asin,
  SUM(CASE WHEN t.d >= ${day(start7)} THEN t.units ELSE 0 END) AS units_7d,
  SUM(t.units) AS units_28d,
  SUM(t.sales) AS sales_28d,
  SUM(CASE WHEN t.d >= ${day(start7)} THEN t.bb * t.pv ELSE 0 END) AS bb_pv_7d,
  SUM(CASE WHEN t.d >= ${day(start7)} THEN t.pv ELSE 0 END) AS pv_7d
FROM (
  SELECT SellerID AS seller_id, ChildAsin AS asin, DATE_FORMAT(DateTime, '%Y-%m-%d') AS d,
    SUM(UnitsOrdered) AS units, SUM(Amount) AS sales,
    MAX(BuyBoxPercentage) AS bb, MAX(PageViews) AS pv
  FROM business_reports_dpst_sku
  WHERE SellerID IN (${ids(sellerIds)}) AND DateTime >= ${day(start28)} AND DateTime <= ${day(end)}
  GROUP BY SellerID, ChildAsin, DATE_FORMAT(DateTime, '%Y-%m-%d')
) t
GROUP BY t.seller_id, t.asin`;
}

export interface WarehouseData {
  ads: Map<number, Map<string, { spend: number; ad_sales: number }>>;
  retail: Map<number, Map<string, { sales: number; units: number }>>;
  limits: Map<number, { sales: { lo: number; hi: number } | null; spend: { lo: number; hi: number } | null }>;
  inventory: Map<number, { snap: string; byAsin: Map<string, number> }>;
  skus: Map<number, Array<{ asin: string; units_7d: number; units_28d: number; sales_28d: number; buybox_7d: number | null }>>;
  /** Query failures by family, so a partial board says what is missing instead of failing whole. */
  errors: Array<{ family: string; message: string }>;
}

const num = (v: unknown): number => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
};

type Runner = (sql: string) => Promise<{ ok: true; rows: Record<string, unknown>[] } | { ok: false; friendly?: string; message?: string }>;

const defaultRunner = (dataDirOverride?: string): Runner => async (sql) => {
  const r = await runQuery<Record<string, unknown>>(sql, [], { dataDirOverride, query_id: 'portfolio-snapshot' });
  return r.ok ? { ok: true, rows: r.rows } : { ok: false, friendly: r.friendly, message: r.message };
};

/**
 * Run every family. `retailEnd` is the latest retail day across the sellers
 * (computed from the retail query) and anchors the SKU windows.
 */
export async function fetchWarehouse(
  sellerIds: number[],
  today: string,
  opts: { dataDirOverride?: string; runner?: Runner } = {},
): Promise<WarehouseData & { retailEnd: string | null }> {
  const run = opts.runner ?? defaultRunner(opts.dataDirOverride);
  const out: WarehouseData = { ads: new Map(), retail: new Map(), limits: new Map(), inventory: new Map(), skus: new Map(), errors: [] };
  const start = addDaysIso(today, -45);

  const ads = await run(sqlAdsDaily(sellerIds, start));
  if (ads.ok) {
    for (const r of ads.rows) {
      const id = num(r.seller_id);
      const m = out.ads.get(id) ?? new Map();
      m.set(String(r.d), { spend: num(r.spend), ad_sales: num(r.ad_sales) });
      out.ads.set(id, m);
    }
  } else out.errors.push({ family: 'ads', message: ads.friendly ?? ads.message ?? 'query failed' });

  const retail = await run(sqlRetailDaily(sellerIds, start));
  let retailEnd: string | null = null;
  if (retail.ok) {
    for (const r of retail.rows) {
      const id = num(r.seller_id);
      const d = String(r.d);
      const m = out.retail.get(id) ?? new Map();
      m.set(d, { sales: num(r.sales), units: num(r.units) });
      out.retail.set(id, m);
      if (retailEnd === null || d > retailEnd) retailEnd = d;
    }
  } else out.errors.push({ family: 'retail', message: retail.friendly ?? retail.message ?? 'query failed' });

  const lim = await run(sqlAnomalyLimits(sellerIds));
  if (lim.ok) {
    for (const r of lim.rows) {
      const id = num(r.seller_id);
      const cur = out.limits.get(id) ?? { sales: null, spend: null };
      const pair = { lo: toFraction(r.lo, 0.025), hi: toFraction(r.hi, 0.975) };
      if (String(r.metric) === 'Sales') cur.sales = pair;
      if (String(r.metric) === 'Spend') cur.spend = pair;
      out.limits.set(id, cur);
    }
  } else out.errors.push({ family: 'normal ranges', message: lim.friendly ?? lim.message ?? 'query failed' });

  const inv = await run(sqlInventoryLatest(sellerIds, addDaysIso(today, -7)));
  if (inv.ok) {
    for (const r of inv.rows) {
      const id = num(r.seller_id);
      const cur = out.inventory.get(id) ?? { snap: String(r.snap), byAsin: new Map<string, number>() };
      cur.byAsin.set(String(r.asin).toUpperCase(), num(r.fulfillable));
      out.inventory.set(id, cur);
    }
  } else out.errors.push({ family: 'inventory', message: inv.friendly ?? inv.message ?? 'query failed' });

  if (retailEnd) {
    const sku = await run(sqlSkuWindows(sellerIds, retailEnd, addDaysIso(retailEnd, -27), addDaysIso(retailEnd, -6)));
    if (sku.ok) {
      for (const r of sku.rows) {
        const id = num(r.seller_id);
        const list = out.skus.get(id) ?? [];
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
    } else out.errors.push({ family: 'products', message: sku.friendly ?? sku.message ?? 'query failed' });
  }

  return { ...out, retailEnd };
}

function toFraction(v: unknown, fallback: number): number {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return n > 1 ? n / 100 : n;
}

function addDaysIso(d: string, n: number): string {
  return new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}
