/**
 * mx-ops#54: mx-daily-health-check called a 96% spend collapse on a day whose
 * Sponsored Products rows had not loaded. Absent campaignmetric rows summed to
 * $0.00 in DHC-01 and DHC-06, account T-1 spend read far under the lower CI
 * bound, and DHC-10's campaign-vs-keyword parity check agreed with itself
 * because both sides read the same incomplete ingest.
 *
 * The gap grew at the trailing edge (distinct SP campaigns per day 28, 28, 25,
 * 23, 0), so a presence-only check passes the first two short days.
 *
 * DHC-13 compares each CampaignType's distinct campaigns per day with its own
 * trailing 14-day baseline; SKILL.md Step 3b turns a short T-1 into an explicit
 * "data incomplete" state: T-1 shown as unavailable, never 0.00, no spend, ACoS
 * or TACoS breach, verdict OBSERVATIONAL.
 *
 * Runs against the REAL shipped manifest, catalog, SQL and SKILL.md, so the
 * gate cannot silently drop out of the prefetch or the skill text.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { readFile } from 'node:fs/promises';

import { loadSkillManifest, resolveBatchPlan } from '../prefetch/manifest.js';
import { getQueryEntry, readQuerySql, resetCatalogCache } from '../prefetch/sql-library.js';
import { pluginPath } from '../prefetch/plugin-root.js';
import { findReferencedParams, substituteParams } from '../prefetch/substitute.js';
import { sidecarSchema } from '../sidecar/schema.js';

const DHC = 'mx-daily-health-check';

/** Executable SQL only: whole-line and trailing `--` comments removed. */
const code = (sql: string): string =>
  sql
    .split(/\r?\n/)
    .map((l) => l.replace(/(^|\s)--(\s.*)?$/, ''))
    .join('\n');

/** Collapse whitespace so multi-line predicates compare as one line. */
const flat = (s: string): string => s.replace(/\s+/g, ' ').trim();

async function skillMd(): Promise<string> {
  return readFile(pluginPath('skills', DHC, 'SKILL.md'), 'utf-8');
}

/** The text of one `### ...` section of SKILL.md, up to the next `### `. */
function section(md: string, heading: string): string {
  const start = md.indexOf(heading);
  expect(start, `SKILL.md has no "${heading}" section`).toBeGreaterThanOrEqual(0);
  const next = md.indexOf('\n### ', start + heading.length);
  return md.slice(start, next === -1 ? undefined : next);
}

// ---------------------------------------------------------------------------
// Reference implementation of DHC-13 and SKILL.md Step 3b. The warehouse runs
// the SQL and the skill applies Step 3b in the model; this copy pins the rule
// against the reported shape. The SQL tests below pin that DHC-13 carries the
// same predicate.
// ---------------------------------------------------------------------------

const DAY_MS = 86_400_000;
const iso = (d: Date): string => d.toISOString().slice(0, 10);
const addDays = (isoDate: string, n: number): string =>
  iso(new Date(Date.parse(`${isoDate}T00:00:00Z`) + n * DAY_MS));

/** One CampaignType's distinct campaigns per loaded day (absent day = no rows). */
type DailyCounts = Record<string, number>;

interface GateRow {
  CampaignType: string;
  max_date: string | null;
  campaigns_t1: number;
  campaigns_t2: number;
  campaigns_t3: number;
  baseline_days: number;
  baseline_avg: number;
  baseline_min: number | null;
  short_t1: 0 | 1;
  short_t2: 0 | 1;
  short_t3: 0 | 1;
}

