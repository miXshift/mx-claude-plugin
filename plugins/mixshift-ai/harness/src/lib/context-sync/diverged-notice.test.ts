/**
 * mx-ops#120: a diverged brand-context doc is never silent.
 *
 *   - the autosync read preflight names the brand (and its diverged docs)
 *     with `mixshift context status --brand <slug>`, once per brand per
 *     process, when an attempt reports conflicts or, while throttled, when
 *     the ledger records diverged docs;
 *   - the engine records `diverged_docs` on every full run and clears it once
 *     the docs are resolved;
 *   - the pushAfterWrite notice reports conflicts;
 *   - a failed automatic push leaves `last_push: failed` on the ledger, and the
 *     next clean push clears it.
 *
 * Uses the REAL engine against a fake ContextSyncClient (no network).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { maybeAutoSync, __resetAutosyncNotices, divergedNoticeLine } from './autosync.js';
import { pushAfterWrite, __resetPushAfterWriteNotices } from './push-after-write.js';
import { sync } from './engine.js';
import type { ContextSyncClient } from './client.js';
import { hashContent } from './local.js';
import { loadState, type ContextSyncState } from './state.js';
import type { WireManifestBrand } from './types.js';
import { brandDir, contextSyncStatePath } from '../paths/resolve.js';

vi.mock('../telemetry/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../telemetry/index.js')>();
  return { ...actual, track: vi.fn().mockResolvedValue(undefined) };
});

/** No VITEST key, so the test-runner guards let the hooks run. */
const LIVE_ENV: NodeJS.ProcessEnv = {};
const STATUS_CMD = '`mixshift context status --brand acme`';

let testDir: string;
let stderrChunks: string[];
let stderrSpy: { mockRestore: () => void };
const stderrText = (): string => stderrChunks.join('');

beforeEach(async () => {
  __resetAutosyncNotices();
  __resetPushAfterWriteNotices();
  stderrChunks = [];
  stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown): boolean => {
    stderrChunks.push(String(chunk));
    return true;
  });
  testDir = join(tmpdir(), `mxtest-diverged-${process.pid}-${Date.now()}-${Math.random()}`);
  await mkdir(testDir, { recursive: true });
});

afterEach(async () => {
  stderrSpy.mockRestore();
  await rm(testDir, { recursive: true, force: true });
});

interface ServerDoc {
  key: string;
  content: string;
  revision: number;
}

function fakeClient(serverDocs: ServerDoc[]): { client: ContextSyncClient; pushes: string[] } {
  const pushes: string[] = [];
  const brands: WireManifestBrand[] = [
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
          updated_at: '2026-09-25T00:00:00.000Z',
          updated_by_actor: 'teammate@example.com',
        };
      }),
    },
  ];
  const client: ContextSyncClient = {
    fetchManifest: async () => ({ ok: true, brands }),
    fetchDoc: async (brand, docType, corpusName) => {
      const key = docType === 'corpus' ? `corpus/${corpusName}` : docType;
      const doc = serverDocs.find((d) => d.key === key);
      if (!doc) return { ok: false, kind: 'not_found', message: 'nf', friendly: 'No such doc.' };
      return {
        ok: true,
        doc: {
          brand_slug: brand,
          doc_type: docType,
          ...(corpusName !== undefined ? { corpus_name: corpusName } : {}),
          revision: doc.revision,
          content_hash: hashContent(doc.content),
          content: doc.content,
          sensitivity: 'internal',
          updated_at: '2026-09-25T00:00:00.000Z',
          updated_by_actor: 'teammate@example.com',
        },
      };
    },
    putDoc: async (input) => {
      pushes.push(input.doc_type === 'corpus' ? `corpus/${input.corpus_name}` : input.doc_type);
      return { ok: true, status: 'updated', revision: (input.base_revision ?? 0) + 1 };
    },
    putAssignment: async () => ({ ok: true }),
  };
  return { client, pushes };
}

const offlineClient: ContextSyncClient = {
  fetchManifest: async () => ({
    ok: false,
    kind: 'host_unreachable',
    message: 'ECONNREFUSED',
    friendly: 'Could not reach the MixShift service.',
  }),
  fetchDoc: async () => ({ ok: false, kind: 'host_unreachable', message: 'x', friendly: 'x' }),
  putDoc: async () => ({ ok: false, kind: 'host_unreachable', message: 'x', friendly: 'x' }),
  putAssignment: async () => ({ ok: true }),
};

async function writeLedgerRaw(extra: Partial<ContextSyncState>): Promise<void> {
  const path = contextSyncStatePath('acme', testDir);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify({ schema: 2, docs: {}, ...extra }), 'utf8');
}

