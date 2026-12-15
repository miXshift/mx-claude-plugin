/**
 * Sub-brand TACOS sales (mx-ops#660, option A).
 *
 * On a label-scoped (bound) sub-brand, the account-wide revenue baselines
 * (DHC-02, MPR-04: business_reports_dpst_date) have no brand column, so a
 * TACOS built on them divides the brand's spend by the whole account's
 * sales. LIB-BRAND-SALES-01 (daily) and LIB-BRAND-SALES-02 (monthly) read
 * business_reports_dpst_sku instead, with each SKU's own mws_items.Brand,
 * and filter to the binding's labels in the query text itself.
 *
 * This is NOT the gateway label lens (lens.ts): the filter is in the
 * library SQL the client sends, not a param a named entry may or may not
 * declare, so there is no applied_params question and no lens decision is
 * recorded for these ids. The skills label the figure themselves
 * ("sub-brand TACOS, SKU-level sales").
 *
 * The params are supplied only when the binding can answer them: a retail
 * label whose source is mws_items.Brand (the Seller Central label column
 * the queries join). Otherwise nothing is added, the query's
 * :retail_brand_label is missing, and the prefetch runner records it as
 * `deferred`, which the skills read as "fall back to ACCOUNT-WIDE TACOS and
 * say why". An unbound brand therefore never runs them.
 */

import type { BindingBlock } from '../context/schema.js';

/** Library queries that take their brand labels from the binding. */
export const BRAND_SALES_QUERY_IDS: ReadonlySet<string> = new Set([
  'LIB-BRAND-SALES-01',
  'LIB-BRAND-SALES-02',
]);

/** The only retail label source the queries can filter on. */
export const BRAND_SALES_RETAIL_SOURCE = 'mws_items.Brand';

/** The only ads label source their spend columns can filter on. */
export const BRAND_SALES_ADS_SOURCE = 'campaign.Brand';

export interface BrandSalesLabels {
  retail_brand_label: string;
  /** null when the binding has no campaign.Brand ads label: the queries
   *  then return NULL brand_ad_spend, and a skill must not divide account
   *  spend by brand sales. */
  ads_brand_label: string | null;
}

/**
 * Labels for the brand-sales queries under this binding, or null when the
 * binding cannot scope them (unbound, no retail label value, or a retail
 * label from another column such as vendor_items.CustomBrand).
 */
export function brandSalesLabels(
  binding: BindingBlock | null | undefined,
): BrandSalesLabels | null {
  const retail = binding?.retail_label;
  if (!retail?.value || retail.source !== BRAND_SALES_RETAIL_SOURCE) return null;
  const ads = binding?.ads_label;
  return {
    retail_brand_label: retail.value,
    ads_brand_label: ads?.value && ads.source === BRAND_SALES_ADS_SOURCE ? ads.value : null,
  };
}

/**
 * The params to merge for one brand-sales query, or null when the binding
 * cannot scope it (leave the query's params alone so it defers).
 *
 * LIB-BRAND-SALES-01 also gets its own `start_date`: the standard window
 * starts at yesterday - 29, but the health check's T-30 TACOS window
 * (DHC-02) runs from yesterday - 30 to yesterday - 1, so the daily query
 * starts one day earlier to cover it. `end_date` stays yesterday.
 */
export function brandSalesParams(
  queryId: string,
  binding: BindingBlock | null | undefined,
  standard: Readonly<Record<string, unknown>>,
): Record<string, unknown> | null {
  if (!BRAND_SALES_QUERY_IDS.has(queryId)) return null;
  const labels = brandSalesLabels(binding);
  if (!labels) return null;
  const out: Record<string, unknown> = { ...labels };
  if (queryId === 'LIB-BRAND-SALES-01' && typeof standard.yesterday === 'string') {
    out.start_date = shiftIsoDate(standard.yesterday, -30);
  }
  return out;
}

function shiftIsoDate(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
