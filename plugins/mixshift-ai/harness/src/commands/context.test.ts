/**
 * Command-level tests for `mixshift context ...` option wiring.
 *
 * Two guards live in the command layer (not the engine) and are pinned here:
 *
 *   - `--force` without `--brand` is rejected before anything runs: forced
 *     resolution overwrites diverged docs wholesale, so its blast radius
 *     must be one explicitly named brand, never "every local brand".
 *   - `--brand <slug>` naming a brand that exists neither locally nor in
 *     the org manifest is an error (exit 1), not a "(no syncable docs)"
 *     no-op — a typo must not exit 0.
 *
 * The HTTP client factory is mocked (no network, no credentials); commander
 * parsing, the action handlers, and the real engine/local/state modules run
 * for real against a temp data dir. Telemetry's track() is stubbed so
 * nothing touches the data dir.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Command } from 'commander';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { stringify as stringifyYaml } from 'yaml';

import { registerContextCommands } from './context.js';
import { createContextSyncClient, type ContextSyncClient } from '../lib/context-sync/client.js';
import { maybeAutoSync } from '../lib/context-sync/autosync.js';
import { track } from '../lib/telemetry/index.js';
import { BrandArgumentError } from '../lib/errors.js';
import type { PutDocInput, WireManifestBrand } from '../lib/context-sync/types.js';
import { __resetRetiredNotices, formatLifecycleDate } from '../lib/context-sync/lifecycle.js';

vi.mock('../lib/context-sync/client.js', () => ({
  createContextSyncClient: vi.fn(),
}));

// FIX F: mock the autosync module so the `autosync` subcommand's own wiring
// (trigger:'manual', the wrapper's single telemetry row) can be pinned
// without depending on maybeAutoSync's internal VITEST guard / real sync
// logic. Every test that runs the `autosync` subcommand must configure this
// mock's return value explicitly (no shared default — see the "autosync
// command" describe block).
vi.mock('../lib/context-sync/autosync.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/context-sync/autosync.js')>();
  return { ...actual, maybeAutoSync: vi.fn() };
});

vi.mock('../lib/telemetry/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/telemetry/index.js')>();
  return {
    ...actual, // keep EventName real
    track: vi.fn(async () => {}),
  };
});

function fakeClient(brands: WireManifestBrand[]): ContextSyncClient {
  return {
    fetchManifest: async () => ({ ok: true, brands }),
    fetchDoc: async () => ({
      ok: false,
      kind: 'not_found',
      message: 'not found',
      friendly: 'No such doc.',
    }),
    putDoc: async () => ({ ok: true, status: 'created', revision: 1 }),
    putAssignment: async () => ({ ok: true }),
  };
}

/** Mirror the cli.ts wiring the context group hangs off in production. */
function buildProgram(): Command {
  const program = new Command();
  program.exitOverride(); // throw CommanderError instead of process.exit
  program.configureOutput({ writeOut: () => {}, writeErr: () => {} });
  program
    .option('--json', 'emit machine-readable JSON to stdout', false)
    .option('--data-dir <path>', 'override MIXSHIFT_DATA_DIR');
  registerContextCommands(program);
  return program;
}

async function runContext(...args: string[]): Promise<void> {
  await buildProgram().parseAsync(['node', 'mixshift', 'context', ...args]);
}

let tmpDataDir: string;
let stderrChunks: string[];
let exitCodeBefore: typeof process.exitCode;

beforeEach(async () => {
  vi.clearAllMocks();
  exitCodeBefore = process.exitCode;
  stderrChunks = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((): boolean => true);
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown): boolean => {
    stderrChunks.push(String(chunk));
    return true;
  });
  tmpDataDir = await mkdtemp(join(tmpdir(), 'mx-context-cmd-'));
  await mkdir(join(tmpDataDir, 'clients', 'acme'), { recursive: true });
  vi.mocked(createContextSyncClient).mockReturnValue(
    fakeClient([{ brand_slug: 'acme', docs: [] }]),
  );
});

afterEach(async () => {
  vi.restoreAllMocks();
  process.exitCode = exitCodeBefore;
  await rm(tmpDataDir, { recursive: true, force: true });
});

const stderrText = (): string => stderrChunks.join('');

// ---------------------------------------------------------------------------
// --force requires --brand (M4)
// ---------------------------------------------------------------------------

describe('--force blast radius', () => {
  it('rejects pull --force without --brand before touching the network', async () => {
    await runContext('pull', '--force', '--data-dir', tmpDataDir);

    expect(process.exitCode).toBe(1);
    expect(stderrText()).toContain('--force requires --brand');
    expect(createContextSyncClient).not.toHaveBeenCalled();
  });

  it('rejects push --force without --brand before touching the network', async () => {
    await runContext('push', '--force', '--data-dir', tmpDataDir);

    expect(process.exitCode).toBe(1);
    expect(stderrText()).toContain('--force requires --brand');
    expect(createContextSyncClient).not.toHaveBeenCalled();
  });

  it('accepts --force when --brand is given', async () => {
    await runContext('push', '--force', '--brand', 'acme', '--data-dir', tmpDataDir);

    expect(stderrText()).toBe('');
    expect(process.exitCode).toBe(exitCodeBefore ?? 0);
  });
});

// ---------------------------------------------------------------------------
// An invalid context.yaml is refused, with a non-zero exit (mx-ops#791)
// ---------------------------------------------------------------------------

