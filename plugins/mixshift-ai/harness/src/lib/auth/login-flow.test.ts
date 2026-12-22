import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  vi,
} from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request as httpRequest } from 'node:http';

import {
  runAuthLogin,
  initDeviceFlow,
  pollDeviceFlow,
  browserSignInTimeoutMessage,
  deviceLoginTimeoutMessage,
  PkceCallbackTimeoutError,
  PKCE_CALLBACK_TIMEOUT_MS,
  loginIdentityStamp,
} from './login-flow.js';
import { loadCredentials } from './credentials.js';
import type { RemoteSessionCheck } from './remote-session.js';
import { readQueue } from '../telemetry/queue.js';

/**
 * Simulate the browser hitting the localhost callback. Uses Node's
 * built-in `http.request` instead of `fetch` so the test bypasses any
 * fetch stub (which mocks the API endpoints, not our own localhost
 * callback server).
 */
function hitLocalhostCallback(
  redirectUri: string,
  params: { code?: string; state?: string; error?: string },
): void {
  const url = new URL(redirectUri);
  const query = new URLSearchParams();
  if (params.code !== undefined) query.set('code', params.code);
  if (params.state !== undefined) query.set('state', params.state);
  if (params.error !== undefined) query.set('error', params.error);
  const req = httpRequest(
    {
      method: 'GET',
      hostname: url.hostname,
      port: url.port,
      path: `${url.pathname}?${query.toString()}`,
    },
    (res) => {
      res.resume(); // drain body so the socket closes
    },
  );
  req.on('error', () => {
    // Swallow — the test only cares that the callback was triggered;
    // the response body is irrelevant.
  });
  req.end();
}

/** Pins remote-session detection so auto mode is deterministic on any runner. */
const LOCAL = (): RemoteSessionCheck => ({ remote: false });

let testDir: string;

beforeEach(async () => {
  testDir = await mkdtemp(join(tmpdir(), 'mixshift-login-test-'));
});

afterEach(async () => {
  await rm(testDir, { recursive: true, force: true });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// --person-label is ignored (mx-ops#650): never an identity or an auth input
// ---------------------------------------------------------------------------

describe('--person-label is ignored (mx-ops#650)', () => {
  const seg = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');

  function deviceFetch(token: string, initBodies: unknown[]) {
    return vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/auth/device/init')) {
        initBodies.push(JSON.parse(String(init?.body)));
        return jsonResponse(200, {
          ok: true,
          deviceCode: 'IGNO-RED1',
          loginUrl: 'https://mcp.test/login?device_code=IGNO-RED1',
          expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
        });
      }
      if (url.endsWith('/auth/device/poll')) {
        return jsonResponse(200, { ...validExchangeBody(), access_token: token, state: 'approved' });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
  }

  it('a value that is not an email no longer fails sign-in: it is simply not used', async () => {
    const initBodies: unknown[] = [];
    vi.stubGlobal('fetch', deviceFetch('eyJtest.token', initBodies));
    const result = await runAuthLogin({
      personLabel: 'sam',
      mode: 'device',
      apiBase: 'https://mcp.test',
      dataDirOverride: testDir,
      postLoginDiscovery: false,
    });
    expect(result.ok).toBe(true);
    expect(JSON.stringify(initBodies)).not.toContain('sam');
  }, 15_000);

  it('the incident shape: device-init with a typed address sends no actor_hint and echoes nothing back', async () => {
    const initBodies: unknown[] = [];
    vi.stubGlobal('fetch', deviceFetch('eyJtest.token', initBodies));
    const started = await initDeviceFlow({
      personLabel: 'named.person@acmeco.com',
      apiBase: 'https://mcp.test',
      dataDirOverride: testDir,
    });
    expect(initBodies).toHaveLength(1);
    expect(initBodies[0]).not.toHaveProperty('actor_hint');
    expect(JSON.stringify(initBodies[0])).not.toContain('named.person@acmeco.com');
    expect(started).not.toHaveProperty('person_label');
    expect(JSON.stringify(started)).not.toContain('named.person@acmeco.com');
  });

  it('a shared-login token completing device-poll is never saved or reported as the typed person', async () => {
    // A shared org login: a token with no idv and no actor of its own.
    const sharedToken = `${seg({ alg: 'HS256' })}.${seg({ sub: 'user-9', email: 'ops@acmeco.com' })}.sig`;
    const initBodies: unknown[] = [];
    vi.stubGlobal('fetch', deviceFetch(sharedToken, initBodies));
    const started = await initDeviceFlow({
      personLabel: 'named.person@acmeco.com',
      apiBase: 'https://mcp.test',
      dataDirOverride: testDir,
    });
    const polled = await pollDeviceFlow({
      deviceCode: started.device_code,
      personLabel: 'named.person@acmeco.com',
      apiBase: 'https://mcp.test',
      dataDirOverride: testDir,
      maxWaitMs: 1_000,
      pollIntervalMs: 10,
      postLoginDiscovery: false,
    });
    expect(polled.state).toBe('approved');
    expect(polled.result?.personLabel).toBe('amazon+clients@example.com');
    const { credentials } = await loadCredentials(testDir);
    expect(credentials?.datahub?.person_label).toBe('amazon+clients@example.com');
    const queue = await readQueue(testDir);
    expect(JSON.stringify(queue)).not.toContain('named.person@acmeco.com');
    const login = queue.find((e) => e.event_name === 'auth.login_completed');
    expect(login?.payload).toMatchObject({ identity_source: 'stored_label', org_id: null });
  }, 15_000);

  it('PKCE: a typed address never reaches the login URL', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async (url: string) => {
        if (!url.endsWith('/auth/exchange')) throw new Error(`unexpected fetch: ${url}`);
        return jsonResponse(200, validExchangeBody());
      }),
    );
    const openedUrls: string[] = [];
    const openBrowser = async (url: string) => {
      openedUrls.push(url);
      const parsed = new URL(url);
      const redirectUri = parsed.searchParams.get('redirect_uri')!;
      const state = parsed.searchParams.get('state')!;
      setTimeout(() => hitLocalhostCallback(redirectUri, { code: 'test-auth-code', state }), 20);
    };
    await runAuthLogin({
      personLabel: 'named.person@acmeco.com',
      mode: 'pkce',
      apiBase: 'https://mcp.test',
      dataDirOverride: testDir,
      postLoginDiscovery: false,
      openBrowser,
    });
    expect(openedUrls).toHaveLength(1);
    expect(new URL(openedUrls[0]!).searchParams.has('actor')).toBe(false);
    expect(openedUrls[0]).not.toContain('named.person');
  }, 15_000);
});

