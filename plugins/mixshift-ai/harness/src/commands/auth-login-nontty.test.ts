/**
 * mx-ops#96: `mixshift auth login` without a TTY (an agent's Bash call, which
 * shows stdout only once the process ends) must not wait on a device code.
 * On every device-code path it prints the `auth device-init` JSON plus a
 * next_step naming `auth device-poll`, and exits 0. A terminal keeps the
 * blocking flow.
 *
 * `--person-label` is ignored since mx-ops#650: the handoff JSON carries no
 * person_label and next_step never repeats the flag; the signed-in token
 * names the person.
 *
 * End to end through the real Command and the real login flow; only the
 * network (fetch), telemetry and the post-login reads are stubbed.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Command } from 'commander';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('../lib/telemetry/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/telemetry/index.js')>();
  return { ...actual, track: vi.fn().mockResolvedValue(undefined) };
});

vi.mock('../lib/clients/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/clients/index.js')>();
  return {
    ...actual,
    runDiscoveryAndPersist: vi.fn().mockResolvedValue({
      index: { schema_version: 1, discovered_at: new Date().toISOString(), brands: [] },
      previousDiscoveredAt: null,
    }),
  };
});

vi.mock('../lib/context-sync/autosync.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/context-sync/autosync.js')>();
  return { ...actual, getCachedOrgManifest: vi.fn().mockResolvedValue({ ok: false }) };
});

import { registerAuthCommands, PERSON_LABEL_IGNORED_NOTE } from './auth.js';
import { loadCredentials } from '../lib/auth/credentials.js';

const API = 'https://mcp.test';

let dataDir: string;
let stdout: string;
let stderr: string;
let priorExitCode: typeof process.exitCode;
let priorIsTTY: PropertyDescriptor | undefined;
let priorRemote: string | undefined;
let fetchMock: ReturnType<typeof vi.fn>;

function setStdinTTY(isTTY: boolean): void {
  Object.defineProperty(process.stdin, 'isTTY', { value: isTTY, configurable: true, writable: true });
}

function setRemote(remote: boolean): void {
  process.env.MIXSHIFT_REMOTE_SESSION = remote ? '1' : '0';
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function stubService(): void {
  fetchMock = vi.fn().mockImplementation(async (url: string) => {
    if (url.endsWith('/auth/device/init')) {
      return jsonResponse(200, {
        ok: true,
        deviceCode: 'ABCD-EFGH',
        loginUrl: `${API}/login?device_code=ABCD-EFGH`,
        expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
      });
    }
    if (url.endsWith('/auth/device/poll')) {
      return jsonResponse(200, {
        ok: true,
        state: 'approved',
        access_token: 'eyJtest.token',
        refresh_token: 'r'.repeat(48),
        expires_at: new Date(Date.now() + 24 * 60 * 60_000).toISOString(),
        refresh_expires_at: new Date(Date.now() + 30 * 24 * 60 * 60_000).toISOString(),
        user_id: '42',
        email: 'tenant@example.com',
        client_id: 'mx-claude-plugin',
      });
    }
    throw new Error(`unexpected fetch: ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
}

function calls(path: string): number {
  return fetchMock.mock.calls.filter(([u]) => String(u).endsWith(path)).length;
}

async function runLogin(args: string[]): Promise<void> {
  const program = new Command();
  program.exitOverride();
  program.option('--json', 'emit JSON', false);
  program.option('--data-dir <dir>', 'data dir override');
  registerAuthCommands(program);
  try {
    await program.parseAsync(
      ['auth', 'login', '--api-base', API, '--data-dir', dataDir, ...args],
      { from: 'user' },
    );
  } catch {
    // exitOverride throws on a commander error; assertions read the output.
  }
}

function handoffDoc(): Record<string, unknown> {
  return JSON.parse(stdout) as Record<string, unknown>;
}

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'mx-login-nontty-'));
  stdout = '';
  stderr = '';
  priorExitCode = process.exitCode;
  process.exitCode = undefined;
  priorIsTTY = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
  priorRemote = process.env.MIXSHIFT_REMOTE_SESSION;
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
    stdout += String(chunk);
    return true;
  });
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
    stderr += String(chunk);
    return true;
  });
  stubService();
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (priorIsTTY) Object.defineProperty(process.stdin, 'isTTY', priorIsTTY);
  else delete (process.stdin as { isTTY?: boolean }).isTTY;
  if (priorRemote === undefined) delete process.env.MIXSHIFT_REMOTE_SESSION;
  else process.env.MIXSHIFT_REMOTE_SESSION = priorRemote;
  process.exitCode = priorExitCode;
  await rm(dataDir, { recursive: true, force: true });
});

describe('auth login without a TTY hands the device-code wait to device-poll (mx-ops#96)', () => {
  it('1. non-TTY in a remote session: prints the device-init JSON, never polls, exits 0', async () => {
    setStdinTTY(false);
    setRemote(true);

    await runLogin([]);

    expect(process.exitCode ?? 0).toBe(0);
    const doc = handoffDoc();
    expect(doc).toMatchObject({
      device_code: 'ABCD-EFGH',
      login_url: `${API}/login?device_code=ABCD-EFGH`,
      api_base: API,
    });
    expect(typeof doc.expires_at).toBe('string');
    expect(doc.next_step).toContain(
      'mixshift auth device-poll ABCD-EFGH --api-base https://mcp.test',
    );
    expect(calls('/auth/device/init')).toBe(1);
    expect(calls('/auth/device/poll')).toBe(0);
    // Nothing is signed in yet: device-poll does that.
    const { credentials } = await loadCredentials(dataDir);
    expect(credentials?.datahub).toBeUndefined();
  });

  it('2. non-TTY with --mode device: same handoff, even outside a remote session', async () => {
    setStdinTTY(false);
    setRemote(false);

    await runLogin(['--mode', 'device']);

    expect(process.exitCode ?? 0).toBe(0);
    const doc = handoffDoc();
    expect(doc.device_code).toBe('ABCD-EFGH');
    expect(doc.login_url).toBe(`${API}/login?device_code=ABCD-EFGH`);
    expect(String(doc.next_step)).toContain('mixshift auth device-poll ABCD-EFGH');
    expect(calls('/auth/device/poll')).toBe(0);
  });

  it('3. non-TTY with --person-label (ignored since mx-ops#650): same handoff, no label in the JSON or next_step', async () => {
    setStdinTTY(false);
    setRemote(true);

    await runLogin(['--person-label', 'alice@acmeco.com']);

    expect(process.exitCode ?? 0).toBe(0);
    expect(stderr).toContain(PERSON_LABEL_IGNORED_NOTE);
    const doc = handoffDoc();
    expect(doc.device_code).toBe('ABCD-EFGH');
    expect(doc).not.toHaveProperty('person_label');
    expect(String(doc.next_step)).toContain(
      'mixshift auth device-poll ABCD-EFGH --api-base https://mcp.test',
    );
    expect(String(doc.next_step)).not.toContain('--person-label');
    expect(String(doc.next_step)).not.toContain('alice@acmeco.com');
    // The typed address is never sent to the service either.
    const initBody = String(
      fetchMock.mock.calls.find(([u]) => String(u).endsWith('/auth/device/init'))?.[1]?.body ?? '',
    );
    expect(initBody).not.toContain('alice@acmeco.com');
    expect(calls('/auth/device/init')).toBe(1);
    expect(calls('/auth/device/poll')).toBe(0);
  });

  it('4. a TTY in a remote session still polls in the process (no regression)', async () => {
    setStdinTTY(true);
    setRemote(true);

    await runLogin([]);

    expect(process.exitCode ?? 0).toBe(0);
    expect(calls('/auth/device/init')).toBe(1);
    expect(calls('/auth/device/poll')).toBeGreaterThanOrEqual(1);
    expect(stdout).toContain('MixShift device-code login');
    expect(stdout).toContain('✓ Signed in via device-code.');
    const { credentials } = await loadCredentials(dataDir);
    // The stored person comes from the sign-in (mx-ops#650), here the login email.
    expect(credentials?.datahub?.person_label).toBe('tenant@example.com');
  }, 15_000);
});
