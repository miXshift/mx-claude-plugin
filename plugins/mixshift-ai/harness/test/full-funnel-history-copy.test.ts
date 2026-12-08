/**
 * Copy guard for how far back Full-Funnel and Review Requests history goes.
 *
 * Skill text shipped through plugin 0.8.24 said these rows start "about 60
 * days before the account was first loaded". That was the first load's
 * window; a one-time backfill now reaches back to when the two ad types first
 * became available for each account, and the start date differs by account.
 * The rule lives in skill text the model applies to query results (no harness
 * code reads these rows), so this test pins the text:
 *   1. no packaged text states a fixed history depth or a load-relative floor;
 *   2. every Full-Funnel note says where history starts, that earlier months
 *      have no rows (not zero spend), and that the rows are campaign level only;
 *   3. the monthly report's MPR-05 rule reports a month before the first row as
 *      no rows rather than as possibly missing data, and keeps the "may" hedge
 *      only for the last days of a month.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PLUGIN_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel: string) => readFileSync(join(PLUGIN_DIR, rel), 'utf8');
const flat = (s: string) => s.replace(/\s+/g, ' ');

const NOTES = [
  'shared/data-tables.yaml',
  'skills/mx-daily-health-check/SKILL.md',
  'skills/mx-max-report/SKILL.md',
  'skills/mx-monthly-report/SKILL.md',
  'skills/mx-portfolio-quick-scan/SKILL.md',
];
const ALL = [...NOTES, 'shared/sql-library/MPR-05.sql', 'shared/sql-library/catalog.yaml'];

describe('Full-Funnel and Review Requests history wording', () => {
  it.each(ALL)('%s states no fixed or load-relative history floor', (rel) => {
    const text = flat(read(rel));
    expect(text).not.toMatch(/about 60 days before/i);
    expect(text).not.toMatch(/first loaded/i);
    expect(text).not.toMatch(/since Amazon first reported/i);
    expect(text).not.toMatch(/entering the data/i);
  });

  it.each(NOTES)('%s says where history starts, no rows before it, campaign level only', (rel) => {
    const text = flat(read(rel));
    expect(text).toContain(
      'Their history goes back to when these ad types first became available for the account (backfilled once)',
    );
    expect(text).toContain('not that their spend was zero');
    expect(text).toContain(
      'at campaign level only: daily campaign metrics, with no ad group, keyword, target or search-term rows',
    );
  });

  it('monthly report: a month before the first row has no rows, not maybe-missing data', () => {
    const skill = flat(read('skills/mx-monthly-report/SKILL.md'));
    const start = skill.indexOf('1d. **');
    expect(start).toBeGreaterThan(-1);
    const rule = skill.slice(start, skill.indexOf('1c. **', start));
    expect(rule).toContain('these campaign types have no rows for the earlier days: say so (no rows, not zero spend)');
    expect(rule).not.toMatch(/earlier days may leave these campaigns out/);
    // The trailing-days check still hedges: late days of a month may not be loaded yet.
    expect(rule).toContain('its later days may leave them out: say that they may, not that they do');
  });

  it('MPR-05 header says a month before the first row is not zero spend', () => {
    const sql = flat(read('shared/sql-library/MPR-05.sql'));
    expect(sql).toContain('first became available for the -- account (backfilled once)');
    expect(sql).toContain('which is not zero spend');
  });
});
