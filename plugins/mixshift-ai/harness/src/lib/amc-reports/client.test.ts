import { describe, it, expect, vi } from 'vitest';
import { classify, filenameFrom, getCatalog, getRun, getRunCsv, startRun, type AmcClientOptions } from './client.js';

const BASE = 'https://gw.test';

function jsonRes(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

function opts(fetchImpl: typeof fetch, tokenProvider?: AmcClientOptions['tokenProvider']): AmcClientOptions {
  return { apiBaseOverride: BASE, fetchImpl, tokenProvider: tokenProvider ?? (async () => 'tok-1') };
}

const START = { advertiserId: 'adv_1', window: { type: 'MOST_RECENT_WEEK' as const, timeZone: 'America/New_York' } };

describe('startRun: a run start is never retried', () => {
  it('sends the body once and returns the run id and link', async () => {
    const fetchImpl = vi.fn(async () => jsonRes(200, { runId: 'run_A', status: 'running', link: 'https://amc.test/reports/R8/run_A' }));
    const r = await startRun('R8', { ...START, options: { lookback_days: 30 } }, opts(fetchImpl as unknown as typeof fetch));
    expect(r).toEqual({ ok: true, runId: 'run_A', status: 'running', link: 'https://amc.test/reports/R8/run_A' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${BASE}/api/amc/reports/R8/runs`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ advertiserId: 'adv_1', window: START.window, options: { lookback_days: 30 } });
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok-1');
  });

  it('a gateway 504 amc_run_outcome_unknown is outcome_unknown, sent once', async () => {
    const fetchImpl = vi.fn(async () => jsonRes(504, { ok: false, kind: 'amc_run_outcome_unknown', error: 'The AMC app did not answer in time.', code: 'amc_run_outcome_unknown' }));
    const r = await startRun('R8', START, opts(fetchImpl as unknown as typeof fetch));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.kind).toBe('outcome_unknown');
    expect(r.requestOutcome).toBe('unknown');
    expect(r.code).toBe('amc_run_outcome_unknown');
    expect(r.friendly).toMatch(/Do not run it again until you check the Reports list/);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('an app 500 (AMC refused or failed the submit) is outcome_unknown, sent once', async () => {
    const fetchImpl = vi.fn(async () => jsonRes(500, { error: 'AMC refused the submit.', code: 'amc_submit_failed' }));
    const r = await startRun('R8', START, opts(fetchImpl as unknown as typeof fetch));
    expect(r.ok === false && r.kind).toBe('outcome_unknown');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('a timeout after the request went out is outcome_unknown, sent once', async () => {
    const fetchImpl = vi.fn(async () => {
      throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
    });
    const r = await startRun('R8', START, opts(fetchImpl as unknown as typeof fetch));
    expect(r.ok === false && r.kind).toBe('outcome_unknown');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('a connection that never opened (DNS) is host_unreachable: nothing was sent', async () => {
    const fetchImpl = vi.fn(async () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } });
    });
    const r = await startRun('R8', START, opts(fetchImpl as unknown as typeof fetch));
    expect(r.ok === false && r.kind).toBe('host_unreachable');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('a 503 the gateway marks as not started is unavailable, not outcome_unknown, and is not retried', async () => {
    const fetchImpl = vi.fn(async () => jsonRes(503, { ok: false, kind: 'access_unverified', error: 'Could not check access.', code: 'access_unverified' }, { 'retry-after': '5' }));
    const r = await startRun('R8', START, opts(fetchImpl as unknown as typeof fetch));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.kind).toBe('unavailable');
    expect(r.retryAfter).toBe(5);
    expect(r.requestOutcome).toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('a 503 amc_app_unavailable on a start is outcome_unknown: the gateway also sends it after a reset mid-request', async () => {
    const fetchImpl = vi.fn(async () => jsonRes(503, { ok: false, kind: 'unavailable', error: 'The AMC app could not be reached.', code: 'amc_app_unavailable' }, { 'retry-after': '5' }));
    const r = await startRun('R8', START, opts(fetchImpl as unknown as typeof fetch));
    expect(r.ok === false && r.kind).toBe('outcome_unknown');
    expect(r.ok === false && r.requestOutcome).toBe('unknown');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('a 503 with no code, or a body that is not JSON, on a start is outcome_unknown', async () => {
    const a = await startRun('R8', START, opts(vi.fn(async () => jsonRes(503, {})) as unknown as typeof fetch));
    expect(a.ok === false && a.kind).toBe('outcome_unknown');
    const b = await startRun('R8', START, opts(vi.fn(async () => new Response('<html>Service Unavailable</html>', { status: 503 })) as unknown as typeof fetch));
    expect(b.ok === false && b.kind).toBe('outcome_unknown');
  });

  it('a 502 amc_assertion_rejected is a service error with nothing started', async () => {
    const fetchImpl = vi.fn(async () => jsonRes(502, { ok: false, kind: 'amc_assertion_rejected', error: 'The AMC app refused the gateway.', code: 'amc_assertion_rejected' }));
    const r = await startRun('R8', START, opts(fetchImpl as unknown as typeof fetch));
    expect(r.ok === false && r.kind).toBe('service_error');
    expect(r.ok === false && r.requestOutcome).toBeUndefined();
  });

  it('a 200 with no run id is outcome_unknown (the run may exist)', async () => {
    const fetchImpl = vi.fn(async () => jsonRes(200, { status: 'running' }));
    const r = await startRun('R8', START, opts(fetchImpl as unknown as typeof fetch));
    expect(r.ok === false && r.kind).toBe('outcome_unknown');
  });

  it('a gateway 401 refreshes the token and resends once (the gateway proxied nothing)', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(jsonRes(401, { ok: false, kind: 'invalid_token', error: 'expired' }))
      .mockResolvedValueOnce(jsonRes(200, { runId: 'run_B', status: 'running' }));
    const tokens = vi.fn(async (force?: boolean) => (force ? 'tok-2' : 'tok-1'));
    const r = await startRun('R8', START, opts(fetchImpl as unknown as typeof fetch, tokens));
    expect(r.ok && r.runId).toBe('run_B');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const second = fetchImpl.mock.calls[1] as unknown as [string, RequestInit];
    expect((second[1].headers as Record<string, string>).Authorization).toBe('Bearer tok-2');
  });

  it('a second 401 is session_expired', async () => {
    const fetchImpl = vi.fn(async () => jsonRes(401, { ok: false, kind: 'invalid_token' }));
    const r = await startRun('R8', START, opts(fetchImpl as unknown as typeof fetch, async () => 'tok'));
    expect(r.ok === false && r.kind).toBe('session_expired');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('passes the app refusal through: 403 credential_cannot_run is not_allowed with the app sentence', async () => {
    const fetchImpl = vi.fn(async () => jsonRes(403, { ok: false, kind: 'credential_cannot_run', error: 'This credential cannot start runs.', code: 'credential_cannot_run' }));
    const r = await startRun('R8', START, opts(fetchImpl as unknown as typeof fetch));
    expect(r).toMatchObject({ ok: false, kind: 'not_allowed', code: 'credential_cannot_run', friendly: 'This credential cannot start runs.', httpStatus: 403 });
  });

  it('403 insufficient_scope is its own kind', async () => {
    const fetchImpl = vi.fn(async () => jsonRes(403, { error: 'needs amc:run', code: 'insufficient_scope' }));
    const r = await startRun('R8', START, opts(fetchImpl as unknown as typeof fetch));
    expect(r.ok === false && r.kind).toBe('insufficient_scope');
  });

  it('refuses a report id the gateway would refuse, without calling', async () => {
    const fetchImpl = vi.fn();
    const r = await startRun('R8/../x', START, opts(fetchImpl as unknown as typeof fetch));
    expect(r.ok === false && r.kind).toBe('bad_request');
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('reads', () => {
  it('getCatalog returns reports and advertisers', async () => {
    const fetchImpl = vi.fn(async () => jsonRes(200, { reports: [{ id: 'R8', name: 'Campaign Performance', advertiserIds: ['adv_1'] }], advertisers: [{ id: 'adv_1', name: 'Brand US' }] }));
    const r = await getCatalog(opts(fetchImpl as unknown as typeof fetch));
    expect(r.ok && r.reports.map((x) => x.id)).toEqual(['R8']);
    expect(r.ok && r.advertisers.length).toBe(1);
    expect((fetchImpl.mock.calls[0] as unknown as [string])[0]).toBe(`${BASE}/api/amc/reports`);
  });

  it('getRun returns the run with Retry-After and empty kpis/sections while running', async () => {
    const fetchImpl = vi.fn(async () => jsonRes(200, { runId: 'run_A', status: 'running' }, { 'retry-after': '5' }));
    const r = await getRun('run_A', opts(fetchImpl as unknown as typeof fetch));
    expect(r.ok && r.run.status).toBe('running');
    expect(r.ok && r.run.kpis).toEqual([]);
    expect(r.ok && r.run.sections).toEqual([]);
    expect(r.ok && r.retryAfter).toBe(5);
  });

  it('getRun: a 503 amc_app_unavailable on a read is unavailable', async () => {
    const fetchImpl = vi.fn(async () => jsonRes(503, { ok: false, kind: 'unavailable', code: 'amc_app_unavailable' }));
    const r = await getRun('run_A', opts(fetchImpl as unknown as typeof fetch));
    expect(r.ok === false && r.kind).toBe('unavailable');
  });

  it('getRun: a GET 504 is a service error, never outcome_unknown', async () => {
    const fetchImpl = vi.fn(async () => jsonRes(504, { ok: false, kind: 'gateway_timeout' }));
    const r = await getRun('run_A', opts(fetchImpl as unknown as typeof fetch));
    expect(r.ok === false && r.kind).toBe('service_error');
  });

  it('getRun 404 run_not_found', async () => {
    const fetchImpl = vi.fn(async () => jsonRes(404, { error: 'No such run.', code: 'run_not_found' }));
    const r = await getRun('run_X', opts(fetchImpl as unknown as typeof fetch));
    expect(r).toMatchObject({ ok: false, kind: 'not_found', code: 'run_not_found' });
  });

  it('getRunCsv returns the bytes unchanged and the app file name', async () => {
    const csv = 'campaign,impressions\r\nA,10\r\n';
    const fetchImpl = vi.fn(
      async () => new Response(csv, { status: 200, headers: { 'content-type': 'text/csv', 'content-disposition': 'attachment; filename="R2_Brand-US_run-A.csv"' } }),
    );
    const r = await getRunCsv('run_A', opts(fetchImpl as unknown as typeof fetch));
    expect(r.ok && r.bytes.toString('utf-8')).toBe(csv);
    expect(r.ok && r.filename).toBe('R2_Brand-US_run-A.csv');
  });

  it('getRunCsv 409 is not_ready', async () => {
    const fetchImpl = vi.fn(async () => jsonRes(409, { error: 'The run has not finished.', code: 'run_not_finished' }));
    const r = await getRunCsv('run_A', opts(fetchImpl as unknown as typeof fetch));
    expect(r.ok === false && r.kind).toBe('not_ready');
  });

  it('not signed in: no api base is not_authenticated', async () => {
    const r = await getCatalog({ dataDirOverride: '/nonexistent-mixshift-test-dir', fetchImpl: vi.fn() as unknown as typeof fetch });
    expect(r.ok === false && r.kind).toBe('not_authenticated');
  });
});

describe('classify', () => {
  it('maps statuses', () => {
    expect(classify(400, 'invalid_window', true)).toBe('bad_request');
    expect(classify(408, 'body_timeout', true)).toBe('bad_request');
    expect(classify(429, undefined, false)).toBe('throttled');
    expect(classify(503, 'access_unverified', true)).toBe('unavailable');
    expect(classify(503, 'gateway_unavailable', true)).toBe('unavailable');
    expect(classify(503, 'amc_app_unavailable', true)).toBe('outcome_unknown');
    expect(classify(503, 'amc_app_unavailable', false)).toBe('unavailable');
    expect(classify(503, undefined, true)).toBe('outcome_unknown');
    expect(classify(503, 'something_new', true)).toBe('outcome_unknown');
    expect(classify(503, 'something_new', false)).toBe('unavailable');
    expect(classify(502, 'amc_app_bad_response', true)).toBe('outcome_unknown');
    expect(classify(502, 'amc_app_bad_response', false)).toBe('service_error');
  });
});

describe('filenameFrom', () => {
  it('keeps a safe base name and drops anything path-like or not a csv', () => {
    expect(filenameFrom('attachment; filename="R8_A.csv"')).toBe('R8_A.csv');
    expect(filenameFrom("attachment; filename*=UTF-8''R8%20A.csv")).toBe('R8_A.csv');
    expect(filenameFrom('attachment; filename="../../etc/passwd.csv"')).toBe('passwd.csv');
    expect(filenameFrom('attachment; filename="x.sh"')).toBeUndefined();
    expect(filenameFrom('attachment; filename="CON.csv"')).toBeUndefined();
    expect(filenameFrom('attachment; xfilename="a.csv"')).toBeUndefined();
    expect(filenameFrom(null)).toBeUndefined();
  });
});
