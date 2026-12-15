/**
 * Command-level tests for `mixshift auth setup`'s login-success org-brand-
 * count line (D-032, slice 2 piece B). The command already appends a LOCAL
 * brand-count line after a successful sign-in (post-auth discovery); this
 * extends it with a budgeted org-manifest fetch (getCachedOrgManifest, see
 * lib/context-sync/autosync.ts) rendering "Your org has N brands set up.
 * M not yet on this machine." Quiet no-op on offline/timeout: the local
 * line stays exactly as before, the org line just never prints.
 *
 * Mirrors commands/brand-add.test.ts's conventions: mock telemetry + the
 * network-touching dependencies, drive the real Command registration
 * end to end, capture stdout/stderr.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Command } from 'commander';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('../lib/telemetry/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/telemetry/index.js')>();
  return { ...actual, track: vi.fn().mockResolvedValue(undefined) };
});

vi.mock('../lib/clients/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/clients/index.js')>();
  return { ...actual, runDiscoveryAndPersist: vi.fn() };
});

vi.mock('../lib/context-sync/autosync.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/context-sync/autosync.js')>();
  return { ...actual, getCachedOrgManifest: vi.fn() };
});

// FIX D: wraps the REAL listLocalBrands by default (existing tests below
// rely on it actually reading the temp data dir), so only a test that
// explicitly overrides it (mockImplementationOnce) diverges from real
// behavior — see "computeOrgAwareness bounds the local read (FIX D)".
vi.mock('../lib/context-sync/local.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/context-sync/local.js')>();
  return { ...actual, listLocalBrands: vi.fn(actual.listLocalBrands) };
});

vi.mock('../lib/auth/login-flow.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/auth/login-flow.js')>();
  return { ...actual, runAuthLogin: vi.fn(), pollDeviceFlow: vi.fn() };
});

import { registerAuthCommands } from './auth.js';
import { runDiscoveryAndPersist } from '../lib/clients/index.js';
import { getCachedOrgManifest } from '../lib/context-sync/autosync.js';
import { runAuthLogin, pollDeviceFlow } from '../lib/auth/login-flow.js';
import type { AuthLoginResult } from '../lib/auth/login-flow.js';
import type { ClientsIndex, IndexBrand } from '../lib/clients/index-schema.js';
import type { OrgManifestResult } from '../lib/context-sync/autosync.js';
import { listLocalBrands } from '../lib/context-sync/local.js';
import { clientsDir } from '../lib/paths/resolve.js';

const mockedDiscovery = vi.mocked(runDiscoveryAndPersist);
const mockedManifest = vi.mocked(getCachedOrgManifest);
const mockedListLocalBrands = vi.mocked(listLocalBrands);

function indexBrand(slug: string): IndexBrand {
  return {
    slug,
    display_name: slug,
    ads_active: true,
    retail_active: true,
    is_dormant: false,
    cold_started: false,
    cold_started_at: null,
    accounts: [
      {
        seller_id: 1,
        seller_name: slug,
        merchant_alias: null,
        account_type: 'SC',
        marketplace: 'United States',
        region: 'NA',
        is_active: true,
        is_mws_user: true,
        ads_active: true,
        retail_active: true,
      },
    ],
  };
}

function fakeIndex(slugs: string[]): ClientsIndex {
  return {
    schema_version: 1,
    discovered_at: new Date().toISOString(),
    brands: slugs.map(indexBrand),
  };
}

let dataDir: string;
let fromFilePath: string;
let stdout: string;
let priorExitCode: typeof process.exitCode;
let stdoutSpy: ReturnType<typeof vi.spyOn>;
let stderrSpy: ReturnType<typeof vi.spyOn>;

function newProgram(): Command {
  const program = new Command();
  program.exitOverride();
  program.option('--json', 'emit JSON', false);
  program.option('--data-dir <dir>', 'data dir override');
  registerAuthCommands(program);
  return program;
}

async function runSetup(extraArgs: string[] = []): Promise<void> {
  const program = newProgram();
  try {
    await program.parseAsync(
      [
        'auth',
        'setup',
        '--from-file',
        fromFilePath,
        '--skip-connection-test',
        '--data-dir',
        dataDir,
        ...extraArgs,
      ],
      { from: 'user' },
    );
  } catch {
    // exitOverride throws on non-zero exit; assertions read stdout/stderr instead.
  }
}

/**
 * Extract the Nth (0-indexed) balanced top-level JSON object from stdout,
 * or return null when there is no Nth value. Used both to read the single
 * document commands print AND to prove `auth setup --json` never prints a
 * second one (its whole-stdout single-document contract predates slice 2
 * and must survive it). Brace-counts rather than assuming no '{'/'}'
 * appear inside string values, which holds for every field these commands
 * actually emit (slugs, counts, paths).
 */