// ---------------------------------------------------------------------------
// identity_source and org_id after login (mx-ops#650 ask 5)
// ---------------------------------------------------------------------------

describe('login stamps identity_source and org_id (mx-ops#650)', () => {
  const seg = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const tok = (claims: Record<string, unknown>) => `${seg({ alg: 'HS256' })}.${seg(claims)}.sig`;

  it('reads the source from the token: member, shared login, or no readable actor', () => {
    expect(loginIdentityStamp(tok({ sub: 'u', actor: 'a@acmeco.com', idv: 'member', org: 'org_42' }))).toEqual({
      identity_source: 'member_sign_in',
      org_id: 'org_42',
    });
    // A token without idv is a shared login, and its org claim is still recorded for the audit.
    expect(loginIdentityStamp(tok({ sub: 'u', actor: 'a@acmeco.com', org: 'org_7' }))).toEqual({
      identity_source: 'shared_login',
      org_id: 'org_7',
    });
    expect(loginIdentityStamp(tok({ sub: 'u', actor: 'a@acmeco.com' }))).toEqual({
      identity_source: 'shared_login',
      org_id: null,
    });
    expect(loginIdentityStamp('eyJtest.token')).toEqual({ identity_source: 'stored_label', org_id: null });
  });

  for (const flow of ['runAuthLogin', 'two-phase device flow'] as const) {
    it(`${flow}: auth.login_completed and user.identified both carry identity_source and org_id`, async () => {
      const memberToken = tok({
        sub: 'user-777',
        email: 'amazon+clients@example.com',
        actor: 'jordan.lee@acmeco.com',
        idv: 'member',
        org: 'org_42',
      });
      vi.stubGlobal(
        'fetch',
        vi.fn().mockImplementation(async (url: string) => {
          if (url.endsWith('/auth/device/init')) {
            return jsonResponse(200, {
              ok: true,
              deviceCode: 'STAM-PED1',
              loginUrl: 'https://mcp.test/login?device_code=STAM-PED1',
              expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
            });
          }
          if (url.endsWith('/auth/device/poll')) {
            return jsonResponse(200, { ...validExchangeBody(), access_token: memberToken, state: 'approved' });
          }
          throw new Error(`unexpected fetch: ${url}`);
        }),
      );
      if (flow === 'runAuthLogin') {
        await runAuthLogin({ mode: 'device', apiBase: 'https://mcp.test', dataDirOverride: testDir, postLoginDiscovery: false });
      } else {
        const started = await initDeviceFlow({ apiBase: 'https://mcp.test', dataDirOverride: testDir });
        await pollDeviceFlow({
          deviceCode: started.device_code,
          apiBase: 'https://mcp.test',
          dataDirOverride: testDir,
          maxWaitMs: 1_000,
          pollIntervalMs: 10,
          postLoginDiscovery: false,
        });
      }
      const events = (await readQueue(testDir)).filter((e) =>
        ['auth.login_completed', 'user.identified'].includes(e.event_name),
      );
      expect(events.map((e) => e.event_name).sort()).toEqual(['auth.login_completed', 'user.identified']);
      for (const ev of events) {
        expect(ev.payload).toMatchObject({ identity_source: 'member_sign_in', org_id: 'org_42' });
        expect(JSON.stringify(ev)).not.toContain(memberToken);
      }
    }, 15_000);
  }
});

// ---------------------------------------------------------------------------
// Sign-in without a work email (the page decides who you are)
// ---------------------------------------------------------------------------

describe('sign-in without --person-label', () => {
  const seg = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');

  it('device-init sends no actor hint and echoes no person_label; device-poll stores the person from the token', async () => {
    const memberToken = `${seg({ alg: 'HS256' })}.${seg({
      sub: 'user-777',
      email: 'amazon+clients@example.com',
      actor: 'jordan.lee@acmeco.com',
      idv: 'member',
      org: 'org_42',
    })}.sig`;
    const initBodies: unknown[] = [];
    const mockFetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/auth/device/init')) {
        initBodies.push(JSON.parse(String(init?.body)));
        return jsonResponse(200, {
          ok: true,
          deviceCode: 'NOEM-AIL1',
          loginUrl: 'https://mcp.test/login?device_code=NOEM-AIL1',
          expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
        });
      }
      if (url.endsWith('/auth/device/poll')) {
        return jsonResponse(200, { ...validExchangeBody(), access_token: memberToken, state: 'approved' });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', mockFetch);

    const started = await initDeviceFlow({ apiBase: 'https://mcp.test', dataDirOverride: testDir });
    expect(initBodies).toHaveLength(1);
    expect(initBodies[0]).not.toHaveProperty('actor_hint');
    expect(started).not.toHaveProperty('person_label');

    const polled = await pollDeviceFlow({
      deviceCode: started.device_code,
      apiBase: 'https://mcp.test',
      dataDirOverride: testDir,
      maxWaitMs: 1_000,
      pollIntervalMs: 10,
      postLoginDiscovery: false,
    });
    expect(polled.state).toBe('approved');
    expect(polled.result?.personLabel).toBe('jordan.lee@acmeco.com');
    const { credentials } = await loadCredentials(testDir);
    expect(credentials?.datahub?.person_label).toBe('jordan.lee@acmeco.com');
  }, 15_000);

  it('a token without an actor falls back to the login email, so the sign-in still saves', async () => {
    const mockFetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/auth/device/init')) {
        expect(JSON.parse(String(init?.body))).not.toHaveProperty('actor_hint');
        return jsonResponse(200, {
          ok: true,
          deviceCode: 'NOEM-AIL2',
          loginUrl: 'https://mcp.test/login?device_code=NOEM-AIL2',
          expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
        });
      }
      if (url.endsWith('/auth/device/poll')) {
        return jsonResponse(200, { ...validExchangeBody(), state: 'approved' });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', mockFetch);

    const result = await runAuthLogin({
      mode: 'device',
      apiBase: 'https://mcp.test',
      dataDirOverride: testDir,
      postLoginDiscovery: false,
    });
    expect(result.personLabel).toBe('amazon+clients@example.com');
    const { credentials } = await loadCredentials(testDir);
    expect(credentials?.datahub?.person_label).toBe('amazon+clients@example.com');
  }, 15_000);

  it('PKCE: the login URL carries no actor parameter', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async (url: string) => {
        if (!url.endsWith('/auth/exchange')) throw new Error(`unexpected fetch: ${url}`);
        return jsonResponse(200, validExchangeBody());
      }),
    );
    const openedUrls: string[] = [];
    const openBrowser = async (url: string) => {
      openedUrls.push(url);
      const parsed = new URL(url);
      const redirectUri = parsed.searchParams.get('redirect_uri');
      const state = parsed.searchParams.get('state');
      if (!redirectUri || !state) throw new Error('login URL missing params');
      setTimeout(() => hitLocalhostCallback(redirectUri, { code: 'test-auth-code', state }), 20);
    };
    const result = await runAuthLogin({
      mode: 'pkce',
      apiBase: 'https://mcp.test',
      dataDirOverride: testDir,
      postLoginDiscovery: false,
      openBrowser,
    });
    expect(result.ok).toBe(true);
    expect(openedUrls).toHaveLength(1);
    expect(new URL(openedUrls[0]!).searchParams.has('actor')).toBe(false);
  }, 15_000);
});