async function readLedger(): Promise<ContextSyncState> {
  return JSON.parse(await readFile(contextSyncStatePath('acme', testDir), 'utf8')) as ContextSyncState;
}

/**
 * The fb-355476 shape: narrative.md was edited locally after the last sync
 * (rev 1) while a teammate moved the server copy to rev 2, so it is
 * diverged. Optionally corpora/tone.md is locally ahead (a clean push).
 */
async function seedDivergedBrand(opts: { localAhead?: boolean } = {}): Promise<ServerDoc[]> {
  const dir = brandDir('acme', testDir);
  await mkdir(join(dir, 'corpora'), { recursive: true });
  await writeFile(join(dir, 'narrative.md'), 'my local edit\n', 'utf8');
  const docs: ContextSyncState['docs'] = {
    narrative: {
      server_revision: 1,
      last_synced_hash: hashContent('synced narrative\n'),
      last_synced_at: '2026-09-01T00:00:00.000Z',
    },
  };
  const server: ServerDoc[] = [{ key: 'narrative', content: 'teammate edit\n', revision: 2 }];
  if (opts.localAhead) {
    await writeFile(join(dir, 'corpora', 'tone.md'), 'new tone\n', 'utf8');
    docs['corpus/tone.md'] = {
      server_revision: 3,
      last_synced_hash: hashContent('old tone\n'),
      last_synced_at: '2026-09-01T00:00:00.000Z',
    };
    server.push({ key: 'corpus/tone.md', content: 'old tone\n', revision: 3 });
  }
  await writeLedgerRaw({ docs });
  return server;
}

describe('autosync read preflight: diverged notice', () => {
  it('an attempt with conflicts > 0 prints one line naming the brand, the doc and context status', async () => {
    const server = await seedDivergedBrand();
    const { client } = fakeClient(server);
    const result = await maybeAutoSync('acme', { dataDirOverride: testDir, client, env: LIVE_ENV });
    expect(result.ran && result.conflicts).toBe(1);
    expect(stderrChunks).toHaveLength(1);
    expect(stderrText()).toBe(divergedNoticeLine('acme', ['narrative']));
    expect(stderrText()).toContain('acme');
    expect(stderrText()).toContain('(narrative)');
    expect(stderrText()).toContain(STATUS_CMD);
    expect(stderrText()).not.toContain('—'); // no em dash in customer copy
    // The engine recorded the divergence on the ledger.
    expect((await readLedger()).diverged_docs).toEqual(['narrative']);
  });

  it('prints at most one line per brand per process', async () => {
    const server = await seedDivergedBrand();
    const { client } = fakeClient(server);
    await maybeAutoSync('acme', { dataDirOverride: testDir, client, env: LIVE_ENV });
    await maybeAutoSync('acme', { dataDirOverride: testDir, client, env: LIVE_ENV, force: true });
    await maybeAutoSync('acme', { dataDirOverride: testDir, client, env: LIVE_ENV });
    expect(stderrChunks).toHaveLength(1);
  });

  it('a throttled read with a ledger-diverged doc prints the line (no network)', async () => {
    await mkdir(brandDir('acme', testDir), { recursive: true });
    await writeLedgerRaw({
      last_autosync_at: new Date().toISOString(),
      diverged_docs: ['context', 'narrative'],
    });
    const fetchManifest = vi.fn();
    const client = { ...offlineClient, fetchManifest } as unknown as ContextSyncClient;
    const result = await maybeAutoSync('acme', { dataDirOverride: testDir, client, env: LIVE_ENV });
    expect(result).toEqual({ ran: false, reason: 'throttled' });
    expect(fetchManifest).not.toHaveBeenCalled();
    expect(stderrChunks).toHaveLength(1);
    expect(stderrText()).toContain('Your acme brand context has diverged');
    expect(stderrText()).toContain('(context, narrative)');
    expect(stderrText()).toContain(STATUS_CMD);
  });

  it('a throttled read with no diverged docs on the ledger stays silent', async () => {
    await mkdir(brandDir('acme', testDir), { recursive: true });
    await writeLedgerRaw({ last_autosync_at: new Date().toISOString() });
    const result = await maybeAutoSync('acme', {
      dataDirOverride: testDir,
      client: offlineClient,
      env: LIVE_ENV,
    });
    expect(result).toEqual({ ran: false, reason: 'throttled' });
    expect(stderrText()).toBe('');
  });

  it('the manual `context autosync` trigger prints no preflight line (it reports per doc itself)', async () => {
    const server = await seedDivergedBrand();
    const { client } = fakeClient(server);
    const result = await maybeAutoSync('acme', {
      dataDirOverride: testDir,
      client,
      env: LIVE_ENV,
      trigger: 'manual',
    });
    expect(result.ran && result.conflicts).toBe(1);
    expect(stderrText()).toBe('');
  });

  it('caps the doc list in the line', () => {
    const line = divergedNoticeLine('acme', ['context', 'narrative', 'brain', 'config', 'corpus/a.md']);
    expect(line).toContain('(context, narrative, brain and 2 more)');
    expect(line.split('\n').filter(Boolean)).toHaveLength(1);
  });
});

