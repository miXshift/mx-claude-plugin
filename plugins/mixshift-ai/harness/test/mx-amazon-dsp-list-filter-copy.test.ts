/**
 * Copy guard for the mx-amazon-dsp skill's id-filter text on the DSP v1 list
 * reads (mx-ops#363, loop 363). A DSP operator read one line item by id with
 * `dsp.list_ad_groups` and the skill documented only the `{include: [...]}`
 * filter shape that `dsp.query_targets` takes. On the v1 lists that wrapper is
 * an Amazon 400 that never names the field, and an unknown body key was dropped
 * and one unrelated row came back. mx-gateway#544 now refuses both before
 * Amazon, naming the field; this test proves the skill and the manifest notes
 * document the plain-array shape that works, with an example, and say what the
 * service refuses.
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
const skill = readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf8');
const manifest = readFileSync(join(SKILL_DIR, 'skill.manifest.yaml'), 'utf8');
const flat = (s: string) => s.replace(/\s+/g, ' ');

/** Every `--body '<json>'` on a `dsp.<op>` command in the skill, parsed. */
function bodiesFor(op: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  // A command continues over lines ending in a backslash; join those first
  // (LF or CRLF checkout), so each command is one line.
  const lines = skill
    .replace(/\r\n/g, '\n')
    .replace(/\\\n\s*/g, ' ')
    .split('\n');
  for (const line of lines) {
    if (!line.trimStart().startsWith(`mixshift ads call ${op} `)) continue;
    const m = line.match(/--body '([^']+)'/);
    if (m) out.push(JSON.parse(m[1]) as Record<string, unknown>);
  }
  return out;
}

describe('mx-amazon-dsp: id filters on the DSP v1 list reads', () => {
  it('shows a plain-array adGroupIdFilter example on dsp.list_ad_groups', () => {
    const bodies = bodiesFor('dsp.list_ad_groups');
    const filtered = bodies.filter((b) => 'adGroupIdFilter' in b);
    expect(filtered.length).toBeGreaterThan(0);
    for (const b of filtered) expect(Array.isArray(b.adGroupIdFilter)).toBe(true);
  });

  it('shows a plain-array campaignIdFilter example on dsp.list_campaigns', () => {
    const bodies = bodiesFor('dsp.list_campaigns');
    const filtered = bodies.filter((b) => 'campaignIdFilter' in b);
    expect(filtered.length).toBeGreaterThan(0);
    for (const b of filtered) expect(Array.isArray(b.campaignIdFilter)).toBe(true);
  });

  it('never shows the include wrapper or an unknown key on the v1 lists', () => {
    const allowed: Record<string, string[]> = {
      'dsp.list_campaigns': ['campaignIdFilter', 'includeRegional', 'maxResults', 'nextToken'],
      'dsp.list_ad_groups': ['adGroupIdFilter', 'campaignIdFilter', 'includeRegional', 'maxResults', 'nextToken'],
    };
    for (const [op, keys] of Object.entries(allowed)) {
      for (const b of bodiesFor(op)) {
        for (const [k, v] of Object.entries(b)) {
          expect(keys, `${op} body key ${k}`).toContain(k);
          if (k.endsWith('IdFilter')) expect(Array.isArray(v), `${op} ${k} is a plain array`).toBe(true);
        }
      }
    }
  });

  it('says the two families take different filter shapes', () => {
    const s = flat(skill);
    expect(s).toMatch(/the id filters are \*\*plain arrays of ids\*\*/);
    expect(s).toMatch(/not the `\{"include": \[\.\.\.\]\}` wrapper that `dsp\.query_targets`/);
  });

  it('says what the service refuses and how (mx-gateway#544)', () => {
    const s = flat(skill);
    expect(s).toMatch(/refuses anything else before it reaches Amazon/);
    expect(skill).toContain('`invalid_request` (exit 15)');
    expect(s).toMatch(/not accepted as an alias/);
    expect(s).toMatch(/Any other body key is refused, naming the key/);
    expect(s).toMatch(/`adGroupIdFilter` on `dsp\.list_campaigns`: to read a line item, use `dsp\.list_ad_groups`/);
  });

  it('carries the same rule in the manifest notes', () => {
    const m = flat(manifest);
    expect(m).toMatch(/Id filters on dsp\.list_campaigns and dsp\.list_ad_groups are PLAIN ARRAYS/);
    expect(m).toContain(`'{"adGroupIdFilter":["<adGroupId>"],"maxResults":100}'`);
    expect(m).toMatch(/refuses the \{"include"\} wrapper \(naming the field\) and any other body key/);
  });

  it('keeps the skill and manifest versions in step', () => {
    const skillVersion = skill.match(/^\s+version: "([^"]+)"/m)?.[1];
    const manifestVersion = manifest.match(/^version: "([^"]+)"/m)?.[1];
    expect(skillVersion).toBe('0.8.2');
    expect(manifestVersion).toBe(skillVersion);
  });
});
