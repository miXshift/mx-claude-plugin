/**
 * mx-ops#236 (fb-1790912): mx-keyword-bid-health cut a keyword to the full
 * ratio on one click with no order, because "no ad sales = all spend is
 * excess" had no minimum-evidence floor in front of it, and the T-7 numbers
 * the skill already pulls never gated a cut.
 *
 * Runs against the skill's REAL shipped manifest, SKILL.md and report
 * template, so the floor field, its labeled default, the watch routing, the
 * T-7 pace gate and the worked example cannot silently drop out.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdir, rm, writeFile, readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { parse as parseYaml } from 'yaml';
import { prepareConfirmation, applyConfirmation } from './confirm-flow.js';
import { extractCalibration, type CalibrationManifest } from './manifest-schema.js';

const KBH = 'mx-keyword-bid-health';
const skillDir = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  '..',
  'skills',
  KBH,
);

async function loadCalibration(): Promise<CalibrationManifest> {
  const raw = await readFile(join(skillDir, 'skill.manifest.yaml'), 'utf-8');
  const cal = extractCalibration(parseYaml(raw));
  if (!cal) throw new Error(`${KBH} has no calibration block`);
  return cal;
}

async function skillMd(): Promise<string> {
  return readFile(join(skillDir, 'SKILL.md'), 'utf-8');
}

/** The text of one `### Step ...` section of SKILL.md, up to the next `### `. */
function section(md: string, heading: string): string {
  const start = md.indexOf(heading);
  expect(start, `SKILL.md has no "${heading}" section`).toBeGreaterThanOrEqual(0);
  const next = md.indexOf('\n### ', start + heading.length);
  return md.slice(start, next === -1 ? undefined : next);
}

let testDir: string;
let brandDir: string;

beforeEach(async () => {
  testDir = join(tmpdir(), `mxtest-kbh-floor-${process.pid}-${Date.now()}-${Math.random()}`);
  brandDir = join(testDir, 'clients', 'summit');
  await mkdir(brandDir, { recursive: true });
});

afterEach(async () => {
  await rm(testDir, { recursive: true, force: true });
});

describe('mx-keyword-bid-health: minimum-evidence floor calibration fields', () => {
  it('the card carries labeled floor fields with defaults (10 clicks, 2x target cost per order)', async () => {
    const fields = (await loadCalibration()).fields;
    const clicks = fields.find((f) => f.id === 'min_evidence_clicks');
    const multiple = fields.find((f) => f.id === 'min_evidence_cpo_multiple');

    expect(clicks).toMatchObject({ type: 'int', default: 10, required: false });
    expect(clicks?.label).toMatch(/Evidence floor/);
    expect(multiple).toMatchObject({ type: 'float', default: 2, required: false });
    expect(multiple?.label).toMatch(/Evidence floor/);
  });

  it('a brand that set nothing runs on the defaults, and confirm writes nothing', async () => {
    await writeFile(
      join(brandDir, 'context.yaml'),
      'management:\n  primary_metric: ACOS\n  acos_target_pct: 25\n',
      'utf-8',
    );
    const payload = await prepareConfirmation({
      brandSlug: 'summit',
      brandName: 'Summit',
      skillId: KBH,
      manifest: await loadCalibration(),
      dataDirOverride: testDir,
    });
    const result = await applyConfirmation(payload, { action: 'confirm' }, { dataDirOverride: testDir });
    expect(result.status).toBe('ok');
    expect(result.effective_config).toMatchObject({
      acos_target: 25,
      min_evidence_clicks: 10,
      min_evidence_cpo_multiple: 2,
    });
  });

  it('a brand can sharpen the floor on the card', async () => {
    const payload = await prepareConfirmation({
      brandSlug: 'summit',
      brandName: 'Summit',
      skillId: KBH,
      manifest: await loadCalibration(),
      dataDirOverride: testDir,
    });
    const result = await applyConfirmation(
      payload,
      { action: 'edit', edits: { min_evidence_clicks: '15', min_evidence_cpo_multiple: '3' }, save: false },
      { dataDirOverride: testDir },
    );
    expect(result.status).toBe('ok');
    expect(result.effective_config).toMatchObject({
      min_evidence_clicks: 15,
      min_evidence_cpo_multiple: 3,
    });
  });
});