/** DHC-13 for one CampaignType, as the SQL computes it. */
function gateRow(type: string, counts: DailyCounts, yesterday: string): GateRow {
  const inWindow = Object.entries(counts).filter(
    ([d]) => d >= addDays(yesterday, -16) && d <= yesterday,
  );
  const baselineEnd = addDays(yesterday, -3);
  const baseline = inWindow.filter(([d]) => d <= baselineEnd).map(([, n]) => n);
  const baselineSum = baseline.reduce((s, n) => s + n, 0);
  const on = (d: string): number => inWindow.find(([k]) => k === d)?.[1] ?? 0;
  const t = [on(yesterday), on(addDays(yesterday, -1)), on(addDays(yesterday, -2))];
  const min = baseline.length ? Math.min(...baseline) : null;
  const short = (n: number): 0 | 1 =>
    baseline.length === 14 && min !== null && n < min && n < (0.9 * baselineSum) / 14 ? 1 : 0;
  return {
    CampaignType: type,
    max_date: inWindow.length ? inWindow.map(([d]) => d).sort().at(-1)! : null,
    campaigns_t1: t[0]!,
    campaigns_t2: t[1]!,
    campaigns_t3: t[2]!,
    baseline_days: baseline.length,
    baseline_avg: Math.round((baselineSum / 14) * 10) / 10,
    baseline_min: min,
    short_t1: short(t[0]!),
    short_t2: short(t[1]!),
    short_t3: short(t[2]!),
  };
}

/** A presence-only check: "is there any data for the day". What the gate replaces. */
const presenceOnly = (row: GateRow): boolean => row.campaigns_t1 > 0;

/** Step 3b rule 1: the header line for one short type, or null. */
function incompleteLine(row: GateRow, yesterday: string): string | null {
  if (row.short_t1 !== 1) return null;
  const first =
    row.short_t3 === 1 ? addDays(yesterday, -2) : row.short_t2 === 1 ? addDays(yesterday, -1) : null;
  const range = first ? `from ${first} through ${yesterday}` : `through ${yesterday}`;
  return (
    `Data incomplete for ${row.CampaignType} ${range}: ${row.campaigns_t1} campaigns reported ` +
    `vs a usual ${row.baseline_avg} (latest loaded day ${row.max_date}).`
  );
}

interface T1Assessment {
  verdict: 'GREEN' | 'RED' | 'OBSERVATIONAL';
  spend_t1: string;
  lines: string[];
  breaches: string[];
}

/**
 * Step 3b + Step 6 for account T-1 spend: the lower-CI check runs only when no
 * type is short. `gate` undefined = the pre-fix behavior (no gate at all).
 */
function assessT1(
  dhc01SpendT1: number,
  lowerCi: number,
  upperCi: number,
  gate: GateRow[] | undefined,
  yesterday: string,
): T1Assessment {
  const lines = (gate ?? []).map((r) => incompleteLine(r, yesterday)).filter((l): l is string => !!l);
  if (lines.length > 0) {
    return { verdict: 'OBSERVATIONAL', spend_t1: '--', lines, breaches: [] };
  }
  const breaches: string[] = [];
  if (dhc01SpendT1 < lowerCi) breaches.push('spend lower CI');
  if (dhc01SpendT1 > upperCi) breaches.push('spend upper CI');
  return {
    verdict: breaches.length ? 'RED' : 'GREEN',
    spend_t1: `$${dhc01SpendT1.toFixed(2)}`,
    lines,
    breaches,
  };
}

/** Step 9: a DHC-06 row's three T-1 cells. */
function dhc06T1Cells(
  row: { CampaignType: string; spend_t1: number; adsales_t1: number },
  gate: GateRow[],
): string[] {
  const g = gate.find((r) => r.CampaignType === row.CampaignType);
  if (g?.short_t1 === 1) return ['--', '--', '--'];
  const acos = row.adsales_t1 > 0 ? `${((100 * row.spend_t1) / row.adsales_t1).toFixed(1)}%` : '--';
  return [`$${row.spend_t1.toFixed(2)}`, `$${row.adsales_t1.toFixed(2)}`, acos];
}