// ---------------------------------------------------------------------------
// PKCE flow
// ---------------------------------------------------------------------------

describe('runAuthLogin :: PKCE happy path', () => {
  it('exchanges the auth code and persists datahub creds', async () => {
    // Mock fetch — only /auth/exchange should be hit during PKCE.
    const mockFetch = vi
      .fn()
      .mockImplementation(async (url: string, _init?: RequestInit) => {
        if (!url.endsWith('/auth/exchange')) {
          throw new Error(`unexpected fetch: ${url}`);
        }
        return jsonResponse(200, validExchangeBody());
      });
    vi.stubGlobal('fetch', mockFetch);

    // Browser-open replacement: parse the login URL, simulate the
    // browser hitting the localhost callback with code+state.
    const openedUrls: string[] = [];
    const openBrowser = async (url: string) => {
      openedUrls.push(url);
      const parsed = new URL(url);
      const redirectUri = parsed.searchParams.get('redirect_uri');
      const state = parsed.searchParams.get('state');
      if (!redirectUri || !state) throw new Error('login URL missing params');
      setTimeout(
        () => hitLocalhostCallback(redirectUri, { code: 'test-auth-code', state }),
        20,
      );
    };

    const result = await runAuthLogin({
      personLabel: 'alice@acmeco.com',
      mode: 'pkce',
      apiBase: 'https://mcp.test',
      dataDirOverride: testDir,
      postLoginDiscovery: false,
      openBrowser,
    });

    expect(result.ok).toBe(true);
    expect(result.mode).toBe('pkce');
    expect(result.email).toBe('amazon+clients@example.com');
    // An opaque token has no actor; the typed hint is ignored (mx-ops#650), so the login email is stored.
    expect(result.personLabel).toBe('amazon+clients@example.com');
    expect(result.userId).toBe('3');
    expect(result.durationMs).toBeGreaterThanOrEqual(0);

    // /auth/exchange called once with the verifier + code
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [exchangeUrl, exchangeInit] = mockFetch.mock.calls[0];
    expect(exchangeUrl).toBe('https://mcp.test/auth/exchange');
    const body = JSON.parse(exchangeInit.body as string);
    expect(body.auth_code).toBe('test-auth-code');
    expect(body.code_verifier).toMatch(/^[A-Za-z0-9_-]+$/); // base64url

    // Login URL had the expected params
    expect(openedUrls).toHaveLength(1);
    const parsed = new URL(openedUrls[0]);
    expect(parsed.searchParams.get('client_id')).toBe('mx-claude-plugin');
    expect(parsed.searchParams.has('actor')).toBe(false);
    expect(parsed.searchParams.get('challenge')).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(parsed.searchParams.get('state')).toMatch(/^[A-Za-z0-9_-]+$/);

    // Creds were persisted
    const { credentials } = await loadCredentials(testDir);
    expect(credentials?.datahub?.access_token).toBe('eyJtest.token');
    expect(credentials?.datahub?.person_label).toBe('amazon+clients@example.com');
    expect(credentials?.datahub?.api_base).toBe('https://mcp.test');
  });
});

describe('runAuthLogin :: PKCE failure modes', () => {
  it('rejects callback with state mismatch (CSRF defense)', async () => {
    vi.stubGlobal('fetch', vi.fn());

    const openBrowser = async (url: string) => {
      const redirectUri = new URL(url).searchParams.get('redirect_uri')!;
      // Hit callback with WRONG state
      setTimeout(
        () =>
          hitLocalhostCallback(redirectUri, {
            code: 'test-code',
            state: 'tampered-state',
          }),
        20,
      );
    };

    await expect(
      runAuthLogin({
        personLabel: 'alice@acmeco.com',
        mode: 'pkce',
        apiBase: 'https://mcp.test',
        dataDirOverride: testDir,
        postLoginDiscovery: false,
        openBrowser,
      }),
    ).rejects.toThrow(/state mismatch/i);
  });

  it('rejects callback with missing code', async () => {
    vi.stubGlobal('fetch', vi.fn());

    const openBrowser = async (url: string) => {
      const redirectUri = new URL(url).searchParams.get('redirect_uri')!;
      const state = new URL(url).searchParams.get('state')!;
      setTimeout(() => hitLocalhostCallback(redirectUri, { state }), 20);
    };

    await expect(
      runAuthLogin({
        personLabel: 'alice@acmeco.com',
        mode: 'pkce',
        apiBase: 'https://mcp.test',
        dataDirOverride: testDir,
        postLoginDiscovery: false,
        openBrowser,
      }),
    ).rejects.toThrow(/missing code or state/i);
  });

  it('surfaces a PkceBrowserOpenError when openBrowser throws (in pkce mode, no fallback)', async () => {
    vi.stubGlobal('fetch', vi.fn());

    const openBrowser = async () => {
      throw new Error('No browser found');
    };

    await expect(
      runAuthLogin({
        personLabel: 'alice@acmeco.com',
        mode: 'pkce',
        apiBase: 'https://mcp.test',
        dataDirOverride: testDir,
        postLoginDiscovery: false,
        openBrowser,
      }),
    ).rejects.toThrow(/Failed to open browser/);
  });

  it('throws on /auth/exchange 500', async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce(textResponse(500, 'internal error'));
    vi.stubGlobal('fetch', mockFetch);

    const openBrowser = async (url: string) => {
      const redirectUri = new URL(url).searchParams.get('redirect_uri')!;
      const state = new URL(url).searchParams.get('state')!;
      setTimeout(
        () => hitLocalhostCallback(redirectUri, { code: 'test-code', state }),
        20,
      );
    };

    await expect(
      runAuthLogin({
        personLabel: 'alice@acmeco.com',
        mode: 'pkce',
        apiBase: 'https://mcp.test',
        dataDirOverride: testDir,
        postLoginDiscovery: false,
        openBrowser,
      }),
    ).rejects.toThrow(/HTTP 500/);
  });
});

