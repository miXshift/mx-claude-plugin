/**
 * `mixshift context revisions`, `context pull --rev <n>`, `context diff`
 * (mx-ops#651), on GET /api/context/revisions.
 *
 * The gateway client is mocked (no network, no credentials); commander, the
 * command handlers, and the real engine/local/state modules run for real
 * against a temp data dir. All brands, people and values are fake.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Command } from 'commander';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { registerContextCommands } from './context.js';
import { parseDocKey, parseRevisionNumber } from './context-revisions.js';
import {
  createContextSyncClient,
  revisionDocResultFrom,
  revisionListResultFrom,
} from '../lib/context-sync/client.js';
import type { ContextSyncClient } from '../lib/context-sync/client.js';
import { push } from '../lib/context-sync/engine.js';
import { hashContent } from '../lib/context-sync/local.js';
import { emptyState, saveState } from '../lib/context-sync/state.js';
import { track } from '../lib/telemetry/index.js';
import type {
  FetchRevisionResult,
  ListRevisionsResult,
  WireRevisionDoc,
} from '../lib/context-sync/types.js';

vi.mock('../lib/context-sync/client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/context-sync/client.js')>();
  return { ...actual, createContextSyncClient: vi.fn() };
});
vi.mock('../lib/telemetry/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/telemetry/index.js')>();
  return { ...actual, track: vi.fn(async () => {}) };
});

const BRAND = 'acme-goods';
const ACTOR = 'am@agency.example';

/**
 * The required brand-context fields, the same in every revision, so each
 * revision is a context.yaml that validates (mx-ops#791: push refuses one
 * that does not). Identical lines in every revision leave the diffs below
 * unchanged.
 */
const VALID_BASE = [
  'schema_version: 1',
  'brand_slug: acme-goods',
  'brand_name: Acme Goods',
  'last_updated: "2026-07-01"',
  'accounts:',
  '  - seller_id: 1',
  '    seller_name: Acme Goods',
  '    account_type: SC',
  '    status: active',
  '    role: primary',
  'sources:',
  '  ad_metrics: sp_campaigns_metric',
  '  ops_revenue: mws_orders',
  '  ops_revenue_field: revenue',
  '  ops_units_field: units',
  '  ops_date_field: date',
  'management:',
  '  primary_metric: ACOS',
  '  acos_target_pct: 25',
  '  attribution_window_days: 14',
];

/** Three revisions of context.yaml: a script overwrote the status markers in revision 3. */
const REV_CONTENT: Record<number, string> = {
  1: [...VALID_BASE, ''].join('\n'),
  2: [
    ...VALID_BASE,
    'daily_settlement_curve:',
    '  by_campaign_type:',
    '    sp: { status: settled }',
    '    sb: { status: settling }',
    '    sd: { status: settled }',
    '',
  ].join('\n'),
  3: [
    ...VALID_BASE,
    'daily_settlement_curve:',
    '  by_campaign_type:',
    '    sp: { status: null }',
    '    sb: { status: null }',
    '    sd: { status: null }',
    '',
  ].join('\n'),
};
const HEAD = 3;

function revDoc(revision: number): WireRevisionDoc {
  return {
    brand_slug: BRAND,
    doc_type: 'context',
    revision,
    op: revision === 1 ? 'create' : 'update',
    base_revision: revision === 1 ? null : revision - 1,
    content_hash: hashContent(REV_CONTENT[revision]!),
    content: REV_CONTENT[revision]!,
    actor: revision === 3 ? 'script@agency.example' : ACTOR,
    client_id: revision === 3 ? 'svc_nightly' : 'mx-claude-plugin',
    created_at: `2026-12-1${revision}T10:00:00.000Z`,
    head_revision: HEAD,
  };
}

