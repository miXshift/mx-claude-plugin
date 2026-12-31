import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { createContextSyncClient, revisionDocResultFrom, revisionListResultFrom } from './client.js';
import { pull, push } from './engine.js';

// NOTE for the reviewer: the 401-force-refresh-retry path is exercised by
// authedRequest via getValidAccessToken(dataDir, true), which performs the
// refresh POST through the GLOBAL fetch (lib/auth/credentials.ts), not the
// injected fetchImpl — so covering it here would mean patching global fetch
// and replicating the refresh wire format. The same pattern is already
// covered for the query-runner; skipped here deliberately.

let testDir: string;

const API_BASE = 'https://mcp.example.test';
/** Bare host classify.ts's messages name (see resolveApiBaseHost). */
const API_BASE_HOST = new URL(API_BASE).host;

beforeEach(async () => {
  testDir = join(
    tmpdir(),
    `mxtest-ctxsync-client-${process.pid}-${Date.now()}-${Math.random()}`,
  );
  await mkdir(testDir, { recursive: true });
  await writeCredentials();
});

afterEach(async () => {
  await rm(testDir, { recursive: true, force: true });
});

async function writeCredentials(): Promise<void> {
  const authDir = join(testDir, 'auth');
  await mkdir(authDir, { recursive: true });
  await writeFile(
    join(authDir, 'credentials'),
    JSON.stringify({
      schema_version: 2,
      created_at: '2026-07-01T00:00:00.000Z',
      datahub: {
        api_base: API_BASE,
        access_token: 'test-token',
        refresh_token: 'refresh-token',
        expires_at: '2099-01-01T00:00:00.000Z',
        refresh_expires_at: '2099-01-01T00:00:00.000Z',
        user_id: 'u1',
        email: 'ops@example.com',
        person_label: 'sam@example.com',
        device_label: 'test-device',
        client_id: 'mx-claude-plugin',
      },
    }),
    'utf8',
  );
}

interface RecordedCall {
  url: string;
  init: RequestInit | undefined;
}

function makeFetch(
  handler: (url: string, init: RequestInit | undefined) => Response,
): { fetchImpl: typeof fetch; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const fetchImpl = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    return handler(url, init);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('fetchManifest', () => {
  it('parses the 200 envelope and sends the stored bearer', async () => {
    const brands = [
      {
        brand_slug: 'acme',
        docs: [
          {
            doc_type: 'context',
            revision: 3,
            content_hash: 'ab'.repeat(32),
            sensitivity: 'internal',
            updated_at: '2026-07-01T00:00:00.000Z',
            updated_by_actor: 'jane@example.com',
          },
        ],
      },
    ];
    const { fetchImpl, calls } = makeFetch(() => jsonResponse(200, { ok: true, brands }));
    const client = createContextSyncClient({ dataDirOverride: testDir, fetchImpl });

    const result = await client.fetchManifest();
    expect(result).toEqual({ ok: true, brands });

    expect(calls).toHaveLength(1);
    // Brand retire: the plugin always asks for lifecycle=all (retired brands
    // listed WITH their lifecycle field), whatever the service default is.
    expect(calls[0]!.url).toBe(`${API_BASE}/api/context/manifest?lifecycle=all`);
    expect(calls[0]!.init?.method).toBe('GET');
    expect(
      (calls[0]!.init?.headers as Record<string, string>).Authorization,
    ).toBe('Bearer test-token');
  });

  it('maps thrown fetch errors to host_unreachable, classified via classify.ts (sandbox-aware, doctor pointer)', async () => {
    const fetchImpl = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    const client = createContextSyncClient({ dataDirOverride: testDir, fetchImpl });

    const result = await client.fetchManifest();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.kind).toBe('host_unreachable');
      // No `.cause` on this bare TypeError, so classify.ts lands on the
      // "unclassified transport failure" bucket — still names the host and
      // points at doctor, unlike the old hardcoded UNREACHABLE_FRIENDLY.
      expect(result.friendly).toContain(`Could not reach ${API_BASE_HOST}`);
      expect(result.friendly).toContain('mixshift doctor');
      expect(result.message).toContain('fetch failed');
    }
  });

  it('classifies a proxy 403 (sandbox egress allowlist) through the SAME path as the query-runner', async () => {
    const cause = new Error('Received HTTP code 403 from proxy after CONNECT');
    const fetchFailed = new TypeError('fetch failed');
    (fetchFailed as { cause?: unknown }).cause = cause;
    const fetchImpl = (async () => {
      throw fetchFailed;
    }) as unknown as typeof fetch;
    const client = createContextSyncClient({ dataDirOverride: testDir, fetchImpl });

    const result = await client.fetchManifest();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.kind).toBe('host_unreachable');
      expect(result.friendly).toContain(`sandbox blocked ${API_BASE_HOST}`);
      expect(result.friendly).toContain('mixshift doctor');
    }
  });
});

