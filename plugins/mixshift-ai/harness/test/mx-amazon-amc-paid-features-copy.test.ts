/**
 * Copy guard for the mx-amazon-amc skill's Paid Features wording.
 *
 * Skill 0.7.1 was written while Amazon charged for its own AMC datasets, so it
 * called Amazon Retail Purchases (`amazon_retail_purchases`) and Flexible
 * Shopping Insights (`conversions_all`) "paid" and told the agent to let the
 * user decide whether to enable the paid dataset, as a cost decision. Amazon's
 * AMC console now says these Paid Features stay free into 2027 (at least 60
 * days' notice before any change): an eligible advertiser subscribes at no
 * cost, per instance, in the instance's Paid features tab.
 *
 * Skill 0.7.2 says so. A subscription is still needed on each instance, so the
 * availability checks (the label, the get_data_source probe, the measured
 * history floor) must stay; this test pins both halves.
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
const skill = flat(readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf8'));
const manifest = flat(readFileSync(join(SKILL_DIR, 'skill.manifest.yaml'), 'utf8'));
const reference = flat(
  readFileSync(join(SKILL_DIR, 'references', 'amazon-retail-purchases.md'), 'utf8'),
);

describe('mx-amazon-amc: Paid Features datasets read as free to subscribe', () => {
  it('no longer frames the datasets as a paid cost decision', () => {
    for (const text of [skill, manifest, reference]) {
      expect(text).not.toMatch(/the paid Amazon Retail Purchases dataset/i);
      expect(text).not.toMatch(/enable the paid dataset/i);
      expect(text).not.toMatch(/\*\*paid\*\*/);
      expect(text).not.toMatch(/the paid AMC dataset/i);
      expect(text).not.toMatch(/retail purchase paid feature/i);
    }
  });

  it('says free to subscribe, per instance, in the Paid features tab, with the notice caveat', () => {
    expect(skill).toMatch(/free to subscribe, per instance; turn it on in the instance's Paid features tab/);
    expect(reference).toMatch(/free to subscribe, per instance; turn it on in the instance's Paid features tab/);
    expect(skill).toMatch(/free into 2027/);
    expect(skill).toMatch(/at least 60 days' notice/);
    expect(manifest).toMatch(/free to subscribe, per instance, in the instance's Paid features tab/);
    expect(manifest).toMatch(/never present turning one on as a cost decision/);
  });

  it('names both datasets in the audience availability table', () => {
    expect(skill).toMatch(
      /`amazon_retail_purchases_for_audiences` \|[^|]*\| \*\*Paid Features\*\* \(Amazon Retail Purchases\): free to subscribe, per instance/,
    );
    expect(skill).toMatch(
      /`conversions_all_for_audiences` \|[^|]*\| \*\*Paid Features\*\* \(Flexible Shopping Insights\): free to subscribe, per instance/,
    );
  });

  it('keeps every availability check: free does not mean on', () => {
    expect(skill).toMatch(/Free does not mean on\./);
    expect(skill).toMatch(/PURCHASE_RETAIL_PROGRAM/);
    expect(skill).toMatch(/isPremium: true/);
    expect(skill).toMatch(/--path dataSourceName=amazon_retail_purchases/);
    expect(skill).toMatch(/`amc\.get_data_source` for the MEASUREMENT twin \(`amazon_retail_purchases`, `conversions_all`\)/);
    expect(skill).toMatch(/SELECT MIN\(purchase_date_utc\)/);
    expect(reference).toMatch(/Free does not mean on\./);
    expect(reference).toMatch(/A missing label is not a reliable no\./);
  });
});