interface Harness {
  listCalls: Array<{ brand: string; docType: string; corpusName?: string; page?: unknown }>;
  fetchCalls: number[];
  putDoc: ReturnType<typeof vi.fn>;
  listResult: ListRevisionsResult | null;
  fetchOverride: FetchRevisionResult | null;
  /** Drop listRevisions/fetchRevision entirely (a client built before the route). */
  noRevisionMethods: boolean;
}

let tmpDataDir: string;
let stdout: string[];
let stderr: string[];
let exitCodeBefore: typeof process.exitCode;
let h: Harness;

function buildClient(): ContextSyncClient {
  h.putDoc = vi.fn(async () => ({ ok: true as const, status: 'updated' as const, revision: HEAD + 1 }));
  const client: ContextSyncClient = {
    fetchManifest: async () => ({
      ok: true,
      brands: [
        {
          brand_slug: BRAND,
          docs: [
            {
              doc_type: 'context',
              revision: HEAD,
              content_hash: hashContent(REV_CONTENT[HEAD]!),
              sensitivity: 'internal',
              updated_at: '2026-12-13T10:00:00.000Z',
              updated_by_actor: 'script@agency.example',
            },
          ],
        },
      ],
    }),
    fetchDoc: async () => ({ ok: false, kind: 'not_found', message: 'nf', friendly: 'nf' }),
    putDoc: h.putDoc as unknown as ContextSyncClient['putDoc'],
    putAssignment: async () => ({ ok: true }),
  };
  if (!h.noRevisionMethods) {
    client.listRevisions = async (brand, docType, corpusName, page) => {
      h.listCalls.push({ brand, docType, ...(corpusName ? { corpusName } : {}), page });
      if (h.listResult) return h.listResult;
      return {
        ok: true,
        brand_slug: brand,
        doc_type: docType,
        head_revision: HEAD,
        has_more: false,
        revisions: [3, 2, 1].map((r) => {
          const d = revDoc(r);
          return {
            revision: d.revision,
            op: d.op,
            base_revision: d.base_revision,
            content_hash: d.content_hash,
            actor: d.actor,
            client_id: d.client_id,
            created_at: d.created_at,
          };
        }),
      };
    };
    client.fetchRevision = async (_brand, _docType, _corpusName, revision) => {
      h.fetchCalls.push(revision);
      if (h.fetchOverride) return h.fetchOverride;
      if (!(revision in REV_CONTENT)) {
        return revisionDocResultFrom(
          { ok: false, kind: 'revision_not_found', friendly: `no revision ${revision}`, head_revision: HEAD },
          404,
        );
      }
      return { ok: true, doc: revDoc(revision) };
    };
  }
  return client;
}

function installClient(): ContextSyncClient {
  const client = buildClient();
  vi.mocked(createContextSyncClient).mockReturnValue(client);
  return client;
}

function buildProgram(): Command {
  const program = new Command();
  program.exitOverride();
  program.configureOutput({ writeOut: () => {}, writeErr: () => {} });
  program.option('--json', 'json', false).option('--data-dir <path>', 'data dir');
  registerContextCommands(program);
  return program;
}

async function run(...args: string[]): Promise<void> {
  await buildProgram().parseAsync(['node', 'mixshift', '--data-dir', tmpDataDir, ...args]);
}

const out = () => stdout.join('');
const err = () => stderr.join('');
const json = (): Record<string, any> => JSON.parse(out());
const cacheFile = () => join(tmpDataDir, 'clients', BRAND, 'context.yaml');

/** The local copy is in step with the shared head (revision 3). */
async function seedInSync(): Promise<void> {
  await mkdir(join(tmpDataDir, 'clients', BRAND), { recursive: true });
  await writeFile(cacheFile(), REV_CONTENT[HEAD]!, 'utf8');
  const state = emptyState();
  state.docs.context = {
    server_revision: HEAD,
    last_synced_hash: hashContent(REV_CONTENT[HEAD]!),
    last_synced_at: '2026-12-13T10:00:00.000Z',
  };
  await saveState(BRAND, state, tmpDataDir);
}