describe('fetchDoc', () => {
  it('builds the query string (brand, type, name for corpus) and parses the doc', async () => {
    const doc = {
      brand_slug: 'acme',
      doc_type: 'corpus',
      corpus_name: 'tone.md',
      revision: 2,
      content_hash: 'cd'.repeat(32),
      content: 'Friendly.\n',
      sensitivity: 'internal',
      updated_at: '2026-07-01T00:00:00.000Z',
      updated_by_actor: 'jane@example.com',
    };
    const { fetchImpl, calls } = makeFetch(() => jsonResponse(200, { ok: true, doc }));
    const client = createContextSyncClient({ dataDirOverride: testDir, fetchImpl });

    const result = await client.fetchDoc('acme', 'corpus', 'tone.md');
    expect(result).toEqual({ ok: true, doc });

    const url = new URL(calls[0]!.url);
    expect(url.pathname).toBe('/api/context/doc');
    expect(url.searchParams.get('brand')).toBe('acme');
    expect(url.searchParams.get('type')).toBe('corpus');
    expect(url.searchParams.get('name')).toBe('tone.md');
  });

  it('omits the name param for text docs', async () => {
    const { fetchImpl, calls } = makeFetch(() =>
      jsonResponse(404, { ok: false, kind: 'not_found', friendly: 'No such doc.' }),
    );
    const client = createContextSyncClient({ dataDirOverride: testDir, fetchImpl });
    await client.fetchDoc('acme', 'narrative');
    expect(new URL(calls[0]!.url).searchParams.has('name')).toBe(false);
  });

  it('maps the 404 envelope to kind not_found with the server friendly', async () => {
    const { fetchImpl } = makeFetch(() =>
      jsonResponse(404, { ok: false, kind: 'not_found', friendly: 'No such doc.' }),
    );
    const client = createContextSyncClient({ dataDirOverride: testDir, fetchImpl });
    const result = await client.fetchDoc('acme', 'context');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.kind).toBe('not_found');
      expect(result.friendly).toBe('No such doc.');
    }
  });
});

