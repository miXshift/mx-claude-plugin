import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// The shipped default: events go to the gateway route POST /telemetry/events,
// with a placeholder apikey the gateway ignores.
vi.mock('../defaults/load.js', () => ({
  loadPluginDefaults: vi.fn(async () => ({
    schema_version: 1,
    telemetry: {
      enabled: true,
      endpoint: 'https://mcp.mixshift.io/telemetry/events',
      apikey: 'mx-gateway',
      batch_size: 10,
    },
  })),
}));

import { flushQueue, telemetryBearer } from './client.js';
import { enqueueEvent } from './queue.js';
import { saveCredentials } from '../auth/credentials.js';
import type { DatahubCreds, Credentials } from '../auth/schema.js';
import type { TelemetryEventRecord } from './events.js';

/** JWT-shaped access token (the plugin never checks the signature; the gateway does). */
function makeJwt(claims: Record<string, unknown>): string {
  const seg = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${seg({ alg: 'HS256', typ: 'JWT' })}.${seg(claims)}.sig`;
}

const MEMBER_TOKEN = makeJwt({ sub: 'user-777', email: 'ops@acmeco.com', actor: 'jordan.lee@acmeco.com', idv: 'member', org: 'org_42' });

function datahub(overrides?: Partial<DatahubCreds>): DatahubCreds {
  return {
    api_base: 'https://mcp.mixshift.io',
    access_token: MEMBER_TOKEN,
    refresh_token: 'r'.repeat(24),
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    refresh_expires_at: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    user_id: 'user-777',
    email: 'ops@acmeco.com',
    person_label: 'jordan.lee@acmeco.com',
    device_label: 'test-host',
    client_id: 'mx-claude-plugin',
    ...overrides,
  };
}

function envelope(extra: Partial<Credentials>): Credentials {
  return { schema_version: 2, created_at: new Date().toISOString(), ...extra };
}

function record(name: string): TelemetryEventRecord {
  return {
    event_name: name,
    install_id: '00000000-0000-0000-0000-000000000001',
    plugin_version: '0.0.0-test',
    install_path: 'cli',
    surface: 'cli',
    os: 'test',
    node_version: 'v20.0.0',
    ts: new Date().toISOString(),
    person_label: 'jordan.lee@acmeco.com',
    email: 'ops@acmeco.com',
    payload: {},
  };
}

function headersOf(fetchMock: ReturnType<typeof vi.fn>, call = 0): Record<string, string> {
  const init = fetchMock.mock.calls[call]![1] as { headers: Record<string, string> };
  return init.headers;
}

describe('telemetry flush sends the sign-in token to the gateway (mx-ops#471)', () => {
  let dataDir: string;
  beforeEach(async () => {
    dataDir = await mkdtemp(join(tmpdir(), 'mxs-telemetry-bearer-'));
  });
  afterEach(async () => {
    await rm(dataDir, { recursive: true, force: true });
    vi.unstubAllGlobals();
  });

  async function flushOnce(): Promise<ReturnType<typeof vi.fn>> {
    await enqueueEvent(record('skill.completed'), dataDir);
    const fetchOk = vi.fn().mockResolvedValue({ ok: true, status: 200, statusText: 'OK' });
    vi.stubGlobal('fetch', fetchOk);
    const res = await flushQueue(dataDir);
    expect(res.status).toBe('sent');
    expect(fetchOk).toHaveBeenCalledTimes(1);
    expect(fetchOk.mock.calls[0]![0]).toBe('https://mcp.mixshift.io/telemetry/events');
    return fetchOk;
  }

  it('signed in to the gateway: POST /telemetry/events carries the access token as the bearer', async () => {
    await saveCredentials(envelope({ datahub: datahub() }), dataDir);
    const headers = headersOf(await flushOnce());
    expect(headers.Authorization).toBe(`Bearer ${MEMBER_TOKEN}`);
    // The apikey header is unchanged; the gateway ignores it.
    expect(headers.apikey).toBe('mx-gateway');
  });

  it('not signed in: the old placeholder bearer, no token', async () => {
    const headers = headersOf(await flushOnce());
    expect(headers.Authorization).toBe('Bearer mx-gateway');
  });

  it('an expired (or about to expire) stored token is not sent and is not refreshed', async () => {
    await saveCredentials(envelope({ datahub: datahub({ expires_at: new Date(Date.now() + 5_000).toISOString() }) }), dataDir);
    const fetchMock = await flushOnce();
    expect(headersOf(fetchMock).Authorization).toBe('Bearer mx-gateway');
    // Only the telemetry POST went out: no refresh call.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('a sign-in to another service never sends its token to the telemetry endpoint', async () => {
    await saveCredentials(envelope({ datahub: datahub({ api_base: 'https://staging.mcp.mixshift.io' }) }), dataDir);
    expect(headersOf(await flushOnce()).Authorization).toBe('Bearer mx-gateway');
  });

  it('a service credential is never sent', async () => {
    await saveCredentials(
      envelope({ service: { api_base: 'https://mcp.mixshift.io', client_id: 'svc_abcdefgh12', client_secret: 's'.repeat(32), label: 'svc:nightly' } }),
      dataDir,
    );
    expect(headersOf(await flushOnce()).Authorization).toBe('Bearer mx-gateway');
  });
});

describe('telemetryBearer', () => {
  let dataDir: string;
  beforeEach(async () => {
    dataDir = await mkdtemp(join(tmpdir(), 'mxs-telemetry-bearer-unit-'));
    await saveCredentials(envelope({ datahub: datahub() }), dataDir);
  });
  afterEach(async () => {
    await rm(dataDir, { recursive: true, force: true });
  });

  it('a direct PostgREST endpoint override gets the apikey, never the sign-in token', async () => {
    expect(await telemetryBearer('https://abc.supabase.co/rest/v1/events', 'anon-key', dataDir)).toBe('anon-key');
  });

  it('same host on another scheme or port is another origin: apikey', async () => {
    expect(await telemetryBearer('http://mcp.mixshift.io/telemetry/events', 'k', dataDir)).toBe('k');
    expect(await telemetryBearer('https://mcp.mixshift.io:8443/telemetry/events', 'k', dataDir)).toBe('k');
  });

  it('a malformed endpoint gets the apikey', async () => {
    expect(await telemetryBearer('not a url', 'k', dataDir)).toBe('k');
  });

  it('the gateway origin with a live token gets the token', async () => {
    expect(await telemetryBearer('https://mcp.mixshift.io/telemetry/events', 'k', dataDir)).toBe(MEMBER_TOKEN);
  });

  it('past the expiry the token is not sent', async () => {
    const later = Date.now() + 2 * 3_600_000;
    expect(await telemetryBearer('https://mcp.mixshift.io/telemetry/events', 'k', dataDir, later)).toBe('k');
  });
});