// Made-up dates; the counts are the reported shape (AC3): 28 SP campaigns a day,
// then 25, 23 and 0 on the last three days. SB stayed complete throughout.
const LAST = '2026-11-20';
function series(values: Array<[string, number]>, baselineDays: number, perDay: number): DailyCounts {
  const out: DailyCounts = {};
  const first = values[0]![0];
  for (let i = baselineDays; i >= 1; i--) out[addDays(first, -i)] = perDay;
  for (const [d, n] of values) if (n > 0) out[d] = n; // a day with 0 campaigns has no rows
  return out;
}
const SP: DailyCounts = series(
  [
    [addDays(LAST, -3), 28],
    [addDays(LAST, -2), 25],
    [addDays(LAST, -1), 23],
    [LAST, 0],
  ],
  20,
  28,
);
const SB: DailyCounts = series([[addDays(LAST, -3), 9]], 20, 9);
for (let i = 0; i <= 3; i++) SB[addDays(LAST, -i)] = 9;

// ---------------------------------------------------------------------------

describe('DHC-13 is in the prefetch plan', () => {
  beforeEach(() => resetCatalogCache());

  it('the manifest lists DHC-13 and runs it once, in round 1 with DHC-01 and DHC-06', async () => {
    const m = await loadSkillManifest(DHC);
    expect(m.sql_ids).toContain('DHC-13');
    const plan = resolveBatchPlan(m);
    const all = plan.flatMap((r) => r.parallel);
    expect(all.filter((id) => id === 'DHC-13')).toHaveLength(1);
    const round1 = plan.find((r) => r.round === 1)!.parallel;
    expect(round1).toEqual(expect.arrayContaining(['DHC-01', 'DHC-06', 'DHC-10', 'DHC-13']));
    expect(m.version).toBe('0.3.0');
  });

  it('has a catalog entry consumed by the skill, run from the shipped .sql', async () => {
    const entry = await getQueryEntry('DHC-13');
    expect(entry.file).toBe('DHC-13.sql');
    expect(entry.dispatch).toBe('sql');
    expect(entry.consumers).toEqual([DHC]);
    expect(`${entry.purpose} ${entry.notes ?? ''}`).toMatch(/0\.00/);
  });
});