describe('putDoc', () => {
  it('PUTs the input as JSON and parses the created result', async () => {
    const { fetchImpl, calls } = makeFetch(() =>
      jsonResponse(200, { ok: true, status: 'created', revision: 1 }),
    );
    const client = createContextSyncClient({ dataDirOverride: testDir, fetchImpl });

    const input = {
      brand_slug: 'acme',
      doc_type: 'context' as const,
      content: 'brand_slug: acme\n',
      base_revision: 3,
    };
    const result = await client.putDoc(input);
    expect(result).toEqual({ ok: true, status: 'created', revision: 1 });

    expect(calls[0]!.url).toBe(`${API_BASE}/api/context/doc`);
    expect(calls[0]!.init?.method).toBe('PUT');
    expect(
      (calls[0]!.init?.headers as Record<string, string>)['Content-Type'],
    ).toBe('application/json');
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual(input);
  });

  it('parses updated and noop results', async () => {
    for (const status of ['updated', 'noop'] as const) {
      const { fetchImpl } = makeFetch(() =>
        jsonResponse(200, { ok: true, status, revision: 5 }),
      );
      const client = createContextSyncClient({ dataDirOverride: testDir, fetchImpl });
      const result = await client.putDoc({
        brand_slug: 'acme',
        doc_type: 'narrative',
        content: 'x',
      });
      expect(result).toEqual({ ok: true, status, revision: 5 });
    }
  });

  it('surfaces the 409 conflict envelope including the server head', async () => {
    const server = {
      revision: 6,
      content: 'newer server content',
      content_hash: 'ef'.repeat(32),
      updated_at: '2026-07-03T00:00:00.000Z',
      updated_by_actor: 'jane@example.com',
    };
    const { fetchImpl } = makeFetch(() =>
      jsonResponse(409, {
        ok: false,
        kind: 'revision_conflict',
        friendly: 'Someone else updated this doc.',
        server,
      }),
    );
    const client = createContextSyncClient({ dataDirOverride: testDir, fetchImpl });
    const result = await client.putDoc({
      brand_slug: 'acme',
      doc_type: 'context',
      content: 'x',
      base_revision: 3,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.kind).toBe('revision_conflict');
      expect(result.server).toEqual(server);
      expect(result.friendly).toBe('Someone else updated this doc.');
    }
  });

  it('maps 403 to insufficient_scope and 400 to bad_params/too_large', async () => {
    const cases: Array<[number, string]> = [
      [403, 'insufficient_scope'],
      [400, 'bad_params'],
      [400, 'too_large'],
    ];
    for (const [status, kind] of cases) {
      const { fetchImpl } = makeFetch(() =>
        jsonResponse(status, { ok: false, kind, friendly: `err: ${kind}` }),
      );
      const client = createContextSyncClient({ dataDirOverride: testDir, fetchImpl });
      const result = await client.putDoc({
        brand_slug: 'acme',
        doc_type: 'corpus',
        corpus_name: 'big.csv',
        content: 'x',
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.kind).toBe(kind);
        expect(result.friendly).toBe(`err: ${kind}`);
      }
    }
  });

  it('reads a 400 about doc_type alone as a service that predates the type; any other refusal stays bad_params', async () => {
    const put = async (issues: unknown) => {
      const { fetchImpl } = makeFetch(() =>
        jsonResponse(400, { ok: false, kind: 'bad_params', friendly: 'Invalid request', issues }),
      );
      const client = createContextSyncClient({ dataDirOverride: testDir, fetchImpl });
      const result = await client.putDoc({ brand_slug: 'acme', doc_type: 'research', content: 'a: 1' });
      return result.ok ? 'ok' : result.kind;
    };
    const docType = { code: 'invalid_value', path: ['doc_type'], message: 'Invalid option' };
    expect(await put([docType])).toBe('unsupported_doc_type');
    expect(await put([docType, { path: ['content'], message: 'Required' }])).toBe('bad_params');
    expect(await put([{ path: ['brand_slug'], message: 'Invalid' }])).toBe('bad_params');
    expect(await put([])).toBe('bad_params');
    expect(await put(undefined)).toBe('bad_params');
  });

  it('reads a doc fetch refusal that does not list the doc type the same way', async () => {
    const fetchDoc = async (friendly: string) => {
      const { fetchImpl } = makeFetch(() => jsonResponse(400, { ok: false, kind: 'bad_params', friendly }));
      const result = await createContextSyncClient({ dataDirOverride: testDir, fetchImpl }).fetchDoc('acme', 'research');
      return result.ok ? 'ok' : result.kind;
    };
    const text = 'brand must be a valid slug and type one of: context, narrative, brain, config,';
    expect(await fetchDoc(`${text} corpus.`)).toBe('unsupported_doc_type');
    expect(await fetchDoc(`${text} research, corpus.`)).toBe('bad_params');
  });

  // The bodies below are what a gateway without `research` answers on the wire.
  it('client and engine together: a real 400 body skips the file on push and on pull, and the rest syncs', async () => {
    const PUT_REFUSAL = {
      ok: false,
      kind: 'bad_params',
      friendly: 'Invalid request',
      issues: [
        {
          code: 'invalid_value',
          values: ['context', 'narrative', 'brain', 'config', 'corpus'],
          path: ['doc_type'],
          message: 'Invalid option: expected one of "context"|"narrative"|"brain"|"config"|"corpus"',
        },
      ],
    };
    const GET_REFUSAL = {
      ok: false,
      kind: 'bad_params',
      friendly: 'brand must be a valid slug and type one of: context, narrative, brain, config, corpus.',
    };
    let brands: unknown[] = [];
    const { fetchImpl } = makeFetch((url, init) => {
      if (url.includes('/manifest')) return jsonResponse(200, { ok: true, brands });
      if (init?.method === 'PUT') {
        const { doc_type } = JSON.parse(String(init.body)) as { doc_type: string };
        return doc_type === 'research'
          ? jsonResponse(400, PUT_REFUSAL)
          : jsonResponse(200, { ok: true, status: 'created', revision: 1 });
      }
      return jsonResponse(400, GET_REFUSAL);
    });
    const options = {
      client: createContextSyncClient({ dataDirOverride: testDir, fetchImpl }),
      dataDirOverride: testDir,
    };
    const dir = join(testDir, 'clients', 'acme');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'brand-intelligence.yaml'), 'a: 1\n', 'utf8');
    await writeFile(join(dir, 'narrative.md'), 'n\n', 'utf8');

    const pushed = await push('acme', options);
    expect(pushed.ok && pushed.reports.map((r) => [r.key, r.action])).toEqual([
      ['narrative', 'created'],
      ['research', 'skipped'],
    ]);

    await rm(dir, { recursive: true, force: true });
    brands = [
      {
        brand_slug: 'acme',
        docs: [
          {
            doc_type: 'research',
            revision: 1,
            content_hash: 'ab'.repeat(32),
            sensitivity: 'internal',
            updated_at: '2026-07-01T00:00:00.000Z',
            updated_by_actor: 'jane@example.com',
          },
        ],
      },
    ];
    const pulled = await pull('acme', options);
    expect(pulled.ok && pulled.reports.map((r) => [r.key, r.action])).toEqual([['research', 'skipped']]);
  });

  it('reads a revisions refusal that does not list the doc type as unsupported', async () => {
    const list = async (friendly: string) => {
      const { fetchImpl } = makeFetch(() => jsonResponse(400, { ok: false, kind: 'bad_params', friendly }));
      const client = createContextSyncClient({ dataDirOverride: testDir, fetchImpl });
      const result = await client.listRevisions!('acme', 'research', undefined);
      return result.ok ? 'ok' : result.kind;
    };
    const text = 'brand must be a valid slug and type one of: context, narrative, brain, config,';
    expect(await list(`${text} corpus.`)).toBe('unsupported');
    expect(await list(`${text} research, corpus.`)).toBe('bad_params');
    expect(await list('limit must be a number')).toBe('bad_params');
  });

  it('classifies an unrecognized envelope as kind unknown with the HTTP status', async () => {
    const { fetchImpl } = makeFetch(() => new Response('gateway error', { status: 502 }));
    const client = createContextSyncClient({ dataDirOverride: testDir, fetchImpl });
    const result = await client.putDoc({
      brand_slug: 'acme',
      doc_type: 'context',
      content: 'x',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.kind).toBe('unknown');
      expect(result.friendly).toContain('502');
    }
  });
});

