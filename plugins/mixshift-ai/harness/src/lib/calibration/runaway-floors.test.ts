/**
 * mx-ops#235 (fb-1790910): mx-runaway-spend-check Type 2 carries two
 * materiality floors as labeled calibration fields, and Type 1 uses the
 * DHC-04 percentile cutoffs as what they are (account-level percentile
 * levels), not as per-keyword dollar or ACoS bands.
 *
 * Run against the skill's REAL shipped manifest and SKILL.md, so dropping a
 * floor, its default, or the rule that applies it fails here by name.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdir, rm, writeFile, readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { parse as parseYaml } from 'yaml';
import { prepareConfirmation, applyConfirmation } from './confirm-flow.js';
import { extractCalibration, type CalibrationManifest } from './manifest-schema.js';

const SKILL_ID = 'mx-runaway-spend-check';
const skillDir = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  '..',
  'skills',
  SKILL_ID,
);

let testDir: string;
let brandDir: string;

beforeEach(async () => {
  testDir = join(tmpdir(), `mxtest-runaway-floors-${process.pid}-${Date.now()}-${Math.random()}`);
  brandDir = join(testDir, 'clients', 'summit');
  await mkdir(brandDir, { recursive: true });
  await writeFile(
    join(brandDir, 'context.yaml'),
    ['management:', '  primary_metric: ACOS', '  acos_target_pct: 20', ''].join('\n'),
    'utf-8',
  );
});

afterEach(async () => {
  await rm(testDir, { recursive: true, force: true });
});

async function readManifest(): Promise<Record<string, unknown>> {
  return parseYaml(await readFile(join(skillDir, 'skill.manifest.yaml'), 'utf-8')) as Record<
    string,
    unknown
  >;
}

async function loadCalibration(): Promise<CalibrationManifest> {
  const cal = extractCalibration(await readManifest());
  if (!cal) throw new Error(`${SKILL_ID} has no calibration block`);
  return cal;
}

async function readSkill(): Promise<string> {
  return readFile(join(skillDir, 'SKILL.md'), 'utf-8');
}

function section(md: string, heading: string): string {
  const start = md.indexOf(heading);
  expect(start, `missing section ${heading}`).toBeGreaterThanOrEqual(0);
  const next = md.indexOf('\n## ', start + heading.length);
  const nextStep = md.indexOf('\n### ', start + heading.length);
  const ends = [next, nextStep].filter((i) => i > 0);
  return md.slice(start, ends.length ? Math.min(...ends) : undefined);
}

describe('mx-runaway-spend-check Type 2 floors (mx-ops#235)', () => {
  it('declares both floors as labeled, optional calibration fields with defaults', async () => {
    const cal = await loadCalibration();
    const byId = new Map(cal.fields.map((f) => [f.id, f]));

    const spend = byId.get('min_t1_spend');
    expect(spend?.type).toBe('float');
    expect(spend?.label).toBeTruthy();
    expect(spend?.required).toBe(false);
    expect(spend).toMatchObject({ default: 5 });

    const orders = byId.get('min_expected_orders');
    expect(orders?.type).toBe('float');
    expect(orders?.label).toBeTruthy();
    expect(orders?.required).toBe(false);
    expect(orders).toMatchObject({ default: 1 });
    expect(orders?.help).toMatch(/T-1 clicks x the keyword's T-30 conversion rate/);
  });

  it('skill config resolves both floors to their defaults, as plain numbers', async () => {
    const manifest = await loadCalibration();
    const payload = await prepareConfirmation({
      brandSlug: 'summit',
      brandName: 'Summit',
      skillId: SKILL_ID,
      manifest,
      dataDirOverride: testDir,
    });
    const shown = new Map(payload.fields.map((f) => [f.field.id, f]));
    expect(shown.get('min_t1_spend')?.source).toBe('default');
    expect(shown.get('min_expected_orders')?.source).toBe('default');

    const result = await applyConfirmation(payload, { action: 'confirm' }, { dataDirOverride: testDir });
    expect(result.status).toBe('ok');
    expect(result.effective_config.min_t1_spend).toBe(5);
    expect(result.effective_config.min_expected_orders).toBe(1);
    // The existing knobs are unchanged.
    expect(result.effective_config.acos_target).toBe(20);
  });

  it('an edit to a floor is taken as typed (not as a percent)', async () => {
    const manifest = await loadCalibration();
    const payload = await prepareConfirmation({
      brandSlug: 'summit',
      brandName: 'Summit',
      skillId: SKILL_ID,
      manifest,
      dataDirOverride: testDir,
    });
    const result = await applyConfirmation(
      payload,
      { action: 'edit', edits: { min_t1_spend: '10', min_expected_orders: '2' }, save: false },
      { dataDirOverride: testDir },
    );
    expect(result.status).toBe('ok');
    expect(result.effective_config.min_t1_spend).toBe(10);
    expect(result.effective_config.min_expected_orders).toBe(2);
  });

  it('SKILL.md Type 2 applies both floors and the expected-orders formula', async () => {
    const step4 = section(await readSkill(), '### Step 4');
    expect(step4).toContain('expected_orders_t1 = clicks_t1 × (conversions_t30 / clicks_t30)');
    expect(step4).toMatch(/AND spend_t1 >= min_t1_spend/);
    expect(step4).toMatch(/AND expected_orders_t1 >= min_expected_orders/);
    expect(step4).toMatch(/Both floors must pass/);
  });

  it('Key Constraints states the default numbers', async () => {
    const kc = section(await readSkill(), '## Key Constraints');
    expect(kc).toMatch(/`min_t1_spend` \(default 5 in the account's currency\)/);
    expect(kc).toMatch(/`min_expected_orders` \(default 1\.0\)/);
  });

  it('Step 1.5 resolves both floors with labeled defaults', async () => {
    const step15 = section(await readSkill(), '### Step 1.5');
    expect(step15).toMatch(/`min_t1_spend`[^\n]*else `5`[^\n]*default, set to sharpen/);
    expect(step15).toMatch(/`min_expected_orders`[^\n]*else `1\.0`[^\n]*default, set to sharpen/);
  });
});

describe('mx-runaway-spend-check Type 1 reads DHC-04 as percentile levels (mx-ops#235)', () => {
  it('no longer compares keyword dollars or ACoS with the cutoffs directly', async () => {
    const md = await readSkill();
    expect(md).not.toMatch(/spend_t1\s*[<>]\s*(Upper|Lower)CI_spend/);
    expect(md).not.toMatch(/acos_t1\s*>\s*UpperCI_acos/);
  });

  it('says which reading it uses, and applies the levels across keyword ratios', async () => {
    const step3 = section(await readSkill(), '### Step 3');
    expect(step3).toMatch(/percentile LEVELS/);
    expect(step3).toMatch(/nothing in the warehouse holds a per-keyword spend or ACoS band/);
    expect(step3).toContain('PERCENTILE(all spend_ratio, Spend.UpperSensitivityLimit / 100)');
    expect(step3).toContain('PERCENTILE(all acos_ratio,  ACOS.UpperSensitivityLimit  / 100)');

    const step4 = section(await readSkill(), '### Step 4');
    expect(step4).toMatch(/spend_ratio > Upper_spend_ratio/);
    expect(step4).toMatch(/acos_ratio\s+> Upper_acos_ratio/);
  });

  it('matches what DHC-04 actually returns', async () => {
    const sql = await readFile(
      join(skillDir, '..', '..', 'shared', 'sql-library', 'DHC-04.sql'),
      'utf-8',
    );
    expect(sql).toMatch(/UpperSensitivityLimit \/ LowerSensitivityLimit are percentile cutoffs/);
    expect(sql).toMatch(/one row per metric/);
  });
});

describe('mx-runaway-spend-check version bump', () => {
  it('manifest, SKILL.md front matter and sidecar skill_version agree', async () => {
    const manifest = await readManifest();
    const md = await readSkill();
    const version = manifest.version as string;
    expect(version).toBe('0.3.2');
    expect(md).toContain(`version: "${version}"`);
    expect(md).toContain(`"skill_version": "${version}"`);
  });
});
