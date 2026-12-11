/**
 * mx-ops#185: MySQL semantic errors (ER_WRONG_VALUE and friends) get a named
 * failure kind, `query_invalid`, instead of `unknown`, on the datahub path
 * (the gateway still sends them as `unknown` + raw_code) and on the direct
 * mysql path (classify). A wrong DATETIME literal that holds two dates gets a
 * hint to quote each date separately.
 *
 *   (a) ad-hoc datahub failure: new kind in the result and in error_class,
 *       friendly carries the two-dates hint;
 *   (b) mysql-path classify() maps the same codes;
 *   (c) a failure with no raw_code stays `unknown`;
 *   (d) a single bad DATETIME literal gets no two-dates hint.
 *
 * `track` is mocked to capture emits; fetch is stubbed so no query leaves.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { trackSpy } = vi.hoisted(() => ({ trackSpy: vi.fn().mockResolvedValue(undefined) }));

vi.mock('../telemetry/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../telemetry/index.js')>();
  return { ...actual, track: trackSpy };
});

import {
  runQuery,
  runNamedQuery,
  classify,
  queryInvalidKind,
  queryInvalidGuidance,
  QUERY_INVALID_CODES,
} from './query-runner.js';
import { saveDatahub, _refreshState } from '../auth/credentials.js';
import type { DatahubCreds } from '../auth/schema.js';

let testDir: string;

beforeEach(async () => {
  testDir = await mkdtemp(join(tmpdir(), 'mixshift-query-invalid-test-'));
  _refreshState.inFlight = null;
  trackSpy.mockClear();
});

afterEach(async () => {
  try {
    await rm(testDir, { recursive: true, force: true });
  } catch {
    await new Promise((r) => setTimeout(r, 50));
    await rm(testDir, { recursive: true, force: true }).catch(() => {});
  }
  vi.unstubAllGlobals();
});

function creds(): DatahubCreds {
  return {
    api_base: 'https://mcp.mixshift.io',
    access_token: 'eyJfresh.token',
    refresh_token: 'r'.repeat(48),
    expires_at: new Date(Date.now() + 24 * 60 * 60_000).toISOString(),
    refresh_expires_at: new Date(Date.now() + 30 * 24 * 60 * 60_000).toISOString(),
    user_id: '3',
    email: 'amazon+clients@example.com',
    person_label: 'someone@example.com',
    device_label: 'laptop-sam',
    client_id: 'mx-claude-plugin',
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

const emits = () => trackSpy.mock.calls.map((c) => c[0]);

const TWO_DATES_MSG = "Incorrect DATETIME value: '2026-10-01 2026-10-18'";
const TWO_DATES_SQL =
  "SELECT SUM(Cost) FROM campaignmetric WHERE SellerID = 1 AND DateTime >= '2026-10-01 2026-10-18'";

async function datahubFailure(body: Record<string, unknown>, sql = TWO_DATES_SQL) {
  await saveDatahub(creds(), testDir);
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(jsonResponse(200, { ok: false, durationMs: 2, ...body })));
  return runQuery(sql, [], { dataDirOverride: testDir });
}

describe('(a) datahub: a server unknown with a semantic MySQL code becomes query_invalid', () => {
  it('ER_WRONG_VALUE two-dates literal: kind, error_class and the two-dates hint', async () => {
    const r = await datahubFailure({
      kind: 'unknown',
      raw_code: 'ER_WRONG_VALUE',
      message: TWO_DATES_MSG,
      friendly: `Query failed: ${TWO_DATES_MSG}`,
    });

    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.kind).toBe('query_invalid');
    expect(r.raw_code).toBe('ER_WRONG_VALUE');
    // The raw server text is kept as is.
    expect(r.message).toBe(TWO_DATES_MSG);
    expect(r.friendly).toContain(`Query failed: ${TWO_DATES_MSG}`);
    expect(r.friendly).toContain("'2026-10-01 2026-10-18'");
    expect(r.friendly).toContain('two values in one literal; quote each date separately');
    expect(r.friendly).toContain("BETWEEN '2026-10-01' AND '2026-10-18'");
    expect(r.friendly).not.toContain('—');

    const failed = emits().filter((e) => e.event_name === 'query.failed');
    expect(failed).toHaveLength(1);
    expect(failed[0]!.error_class).toBe('query_invalid');
    expect(failed[0]!.payload.raw_code).toBe('ER_WRONG_VALUE');
  });

  it.each(['ER_TRUNCATED_WRONG_VALUE', 'ER_WRONG_GROUP_FIELD', 'ER_NOT_SUPPORTED_YET'])(
    '%s from the server is query_invalid in the result and in error_class',
    async (raw_code) => {
      const r = await datahubFailure({ kind: 'unknown', raw_code, message: 'm', friendly: 'Query failed: m' });
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.kind).toBe('query_invalid');
      expect(emits().find((e) => e.event_name === 'query.failed')!.error_class).toBe('query_invalid');
    },
  );

  it('a server kind other than unknown is kept verbatim, whatever the code', async () => {
    const r = await datahubFailure({ kind: 'timeout', raw_code: 'ER_WRONG_VALUE', message: 'm', friendly: 'f' });
    if (!r.ok) expect(r.kind).toBe('timeout');
  });

  it('an unrelated code with a server unknown stays unknown', async () => {
    const r = await datahubFailure({
      kind: 'unknown',
      raw_code: 'ER_CANT_EXECUTE_IN_READ_ONLY_TRANSACTION',
      message: 'm',
      friendly: 'read-only',
    });
    if (!r.ok) {
      expect(r.kind).toBe('unknown');
      expect(r.friendly).toBe('read-only');
    }
  });

  it('the named-query path names the kind too (no hint on library SQL)', async () => {
    await saveDatahub(creds(), testDir);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(
        jsonResponse(200, {
          ok: false,
          kind: 'unknown',
          raw_code: 'ER_WRONG_VALUE',
          message: TWO_DATES_MSG,
          friendly: `Query failed: ${TWO_DATES_MSG}`,
        }),
      ),
    );
    const r = await runNamedQuery('some.query', { dataDirOverride: testDir });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.kind).toBe('query_invalid');
    expect(r.friendly).toBe(`Query failed: ${TWO_DATES_MSG}`);
    expect(emits().find((e) => e.event_name === 'query.failed')!.error_class).toBe('query_invalid');
  });
});

describe('(b) mysql path: classify() maps the same codes', () => {
  it.each(['ER_WRONG_VALUE', 'ER_TRUNCATED_WRONG_VALUE', 'ER_WRONG_GROUP_FIELD', 'ER_NOT_SUPPORTED_YET'])(
    '%s -> query_invalid',
    (code) => {
      const f = classify(Object.assign(new Error('boom'), { code, sqlMessage: 'server text' }));
      expect(f.kind).toBe('query_invalid');
      expect(f.raw_code).toBe(code);
      expect(f.message).toBe('server text');
      expect(f.friendly).toBe('SQL error: server text');
    },
  );

  it('every code in QUERY_INVALID_CODES maps, and the existing kinds are unchanged', () => {
    for (const code of QUERY_INVALID_CODES) {
      expect(classify(Object.assign(new Error('m'), { code })).kind).toBe('query_invalid');
    }
    expect(classify(Object.assign(new Error('m'), { code: 'ER_PARSE_ERROR' })).kind).toBe('syntax_error');
    expect(classify(Object.assign(new Error('m'), { code: 'ER_NO_SUCH_TABLE' })).kind).toBe('unknown_table');
  });

  it('the two-dates hint applies to the classified mysql failure', () => {
    const f = classify(Object.assign(new Error(TWO_DATES_MSG), { code: 'ER_WRONG_VALUE', sqlMessage: TWO_DATES_MSG }));
    expect(queryInvalidGuidance(f.friendly, f)).toContain('two values in one literal; quote each date separately');
  });
});

describe('(c) a failure with no raw_code stays unknown', () => {
  it('datahub: server unknown with no raw_code', async () => {
    const r = await datahubFailure({ kind: 'unknown', message: TWO_DATES_MSG, friendly: `Query failed: ${TWO_DATES_MSG}` });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.kind).toBe('unknown');
    expect(r.friendly).toBe(`Query failed: ${TWO_DATES_MSG}`);
    expect(emits().find((e) => e.event_name === 'query.failed')!.error_class).toBe('unknown');
  });

  it('datahub: no kind and no raw_code at all', async () => {
    const r = await datahubFailure({ message: 'something broke' });
    if (!r.ok) expect(r.kind).toBe('unknown');
  });

  it('mysql: an error with no code', () => {
    expect(classify(new Error('weird')).kind).toBe('unknown');
  });

  it('queryInvalidKind leaves an unknown without a code alone', () => {
    expect(queryInvalidKind('unknown', undefined)).toBe('unknown');
    expect(queryInvalidKind('unknown', 'ER_WRONG_VALUE')).toBe('query_invalid');
  });
});

describe('(d) a single bad DATETIME literal gets no two-dates hint', () => {
  it('datahub: names the literal, no two-dates line', async () => {
    const msg = "Incorrect DATETIME value: '2026-13-45'";
    const r = await datahubFailure(
      { kind: 'unknown', raw_code: 'ER_WRONG_VALUE', message: msg, friendly: `Query failed: ${msg}` },
      "SELECT 1 FROM campaignmetric WHERE DateTime >= '2026-13-45'",
    );
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.kind).toBe('query_invalid');
    expect(r.friendly).toContain("'2026-13-45' is not a valid DATETIME");
    expect(r.friendly).not.toContain('two values in one literal');
  });

  it('a date and a time in one literal is one date, not two', () => {
    const f = queryInvalidGuidance('f', {
      kind: 'query_invalid',
      raw_code: 'ER_TRUNCATED_WRONG_VALUE',
      message: "Incorrect datetime value: '2026-10-01 25:61:00' for column 'x' at row 1",
    });
    expect(f).toContain("'2026-10-01 25:61:00' is not a valid DATETIME");
    expect(f).not.toContain('two values in one literal');
  });

  it('other query_invalid codes and other kinds are left as they are', () => {
    expect(queryInvalidGuidance('f', { kind: 'query_invalid', raw_code: 'ER_WRONG_GROUP_FIELD', message: 'm' })).toBe('f');
    expect(queryInvalidGuidance('f', { kind: 'unknown', raw_code: 'ER_WRONG_VALUE', message: TWO_DATES_MSG })).toBe('f');
    expect(queryInvalidGuidance('f', { kind: 'query_invalid', raw_code: 'ER_WRONG_VALUE', message: "Incorrect DECIMAL value: 'x'" })).toBe('f');
  });
});