describe('DHC-13 SQL', () => {
  beforeEach(() => resetCatalogCache());

  it('counts distinct campaigns per CampaignType and day from campaignmetric, 17 days back from T-1', async () => {
    const s = flat(code((await readQuerySql('DHC-13')).sql));
    expect(s).toContain(
      'SELECT CampaignType, DateTime, COUNT(DISTINCT CampaignID) AS campaigns FROM campaignmetric ' +
        'WHERE SellerID = :seller_id AND DateTime >= DATE_SUB(:yesterday, INTERVAL 16 DAY) ' +
        'AND DateTime <= :yesterday GROUP BY CampaignType, DateTime',
    );
    expect(s).toMatch(/GROUP BY d\.CampaignType/);
    expect(s).toContain('MAX(d.DateTime) AS max_date');
  });

  it('returns every column SKILL.md Step 3b reads', async () => {
    const s = flat(code((await readQuerySql('DHC-13')).sql));
    for (const col of [
      'max_date',
      'campaigns_t1',
      'campaigns_t2',
      'campaigns_t3',
      'baseline_days',
      'baseline_avg',
      'baseline_min',
      'short_t1',
      'short_t2',
      'short_t3',
    ]) {
      expect(s, col).toContain(`AS ${col}`);
    }
  });

  it('the baseline is T-17 to T-4, so the short days do not pull it down', async () => {
    const s = flat(code((await readQuerySql('DHC-13')).sql));
    const baseline = 'd.DateTime <= DATE_SUB(:yesterday, INTERVAL 3 DAY)';
    expect(s).toContain(`ROUND(SUM(CASE WHEN ${baseline} THEN d.campaigns ELSE 0 END) / 14, 1) AS baseline_avg`);
    expect(s).toContain(`MIN(CASE WHEN ${baseline} THEN d.campaigns END) AS baseline_min`);
    expect(s).toContain(`SUM(CASE WHEN ${baseline} THEN 1 ELSE 0 END) AS baseline_days`);
  });

  it('each short flag is the Step 3b rule: 14 baseline days, under the baseline minimum and under 90% of its average', async () => {
    const s = flat(code((await readQuerySql('DHC-13')).sql));
    const baseline = 'd.DateTime <= DATE_SUB(:yesterday, INTERVAL 3 DAY)';
    const days: Array<[string, string]> = [
      ['t1', 'd.DateTime = :yesterday'],
      ['t2', 'd.DateTime = DATE_SUB(:yesterday, INTERVAL 1 DAY)'],
      ['t3', 'd.DateTime = DATE_SUB(:yesterday, INTERVAL 2 DAY)'],
    ];
    for (const [t, day] of days) {
      const n = `SUM(CASE WHEN ${day} THEN d.campaigns ELSE 0 END)`;
      expect(s, `campaigns_${t}`).toContain(`${n} AS campaigns_${t}`);
      expect(s, `short_${t}`).toContain(
        `CASE WHEN SUM(CASE WHEN ${baseline} THEN 1 ELSE 0 END) = 14 ` +
          `AND ${n} < MIN(CASE WHEN ${baseline} THEN d.campaigns END) ` +
          `AND ${n} < 0.9 * SUM(CASE WHEN ${baseline} THEN d.campaigns ELSE 0 END) / 14 ` +
          `THEN 1 ELSE 0 END AS short_${t}`,
      );
    }
  });

  it('binds from the standard params only', async () => {
    const { sql } = await readQuerySql('DHC-13');
    expect(findReferencedParams(sql).sort()).toEqual(['seller_id', 'yesterday']);
    const bound = substituteParams(sql, { seller_id: 7, yesterday: '2026-12-09' });
    expect(Object.keys(bound.params).sort()).toEqual(['seller_id', 'yesterday']);
  });
});

describe('the gate catches the progressive gap (AC3)', () => {
  it('flags 25 and 23 campaigns against a 28 baseline, where a presence-only check passes', () => {
    const d25 = gateRow('sponsoredProducts', SP, addDays(LAST, -2));
    expect(presenceOnly(d25)).toBe(true);
    expect(d25).toMatchObject({ campaigns_t1: 25, baseline_avg: 28, baseline_min: 28, short_t1: 1, short_t2: 0 });

    const d23 = gateRow('sponsoredProducts', SP, addDays(LAST, -1));
    expect(presenceOnly(d23)).toBe(true);
    expect(d23).toMatchObject({ campaigns_t1: 23, campaigns_t2: 25, short_t1: 1, short_t2: 1, short_t3: 0 });

    const d0 = gateRow('sponsoredProducts', SP, LAST);
    expect(presenceOnly(d0)).toBe(false);
    expect(d0).toMatchObject({
      campaigns_t1: 0,
      campaigns_t2: 23,
      campaigns_t3: 25,
      short_t1: 1,
      short_t2: 1,
      short_t3: 1,
      max_date: addDays(LAST, -1),
    });
  });

  it('leaves a complete type and the last full day alone', () => {
    expect(gateRow('headlineSearch', SB, LAST)).toMatchObject({ short_t1: 0, short_t2: 0, short_t3: 0, max_date: LAST });
    expect(gateRow('sponsoredProducts', SP, addDays(LAST, -3))).toMatchObject({ campaigns_t1: 28, short_t1: 0 });
  });

  it('does not flag ordinary day-to-day movement, or a type without a full baseline', () => {
    const wobble: DailyCounts = {};
    const pattern = [26, 30, 28, 27, 29, 28, 30, 26, 27, 29, 28, 30, 27, 26];
    pattern.forEach((n, i) => (wobble[addDays(LAST, -16 + i)] = n));
    wobble[addDays(LAST, -2)] = 27;
    wobble[addDays(LAST, -1)] = 28;
    wobble[LAST] = 26; // equal to the baseline minimum: not short
    expect(gateRow('sponsoredProducts', wobble, LAST).short_t1).toBe(0);
    wobble[LAST] = 25; // under the minimum and under 90% of 27.9
    expect(gateRow('sponsoredProducts', wobble, LAST).short_t1).toBe(1);

    const newType: DailyCounts = {};
    for (let i = 0; i <= 5; i++) newType[addDays(LAST, -i)] = 4;
    newType[LAST] = 0;
    delete newType[LAST];
    expect(gateRow('sponsoredDisplay', newType, LAST)).toMatchObject({ baseline_days: 3, short_t1: 0 });
  });

  it('a deliberate drop clears once the lower count reaches the baseline (three runs)', () => {
    const paused: DailyCounts = {};
    const dropDay = addDays(LAST, -6);
    for (let i = 30; i >= 0; i--) {
      const d = addDays(LAST, -i);
      paused[d] = d < dropDay ? 10 : 8;
    }
    const runs = [0, 1, 2, 3, 4].map((k) => gateRow('sponsoredDisplay', paused, addDays(dropDay, k)).short_t1);
    expect(runs).toEqual([1, 1, 1, 0, 0]);
  });
});

