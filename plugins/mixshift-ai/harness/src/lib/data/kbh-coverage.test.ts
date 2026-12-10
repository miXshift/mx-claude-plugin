/**
 * mx-ops#83 (fb-310557): mx-keyword-bid-health reviews keyword targets only
 * (recordType 'Keyword Targeting') and never said so. On the reporter's
 * account about two thirds of trailing-30d spend sat on auto, product and SD
 * targets the review never looked at.
 *
 * This is disclosure only: KBH-04 sums trailing-30d enabled-campaign spend by
 * targeting surface, and every output states the reviewed and not-reviewed
 * shares. The keyword queries, buckets and verdict do not change.
 *
 * Runs against the REAL shipped manifest, catalog, SQL, SKILL.md and report
 * template, so the denominator query and the coverage line cannot silently
 * drop out.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { readFile } from 'node:fs/promises';

import { loadSkillManifest, resolveBatchPlan } from '../prefetch/manifest.js';
import { getQueryEntry, readQuerySql, resetCatalogCache } from '../prefetch/sql-library.js';
import { pluginPath } from '../prefetch/plugin-root.js';
import { findReferencedParams, substituteParams } from '../prefetch/substitute.js';
import { sidecarSchema } from '../sidecar/schema.js';

const KBH = 'mx-keyword-bid-health';
const KEYWORD_QUERIES = ['KBH-01', 'KBH-01a', 'KBH-02', 'KBH-03'];

/** Executable SQL only: whole-line and trailing `--` comments removed. */
const code = (sql: string): string =>
  sql
    .split(/\r?\n/)
    .map((l) => l.replace(/(^|\s)--(\s.*)?$/, ''))
    .join('\n');

/** Collapse whitespace so multi-line predicates compare as one line. */
const flat = (s: string): string => s.replace(/\s+/g, ' ').trim();

async function skillMd(): Promise<string> {
  return readFile(pluginPath('skills', KBH, 'SKILL.md'), 'utf-8');
}

/** The text of one `### ...` section of SKILL.md, up to the next `### `. */
function section(md: string, heading: string): string {
  const start = md.indexOf(heading);
  expect(start, `SKILL.md has no "${heading}" section`).toBeGreaterThanOrEqual(0);
  const next = md.indexOf('\n### ', start + heading.length);
  return md.slice(start, next === -1 ? undefined : next);
}

// ---------------------------------------------------------------------------
// Reference implementation of SKILL.md Step 2.5, used by the golden test.
// The skill runs it in the model; this copy pins the arithmetic and the line.
// ---------------------------------------------------------------------------

interface CoverageRow {
  surface: string;
  in_kbh_scope: 0 | 1;
  spend_t30: number;
  campaigns: number;
}

const SURFACE_LABEL: Record<string, string> = {
  sp_auto_targets: 'SP auto targets',
  sp_product_targets: 'SP product targets',
  sb_theme_targets: 'SB theme targets',
  sb_product_targets: 'SB product targets',
  sd_targets: 'SD targets',
  keywords_vcpm: 'keywords billed by impression',
  other_targets: 'other targets',
};