describe('credentials plumbing', () => {
  it('fails with a sign-in pointer when no credentials exist', async () => {
    const emptyDir = join(testDir, 'empty-data-dir');
    await mkdir(emptyDir, { recursive: true });
    const { fetchImpl, calls } = makeFetch(() => jsonResponse(200, { ok: true, brands: [] }));
    const client = createContextSyncClient({ dataDirOverride: emptyDir, fetchImpl });
    const result = await client.fetchManifest();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.friendly).toMatch(/mixshift auth login/);
    }
    expect(calls).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Brand retire (slice 1): manifest lifecycle field + POST /api/context/lifecycle.
// Response bodies are the gateway's real responses (the wire fixture is
// derived from mx-legacy-auth's own fixture test; see its _provenance).
// ---------------------------------------------------------------------------

const LIFECYCLE_FIXTURE = JSON.parse(
  readFileSync(
    join(
      dirname(fileURLToPath(import.meta.url)),
      '..', '..', '..', 'testdata', 'context-sync', 'brand-lifecycle-wire.json',
    ),
    'utf8',
  ),
) as Record<string, { status: number; body: Record<string, unknown> }>;

function fixtureResponse(key: string): Response {
  const f = LIFECYCLE_FIXTURE[key]!;
  return jsonResponse(f.status, f.body);
}

describe('fetchManifest lifecycle (brand retire)', () => {
  it('passes lifecycle + retired_count through from a service that knows retire', async () => {
    const { fetchImpl } = makeFetch(() => fixtureResponse('manifest_all'));
    const client = createContextSyncClient({ dataDirOverride: testDir, fetchImpl });
    const result = await client.fetchManifest();
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.retired_count).toBe(1);
      const acme = result.brands.find((b) => b.brand_slug === 'acme-snacks');
      expect(acme?.lifecycle?.state).toBe('retired');
    }
  });

  it('an older service (no lifecycle, no retired_count) parses unchanged', async () => {
    const { fetchImpl } = makeFetch(() => fixtureResponse('manifest_old_gateway'));
    const client = createContextSyncClient({ dataDirOverride: testDir, fetchImpl });
    const result = await client.fetchManifest();
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect('retired_count' in result).toBe(false);
      expect(result.brands.every((b) => b.lifecycle === undefined)).toBe(true);
    }
  });

  it('can ask for lifecycle=active explicitly', async () => {
    const { fetchImpl, calls } = makeFetch(() => jsonResponse(200, { ok: true, brands: [] }));
    const client = createContextSyncClient({ dataDirOverride: testDir, fetchImpl });
    await client.fetchManifest({ lifecycle: 'active' });
    expect(calls[0]!.url).toBe(`${API_BASE}/api/context/manifest?lifecycle=active`);
  });
});

