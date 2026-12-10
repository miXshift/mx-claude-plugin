/**
 * Unit tests for the write-path brand slug guard (mx-ops#119): which slugs
 * count as registered, which close slugs the refusal names, and the bulk
 * warning. The command wiring is pinned in commands/context.test.ts and
 * commands/timeline.test.ts.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  closestRegisteredSlugs,
  loadRegisteredBrands,
  partitionRegistered,
  unregisteredSkipWarning,
  unregisteredSlugError,
  type RegisteredBrands,
} from './registered-slug.js';

function reg(slugs: string[], names: Record<string, string> = {}): RegisteredBrands {
  return { slugs: new Set(slugs), names: new Map(Object.entries(names)) };
}

describe('closestRegisteredSlugs', () => {
  it('ranks the brand whose display name the slug was derived from first', () => {
    const r = reg(['acme', 'acme-snacks-ca', 'bravo'], { acme: 'Acme Snacks' });
    expect(closestRegisteredSlugs('acme-snacks', r)[0]).toBe('acme');
  });

  it('finds a slug contained in the input or containing it', () => {
    const r = reg(['zephyr-home', 'bravo']);
    expect(closestRegisteredSlugs('zephyr', r)).toEqual(['zephyr-home']);
  });

  it('finds a typo within a small edit distance', () => {
    const r = reg(['bravo-bottles', 'charlie']);
    expect(closestRegisteredSlugs('bravo-botles', r)).toEqual(['bravo-bottles']);
  });

  it('names nothing when no registered slug is close', () => {
    expect(closestRegisteredSlugs('tpyo', reg(['acme', 'bravo-bottles']))).toEqual([]);
  });

  it('names at most three', () => {
    const r = reg(['acme-a', 'acme-b', 'acme-c', 'acme-d']);
    expect(closestRegisteredSlugs('acme', r)).toHaveLength(3);
  });
});

describe('unregisteredSlugError', () => {
  it('is a usage error that names the input and the close slugs, with no slug in telemetry', () => {
    const e = unregisteredSlugError('acme-snacks', reg(['acme'], { acme: 'Acme Snacks' }), 'x did not happen');
    expect(e.errorClass).toBe('usage_error');
    expect(e.match).toBe('unregistered');
    expect(e.candidateCount).toBe(1);
    expect(e.message).toContain("brand 'acme-snacks' is not registered");
    expect(e.message).toContain('so x did not happen.');
    expect(e.message).toContain('acme (Acme Snacks)');
    expect(e.telemetryMessage).not.toMatch(/acme/);
  });
});

describe('loadRegisteredBrands', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'mx-registered-'));
    await mkdir(join(dir, 'clients'), { recursive: true });
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('is the manifest alone when there is no local brand list', async () => {
    const r = await loadRegisteredBrands([{ brand_slug: 'acme', docs: [] }], dir);
    expect([...r.slugs]).toEqual(['acme']);
  });

  it('falls back to the manifest when the local brand list is malformed', async () => {
    await writeFile(join(dir, 'clients', 'index.yaml'), 'brands: [unclosed', 'utf8');
    const r = await loadRegisteredBrands([{ brand_slug: 'acme', docs: [] }], dir);
    expect([...r.slugs]).toEqual(['acme']);
  });
});

describe('bulk helpers', () => {
  it('partitions in order', () => {
    expect(partitionRegistered(['a', 'b', 'c'], reg(['a', 'c']))).toEqual({
      registered: ['a', 'c'],
      unregistered: ['b'],
    });
  });

  it('the warning names every skipped folder on one line', () => {
    const w = unregisteredSkipWarning(['acme-snacks', 'zz']);
    expect(w).not.toContain('\n');
    expect(w).toContain('skipped 2 local brand folders');
    expect(w).toContain('acme-snacks, zz');
    expect(w).toContain('--force');
  });
});