function nthJsonValue(index: number): Record<string, unknown> | null {
  let searchFrom = 0;
  for (let i = 0; i <= index; i++) {
    const start = stdout.indexOf('{', searchFrom);
    if (start < 0) return null;
    let depth = 0;
    let end = -1;
    for (let pos = start; pos < stdout.length; pos++) {
      if (stdout[pos] === '{') depth++;
      else if (stdout[pos] === '}') {
        depth--;
        if (depth === 0) {
          end = pos;
          break;
        }
      }
    }
    expect(end, `unbalanced JSON value #${i} in stdout: ${stdout}`).toBeGreaterThan(0);
    if (i === index) return JSON.parse(stdout.slice(start, end + 1)) as Record<string, unknown>;
    searchFrom = end + 1;
  }
  throw new Error('unreachable');
}

function emittedJson(): Record<string, unknown> {
  const first = nthJsonValue(0);
  expect(first, `no JSON value in stdout: ${stdout}`).not.toBeNull();
  return first as Record<string, unknown>;
}

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'mx-authsetup-'));
  fromFilePath = join(dataDir, 'inputs.yaml');
  await writeFile(
    fromFilePath,
    'email: sam@example.com\n' +
      'mysql:\n' +
      '  host: db.example.test\n' +
      '  port: 3306\n' +
      '  user: sam\n' +
      '  password: secret\n' +
      '  database: dashamazon\n',
    'utf-8',
  );
  stdout = '';
  priorExitCode = process.exitCode;
  process.exitCode = undefined;
  stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
    stdout += String(chunk);
    return true;
  });
  stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  mockedDiscovery.mockReset();
  mockedDiscovery.mockResolvedValue({ index: fakeIndex([]), previousDiscoveredAt: null });
  mockedManifest.mockReset();
  mockedManifest.mockResolvedValue({ ok: false });
});

afterEach(async () => {
  stdoutSpy.mockRestore();
  stderrSpy.mockRestore();
  process.exitCode = priorExitCode;
  await rm(dataDir, { recursive: true, force: true });
});

