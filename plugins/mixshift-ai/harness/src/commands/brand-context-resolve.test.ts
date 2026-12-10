/**
 * `mixshift brand context resolve <slug>` and brand retire (slice 1): Step 0
 * of most skills. A retired brand still resolves (explicit actions proceed),
 * stdout stays BYTE-IDENTICAL to an active brand's, and exactly one stderr
 * line says who retired it, when, and how to undo. Fails open.
 *
 * The autosync module is mocked (no network): maybeAutoSync is a no-op and
 * getCachedOrgManifest serves the gateway's real manifest (wire fixture).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Command } from 'commander';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stringify as stringifyYaml } from 'yaml';

import { registerBrandContextCommands } from './brand-context.js';
import { handleTopLevelError } from '../lib/cli/top-level-error.js';
import { BrandArgumentError, UserFacingError } from '../lib/errors.js';
import { getCachedOrgManifest, maybeAutoSync } from '../lib/context-sync/autosync.js';
import { __resetRetiredNotices } from '../lib/context-sync/lifecycle.js';
import type { WireManifestBrand } from '../lib/context-sync/types.js';

vi.mock('../lib/context-sync/autosync.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/context-sync/autosync.js')>();
  return {
    ...actual,
    maybeAutoSync: vi.fn(async () => ({ ran: false, reason: 'disabled' })),
    getCachedOrgManifest: vi.fn(async () => ({ ok: false })),
  };
});

const FIXTURE = JSON.parse(
  readFileSync(
    join(
      dirname(fileURLToPath(import.meta.url)),
      '..', '..', 'testdata', 'context-sync', 'brand-lifecycle-wire.json',
    ),
    'utf8',
  ),
) as Record<string, { body: { brands: WireManifestBrand[] } }>;
const RETIRED_MANIFEST = FIXTURE.manifest_all!.body.brands;
const ACTIVE_MANIFEST = RETIRED_MANIFEST.map((b) =>
  b.brand_slug === 'acme-snacks'
    ? {
        ...b,
        lifecycle: {
          state: 'active' as const,
          changed_at: null,
          changed_by: null,
          surface: null,
          reason_code: null,
        },
      }
    : b,
);

function buildProgram(): Command {
  const program = new Command();
  program.exitOverride();
  program.configureOutput({ writeOut: () => {}, writeErr: () => {} });
  program
    .option('--json', 'emit machine-readable JSON to stdout', false)
    .option('--data-dir <path>', 'override MIXSHIFT_DATA_DIR');
  registerBrandContextCommands(program.command('brand'));
  return program;
}

let tmpDataDir: string;
let stdoutChunks: string[];
let stderrChunks: string[];

async function resolve(...extra: string[]): Promise<{ stdout: string; stderr: string }> {
  stdoutChunks = [];
  stderrChunks = [];
  await buildProgram().parseAsync([
    'node', 'mixshift', 'brand', 'context', 'resolve', 'acme-snacks', ...extra,
    '--data-dir', tmpDataDir,
  ]);
  return { stdout: stdoutChunks.join(''), stderr: stderrChunks.join('') };
}

const PRODUCT_TARGET_LINES = [
  'thresholds:',
  '  acos_target_by_asin:',
  '    B0TESTAAA1: 25',
  '    B0TESTAAA2: 40',
  '  acos_target_by_sku:',
  '    SKU-RED-01: 30',
];

/** A minimal valid context.yaml (brand target 20, user-set) plus `extra` lines. */
async function writeContext(extra: string[]): Promise<void> {
  const dir = join(tmpDataDir, 'clients', 'acme-snacks');
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, 'context.yaml'),
    [
      'schema_version: 1',
      'brand_slug: acme-snacks',
      'brand_name: Acme Snacks',
      'last_updated: 2026-05-01',
      'accounts:',
      '  - seller_id: 123',
      '    seller_name: Test',
      '    account_type: SC',
      '    status: active',
      '    role: primary',
      'sources:',
      '  ad_metrics: ads',
      '  ops_revenue: rev',
      '  ops_revenue_field: r',
      '  ops_units_field: u',
      '  ops_date_field: d',
      'management:',
      '  primary_metric: ACOS',
      '  acos_target_pct: 20',
      '  acos_target_source: user',
      '  attribution_window_days: 7',
      ...extra,
      '',
    ].join('\n'),
    'utf8',
  );
}

