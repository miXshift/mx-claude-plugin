/**
 * The MixShift AMC app's tested reports, through the gateway (mx-ops#618 P3).
 *
 * The AMC app (amc.mixshift.ai) runs a fixed set of report templates: the same SQL, country scope and
 * computed columns on every run. The gateway serves them to Claude so a number from the plugin is the
 * app's number, never a re-derivation:
 *
 *   GET  /api/amc/reports                  the catalog: each report's question, metrics and their
 *                                          definitions, options, window rules, and the caller's advertisers
 *   POST /api/amc/reports/{reportId}/runs  start a run of one report for one advertiser (amc:run)
 *   GET  /api/amc/runs/{runId}             status; once complete, the KPI tiles and tables the app shows
 *   GET  /api/amc/runs/{runId}/csv         the raw AMC result, the app's Export AMC result
 *
 * A run start is NEVER retried here. AMC may accept a submit whose answer is lost (a gateway 504
 * `amc_run_outcome_unknown`, any other 5xx the app or gateway did not mark as "nothing was started", or a
 * connection that dropped after the request went out), and a retry would start a second AMC run. Those
 * come back as `outcome_unknown`: the caller checks the app's Reports list before running it again.
 *
 * The one resend is a gateway 401 after a token refresh, on every route including the POST: a 401 is the
 * gateway refusing the bearer before anything is proxied (the app trusts only the gateway's signed note,
 * and an app 401 reaches the caller as 502 `amc_assertion_rejected`), so nothing was started.
 */

import { loadCredentials, getValidAccessToken } from '../auth/credentials.js';
import { intentHeader } from '../auth/intent.js';
import { networkErrorMessage } from '../net/classify.js';
import { resolveApiBaseHost } from '../net/api-base.js';

export type AmcReportsFailureKind =
  | 'not_authenticated'
  | 'session_expired'
  | 'host_unreachable'
  | 'insufficient_scope'
  | 'not_allowed'
  | 'bad_request'
  | 'not_found'
  | 'not_ready'
  | 'throttled'
  | 'unavailable'
  | 'outcome_unknown'
  | 'service_error'
  | 'write_failed';

export interface AmcReportsFailure {
  ok: false;
  kind: AmcReportsFailureKind;
  /** Safe to print verbatim: the service's own sentence when it sent one, else ours. */
  friendly: string;
  /** The service's machine code (`run_not_found`, `credential_cannot_run`, `amc_run_outcome_unknown`, ...). */
  code?: string;
  httpStatus?: number;
  /** Seconds, from Retry-After. */
  retryAfter?: number;
  /** Set on a run start that may have reached AMC: check the Reports list before running it again. */
  requestOutcome?: 'unknown';
}