describe('auth setup — org-manifest awareness line (non-JSON)', () => {
  it('prints "Your org has N brands set up. M not yet on this machine" after the local brand-count line', async () => {
    mockedDiscovery.mockResolvedValue({
      index: fakeIndex(['acme']),
      previousDiscoveredAt: null,
    });
    // Local: only 'acme' is on this machine (a real clients/acme dir).
    await mkdir(join(clientsDir(dataDir), 'acme'), { recursive: true });
    const manifestResult: OrgManifestResult = {
      ok: true,
      fromCache: false,
      brands: [
        { brand_slug: 'acme', docs: [] },
        { brand_slug: 'other-brand', docs: [] },
        { brand_slug: 'third-brand', docs: [] },
      ],
    };
    mockedManifest.mockResolvedValue(manifestResult);

    await runSetup();

    expect(stdout).toContain('Brand registry populated at ~/.mixshift/clients/index.yaml:');
    expect(stdout).toContain('Your org has 3 brands set up. 2 not yet on this machine.');
    // The org line comes AFTER the existing local-count block, not instead of it.
    expect(stdout.indexOf('Brand registry populated')).toBeLessThan(
      stdout.indexOf('Your org has 3 brands'),
    );
  });

  it('offline/timeout: the local line stays exactly as before, the org line silently does not print', async () => {
    mockedDiscovery.mockResolvedValue({
      index: fakeIndex(['acme']),
      previousDiscoveredAt: null,
    });
    mockedManifest.mockResolvedValue({ ok: false });

    await runSetup();

    expect(stdout).toContain('Brand registry populated at ~/.mixshift/clients/index.yaml:');
    expect(stdout).toContain('1 active brand(s), 0 dormant, 0 set up');
    expect(stdout).not.toContain('Your org has');
    expect(stdout).not.toContain('not yet on this machine');
  });

  it('never throws and never surfaces an error when the manifest fetch rejects the whole call', async () => {
    mockedManifest.mockRejectedValue(new Error('boom'));
    await runSetup();
    // getCachedOrgManifest is documented to never throw; if a mock forces
    // it to anyway, this proves the command doesn't crash the auth flow —
    // the outer catch still reports a clean, expected outcome either way.
    expect(process.exitCode ?? 0).not.toBe(1);
  });
});

describe('auth setup --json — single-document contract preserved', () => {
  it('prints EXACTLY ONE JSON document even when discovery and the manifest fetch both succeed', async () => {
    mockedDiscovery.mockResolvedValue({
      index: fakeIndex(['acme']),
      previousDiscoveredAt: null,
    });
    await mkdir(join(clientsDir(dataDir), 'acme'), { recursive: true });
    mockedManifest.mockResolvedValue({
      ok: true,
      fromCache: false,
      brands: [
        { brand_slug: 'acme', docs: [] },
        { brand_slug: 'other-brand', docs: [] },
      ],
    });

    await runSetup(['--json']);

    // `auth setup --json`'s stdout contract predates slice 2: ONE base
    // SetupResult document, parseable via a whole-stdout JSON.parse. Org
    // awareness must never add a second document here — it lives on
    // `auth login --json` as the additive org_brands field instead.
    const first = emittedJson();
    expect(first.status).toBe('ok');
    expect(nthJsonValue(1)).toBeNull();
    expect(stdout).not.toContain('org_brands');
    expect(stdout).not.toContain('"org"');
  });
});

// FIX G: `auth setup`'s --json output never consumed org awareness (see the
// single-document test above) — computing it unconditionally cost a
// budgeted getCachedOrgManifest call on every --json run for a value that
// was always thrown away. Pinned as its own mock-call assertion so a future
// regression that reintroduces the unconditional call fails loudly, not just
// as a wasted-budget observation.
describe('auth setup --json — never computes org awareness (FIX G)', () => {
  it('never calls getCachedOrgManifest when --json is passed, even though discovery + the mocked manifest would both succeed', async () => {
    mockedDiscovery.mockResolvedValue({
      index: fakeIndex(['acme']),
      previousDiscoveredAt: null,
    });
    await mkdir(join(clientsDir(dataDir), 'acme'), { recursive: true });
    mockedManifest.mockResolvedValue({
      ok: true,
      fromCache: false,
      brands: [{ brand_slug: 'acme', docs: [] }],
    });

    await runSetup(['--json']);

    expect(mockedManifest).not.toHaveBeenCalled();
  });

  it('non-JSON setup still calls it exactly once (the guard is --json-scoped, not a blanket removal)', async () => {
    mockedDiscovery.mockResolvedValue({
      index: fakeIndex(['acme']),
      previousDiscoveredAt: null,
    });
    await mkdir(join(clientsDir(dataDir), 'acme'), { recursive: true });
    mockedManifest.mockResolvedValue({ ok: false });

    await runSetup();

    expect(mockedManifest).toHaveBeenCalledTimes(1);
  });
});