beforeEach(async () => {
  vi.clearAllMocks();
  __resetRetiredNotices();
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown): boolean => {
    stdoutChunks.push(String(chunk));
    return true;
  });
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown): boolean => {
    stderrChunks.push(String(chunk));
    return true;
  });
  tmpDataDir = await mkdtemp(join(tmpdir(), 'mx-resolve-lifecycle-'));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(tmpDataDir, { recursive: true, force: true });
});

describe('brand context resolve on a retired brand', () => {
  it.each([['--json'], []])(
    'stdout is byte-identical to an active brand (%s); one stderr notice says who, when, undo',
    async (...extra) => {
      const args = extra.filter((a): a is string => typeof a === 'string');
      vi.mocked(getCachedOrgManifest).mockResolvedValue({
        ok: true,
        brands: ACTIVE_MANIFEST,
        fromCache: true,
      });
      const active = await resolve(...args);
      expect(active.stderr).toBe('');

      vi.mocked(getCachedOrgManifest).mockResolvedValue({
        ok: true,
        brands: RETIRED_MANIFEST,
        fromCache: true,
      });
      const retired = await resolve(...args);

      expect(retired.stdout).toBe(active.stdout);
      expect(retired.stdout.length).toBeGreaterThan(0);
      expect(retired.stderr).toBe(
        'acme-snacks was retired for your team by am@example.com on Sep 25, 2026 via plugin. ' +
          'Continuing, because you asked for it by name. To bring it back for everyone: ' +
          '`mixshift brand restore acme-snacks`.\n',
      );
    },
  );

  it('passes the explicit flag through to autosync, so a missing retired brand is still fetched', async () => {
    await resolve('--json');
    expect(vi.mocked(maybeAutoSync)).toHaveBeenCalledTimes(1);
    const [slug, opts] = vi.mocked(maybeAutoSync).mock.calls[0]!;
    expect(slug).toBe('acme-snacks');
    expect(opts).toMatchObject({ seedRetired: true });
  });

  it('fails open: no manifest, no notice, same stdout', async () => {
    vi.mocked(getCachedOrgManifest).mockResolvedValue({ ok: true, brands: ACTIVE_MANIFEST, fromCache: true });
    const active = await resolve('--json');
    vi.mocked(getCachedOrgManifest).mockResolvedValue({ ok: false });
    const unknown = await resolve('--json');
    expect(unknown.stdout).toBe(active.stdout);
    expect(unknown.stderr).toBe('');
  });

  it('a bootstrap placeholder ACoS target prints as a placeholder, never "you confirmed"', async () => {
    const dir = join(tmpDataDir, 'clients', 'acme-snacks');
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, 'context.yaml'),
      [
        'schema_version: 1',
        'brand_slug: acme-snacks',
        'brand_name: Acme Snacks',
        'last_updated: 2026-05-01',
        'accounts:',
        '  - seller_id: 123',
        '    seller_name: Test',
        '    account_type: SC',
        '    status: active',
        '    role: primary',
        'sources:',
        '  ad_metrics: ads',
        '  ops_revenue: rev',
        '  ops_revenue_field: r',
        '  ops_units_field: u',
        '  ops_date_field: d',
        'management:',
        '  primary_metric: ACOS',
        '  acos_target_pct: 20',
        '  acos_target_source: default',
        '  attribution_window_days: 7',
        '',
      ].join('\n'),
      'utf8',
    );
    const r = await resolve();
    expect(r.stdout).toContain('⊙ acos_target_pct: 20 (placeholder default, not from your data: confirm it)');
    expect(r.stdout).not.toContain('acos_target_pct: 20 (you confirmed)');
    expect(r.stdout).toContain('✓ primary_metric: ACOS (you confirmed)');
  });

  it('returns the per-ASIN and per-SKU target map beside acos_target_pct (mx-ops#291)', async () => {
    await writeContext(PRODUCT_TARGET_LINES);
    const json = JSON.parse((await resolve('--json')).stdout) as {
      fields: { acos_target_pct: { value: number; source: string } };
      product_acos_targets?: {
        by_asin: Record<string, number>;
        by_sku: Record<string, number>;
        source_paths: string[];
        skipped: unknown[];
        rule: string;
      };
    };
    expect(json.fields.acos_target_pct).toMatchObject({ value: 20, source: 'context' });
    expect(json.product_acos_targets).toBeDefined();
    expect(json.product_acos_targets!.by_asin).toEqual({ B0TESTAAA1: 25, B0TESTAAA2: 40 });
    expect(json.product_acos_targets!.by_sku).toEqual({ 'SKU-RED-01': 30 });
    expect(json.product_acos_targets!.skipped).toEqual([]);

    const text = (await resolve()).stdout;
    expect(text).toContain('✓ product_acos_targets: 2 per-ASIN, 1 per-SKU');
    expect(text).toContain('acos_target_pct everywhere else');
  });

  it('a brand without product targets resolves exactly as before: no new key, no new line', async () => {
    await writeContext([]);
    const json = JSON.parse((await resolve('--json')).stdout) as Record<string, unknown>;
    expect(Object.keys(json)).toEqual(['slug', 'fields']);
    const text = (await resolve()).stdout;
    expect(text).not.toContain('product_acos_targets');

    // Other thresholds (not product targets) change nothing either.
    await writeContext(['thresholds:', '  forecast_actual_tolerance_pct: 5']);
    const json2 = JSON.parse((await resolve('--json')).stdout) as Record<string, unknown>;
    expect(Object.keys(json2)).toEqual(['slug', 'fields']);
  });

  it('an unreadable product target is listed in the text output, not dropped silently', async () => {
    await writeContext(['thresholds:', '  acos_target_by_asin:', '    B0TESTAAA1: high', '    B0TESTAAA2: 30']);
    const text = (await resolve()).stdout;
    expect(text).toContain('1 per-ASIN, 0 per-SKU');
    expect(text).toContain('1 entry could not be read and use the brand target: B0TESTAAA1 (not a number)');
  });

  it('an empty product map resolves with the same keys as no map (Q F3)', async () => {
    await writeContext(['thresholds:', '  acos_target_by_asin: {}']);
    const json = JSON.parse((await resolve('--json')).stdout) as Record<string, unknown>;
    expect(Object.keys(json)).toEqual(['slug', 'fields']);
    const text = (await resolve()).stdout;
    expect(text).not.toContain('product_acos_targets');
  });

  it('a malformed ASIN key is skipped and reported, not matched (Q F4)', async () => {
    await writeContext([
      'thresholds:',
      '  acos_target_by_asin:',
      '    "B0TESTAAA1:UK": 25',
      '    B0TESTAAA2_DE: 30',
      '    B0TESTAAA3: 35',
    ]);
    const json = JSON.parse((await resolve('--json')).stdout) as {
      product_acos_targets: { by_asin: Record<string, number>; skipped: Array<{ id: string; reason: string }> };
    };
    expect(json.product_acos_targets.by_asin).toEqual({ B0TESTAAA3: 35 });
    expect(json.product_acos_targets.skipped.map((s) => s.id)).toEqual(['B0TESTAAA1:UK', 'B0TESTAAA2_DE']);
    expect(json.product_acos_targets.skipped.every((s) => s.reason.startsWith('not an ASIN'))).toBe(true);
    const text = (await resolve()).stdout;
    expect(text).toContain('1 per-ASIN, 0 per-SKU');
    expect(text).toContain('2 entries could not be read and use the brand target: B0TESTAAA1:UK (not an ASIN');
  });

  it('"0.5%" resolves as 0.5, not 50 (Q F5)', async () => {
    await writeContext(['thresholds:', '  acos_target_by_asin:', '    B0TESTAAA1: "0.5%"', '    B0TESTAAA2: 0.5']);
    const json = JSON.parse((await resolve('--json')).stdout) as {
      product_acos_targets: { by_asin: Record<string, number> };
    };
    expect(json.product_acos_targets.by_asin).toEqual({ B0TESTAAA1: 0.5, B0TESTAAA2: 50 });
  });

  it('an older service (no lifecycle field) prints nothing extra', async () => {
    vi.mocked(getCachedOrgManifest).mockResolvedValue({
      ok: true,
      brands: FIXTURE.manifest_old_gateway!.body.brands,
      fromCache: true,
    });
    const r = await resolve('--json');
    expect(r.stderr).toBe('');
  });
});