describe('push refuses an invalid context.yaml', () => {
  it.each([[[]], [['--force']]])(
    'push %j: nothing PUT, the error class printed, exit 1',
    async (extra) => {
      await writeFile(
        join(tmpDataDir, 'clients', 'acme', 'context.yaml'),
        'brand_slug: acme\nbrand_name: [unclosed\n  - ]: nope: {{\n',
        'utf8',
      );
      const putDoc = vi.fn(async () => ({ ok: true as const, status: 'created' as const, revision: 1 }));
      vi.mocked(createContextSyncClient).mockReturnValue({
        ...fakeClient([{ brand_slug: 'acme', docs: [] }]),
        putDoc,
      });
      const stdout: string[] = [];
      vi.mocked(process.stdout.write).mockImplementation((chunk: unknown): boolean => {
        stdout.push(String(chunk));
        return true;
      });

      await runContext('push', '--brand', 'acme', ...extra, '--data-dir', tmpDataDir);

      expect(putDoc).not.toHaveBeenCalled();
      expect(stdout.join('')).toContain('malformed YAML');
      expect(process.exitCode).toBe(1);
    },
  );
});

// ---------------------------------------------------------------------------
// Unknown --brand is an error, not a no-op (m3)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// sync --quiet (P2 machine-friendly post-run form)
// ---------------------------------------------------------------------------