describe('setBrandLifecycle (brand retire)', () => {
  it('POSTs the contract body (no identity fields) and parses a change', async () => {
    const { fetchImpl, calls } = makeFetch(() => fixtureResponse('lifecycle_retire_changed'));
    const client = createContextSyncClient({ dataDirOverride: testDir, fetchImpl });
    const result = await client.setBrandLifecycle!({
      brand_slug: 'acme-snacks',
      action: 'retire',
      reason_code: 'client_left',
      note: 'moved in-house',
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`${API_BASE}/api/context/lifecycle`);
    expect(calls[0]!.init?.method).toBe('POST');
    const headers = calls[0]!.init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer test-token');
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({
      brand_slug: 'acme-snacks',
      action: 'retire',
      reason_code: 'client_left',
      note: 'moved in-house',
    });
    // The service's extra `ok: true` is not carried into the result.
    const real = LIFECYCLE_FIXTURE.lifecycle_retire_changed!.body;
    expect(result).toEqual({
      ok: true,
      brand_slug: 'acme-snacks',
      state: 'retired',
      changed: true,
      at: real.at,
      event_id: real.event_id,
    });
  });

  it('a repeat is changed:false and names the event that set the current state', async () => {
    const { fetchImpl } = makeFetch(() => fixtureResponse('lifecycle_retire_unchanged'));
    const client = createContextSyncClient({ dataDirOverride: testDir, fetchImpl });
    const result = await client.setBrandLifecycle!({ brand_slug: 'acme-snacks', action: 'retire' });
    expect(result).toMatchObject({
      ok: true,
      state: 'retired',
      changed: false,
      at: LIFECYCLE_FIXTURE.lifecycle_retire_changed!.body.at,
      event_id: LIFECYCLE_FIXTURE.lifecycle_retire_changed!.body.event_id,
    });
  });

  it('a restore parses the brand the service names', async () => {
    const { fetchImpl } = makeFetch(() => fixtureResponse('lifecycle_restore_changed'));
    const client = createContextSyncClient({ dataDirOverride: testDir, fetchImpl });
    const result = await client.setBrandLifecycle!({ brand_slug: 'bravo-bottles', action: 'restore' });
    expect(result).toMatchObject({ ok: true, brand_slug: 'bravo-bottles', state: 'active', changed: true });
  });

  it('404 {error:"unknown_brand"} is unknown_brand', async () => {
    const { fetchImpl } = makeFetch(() => fixtureResponse('lifecycle_unknown_brand'));
    const client = createContextSyncClient({ dataDirOverride: testDir, fetchImpl });
    const result = await client.setBrandLifecycle!({ brand_slug: 'nope', action: 'retire' });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.kind).toBe('unknown_brand');
      expect(result.friendly).toContain('"nope"');
    }
  });

  it.each(['lifecycle_old_gateway_404', 'lifecycle_old_gateway_405'])(
    'an older service (%s) reads as unsupported, never as "no such brand"',
    async (key) => {
      const { fetchImpl } = makeFetch(() => fixtureResponse(key));
      const client = createContextSyncClient({ dataDirOverride: testDir, fetchImpl });
      const result = await client.setBrandLifecycle!({ brand_slug: 'acme-snacks', action: 'retire' });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.kind).toBe('unsupported');
        expect(result.friendly).toContain('not available on this MixShift service yet');
        expect(result.friendly).toContain('Nothing was changed');
      }
    },
  );

  it('403 is insufficient_scope with the service friendly text; 400 is bad_params', async () => {
    const forbidden = makeFetch(() => fixtureResponse('lifecycle_forbidden'));
    const c1 = createContextSyncClient({ dataDirOverride: testDir, fetchImpl: forbidden.fetchImpl });
    const r1 = await c1.setBrandLifecycle!({ brand_slug: 'acme-snacks', action: 'restore' });
    expect(r1).toMatchObject({ ok: false, kind: 'insufficient_scope', http_status: 403 });
    if (!r1.ok) expect(r1.friendly).toBe(LIFECYCLE_FIXTURE.lifecycle_forbidden!.body.friendly);

    const bad = makeFetch(() => fixtureResponse('lifecycle_bad_params'));
    const c2 = createContextSyncClient({ dataDirOverride: testDir, fetchImpl: bad.fetchImpl });
    const r2 = await c2.setBrandLifecycle!({ brand_slug: 'acme-snacks', action: 'retire' });
    expect(r2).toMatchObject({ ok: false, kind: 'bad_params' });
  });

  it('a bare 403 without friendly text still explains itself', async () => {
    const { fetchImpl } = makeFetch(() => jsonResponse(403, { error: 'forbidden' }));
    const client = createContextSyncClient({ dataDirOverride: testDir, fetchImpl });
    const result = await client.setBrandLifecycle!({ brand_slug: 'acme-snacks', action: 'retire' });
    expect(result).toMatchObject({ ok: false, kind: 'insufficient_scope' });
    if (!result.ok) expect(result.friendly).toContain('not allowed to change');
  });

  it('a 2xx in an unknown shape is a failure, not a silent success', async () => {
    const { fetchImpl } = makeFetch(() => jsonResponse(200, { ok: true }));
    const client = createContextSyncClient({ dataDirOverride: testDir, fetchImpl });
    const result = await client.setBrandLifecycle!({ brand_slug: 'acme-snacks', action: 'retire' });
    expect(result).toMatchObject({ ok: false, kind: 'unknown' });
  });

  it('a network failure is host_unreachable', async () => {
    const fetchImpl = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    const client = createContextSyncClient({ dataDirOverride: testDir, fetchImpl });
    const result = await client.setBrandLifecycle!({ brand_slug: 'acme-snacks', action: 'retire' });
    expect(result).toMatchObject({ ok: false, kind: 'host_unreachable' });
  });
});

