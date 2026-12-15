import { describe, it, expect, beforeEach } from 'vitest';
import { readFile } from 'node:fs/promises';
import { parse as parseYaml } from 'yaml';

import { getQueryEntry, resetCatalogCache } from '../prefetch/sql-library.js';
import { pluginPath } from '../prefetch/plugin-root.js';
import { findReferencedParams } from '../prefetch/substitute.js';
import { buildStandardParams } from '../prefetch/params.js';
import { loadSchemaCatalog } from './schema-catalog.js';
import {
  BRAND_SALES_QUERY_IDS,
  brandSalesLabels,
  brandSalesParams,
} from '../binding/brand-sales.js';
import type { BrandContext } from '../context/schema.js';

// mx-ops#660 (option A): on a label-scoped (bound) sub-brand, every TACOS
// skill takes sales from the SKU-level brand query (business_reports_dpst_sku
// joined to each SKU's own mws_items.Brand) instead of the account-wide
// business_reports_dpst_date, says the grain, and falls back to account-wide
// only with the ACCOUNT-WIDE label and a reason.

const IDS = ['LIB-BRAND-SALES-01', 'LIB-BRAND-SALES-02'] as const;

const code = (sql: string): string =>
  sql
    .split(/\r?\n/)
    .filter((l) => !l.trim().startsWith('--'))
    .join('\n');

async function librarySql(file: string): Promise<string> {
  return readFile(pluginPath('shared', 'sql-library', file), 'utf8');
}

async function skill(name: string): Promise<string> {
  return readFile(pluginPath('skills', name, 'SKILL.md'), 'utf8');
}

/** The `-- Params:` header, continuation lines included, as a set of names. */
function headerParams(sql: string): string[] {
  const lines = sql.split(/\r?\n/);
  const start = lines.findIndex((l) => l.startsWith('-- Params:'));
  const out = new Set<string>();
  for (let i = start; i < lines.length && lines[i]!.startsWith('--'); i++) {
    if (i > start && /^-- [A-Z][a-z]+:/.test(lines[i]!)) break;
    for (const m of lines[i]!.matchAll(/:([a-z_]+)/g)) out.add(m[1]!);
  }
  return [...out].sort();
}

