/**
 * mx-ops#791: every path that publishes validates a doc BEFORE any PUT.
 *
 * `context push` (with and without --force), the two-way `sync` and the
 * pushAfterWrite auto-publish seam all go through pushOneDoc, which now runs
 * validateDocContent first. An invalid context.yaml (malformed YAML, or YAML
 * that breaks the brand-context schema) is reported as an 'error' naming the
 * class and where it is, nothing is PUT for it, its ledger entry is left as
 * it was, and valid sibling docs in the same run still publish.
 *
 * Uses the REAL engine against a fake ContextSyncClient (no network).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { push, sync } from './engine.js';
import { pushAfterWrite, __resetPushAfterWriteNotices } from './push-after-write.js';
import type { ContextSyncClient } from './client.js';
import { hashContent } from './local.js';
import { loadState, type ContextSyncState } from './state.js';
import type { DocKey, PutDocInput, WireManifestBrand } from './types.js';
import { brandDir, contextSyncStatePath } from '../paths/resolve.js';

vi.mock('../telemetry/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../telemetry/index.js')>();
  return { ...actual, track: vi.fn().mockResolvedValue(undefined) };
});

/** No VITEST key, so pushAfterWrite's test-runner guard lets it run. */
const LIVE_ENV: NodeJS.ProcessEnv = {};

const VALID_CONTEXT_YAML = `schema_version: 1
brand_slug: acme
brand_name: Acme
last_updated: "2026-07-01"
accounts:
  - seller_id: 1
    seller_name: Acme Corp
    account_type: SC
    status: active
    role: primary
sources:
  ad_metrics: sp_campaigns_metric
  ops_revenue: mws_orders
  ops_revenue_field: revenue
  ops_units_field: units
  ops_date_field: date
management:
  primary_metric: ACOS
  acos_target_pct: 25
  attribution_window_days: 14
`;

/** The two failure classes the reporter hit (mx-ops#791). */
const MALFORMED_YAML = 'brand_slug: acme\nbrand_name: [unclosed\n  - ]: nope: {{\n';
const ENUM_VIOLATION_YAML = VALID_CONTEXT_YAML.replace(
  'account_type: SC',
  'account_type: NOT_A_TYPE',
);

const SYNCED_CONTEXT = VALID_CONTEXT_YAML.replace('brand_name: Acme', 'brand_name: Acme Old');

let testDir: string;
let stderrSpy: { mockRestore: () => void };

beforeEach(async () => {
  __resetPushAfterWriteNotices();
  stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation((): boolean => true);
  testDir = join(tmpdir(), `mxtest-pushvalidate-${process.pid}-${Date.now()}-${Math.random()}`);
  await mkdir(testDir, { recursive: true });
});

afterEach(async () => {
  stderrSpy.mockRestore();
  await rm(testDir, { recursive: true, force: true });
});

interface ServerDoc {
  key: DocKey;
  content: string;
  revision: number;
}

/** A fake org store that records every PUT it is handed. */
function fakeClient(serverDocs: ServerDoc[]): { client: ContextSyncClient; puts: PutDocInput[] } {
  const puts: PutDocInput[] = [];
  const manifest = (): WireManifestBrand[] => [
    {
      brand_slug: 'acme',
      docs: serverDocs.map((d) => {
        const isCorpus = d.key.startsWith('corpus/');
        return {
          doc_type: (isCorpus ? 'corpus' : d.key) as WireManifestBrand['docs'][number]['doc_type'],
          ...(isCorpus ? { corpus_name: d.key.slice('corpus/'.length) } : {}),
          revision: d.revision,
          content_hash: hashContent(d.content),
          sensitivity: 'internal',
          updated_at: '2026-12-01T00:00:00.000Z',
          updated_by_actor: 'teammate@example.com',
        };
      }),
    },
  ];
  const client: ContextSyncClient = {
    fetchManifest: async () => ({ ok: true, brands: manifest() }),
    fetchDoc: async () => ({ ok: false, kind: 'not_found', message: 'nf', friendly: 'No such doc.' }),
    putDoc: async (input) => {
      puts.push(input);
      const key = (
        input.doc_type === 'corpus' ? `corpus/${input.corpus_name}` : input.doc_type
      ) as DocKey;
      const existing = serverDocs.find((d) => d.key === key);
      if (!existing) {
        serverDocs.push({ key, content: input.content, revision: 1 });
        return { ok: true, status: 'created', revision: 1 };
      }
      existing.revision += 1;
      existing.content = input.content;
      return { ok: true, status: 'updated', revision: existing.revision };
    },
    putAssignment: async () => ({ ok: true }),
  };
  return { client, puts };
}