// ---------------------------------------------------------------------------
// Device-code flow
// ---------------------------------------------------------------------------

describe('runAuthLogin :: device-code happy path', () => {
  it('polls until approved, then persists datahub creds', async () => {
    // Note: the production poll interval is 3s. To keep the test fast,
    // approve on the FIRST poll rather than waiting for multiple
    // intervals. The "pending → approved" sequence is exercised
    // implicitly: device-code-init returns a 'pending' state at the
    // server, but our first poll call returns 'approved' (mocked).
    const mockFetch = vi
      .fn()
      .mockImplementation(async (url: string) => {
        if (url.endsWith('/auth/device/init')) {
          return jsonResponse(200, {
            ok: true,
            deviceCode: 'dev-code-1',
            loginUrl: 'https://mcp.test/login?device_code=dev-code-1',
            expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
          });
        }
        if (url.endsWith('/auth/device/poll')) {
          return jsonResponse(200, {
            ...validExchangeBody(),
            state: 'approved',
          });
        }
        throw new Error(`unexpected fetch: ${url}`);
      });
    vi.stubGlobal('fetch', mockFetch);

    const result = await runAuthLogin({
      personLabel: 'alice@acmeco.com',
      mode: 'device',
      apiBase: 'https://mcp.test',
      dataDirOverride: testDir,
      postLoginDiscovery: false,
    });

    expect(result.ok).toBe(true);
    expect(result.mode).toBe('device');
    expect(result.email).toBe('amazon+clients@example.com');

    const { credentials } = await loadCredentials(testDir);
    expect(credentials?.datahub?.access_token).toBe('eyJtest.token');
    expect(credentials?.datahub?.person_label).toBe('amazon+clients@example.com');
  }, 15_000);

  it('member sign-in: stores and reports the verified address from the token, not the typed hint', async () => {
    const seg = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const memberToken = `${seg({ alg: 'HS256' })}.${seg({
      sub: 'user-777',
      email: 'amazon+clients@example.com',
      actor: 'jordan.lee@acmeco.com',
      idv: 'member',
      org: 'org_42',
    })}.sig`;
    const mockFetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.endsWith('/auth/device/init')) {
        return jsonResponse(200, {
          ok: true,
          deviceCode: 'dev-code-1',
          loginUrl: 'https://mcp.test/login?device_code=dev-code-1',
          expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
        });
      }
      if (url.endsWith('/auth/device/poll')) {
        return jsonResponse(200, { ...validExchangeBody(), access_token: memberToken, state: 'approved' });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', mockFetch);

    const result = await runAuthLogin({
      personLabel: 'typed.hint@acmeco.com',
      mode: 'device',
      apiBase: 'https://mcp.test',
      dataDirOverride: testDir,
      postLoginDiscovery: false,
    });

    expect(result.personLabel).toBe('jordan.lee@acmeco.com');
    const { credentials } = await loadCredentials(testDir);
    expect(credentials?.datahub?.person_label).toBe('jordan.lee@acmeco.com');

    const identityEvents = (await readQueue(testDir)).filter((e) =>
      ['auth.login_completed', 'user.identified'].includes(e.event_name),
    );
    expect(identityEvents.map((e) => e.event_name).sort()).toEqual(['auth.login_completed', 'user.identified']);
    for (const ev of identityEvents) {
      expect(ev.person_label).toBe('jordan.lee@acmeco.com');
      expect(ev.email).toBe('amazon+clients@example.com');
      expect(ev.payload?.actor).toMatchObject({ kind: 'human', identity: 'member_sign_in', verified: true, org_id: 'org_42' });
      expect(ev.payload?.actor).not.toHaveProperty('overridden');
    }
  }, 15_000);

  it('stores the login email, never the typed label, when the token actor is not an email', async () => {
    const seg = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const oddToken = `${seg({ alg: 'HS256' })}.${seg({ sub: 'user-777', actor: 'not-an-email' })}.sig`;
    const mockFetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.endsWith('/auth/device/init')) {
        return jsonResponse(200, {
          ok: true,
          deviceCode: 'dev-code-1',
          loginUrl: 'https://mcp.test/login?device_code=dev-code-1',
          expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
        });
      }
      if (url.endsWith('/auth/device/poll')) {
        return jsonResponse(200, { ...validExchangeBody(), access_token: oddToken, state: 'approved' });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', mockFetch);

    await runAuthLogin({
      personLabel: 'alice@acmeco.com',
      mode: 'device',
      apiBase: 'https://mcp.test',
      dataDirOverride: testDir,
      postLoginDiscovery: false,
    });
    const { credentials } = await loadCredentials(testDir);
    expect(credentials?.datahub?.person_label).toBe('amazon+clients@example.com');
  }, 15_000);

  it('stores the login email when the actor looks like an email but fails the stored schema, so sign-in still succeeds', async () => {
    // Microsoft guest-style address: passes a loose @-check, fails z.email().
    const seg = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const guestToken = `${seg({ alg: 'HS256' })}.${seg({
      sub: 'user-777',
      email: 'amazon+clients@example.com',
      actor: 'x#EXT#@tenant.onmicrosoft.com',
      idv: 'member',
      org: 'org_42',
    })}.sig`;
    const mockFetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.endsWith('/auth/device/init')) {
        return jsonResponse(200, {
          ok: true,
          deviceCode: 'dev-code-1',
          loginUrl: 'https://mcp.test/login?device_code=dev-code-1',
          expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
        });
      }
      if (url.endsWith('/auth/device/poll')) {
        return jsonResponse(200, { ...validExchangeBody(), access_token: guestToken, state: 'approved' });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', mockFetch);

    const result = await runAuthLogin({
      personLabel: 'alice@acmeco.com',
      mode: 'device',
      apiBase: 'https://mcp.test',
      dataDirOverride: testDir,
      postLoginDiscovery: false,
    });
    expect(result.ok).toBe(true);
    const { credentials } = await loadCredentials(testDir);
    expect(credentials?.datahub?.person_label).toBe('amazon+clients@example.com');

    // The login events carry the stored label, which differs from the token
    // actor, so they are flagged and never counted as verified.
    const loginEvents = (await readQueue(testDir)).filter((e) => e.event_name === 'auth.login_completed');
    expect(loginEvents).toHaveLength(1);
    expect(loginEvents[0]!.payload?.actor).toMatchObject({ verified: false, overridden: ['person_label'] });
  }, 15_000);
});