describe('LIB-BRAND-SALES-01 and -02 (the documented sub-brand sales query)', () => {
  beforeEach(() => resetCatalogCache());

  for (const id of IDS) {
    it(`${id} is registered and its file exists`, async () => {
      const entry = await getQueryEntry(id);
      expect(entry.file).toBe(`${id}.sql`);
      expect(entry.dispatch).toBe('sql');
      expect(await librarySql(entry.file!)).toContain(`-- ID: ${id}`);
    });

    it(`${id} labels sales at SKU grain from each SKU's own mws_items row and drops nothing`, async () => {
      const sql = code(await librarySql(`${id}.sql`));
      // One row per SKU per period from the SKU-level table.
      expect(sql).toMatch(/FROM business_reports_dpst_sku r\b/);
      expect(sql).toMatch(/GROUP BY r\.SellerID, r\.Sku, /);
      // The label comes from the SKU's own catalog row, never an ASIN join.
      expect(sql).toContain('WHERE m.SellerID = u.SellerID AND m.SKU = u.Sku');
      expect(sql).toContain('ORDER BY m.dtUpdatedOn DESC, m.ID DESC');
      expect(sql).toMatch(/LIMIT 1\)\s+AS item_id/);
      expect(sql).toContain('LEFT JOIN mws_items mi ON mi.ID = lb.item_id');
      expect(sql).not.toMatch(/\bASIN\s*=\s*\w+\.ChildAsin/i);
      expect(sql).not.toMatch(/InCatalog/);
      // The filter, the remainder and the totals.
      expect(sql).toContain('mi.Brand = :retail_brand_label');
      for (const col of ['brand_sales', 'brand_units', 'unmapped_sales', 'other_label_sales', 'sku_table_sales', 'account_sales_dpst_date', 'brand_ad_spend', 'brand_ad_sales']) {
        expect(sql, col).toMatch(new RegExp(`AS ${col}\\b`));
      }
      expect(sql).toMatch(/mi\.ID IS NULL OR mi\.Brand IS NULL OR TRIM\(mi\.Brand\) = ''/);
      // Account-wide day table beside it, for the gap.
      expect(sql).toMatch(/SUM\(d\.SalesAmount\) AS account_sales/);
      expect(sql).toMatch(/FROM business_reports_dpst_date d\b/);
      // Label spend on campaign.Brand; NULL when there is no ads label.
      expect(sql).toContain('cp.Brand = :ads_brand_label');
      expect(sql).toMatch(/CASE WHEN :ads_brand_label IS NULL THEN NULL/);
    });

    it(`${id} declares exactly the params it references`, async () => {
      const raw = await librarySql(`${id}.sql`);
      expect(headerParams(raw)).toEqual(findReferencedParams(raw).sort());
    });

    it(`${id} names only real columns of the tables it reads`, async () => {
      const catalog = await loadSchemaCatalog();
      const sql = code(await librarySql(`${id}.sql`));
      const aliases = new Map<string, string>();
      for (const m of sql.matchAll(/\b(?:FROM|JOIN)\s+([a-z_]+)\s+([a-z]+)\b/g)) {
        aliases.set(m[2]!, m[1]!);
      }
      expect(aliases.size).toBeGreaterThan(5);
      for (const m of sql.matchAll(/\b([a-z]+)\.([A-Za-z_]+)\b/g)) {
        const table = aliases.get(m[1]!);
        if (!table) continue; // a derived table's own column
        const t = catalog.get(table);
        expect(t, table).toBeDefined();
        expect(t!.columns, `${table}.${m[2]}`).toContain(m[2]);
      }
    });
  }

  it('LIB-BRAND-SALES-01 is daily and -02 takes MPR-04\'s monthly window', async () => {
    const daily = code(await librarySql('LIB-BRAND-SALES-01.sql'));
    expect(daily).toMatch(/DATE\(r\.DateTime\)\s+AS day/);
    expect(daily).toContain('r.DateTime < DATE_ADD(:end_date, INTERVAL 1 DAY)');
    const monthly = code(await librarySql('LIB-BRAND-SALES-02.sql'));
    expect(monthly).toContain("DATE_FORMAT(r.DateTime, '%Y-%m') AS month");
    const mpr04 = code(await librarySql('MPR-04.sql'));
    for (const p of [':prior_month_start', ':current_month_end', ':prior_year_month']) {
      expect(mpr04).toContain(p);
      expect(monthly).toContain(p);
    }
  });
});

const BINDING = {
  kind: 'sub_brand',
  retail_label: { source: 'mws_items.Brand', value: 'Trail Co' },
  ads_label: { source: 'campaign.Brand', value: 'TrailCo Ads' },
};

describe('brandSalesParams: labels from the binding, only when it can scope the query', () => {
  const standard = { yesterday: '2026-12-14', start_date: '2026-11-15', end_date: '2026-12-14' };

  it('passes the retail and ads labels verbatim', () => {
    expect(brandSalesLabels(BINDING)).toEqual({
      retail_brand_label: 'Trail Co',
      ads_brand_label: 'TrailCo Ads',
    });
  });

  it('gives nothing for an unbound brand, a missing retail label, or a retail label from another column', () => {
    expect(brandSalesLabels(null)).toBeNull();
    expect(brandSalesLabels(undefined)).toBeNull();
    expect(brandSalesLabels({ kind: 'sub_brand' })).toBeNull();
    expect(
      brandSalesLabels({ retail_label: { source: 'vendor_items.CustomBrand', value: 'Trail Co' } }),
    ).toBeNull();
  });

  it('sends a NULL ads label when the binding has none or it is not campaign.Brand', () => {
    expect(brandSalesLabels({ retail_label: BINDING.retail_label })!.ads_brand_label).toBeNull();
    expect(
      brandSalesLabels({
        retail_label: BINDING.retail_label,
        ads_label: { source: 'campaign.CampaignName', value: 'x' },
      })!.ads_brand_label,
    ).toBeNull();
  });

  it('starts the daily query at yesterday - 30, the first day of the health check T-30 TACOS window', () => {
    expect(brandSalesParams('LIB-BRAND-SALES-01', BINDING, standard)).toEqual({
      retail_brand_label: 'Trail Co',
      ads_brand_label: 'TrailCo Ads',
      start_date: '2026-11-14',
    });
    expect(brandSalesParams('LIB-BRAND-SALES-02', BINDING, standard)).toEqual({
      retail_brand_label: 'Trail Co',
      ads_brand_label: 'TrailCo Ads',
    });
    expect(brandSalesParams('DHC-02', BINDING, standard)).toBeNull();
    expect(brandSalesParams('LIB-BRAND-SALES-01', null, standard)).toBeNull();
  });

  it('leaves the queries short only of the label params on an unbound brand, so prefetch defers them', async () => {
    const context = {
      brand_slug: 'trail-co',
      accounts: [{ seller_id: 1, account_type: 'SC', role: 'primary' }],
    } as unknown as BrandContext;
    const params = buildStandardParams({ context, runDate: '2026-12-15' });
    for (const id of BRAND_SALES_QUERY_IDS) {
      const raw = await librarySql(`${id}.sql`);
      const missing = findReferencedParams(raw).filter((p) => !(p in params));
      expect(missing.sort(), id).toEqual(['ads_brand_label', 'retail_brand_label']);
      const bound = { ...params, ...brandSalesParams(id, BINDING, params) };
      expect(findReferencedParams(raw).filter((p) => !(p in bound)), id).toEqual([]);
    }
  });
});