beforeEach(async () => {
  vi.clearAllMocks();
  exitCodeBefore = process.exitCode;
  process.exitCode = undefined;
  stdout = [];
  stderr = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((c: unknown): boolean => {
    stdout.push(String(c));
    return true;
  });
  vi.spyOn(process.stderr, 'write').mockImplementation((c: unknown): boolean => {
    stderr.push(String(c));
    return true;
  });
  tmpDataDir = await mkdtemp(join(tmpdir(), 'mx-ctx-revs-'));
  h = {
    listCalls: [],
    fetchCalls: [],
    putDoc: vi.fn(),
    listResult: null,
    fetchOverride: null,
    noRevisionMethods: false,
  };
  installClient();
});

afterEach(async () => {
  vi.restoreAllMocks();
  process.exitCode = exitCodeBefore;
  await rm(tmpDataDir, { recursive: true, force: true });
});

describe('argument parsing', () => {
  it('parses doc keys and refuses unsafe corpus names', () => {
    expect(parseDocKey(undefined)).toEqual({ key: 'context', docType: 'context' });
    expect(parseDocKey('narrative')).toEqual({ key: 'narrative', docType: 'narrative' });
    expect(parseDocKey('research')).toEqual({ key: 'research', docType: 'research' });
    expect(parseDocKey('corpus/faq.md')).toEqual({ key: 'corpus/faq.md', docType: 'corpus', corpusName: 'faq.md' });
    expect(parseDocKey('corpus/../evil')).toBeNull();
    expect(parseDocKey('corpus/')).toBeNull();
    expect(parseDocKey('secrets')).toBeNull();
  });

  it('parses revision numbers as whole numbers from 1', () => {
    expect(parseRevisionNumber('12')).toBe(12);
    expect(parseRevisionNumber('0')).toBeNull();
    expect(parseRevisionNumber('-1')).toBeNull();
    expect(parseRevisionNumber('1.5')).toBeNull();
    expect(parseRevisionNumber('01')).toBeNull();
    expect(parseRevisionNumber(undefined)).toBeNull();
  });
});