describe('regression: the reported day yields no anomaly and an explicit incompleteness state (AC5)', () => {
  // Reported figures: T-1 spend summed to $2.90 because SP had no rows; the
  // lower CI bound was $66.72. Amazon's own console showed the day inside the band.
  const LOWER = 66.72;
  const UPPER = 140;
  const gate = [gateRow('sponsoredProducts', SP, LAST), gateRow('headlineSearch', SB, LAST)];

  it('without the gate the same figures read as a RED spend collapse', () => {
    const before = assessT1(2.9, LOWER, UPPER, undefined, LAST);
    expect(before.verdict).toBe('RED');
    expect(before.breaches).toEqual(['spend lower CI']);
  });

  it('with the gate: no breach, T-1 unavailable, verdict OBSERVATIONAL, the type and dates named', () => {
    const after = assessT1(2.9, LOWER, UPPER, gate, LAST);
    expect(after.breaches).toEqual([]);
    expect(after.verdict).toBe('OBSERVATIONAL');
    expect(after.spend_t1).toBe('--');
    expect(after.lines).toEqual([
      `Data incomplete for sponsoredProducts from ${addDays(LAST, -2)} through ${LAST}: ` +
        `0 campaigns reported vs a usual 28 (latest loaded day ${addDays(LAST, -1)}).`,
    ]);
  });

  it('DHC-06 shows the short type as unavailable, never 0.00, and keeps the complete type', () => {
    expect(dhc06T1Cells({ CampaignType: 'sponsoredProducts', spend_t1: 0, adsales_t1: 0 }, gate)).toEqual([
      '--',
      '--',
      '--',
    ]);
    expect(dhc06T1Cells({ CampaignType: 'headlineSearch', spend_t1: 2.9, adsales_t1: 10 }, gate)).toEqual([
      '$2.90',
      '$10.00',
      '29.0%',
    ]);
  });

  it('a sidecar for the incomplete day validates without T-1 figures', () => {
    const parsed = sidecarSchema.safeParse({
      schema_version: 1,
      skill: DHC,
      skill_version: '0.3.0',
      brand_slug: 'summit',
      run_kind: 'per_account',
      run_at_utc: '2026-11-21T12:00:00Z',
      data_date: LAST,
      run_id: 'abc123',
      context_snapshot: {
        account_type: 'SC',
        seller_id: 7,
        primary_metric: 'ACOS',
        acos_target_pct: 25,
        attribution_window_days: 14,
      },
      sql_calls: [{ id: 'DHC-13', params_hash: 'x' }],
      headline_metrics: { spend_t30_avg: 90, lower_ci_spend: LOWER, incomplete_campaign_types_t1: 1 },
      verdict: 'OBSERVATIONAL',
      artifacts: { report_html_path: '/tmp/r.html' },
    });
    expect(parsed.success).toBe(true);
  });
});