describe('every TACOS skill: sub-brand sales from the SKU-level query, grain stated, ACCOUNT-WIDE fallback with a reason', () => {
  const TACOS_SKILLS: Record<string, string> = {
    'mx-daily-health-check': 'LIB-BRAND-SALES-01',
    'mx-monthly-report': 'LIB-BRAND-SALES-02',
    'mx-max-report': 'LIB-BRAND-SALES-01',
    'mx-portfolio-quick-scan': 'LIB-BRAND-SALES-01',
  };

  for (const [name, id] of Object.entries(TACOS_SKILLS)) {
    it(name, async () => {
      const text = await skill(name);
      const start = text.indexOf('**Sub-brand TACOS (label-scoped brand).**');
      expect(start, 'rule heading').toBeGreaterThan(-1);
      const rule = text.slice(start, text.indexOf('\n\n', start + 50) === -1 ? undefined : text.indexOf('\n\n', start + 50));
      expect(rule).toContain('`binding`');
      expect(rule).toContain(id);
      expect(rule).toContain('business_reports_dpst_sku');
      expect(rule).toContain('mws_items.Brand');
      expect(rule).toMatch(/SKU[- ]level sales/);
      expect(rule).toMatch(/SKU grain/);
      expect(rule).toContain('ACCOUNT-WIDE');
      expect(rule).toMatch(/reason/);
    });
  }

  it('the prefetching skills list the query, and the rules that read it name the fallback cases', async () => {
    for (const [name, id] of [['mx-daily-health-check', 'LIB-BRAND-SALES-01'], ['mx-monthly-report', 'LIB-BRAND-SALES-02']] as const) {
      const manifest = parseYaml(
        await readFile(pluginPath('skills', name, 'skill.manifest.yaml'), 'utf8'),
      ) as { sql_ids: string[]; pre_execution: { batch_plan: Array<{ parallel: string[] }> } };
      expect(manifest.sql_ids, name).toContain(id);
      expect(manifest.pre_execution.batch_plan.flatMap((r) => r.parallel), name).toContain(id);
      const text = await skill(name);
      for (const reason of ['the account is VC', 'deferred or failed', '`brand_ad_spend` is null', 'matches no SKU']) {
        expect(text, `${name}: ${reason}`).toContain(reason);
      }
      expect(text, name).toContain('Never divide');
    }
  });

  it('mx-data-explore Pattern 3c documents the query and both grains', async () => {
    const text = await skill('mx-data-explore');
    const p3c = text.slice(text.indexOf('### Pattern 3c'), text.indexOf('**Product lists for ads'));
    expect(p3c).toContain('shared/sql-library/LIB-BRAND-SALES-01.sql');
    expect(p3c).toMatch(/labels sales per ASIN/);
    expect(p3c).toMatch(/SKU grain/);
    expect(p3c).toContain('ACCOUNT-WIDE');
  });
});