describe('mx-keyword-bid-health SKILL.md: evidence floor and T-7 pace gate', () => {
  it('Step 1.5 resolves the floor with its labeled defaults', async () => {
    const s = section(await skillMd(), '### Step 1.5');
    expect(s).toMatch(/`min_evidence_clicks`[^\n]*else `10`/);
    expect(s).toMatch(/`min_evidence_cpo_multiple`[^\n]*else `2`/);
    expect(s).toContain('default, set to sharpen');
  });

  it('Step 3 applies the floor BEFORE "no ad sales = all spend is excess" and routes the rest to Watch', async () => {
    const s = section(await skillMd(), '### Step 3');
    const floorAt = s.indexOf('Minimum-evidence floor');
    const excessAt = s.indexOf('if adsales_t30 == 0: excess_spend = spend_t30');
    expect(floorAt).toBeGreaterThanOrEqual(0);
    expect(excessAt).toBeGreaterThan(floorAt);
    expect(s).toContain('clicks_t30 ≥ min_evidence_clicks');
    expect(s).toContain('spend_t30  ≥ min_evidence_cpo_multiple × target_cpo');
    // A zero-order keyword under the floor is never a cut candidate.
    expect(s).toContain('AND (adsales_t30 > 0 OR evidence_met)');
    expect(s).toContain('**Watch bucket');
    expect(s).toMatch(/never a cut candidate/);
  });

  it('Step 4 skips or softens a cut when T-7 daily spend is under the T-30 pace, and the row says so', async () => {
    const s = section(await skillMd(), '### Step 4');
    expect(s).toContain('pace_ratio = (spend_t7 / 7) / (spend_t30 / 30)');
    expect(s).toMatch(/if pace_ratio < 0\.50:\s+cut_ratio = 0/);
    expect(s).toMatch(/elif pace_ratio < 1\.00: cut_ratio = cut_ratio × pace_ratio/);
    expect(s).toContain('Cut skipped: T-7 spend already falling');
    expect(s).toContain('Cut softened: T-7 spend at');
    // rec_bid is computed AFTER the gate, so the gate actually changes the bid.
    expect(s.indexOf('rec_bid = current_bid × (1 - cut_ratio)')).toBeGreaterThan(
      s.indexOf('pace_ratio ='),
    );
  });

  it('a worked example shows a one-click zero-order keyword going to Watch, not a cut', async () => {
    const s = section(await skillMd(), '### Worked example');
    // Keyword A: 1 click, $0 sales -> Watch, no Rec Bid.
    expect(s).toMatch(/\| A [^\n]*\| 1 \| \$3\.10 \| \$0 \|[^\n]*not met[^\n]*\*\*Watch\*\*, Rec Bid "--"/);
    // The spend floor is derived from the target cost per order.
    expect(s).toContain('2 × $8.00 = $16.00');
    // The pace gate appears both softening and skipping.
    expect(s).toContain('Cut softened: T-7 spend at 99% of T-30 pace');
    expect(s).toContain('Cut skipped: T-7 spend already falling (23% of T-30 pace)');
  });

  it('the worked example numbers follow the stated formulas', () => {
    // account_aov = 40000 / 1250; target_cpo = aov x 25%; spend floor = 2x.
    const aov = 40000 / 1250;
    const targetCpo = (aov * 25) / 100;
    expect(aov).toBe(32);
    expect(targetCpo).toBe(8);
    const pace = (t7: number, t30: number) => t7 / 7 / (t30 / 30);
    expect(Math.round(pace(4.2, 18.2) * 100)).toBe(99); // B: softened
    expect(Math.round(pace(1.4, 26.4) * 100)).toBe(23); // C: skipped (< 50%)
    expect(pace(12, 45)).toBeGreaterThan(1); // D: full cut
    // D: excess = 45 - 90 x 0.25 = 22.5, cut_ratio = 0.5
    expect((45 - 90 * 0.25) / 45).toBe(0.5);
  });

  it('Step 6 adds the Watch List table, and the sidecar counts watch and paced rows', async () => {
    const md = await skillMd();
    expect(section(md, '### Step 6')).toContain('**Table 4 — Watch List');
    expect(md).toContain('"watch_count": 0');
    expect(md).toContain('"pace_skipped_count": 0');
    expect(md).toContain('"pace_softened_count": 0');
    expect(md).toContain('"min_evidence_clicks": 10');
  });
});

describe('mx-keyword-bid-health report template', () => {
  it('shows the evidence floor, the Watch List table and the pace-gate rationale', async () => {
    const html = await readFile(join(skillDir, 'report-template.html'), 'utf-8');
    expect(html).toContain('Evidence floor: [N] clicks');
    expect(html).toContain('Table 4 &mdash; Watch List');
    expect(html).toContain('-watch.csv');
    expect(html).toContain('Cut skipped: T-7 spend already falling');
    expect(html).toContain('Cut softened: T-7 spend at X% of T-30 pace');
  });
});