// ---------------------------------------------------------------------------
// mx-ops#214: an agent passes the brand's display name instead of its slug.
// ---------------------------------------------------------------------------

/** One registry row; display names carry spaces and "&" like the real reports. */
function registryBrand(slug: string, displayName: string): Record<string, unknown> {
  return {
    slug,
    display_name: displayName,
    ads_active: true,
    retail_active: true,
    is_dormant: false,
    cold_started: true,
    cold_started_at: null,
    accounts: [
      {
        seller_id: 101,
        seller_name: 'Test Seller',
        merchant_alias: null,
        account_type: 'SC',
        marketplace: 'Amazon.com',
        region: 'NA',
        is_active: true,
        is_mws_user: true,
        ads_active: true,
        retail_active: true,
      },
    ],
  };
}

async function writeRegistry(): Promise<void> {
  const dir = join(tmpDataDir, 'clients');
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, 'index.yaml'),
    stringifyYaml({
      schema_version: 1,
      discovered_at: new Date().toISOString(),
      brands: [
        registryBrand('acme-snacks', 'Acme & Snacks'),
        registryBrand('twin-goods-us', 'Twin Goods'),
        registryBrand('twin-goods-ca', 'twin goods'),
        registryBrand('zephyr-home', 'Zephyr Home'),
      ],
    }),
    'utf8',
  );
}