describe('engine ledger markers', () => {
  it('a full sync clears diverged_docs once the doc is resolved', async () => {
    const server = await seedDivergedBrand();
    await sync('acme', { dataDirOverride: testDir, client: fakeClient(server).client });
    expect((await loadState('acme', testDir)).diverged_docs).toEqual(['narrative']);
    // Resolve by hand: the local copy now matches the server's.
    await writeFile(join(brandDir('acme', testDir), 'narrative.md'), 'teammate edit\n', 'utf8');
    await sync('acme', { dataDirOverride: testDir, client: fakeClient(server).client });
    const ledger = await readLedger();
    expect(ledger.diverged_docs).toBeUndefined();
    expect(ledger.docs.narrative?.server_revision).toBe(2);
  });
});

describe('pushAfterWrite notice reports conflicts', () => {
  it('a write whose only doc is diverged says it was not shared and names context status', async () => {
    const server = await seedDivergedBrand();
    const { client, pushes } = fakeClient(server);
    const result = await pushAfterWrite('acme', { dataDirOverride: testDir, client, env: LIVE_ENV });
    expect(result.published && result.conflicts).toBe(1);
    expect(pushes).toEqual([]);
    expect(stderrChunks).toHaveLength(1);
    expect(stderrText()).toContain('Could not share acme to your team:');
    expect(stderrText()).toContain("1 doc(s) have diverged from your team's copy and were not shared");
    expect(stderrText()).toContain(STATUS_CMD);
    expect((await readLedger()).diverged_docs).toEqual(['narrative']);
  });

  it('a write that shared some docs still reports the diverged one', async () => {
    const server = await seedDivergedBrand({ localAhead: true });
    const { client, pushes } = fakeClient(server);
    const result = await pushAfterWrite('acme', { dataDirOverride: testDir, client, env: LIVE_ENV });
    expect(result.published && result.pushed).toBe(1);
    expect(pushes).toEqual(['corpus/tone.md']);
    expect(stderrText()).toContain("✓ Shared acme to your team's brand context (1 doc(s)).");
    expect(stderrText()).toContain('1 doc(s) have diverged');
    expect(stderrText()).toContain(STATUS_CMD);
  });

  it('a clean write prints no conflict text', async () => {
    const server = await seedDivergedBrand({ localAhead: true });
    // Resolve narrative first so only the clean push remains.
    await writeFile(join(brandDir('acme', testDir), 'narrative.md'), 'teammate edit\n', 'utf8');
    const { client } = fakeClient(server);
    await pushAfterWrite('acme', { dataDirOverride: testDir, client, env: LIVE_ENV });
    expect(stderrText()).toContain('✓ Shared acme');
    expect(stderrText()).not.toContain('diverged');
  });
});

describe('a failed automatic push leaves a pending state (AC3)', () => {
  it('marks last_push failed, and the next clean push clears it', async () => {
    const server = await seedDivergedBrand({ localAhead: true });
    await writeFile(join(brandDir('acme', testDir), 'narrative.md'), 'teammate edit\n', 'utf8');
    const failed = await pushAfterWrite('acme', {
      dataDirOverride: testDir,
      client: offlineClient,
      env: LIVE_ENV,
    });
    expect(failed).toMatchObject({ published: false, reason: 'failed' });
    expect((await readLedger()).last_push?.outcome).toBe('failed');

    __resetPushAfterWriteNotices();
    const ok = await pushAfterWrite('acme', {
      dataDirOverride: testDir,
      client: fakeClient(server).client,
      env: LIVE_ENV,
    });
    expect(ok.published && ok.errors).toBe(0);
    expect((await readLedger()).last_push?.outcome).toBe('success');
  });

  it('never creates a brand dir for a brand that has none', async () => {
    await pushAfterWrite('ghost', { dataDirOverride: testDir, client: offlineClient, env: LIVE_ENV });
    await expect(readFile(contextSyncStatePath('ghost', testDir), 'utf8')).rejects.toThrow();
  });
});
