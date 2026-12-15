/**
 * Copy guard for the mx-amazon-ads skill's Sponsored Products Review Requests
 * text (mx-ops#649, check rr-ad-limit-check-649-1215). A customer's agent
 * tried to add a variation's child ASINs to a Review Requests ad group with
 * sp.create_product_ads (a v3 product ad), got 31 of 31 refusals, and then
 * told the user the ad group takes one ad only. The skill had no Review
 * Requests guidance at all. This test proves the skill now gives the op
 * order, steers ads to sp.create_review_request_ads, and says one ads[] item
 * per ASIN with many items sharing an ad group.
 *
 * The release-time drift gate (check-catalog-drift) proves every backticked id
 * exists in the gateway catalog (mx-gateway#716 added them).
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
  'mx-amazon-ads',
);
const skill = readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf8');
const manifest = readFileSync(join(SKILL_DIR, 'skill.manifest.yaml'), 'utf8');
const flat = (s: string) => s.replace(/\s+/g, ' ');

const ORDER = [
  'sp.create_review_request_campaigns',
  'sp.create_review_request_ad_groups',
  'sp.create_review_request_targets',
  'sp.create_review_request_ads',
];

function rrSection(): string {
  const start = skill.indexOf('### Sponsored Products Review Requests');
  expect(start).toBeGreaterThan(-1);
  const end = skill.indexOf('\n### ', start + 1);
  return skill.slice(start, end === -1 ? undefined : end);
}

describe('mx-amazon-ads Review Requests copy', () => {
  it('has a Review Requests section naming the create ops in build order', () => {
    const section = rrSection();
    let last = -1;
    for (const id of ORDER) {
      const at = section.indexOf(`\`${id}\``);
      expect(at, id).toBeGreaterThan(last);
      last = at;
    }
  });

  it('names the same order in the manifest notes', () => {
    const notes = flat(manifest);
    let last = -1;
    for (const id of ORDER) {
      const at = notes.indexOf(id);
      expect(at, id).toBeGreaterThan(last);
      last = at;
    }
  });

  it('sends Review Requests ads to sp.create_review_request_ads, never sp.create_product_ads', () => {
    const section = flat(rrSection());
    expect(section).toMatch(
      /Review Requests ads use `sp\.create_review_request_ads`, never `sp\.create_product_ads`/,
    );
    expect(flat(manifest)).toMatch(
      /Review Requests ads use sp\.create_review_request_ads, never sp\.create_product_ads/,
    );
    // The SP write list points away from sp.create_product_ads for RR too.
    expect(flat(skill)).toMatch(
      /`sp\.create_product_ads` is not for Review Requests ad groups/,
    );
  });

  it('says one ads[] item per ASIN, with many items sharing one ad group', () => {
    const section = flat(rrSection());
    expect(section).toMatch(/One `ads\[\]` item per ASIN/);
    expect(section).toMatch(/Many items may share one `adGroupId`/);
    expect(section).toMatch(/do not tell the user it does/);
    expect(flat(manifest)).toMatch(/One ads\[\] item per ASIN; many items may share one adGroupId/);
  });

  it('never claims a one-ad-per-ad-group limit', () => {
    for (const text of [skill, manifest]) {
      expect(flat(text)).not.toMatch(/one ad per (Review Requests )?ad group/i);
      expect(flat(text)).not.toMatch(/ONE AD PER PRODUCT/);
    }
  });
});