export interface AmcClientOptions {
  dataDirOverride?: string;
  apiBaseOverride?: string;
  tokenProvider?: (forceRefresh?: boolean) => Promise<string>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/** The gateway gives the app 30 s, then 30 s more for a body that keeps coming; wait past both so its own answer arrives. */
const DEFAULT_TIMEOUT_MS = 75_000;
/** The same id shape the gateway accepts in a path (a report code or a run id); anything else is refused here. */
export const AMC_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
/** The window types the app accepts. */
export const WINDOW_TYPES = ['EXPLICIT', 'MOST_RECENT_DAY', 'MOST_RECENT_WEEK', 'CURRENT_MONTH', 'PREVIOUS_MONTH'] as const;
export type WindowType = (typeof WINDOW_TYPES)[number];
/** The app's run form sends this zone on every run; the plugin sends the same so the two windows match. */
export const APP_TIME_ZONE = 'America/New_York';

/**
 * 503 codes that PROVE nothing was started: the gateway refused before calling the app (access could not be
 * read, no assertion could be signed, no app origin set), or the app refused before the run core ran (it could
 * not read the gateway's keys). `amc_app_unavailable` is not one: the gateway also sends it when the connection
 * broke after the run start went out (anything but a timeout), so on a run start it is an unknown outcome. A
 * 503 with no code, or one this build does not know, is unknown too.
 */
const NOT_STARTED_503 = new Set(['access_unverified', 'amc_assertion_unavailable', 'amc_reports_not_configured', 'gateway_unavailable']);

function friendlyFor(kind: AmcReportsFailureKind): string {
  switch (kind) {
    case 'not_authenticated':
      return "You're not signed in to MixShift. Run `mixshift auth login` first.";
    case 'session_expired':
      return 'Your MixShift session expired. Run `mixshift auth login` to sign in again.';
    case 'host_unreachable':
      return 'The MixShift service is unreachable. Check your network or try again in a minute.';
    case 'insufficient_scope':
      return 'This sign-in cannot use AMC app reports. Sign in again (`mixshift auth login`) to pick up the permission; a service credential needs amc:read (and amc:run to start runs) granted when it is created.';
    case 'not_allowed':
      return 'Your MixShift account cannot do this in the AMC app.';
    case 'bad_request':
      return 'The AMC app refused the request.';
    case 'not_found':
      return 'The AMC app has no such report or run for your organization.';
    case 'not_ready':
      return 'The run has not finished yet.';
    case 'throttled':
      return 'The MixShift service is rate limiting requests; try again in a minute.';
    case 'unavailable':
      return 'The AMC app is not available right now; nothing was started. Try again in a minute.';
    case 'outcome_unknown':
      return 'The run may have started: the answer was lost on the way back. Do not run it again until you check the Reports list in the AMC app.';
    case 'write_failed':
      return 'The file could not be saved.';
    default:
      return 'The MixShift service answered with an error.';
  }
}

function failure(kind: AmcReportsFailureKind, extra: Partial<AmcReportsFailure> = {}): AmcReportsFailure {
  return { ok: false, kind, friendly: friendlyFor(kind), ...extra };
}

/** True when a fetch error proves the request never left this machine (no DNS answer, connection refused, bad certificate). */
function neverSent(err: unknown): boolean {
  const cause = (err as { cause?: { code?: unknown } } | undefined)?.cause;
  const code = typeof cause?.code === 'string' ? cause.code : '';
  return /^(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|CERT_|UNABLE_TO_VERIFY|DEPTH_ZERO|SELF_SIGNED|ERR_TLS)/.test(code);
}

function retryAfterOf(res: Response): number | undefined {
  const raw = res.headers.get('retry-after');
  if (!raw) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/** Map a refusal to a kind. `start` marks a run start, where a 5xx may mean AMC accepted the submit. */
export function classify(status: number, code: string | undefined, start: boolean): AmcReportsFailureKind {
  if (status === 403 && code === 'insufficient_scope') return 'insufficient_scope';
  if (status === 403) return 'not_allowed';
  if (status === 404) return 'not_found';
  if (status === 409) return 'not_ready';
  if (status === 429) return 'throttled';
  if (status === 400 || status === 405 || status === 408 || status === 413 || status === 422) return 'bad_request';
  if (status >= 500) {
    if (status === 503 && code && NOT_STARTED_503.has(code)) return 'unavailable';
    // An app 401 relayed by the gateway: the app refused the assertion, so the run core never ran.
    if (start && code !== 'amc_assertion_rejected') return 'outcome_unknown';
    return status === 503 ? 'unavailable' : 'service_error';
  }
  return 'service_error';
}

type Sent = { res: Response } | { fail: AmcReportsFailure };

async function send(
  method: 'GET' | 'POST',
  path: string,
  body: Record<string, unknown> | undefined,
  accept: string,
  opts: AmcClientOptions,
): Promise<Sent> {
  let apiBase = opts.apiBaseOverride;
  if (!apiBase) {
    const { credentials } = await loadCredentials(opts.dataDirOverride);
    apiBase = credentials?.datahub?.api_base ?? credentials?.service?.api_base;
    if (!apiBase) return { fail: failure('not_authenticated') };
  }
  const tokenProvider = opts.tokenProvider ?? ((force?: boolean) => getValidAccessToken(opts.dataDirOverride, force));
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const start = method === 'POST';

  const once = async (bearer: string): Promise<Sent> => {
    try {
      const res = await fetchImpl(`${apiBase}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${bearer}`,
          Accept: accept,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...intentHeader(),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
      return { res };
    } catch (err) {
      const friendly = networkErrorMessage(err, resolveApiBaseHost(apiBase));
      // A run start that may have gone out is not "unreachable": AMC may have it.
      if (start && !neverSent(err)) return { fail: failure('outcome_unknown', { requestOutcome: 'unknown' }) };
      return { fail: failure('host_unreachable', { friendly }) };
    }
  };

  let token: string;
  try {
    token = await tokenProvider(false);
  } catch (err) {
    return { fail: failure(/expired|refresh/i.test(err instanceof Error ? err.message : String(err)) ? 'session_expired' : 'not_authenticated') };
  }
  let sent = await once(token);
  if ('fail' in sent) return sent;
  if (sent.res.status === 401) {
    // The gateway refused the bearer before proxying anything (see the header), so a resend cannot start a second run.
    try {
      token = await tokenProvider(true);
    } catch {
      return { fail: failure('session_expired', { httpStatus: 401 }) };
    }
    sent = await once(token);
    if ('fail' in sent) return sent;
    if (sent.res.status === 401) return { fail: failure('session_expired', { httpStatus: 401 }) };
  }
  return sent;
}

async function refusal(res: Response, start: boolean): Promise<AmcReportsFailure> {
  let obj: Record<string, unknown> = {};
  try {
    const parsed: unknown = await res.json();
    if (parsed && typeof parsed === 'object') obj = parsed as Record<string, unknown>;
  } catch {
    // a body that is not JSON: classify on the status alone
  }
  const code = typeof obj.code === 'string' ? obj.code : typeof obj.kind === 'string' ? obj.kind : undefined;
  const kind = classify(res.status, code, start);
  const sentence = typeof obj.error === 'string' && obj.error.trim() ? obj.error.trim() : undefined;
  // An unknown outcome keeps our sentence: it carries the "check before running again" instruction.
  const friendly = kind === 'outcome_unknown' ? friendlyFor(kind) : (sentence ?? friendlyFor(kind));
  return {
    ok: false,
    kind,
    friendly,
    ...(code ? { code } : {}),
    httpStatus: res.status,
    ...(retryAfterOf(res) !== undefined ? { retryAfter: retryAfterOf(res) } : {}),
    ...(kind === 'outcome_unknown' ? { requestOutcome: 'unknown' as const } : {}),
  };
}

async function json(res: Response, start: boolean): Promise<{ ok: true; body: Record<string, unknown> } | AmcReportsFailure> {
  if (!res.ok) return refusal(res, start);
  try {
    const parsed: unknown = await res.json();
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return { ok: true, body: parsed as Record<string, unknown> };
  } catch {
    // fall through
  }
  // A 2xx we cannot read: on a run start, the run may exist.
  return start
    ? failure('outcome_unknown', { httpStatus: res.status, requestOutcome: 'unknown' })
    : failure('service_error', { httpStatus: res.status });
}

// ---------------------------------------------------------------------------
// Shapes (docs/api-v1.md in mx-amc-poc). Unknown fields pass through untouched.
// ---------------------------------------------------------------------------

export interface CatalogMetric {
  key: string;
  label: string;
  format?: string;
  definition?: string;
}
export interface CatalogColumn {
  key: string;
  label: string;
  format?: string;
  definition?: string;
}
export interface CatalogOption {
  key: string;
  label?: string;
  type?: string;
  required?: boolean;
  default?: unknown;
  choices?: unknown[];
  min?: number;
  max?: number;
}
export interface CatalogReport {
  id: string;
  code?: string;
  name: string;
  question?: string;
  scope?: string;
  metrics?: CatalogMetric[];
  sections?: Array<{ id: string; title: string; columns?: CatalogColumn[] }>;
  options?: CatalogOption[];
  window?: { types?: string[]; explicit?: boolean; rule?: string };
  tiers?: unknown[];
  advertiserIds?: string[];
  [k: string]: unknown;
}
export interface CatalogAdvertiser {
  id: string;
  name: string;
  status?: string;
  marketplaceCode?: string;
  instanceName?: string;
  [k: string]: unknown;
}
export interface Catalog {
  reports: CatalogReport[];
  advertisers: CatalogAdvertiser[];
}

export interface RunKpi {
  key: string;
  label: string;
  value: number | null;
  display?: string;
  format?: string;
  definition?: string;
}
export interface RunSection {
  id: string;
  title: string;
  description?: string;
  columns: CatalogColumn[];
  rows: Array<Record<string, unknown>>;
}
export interface RunState {
  runId: string;
  status: 'queued' | 'running' | 'complete' | 'failed' | string;
  reportId?: string;
  reportName?: string;
  title?: string;
  advertiser?: { id: string; name: string };
  window?: { type?: string; start?: string | null; end?: string | null; timeZone?: string | null; label?: string };
  country?: string | null;
  tier?: { id: string; label: string } | null;
  options?: Record<string, unknown>;
  amcWorkflowExecutionId?: string | null;
  link?: string;
  source?: string | null;
  requestedBy?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
  error?: string | null;
  kpis: RunKpi[];
  sections: RunSection[];
  /** Lines the app shows with the tables, such as what the rows leave out (lib/amc/omitted.ts). */
  notices?: string[];
  pollError?: string | null;
  downloadPending?: boolean;
  [k: string]: unknown;
}

export interface RunStart {
  advertiserId: string;
  window?: { type: WindowType; start?: string; end?: string; timeZone?: string };
  options?: Record<string, unknown>;
}

function badId(what: string, id: string): AmcReportsFailure {
  return failure('bad_request', { friendly: `"${id}" is not a valid ${what} (letters, digits, _ and - only).` });
}

// ---------------------------------------------------------------------------
// Calls
// ---------------------------------------------------------------------------

export async function getCatalog(opts: AmcClientOptions = {}): Promise<({ ok: true } & Catalog) | AmcReportsFailure> {
  const sent = await send('GET', '/api/amc/reports', undefined, 'application/json', opts);
  if ('fail' in sent) return sent.fail;
  const r = await json(sent.res, false);
  if (!r.ok) return r;
  const reports = Array.isArray(r.body.reports) ? (r.body.reports as CatalogReport[]) : [];
  const advertisers = Array.isArray(r.body.advertisers) ? (r.body.advertisers as CatalogAdvertiser[]) : [];
  return { ok: true, reports, advertisers };
}

/** Start one run. Called once per user request: never in a loop, never on a failure. */
export async function startRun(
  reportId: string,
  start: RunStart,
  opts: AmcClientOptions = {},
): Promise<{ ok: true; runId: string; status: string; link?: string } | AmcReportsFailure> {
  if (!AMC_ID_RE.test(reportId)) return badId('report id', reportId);
  const body: Record<string, unknown> = { advertiserId: start.advertiserId };
  if (start.window) body.window = start.window;
  if (start.options && Object.keys(start.options).length > 0) body.options = start.options;
  const sent = await send('POST', `/api/amc/reports/${encodeURIComponent(reportId)}/runs`, body, 'application/json', opts);
  if ('fail' in sent) return sent.fail;
  const r = await json(sent.res, true);
  if (!r.ok) return r;
  const runId = typeof r.body.runId === 'string' ? r.body.runId : '';
  if (!runId) return failure('outcome_unknown', { httpStatus: sent.res.status, requestOutcome: 'unknown' });
  return {
    ok: true,
    runId,
    status: typeof r.body.status === 'string' ? r.body.status : 'running',
    ...(typeof r.body.link === 'string' ? { link: r.body.link } : {}),
  };
}

export async function getRun(
  runId: string,
  opts: AmcClientOptions = {},
): Promise<{ ok: true; run: RunState; retryAfter?: number } | AmcReportsFailure> {
  if (!AMC_ID_RE.test(runId)) return badId('run id', runId);
  const sent = await send('GET', `/api/amc/runs/${encodeURIComponent(runId)}`, undefined, 'application/json', opts);
  if ('fail' in sent) return sent.fail;
  const r = await json(sent.res, false);
  if (!r.ok) return r;
  const run = r.body as unknown as RunState;
  if (!Array.isArray(run.kpis)) run.kpis = [];
  if (!Array.isArray(run.sections)) run.sections = [];
  const retryAfter = retryAfterOf(sent.res);
  return { ok: true, run, ...(retryAfter !== undefined ? { retryAfter } : {}) };
}

/** The raw AMC result of a finished run (the app's Export AMC result), bytes unchanged. */
export async function getRunCsv(
  runId: string,
  opts: AmcClientOptions = {},
): Promise<{ ok: true; bytes: Buffer; filename?: string } | AmcReportsFailure> {
  if (!AMC_ID_RE.test(runId)) return badId('run id', runId);
  const sent = await send('GET', `/api/amc/runs/${encodeURIComponent(runId)}/csv`, undefined, 'text/csv', opts);
  if ('fail' in sent) return sent.fail;
  if (!sent.res.ok) return refusal(sent.res, false);
  let bytes: Buffer;
  try {
    bytes = Buffer.from(await sent.res.arrayBuffer());
  } catch {
    return failure('service_error', { friendly: 'The CSV download was cut off. Run the command again.', httpStatus: sent.res.status });
  }
  const filename = filenameFrom(sent.res.headers.get('content-disposition'));
  return { ok: true, bytes, ...(filename ? { filename } : {}) };
}

/** The file name the app suggests, reduced to a safe base name (never a path). */
export function filenameFrom(disposition: string | null): string | undefined {
  if (!disposition) return undefined;
  const star = /(?:^|;)\s*filename\*\s*=\s*(?:UTF-8'')?([^;]+)/i.exec(disposition);
  const plain = /(?:^|;)\s*filename\s*=\s*"?([^";]+)"?/i.exec(disposition);
  let name = star?.[1] ?? plain?.[1];
  if (!name) return undefined;
  try {
    name = decodeURIComponent(name.trim().replace(/^"|"$/g, ''));
  } catch {
    // keep as sent
  }
  const base = name.replace(/^.*[\\/]/, '').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120);
  // A Windows device name (CON.csv, NUL.csv) would write to the device, not a file.
  if (/^(CON|PRN|AUX|NUL|COM\d|LPT\d)(\.|$)/i.test(base)) return undefined;
  return base && base !== '.' && base !== '..' && /\.csv$/i.test(base) ? base : undefined;
}