const usd = (n: number): string =>
  `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const round1 = (n: number): number => Math.round(n * 10) / 10;

function coverage(rows: CoverageRow[]): {
  line: string;
  spend_reviewed_pct?: number;
  spend_out_of_scope_pct?: number;
} {
  const total = rows.reduce((s, r) => s + r.spend_t30, 0);
  if (rows.length === 0 || total <= 0) {
    return { line: 'Coverage: no enabled-campaign spend in the last 30 days.' };
  }
  const reviewed = rows.filter((r) => r.in_kbh_scope === 1).reduce((s, r) => s + r.spend_t30, 0);
  const notReviewed = total - reviewed;
  const reviewedPct = round1((100 * reviewed) / total);
  const outPct = round1((100 * notReviewed) / total);
  if (notReviewed <= 0) {
    return {
      line: `Reviewed: SP and SB keywords, 100% of trailing-30d enabled-campaign spend (${usd(total)}).`,
      spend_reviewed_pct: 100,
      spend_out_of_scope_pct: 0,
    };
  }
  const parts = rows
    .filter((r) => r.in_kbh_scope === 0 && r.spend_t30 > 0)
    .sort((a, b) => b.spend_t30 - a.spend_t30)
    .map((r) => `${SURFACE_LABEL[r.surface] ?? r.surface} ${usd(r.spend_t30)}`);
  return {
    line:
      `Reviewed: SP and SB keywords, ${reviewedPct}% of trailing-30d enabled-campaign spend ` +
      `(${usd(reviewed)} of ${usd(total)}). Not reviewed: ${outPct}% (${usd(notReviewed)}): ` +
      `${parts.join(', ')}.`,
    spend_reviewed_pct: reviewedPct,
    spend_out_of_scope_pct: outPct,
  };
}

// Made-up figures shaped like the reported account (keywords about a third of
// spend, auto targets the largest surface). Not any tenant's data.
const GOLDEN_ROWS: CoverageRow[] = [
  { surface: 'sb_keywords', in_kbh_scope: 1, spend_t30: 7400, campaigns: 9 },
  { surface: 'sp_keywords', in_kbh_scope: 1, spend_t30: 6000, campaigns: 21 },
  { surface: 'sp_auto_targets', in_kbh_scope: 0, spend_t30: 24600, campaigns: 34 },
  { surface: 'sp_product_targets', in_kbh_scope: 0, spend_t30: 4000, campaigns: 5 },
  { surface: 'sd_targets', in_kbh_scope: 0, spend_t30: 200, campaigns: 4 },
];

const GOLDEN_LINE =
  'Reviewed: SP and SB keywords, 31.8% of trailing-30d enabled-campaign spend ' +
  '($13,400.00 of $42,200.00). Not reviewed: 68.2% ($28,800.00): ' +
  'SP auto targets $24,600.00, SP product targets $4,000.00, SD targets $200.00.';

// ---------------------------------------------------------------------------

describe('KBH-04: the coverage denominator is in the prefetch plan', () => {
  beforeEach(() => resetCatalogCache());

  it('the manifest lists KBH-04 after the four keyword queries, which are unchanged', async () => {
    const m = await loadSkillManifest(KBH);
    expect(m.sql_ids).toEqual([...KEYWORD_QUERIES, 'KBH-04']);
  });

  it('the batch plan runs KBH-04 exactly once, and keeps the keyword rounds as they were', async () => {
    const plan = resolveBatchPlan(await loadSkillManifest(KBH));
    const all = plan.flatMap((r) => r.parallel);
    expect(all.filter((id) => id === 'KBH-04')).toHaveLength(1);
    expect(plan.find((r) => r.round === 1)?.parallel).toEqual(['KBH-01', 'KBH-01a']);
    expect(plan.find((r) => r.round === 2)?.parallel).toEqual(['KBH-02', 'KBH-03', 'KBH-04']);
    expect(new Set(all)).toEqual(new Set([...KEYWORD_QUERIES, 'KBH-04']));
  });

  it('has a catalog entry consumed by the skill, run from the shipped .sql', async () => {
    const entry = await getQueryEntry('KBH-04');
    expect(entry.file).toBe('KBH-04.sql');
    expect(entry.dispatch).toBe('sql');
    expect(entry.consumers).toEqual([KBH]);
    expect(`${entry.purpose} ${entry.notes ?? ''}`).toMatch(/never sum/i);
  });
});

describe('KBH-04 SQL', () => {
  beforeEach(() => resetCatalogCache());

  it('reads every targeting row on enabled campaigns in KBH-01\'s exact window', async () => {
    const k4 = flat(code((await readQuerySql('KBH-04')).sql));
    const k1 = flat(code((await readQuerySql('KBH-01')).sql));
    for (const shared of [
      'FROM keywordtargetingmetric ktm JOIN campaign c ON c.ID = ktm.CampaignID AND c.SellerID = ktm.SellerID',
      'WHERE ktm.SellerID = :seller_id',
      'AND ktm.DateTime >= DATE_SUB(:run_date, INTERVAL :lookback_days DAY)',
      'AND ktm.DateTime < :run_date',
      "AND c.State = 'enabled'",
    ]) {
      expect(k1, `KBH-01 changed: ${shared}`).toContain(shared);
      expect(k4, shared).toContain(shared);
    }
    // No scope filter in WHERE: the denominator counts every surface.
    const where = k4.slice(k4.indexOf('WHERE'), k4.indexOf('GROUP BY'));
    expect(where).not.toMatch(/recordType/);
    expect(where).not.toMatch(/costType/);
    // One table: never summed with targetexpressionsmetric.
    expect(k4).not.toMatch(/targetexpressionsmetric/i);
    expect(k4).not.toMatch(/\bUNION\b/i);
  });

  it('marks in_kbh_scope with exactly the predicate KBH-01 reviews', async () => {
    const k4 = flat(code((await readQuerySql('KBH-04')).sql));
    const k1 = flat(code((await readQuerySql('KBH-01')).sql));
    expect(k1).toContain("AND ktm.costType IN ('cpc', '') AND ktm.recordType = 'Keyword Targeting'");
    expect(k4).toContain(
      "MAX(CASE WHEN ktm.recordType = 'Keyword Targeting' AND ktm.costType IN ('cpc', '') THEN 1 ELSE 0 END) AS in_kbh_scope",
    );
  });

  it('names every surface the report lists, and returns the columns the skill reads', async () => {
    const k4 = code((await readQuerySql('KBH-04')).sql);
    for (const s of ['sp_keywords', 'sb_keywords', 'other_keywords', ...Object.keys(SURFACE_LABEL)]) {
      expect(k4, s).toContain(`'${s}'`);
    }
    for (const col of ['AS surface', 'AS in_kbh_scope', 'AS spend_t30', 'AS campaigns']) {
      expect(k4, col).toContain(col);
    }
    expect(k4).toMatch(/GROUP BY surface/);
  });

  it('binds from the standard params only', async () => {
    const { sql } = await readQuerySql('KBH-04');
    expect(findReferencedParams(sql).sort()).toEqual(['lookback_days', 'run_date', 'seller_id']);
    const bound = substituteParams(sql, { seller_id: 7, run_date: '2026-12-10', lookback_days: 30 });
    expect(Object.keys(bound.params).sort()).toEqual(['lookback_days', 'run_date', 'seller_id']);
  });
});

describe('no keyword logic change (AC3)', () => {
  beforeEach(() => resetCatalogCache());

  it('the keyword queries still review Keyword Targeting rows only', async () => {
    for (const id of KEYWORD_QUERIES) {
      const c = code((await readQuerySql(id)).sql);
      expect(c, id).toMatch(/\.recordType = 'Keyword Targeting'/);
    }
  });

  it('the verdict rule is unchanged and coverage does not feed it', async () => {
    const s = section(await skillMd(), '### Step 7');
    expect(s).toContain('total = pullback_count + scale_count');
    expect(s).toContain('if keywords_reviewed < 5:           verdict = OBSERVATIONAL');
    expect(s).toContain('elif pullback_count > total × 0.50: verdict = RED');
    expect(s).toContain('elif pullback_count > scale_count:  verdict = YELLOW');
    expect(s).not.toMatch(/spend_reviewed_pct|spend_out_of_scope_pct/);
    expect(s).toMatch(/Neither does coverage/);
  });
});

describe('golden: the coverage line from KBH-04 rows', () => {
  it('renders both shares and the not-reviewed surfaces, largest first', () => {
    const c = coverage(GOLDEN_ROWS);
    expect(c.line).toBe(GOLDEN_LINE);
    expect(c.spend_reviewed_pct).toBe(31.8);
    expect(c.spend_out_of_scope_pct).toBe(68.2);
    expect(c.spend_reviewed_pct! + c.spend_out_of_scope_pct!).toBeCloseTo(100, 5);
  });

  it('says 100% when nothing is out of scope, and leaves the shares out when there is no spend', () => {
    const kwOnly = coverage(GOLDEN_ROWS.filter((r) => r.in_kbh_scope === 1));
    expect(kwOnly.line).toBe(
      'Reviewed: SP and SB keywords, 100% of trailing-30d enabled-campaign spend ($13,400.00).',
    );
    expect(kwOnly.spend_out_of_scope_pct).toBe(0);

    const none = coverage([]);
    expect(none.line).toBe('Coverage: no enabled-campaign spend in the last 30 days.');
    expect(none.spend_reviewed_pct).toBeUndefined();
    expect(none.spend_out_of_scope_pct).toBeUndefined();
  });

  it('the golden line has the shape SKILL.md Step 2.5 prescribes', async () => {
    const s = section(await skillMd(), '### Step 2.5');
    const template =
      'Reviewed: SP and SB keywords, X% of trailing-30d enabled-campaign spend ($A of $T). ' +
      'Not reviewed: Y% ($B): SP auto targets $..., SP product targets $..., SD targets $....';
    expect(s).toContain(template);
    // Same fixed words as the rendered golden line, numbers aside.
    const words = (l: string): string => l.replace(/\$?[\d,.]+%?|\$\.\.\.|\$[ABT]|\b[XY]%/g, '#');
    expect(words(GOLDEN_LINE)).toBe(words(template));
    for (const [surface, label] of Object.entries(SURFACE_LABEL)) {
      expect(s, surface).toContain(`\`${surface}\` "${label}"`);
    }
    expect(s).toContain('spend_reviewed_pct     = round(100 × reviewed_spend / total_spend, 1)');
    expect(s).toContain('spend_out_of_scope_pct = round(100 × not_reviewed / total_spend, 1)');
    expect(s).toContain('Coverage: no enabled-campaign spend in the last 30 days.');
  });

  it('a sidecar carrying the two shares validates', () => {
    const c = coverage(GOLDEN_ROWS);
    const parsed = sidecarSchema.safeParse({
      schema_version: 1,
      skill: KBH,
      skill_version: '0.7.0',
      brand_slug: 'summit',
      run_kind: 'per_account',
      run_at_utc: '2026-12-10T12:00:00Z',
      data_date: '2026-12-09',
      run_id: 'abc123',
      context_snapshot: {
        account_type: 'SC',
        seller_id: 7,
        primary_metric: 'ACOS',
        acos_target_pct: 25,
        attribution_window_days: 14,
      },
      sql_calls: [{ id: 'KBH-04', params_hash: 'x' }],
      headline_metrics: {
        keywords_reviewed: 120,
        spend_reviewed_pct: c.spend_reviewed_pct!,
        spend_out_of_scope_pct: c.spend_out_of_scope_pct!,
      },
      verdict: 'GREEN',
      artifacts: { report_html_path: '/tmp/r.html' },
    });
    expect(parsed.success).toBe(true);
  });
});