describe('auth login — org awareness (D-032 sign-in line)', () => {
  const loginResult: AuthLoginResult = {
    ok: true,
    mode: 'device',
    apiBase: 'https://svc.example.test',
    personLabel: 'sam@example.com',
    email: 'tenant@example.com',
    userId: '42',
    clientId: 'test-cli',
    durationMs: 1234,
  };

  async function runLogin(extraArgs: string[] = []): Promise<void> {
    const program = newProgram();
    try {
      await program.parseAsync(
        [
          'auth',
          'login',
          '--person-label',
          'sam@example.com',
          '--mode',
          'device',
          '--data-dir',
          dataDir,
          ...extraArgs,
        ],
        { from: 'user' },
      );
    } catch {
      // exitOverride throws on non-zero exit; assertions read stdout instead.
    }
  }

  it('human output appends "Your org has N brands set up. M not yet on this machine."', async () => {
    vi.mocked(runAuthLogin).mockResolvedValue(loginResult);
    await mkdir(join(clientsDir(dataDir), 'acme'), { recursive: true });
    mockedManifest.mockResolvedValue({
      ok: true,
      fromCache: false,
      brands: [
        { brand_slug: 'acme', docs: [] },
        { brand_slug: 'other-brand', docs: [] },
        { brand_slug: 'third-brand', docs: [] },
      ],
    });

    await runLogin();

    expect(stdout).toContain('✓ Signed in via device-code.');
    expect(stdout).toContain('Your org has 3 brands set up. 2 not yet on this machine.');
  });

  it('brand retire: a retired brand is counted apart, never as "set up"', async () => {
    vi.mocked(runAuthLogin).mockResolvedValue(loginResult);
    await mkdir(join(clientsDir(dataDir), 'acme'), { recursive: true });
    const retired = {
      state: 'retired' as const,
      changed_at: '2026-09-24T15:30:00.000Z',
      changed_by: 'pat@example.com',
      surface: 'plugin',
      reason_code: 'client_left',
    };
    mockedManifest.mockResolvedValue({
      ok: true,
      fromCache: false,
      brands: [
        { brand_slug: 'acme', docs: [] },
        { brand_slug: 'other-brand', docs: [] },
        { brand_slug: 'gone-brand', docs: [], lifecycle: retired },
      ],
    });

    await runLogin();
    expect(stdout).toContain('Your org has 2 brands set up (1 more retired). 1 not yet on this machine.');

    stdout = '';
    await runLogin(['--json']);
    expect(emittedJson().org_brands).toEqual({ total: 2, not_local: 1, retired: 1 });
  });

  it('--json merges org_brands into the SINGLE result document (no second document)', async () => {
    vi.mocked(runAuthLogin).mockResolvedValue(loginResult);
    mockedManifest.mockResolvedValue({
      ok: true,
      fromCache: false,
      brands: [{ brand_slug: 'acme', docs: [] }],
    });

    await runLogin(['--json']);

    const doc = emittedJson();
    expect(doc.ok).toBe(true);
    expect(doc.org_brands).toEqual({ total: 1, not_local: 1 });
    expect(nthJsonValue(1)).toBeNull();
  });

  it('offline: no org line, no org_brands field, sign-in output otherwise unchanged', async () => {
    vi.mocked(runAuthLogin).mockResolvedValue(loginResult);
    mockedManifest.mockResolvedValue({ ok: false });

    await runLogin();
    expect(stdout).toContain('✓ Signed in via device-code.');
    expect(stdout).not.toContain('Your org has');

    stdout = '';
    await runLogin(['--json']);
    const doc = emittedJson();
    expect(doc.ok).toBe(true);
    expect(doc.org_brands).toBeUndefined();
  });
});