async function writeBrandFile(rel: string, content: string): Promise<void> {
  const path = join(brandDir('acme', testDir), rel);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content, 'utf8');
}

async function writeLedger(docs: ContextSyncState['docs']): Promise<void> {
  const path = contextSyncStatePath('acme', testDir);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify({ schema: 2, docs }), 'utf8');
}

function entry(revision: number, content: string): ContextSyncState['docs'][string] {
  return {
    server_revision: revision,
    last_synced_hash: hashContent(content),
    last_synced_at: '2026-12-01T00:00:00.000Z',
  };
}

/**
 * context.yaml edited locally after the last sync (local-ahead) to `local`,
 * plus a valid sibling narrative.md that is also local-ahead.
 */
async function seedLocalAhead(local: string): Promise<ServerDoc[]> {
  await writeBrandFile('context.yaml', local);
  await writeBrandFile('narrative.md', 'new narrative\n');
  await writeLedger({
    context: entry(3, SYNCED_CONTEXT),
    narrative: entry(1, 'old narrative\n'),
  });
  return [
    { key: 'context', content: SYNCED_CONTEXT, revision: 3 },
    { key: 'narrative', content: 'old narrative\n', revision: 1 },
  ];
}

interface InvalidCase {
  name: string;
  content: string;
  /** The error class, and where in the file it is. */
  detail: RegExp;
}

const CASES: InvalidCase[] = [
  { name: 'malformed YAML', content: MALFORMED_YAML, detail: /malformed YAML: .*line \d+/s },
  {
    name: 'a schema enum violation',
    content: ENUM_VIOLATION_YAML,
    detail: /schema violation: accounts\.0\.account_type: /,
  },
];

describe('push refuses an invalid context.yaml (mx-ops#791)', () => {
  it.each(CASES)('$name: error with its class, nothing PUT, ledger kept', async ({ content, detail }) => {
    const server = await seedLocalAhead(content);
    const { client, puts } = fakeClient(server);

    const result = await push('acme', { client, dataDirOverride: testDir });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const ctx = result.reports.find((r) => r.key === 'context')!;
    expect(ctx.action).toBe('error');
    expect(ctx.detail).toMatch(detail);
    expect(ctx.detail).toContain('not published');
    expect(puts.map((p) => p.doc_type)).not.toContain('context');
    expect(server.find((d) => d.key === 'context')).toEqual({
      key: 'context',
      content: SYNCED_CONTEXT,
      revision: 3,
    });
    const state = await loadState('acme', testDir);
    expect(state.docs.context).toEqual(entry(3, SYNCED_CONTEXT));

    // The valid sibling in the same run still publishes.
    expect(result.reports.find((r) => r.key === 'narrative')!.action).toBe('pushed');
    expect(puts.map((p) => p.doc_type)).toEqual(['narrative']);
  });

  it('a local-only invalid context.yaml is not created on the server', async () => {
    await writeBrandFile('context.yaml', ENUM_VIOLATION_YAML);
    const server: ServerDoc[] = [{ key: 'narrative', content: 'n\n', revision: 1 }];
    const { client, puts } = fakeClient(server);

    const result = await push('acme', { client, dataDirOverride: testDir });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.reports.find((r) => r.key === 'context')!.action).toBe('error');
    expect(puts).toEqual([]);
    expect(server.find((d) => d.key === 'context')).toBeUndefined();
  });

  it('a valid context.yaml still pushes (control)', async () => {
    const server = await seedLocalAhead(VALID_CONTEXT_YAML);
    const { client, puts } = fakeClient(server);
    const result = await push('acme', { client, dataDirOverride: testDir });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.reports.find((r) => r.key === 'context')!.action).toBe('pushed');
    expect(puts.map((p) => p.doc_type).sort()).toEqual(['context', 'narrative']);
    expect(server.find((d) => d.key === 'context')!.content).toBe(VALID_CONTEXT_YAML);
  });
});