describe('runAuthLogin :: gateway base from environment', () => {
  it('starts the device flow against MIXSHIFT_GATEWAY_BASE_URL when no apiBase is passed', async () => {
    const savedBase = process.env.MIXSHIFT_GATEWAY_BASE_URL;
    process.env.MIXSHIFT_GATEWAY_BASE_URL = 'https://gw.example.test/';
    const urls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async (url: string) => {
        urls.push(url);
        if (url.endsWith('/auth/device/init')) {
          return jsonResponse(200, {
            ok: true,
            deviceCode: 'dev-code-1',
            loginUrl: 'https://gw.example.test/login?device_code=dev-code-1',
            expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
          });
        }
        if (url.endsWith('/auth/device/poll')) {
          return jsonResponse(200, { ...validExchangeBody(), state: 'approved' });
        }
        throw new Error(`unexpected fetch: ${url}`);
      }),
    );
    try {
      const result = await runAuthLogin({
        personLabel: 'alice@acmeco.com',
        mode: 'device',
        dataDirOverride: testDir,
        postLoginDiscovery: false,
      });
      expect(result.ok).toBe(true);
      expect(urls.length).toBeGreaterThan(0);
      for (const u of urls) expect(u.startsWith('https://gw.example.test/auth/')).toBe(true);
      const { credentials } = await loadCredentials(testDir);
      expect(credentials?.datahub?.api_base).toBe('https://gw.example.test');
    } finally {
      if (savedBase === undefined) delete process.env.MIXSHIFT_GATEWAY_BASE_URL;
      else process.env.MIXSHIFT_GATEWAY_BASE_URL = savedBase;
    }
  }, 15_000);
});

describe('runAuthLogin :: device-code failure modes', () => {
  it('throws when /auth/device/init returns 500', async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce(textResponse(500, 'down'));
    vi.stubGlobal('fetch', mockFetch);

    await expect(
      runAuthLogin({
        personLabel: 'alice@acmeco.com',
        mode: 'device',
        apiBase: 'https://mcp.test',
        dataDirOverride: testDir,
        postLoginDiscovery: false,
      }),
    ).rejects.toThrow(/device\/init.*HTTP 500/);
  });

  it('throws when /auth/device/poll returns an error envelope', async () => {
    const mockFetch = vi
      .fn()
      .mockImplementation(async (url: string) => {
        if (url.endsWith('/auth/device/init')) {
          return jsonResponse(200, {
            ok: true,
            deviceCode: 'dev-code-1',
            loginUrl: 'https://mcp.test/login',
            expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
          });
        }
        if (url.endsWith('/auth/device/poll')) {
          return jsonResponse(401, {
            ok: false,
            error: 'device_code_unknown_or_expired',
          });
        }
        throw new Error(`unexpected fetch: ${url}`);
      });
    vi.stubGlobal('fetch', mockFetch);

    await expect(
      runAuthLogin({
        personLabel: 'alice@acmeco.com',
        mode: 'device',
        apiBase: 'https://mcp.test',
        dataDirOverride: testDir,
        postLoginDiscovery: false,
      }),
    ).rejects.toThrow(/Device-code poll failed.*device_code_unknown_or_expired/);
  }, 10_000);
});

// ---------------------------------------------------------------------------
// Auto mode fallback
// ---------------------------------------------------------------------------