describe('SKILL.md carries the gate to every output', () => {
  it('Step 3b states the rule, the line, the unavailable cells and the suppressed breaches', async () => {
    const s = flat(section(await skillMd(), '### Step 3b'));
    expect(s).toContain('short_tN = baseline_days = 14 AND campaigns_tN < baseline_min AND campaigns_tN < 0.9 × baseline_avg');
    expect(s).toContain(
      '`Data incomplete for <CampaignType> through <T-1 date>: <campaigns_t1> campaigns reported vs a usual <baseline_avg> (latest loaded day <max_date>).`',
    );
    expect(s).toContain('`Data incomplete for <CampaignType> from <first short day> through <T-1 date>`');
    expect(s).toMatch(/DHC-06: that type's T-1 is unavailable\.\*\* Render its T-1 Spend, T-1 Ad Sales and T-1 ACOS cells as `--`/);
    expect(s).toMatch(/DHC-01: account T-1 is unavailable\.\*\* Render T-1 Spend, T-1 Ad Sales and T-1 ACOS/);
    expect(s).toContain('never `$0` or `0.00`');
    expect(s).toContain('No T-1 spend, ACoS or TACoS breach is asserted that day.');
    expect(s).toContain('"No spend, ACoS or TACoS call for <T-1 date>: the day\'s data is incomplete."');
    expect(s).toContain('The verdict is `OBSERVATIONAL`, not GREEN, YELLOW or RED.');
    expect(s).toMatch(/SC TACoS T-1 uses the T-2 day \(`spend_t2`\), so it is unavailable when any type has `short_t2` = 1/);
  });

  it('Step 6 runs no T-1 breach check on an incomplete day', async () => {
    const s = flat(section(await skillMd(), '### Step 6'));
    expect(s).toContain(
      'When T-1 is incomplete, the Spend CI, ACOS CI and TACOS T-1 checks below are not run, and none of them is reported as breached or as clean.',
    );
    expect(s.indexOf('Completeness first')).toBeLessThan(s.indexOf('**Spend CI Breach:**'));
  });

  it('DHC-10 parity is never read as completeness', async () => {
    const md = flat(await skillMd());
    expect(md).toContain('Both sides read the same ingest, so parity here never shows the day is complete');
    expect(md).toContain('Never write that parity confirms the data when the completeness gate (Step 3b) found a short day.');
  });

  it('the summary table, dimensional tables, self-review, preflight and sidecar all carry it', async () => {
    const md = await skillMd();
    expect(flat(section(md, '### Step 8'))).toContain(
      'A T-1 cell the completeness gate (Step 3b) made unavailable shows `--` with "data incomplete", never `$0` or `0.0%`',
    );
    expect(flat(section(md, '### Step 9'))).toMatch(/a type with `short_t1` = 1 shows `--` \("data incomplete"\) in its three T-1 cells/);
    expect(section(md, '### Step 12')).toMatch(/Completeness gate \(Step 3b\) read/);
    expect(md).toContain('[ ] DHC-13 (completeness gate) read before any T-1 breach is asserted (Step 3b)');
    const s14 = section(md, '### Step 14');
    expect(s14).toContain('{"id": "DHC-13", "params": {"seller_id": 0, "yesterday": "YYYY-MM-DD"}}');
    expect(s14).toContain('"incomplete_campaign_types_t1": 0');
    expect(s14).toContain('"skill_version": "0.3.0"');
    expect(flat(s14)).toContain('leave out `spend_t1`, `adsales_t1` and `acos_t1` when Step 3b made them unavailable (never write `0` for them)');
    expect(s14).toMatch(/`OBSERVATIONAL` = history tier <14 days, or T-1 data incomplete \(Step 3b\)/);
  });
});
