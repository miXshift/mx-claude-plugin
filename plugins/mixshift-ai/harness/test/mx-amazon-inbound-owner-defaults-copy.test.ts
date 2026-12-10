/**
 * Copy guard for the mx-amazon-inbound skill's label/prep owner rule
 * (mx-ops#602). The create examples used to hardcode SELLER for both owners, so
 * Amazon refused a plan for any SKU whose prep details allow only NONE. This
 * test is the fixture walk-through: a SKU whose prep details say NONE_ONLY for
 * both owners must get NONE on the create, and the skill must say the prep
 * lookup runs before every create and explain the common refusals.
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
  'mx-amazon-inbound',
);
const skill = readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf8').replace(/\r\n/g, '\n');
const flat = (s: string) => s.replace(/\s+/g, ' ');

/** Prep details as Amazon returns them for a made-up SKU that needs no label and no prep. */
const PREP_DETAILS_NONE_ONLY = {
  mskuPrepDetails: [
    {
      msku: 'EXAMPLE-SKU-1',
      prepCategory: 'NONE',
      prepTypes: ['ITEM_NO_PREP'],
      prepOwnerConstraint: 'NONE_ONLY',
      labelOwnerConstraint: 'NONE_ONLY',
      allOwnersConstraint: 'MUST_MATCH',
    },
  ],
};

describe('mx-amazon-inbound owner defaults (mx-ops#602)', () => {
  it('no JSON example hardcodes SELLER as an owner', () => {
    expect(skill).not.toMatch(/"(labelOwner|prepOwner)":\s*"SELLER"/);
  });

  it('the fixture constraint maps to NONE and the skill says so', () => {
    const c = PREP_DETAILS_NONE_ONLY.mskuPrepDetails[0];
    expect(c.labelOwnerConstraint).toBe('NONE_ONLY');
    expect(c.prepOwnerConstraint).toBe('NONE_ONLY');
    const f = flat(skill);
    expect(f).toContain('`NONE_ONLY` gives `NONE`');
    expect(f).toContain('"labelOwner": "NONE", "prepOwner": "NONE"');
  });

  it('A4 runs before every create, not only when the user is unsure', () => {
    const f = flat(skill);
    expect(f).toContain('run A4 for every SKU, every time');
    expect(f).not.toContain('Run A4 for the SKUs first when');
  });

  it('explains the common create refusals', () => {
    const f = flat(skill);
    for (const code of ['FBA_INB_0004', 'FBA_INB_0005', 'FBA_INB_0009', 'FBA_INB_0182', 'FBA_INB_0132']) {
      expect(f).toContain(code);
    }
    expect(f).toContain('No API shows the limit');
  });

  it('keeps the note that Amazon-owned prep can be billed', () => {
    expect(flat(skill)).toContain('can be billed per unit');
  });
});