/** Run resolve with any argument; returns the error the command threw, if any. */
async function resolveArg(arg: string, ...extra: string[]): Promise<{ stdout: string; error: unknown }> {
  stdoutChunks = [];
  stderrChunks = [];
  try {
    await buildProgram().parseAsync([
      'node', 'mixshift', 'brand', 'context', 'resolve', arg, ...extra, '--data-dir', tmpDataDir,
    ]);
    return { stdout: stdoutChunks.join(''), error: undefined };
  } catch (error) {
    return { stdout: stdoutChunks.join(''), error };
  }
}

/** What cli.ts's top-level catch makes of the error: the --json envelope and the crash event. */
async function topLevel(error: unknown): Promise<{
  code: number;
  envelope: { status: string; error_class: string; message: string };
  event: { error_class: string; payload: Record<string, unknown> };
}> {
  const out: string[] = [];
  const track = vi.fn(async () => {});
  const code = await handleTopLevelError(
    error,
    { json: true, argv: ['brand', 'context', 'resolve', 'x', '--json'] },
    { stdout: (t) => void out.push(t), stderr: () => {}, track: track as never },
  );
  const calls = track.mock.calls as unknown as Array<[{ error_class: string; payload: Record<string, unknown> }]>;
  return { code, envelope: JSON.parse(out.join('')), event: calls[0]![0] };
}

