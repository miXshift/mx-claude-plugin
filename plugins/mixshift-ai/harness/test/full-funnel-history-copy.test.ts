/**
 * Copy guard for how far back Full-Funnel and Review Requests history goes.
 *
 * Skill text shipped through plugin 0.8.24 said these rows start "about 60
 * days before the account was first loaded". That was the first load's
 * window; a one-time backfill now reaches back to when the two ad types first
 * became available for each account, and the start date differs by account.
 * The rule lives in skill text the model applies to query results (no harness
 * code reads these rows), so this test pins the text:
 *   1. no packaged line that mentions these campaign types states a fixed
 *      history depth or a load-relative floor (whole plugin tree);
 *   2. every Full-Funnel note says where history starts, that earlier months
 *      have no rows (not zero spend), and that the rows are campaign level only;
 *   3. the monthly report's MPR-05 rule reports a month before the first row as
 *      no rows rather than as possibly missing data, and keeps the "may" hedge
 *      only for the last days of a month.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const PLUGIN_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel: string) => readFileSync(join(PLUGIN_DIR, rel), 'utf8');
const flat = (s: string) => s.replace(/\s+/g, ' ');

/** Every packaged text file under skills/ and shared/ (no build output, no deps). */
function packagedTextFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name === 'dist') continue;
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(md|ya?ml|sql|json)$/.test(name)) out.push(relative(PLUGIN_DIR, full));
    }
  };
  walk(join(PLUGIN_DIR, 'skills'));
  walk(join(PLUGIN_DIR, 'shared'));
  return out;
}

const MENTIONS = /full-funnel|full funnel|fullFunnel|review requests|reviewRequests/i;
const FLOOR = [
  /\b60[- ]days?\b/i,
  /\bsixty days\b/i,
  /first loaded/i,
  /since Amazon first reported/i,
  /entering the data/i,
];

const NOTES = [
  'shared/data-tables.yaml',
  'skills/mx-daily-health-check/SKILL.md',
  'skills/mx-max-report/SKILL.md',
  'skills/mx-monthly-report/SKILL.md',
  'skills/mx-portfolio-quick-scan/SKILL.md',
];

describe('Full-Funnel and Review Requests history wording', () => {
  it('no packaged line about these campaign types states a fixed or load-relative floor', () => {
    const hits: string[] = [];
    for (const rel of packagedTextFiles()) {
      read(rel)
        .split(/\r?\n/)
        .forEach((line, i) => {
          if (MENTIONS.test(line) && FLOOR.some((re) => re.test(line))) hits.push(`${rel}:${i + 1}`);
        });
    }
    expect(hits).toEqual([]);
  });

  it.each(NOTES)('%s says where history starts, no rows before it, campaign level only', (rel) => {
    const text = flat(read(rel));
    expect(text).toContain('first became available for the account');
    expect(text).toContain('not that their spend was zero');
    expect(text).toContain('campaign level only');
    expect(text).toContain('no ad group, keyword, target or search-term rows');
  });

  it('monthly report: a month before the first row has no rows, not maybe-missing data', () => {
    const skill = flat(read('skills/mx-monthly-report/SKILL.md'));
    const start = skill.indexOf('1d. **');
    expect(start).toBeGreaterThan(-1);
    const end = skill.indexOf('1c. **', start);
    expect(end).toBeGreaterThan(start);
    const rule = skill.slice(start, end);
    expect(rule).toContain('no rows, not zero spend');
    expect(rule).not.toMatch(/earlier days may leave these campaigns out/);
    // The trailing-days check still hedges: a month's last days may not be loaded yet.
    expect(rule).toContain('its later days may leave them out: say that they may, not that they do');
  });

  it('MPR-05 header says a month before the first row is not zero spend', () => {
    const sql = flat(read('shared/sql-library/MPR-05.sql'));
    expect(sql).toContain('first became available');
    expect(sql).toContain('not zero spend');
    expect(sql).not.toMatch(/may be missing from part of a period/);
  });
});
