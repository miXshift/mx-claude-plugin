/**
 * Copy guard for the mx-amazon-amc skill's Paid Features wording.
 *
 * Skill 0.7.1 called Amazon Retail Purchases (`amazon_retail_purchases`) and
 * Flexible Shopping Insights (`conversions_all`) "paid" and told the agent to
 * let the user decide whether to enable the paid dataset, as a cost decision.
 * The AMC console now says these Paid Features stay free into 2027 (at least
 * 60 days' notice before any change): an eligible advertiser subscribes at no
 * cost, per instance, in the instance's Paid features tab.
 *
 * Skill 0.7.2 says so, for those two datasets only (other Paid Features tables
 * are not covered by that notice). A subscription is still needed on each
 * instance, so the availability checks must stay: the optionalDatasets label,
 * the get_data_source probe and its on/off reading, the dry run, the lapsed
 * subscription hint, and the measured history floor. This test pins both
 * halves, section by section.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SKILL_DIR = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'skills',
  'mx-amazon-amc',
);
const flat = (s: string) => s.replace(/\s+/g, ' ');
const skillRaw = readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf8').replace(/\r\n/g, '\n');
const skill = flat(skillRaw);
const manifest = flat(readFileSync(join(SKILL_DIR, 'skill.manifest.yaml'), 'utf8'));
const reference = flat(
  readFileSync(join(SKILL_DIR, 'references', 'amazon-retail-purchases.md'), 'utf8'),
);

/** A SKILL.md section from its heading to the next heading of the same depth. */
function section(heading: string, nextHeading: RegExp): string {
  const start = skillRaw.indexOf(heading);
  expect(start, `heading not found: ${heading}`).toBeGreaterThan(-1);
  const rest = skillRaw.slice(start + heading.length);
  const m = rest.match(nextHeading);
  return flat(heading + (m ? rest.slice(0, m.index) : rest));
}
const step4 = section('### 4. Check Paid Features datasets before promising them', /\n### /);
const audienceTables = section('### Which table, and check it exists FIRST', /\n### /);
const manifestPaid = (() => {
  const start = manifest.indexOf('Paid Features datasets:');
  expect(start).toBeGreaterThan(-1);
  const end = manifest.indexOf('AMC SQL dialect', start);
  return manifest.slice(start, end === -1 ? undefined : end);
})();

describe('mx-amazon-amc: Paid Features datasets read as free to subscribe', () => {
  it('no longer frames the datasets as paid or as a cost', () => {
    for (const text of [skill, manifest, reference]) {
      // Lower-case only: the proper name "Paid Features" is Amazon's page and stays.
      expect(text).not.toMatch(/\bpaid (AMC )?(dataset|table|feature)s?\b/);
      expect(text).not.toMatch(/\bpaid-table\b/i);
      expect(text).not.toMatch(/\*\*paid\*\*/i);
      expect(text).not.toMatch(/\bpaying for\b/i);
      expect(text).not.toMatch(/\bPAID datasets\b/);
      expect(text).not.toMatch(/a paid subscription/i);
    }
  });

  it('says free to subscribe, per instance, in the Paid features tab, with the notice caveat', () => {
    expect(step4).toMatch(/free to subscribe, per instance; turn it on in the instance's Paid features tab/);
    expect(step4).toMatch(/free into 2027/);
    expect(step4).toMatch(/at least 60 days' notice/);
    expect(step4).toMatch(/never present it as a cost to weigh, and never quote a price/);
    expect(reference).toMatch(/free to subscribe, per instance; turn it on in the instance's Paid features tab/);
    expect(reference).toMatch(/at least 60 days' notice/);
    expect(manifestPaid).toMatch(/free to subscribe, per instance, in the instance's Paid features tab/);
    expect(manifestPaid).toMatch(/at least 60 days' notice/);
    expect(manifestPaid).toMatch(/never present turning one on as a cost decision/);
  });

  it('scopes "free" to the two named datasets, not to every Paid Features table', () => {
    expect(step4).toMatch(/Amazon Retail Purchases \(`amazon_retail_purchases`\) and Flexible Shopping Insights \(`conversions_all`\)/);
    expect(skill).toMatch(
      /\| `amc\.get_instance` \|[^|]*Amazon Retail Purchases and Flexible Shopping Insights are free to subscribe, per instance/,
    );
    expect(skill).toMatch(
      /\| `bad_request` \| 12 \|[^|]*For Amazon Retail Purchases and Flexible Shopping Insights, tell the user it is free to turn on/,
    );
    expect(skill).not.toMatch(/Paid Features datasets \(free to subscribe/);
    expect(skill).not.toMatch(/the subscription is free\)/);
  });

  it('names both datasets in the audience availability table', () => {
    expect(audienceTables).toMatch(
      /`amazon_retail_purchases_for_audiences` \|[^|]*\| \*\*Paid Features\*\* \(Amazon Retail Purchases\): free to subscribe, per instance/,
    );
    expect(audienceTables).toMatch(
      /`conversions_all_for_audiences` \|[^|]*\| \*\*Paid Features\*\* \(Flexible Shopping Insights\): free to subscribe, per instance/,
    );
  });

  it('keeps the step 4 availability checks: free does not mean on', () => {
    expect(step4).toMatch(/Free does not mean on\./);
    expect(step4).toMatch(/instance\.optionalDatasets/);
    expect(step4).toMatch(/PURCHASE_RETAIL_PROGRAM/);
    expect(step4).toMatch(/The label answers neither direction on its own\./);
    expect(step4).toMatch(/isPremium: true/);
    expect(step4).toMatch(/whose detail says the data source does not exist means it cannot/);
    expect(step4).toMatch(/A `dryRun` submission/);
    expect(step4).toMatch(/suspect a lapsed subscription before rewriting the SQL/);
    expect(step4).toMatch(/SELECT MIN\(purchase_date_utc\)/);
    expect(step4).toMatch(/Never bound a window with it/);
  });

  it('keeps the audience probe and the manifest and reference checks', () => {
    expect(audienceTables).toMatch(
      /`amc\.get_data_source` for the MEASUREMENT twin \(`amazon_retail_purchases`, `conversions_all`\)/,
    );
    expect(audienceTables).toMatch(/a listing proves nothing/);
    expect(audienceTables).toMatch(/Never swap the ad-attributed table in/);
    expect(manifestPaid).toMatch(/isPremium true means on/);
    expect(manifestPaid).toMatch(/dryRun submission/);
    expect(manifestPaid).toMatch(/label is NOT a no/);
    expect(manifestPaid).toMatch(/Subscriptions are time-limited/);
    expect(manifestPaid).toMatch(/SELECT MIN\(purchase_date_utc\)/);
    expect(reference).toMatch(/Free does not mean on\./);
    expect(reference).toMatch(/A missing label is not a reliable no\./);
    expect(reference).toMatch(/suspect a lapsed subscription rather than your SQL/);
  });
});
