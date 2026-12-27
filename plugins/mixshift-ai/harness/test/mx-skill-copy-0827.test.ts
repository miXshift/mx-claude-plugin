/**
 * Copy guard for the DSP forecast, location lookup, portfolio and shelf review
 * text (mx-ops#751, #779, #780, #781). Each line pins the one sentence that
 * stops a wrong answer, not the wording around it.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SKILLS = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'skills');
const skill = (id: string) => readFileSync(join(SKILLS, id, 'SKILL.md'), 'utf8').replace(/\s+/g, ' ');

describe('skill copy: DSP forecast, portfolios, shelf reviews', () => {
  it('the DSP forecast says paused line items need the what-if, and to read error first', () => {
    const s = skill('mx-amazon-dsp');
    expect(s).toContain('dsp.retrieve_campaign_forecast');
    expect(s).toMatch(/ORDER_FORECAST_NO_ACTIVE_LINES` comes with placeholder numbers: never quote/);
    expect(s).toContain('"replanningSettings":{"adGroups":[{"adGroupId":"<id>","state":"ENABLED"}]}');
    expect(s).toMatch(/Read `error` first/);
    expect(s).toContain("The confidence still answers for the **order's** flight budget");
  });

  it('a country id comes from dsp.list_geo_locations, never from the planning search', () => {
    const s = skill('mx-amazon-dsp');
    expect(s).toMatch(/dsp\.list_geo_locations.*`category` is `COUNTRY`/);
    expect(s).toContain('Do not use an id from `dsp.search_us_locations`');
    expect(s).not.toContain('MixShift has no lookup from a country name');
  });

  it('a portfolio cap is explained before the user confirms', () => {
    const s = skill('mx-amazon-ads');
    for (const op of ['portfolios.create', 'portfolios.update', 'portfolios.budget_usage']) expect(s).toContain(op);
    expect(s).toMatch(/stops \*\*every\*\* campaign in the portfolio/);
    expect(s).toContain('say "no cap", never the number');
    expect(s).toContain('cannot take a campaign out of every portfolio');
  });

  it('an old page token means start over, never resend it', () => {
    const s = skill('mx-amazon-retail');
    expect(s).toContain('`Next token has expired` means start over from the first page without a');
    expect(s).toContain('`Invalid nextToken` means the token was cut or changed');
    expect(s).toContain("use each window's `postedBefore` as the next window's `postedAfter`");
  });

  it('bid recommendations translate the target types sp.list_targets returns', () => {
    const s = skill('mx-amazon-ads');
    for (const [from, to] of [['QUERY_HIGH_REL_MATCHES', 'CLOSE_MATCH'], ['QUERY_BROAD_REL_MATCHES', 'LOOSE_MATCH'], ['ASIN_SUBSTITUTE_RELATED', 'SUBSTITUTES'], ['ASIN_ACCESSORY_RELATED', 'COMPLEMENTS'], ['ASIN_SAME_AS', 'PAT_ASIN']]) {
      expect(s).toContain(`| \`${from}\` | \`${to}\``);
    }
  });

  it('0 stars with 0 reviews is not read as no reviews', () => {
    expect(skill('mx-amazon-shelf')).toContain('or both null, is not proof of "no reviews".');
  });
});