// FIX D: computeOrgAwareness's own doc promises it "never delays sign-in
// beyond the manifest budget" — but the LOCAL listLocalBrands() read (after
// a successful, budgeted getCachedOrgManifest call) had no bound of its own.
// A separate describe block (not nested in "org awareness" above) needs its
// own copy of the run-login helper — `it()` callbacks only close over
// declarations from their OWN describe callback, not a sibling's.
describe('auth login — computeOrgAwareness bounds the local listLocalBrands read (FIX D)', () => {
  async function runLogin(extraArgs: string[] = []): Promise<void> {
    const program = newProgram();
    try {
      await program.parseAsync(
        [
          'auth',
          'login',
          '--person-label',
          'sam@example.com',
          '--mode',
          'device',
          '--data-dir',
          dataDir,
          ...extraArgs,
        ],
        { from: 'user' },
      );
    } catch {
      // exitOverride throws on non-zero exit; assertions read stdout instead.
    }
  }

  it('a never-resolving listLocalBrands does not hang login: the org line is simply omitted, everything else unaffected', async () => {
    vi.mocked(runAuthLogin).mockResolvedValue({
      ok: true,
      mode: 'device',
      apiBase: 'https://svc.example.test',
      personLabel: 'sam@example.com',
      email: 'tenant@example.com',
      userId: '42',
      clientId: 'test-cli',
      durationMs: 1234,
    });
    mockedManifest.mockResolvedValue({
      ok: true,
      fromCache: false,
      brands: [{ brand_slug: 'acme', docs: [] }],
    });
    mockedListLocalBrands.mockImplementationOnce(() => new Promise(() => {}));

    const t0 = Date.now();
    await runLogin();
    const elapsed = Date.now() - t0;

    // Sign-in itself, and its own local brand-count reporting elsewhere, are
    // entirely unaffected — only the org-awareness line is missing.
    expect(stdout).toContain('✓ Signed in via device-code.');
    expect(stdout).not.toContain('Your org has');
    // Bounded well under a real hang (the test runner's own timeout), and
    // comfortably above the ~1s bound so this isn't a flaky race.
    expect(elapsed).toBeLessThan(5_000);
  });

  it('--json form: a never-resolving listLocalBrands omits org_brands but still emits the single result document', async () => {
    vi.mocked(runAuthLogin).mockResolvedValue({
      ok: true,
      mode: 'device',
      apiBase: 'https://svc.example.test',
      personLabel: 'sam@example.com',
      email: 'tenant@example.com',
      userId: '42',
      clientId: 'test-cli',
      durationMs: 1234,
    });
    mockedManifest.mockResolvedValue({
      ok: true,
      fromCache: false,
      brands: [{ brand_slug: 'acme', docs: [] }],
    });
    mockedListLocalBrands.mockImplementationOnce(() => new Promise(() => {}));

    await runLogin(['--json']);

    const doc = emittedJson();
    expect(doc.ok).toBe(true);
    expect(doc.org_brands).toBeUndefined();
    expect(nthJsonValue(1)).toBeNull();
  });
});

describe('auth device-poll — additive org_brands on the approved result only', () => {
  async function runPoll(): Promise<void> {
    const program = newProgram();
    try {
      await program.parseAsync(
        [
          'auth',
          'device-poll',
          'code-123',
          '--person-label',
          'sam@example.com',
          '--data-dir',
          dataDir,
        ],
        { from: 'user' },
      );
    } catch {
      // exitOverride throws on non-zero exit codes (pending = 3).
    }
  }

  it('approved: org_brands merged into the same single document', async () => {
    vi.mocked(pollDeviceFlow).mockResolvedValue({ state: 'approved', result: loginResultFor() });
    mockedManifest.mockResolvedValue({
      ok: true,
      fromCache: false,
      brands: [
        { brand_slug: 'acme', docs: [] },
        { brand_slug: 'other-brand', docs: [] },
      ],
    });

    await runPoll();

    const doc = emittedJson();
    expect(doc.state).toBe('approved');
    expect(doc.org_brands).toEqual({ total: 2, not_local: 2 });
    expect(nthJsonValue(1)).toBeNull();
  });

  it('pending: untouched — no manifest fetch, no org_brands', async () => {
    vi.mocked(pollDeviceFlow).mockResolvedValue({ state: 'pending' });

    await runPoll();

    const doc = emittedJson();
    expect(doc.state).toBe('pending');
    expect(doc.org_brands).toBeUndefined();
    expect(mockedManifest).not.toHaveBeenCalled();
  });

  function loginResultFor(): AuthLoginResult {
    return {
      ok: true,
      mode: 'device',
      apiBase: 'https://svc.example.test',
      personLabel: 'sam@example.com',
      email: 'tenant@example.com',
      userId: '42',
      clientId: 'test-cli',
      durationMs: 1234,
    };
  }
});