describe('context revisions', () => {
  it('lists the revisions newest first with who saved each and through which app', async () => {
    await run('context', 'revisions', '--brand', BRAND);
    const text = out();
    expect(text).toContain(`${BRAND}  context.yaml  current revision 3`);
    expect(text).toMatch(/\n\s+3 {2}2026-12-13T10:00:00\.000Z\s+script@agency\.example\s+svc_nightly {2}\(current\)/);
    expect(text).toMatch(/\n\s+2 {2}2026-12-12T10:00:00\.000Z\s+am@agency\.example\s+mx-claude-plugin/);
    expect(text.indexOf('    3  ')).toBeLessThan(text.indexOf('    2  '));
    expect(text).toContain(`mixshift context pull --brand ${BRAND} --rev <n>`);
    expect(text).toContain(`mixshift context diff --brand ${BRAND} --rev <n>`);
    expect(h.listCalls).toEqual([{ brand: BRAND, docType: 'context', page: {} }]);
    expect(h.putDoc).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
  });

  it('--json carries the list, and next_before when older revisions exist', async () => {
    h.listResult = {
      ok: true,
      brand_slug: BRAND,
      doc_type: 'context',
      head_revision: 80,
      has_more: true,
      revisions: [
        { revision: 80, op: 'update', base_revision: 79, content_hash: 'a', actor: ACTOR, client_id: 'x', created_at: 't' },
        { revision: 79, op: 'update', base_revision: 78, content_hash: 'b', actor: ACTOR, client_id: 'x', created_at: 't' },
      ],
    };
    await run('--json', 'context', 'revisions', '--brand', BRAND, '--limit', '2');
    expect(json()).toMatchObject({
      status: 'ok',
      brand: BRAND,
      doc: 'context',
      head_revision: 80,
      has_more: true,
      next_before: 79,
    });
    expect(json().revisions).toHaveLength(2);
    expect(h.listCalls[0]!.page).toEqual({ limit: 2 });
  });

  it('pages with --before and names a corpus doc with --doc', async () => {
    await run('context', 'revisions', '--brand', BRAND, '--doc', 'corpus/faq.md', '--before', '7');
    expect(h.listCalls).toEqual([{ brand: BRAND, docType: 'corpus', corpusName: 'faq.md', page: { before: 7 } }]);
    expect(out()).toContain('corpora/faq.md');
    expect(out()).toContain('--doc corpus/faq.md');
  });

  it('a 404 unknown (an older service) says revision history is not available yet', async () => {
    h.listResult = revisionListResultFrom({ ok: false, kind: 'unknown', friendly: 'not_found' }, 404);
    await run('context', 'revisions', '--brand', BRAND);
    expect(err()).toContain('Revision history is not available on this MixShift service yet');
    expect(err()).not.toContain('no shared');
    expect(process.exitCode).toBe(1);
  });

  it('a client with no revisions method reads as not available too', async () => {
    h.noRevisionMethods = true;
    installClient();
    await run('--json', 'context', 'revisions', '--brand', BRAND);
    expect(json()).toMatchObject({ status: 'error', kind: 'unsupported' });
  });

  it('a 404 not_found names the brand and the doc', async () => {
    h.listResult = revisionListResultFrom({ ok: false, kind: 'not_found', friendly: 'No such context doc.' }, 404);
    await run('context', 'revisions', '--brand', BRAND, '--doc', 'narrative');
    expect(err()).toContain(`no shared narrative.md for brand "${BRAND}"`);
    expect(process.exitCode).toBe(1);
  });

  it('refuses a missing brand, a bad --doc and a bad --limit before any call', async () => {
    await run('context', 'revisions');
    expect(err()).toContain('needs --brand');
    await run('context', 'revisions', '--brand', BRAND, '--doc', 'corpus/../x');
    await run('context', 'revisions', '--brand', BRAND, '--limit', '201');
    await run('context', 'revisions', '--brand', '../evil');
    expect(h.listCalls).toEqual([]);
    expect(process.exitCode).toBe(1);
  });

  it('never puts the brand, an actor or content in telemetry', async () => {
    await run('context', 'revisions', '--brand', BRAND);
    const calls = vi.mocked(track).mock.calls.map((c) => JSON.stringify(c[0]));
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('context_sync.revisions_listed');
    for (const c of calls) {
      expect(c).not.toContain(BRAND);
      expect(c).not.toContain(ACTOR);
    }
  });
});