describe('the coverage line reaches every output', () => {
  it('SKILL.md puts it in the header, the Bottom Line, the self-review and the sidecar', async () => {
    const md = await skillMd();
    expect(section(md, '### Step 2 ')).toContain('**KBH-04**');
    expect(section(md, '### Step 6')).toMatch(/coverage line from Step 2\.5/);
    expect(section(md, '### Step 8')).toMatch(/Open with the coverage line from Step 2\.5/);
    expect(section(md, '### Step 9')).toMatch(/Coverage line \(Step 2\.5\)/);
    const s10 = section(md, '### Step 10');
    expect(s10).toContain('"spend_reviewed_pct": 0');
    expect(s10).toContain('"spend_out_of_scope_pct": 0');
    expect(s10).toContain('{"id": "KBH-04"');
    expect(md).toMatch(/1\. Header \(account, run date, coverage line,/);
  });

  it('a KBH-04 failure alone does not stop the review', async () => {
    const s = section(await skillMd(), '### Step 2 ');
    expect(s).toContain('Coverage: not measured (KBH-04 failed: <error>)');
  });

  it('the report template shows it before the tables and in the Bottom Line', async () => {
    const html = await readFile(pluginPath('skills', KBH, 'report-template.html'), 'utf-8');
    const header = html.indexOf('<div class="coverage-line">');
    expect(header).toBeGreaterThan(html.indexOf('<div class="meta">'));
    expect(header).toBeLessThan(html.indexOf('Table 1 &mdash;'));
    const bottom = html.slice(html.indexOf('<h3>Bottom Line</h3>'), html.indexOf('Table 1 &mdash;'));
    for (const block of [html.slice(header, html.indexOf('</div>', header)), bottom]) {
      expect(block).toMatch(/Reviewed: SP and SB keywords, \[X\]% of trailing-30d enabled-campaign spend/);
      expect(block).toMatch(/Not reviewed: \[Y\]%/);
    }
    expect(html).toContain('mx-keyword-bid-health v0.7.0');
  });
});
