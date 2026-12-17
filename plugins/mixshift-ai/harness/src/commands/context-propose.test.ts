/**
 * `mixshift context propose` (mx-ops#18).
 *
 * The sync and timeline clients are mocked (no network, no credentials);
 * commander, the command handler, the proposal planner and the real
 * engine/local/state modules run against a temp data dir. Brands are fake.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Command } from 'commander';
import { parse as parseYaml } from 'yaml';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { registerContextCommands } from './context.js';
import { createContextSyncClient } from '../lib/context-sync/client.js';
import type { ContextSyncClient } from '../lib/context-sync/client.js';
import { createTimelineClient } from '../lib/timeline/client.js';
import { track, EventName } from '../lib/telemetry/index.js';
import { hashContent } from '../lib/context-sync/local.js';
import { loadCredentials } from '../lib/auth/credentials.js';
import { syncStakes } from '../lib/timeline/stake-sync.js';

vi.mock('../lib/context-sync/client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/context-sync/client.js')>();
  return { ...actual, createContextSyncClient: vi.fn() };
});
vi.mock('../lib/timeline/client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/timeline/client.js')>();
  return { ...actual, createTimelineClient: vi.fn() };
});
vi.mock('../lib/timeline/stake-sync.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/timeline/stake-sync.js')>();
  return { ...actual, syncStakes: vi.fn(async (brand: string) => ({ ok: true, brand, total: 1, permanent_failures: 0, created: 1, duplicates: 0, failed: 0, reports: [] })) };
});
vi.mock('../lib/auth/credentials.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/auth/credentials.js')>();
  return { ...actual, loadCredentials: vi.fn(actual.loadCredentials) };
});
vi.mock('../lib/telemetry/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/telemetry/index.js')>();
  return { ...actual, track: vi.fn(async () => {}) };
});

const CONTEXT = [
  'schema_version: 1',
  'brand_slug: acme-goods',
  'brand_name: Acme Goods',
  'last_updated: "2026-10-01"',
  'accounts:',
  '  - seller_id: 111 # main account',
  '    seller_name: Acme Goods US',
  '    account_type: SC',
  '    status: active',
  '    role: primary',
  'sources:',
  '  ad_metrics: campaignmetric',
  '  ops_revenue: ops',
  '  ops_revenue_field: rev',
  '  ops_units_field: units',
  '  ops_date_field: d',
  'management:',
  '  primary_metric: ACOS',
  '  acos_target_pct: 30  # agreed in March',
  '  attribution_window_days: 14',
  'negation:',
  '  competitor_brands:',
  '    - Rival One        # 40 clicks',
  'open_gaps:',
  '  - id: old-gap',
  '    note: |',
  '      An old question.',
  '',
].join('\n');

interface Harness {
  serverContent: string | undefined;
  putDoc: ReturnType<typeof vi.fn>;
  postEvent: ReturnType<typeof vi.fn>;
}

let tmpDataDir: string;
let stdout: string[];
let stderr: string[];
let exitCodeBefore: typeof process.exitCode;
let h: Harness;
let proposalPath: string;

function installClients(opts: { putStatus?: 'ok' | 'conflict'; timelineOk?: boolean } = {}): void {
  h.putDoc = vi.fn(async (input: { doc_type: string; content: string }) => {
    if (opts.putStatus === 'conflict') {
      return { ok: false as const, kind: 'revision_conflict' as const, message: 'conflict', friendly: 'The shared copy moved.' };
    }
    if (input.doc_type === 'context') h.serverContent = input.content;
    return { ok: true as const, status: 'updated' as const, revision: 2 };
  });
  const client: ContextSyncClient = {
    fetchManifest: async () => ({
      ok: true,
      brands: [
        {
          brand_slug: 'acme-goods',
          docs:
            h.serverContent !== undefined
              ? [
                  {
                    doc_type: 'context' as const,
                    revision: 1,
                    content_hash: hashContent(h.serverContent),
                    sensitivity: 'internal',
                    updated_at: '2026-10-01T00:00:00Z',
                    updated_by_actor: 'someone',
                  },
                ]
              : [],
        },
      ],
    }),
    fetchDoc: async () => ({ ok: false, kind: 'not_found', message: 'nf', friendly: 'nf' }),
    putDoc: h.putDoc as unknown as ContextSyncClient['putDoc'],
    putAssignment: async () => ({ ok: true }),
  };
  vi.mocked(createContextSyncClient).mockReturnValue(client);
  h.postEvent = vi.fn(async () =>
    opts.timelineOk === false
      ? { ok: false as const, kind: 'server_error' as const, message: 'x', friendly: 'The timeline is unavailable.' }
      : { ok: true as const, id: 'evt-1' },
  );
  vi.mocked(createTimelineClient).mockReturnValue({
    listEvents: vi.fn(),
    postEvent: h.postEvent,
    corroborateEvent: vi.fn(),
  } as unknown as ReturnType<typeof createTimelineClient>);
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
const propose = (...a: string[]) => run('--json', 'context', 'propose', '--brand', 'acme-goods', '--file', proposalPath, ...a);

const lastJson = (): Record<string, any> => {
  const lines = stdout.join('').trim().split('\n');
  return JSON.parse(lines[lines.length - 1] as string);
};
const contextFile = () => join(tmpDataDir, 'clients', 'acme-goods', 'context.yaml');

async function seed(text = CONTEXT, published = true): Promise<void> {
  await mkdir(join(tmpDataDir, 'clients', 'acme-goods'), { recursive: true });
  await writeFile(contextFile(), text, 'utf8');
  if (published) h.serverContent = text;
}

async function writeProposal(p: unknown): Promise<void> {
  await writeFile(proposalPath, JSON.stringify(p), 'utf8');
}

const GOOD = {
  summary: 'Two competitors and a closed gap from a harvest session',
  source: { kind: 'session', ref: 'https://example.com/run/1' },
  skill_id: 'mx-search-term-harvest',
  ops: [
    { op: 'add', path: 'negation.competitor_brands', value: 'Rival Two', evidence: '12 orders' },
    { op: 'add', path: 'open_gaps', value: { id: 'new-gap', note: 'A new question.' } },
    { op: 'delete', path: 'open_gaps[id=old-gap]' },
  ],
};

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
  vi.mocked(loadCredentials).mockReset();
  vi.mocked(loadCredentials).mockImplementation(
    (await vi.importActual<typeof import('../lib/auth/credentials.js')>('../lib/auth/credentials.js')).loadCredentials,
  );
  tmpDataDir = await mkdtemp(join(tmpdir(), 'mx-propose-'));
  proposalPath = join(tmpDataDir, 'proposal.json');
  h = { serverContent: undefined, putDoc: vi.fn(), postEvent: vi.fn() };
  installClients();
});

afterEach(async () => {
  vi.restoreAllMocks();
  process.exitCode = exitCodeBefore;
  await rm(tmpDataDir, { recursive: true, force: true });
});

describe('preview', () => {
  it('shows the diff and a plan hash, and writes nothing', async () => {
    await seed();
    await writeProposal(GOOD);
    await propose();
    const out = lastJson();
    expect(out.status).toBe('ok');
    expect(out.result).toBe('dry_run');
    expect(out.changed_count).toBe(3);
    expect(out.plan_hash).toMatch(/^[0-9a-f]{12}$/);
    expect(JSON.stringify(out.diff)).toContain('+     - Rival Two');
    expect(await readFile(contextFile(), 'utf8')).toBe(CONTEXT);
    expect(h.putDoc).not.toHaveBeenCalled();
    expect(h.postEvent).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
  });

  it('reports no change when every edit is already in place', async () => {
    await seed();
    await writeProposal({ ...GOOD, ops: [{ op: 'add', path: 'negation.competitor_brands', value: 'rival one' }] });
    await propose();
    expect(lastJson().result).toBe('no_change');
  });

  it('is allowed under a service credential (preview only)', async () => {
    await seed();
    await writeProposal(GOOD);
    vi.mocked(loadCredentials).mockResolvedValue({ credentials: { service: { client_id: 'x' } } } as never);
    await propose();
    expect(lastJson().result).toBe('dry_run');
  });
});

describe('commit', () => {
  it('refuses without --expect', async () => {
    await seed();
    await writeProposal(GOOD);
    await propose('--commit');
    expect(lastJson()).toMatchObject({ status: 'refused', reason: 'commit_without_expect' });
    expect(h.putDoc).not.toHaveBeenCalled();
  });

  it('refuses when the plan changed since the preview', async () => {
    await seed();
    await writeProposal(GOOD);
    await propose('--commit', '--expect', 'deadbeef0000');
    expect(lastJson()).toMatchObject({ status: 'refused', reason: 'plan_changed' });
    expect(await readFile(contextFile(), 'utf8')).toBe(CONTEXT);
  });

  it('publishes exactly the previewed change and records a timeline note', async () => {
    await seed();
    await writeProposal(GOOD);
    await propose();
    const hash = lastJson().plan_hash as string;
    stdout = [];
    await propose('--commit', '--expect', hash);
    const out = lastJson();
    expect(out).toMatchObject({ status: 'ok', result: 'committed', changed_count: 3 });
    const local = await readFile(contextFile(), 'utf8');
    expect(h.serverContent).toBe(local);
    const doc = parseYaml(local);
    expect(doc.negation.competitor_brands).toEqual(['Rival One', 'Rival Two']);
    expect(doc.open_gaps.map((g: { id: string }) => g.id)).toEqual(['new-gap']);
    expect(local).toContain('acos_target_pct: 30  # agreed in March');
    expect(h.postEvent).toHaveBeenCalledTimes(1);
    const posted = h.postEvent.mock.calls[0]![0];
    expect(posted).toMatchObject({
      brand_slug: 'acme-goods',
      family: 'comment',
      kind: 'comment',
      source_ref: 'https://example.com/run/1',
      skill_id: 'mx-search-term-harvest',
    });
    expect(posted.payload.note).toContain('Two competitors and a closed gap');
    expect(posted.payload.note).toContain('add negation.competitor_brands');
  });

  it('still reports success when only the timeline note fails', async () => {
    installClients({ timelineOk: false });
    await seed();
    await writeProposal(GOOD);
    await propose();
    const hash = lastJson().plan_hash as string;
    stdout = [];
    await propose('--commit', '--expect', hash);
    const out = lastJson();
    expect(out.result).toBe('committed');
    expect(out.timeline).toMatchObject({ recorded: false });
  });

  it('puts the local file back when publishing fails', async () => {
    await seed();
    await writeProposal(GOOD);
    await propose();
    const hash = lastJson().plan_hash as string;
    installClients({ putStatus: 'conflict' });
    stdout = [];
    await propose('--commit', '--expect', hash);
    expect(lastJson()).toMatchObject({ status: 'error', kind: 'push_failed', rolled_back: true });
    expect(await readFile(contextFile(), 'utf8')).toBe(CONTEXT);
    expect(h.postEvent).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });

  it('refuses to commit when the saved sign-in cannot be read', async () => {
    await seed();
    await writeProposal(GOOD);
    vi.mocked(loadCredentials).mockRejectedValue(new Error('corrupt credentials file'));
    await propose('--commit', '--expect', 'abcdefabcdef');
    expect(lastJson()).toMatchObject({ status: 'refused', reason: 'credentials_unreadable' });
    expect(await readFile(contextFile(), 'utf8')).toBe(CONTEXT);
  });

  it('refuses to commit under a service credential', async () => {
    await seed();
    await writeProposal(GOOD);
    vi.mocked(loadCredentials).mockResolvedValue({ credentials: { service: { client_id: 'x' } } } as never);
    await propose('--commit', '--expect', 'abcdefabcdef');
    expect(lastJson()).toMatchObject({ status: 'refused', reason: 'unattended_credential' });
  });

  it('refuses when this computer has unpublished changes to the brand', async () => {
    await seed();
    await writeFile(contextFile(), CONTEXT.replace('acos_target_pct: 30', 'acos_target_pct: 31'), 'utf8');
    // The ledger must know the published revision for the local edit to read as local-ahead.
    await writeProposal(GOOD);
    await propose();
    const out = lastJson();
    expect(out.status).toBe('refused');
    expect(['context_has_unpublished_changes', 'context_not_current']).toContain(out.reason);
  });
});

describe('input checks', () => {
  it('rejects an invalid proposal with every issue', async () => {
    await seed();
    await writeProposal({ summary: 'x', source: { kind: 'session' }, ops: [{ op: 'set', path: 'brand_slug', value: 'y' }] });
    await propose();
    const out = lastJson();
    expect(out).toMatchObject({ status: 'refused', reason: 'invalid_proposal' });
    expect(out.issues.join(' ')).toContain('brand_slug');
  });

  it('rejects a proposal naming a different brand', async () => {
    await seed();
    await writeProposal({ ...GOOD, brand: 'other-brand' });
    await propose();
    expect(lastJson()).toMatchObject({ status: 'refused', reason: 'brand_mismatch' });
  });

  it('rejects a change that would break the schema', async () => {
    await seed();
    await writeProposal({ ...GOOD, ops: [{ op: 'set', path: 'management.acos_target_pct', value: 'thirty' }] });
    await propose();
    expect(lastJson()).toMatchObject({ status: 'refused', reason: 'result_invalid' });
  });

  it('records a decline without touching anything', async () => {
    await seed();
    await writeProposal(GOOD);
    await run('--json', 'context', 'propose', '--brand', 'acme-goods', '--file', proposalPath, '--decline', '--reason', 'not_a_task');
    expect(lastJson()).toMatchObject({ status: 'ok', result: 'declined', reason: 'not_a_task' });
    expect(h.putDoc).not.toHaveBeenCalled();
    const calls = vi.mocked(track).mock.calls.map((c) => c[0]);
    const decl = calls.find((c) => c.event_name === EventName.ContextProposalDeclined);
    expect(decl?.payload).toMatchObject({ decline_reason: 'not_a_task', source_kind: 'session' });
  });

  it('keeps brand, paths and text out of telemetry', async () => {
    await seed();
    await writeProposal(GOOD);
    await propose();
    const payloads = JSON.stringify(vi.mocked(track).mock.calls.map((c) => c[0].payload));
    expect(payloads).not.toContain('acme-goods');
    expect(payloads).not.toContain('competitor_brands');
    expect(payloads).not.toContain('Rival Two');
  });
});

describe('review fixes', () => {
  it('shows the timeline note in the preview, and the hash covers the summary', async () => {
    await seed();
    await writeProposal(GOOD);
    await propose();
    const first = lastJson();
    expect(first.timeline_note).toContain('Two competitors and a closed gap');
    stdout = [];
    await writeProposal({ ...GOOD, summary: 'A different summary' });
    await propose('--commit', '--expect', first.plan_hash);
    expect(lastJson()).toMatchObject({ status: 'refused', reason: 'plan_changed' });
    expect(h.putDoc).not.toHaveBeenCalled();
  });

  it('refuses --decline with --commit, and --reason without --decline', async () => {
    await seed();
    await writeProposal(GOOD);
    await propose('--decline', '--commit');
    expect(lastJson()).toMatchObject({ status: 'refused', reason: 'invalid_proposal' });
    stdout = [];
    await propose('--reason', 'wrong');
    expect(lastJson()).toMatchObject({ status: 'refused', reason: 'invalid_proposal' });
  });

  it('sends structural events to the timeline after publishing them', async () => {
    await seed();
    await writeProposal({
      ...GOOD,
      ops: [{ op: 'add', path: 'structural_events', value: { id: 'promo-1', type: 'promotional_window', affects: [], start: '2030-03-01', interpretation: 'Spring promotion.' } }],
    });
    await propose();
    const hash = lastJson().plan_hash as string;
    stdout = [];
    await propose('--commit', '--expect', hash);
    const out = lastJson();
    expect(out.result).toBe('committed');
    expect(out.stakes).toMatchObject({ synced: true, created: 1 });
    expect(vi.mocked(syncStakes)).toHaveBeenCalledTimes(1);
  });

  it('previews an event too long for the timeline and says it will be shortened there', async () => {
    await seed();
    await writeProposal({
      ...GOOD,
      ops: [
        { op: 'add', path: 'structural_events', value: { id: 'long-1', type: 'promotional_window', affects: [], start: '2030-03-01', interpretation: 'x'.repeat(3000) } },
        { op: 'append_note', path: 'structural_events[id=long-1].interpretation', text: 'y'.repeat(1500) },
      ],
    });
    await propose();
    expect(lastJson()).toMatchObject({ status: 'ok', result: 'dry_run', timeline_shortened: [{ id: 'long-1', chars: 4501 }] });
    expect(await readFile(contextFile(), 'utf8')).toBe(CONTEXT);
  });

  it('refuses an event the timeline can never take (a duplicate id) before writing anything', async () => {
    await seed();
    const ev = { id: 'dup-1', type: 'promotional_window', affects: [], start: '2030-03-01', interpretation: 'One.' };
    await writeProposal({ ...GOOD, ops: [{ op: 'add', path: 'structural_events', value: ev }] });
    await propose();
    const hash = lastJson().plan_hash as string;
    await propose('--commit', '--expect', hash);
    // a second, different event under the same id
    await writeProposal({ ...GOOD, ops: [{ op: 'add', path: 'structural_events', value: { ...ev, interpretation: 'Two.' } }] });
    stdout = [];
    await propose();
    expect(lastJson()).toMatchObject({ status: 'refused', reason: 'timeline_limit', timeline_problems: [{ id: 'dup-1' }] });
  });

  it('names the structural events that did not reach the timeline', async () => {
    await seed();
    await writeProposal({
      ...GOOD,
      ops: [{ op: 'add', path: 'structural_events', value: { id: 'promo-1', type: 'promotional_window', affects: [], start: '2030-03-01', interpretation: 'Spring promotion.' } }],
    });
    await propose();
    const hash = lastJson().plan_hash as string;
    vi.mocked(syncStakes).mockResolvedValueOnce({
      ok: false, brand: 'demo-brand', total: 1, permanent_failures: 1, created: 0, duplicates: 0, failed: 1,
      reports: [{ id: 'promo-1', outcome: 'failed', detail: 'boom', permanent: true, category: 'promotional_window', date_known: true }],
    } as never);
    stdout = [];
    await propose('--commit', '--expect', hash);
    expect(lastJson().stakes).toMatchObject({ synced: false, failed: 1, failures: [{ id: 'promo-1', detail: 'boom' }] });
  });

  it('does not sync stakes when no structural event changed', async () => {
    await seed();
    await writeProposal(GOOD);
    await propose();
    const hash = lastJson().plan_hash as string;
    stdout = [];
    await propose('--commit', '--expect', hash);
    expect(vi.mocked(syncStakes)).not.toHaveBeenCalled();
  });

  it('says the change may not have been published when publishing fails', async () => {
    await seed();
    await writeProposal(GOOD);
    await propose();
    const hash = lastJson().plan_hash as string;
    installClients({ putStatus: 'conflict' });
    stdout = [];
    await propose('--commit', '--expect', hash);
    expect(lastJson().message).toMatch(/may not have been published/);
  });
});