describe('brand context resolve given a display name (mx-ops#214)', () => {
  beforeEach(async () => {
    await writeRegistry();
  });

  it('a safe slug is passed through unchanged, without consulting names', async () => {
    // "Zephyr" is a safe slug shape; it is NOT turned into zephyr-home.
    const r = await resolveArg('Zephyr', '--json');
    expect(r.error).toBeUndefined();
    expect(JSON.parse(r.stdout).slug).toBe('Zephyr');
    expect(vi.mocked(maybeAutoSync).mock.calls[0]![0]).toBe('Zephyr');
  });

  it('one case-insensitive display-name match resolves to that brand\'s slug and context', async () => {
    await writeContext([]);
    const r = await resolveArg('  ACME &   snacks ', '--json');
    expect(r.error).toBeUndefined();
    const json = JSON.parse(r.stdout) as { slug: string; fields: { acos_target_pct: { value: number; source: string } } };
    expect(json.slug).toBe('acme-snacks');
    expect(json.fields.acos_target_pct).toMatchObject({ value: 20, source: 'context' });
    expect(vi.mocked(maybeAutoSync).mock.calls[0]![0]).toBe('acme-snacks');

    const text = await resolveArg('Acme & Snacks');
    expect(text.error).toBeUndefined();
    expect(text.stdout).toContain('Resolved brand context for acme-snacks:');
  });

  it('no match is a usage error listing the slugs, never unhandled_exception', async () => {
    const r = await resolveArg('Nobody & Co', '--json');
    expect(r.stdout).toBe('');
    expect(r.error).toBeInstanceOf(BrandArgumentError);
    expect(r.error).toBeInstanceOf(UserFacingError);
    const err = r.error as BrandArgumentError;
    expect(err.errorClass).toBe('usage_error');
    expect(err.message).toContain('"Nobody & Co" is not a brand slug and no brand has that name');
    expect(err.message).toContain('Available slugs: acme-snacks, twin-goods-ca, twin-goods-us, zephyr-home.');
    expect(vi.mocked(maybeAutoSync)).not.toHaveBeenCalled();

    const t = await topLevel(r.error);
    expect(t.code).toBe(1);
    expect(t.envelope).toMatchObject({ status: 'error', error_class: 'usage_error' });
    expect(t.envelope.message).toContain('acme-snacks');
    expect(t.event.error_class).toBe('usage_error');
    expect(t.event.payload).toMatchObject({ user_facing: true, brand_match: 'none', candidate_count: 0 });
    // The crash event names no brand and not the input.
    const recorded = JSON.stringify(t.event.payload.message);
    expect(recorded).not.toContain('Nobody');
    expect(recorded).not.toContain('acme-snacks');
  });

  it('several matches are a usage error listing each candidate slug', async () => {
    const r = await resolveArg('Twin Goods', '--json');
    expect(r.stdout).toBe('');
    expect(r.error).toBeInstanceOf(BrandArgumentError);
    const err = r.error as BrandArgumentError;
    expect(err.errorClass).toBe('usage_error');
    expect(err.message).toBe(
      '"Twin Goods" is the name of 2 brands. Pass the slug of the one you mean:\n' +
        '  - twin-goods-ca (twin goods)\n' +
        '  - twin-goods-us (Twin Goods)',
    );
    expect(err.message).not.toContain('zephyr-home');
    expect(vi.mocked(maybeAutoSync)).not.toHaveBeenCalled();

    const t = await topLevel(r.error);
    expect(t.envelope.error_class).toBe('usage_error');
    expect(t.event.payload).toMatchObject({ brand_match: 'ambiguous', candidate_count: 2 });
    expect(JSON.stringify(t.event.payload.message)).not.toContain('twin');
  });

  it('with no brand list on this machine, the usage error says how to load it', async () => {
    await rm(join(tmpDataDir, 'clients', 'index.yaml'));
    const r = await resolveArg('Acme & Snacks');
    expect(r.error).toBeInstanceOf(BrandArgumentError);
    expect((r.error as Error).message).toContain('No brands are in the local brand list yet');
  });

  it('a long brand list is cut after 25 slugs with a count of the rest', async () => {
    const dir = join(tmpDataDir, 'clients');
    await writeFile(
      join(dir, 'index.yaml'),
      stringifyYaml({
        schema_version: 1,
        discovered_at: new Date().toISOString(),
        brands: Array.from({ length: 30 }, (_, i) =>
          registryBrand(`brand-${String(i).padStart(2, '0')}`, `Brand ${i}`),
        ),
      }),
      'utf8',
    );
    const r = await resolveArg('Not There');
    const message = (r.error as Error).message;
    expect(message).toContain('brand-24, and 5 more.');
    expect(message).not.toContain('brand-25');
  });
});