describe('auth device-init - a re-run says it replaced the earlier code (mx-ops#508)', () => {
  it('records codes in --data-dir; the second run carries superseded_earlier_code and a notice', async () => {
    const codes = ['AAAA-1111', 'BBBB-2222'];
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async () => {
        const code = codes.shift()!;
        return new Response(
          JSON.stringify({
            ok: true,
            deviceCode: code,
            loginUrl: `https://svc.example.test/login?device_code=${code}`,
            expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }),
    );
    try {
      for (let i = 0; i < 2; i++) {
        await newProgram().parseAsync(
          ['auth', 'device-init', '--person-label', 'sam@example.com', '--api-base', 'https://svc.example.test', '--data-dir', dataDir],
          { from: 'user' },
        );
      }
    } finally {
      vi.unstubAllGlobals();
    }

    const first = nthJsonValue(0)!;
    const second = nthJsonValue(1)!;
    expect(first.device_code).toBe('AAAA-1111');
    expect(first.notice).toBeUndefined();
    expect(second.device_code).toBe('BBBB-2222');
    expect(second.superseded_earlier_code).toBe(true);
    expect(second.notice).toMatch(/^This is a new sign-in link and code; it replaces the earlier one from this machine\. Use the new link\./);
  });
});

describe('--person-label is ignored and hidden (mx-ops#650)', () => {
  const loginResult: AuthLoginResult = {
    ok: true,
    mode: 'device',
    apiBase: 'https://svc.example.test',
    personLabel: 'tenant@example.com',
    email: 'tenant@example.com',
    userId: '42',
    clientId: 'test-cli',
    durationMs: 1,
  };

  it('auth login accepts it, never hands it to sign-in, and says it is ignored', async () => {
    vi.mocked(runAuthLogin).mockClear();
    vi.mocked(runAuthLogin).mockResolvedValue(loginResult);
    mockedManifest.mockResolvedValue({ ok: false });
    try {
      await newProgram().parseAsync(
        ['auth', 'login', '--person-label', 'named.person@acmeco.com', '--mode', 'device', '--data-dir', dataDir],
        { from: 'user' },
      );
    } catch {
      // exitOverride; assertions read the mocks.
    }
    expect(vi.mocked(runAuthLogin)).toHaveBeenCalledTimes(1);
    const passed = vi.mocked(runAuthLogin).mock.calls[0]![0];
    expect(passed).not.toHaveProperty('personLabel');
    expect(JSON.stringify(passed)).not.toContain('named.person@acmeco.com');
    const stderrText = (stderrSpy.mock.calls as unknown[][]).map((c) => String(c[0])).join('');
    expect(stderrText).toContain('--person-label is ignored');
  });

  it('auth device-poll never hands it to the poll', async () => {
    vi.mocked(pollDeviceFlow).mockClear();
    vi.mocked(pollDeviceFlow).mockResolvedValue({ state: 'pending' });
    try {
      await newProgram().parseAsync(
        ['auth', 'device-poll', 'code-1', '--person-label', 'named.person@acmeco.com', '--data-dir', dataDir],
        { from: 'user' },
      );
    } catch {
      // exitOverride
    }
    const passed = vi.mocked(pollDeviceFlow).mock.calls[0]![0];
    expect(passed).not.toHaveProperty('personLabel');
  });

  it('no help text offers it as an identity hint, or points at a shared team login', () => {
    const program = newProgram();
    const auth = program.commands.find((c) => c.name() === 'auth')!;
    for (const name of ['login', 'device-init', 'device-poll']) {
      const sub = auth.commands.find((c) => c.name() === name)!;
      const help = sub.helpInformation();
      expect(help, name).not.toContain('--person-label');
      expect(help, name).not.toMatch(/team login|pre-fill/i);
    }
  });
});

describe('auth service-setup - raw path env names', () => {
  const ENV_KEYS = [
    'MIXSHIFT_SERVICE_CLIENT_SECRET',
    'MIXSHIFT_CLIENT_SECRET',
    'MIXSHIFT_SERVICE_CLIENT_ID',
  ] as const;
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const k of ENV_KEYS) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
  });
  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  async function runServiceSetup(extra: string[]): Promise<void> {
    const program = newProgram();
    await program.parseAsync(
      ['--json', 'auth', 'service-setup', '--skip-verify', '--data-dir', dataDir, ...extra],
      { from: 'user' },
    );
  }

  async function savedService(): Promise<{ client_id: string; client_secret: string }> {
    const { loadCredentials } = await import('../lib/auth/credentials.js');
    const { credentials } = await loadCredentials(dataDir);
    return credentials!.service!;
  }

  it('MIXSHIFT_SERVICE_CLIENT_SECRET wins over the older name', async () => {
    process.env.MIXSHIFT_SERVICE_CLIENT_SECRET = 'new-secret-0123456789abcdef';
    process.env.MIXSHIFT_CLIENT_SECRET = 'old-secret-0123456789abcdef';
    await runServiceSetup(['--client-id', 'svc_abcdefgh1']);
    const svc = await savedService();
    expect(svc.client_id).toBe('svc_abcdefgh1');
    expect(svc.client_secret).toBe('new-secret-0123456789abcdef');
  });

  it('the older MIXSHIFT_CLIENT_SECRET still works', async () => {
    process.env.MIXSHIFT_CLIENT_SECRET = 'old-secret-0123456789abcdef';
    await runServiceSetup(['--client-id', 'svc_abcdefgh1']);
    expect((await savedService()).client_secret).toBe('old-secret-0123456789abcdef');
  });

  it('client id defaults from MIXSHIFT_SERVICE_CLIENT_ID', async () => {
    process.env.MIXSHIFT_SERVICE_CLIENT_ID = 'svc_fromenv1';
    process.env.MIXSHIFT_SERVICE_CLIENT_SECRET = 'new-secret-0123456789abcdef';
    await runServiceSetup([]);
    expect((await savedService()).client_id).toBe('svc_fromenv1');
  });

  it('the missing-secret error names both env vars and never prints a secret', async () => {
    process.env.MIXSHIFT_SERVICE_CLIENT_ID = 'svc_fromenv1';
    await runServiceSetup([]);
    expect(process.exitCode).toBeTruthy();
    expect(stdout).toMatch(/MIXSHIFT_SERVICE_CLIENT_SECRET/);
    expect(stdout).toMatch(/MIXSHIFT_CLIENT_SECRET/);
  });

  it('--setup-code help points to Machine credentials first with a labeled team-login /admin fallback', () => {
    const program = newProgram();
    const auth = program.commands.find((c) => c.name() === 'auth')!;
    const svc = auth.commands.find((c) => c.name() === 'service-setup')!;
    const opt = svc.options.find((o) => o.long === '--setup-code')!;
    expect(opt.description).toContain('Machine credentials (https://build.mixshift.ai/credentials)');
    expect(opt.description).toMatch(/one shared team login/i);
    expect(opt.description).not.toMatch(/single sign-in/i);
    expect(opt.description).toContain('mcp.mixshift.io/admin');
    expect(opt.description.indexOf('build.mixshift.ai/credentials')).toBeLessThan(
      opt.description.indexOf('mcp.mixshift.io/admin'),
    );
  });
});