describe('push --force does not override the check (mx-ops#791)', () => {
  it.each(CASES)('diverged, $name: refused under --force, nothing PUT', async ({ content, detail }) => {
    await writeBrandFile('context.yaml', content);
    await writeLedger({ context: entry(1, SYNCED_CONTEXT) });
    const theirs = VALID_CONTEXT_YAML.replace('brand_name: Acme', 'brand_name: Acme Theirs');
    const server: ServerDoc[] = [{ key: 'context', content: theirs, revision: 2 }];
    const { client, puts } = fakeClient(server);

    const result = await push('acme', { client, dataDirOverride: testDir, force: true });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const ctx = result.reports.find((r) => r.key === 'context')!;
    expect(ctx.action).toBe('error');
    expect(ctx.detail).toMatch(detail);
    expect(puts).toEqual([]);
    expect(server[0]).toEqual({ key: 'context', content: theirs, revision: 2 });
  });

  it('server-deleted: an invalid context.yaml is not recreated under --force', async () => {
    await writeBrandFile('context.yaml', MALFORMED_YAML);
    await writeLedger({ context: entry(2, SYNCED_CONTEXT) });
    // The brand is still in the store (another doc), but context was deleted.
    const server: ServerDoc[] = [{ key: 'narrative', content: 'n\n', revision: 1 }];
    const { client, puts } = fakeClient(server);

    const result = await push('acme', { client, dataDirOverride: testDir, force: true });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const ctx = result.reports.find((r) => r.key === 'context')!;
    expect(ctx.action).toBe('error');
    expect(ctx.detail).toMatch(/malformed YAML/);
    expect(puts).toEqual([]);
    expect(server.find((d) => d.key === 'context')).toBeUndefined();
  });
});

describe('sync refuses an invalid context.yaml (mx-ops#791)', () => {
  it.each(CASES)('$name: error, nothing PUT for it, valid sibling pushed', async ({ content, detail }) => {
    const server = await seedLocalAhead(content);
    const { client, puts } = fakeClient(server);

    const result = await sync('acme', { client, dataDirOverride: testDir });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const ctx = result.reports.find((r) => r.key === 'context')!;
    expect(ctx.action).toBe('error');
    expect(ctx.detail).toMatch(detail);
    expect(puts.map((p) => p.doc_type)).toEqual(['narrative']);
    expect(server.find((d) => d.key === 'context')!.content).toBe(SYNCED_CONTEXT);
    expect((await loadState('acme', testDir)).docs.context).toEqual(entry(3, SYNCED_CONTEXT));
  });
});

describe('pushAfterWrite refuses an invalid context.yaml (mx-ops#791)', () => {
  it.each(CASES)('$name: counted as an error, nothing PUT for it, ledger marked failed', async ({ content, detail }) => {
    const server = await seedLocalAhead(content);
    const { client, puts } = fakeClient(server);

    const result = await pushAfterWrite('acme', { client, dataDirOverride: testDir, env: LIVE_ENV });
    expect(result.published).toBe(true);
    if (!result.published) return;
    expect(result.errors).toBe(1);
    expect(result.pushed).toBe(1);
    const ctx = result.reports.find((r) => r.key === 'context')!;
    expect(ctx.action).toBe('error');
    expect(ctx.detail).toMatch(detail);
    expect(puts.map((p) => p.doc_type)).toEqual(['narrative']);
    expect(server.find((d) => d.key === 'context')!.content).toBe(SYNCED_CONTEXT);
    // A publish with a per-doc error leaves the visible pending state (mx-ops#120).
    expect((await loadState('acme', testDir)).last_push?.outcome).toBe('failed');
  });
});