describe('context pull --rev', () => {
  it('prints the revision to stdout and writes nothing (the local copy is untouched)', async () => {
    await seedInSync();
    await run('context', 'pull', '--brand', BRAND, '--rev', '2');
    expect(out()).toBe(REV_CONTENT[2]);
    expect(err()).toContain(`Revision 2 of ${BRAND}'s context.yaml (saved 2026-12-12T10:00:00.000Z by ${ACTOR}`);
    expect(err()).toContain('The current revision is 3.');
    expect(err()).toContain('Nothing was written');
    expect(err()).toContain(`mixshift context push --brand ${BRAND}`);
    expect(await readFile(cacheFile(), 'utf8')).toBe(REV_CONTENT[3]);
    expect(h.fetchCalls).toEqual([2]);
    expect(h.putDoc).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
  });

  it('--json returns the content and the revision details', async () => {
    await run('--json', 'context', 'pull', '--brand', BRAND, '--rev', '2');
    expect(json()).toMatchObject({
      status: 'ok',
      brand: BRAND,
      doc: 'context',
      revision: 2,
      head_revision: 3,
      is_head: false,
      actor: ACTOR,
      content: REV_CONTENT[2],
    });
  });

  it('--out writes the revision to a file and leaves the local copy alone', async () => {
    await seedInSync();
    const target = join(tmpDataDir, 'old-context.yaml');
    await run('context', 'pull', '--brand', BRAND, '--rev', '2', '--out', target);
    expect(await readFile(target, 'utf8')).toBe(REV_CONTENT[2]);
    expect(await readFile(cacheFile(), 'utf8')).toBe(REV_CONTENT[3]);
    expect(out()).toContain(`File: ${target}`);
    expect(out()).toContain('Nothing else changed');
    expect(process.exitCode).toBeUndefined();
  });

  it('--out refuses to overwrite an existing file unless --force', async () => {
    const target = join(tmpDataDir, 'keep.yaml');
    await writeFile(target, 'mine\n', 'utf8');
    await run('context', 'pull', '--brand', BRAND, '--rev', '2', '--out', target);
    expect(err()).toContain('already exists');
    expect(await readFile(target, 'utf8')).toBe('mine\n');
    expect(h.fetchCalls).toEqual([]);
    expect(process.exitCode).toBe(1);

    process.exitCode = undefined;
    await run('context', 'pull', '--brand', BRAND, '--rev', '2', '--out', target, '--force');
    expect(await readFile(target, 'utf8')).toBe(REV_CONTENT[2]);
    expect(process.exitCode).toBeUndefined();
  });

  it('restore recipe: the revision written over the local copy publishes as a new revision on base = head', async () => {
    await seedInSync();
    await run('context', 'pull', '--brand', BRAND, '--rev', '2', '--out', cacheFile(), '--force');
    expect(await readFile(cacheFile(), 'utf8')).toBe(REV_CONTENT[2]);
    expect(out()).toContain('now locally edited');
    expect(h.putDoc).not.toHaveBeenCalled();

    // The publish step of the recipe (`mixshift context push`), through the real engine.
    const client = buildClient();
    const manifest = await client.fetchManifest();
    if (!manifest.ok) throw new Error('manifest');
    const r = await push(BRAND, { client, manifest: manifest.brands, dataDirOverride: tmpDataDir });
    expect(r.ok).toBe(true);
    expect(h.putDoc).toHaveBeenCalledTimes(1);
    expect(h.putDoc.mock.calls[0]![0]).toMatchObject({
      brand_slug: BRAND,
      doc_type: 'context',
      content: REV_CONTENT[2],
      base_revision: HEAD,
    });
  });

  it('an unknown revision names the current one', async () => {
    await run('context', 'pull', '--brand', BRAND, '--rev', '9');
    expect(err()).toContain(`has no revision 9. Its current revision is 3`);
    expect(err()).toContain(`mixshift context revisions --brand ${BRAND}`);
    expect(process.exitCode).toBe(1);
  });

  it('a 404 unknown (an older service) says revision history is not available yet', async () => {
    h.fetchOverride = revisionDocResultFrom({ ok: false, kind: 'unknown', friendly: 'not_found' }, 404);
    await run('--json', 'context', 'pull', '--brand', BRAND, '--rev', '2');
    expect(json()).toMatchObject({ status: 'error', kind: 'unsupported' });
    expect(json().message).toContain('not available on this MixShift service yet');
  });

  it('needs --brand and a valid --rev', async () => {
    await run('context', 'pull', '--rev', '2');
    expect(err()).toContain('needs --brand');
    await run('context', 'pull', '--brand', BRAND, '--rev', 'abc');
    expect(err()).toContain('--rev must be a revision number');
    expect(h.fetchCalls).toEqual([]);
    expect(process.exitCode).toBe(1);
  });

  it('--doc or --out without --rev is refused, not a sync', async () => {
    await run('context', 'pull', '--brand', BRAND, '--out', join(tmpDataDir, 'x.yaml'));
    expect(err()).toContain('only apply with --rev');
    expect(h.fetchCalls).toEqual([]);
    expect(process.exitCode).toBe(1);
  });

  it('telemetry carries no brand, path or content', async () => {
    const target = join(tmpDataDir, 'private-path.yaml');
    await run('context', 'pull', '--brand', BRAND, '--rev', '2', '--out', target);
    const calls = vi.mocked(track).mock.calls.map((c) => JSON.stringify(c[0]));
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('context_sync.revision_pulled');
    expect(calls[0]).not.toContain(BRAND);
    expect(calls[0]).not.toContain('private-path');
    expect(calls[0]).not.toContain('settled');
  });
});

