/**
 * mx-ops#508: the DEFAULT browser opener (no openBrowser override) decides
 * "opened" vs "failed" from the opener's exit inside a short grace window.
 * With shell:true the spawn itself always succeeds, so a missing xdg-open
 * only shows as a non-zero exit (127). spawn is mocked; the rest of the
 * login flow is real.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { spawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn() }));
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, spawn: (...args: unknown[]) => spawnMock(...args) };
});

import { runAuthLogin, PkceCallbackTimeoutError } from './login-flow.js';

class FakeOpener extends EventEmitter {
  unref(): void {}
}

/** A fake opener that exits with `code` on the next tick, or never exits (null). */
function opener(code: number | null): void {
  spawnMock.mockImplementation(() => {
    const child = new FakeOpener();
    if (code !== null) setImmediate(() => child.emit('exit', code, null));
    return child;
  });
}

let testDir: string;

beforeEach(async () => {
  testDir = await mkdtemp(join(tmpdir(), 'mixshift-opener-test-'));
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
});

afterEach(async () => {
  await rm(testDir, { recursive: true, force: true });
  spawnMock.mockReset();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function deviceService() {
  const fetchMock = vi.fn().mockImplementation(async (url: string) => {
    if (url.endsWith('/auth/device/init')) {
      return json({
        ok: true,
        deviceCode: 'ABCD-EFGH',
        loginUrl: 'https://mcp.test/login?device_code=ABCD-EFGH',
        expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
      });
    }
    if (url.endsWith('/auth/device/poll')) {
      return json({
        ok: true,
        state: 'approved',
        access_token: 'eyJtest.token',
        refresh_token: 'r'.repeat(48),
        expires_at: new Date(Date.now() + 24 * 60 * 60_000).toISOString(),
        refresh_expires_at: new Date(Date.now() + 30 * 24 * 60 * 60_000).toISOString(),
        user_id: '3',
        email: 'amazon+clients@example.com',
        client_id: 'mx-claude-plugin',
      });
    }
    throw new Error(`unexpected fetch: ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
}

const login = () =>
  runAuthLogin({
    personLabel: 'alice@acmeco.com',
    mode: 'auto',
    apiBase: 'https://mcp.test',
    dataDirOverride: testDir,
    postLoginDiscovery: false,
    detectRemote: () => ({ remote: false }),
    pkceCallbackTimeoutMs: 2_500,
  });

describe('default browser opener exit grace (mx-ops#508)', () => {
  it('an opener that exits 127 (command not found) falls back to device-code', async () => {
    opener(127);
    const fetchMock = deviceService();
    const result = await login();
    expect(spawnMock).toHaveBeenCalledTimes(1);
    expect(result.mode).toBe('device');
    expect(fetchMock.mock.calls.some(([u]) => String(u).endsWith('/auth/device/init'))).toBe(true);
  }, 15_000);

  it('an opener still running after the grace window counts as opened (PKCE waits, no fallback)', async () => {
    opener(null);
    const fetchMock = deviceService();
    await expect(login()).rejects.toBeInstanceOf(PkceCallbackTimeoutError);
    expect(fetchMock).not.toHaveBeenCalled();
  }, 15_000);

  it('an opener that exits 0 counts as opened', async () => {
    opener(0);
    const fetchMock = deviceService();
    await expect(login()).rejects.toBeInstanceOf(PkceCallbackTimeoutError);
    expect(fetchMock).not.toHaveBeenCalled();
  }, 15_000);
});