describe('sync --quiet', () => {
  let stdoutChunks: string[];

  beforeEach(() => {
    stdoutChunks = [];
    vi.mocked(process.stdout.write).mockImplementation((chunk: unknown): boolean => {
      stdoutChunks.push(String(chunk));
      return true;
    });
  });

  it('prints nothing when nothing happened', async () => {
    await runContext('sync', '--brand', 'acme', '--quiet', '--data-dir', tmpDataDir);
    expect(stdoutChunks.join('')).toBe('');
    expect(stderrText()).toBe('');
    expect(process.exitCode ?? 0).toBe(0);
  });

  it('still prints when a doc moved (server-only pull)', async () => {
    const content = 'server narrative\n';
    const hash = (await import('../lib/context-sync/local.js')).hashContent(content);
    const client: ContextSyncClient = {
      fetchManifest: async () => ({
        ok: true,
        brands: [
          {
            brand_slug: 'acme',
            docs: [
              {
                doc_type: 'narrative',
                revision: 1,
                content_hash: hash,
                sensitivity: 'internal',
                updated_at: '2026-07-04T00:00:00.000Z',
                updated_by_actor: 'jane@example.com',
              },
            ],
          },
        ],
      }),
      fetchDoc: async () => ({
        ok: true,
        doc: {
          brand_slug: 'acme',
          doc_type: 'narrative',
          revision: 1,
          content_hash: hash,
          content,
          sensitivity: 'internal',
          updated_at: '2026-07-04T00:00:00.000Z',
          updated_by_actor: 'jane@example.com',
        },
      }),
      putDoc: async () => ({ ok: true, status: 'created', revision: 1 }),
      putAssignment: async () => ({ ok: true }),
    };
    vi.mocked(createContextSyncClient).mockReturnValue(client);

    await runContext('sync', '--brand', 'acme', '--quiet', '--data-dir', tmpDataDir);
    const out = stdoutChunks.join('');
    expect(out).toContain('pulled');
    expect(process.exitCode ?? 0).toBe(0);
  });

  it('conflicts print but still exit 0 (machine flows keep going)', async () => {
    // Local file + no ledger + differing server content = diverged.
    const { writeFile: wf } = await import('node:fs/promises');
    await wf(join(tmpDataDir, 'clients', 'acme', 'narrative.md'), 'local\n', 'utf8');
    const serverContent = 'server\n';
    const hash = (await import('../lib/context-sync/local.js')).hashContent(serverContent);
    const client: ContextSyncClient = {
      fetchManifest: async () => ({
        ok: true,
        brands: [
          {
            brand_slug: 'acme',
            docs: [
              {
                doc_type: 'narrative',
                revision: 3,
                content_hash: hash,
                sensitivity: 'internal',
                updated_at: '2026-07-04T00:00:00.000Z',
                updated_by_actor: 'jane@example.com',
              },
            ],
          },
        ],
      }),
      fetchDoc: async () => {
        throw new Error('diverged docs must not be fetched by sync');
      },
      putDoc: async () => {
        throw new Error('diverged docs must not be pushed by sync');
      },
      putAssignment: async () => ({ ok: true }),
    };
    vi.mocked(createContextSyncClient).mockReturnValue(client);

    await runContext('sync', '--brand', 'acme', '--quiet', '--data-dir', tmpDataDir);
    expect(stdoutChunks.join('')).toContain('conflict');
    expect(process.exitCode ?? 0).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// autosync command wiring
// ---------------------------------------------------------------------------

describe('autosync command', () => {
  it('is registered and reports the disabled no-op (arg parsing, JSON envelope)', async () => {
    let stdout = '';
    vi.mocked(process.stdout.write).mockImplementation((chunk: unknown): boolean => {
      stdout += String(chunk);
      return true;
    });
    // maybeAutoSync is mocked at module level (see the FIX F vi.mock above);
    // this pins the command wiring (arg parsing, JSON envelope) for a
    // disabled outcome without any network.
    vi.mocked(maybeAutoSync).mockResolvedValue({ ran: false, reason: 'disabled' });
    await runContext('autosync', 'acme', '--json', '--data-dir', tmpDataDir);
    const parsed = JSON.parse(stdout) as { status: string; ran: boolean; reason?: string };
    expect(parsed).toEqual({ status: 'ok', ran: false, reason: 'disabled' });
    expect(process.exitCode ?? 0).toBe(0);
  });

  // FIX F (test gap): nothing previously pinned that the CLI wrapper
  // actually passes trigger:'manual' to maybeAutoSync, or that exactly ONE
  // telemetry row fires for a manual invocation (the internal preflight tail
  // inside maybeAutoSync is trigger-scoped specifically to avoid a manual
  // run double-counting against it — see autosync.ts's finish()).
  it('passes trigger:"manual" to maybeAutoSync and fires exactly one telemetry row tagged manual', async () => {
    vi.mocked(maybeAutoSync).mockResolvedValue({
      ran: true,
      pulled: 0,
      pushed: 0,
      created: 0,
      conflicts: 0,
      errors: 0,
      skipped: 2,
      reports: [],
    });

    await runContext('autosync', 'acme', '--data-dir', tmpDataDir);

    expect(vi.mocked(maybeAutoSync)).toHaveBeenCalledTimes(1);
    const [brandArg, optsArg] = vi.mocked(maybeAutoSync).mock.calls[0]!;
    expect(brandArg).toBe('acme');
    expect(optsArg).toMatchObject({ trigger: 'manual' });

    // maybeAutoSync is fully mocked here (no real internals run, so its own
    // trigger-scoped emit never fires either way) — this pins the CLI
    // WRAPPER's own single emit, the one commands/context.ts fires
    // unconditionally for a manual run (see registerAutosyncSubcommand).
    expect(vi.mocked(track)).toHaveBeenCalledTimes(1);
    const [event] = vi.mocked(track).mock.calls[0]!;
    expect(event).toMatchObject({
      event_name: 'context_sync.autosync_completed',
      payload: { trigger: 'manual' },
    });
  });

  // FIX H (finding 17): the seed outcome was invisible on a manual run —
  // maybeAutoSync's own internal telemetry tail carries payload.seeded, but
  // that tail is SUPPRESSED for trigger:'manual' (the CLI wrapper owns the
  // single row instead — see the test above), so seeded never reached
  // anywhere a human or a script watching this command could see it.
  it('a manual run against a missing-but-listed brand reports seeded:true in the telemetry emission', async () => {
    vi.mocked(maybeAutoSync).mockResolvedValue({
      ran: true,
      pulled: 1,
      pushed: 0,
      created: 0,
      conflicts: 0,
      errors: 0,
      skipped: 2,
      reports: [],
      seeded: true,
    });

    await runContext('autosync', 'newbrand', '--data-dir', tmpDataDir);

    expect(vi.mocked(track)).toHaveBeenCalledTimes(1);
    const [event] = vi.mocked(track).mock.calls[0]!;
    expect(event).toMatchObject({
      event_name: 'context_sync.autosync_completed',
      payload: { trigger: 'manual', brand: 'newbrand', seeded: true },
    });
  });

  it('a manual run against a missing-but-listed brand reports seeded:true in --json output', async () => {
    let stdout = '';
    vi.mocked(process.stdout.write).mockImplementation((chunk: unknown): boolean => {
      stdout += String(chunk);
      return true;
    });
    vi.mocked(maybeAutoSync).mockResolvedValue({
      ran: true,
      pulled: 1,
      pushed: 0,
      created: 0,
      conflicts: 0,
      errors: 0,
      skipped: 2,
      reports: [],
      seeded: true,
    });

    await runContext('autosync', 'newbrand', '--json', '--data-dir', tmpDataDir);

    const parsed = JSON.parse(stdout) as { status: string; ran: boolean; seeded?: boolean };
    expect(parsed).toMatchObject({ status: 'ok', ran: true, seeded: true });
  });

  it('an ordinary (non-seeded) manual run omits `seeded` from both the telemetry payload and --json output', async () => {
    let stdout = '';
    vi.mocked(process.stdout.write).mockImplementation((chunk: unknown): boolean => {
      stdout += String(chunk);
      return true;
    });
    vi.mocked(maybeAutoSync).mockResolvedValue({
      ran: true,
      pulled: 0,
      pushed: 0,
      created: 0,
      conflicts: 0,
      errors: 0,
      skipped: 2,
      reports: [],
    });

    await runContext('autosync', 'acme', '--json', '--data-dir', tmpDataDir);

    const [event] = vi.mocked(track).mock.calls[0]!;
    expect((event.payload as Record<string, unknown>).seeded).toBeUndefined();
    const parsed = JSON.parse(stdout) as { seeded?: boolean };
    expect(parsed.seeded).toBeUndefined();
  });
});

describe('unknown --brand', () => {
  // `push` refuses an unregistered slug before this check (mx-ops#119, below);
  // the read commands keep the not-found error.
  it('errors when the slug exists neither locally nor in the manifest', async () => {
    await runContext('pull', '--brand', 'tpyo', '--data-dir', tmpDataDir);

    expect(process.exitCode).toBe(1);
    expect(stderrText()).toContain("brand 'tpyo' not found locally or in the org store");
  });

  it('accepts a brand that exists only locally', async () => {
    vi.mocked(createContextSyncClient).mockReturnValue(fakeClient([]));
    await runContext('status', '--brand', 'acme', '--data-dir', tmpDataDir);

    expect(stderrText()).toBe('');
    expect(process.exitCode).toBe(exitCodeBefore);
  });

  it('accepts a brand that exists only in the manifest (server-side brand)', async () => {
    vi.mocked(createContextSyncClient).mockReturnValue(
      fakeClient([{ brand_slug: 'server-brand', docs: [] }]),
    );
    await runContext('status', '--brand', 'server-brand', '--data-dir', tmpDataDir);

    expect(stderrText()).toBe('');
    expect(process.exitCode).toBe(exitCodeBefore);
  });

  it('migrate errors when the slug has no local directory', async () => {
    await runContext('migrate', '--brand', 'tpyo', '--data-dir', tmpDataDir);

    expect(process.exitCode).toBe(1);
    expect(stderrText()).toContain("brand 'tpyo' has no local directory");
  });
});

// ---------------------------------------------------------------------------
// status: unshared (local-only) work gets a call-to-action + a --json count
// ---------------------------------------------------------------------------

describe('status unshared CTA', () => {
  let stdoutChunks: string[];

  beforeEach(() => {
    stdoutChunks = [];
    vi.mocked(process.stdout.write).mockImplementation((chunk: unknown): boolean => {
      stdoutChunks.push(String(chunk));
      return true;
    });
  });

  /** A local file with no matching manifest doc + no ledger = 'local-only'
   *  (the default acme manifest has zero docs). */
  async function writeLocalOnlyDoc(): Promise<void> {
    const { writeFile: wf } = await import('node:fs/promises');
    await wf(join(tmpDataDir, 'clients', 'acme', 'narrative.md'), 'local only\n', 'utf8');
  }

  it('renders the "not yet shared ... context push" CTA for a local-only doc', async () => {
    await writeLocalOnlyDoc();

    await runContext('status', '--brand', 'acme', '--data-dir', tmpDataDir);

    const out = stdoutChunks.join('');
    expect(out).toContain('1 doc(s) not yet shared with your team');
    expect(out).toContain('mixshift context push --brand acme');
    expect(process.exitCode ?? 0).toBe(0);
  });

  it('includes an unshared count alongside conflicts in --json', async () => {
    await writeLocalOnlyDoc();

    await runContext('status', '--brand', 'acme', '--json', '--data-dir', tmpDataDir);

    const parsed = JSON.parse(stdoutChunks.join('')) as { unshared: number; conflicts: number };
    expect(parsed.unshared).toBe(1);
    expect(parsed.conflicts).toBe(0);
  });

  it('no CTA and unshared:0 when nothing is local-only', async () => {
    await runContext('status', '--brand', 'acme', '--json', '--data-dir', tmpDataDir);

    const parsed = JSON.parse(stdoutChunks.join('')) as { unshared: number };
    expect(parsed.unshared).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// --doc on push/pull, and a status that says why a file is not shared (mx-ops#903)
// ---------------------------------------------------------------------------

describe('one file at a time, and why a file is not shared', () => {
  let out: string[];
  let puts: string[];
  let supportsResearch: boolean;
  const file = (name: string, content: string) =>
    writeFile(join(tmpDataDir, 'clients', 'acme', name), content, 'utf8');
  const flags = ['--brand', 'acme', '--data-dir'] as const;

  beforeEach(() => {
    out = [];
    puts = [];
    supportsResearch = true;
    vi.mocked(process.stdout.write).mockImplementation((chunk: unknown): boolean => {
      out.push(String(chunk));
      return true;
    });
    vi.mocked(createContextSyncClient).mockReturnValue({
      ...fakeClient([{ brand_slug: 'acme', docs: [] }]),
      putDoc: async (input: PutDocInput) => {
        puts.push(input.doc_type);
        return input.doc_type === 'research' && !supportsResearch
          ? { ok: false as const, kind: 'unsupported_doc_type' as const, message: 'Invalid request', friendly: 'Invalid request' }
          : { ok: true as const, status: 'created' as const, revision: 1 };
      },
    });
  });

  it('push --doc research uploads that file alone', async () => {
    await file('brand-intelligence.yaml', 'a: 1\n');
    await file('narrative.md', 'n\n');
    await runContext('push', '--doc', 'research', ...flags, tmpDataDir);
    expect(puts).toEqual(['research']);
    expect(process.exitCode ?? 0).toBe(0);
  });

  it.each([
    [['push', '--doc', 'research'], '--doc requires --brand'],
    [['pull', '--doc', 'research'], '--doc requires --brand'],
    [['push', '--doc', 'nope', '--brand', 'acme'], '--doc must be'],
    [['pull', '--doc', 'research', '--brand', 'acme'], 'has no brand-intelligence.yaml'],
  ])('%j is refused with a reason, nothing uploaded', async (args, message) => {
    await file('narrative.md', 'n\n');
    await runContext(...args, '--data-dir', tmpDataDir);
    expect(stderrText()).toContain(message);
    expect(process.exitCode).toBe(1);
    expect(puts).toEqual([]);
  });

  it('after a skip, status says the service does not support the file, not "run push"', async () => {
    supportsResearch = false;
    await file('brand-intelligence.yaml', 'a: 1\n');
    await runContext('push', ...flags, tmpDataDir);
    expect(process.exitCode ?? 0).toBe(0);
    out = [];
    await runContext('status', ...flags, tmpDataDir);
    expect(out.join('')).toContain('brand-intelligence.yaml stays on this computer: the MixShift service does not support');
    expect(out.join('')).not.toContain('context push');
  });

  it('status names a malformed file and the reason, not a plain "run push"', async () => {
    await file('brand-intelligence.yaml', 'a: [unclosed\n  - ]: {{\n');
    await runContext('status', ...flags, tmpDataDir);
    expect(out.join('')).toMatch(/acme brand-intelligence\.yaml cannot be shared as it is: malformed YAML: .+line \d+/);
    expect(out.join('')).not.toContain('not yet shared with your team');
  });

  it('status gives the exact command per diverged file', async () => {
    await file('brand-intelligence.yaml', 'mine: 1\n');
    vi.mocked(createContextSyncClient).mockReturnValue(
      fakeClient([
        {
          brand_slug: 'acme',
          docs: [
            {
              doc_type: 'research',
              revision: 1,
              content_hash: 'ab'.repeat(32),
              sensitivity: 'internal',
              updated_at: '2026-07-04T00:00:00.000Z',
              updated_by_actor: 'jane@example.com',
            },
          ],
        },
      ]),
    );
    await runContext('status', ...flags, tmpDataDir);
    expect(out.join('')).toContain('`mixshift context pull --brand acme --doc research --force`');
    expect(out.join('')).toContain('`mixshift context push --brand acme --doc research --force`');
  });
});

// ---------------------------------------------------------------------------
// Brand retire (slice 1): bulk commands skip retired brands with ONE summary
// line; an explicit --brand proceeds with a one-line stderr notice; an older
// service (no lifecycle field) changes nothing. Manifest entries come from the
// gateway's real manifest (wire fixture; docs emptied so no doc traffic is involved).
// ---------------------------------------------------------------------------

describe('brand retire: bulk skip and explicit notice', () => {
  const FIXTURE = JSON.parse(
    readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        '..', '..', 'testdata', 'context-sync', 'brand-lifecycle-wire.json',
      ),
      'utf8',
    ),
  ) as Record<string, { body: { brands: WireManifestBrand[] } }>;
  const withoutDocs = (brands: WireManifestBrand[]): WireManifestBrand[] =>
    brands.map((b) => ({ ...b, docs: [] }));
  const NEW_SERVICE = withoutDocs(FIXTURE.manifest_all!.body.brands);
  const OLD_SERVICE = withoutDocs(FIXTURE.manifest_old_gateway!.body.brands);
  const SUMMARY =
    '1 retired brand skipped: acme-snacks (retired by am@example.com on Sep 25, 2026; ' +
    'mixshift brand restore acme-snacks to undo)';

  let stdoutChunks: string[];
  const stdoutText = (): string => stdoutChunks.join('');

  beforeEach(async () => {
    __resetRetiredNotices();
    stdoutChunks = [];
    vi.mocked(process.stdout.write).mockImplementation((chunk: unknown): boolean => {
      stdoutChunks.push(String(chunk));
      return true;
    });
    await rm(join(tmpDataDir, 'clients', 'acme'), { recursive: true, force: true });
    await mkdir(join(tmpDataDir, 'clients', 'acme-snacks'), { recursive: true });
    await mkdir(join(tmpDataDir, 'clients', 'bravo-bottles'), { recursive: true });
  });

  it('status without --brand skips the retired brand and prints the one summary line', async () => {
    vi.mocked(createContextSyncClient).mockReturnValue(fakeClient(NEW_SERVICE));
    await runContext('status', '--data-dir', tmpDataDir);

    const out = stdoutText();
    expect(out).toContain('bravo-bottles');
    expect(out).not.toMatch(/^acme-snacks\s/m);
    expect(out).toContain(SUMMARY);
    expect(out.split(SUMMARY)).toHaveLength(2); // exactly once
    expect(stderrText()).toBe('');
    expect(process.exitCode ?? 0).toBe(0);
  });

  it('status --json carries retired_skipped and leaves the retired brand out of brands', async () => {
    vi.mocked(createContextSyncClient).mockReturnValue(fakeClient(NEW_SERVICE));
    await runContext('status', '--json', '--data-dir', tmpDataDir);

    const doc = JSON.parse(stdoutText()) as {
      brands: Array<{ brand: string }>;
      retired_skipped: unknown;
    };
    expect(doc.brands.map((b) => b.brand)).toEqual(['bravo-bottles']);
    expect(doc.retired_skipped).toEqual([
      {
        brand_slug: 'acme-snacks',
        changed_by: 'am@example.com',
        changed_at: NEW_SERVICE.find((b) => b.brand_slug === 'acme-snacks')!.lifecycle!.changed_at,
        reason_code: 'client_left',
      },
    ]);
  });

  it('sync without --brand skips it, says so once, and counts it in telemetry', async () => {
    vi.mocked(createContextSyncClient).mockReturnValue(fakeClient(NEW_SERVICE));
    await runContext('sync', '--data-dir', tmpDataDir);

    const out = stdoutText();
    expect(out).toContain(SUMMARY);
    expect(out).not.toMatch(/^acme-snacks\s/m);
    expect(process.exitCode ?? 0).toBe(0);
    const [event] = vi.mocked(track).mock.calls[0]!;
    expect(event.payload).toMatchObject({ brands: 1, retired_skipped: 1 });
  });

  it('sync --quiet stays silent when skipping a retired brand is the only news', async () => {
    vi.mocked(createContextSyncClient).mockReturnValue(fakeClient(NEW_SERVICE));
    await runContext('sync', '--quiet', '--data-dir', tmpDataDir);
    expect(stdoutText()).toBe('');
    expect(stderrText()).toBe('');
  });

  it('an explicit --brand on a retired brand proceeds with a one-line stderr notice', async () => {
    vi.mocked(createContextSyncClient).mockReturnValue(fakeClient(NEW_SERVICE));
    await runContext('sync', '--brand', 'acme-snacks', '--json', '--data-dir', tmpDataDir);

    const doc = JSON.parse(stdoutText()) as { brands: Array<{ brand: string }>; retired_skipped?: unknown };
    expect(doc.brands.map((b) => b.brand)).toEqual(['acme-snacks']);
    expect(doc.retired_skipped).toBeUndefined();
    expect(stderrText()).toBe(
      'acme-snacks was retired for your team by am@example.com on Sep 25, 2026 via plugin. ' +
        'Continuing, because you asked for it by name. To bring it back for everyone: ' +
        '`mixshift brand restore acme-snacks`.\n',
    );
    expect(stderrText()).not.toMatch(/delet/i);
    expect(process.exitCode ?? 0).toBe(0);
  });

  it('when every local brand is retired, the run is the summary line and exit 0', async () => {
    await rm(join(tmpDataDir, 'clients', 'bravo-bottles'), { recursive: true, force: true });
    vi.mocked(createContextSyncClient).mockReturnValue(fakeClient(NEW_SERVICE));
    await runContext('status', '--data-dir', tmpDataDir);
    expect(stdoutText()).toContain(SUMMARY);
    expect(process.exitCode ?? 0).toBe(0);
  });

  it('an older service (no lifecycle field) treats every brand as active: nothing skipped', async () => {
    vi.mocked(createContextSyncClient).mockReturnValue(fakeClient(OLD_SERVICE));
    await runContext('status', '--json', '--data-dir', tmpDataDir);

    const doc = JSON.parse(stdoutText()) as { brands: Array<{ brand: string }>; retired_skipped?: unknown };
    expect(doc.brands.map((b) => b.brand).sort()).toEqual(['acme-snacks', 'bravo-bottles']);
    expect(doc.retired_skipped).toBeUndefined();
    expect(stderrText()).toBe('');
  });

  it('`context autosync <brand>` names the brand, so it may seed a retired one (seedRetired)', async () => {
    vi.mocked(maybeAutoSync).mockResolvedValue({ ran: false, reason: 'disabled' });
    await runContext('autosync', 'acme-snacks', '--data-dir', tmpDataDir);
    const [, optsArg] = vi.mocked(maybeAutoSync).mock.calls[0]!;
    expect(optsArg).toMatchObject({ seedRetired: true });
  });
});

// ---------------------------------------------------------------------------
// mx-ops#273: a bulk run names every org-store brand with no local folder
// (retired or never pulled) and prints local vs server counts, so a brand the
// server still holds never reads as gone.
// ---------------------------------------------------------------------------

describe('bulk status names org-store brands with no local folder (mx-ops#273)', () => {
  const RETIRED_AT = '2026-09-29T12:00:00Z';
  // One active brand with a local folder (acme, from the top-level
  // beforeEach), one retired brand with no folder, one active brand with no
  // folder.
  const MANIFEST: WireManifestBrand[] = [
    { brand_slug: 'acme', docs: [] },
    {
      brand_slug: 'charlie-cups',
      docs: [],
      lifecycle: {
        state: 'retired',
        changed_at: RETIRED_AT,
        changed_by: 'ops@example.com',
        surface: 'plugin',
        reason_code: 'client_left',
      },
    },
    { brand_slug: 'bravo', docs: [] },
  ];
  const RETIRED_LINE =
    `retired: charlie-cups (retired by ops@example.com on ${formatLifecycleDate(RETIRED_AT)}, ` +
    'kept on the server; mixshift brand restore charlie-cups to undo)';
  const SERVER_ONLY_LINE =
    'on the server only: bravo (not pulled; `mixshift context pull --brand bravo` fetches it)';

  let stdoutChunks: string[];
  const stdoutText = (): string => stdoutChunks.join('');

  beforeEach(() => {
    __resetRetiredNotices();
    stdoutChunks = [];
    vi.mocked(process.stdout.write).mockImplementation((chunk: unknown): boolean => {
      stdoutChunks.push(String(chunk));
      return true;
    });
    vi.mocked(createContextSyncClient).mockReturnValue(fakeClient(MANIFEST));
  });

  it('status text names all three brands with their lifecycle and reads 1 local, 3 on the server', async () => {
    await runContext('status', '--data-dir', tmpDataDir);

    const out = stdoutText();
    expect(out).toMatch(/^acme\s+\(no syncable docs/m);
    expect(out).toContain(RETIRED_LINE);
    expect(out).toContain(SERVER_ONLY_LINE);
    expect(out).toContain('Brands: 1 local, 3 on the server.');
    expect(out).not.toMatch(/delet/i);
    expect(stderrText()).toBe('');
    expect(process.exitCode ?? 0).toBe(0);
  });

  it('status --json adds server_only with each lifecycle and the counts; retired_skipped keeps its shape', async () => {
    await runContext('status', '--json', '--data-dir', tmpDataDir);

    const doc = JSON.parse(stdoutText()) as {
      brands: Array<{ brand: string }>;
      server_only: unknown;
      brand_counts: unknown;
      retired_skipped?: unknown;
      message?: unknown;
    };
    expect(doc.brands.map((b) => b.brand)).toEqual(['acme']);
    expect(doc.server_only).toEqual([
      {
        slug: 'charlie-cups',
        lifecycle: 'retired',
        changed_by: 'ops@example.com',
        changed_at: RETIRED_AT,
        reason_code: 'client_left',
      },
      { slug: 'bravo', lifecycle: 'active' },
    ]);
    expect(doc.brand_counts).toEqual({ local: 1, server: 3 });
    // retired_skipped is only for retired brands that HAVE a local folder.
    expect(doc.retired_skipped).toBeUndefined();
    expect(doc.message).toBeUndefined();
  });

  it('a retired brand WITH a local folder stays in retired_skipped, not server_only', async () => {
    await mkdir(join(tmpDataDir, 'clients', 'charlie-cups'), { recursive: true });
    await runContext('status', '--json', '--data-dir', tmpDataDir);

    const doc = JSON.parse(stdoutText()) as {
      server_only: Array<{ slug: string }>;
      retired_skipped: Array<{ brand_slug: string }>;
      brand_counts: unknown;
    };
    expect(doc.server_only.map((s) => s.slug)).toEqual(['bravo']);
    expect(doc.retired_skipped.map((r) => r.brand_slug)).toEqual(['charlie-cups']);
    expect(doc.brand_counts).toEqual({ local: 2, server: 3 });
  });

  it('every brand pulled: server_only is [] and the counts line still prints', async () => {
    vi.mocked(createContextSyncClient).mockReturnValue(fakeClient([{ brand_slug: 'acme', docs: [] }]));
    await runContext('status', '--json', '--data-dir', tmpDataDir);
    const doc = JSON.parse(stdoutText()) as { server_only: unknown; brand_counts: unknown };
    expect(doc.server_only).toEqual([]);
    expect(doc.brand_counts).toEqual({ local: 1, server: 1 });

    stdoutChunks.length = 0;
    await runContext('status', '--data-dir', tmpDataDir);
    expect(stdoutText()).toContain('Brands: 1 local, 1 on the server.');
    expect(stdoutText()).not.toContain('on the server only:');
  });

  it('with no local folders, status lists the server brands instead of only "no local brands"', async () => {
    await rm(join(tmpDataDir, 'clients', 'acme'), { recursive: true, force: true });
    await runContext('status', '--data-dir', tmpDataDir);

    const out = stdoutText();
    expect(out).toContain('No local brands found under ~/.mixshift/clients/.');
    expect(out).toContain('on the server only: acme (not pulled;');
    expect(out).toContain(SERVER_ONLY_LINE);
    expect(out).toContain(RETIRED_LINE);
    expect(out).toContain('Brands: 0 local, 3 on the server.');
    expect(process.exitCode ?? 0).toBe(0);

    stdoutChunks.length = 0;
    await runContext('status', '--json', '--data-dir', tmpDataDir);
    const doc = JSON.parse(stdoutText()) as {
      brands: unknown[];
      server_only: Array<{ slug: string; lifecycle: string }>;
      brand_counts: unknown;
      message: unknown;
    };
    expect(doc.brands).toEqual([]);
    expect(doc.server_only.map((s) => [s.slug, s.lifecycle])).toEqual([
      ['acme', 'active'],
      ['charlie-cups', 'retired'],
      ['bravo', 'active'],
    ]);
    expect(doc.brand_counts).toEqual({ local: 0, server: 3 });
    expect(doc.message).toBe('no local brands');
  });

  it('no local folders and an empty org store: the same "no local brands" answer as before', async () => {
    await rm(join(tmpDataDir, 'clients', 'acme'), { recursive: true, force: true });
    vi.mocked(createContextSyncClient).mockReturnValue(fakeClient([]));
    await runContext('status', '--json', '--data-dir', tmpDataDir);
    expect(JSON.parse(stdoutText())).toEqual({ status: 'ok', brands: [], message: 'no local brands' });
  });

  it('no local folders and the org store unreadable: "no local brands", exit 0, as before', async () => {
    await rm(join(tmpDataDir, 'clients', 'acme'), { recursive: true, force: true });
    const offline: ContextSyncClient = {
      ...fakeClient([]),
      fetchManifest: async () => ({
        ok: false,
        kind: 'host_unreachable',
        message: 'offline',
        friendly: 'Could not reach the MixShift service.',
      }),
    };
    vi.mocked(createContextSyncClient).mockReturnValue(offline);
    await runContext('status', '--data-dir', tmpDataDir);
    expect(stdoutText()).toContain('No local brands found under ~/.mixshift/clients/.');
    expect(stderrText()).toBe('');
    expect(process.exitCode ?? 0).toBe(0);
  });

  it('status --brand <slug> is unchanged: no server_only, no counts', async () => {
    await runContext('status', '--brand', 'acme', '--json', '--data-dir', tmpDataDir);
    const doc = JSON.parse(stdoutText()) as Record<string, unknown>;
    expect(doc.server_only).toBeUndefined();
    expect(doc.brand_counts).toBeUndefined();

    stdoutChunks.length = 0;
    await runContext('status', '--brand', 'acme', '--data-dir', tmpDataDir);
    expect(stdoutText()).not.toContain('Brands:');
    expect(stdoutText()).not.toContain('on the server only:');
  });

  it('bulk sync skips server-only brands but names them the same way (text and --json)', async () => {
    await runContext('sync', '--data-dir', tmpDataDir);
    const out = stdoutText();
    expect(out).toContain(RETIRED_LINE);
    expect(out).toContain(SERVER_ONLY_LINE);
    expect(out).toContain('Brands: 1 local, 3 on the server.');
    expect(out).not.toMatch(/^bravo\s/m);

    stdoutChunks.length = 0;
    await runContext('sync', '--json', '--data-dir', tmpDataDir);
    const doc = JSON.parse(stdoutText()) as {
      brands: Array<{ brand: string }>;
      server_only: Array<{ slug: string }>;
    };
    expect(doc.brands.map((b) => b.brand)).toEqual(['acme']);
    expect(doc.server_only.map((s) => s.slug)).toEqual(['charlie-cups', 'bravo']);
  });

  it('sync --quiet stays silent when server-only brands are the only news', async () => {
    await runContext('sync', '--quiet', '--data-dir', tmpDataDir);
    expect(stdoutText()).toBe('');
    expect(stderrText()).toBe('');
  });

  it('a server slug with control characters is printed without them', async () => {
    vi.mocked(createContextSyncClient).mockReturnValue(
      fakeClient([{ brand_slug: 'acme', docs: [] }, { brand_slug: 'evil\u001b[31m', docs: [] }]),
    );
    await runContext('status', '--data-dir', tmpDataDir);
    expect(stdoutText()).not.toContain('\u001b');
    expect(stdoutText()).toContain('on the server only: evil[31m');
  });
});

// ---------------------------------------------------------------------------
// mx-ops#119: `context push` writes only to registered slugs. The org
// manifest and the local brand list (index.yaml) are the registered set. A
// derived slug ("acme-snacks" for "Acme Snacks", registered as "acme") is
// refused with a usage error naming "acme" and nothing is uploaded; --force
// pushes anyway; a bulk push skips the folder and names it in one warning.
// ---------------------------------------------------------------------------

describe('context push: unregistered slug guard (mx-ops#119)', () => {
  let puts: PutDocInput[];
  let stdoutChunks: string[];
  const stdoutText = (): string => stdoutChunks.join('');

  /** The registered acme (manifest) plus a derived-slug folder beside it. */
  function trackingClient(manifest: WireManifestBrand[]): ContextSyncClient {
    return {
      ...fakeClient(manifest),
      putDoc: async (input: PutDocInput) => {
        puts.push(input);
        return { ok: true, status: 'created', revision: 1 };
      },
    };
  }

  async function writeIndex(brands: Array<[slug: string, name: string]>): Promise<void> {
    await writeFile(
      join(tmpDataDir, 'clients', 'index.yaml'),
      stringifyYaml({
        schema_version: 1,
        discovered_at: new Date().toISOString(),
        brands: brands.map(([slug, display_name]) => ({
          slug,
          display_name,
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
        })),
      }),
      'utf8',
    );
  }

  async function writeLocalDoc(slug: string): Promise<void> {
    await mkdir(join(tmpDataDir, 'clients', slug), { recursive: true });
    await writeFile(join(tmpDataDir, 'clients', slug, 'narrative.md'), `${slug} notes\n`, 'utf8');
  }

  beforeEach(async () => {
    puts = [];
    stdoutChunks = [];
    vi.mocked(process.stdout.write).mockImplementation((chunk: unknown): boolean => {
      stdoutChunks.push(String(chunk));
      return true;
    });
    await writeIndex([['acme', 'Acme Snacks']]);
    await writeLocalDoc('acme');
    await writeLocalDoc('acme-snacks');
    vi.mocked(createContextSyncClient).mockReturnValue(
      trackingClient([{ brand_slug: 'acme', docs: [] }]),
    );
  });

  it('refuses an unregistered --brand with a usage error naming the closest slug, and uploads nothing', async () => {
    const err = await runContext('push', '--brand', 'acme-snacks', '--data-dir', tmpDataDir).then(
      () => null,
      (e: unknown) => e,
    );

    expect(err).toBeInstanceOf(BrandArgumentError);
    const e = err as BrandArgumentError;
    expect(e.errorClass).toBe('usage_error');
    expect(e.match).toBe('unregistered');
    expect(e.message).toContain("brand 'acme-snacks' is not registered for your team");
    expect(e.message).toContain('context push did not upload anything');
    expect(e.message).toContain('Closest registered slug: acme (Acme Snacks)');
    expect(e.message).toContain('--force');
    expect(e.telemetryMessage).not.toContain('acme');
    expect(puts).toEqual([]);
  });

  it('resolves an exact display name (any case) to the registered slug and pushes there', async () => {
    await runContext('push', '--brand', 'ACME  snacks', '--data-dir', tmpDataDir);

    expect(puts.map((p) => p.brand_slug)).toEqual(['acme']);
    expect(process.exitCode ?? 0).toBe(0);
  });

  it('--force pushes to the unregistered slug anyway', async () => {
    await runContext('push', '--brand', 'acme-snacks', '--force', '--data-dir', tmpDataDir);

    expect(puts.map((p) => p.brand_slug)).toEqual(['acme-snacks']);
    expect(process.exitCode ?? 0).toBe(0);
  });

  it('a brand in the local brand list but not yet in the manifest pushes (a first push that failed)', async () => {
    await writeIndex([
      ['acme', 'Acme Snacks'],
      ['acme-snacks', 'Acme Snacks Two'],
    ]);
    await runContext('push', '--brand', 'acme-snacks', '--data-dir', tmpDataDir);

    expect(puts.map((p) => p.brand_slug)).toEqual(['acme-snacks']);
  });

  it('bulk push skips unregistered folders and names them in one warning', async () => {
    await writeLocalDoc('zz-typo');
    await runContext('push', '--data-dir', tmpDataDir);

    expect(puts.map((p) => p.brand_slug)).toEqual(['acme']);
    const warnings = stderrText().split('\n').filter((l) => l.startsWith('warning:'));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('skipped 2 local brand folders not registered for your team');
    expect(warnings[0]).toContain('acme-snacks, zz-typo');
    expect(stdoutText()).not.toMatch(/^acme-snacks\s/m);
    expect(process.exitCode ?? 0).toBe(0);
    const [event] = vi.mocked(track).mock.calls[0]!;
    expect(event.payload).toMatchObject({ brands: 1, unregistered_skipped: 2 });
  });

  it('bulk push --json lists the skipped folders and keeps stdout one document', async () => {
    await runContext('push', '--json', '--data-dir', tmpDataDir);

    const doc = JSON.parse(stdoutText()) as {
      brands: Array<{ brand: string }>;
      unregistered_skipped: string[];
    };
    expect(doc.brands.map((b) => b.brand)).toEqual(['acme']);
    expect(doc.unregistered_skipped).toEqual(['acme-snacks']);
  });

  it('pull and sync are not guarded (reads and the two-way sync keep their behavior)', async () => {
    await runContext('pull', '--brand', 'acme-snacks', '--data-dir', tmpDataDir);
    expect(stderrText()).not.toContain('not registered');
  });
});
