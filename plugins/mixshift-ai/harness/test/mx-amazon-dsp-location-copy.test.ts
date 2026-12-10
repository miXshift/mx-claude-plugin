/**
 * Copy guard for the mx-amazon-dsp build flow's location step (mx-ops#473,
 * loop 473). Amazon no longer applies the advertiser's country by default to
 * video, audio and STV line items, so a line item built without a location
 * target can serve and spend outside the country. This test proves the skill's
 * build steps carry an explicit country step (a positive LOCATION target) and
 * an asked, never defaulted, location basis (userLocationSignal) for those
 * inventory types, that activation stops without a country, and that the skill
 * says how to handle a warning on unset location targeting or on spend outside
 * the advertiser's country.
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
  'mx-amazon-dsp',
);
const skill = readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf8').replace(/\r\n/g, '\n');
const manifest = readFileSync(join(SKILL_DIR, 'skill.manifest.yaml'), 'utf8');
const flat = (s: string) => s.replace(/\s+/g, ' ');

/** The text of one `##`/`###` section, up to the next heading of that level or higher. */
function section(heading: string): string {
  const lines = skill.split('\n');
  const start = lines.findIndex((l) => /^#{2,3} /.test(l) && l.replace(/^#+ /, '') === heading);
  expect(start, `section "${heading}" exists`).toBeGreaterThanOrEqual(0);
  const level = (lines[start].match(/^#+/) ?? [''])[0].length;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    const m = lines[i].match(/^(#+) /);
    if (m && m[1].length <= level) {
      end = i;
      break;
    }
  }
  return flat(lines.slice(start, end).join('\n'));
}

/** The rows of the "Order of operations" table, keyed by step number. */
function orderRows(): Map<number, string> {
  const rows = new Map<number, string>();
  const raw = skill.split('\n');
  const start = raw.findIndex((l) => l === '### Order of operations');
  for (let i = start + 1; i < raw.length && !raw[i].startsWith('### '); i += 1) {
    const m = raw[i].match(/^\| (\d+) \|/);
    if (m) rows.set(Number(m[1]), raw[i]);
  }
  return rows;
}

describe('mx-amazon-dsp: location step in the build flow (mx-ops#473)', () => {
  it('has a numbered location step for video, audio and STV in the order of operations', () => {
    const rows = orderRows();
    const steps = [...rows.keys()];
    expect(steps).toEqual(steps.map((_, i) => i + 1)); // numbered 1..n with no gap
    const loc = [...rows.entries()].find(([, r]) => /\*\*Location \(country\) and location basis\*\*/.test(r));
    expect(loc, 'a location row').toBeDefined();
    const row = loc![1];
    for (const t of ['ONLINE_VIDEO', 'AUDIO', 'STREAMING_TV']) expect(row).toContain(t);
    expect(row).toContain('"targetType": "LOCATION"');
    expect(row).toContain('"locationTarget": {"locationId": "<id>"}');
    expect(row).toContain('userLocationSignal');
    expect(row).toMatch(/`CURRENT`/);
    expect(row).toMatch(/`MULTIPLE_SIGNALS`/);
    expect(row).toMatch(/not a default/);
    expect(row).toMatch(/Never guess or invent an id/);
    // the location step binds before supply/defaults and before the preview
    const supply = [...rows.entries()].find(([, r]) => /\*\*Supply and default targets\*\*/.test(r))![0];
    const preview = [...rows.entries()].find(([, r]) => /\*\*Preview, then commit\*\*/.test(r))![0];
    expect(loc![0]).toBeLessThan(supply);
    expect(loc![0]).toBeLessThan(preview);
  });

  it('keeps cross-references to the order of operations on the right step', () => {
    const rows = orderRows();
    const supply = [...rows.entries()].find(([, r]) => /\*\*Supply and default targets\*\*/.test(r))![0];
    const loc = [...rows.entries()].find(([, r]) => /\*\*Location \(country\)/.test(r))![0];
    expect(flat(skill)).toContain(`previews it; see "Order of operations" step ${supply}.`);
    const steps = section('The build, step by step');
    expect(steps).toContain(`("Order of operations" step ${loc})`);
    expect(section('Location warnings: no country, or spend outside the advertiser\'s country')).toContain(
      `"Order of operations" step ${loc} says`,
    );
  });

  it('asks country and location basis in the launch plan, and sets both in the build', () => {
    const s = section('The build, step by step');
    expect(s).toMatch(/\*\*Country and location basis, per line item\*\*/);
    expect(s).toMatch(/A video, audio or STV line item with no country is not built/);
    expect(s).toMatch(/`targetingSettings\.userLocationSignal` set to the basis in the plan/);
    expect(s).toMatch(/\*\*starting with the country\*\*: one positive `LOCATION` target per line item/);
    expect(s).toContain('"targetTypeFilter": {"include": ["LOCATION"]}');
  });

  it('stops activation of a video, audio or STV line item with no country', () => {
    const s = section('Before activating an order');
    expect(s).toMatch(/\*\*Every video, audio and STV line item has a country\.\*\*/);
    expect(s).toMatch(/is a \*\*stop\*\*, the same as a `FAIL`: do not turn the order on/);
    expect(s).toMatch(/`negative: true` is an exclusion and does not count/);
    expect(s).toMatch(/location basis .* as information, never as a blocker/);
  });

  it('says how to handle a warning on unset location targeting', () => {
    const s = section('Location warnings: no country, or spend outside the advertiser\'s country');
    expect(s).toMatch(/\*\*report it, never fix it silently\.\*\*/);
    expect(s).toMatch(/\*\*No location target on a line item\.\*\*/);
    expect(s).toMatch(/Paused or new: do not turn it on/);
    expect(s).toMatch(/`dsp\.create_targets` adding one positive `LOCATION` target/);
    expect(s).toMatch(/`targetingSettings` as a \*\*full replacement\*\*/);
  });

  it('says how to handle spend outside the advertiser country', () => {
    const s = section('Location warnings: no country, or spend outside the advertiser\'s country');
    expect(s).toMatch(/\*\*Spend outside the advertiser's country\.\*\*/);
    expect(s).toContain('"type": "GEOGRAPHY"');
    expect(s).toContain('["LINE_ITEM", "COUNTRY"]');
    expect(s).toMatch(/An unknown country is never reported as foreign spend/);
    expect(s).toMatch(/\*\*Never exclude the line item's own target country\*\*/);
    expect(s).toMatch(/\*\*negative\*\* `LOCATION` target \(`"negative": true`\)/);
  });

  it('carries the rule in the hard rules and the manifest notes', () => {
    const h = section('Hard rules');
    expect(h).toMatch(/\*\*No video, audio or STV line item goes live without a country\.\*\*/);
    expect(h).toMatch(/asked and never defaulted/);
    const m = flat(manifest);
    expect(m).toMatch(/Location: every video \(ONLINE_VIDEO\), audio \(AUDIO\) and STV \(STREAMING_TV\)/);
    expect(m).toMatch(/A line item without a country is never activated/);
    expect(m).toMatch(/never excludes the line item's own country/);
  });

  it('lists targetingSettings on the line item edit as a full replacement', () => {
    const s = section('Changing DSP campaigns and ad groups');
    expect(s).toMatch(/`targetingSettings` \(a full replacement: send every current setting/);
  });
});