describe('runAuthLogin :: auto mode', () => {
  it('falls back to device-code when PKCE browser-open fails', async () => {
    const mockFetch = vi
      .fn()
      .mockImplementation(async (url: string) => {
        if (url.endsWith('/auth/device/init')) {
          return jsonResponse(200, {
            ok: true,
            deviceCode: 'dev-code-1',
            loginUrl: 'https://mcp.test/login',
            expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
          });
        }
        if (url.endsWith('/auth/device/poll')) {
          return jsonResponse(200, {
            ...validExchangeBody(),
            state: 'approved',
          });
        }
        throw new Error(`unexpected fetch: ${url}`);
      });
    vi.stubGlobal('fetch', mockFetch);

    const openBrowser = async () => {
      throw new Error('No display');
    };

    const result = await runAuthLogin({
      personLabel: 'alice@acmeco.com',
      mode: 'auto',
      detectRemote: LOCAL,
      apiBase: 'https://mcp.test',
      dataDirOverride: testDir,
      postLoginDiscovery: false,
      openBrowser,
    });

    expect(result.mode).toBe('device');
    expect(result.email).toBe('amazon+clients@example.com');
  }, 10_000);

  it('respects --no-fallback: PKCE failure does NOT fall back', async () => {
    vi.stubGlobal('fetch', vi.fn());

    const openBrowser = async () => {
      throw new Error('No display');
    };

    await expect(
      runAuthLogin({
        personLabel: 'alice@acmeco.com',
        mode: 'auto',
      detectRemote: LOCAL,
        noFallback: true,
        apiBase: 'https://mcp.test',
        dataDirOverride: testDir,
        postLoginDiscovery: false,
        openBrowser,
      }),
    ).rejects.toThrow(/Failed to open browser/);
  });

  it('uses PKCE when browser open succeeds (no fallback to device)', async () => {
    const mockFetch = vi
      .fn()
      .mockImplementation(async (url: string) => {
        if (url.endsWith('/auth/exchange')) {
          return jsonResponse(200, validExchangeBody());
        }
        throw new Error(`unexpected fetch: ${url}`);
      });
    vi.stubGlobal('fetch', mockFetch);

    const openBrowser = async (url: string) => {
      const redirectUri = new URL(url).searchParams.get('redirect_uri')!;
      const state = new URL(url).searchParams.get('state')!;
      setTimeout(
        () => hitLocalhostCallback(redirectUri, { code: 'test-code', state }),
        20,
      );
    };

    const result = await runAuthLogin({
      personLabel: 'alice@acmeco.com',
      mode: 'auto',
      detectRemote: LOCAL,
      apiBase: 'https://mcp.test',
      dataDirOverride: testDir,
      postLoginDiscovery: false,
      openBrowser,
    });

    expect(result.mode).toBe('pkce');
    // /auth/device/init NEVER called
    const deviceCalls = mockFetch.mock.calls.filter(([u]) =>
      String(u).includes('/auth/device'),
    );
    expect(deviceCalls).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// mx-ops#508: remote sessions, the bounded browser wait, superseded codes
// ---------------------------------------------------------------------------

describe('runAuthLogin :: auto mode in a remote session (mx-ops#508)', () => {
  it('goes straight to device-code, never opens a browser, and says so in one line', async () => {
    const mockFetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.endsWith('/auth/device/init')) {
        return jsonResponse(200, {
          ok: true,
          deviceCode: 'ABCD-EFGH',
          loginUrl: 'https://mcp.test/login?device_code=ABCD-EFGH',
          expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
        });
      }
      if (url.endsWith('/auth/device/poll')) {
        return jsonResponse(200, { ...validExchangeBody(), state: 'approved' });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', mockFetch);
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const openBrowser = vi.fn(async () => {});

    const result = await runAuthLogin({
      personLabel: 'alice@acmeco.com',
      mode: 'auto',
      apiBase: 'https://mcp.test',
      dataDirOverride: testDir,
      postLoginDiscovery: false,
      openBrowser,
      detectRemote: () => ({
        remote: true,
        signal: 'claude_code_remote',
        reason: 'a cloud Claude Code session (for example Claude Code on the web)',
      }),
    });

    expect(result.mode).toBe('device');
    expect(openBrowser).not.toHaveBeenCalled();
    const notice = stderr.mock.calls.map((c) => String(c[0])).join('');
    expect(notice).toContain(
      'This looks like a cloud Claude Code session (for example Claude Code on the web), where your browser cannot reach this machine, so sign-in uses a link and a code instead of opening a browser here.',
    );
    const queue = await readQueue(testDir);
    const completed = queue.find((e) => e.event_name === 'auth.login_completed');
    expect(completed?.payload).toMatchObject({ mode: 'device', remote_session: 'claude_code_remote' });
  }, 15_000);

  it('--no-fallback keeps auto as hard PKCE even in a remote session', async () => {
    vi.stubGlobal('fetch', vi.fn());
    const detectRemote = vi.fn(() => ({ remote: true, signal: 'ssh' as const, reason: 'an SSH session' }));

    await expect(
      runAuthLogin({
        personLabel: 'alice@acmeco.com',
        mode: 'auto',
        noFallback: true,
        apiBase: 'https://mcp.test',
        dataDirOverride: testDir,
        postLoginDiscovery: false,
        openBrowser: async () => {
          throw new Error('No display');
        },
        detectRemote,
      }),
    ).rejects.toThrow(/Failed to open browser/);
    expect(detectRemote).not.toHaveBeenCalled();
  });
});

describe('runAuthLogin :: deviceHandoff stops after device-init (mx-ops#96)', () => {
  function stubDeviceService(initBodies: unknown[] = []): ReturnType<typeof vi.fn> {
    const mockFetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/auth/device/init')) {
        initBodies.push(JSON.parse(String(init?.body ?? '{}')));
        return jsonResponse(200, {
          ok: true,
          deviceCode: 'ABCD-EFGH',
          loginUrl: 'https://mcp.test/login?device_code=ABCD-EFGH',
          expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
        });
      }
      if (url.endsWith('/auth/device/poll')) {
        return jsonResponse(200, { ...validExchangeBody(), state: 'approved' });
      }
      if (url.endsWith('/auth/exchange')) {
        return jsonResponse(200, validExchangeBody());
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', mockFetch);
    return mockFetch;
  }
  const polls = (f: ReturnType<typeof vi.fn>) =>
    f.mock.calls.filter(([u]) => String(u).endsWith('/auth/device/poll')).length;

  it('auto fallback after the browser fails to open hands off instead of polling', async () => {
    const mockFetch = stubDeviceService();
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);

    const result = await runAuthLogin({
      mode: 'auto',
      detectRemote: LOCAL,
      apiBase: 'https://mcp.test',
      dataDirOverride: testDir,
      postLoginDiscovery: false,
      openBrowser: async () => {
        throw new Error('No display');
      },
      deviceHandoff: true,
    });

    expect(result.mode).toBe('device_handoff');
    if (result.mode !== 'device_handoff') throw new Error('unreachable');
    expect(result.init.device_code).toBe('ABCD-EFGH');
    expect(result.init.login_url).toBe('https://mcp.test/login?device_code=ABCD-EFGH');
    expect(result.next_step).toContain(
      'mixshift auth device-poll ABCD-EFGH --api-base https://mcp.test',
    );
    expect(polls(mockFetch)).toBe(0);
    const { credentials } = await loadCredentials(testDir);
    expect(credentials?.datahub).toBeUndefined();
    const queue = await readQueue(testDir);
    expect(queue.find((e) => e.event_name === 'auth.login_completed')).toBeUndefined();
  });

  it('a person label given to the handoff is ignored (mx-ops#650): not sent, not in init or next_step', async () => {
    const initBodies: unknown[] = [];
    stubDeviceService(initBodies);

    const result = await runAuthLogin({
      personLabel: 'alice@acmeco.com',
      mode: 'device',
      apiBase: 'https://mcp.test',
      dataDirOverride: testDir,
      postLoginDiscovery: false,
      deviceHandoff: true,
    });

    if (result.mode !== 'device_handoff') throw new Error('expected a handoff');
    expect(result.init).not.toHaveProperty('person_label');
    expect(result.next_step).not.toContain('--person-label');
    expect(result.next_step).not.toContain('alice@acmeco.com');
    expect(JSON.stringify(initBodies)).not.toContain('alice@acmeco.com');
  });

  it('--mode device hands off; the code goes into the ledger like auth device-init', async () => {
    let issued = 0;
    const mockFetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.endsWith('/auth/device/init')) {
        issued += 1;
        return jsonResponse(200, {
          ok: true,
          deviceCode: `CODE-000${issued}`,
          loginUrl: `https://mcp.test/login?device_code=CODE-000${issued}`,
          expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
        });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', mockFetch);

    const first = await runAuthLogin({
      mode: 'device',
      apiBase: 'https://mcp.test',
      dataDirOverride: testDir,
      postLoginDiscovery: false,
      deviceHandoff: true,
    });
    expect(first.mode).toBe('device_handoff');
    expect(polls(mockFetch)).toBe(0);

    // A second sign-in replaces the waiting code and says so, as device-init does.
    const second = await runAuthLogin({
      mode: 'device',
      apiBase: 'https://mcp.test',
      dataDirOverride: testDir,
      postLoginDiscovery: false,
      deviceHandoff: true,
    });
    if (second.mode !== 'device_handoff') throw new Error('expected a handoff');
    expect(second.init.device_code).toBe('CODE-0002');
    expect(second.init.superseded_earlier_code).toBe(true);
    expect(second.init.notice).toBeTruthy();
  });

  it('PKCE is unaffected by deviceHandoff', async () => {
    const mockFetch = stubDeviceService();
    const openBrowser = async (url: string) => {
      const redirectUri = new URL(url).searchParams.get('redirect_uri')!;
      const state = new URL(url).searchParams.get('state')!;
      setTimeout(() => hitLocalhostCallback(redirectUri, { code: 'test-code', state }), 20);
    };
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    const result = await runAuthLogin({
      mode: 'auto',
      detectRemote: LOCAL,
      apiBase: 'https://mcp.test',
      dataDirOverride: testDir,
      postLoginDiscovery: false,
      openBrowser,
      deviceHandoff: true,
    });

    expect(result.mode).toBe('pkce');
    expect(mockFetch.mock.calls.filter(([u]) => String(u).includes('/auth/device'))).toHaveLength(0);
  });

  it('without deviceHandoff a remote session still polls in the process', async () => {
    const mockFetch = stubDeviceService();
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    const result = await runAuthLogin({
      mode: 'auto',
      apiBase: 'https://mcp.test',
      dataDirOverride: testDir,
      postLoginDiscovery: false,
      detectRemote: () => ({ remote: true, signal: 'ssh', reason: 'an SSH session' }),
      deviceHandoff: false,
    });

    expect(result.mode).toBe('device');
    expect(polls(mockFetch)).toBeGreaterThanOrEqual(1);
  }, 15_000);

  it('the device-code timeout names the two-phase path, not `mixshift auth login`', () => {
    const msg = deviceLoginTimeoutMessage(10 * 60 * 1000);
    expect(msg).toContain('timed out after 10 minutes');
    expect(msg).toContain('mixshift auth device-init');
    expect(msg).not.toContain('--person-label');
    expect(msg).toContain('mixshift auth device-poll <device_code>');
    expect(msg).toContain("say 'sign in to MixShift'");
    expect(msg).not.toContain('mixshift auth login');
  });
});

describe('runAuthLogin :: the browser wait is bounded (mx-ops#508)', () => {
  it('stops waiting when the callback never arrives and points at code sign-in', async () => {
    vi.stubGlobal('fetch', vi.fn());
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    const err = await runAuthLogin({
      personLabel: 'alice@acmeco.com',
      mode: 'pkce',
      apiBase: 'https://mcp.test',
      dataDirOverride: testDir,
      postLoginDiscovery: false,
      openBrowser: async () => {}, // the browser "opens" but never calls back
      pkceCallbackTimeoutMs: 150,
    }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(PkceCallbackTimeoutError);
    expect((err as Error).message).toBe(
      'Browser sign-in did not finish within 1 second, so it stopped waiting. If your browser cannot reach this machine (for example in a remote or cloud session), sign in with a code instead: say "sign in to MixShift" in chat (you get a link and a code to enter), or run `mixshift auth login --mode device`. If you were still signing in, run it again.',
    );
  });

  it('auto mode (not remote) times out the same way instead of hanging', async () => {
    vi.stubGlobal('fetch', vi.fn());
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    await expect(
      runAuthLogin({
        personLabel: 'alice@acmeco.com',
        mode: 'auto',
        apiBase: 'https://mcp.test',
        dataDirOverride: testDir,
        postLoginDiscovery: false,
        openBrowser: async () => {},
        detectRemote: LOCAL,
        pkceCallbackTimeoutMs: 150,
      }),
    ).rejects.toBeInstanceOf(PkceCallbackTimeoutError);
  });

  it('defaults to a 5-minute wait, named in the message', () => {
    expect(PKCE_CALLBACK_TIMEOUT_MS).toBe(5 * 60 * 1000);
    expect(browserSignInTimeoutMessage(PKCE_CALLBACK_TIMEOUT_MS)).toMatch(
      /^Browser sign-in did not finish within 5 minutes, so it stopped waiting\..*If you were still signing in, run it again\.$/,
    );
  });
});

describe('device-init / device-poll :: superseded codes (mx-ops#508)', () => {
  /** A fake sign-in service: issues the codes in order; poll answers from `states` (absent = 410). */
  function fakeService(codes: string[], states: Record<string, 'pending' | 'approved'>, expiresInMs = 10 * 60_000) {
    let next = 0;
    const fetchMock = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/auth/device/init')) {
        const code = codes[next++]!;
        return jsonResponse(200, {
          ok: true,
          deviceCode: code,
          loginUrl: `https://mcp.test/login?device_code=${code}`,
          expiresAt: new Date(Date.now() + expiresInMs).toISOString(),
        });
      }
      if (url.endsWith('/auth/device/poll')) {
        const code = JSON.parse(String(init?.body)).device_code as string;
        const state = states[code];
        if (state === 'approved') return jsonResponse(200, { ...validExchangeBody(), state: 'approved' });
        if (state === 'pending') return jsonResponse(200, { ok: true, state: 'pending' });
        return jsonResponse(410, { ok: false, error: 'device_code_unknown_or_expired' });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  const init = () =>
    initDeviceFlow({ personLabel: 'alice@acmeco.com', apiBase: 'https://mcp.test', dataDirOverride: testDir });
  const poll = (deviceCode: string) =>
    pollDeviceFlow({
      deviceCode,
      personLabel: 'alice@acmeco.com',
      apiBase: 'https://mcp.test',
      dataDirOverride: testDir,
      maxWaitMs: 1_000,
      pollIntervalMs: 10,
      postLoginDiscovery: false,
    });

  it('the first device-init carries no notice', async () => {
    fakeService(['AAAA-1111'], {});
    const first = await init();
    expect(first.device_code).toBe('AAAA-1111');
    expect(first.superseded_earlier_code).toBeUndefined();
    expect(first.notice).toBeUndefined();
  });

  it('device-init over a pending code says it replaced the earlier one (without calling it dead)', async () => {
    fakeService(['AAAA-1111', 'BBBB-2222'], {});
    await init();
    const second = await init();
    expect(second.device_code).toBe('BBBB-2222');
    expect(second.superseded_earlier_code).toBe(true);
    expect(second.notice).toBe(
      'This is a new sign-in link and code; it replaces the earlier one from this machine. Use the new link. If you already finished signing in on the earlier one, say so.',
    );
  });

  it('device-init after the earlier code expired gives no notice (it was dead anyway)', async () => {
    fakeService(['AAAA-1111', 'BBBB-2222'], {}, -1_000);
    await init();
    const second = await init();
    expect(second.notice).toBeUndefined();
  });

  it('poll answers superseded for the replaced code, whether the service lost it or still has it pending', async () => {
    fakeService(['AAAA-1111', 'BBBB-2222'], { 'BBBB-2222': 'pending' });
    await init();
    await init();

    const gone = await poll('AAAA-1111'); // service: 410
    expect(gone.state).toBe('superseded');
    expect(gone.error).toBe('device_code_superseded');
    expect(gone.message).toMatch(/^This sign-in code was replaced by a newer one when device-init ran again at /);

    fakeService([], { 'AAAA-1111': 'pending' });
    const pending = await poll('AAAA-1111');
    expect(pending.state).toBe('superseded');
  });

  it('poll answers expired (not superseded) for a code that simply timed out', async () => {
    fakeService(['AAAA-1111'], {});
    await init();
    const r = await poll('AAAA-1111'); // the current code, gone from the service
    expect(r.state).toBe('expired');
    expect(r.error).toBe('device_code_unknown_or_expired');
    expect(r.message).toBe(
      'This sign-in code has expired (codes last 10 minutes) or the sign-in service no longer has it. Run device-init again and give the person the new link and code.',
    );
  });

  describe('refusals from the poll (gateway v0.3.21)', () => {
    const NOT_A_MEMBER =
      "This team login can't finish sign-in on its own. Sign in with your own work account, or ask MixShift to add you to your organization.";

    function pollWith(answers: Array<() => Response>) {
      let i = 0;
      const fetchMock = vi.fn().mockImplementation(async (url: string) => {
        if (url.endsWith('/auth/device/poll')) return answers[Math.min(i++, answers.length - 1)]!();
        throw new Error(`unexpected fetch: ${url}`);
      });
      vi.stubGlobal('fetch', fetchMock);
      return fetchMock;
    }

    it('not_a_member stops polling and carries the service message, not the expired-code text', async () => {
      const fetchMock = pollWith([
        () => jsonResponse(401, { ok: false, error: 'not_a_member', reason: 'not_a_member', message: NOT_A_MEMBER }),
      ]);
      const r = await poll('AAAA-1111');
      expect(r.state).toBe('not_a_member');
      expect(r.error).toBe('not_a_member');
      expect(r.message).toBe(NOT_A_MEMBER);
      expect(r.message).not.toMatch(/expired/);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    const unavailable503 = () =>
      new Response(JSON.stringify({ ok: false, error: 'sign_in_unavailable', reason: 'org_unreadable', message: 'try again' }), {
        status: 503,
        headers: { 'content-type': 'application/json', 'retry-after': '30' },
      });

    it('sign_in_unavailable is final: the code is already used up, so it stops at once and does not wait', async () => {
      const fetchMock = pollWith([unavailable503, () => jsonResponse(410, { ok: false, error: 'device_code_unknown_or_expired' })]);
      const t0 = Date.now();
      const r = await poll('AAAA-1111');
      expect(Date.now() - t0).toBeLessThan(500);
      expect(r.state).toBe('unavailable');
      expect(r.error).toBe('sign_in_unavailable');
      expect(r.message).toBe('Sign-in is briefly unavailable and nothing was signed in. Try again in a minute.');
      expect(r.message).not.toMatch(/expired|device-init/);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('an actual expiry is unchanged', async () => {
      pollWith([() => jsonResponse(410, { ok: false, error: 'device_code_unknown_or_expired' })]);
      const r = await poll('AAAA-1111');
      expect(r.state).toBe('expired');
      expect(r.message).toMatch(/has expired/);
    });

    it('the terminal flow stops at once on sign_in_unavailable with the unavailable message', async () => {
      const fetchMock = vi.fn().mockImplementation(async (url: string) => {
        if (url.endsWith('/auth/device/init')) {
          return jsonResponse(200, {
            ok: true,
            deviceCode: 'dev-code-1',
            loginUrl: 'https://mcp.test/login',
            expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
          });
        }
        return unavailable503();
      });
      vi.stubGlobal('fetch', fetchMock);
      await expect(
        runAuthLogin({ personLabel: 'a@b.test', mode: 'device', apiBase: 'https://mcp.test', dataDirOverride: testDir, postLoginDiscovery: false }),
      ).rejects.toThrow('Sign-in is briefly unavailable and nothing was signed in. Try again in a minute.');
      expect(fetchMock.mock.calls.filter((c) => String(c[0]).endsWith('/auth/device/poll'))).toHaveLength(1);
    }, 10_000);

    it('the terminal flow prints the not_a_member message as its error', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockImplementation(async (url: string) => {
          if (url.endsWith('/auth/device/init')) {
            return jsonResponse(200, {
              ok: true,
              deviceCode: 'dev-code-1',
              loginUrl: 'https://mcp.test/login',
              expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
            });
          }
          return jsonResponse(401, { ok: false, error: 'not_a_member', message: NOT_A_MEMBER });
        }),
      );
      await expect(
        runAuthLogin({ personLabel: 'a@b.test', mode: 'device', apiBase: 'https://mcp.test', dataDirOverride: testDir, postLoginDiscovery: false }),
      ).rejects.toThrow(NOT_A_MEMBER);
    }, 10_000);
  });

  it('a replaced code the person already approved is still collected, and the next init has nothing to replace', async () => {
    fakeService(['AAAA-1111', 'BBBB-2222', 'CCCC-3333'], { 'AAAA-1111': 'approved' });
    await init();
    await init();
    const r = await poll('AAAA-1111');
    expect(r.state).toBe('approved');
    const { credentials } = await loadCredentials(testDir);
    expect(credentials?.datahub?.access_token).toBe('eyJtest.token');

    const third = await init();
    expect(third.notice).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function validExchangeBody() {
  return {
    ok: true,
    access_token: 'eyJtest.token',
    refresh_token: 'r'.repeat(48),
    expires_at: new Date(Date.now() + 24 * 60 * 60_000).toISOString(),
    refresh_expires_at: new Date(Date.now() + 30 * 24 * 60 * 60_000).toISOString(),
    user_id: '3',
    email: 'amazon+clients@example.com',
    client_id: 'mx-claude-plugin',
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function textResponse(status: number, body: string): Response {
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/plain' },
  });
}
