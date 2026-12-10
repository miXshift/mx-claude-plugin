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

/** The constraint -> owner pairs the skill states, read from its own text ("`X_ONLY` gives `Y`"). */
function skillMapping(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of flat(skill).matchAll(/`([A-Z]+_ONLY)` gives `([A-Z]+)`/g)) out[m[1]] = m[2];
  return out;
}

describe('mx-amazon-inbound owner defaults (mx-ops#602)', () => {
  it('no JSON example hardcodes SELLER as an owner', () => {
    expect(skill).not.toMatch(/"(labelOwner|prepOwner)":\s*"SELLER"/);
  });

  it('the skill maps all three OwnerConstraint values, and NONE_ONLY fixtures resolve to NONE', () => {
    const map = skillMapping();
    expect(Object.keys(map).sort()).toEqual(['AMAZON_ONLY', 'NONE_ONLY', 'SELLER_ONLY']);
    expect(map).toEqual({ NONE_ONLY: 'NONE', SELLER_ONLY: 'SELLER', AMAZON_ONLY: 'AMAZON' });
    const c = PREP_DETAILS_NONE_ONLY.mskuPrepDetails[0];
    expect({ labelOwner: map[c.labelOwnerConstraint], prepOwner: map[c.prepOwnerConstraint] }).toEqual({
      labelOwner: 'NONE',
      prepOwner: 'NONE',
    });
  });

  it('A4 runs before every create, not only when the user is unsure', () => {
    const f = flat(skill);
    expect(f).toContain('run A4 for every SKU, every time');
    expect(f).not.toContain('Run A4 for the SKUs first when');
  });

  it('handles missing constraints, unknown prep, and one SKU per A4 call', () => {
    const f = flat(skill);
    expect(f).toContain('AMAZON or SELLER (never NONE)');
    expect(f).toContain('is **not** "no constraint"');
    expect(f).toContain('Never pass `--query mskus=` twice');
  });

  it('box items carry the plan owners', () => {
    expect(skill).toContain('"labelOwner": "<as on the plan>"');
    expect(flat(skill)).toContain('SAME `labelOwner` and `prepOwner` the create sent');
  });

  it('explains the common create refusals', () => {
    const f = flat(skill);
    for (const code of ['FBA_INB_0004', 'FBA_INB_0005', 'FBA_INB_0009', 'FBA_INB_0182', 'FBA_INB_0132']) {
      expect(f).toContain(code);
    }
    expect(f).toContain('No API shows the limit');
    expect(f).toContain('amazon_response.errors[]');
  });

  it('keeps the note that Amazon-owned prep can be billed', () => {
    expect(flat(skill)).toContain('can be billed per unit');
  });
});