describe('context diff', () => {
  it('shows what changed from the revision to the current one, read-only', async () => {
    await seedInSync();
    await run('context', 'diff', '--brand', BRAND, '--rev', '2');
    const text = out();
    expect(text).toContain(`--- revision 2 of ${BRAND}'s context.yaml`);
    expect(text).toContain('+++ revision 3 (current)');
    expect(text).toContain('-     sp: { status: settled }');
    expect(text).toContain('+     sp: { status: null }');
    expect(text).toContain('3 line(s) only in revision 2, 3 line(s) only in revision 3 (current)');
    expect(h.fetchCalls).toEqual([2, 3]);
    expect(h.putDoc).not.toHaveBeenCalled();
    expect(await readFile(cacheFile(), 'utf8')).toBe(REV_CONTENT[3]);
    expect(process.exitCode).toBeUndefined();
  });

  it('--json gives the counts and hunks', async () => {
    await run('--json', 'context', 'diff', '--brand', BRAND, '--rev', '2');
    expect(json()).toMatchObject({
      status: 'ok',
      head_revision: 3,
      from: { revision: 2 },
      to: { revision: 3 },
      identical: false,
      removed: 3,
      added: 3,
    });
    expect(json().hunks.length).toBeGreaterThan(0);
  });

  it('--against local compares with the local copy', async () => {
    await seedInSync();
    await writeFile(cacheFile(), REV_CONTENT[2]!, 'utf8');
    await run('context', 'diff', '--brand', BRAND, '--rev', '2', '--against', 'local');
    expect(out()).toContain('No difference: revision 2 and your local copy have the same content.');
    expect(h.fetchCalls).toEqual([2]);
  });

  it('--against <m> compares two revisions', async () => {
    await run('context', 'diff', '--brand', BRAND, '--rev', '1', '--against', '2');
    expect(out()).toContain('+++ revision 2 (saved');
    expect(out()).toContain('+ daily_settlement_curve:');
    expect(h.fetchCalls).toEqual([1, 2]);
  });

  it('the current revision against itself has no difference and makes one call', async () => {
    await run('context', 'diff', '--brand', BRAND, '--rev', '3');
    expect(out()).toContain('No difference');
    expect(h.fetchCalls).toEqual([3]);
  });

  it('--against local with no local copy is a clear error', async () => {
    await run('context', 'diff', '--brand', BRAND, '--rev', '2', '--against', 'local');
    expect(err()).toContain('no local copy');
    expect(process.exitCode).toBe(1);
  });

  it('a 404 unknown (an older service) says revision history is not available yet', async () => {
    h.fetchOverride = revisionDocResultFrom({}, 404);
    await run('context', 'diff', '--brand', BRAND, '--rev', '2');
    expect(err()).toContain('Revision history is not available on this MixShift service yet');
    expect(process.exitCode).toBe(1);
  });

  it('needs --rev and a valid --against', async () => {
    await run('context', 'diff', '--brand', BRAND);
    expect(err()).toContain('needs --rev');
    await run('context', 'diff', '--brand', BRAND, '--rev', '2', '--against', 'yesterday');
    expect(err()).toContain('--against must be head, local, or a revision number');
    expect(h.fetchCalls).toEqual([]);
    expect(process.exitCode).toBe(1);
  });
});