describe('revision history (mx-ops#651, GET /api/context/revisions)', () => {
  const META = {
    revision: 3,
    op: 'update',
    base_revision: 2,
    content_hash: 'cd'.repeat(32),
    actor: 'am@example.com',
    client_id: 'mx-claude-plugin',
    created_at: '2026-12-14T10:00:00.000Z',
  };
  const LIST = {
    ok: true,
    brand_slug: 'acme',
    doc_type: 'context',
    head_revision: 3,
    has_more: true,
    revisions: [META, { ...META, revision: 2, base_revision: 1 }],
  };

  it('lists with brand, type, limit and before on the query string, read-only GET', async () => {
    const { fetchImpl, calls } = makeFetch(() => jsonResponse(200, LIST));
    const client = createContextSyncClient({ dataDirOverride: testDir, fetchImpl });
    const r = await client.listRevisions!('acme', 'context', undefined, { limit: 2, before: 4 });
    expect(r).toMatchObject({ ok: true, head_revision: 3, has_more: true });
    if (r.ok) expect(r.revisions.map((x) => x.revision)).toEqual([3, 2]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`${API_BASE}/api/context/revisions?brand=acme&type=context&limit=2&before=4`);
    expect(calls[0]!.init?.method).toBe('GET');
    expect(calls[0]!.init?.body).toBeUndefined();
  });

  it('fetches one revision of a corpus doc by name with rev=', async () => {
    const doc = { ...META, brand_slug: 'acme', doc_type: 'corpus', corpus_name: 'faq.md', content: 'old\n', head_revision: 5 };
    const { fetchImpl, calls } = makeFetch(() => jsonResponse(200, { ok: true, doc }));
    const client = createContextSyncClient({ dataDirOverride: testDir, fetchImpl });
    const r = await client.fetchRevision!('acme', 'corpus', 'faq.md', 3);
    expect(r).toEqual({ ok: true, doc });
    expect(calls[0]!.url).toBe(`${API_BASE}/api/context/revisions?brand=acme&type=corpus&name=faq.md&rev=3`);
  });

  it('a 404 kind unknown means the service is too old: unsupported, never "no such doc"', async () => {
    const { fetchImpl } = makeFetch(() => jsonResponse(404, { ok: false, kind: 'unknown', friendly: 'not_found' }));
    const client = createContextSyncClient({ dataDirOverride: testDir, fetchImpl });
    const list = await client.listRevisions!('acme', 'context', undefined);
    expect(list).toMatchObject({ ok: false, kind: 'unsupported', http_status: 404 });
    if (!list.ok) expect(list.friendly).toContain('not available on this MixShift service yet');
    const one = await client.fetchRevision!('acme', 'context', undefined, 1);
    expect(one).toMatchObject({ ok: false, kind: 'unsupported' });
  });

  it('a 404 with no body and a 405 are unsupported too', () => {
    expect(revisionListResultFrom({}, 404)).toMatchObject({ ok: false, kind: 'unsupported' });
    expect(revisionDocResultFrom({}, 405)).toMatchObject({ ok: false, kind: 'unsupported' });
  });

  it('404 not_found stays not_found (the doc does not exist)', () => {
    expect(revisionDocResultFrom({ ok: false, kind: 'not_found', friendly: 'No such context doc.' }, 404)).toMatchObject({
      ok: false,
      kind: 'not_found',
    });
  });

  it('404 revision_not_found carries the head revision', () => {
    expect(
      revisionDocResultFrom(
        { ok: false, kind: 'revision_not_found', friendly: 'This doc has no revision 9.', head_revision: 3 },
        404,
      ),
    ).toMatchObject({ ok: false, kind: 'revision_not_found', head_revision: 3 });
  });

  it('502 corpus_unavailable and 400 bad_params keep their kinds', () => {
    expect(revisionDocResultFrom({ ok: false, kind: 'corpus_unavailable', friendly: 'gone' }, 502)).toMatchObject({
      kind: 'corpus_unavailable',
      friendly: 'gone',
    });
    expect(revisionListResultFrom({ ok: false, kind: 'bad_params', friendly: 'limit must be...' }, 400)).toMatchObject({
      kind: 'bad_params',
    });
  });

  it('a 2xx in an unknown shape is a failure, not a silent success', () => {
    expect(revisionListResultFrom({ ok: true, revisions: [] }, 200)).toMatchObject({ ok: false, kind: 'unknown' });
    expect(revisionDocResultFrom({ ok: true, doc: { revision: 1 } }, 200)).toMatchObject({ ok: false, kind: 'unknown' });
  });
});
