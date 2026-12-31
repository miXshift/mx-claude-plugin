/**
 * HTTP client for the /api/context surface of mx-legacy-auth.
 *
 * Mirrors the datahub request pattern from lib/data/query-runner.ts —
 * bearer from getValidAccessToken, force-refresh-once on a mid-session 401,
 * AbortSignal timeouts, network failures classified as 'host_unreachable' —
 * but supports GET and PUT (the query-runner helper is POST-only and stays
 * untouched).
 *
 * Wire contract (FROZEN; the service is built against it in parallel):
 *
 *   GET /api/context/manifest
 *     → 200 { ok:true, brands:[{ brand_slug, docs:[...] }] }
 *   GET /api/context/doc?brand=<slug>&type=<doc_type>[&name=<corpus_name>]
 *     → 200 { ok:true, doc:{...} } | 404 { ok:false, kind:'not_found', friendly }
 *   PUT /api/context/doc  { brand_slug, doc_type, corpus_name?, content,
 *                           base_revision?, sensitivity?, source_ref? }
 *     → 200 { ok:true, status:'created'|'updated'|'noop', revision }
 *     | 409 { ok:false, kind:'revision_conflict', friendly, server:{...} }
 *     | 403 { ok:false, kind:'insufficient_scope', friendly }
 *     | 400 { ok:false, kind:'bad_params'|'too_large', friendly }
 *     | 400 { kind:'bad_params', issues:[{ path:['doc_type'], ... }] }
 *                                  (older service: it does not know the type)
 *   PUT /api/context/assignments  { op:'add'|'remove', brand_slug, role }
 *     → 200 { ok:true }   (actor defaults server-side to the caller)
 *     | 403 { ok:false, kind:'insufficient_scope', friendly }
 *     | 400 { ok:false, kind:'bad_params', friendly }
 *
 * Brand retire (slice 1; additive, safe against an older service):
 *
 *   GET /api/context/manifest?lifecycle=active|all
 *     → every brand entry MAY carry lifecycle:{ state, changed_at,
 *       changed_by, surface, reason_code } and the envelope MAY carry
 *       retired_count. An older service ignores the param and sends
 *       neither: absent lifecycle = active. The plugin always asks for
 *       `all` (see fetchManifest).
 *   POST /api/context/lifecycle  { brand_slug, action:'retire'|'restore',
 *                                  reason_code?, note?, on_behalf_of? }
 *     → 200 { brand_slug, state, changed, at, event_id? }
 *     | 404 { error:'unknown_brand' }   (no shared context for that slug)
 *     | 404/405 anything else           (older service: retire unsupported)
 *     | 400 validation | 403 without context:write
 *
 * Revision history (mx-ops#651; additive, read-only, safe against an older
 * service):
 *
 *   GET /api/context/revisions?brand=&type=[&name=][&limit=1..200][&before=n]
 *     → 200 { ok:true, brand_slug, doc_type, corpus_name?, head_revision,
 *             has_more, revisions:[{ revision, op, base_revision,
 *             content_hash, actor, client_id, source_ref?, created_at }] }
 *   GET /api/context/revisions?brand=&type=[&name=]&rev=<n>
 *     → 200 { ok:true, doc:{ ...one revision, content, head_revision } }
 *     | 404 { kind:'not_found' }            (no such doc)
 *     | 404 { kind:'revision_not_found', head_revision }
 *     | 400 { kind:'bad_params' } | 502 { kind:'corpus_unavailable' }
 *     | 404 { kind:'unknown' } / 405        (older service: route missing)
 */

import { loadCredentials, getValidAccessToken } from '../auth/credentials.js';
import { intentHeader } from '../auth/intent.js';
import { networkErrorMessage } from '../net/classify.js';
import { resolveApiBaseHost } from '../net/api-base.js';
import type {
  ContextSyncFailure,
  ContextSyncFailureKind,
  ConflictServerDoc,
  DocType,
  DspAdvertiserLookupResult,
  AmcInstanceLookupResult,
  FetchDocResult,
  FetchManifestResult,
  FetchRevisionResult,
  ListRevisionsResult,
  RevisionFailure,
  WireRevisionDoc,
  WireRevisionList,
  PutDocInput,
  PutDocResult,
  LifecycleFailureKind,
  ManifestLifecycleFilter,
  SetBrandLifecycleInput,
  SetBrandLifecycleResult,
  WireDoc,
  WireManifestBrand,
} from './types.js';

/** Text docs are ≤1MB; a comfortable request budget. */
export const TEXT_DOC_TIMEOUT_MS = 30_000;
/** Corpus docs can be up to 10MB; give the transfer real room. */
export const CORPUS_TIMEOUT_MS = 120_000;
/** Assignment mirroring is best-effort inside interactive commands — a
 *  hung host must not stall `brand key add`. Matched to the other
 *  best-effort side-channels (autosync + ads-emit both 2s): in `--json`
 *  mode the mirror is awaited before the JSON is written, so this bounds the
 *  worst-case stdout stall on a reachable-but-hanging host to ~2s, not 10s. */
export const ASSIGNMENT_TIMEOUT_MS = 2_000;
/** Retire/restore is one small interactive write; a hung host should fail
 *  the command in seconds, not the 30s text-doc budget. */
export const LIFECYCLE_TIMEOUT_MS = 15_000;
/** The DSP advertiser lookup is one small fresh read. */
export const DSP_LOOKUP_TIMEOUT_MS = 15_000;
/** The AMC instance lookup is one small fresh read. */
export const AMC_LOOKUP_TIMEOUT_MS = 15_000;

class ContextSyncNetworkError extends Error {
  /** Sandbox-aware, doctor-pointing text classified from the raw fetch
   *  failure at the point it was thrown (see authedRequest's doFetch) —
   *  computed there because this class itself only carries a flattened
   *  string message, losing the `.cause` classify.ts needs. */
  readonly friendly: string;
  constructor(msg: string, friendly: string) {
    super(msg);
    this.name = 'ContextSyncNetworkError';
    this.friendly = friendly;
  }
}

/** Body for PUT /api/context/assignments (the P1 person→brand assignment
 *  table; recorded, not enforced). `role: 'key'` mirrors the local
 *  key-brand list; the acting person defaults server-side to the caller. */
export interface AssignmentInput {
  op: 'add' | 'remove';
  brand_slug: string;
  role: 'key';
}

export type PutAssignmentResult = { ok: true } | ContextSyncFailure;

export interface FetchManifestOptions {
  /** Defaults to 'all': retired brands are listed WITH their lifecycle field,
   *  so no caller of this client ever mistakes a retired brand for a deleted
   *  one, whatever default the service picks for other clients. */
  lifecycle?: ManifestLifecycleFilter;
}

export interface ContextSyncClient {
  fetchManifest(options?: FetchManifestOptions): Promise<FetchManifestResult>;
  fetchDoc(
    brandSlug: string,
    docType: DocType,
    corpusName?: string,
  ): Promise<FetchDocResult>;
  putDoc(input: PutDocInput): Promise<PutDocResult>;
  putAssignment(input: AssignmentInput): Promise<PutAssignmentResult>;
  /**
   * POST /api/context/lifecycle (brand retire/restore). Optional in the TYPE
   * only so the many pre-existing test doubles of this interface stay valid;
   * the real client below always implements it, and callers treat a missing
   * method as "not supported".
   */
  setBrandLifecycle?(input: SetBrandLifecycleInput): Promise<SetBrandLifecycleResult>;
  /**
   * GET /api/context/dsp-advertisers?id=<digits>: which brands declare this
   * DSP advertiser. Optional in the TYPE only (older test doubles); a missing
   * method reads as "not supported".
   */
  lookupDspAdvertiser?(advertiserId: string): Promise<DspAdvertiserLookupResult>;
  /**
   * GET /api/context/amc-instances?id=<instance id>: which brands declare this
   * AMC instance. Optional in the TYPE only; a missing method reads as "not supported".
   */
  lookupAmcInstance?(instanceId: string): Promise<AmcInstanceLookupResult>;
  /**
   * GET /api/context/revisions (mx-ops#651): a doc's earlier revisions, newest
   * first, without content. Optional in the TYPE only; a missing method reads
   * as "not supported".
   */
  listRevisions?(
    brandSlug: string,
    docType: DocType,
    corpusName: string | undefined,
    page?: { limit?: number; before?: number },
  ): Promise<ListRevisionsResult>;
  /** GET /api/context/revisions?rev=<n>: one revision with its content. Optional in the TYPE only. */
  fetchRevision?(
    brandSlug: string,
    docType: DocType,
    corpusName: string | undefined,
    revision: number,
  ): Promise<FetchRevisionResult>;
}

export interface ContextSyncClientOptions {
  dataDirOverride?: string;
  /** Injectable for tests; defaults to global fetch. */
  fetchImpl?: typeof fetch;
}

/**
 * Build a client bound to the stored credentials' api_base. The api_base is
 * resolved lazily per request (never hardcoded — creds may not exist yet at
 * construction, and the error message should surface at call time).
 */
export function createContextSyncClient(
  options: ContextSyncClientOptions = {},
): ContextSyncClient {
  const { dataDirOverride } = options;
  const fetchImpl = options.fetchImpl ?? fetch;

  /**
   * Perform one authed GET/PUT with force-refresh-once-on-401 semantics.
   * Throws ContextSyncNetworkError on transport failure and a plain Error
   * when no credentials exist or the session can't be refreshed.
   */
  async function authedRequest(
    method: 'GET' | 'PUT' | 'POST',
    path: string,
    body: unknown,
    timeoutMs: number,
  ): Promise<Response> {
    const apiBase = await resolveApiBase(dataDirOverride);

    const doFetch = async (bearer: string): Promise<Response> => {
      try {
        return await fetchImpl(`${apiBase}${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${bearer}`,
            ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
            ...intentHeader(),
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        // Classify HERE, while `err` still carries the raw fetch failure
        // shape (undici's `.cause` with its `code`/`message`) —
        // ContextSyncNetworkError below flattens to a plain string, and by
        // the time failureFromException catches it that shape is gone.
        const friendly = networkErrorMessage(err, resolveApiBaseHost(apiBase));
        throw new ContextSyncNetworkError(message, friendly);
      }
    };

    let token = await getValidAccessToken(dataDirOverride);
    let res = await doFetch(token);

    // Mid-session 401: token looked fresh client-side but the server
    // rejected it. Force-refresh and retry exactly once.
    if (res.status === 401) {
      token = await getValidAccessToken(dataDirOverride, true);
      res = await doFetch(token);
      if (res.status === 401) {
        throw new Error(
          'Your MixShift session expired and could not be refreshed. ' +
            'Run `mixshift auth login` to re-authenticate.',
        );
      }
    }
    return res;
  }

  return {
    async fetchManifest(options: FetchManifestOptions = {}): Promise<FetchManifestResult> {
      try {
        const lifecycle: ManifestLifecycleFilter = options.lifecycle ?? 'all';
        const res = await authedRequest(
          'GET',
          `/api/context/manifest?lifecycle=${lifecycle}`,
          undefined,
          TEXT_DOC_TIMEOUT_MS,
        );
        const json = await parseEnvelope(res);
        if (json.ok === true && Array.isArray(json.brands)) {
          return {
            ok: true,
            brands: json.brands as WireManifestBrand[],
            ...(typeof json.retired_count === 'number'
              ? { retired_count: json.retired_count }
              : {}),
          };
        }
        return failureFromEnvelope(json, res.status);
      } catch (err) {
        return failureFromException(err);
      }
    },

    async fetchDoc(
      brandSlug: string,
      docType: DocType,
      corpusName?: string,
    ): Promise<FetchDocResult> {
      try {
        const params = new URLSearchParams({ brand: brandSlug, type: docType });
        if (corpusName !== undefined) params.set('name', corpusName);
        const timeoutMs = docType === 'corpus' ? CORPUS_TIMEOUT_MS : TEXT_DOC_TIMEOUT_MS;
        const res = await authedRequest(
          'GET',
          `/api/context/doc?${params.toString()}`,
          undefined,
          timeoutMs,
        );
        const json = await parseEnvelope(res);
        if (json.ok === true && typeof json.doc === 'object' && json.doc !== null) {
          return { ok: true, doc: json.doc as WireDoc };
        }
        const failure = failureFromEnvelope(json, res.status);
        return readRefusesDocType(json, res.status, docType)
          ? { ...failure, kind: 'unsupported_doc_type' }
          : failure;
      } catch (err) {
        return failureFromException(err);
      }
    },

    async putDoc(input: PutDocInput): Promise<PutDocResult> {
      try {
        const timeoutMs =
          input.doc_type === 'corpus' ? CORPUS_TIMEOUT_MS : TEXT_DOC_TIMEOUT_MS;
        const res = await authedRequest('PUT', '/api/context/doc', input, timeoutMs);
        const json = await parseEnvelope(res);
        if (
          json.ok === true &&
          (json.status === 'created' || json.status === 'updated' || json.status === 'noop') &&
          typeof json.revision === 'number'
        ) {
          return { ok: true, status: json.status, revision: json.revision };
        }
        const failure = failureFromEnvelope(json, res.status);
        return refusesDocType(json, res.status) ? { ...failure, kind: 'unsupported_doc_type' } : failure;
      } catch (err) {
        return failureFromException(err);
      }
    },

    async putAssignment(input: AssignmentInput): Promise<PutAssignmentResult> {
      try {
        const res = await authedRequest(
          'PUT',
          '/api/context/assignments',
          input,
          ASSIGNMENT_TIMEOUT_MS,
        );
        const json = await parseEnvelope(res);
        if (json.ok === true) return { ok: true };
        return failureFromEnvelope(json, res.status);
      } catch (err) {
        return failureFromException(err);
      }
    },

    async setBrandLifecycle(input: SetBrandLifecycleInput): Promise<SetBrandLifecycleResult> {
      try {
        const res = await authedRequest(
          'POST',
          '/api/context/lifecycle',
          input,
          LIFECYCLE_TIMEOUT_MS,
        );
        const json = await parseEnvelope(res);
        return lifecycleResultFrom(json, res.status, input.brand_slug);
      } catch (err) {
        return failureFromException(err);
      }
    },

    async lookupDspAdvertiser(advertiserId: string): Promise<DspAdvertiserLookupResult> {
      try {
        const res = await authedRequest(
          'GET',
          `/api/context/dsp-advertisers?id=${encodeURIComponent(advertiserId)}`,
          undefined,
          DSP_LOOKUP_TIMEOUT_MS,
        );
        const json = await parseEnvelope(res);
        return dspLookupResultFrom(json, res.status, advertiserId);
      } catch (err) {
        return failureFromException(err);
      }
    },

    async lookupAmcInstance(instanceId: string): Promise<AmcInstanceLookupResult> {
      try {
        const res = await authedRequest(
          'GET',
          `/api/context/amc-instances?id=${encodeURIComponent(instanceId)}`,
          undefined,
          AMC_LOOKUP_TIMEOUT_MS,
        );
        const json = await parseEnvelope(res);
        return amcLookupResultFrom(json, res.status, instanceId);
      } catch (err) {
        return failureFromException(err);
      }
    },

    async listRevisions(
      brandSlug: string,
      docType: DocType,
      corpusName: string | undefined,
      page: { limit?: number; before?: number } = {},
    ): Promise<ListRevisionsResult> {
      try {
        const params = new URLSearchParams({ brand: brandSlug, type: docType });
        if (corpusName !== undefined) params.set('name', corpusName);
        if (page.limit !== undefined) params.set('limit', String(page.limit));
        if (page.before !== undefined) params.set('before', String(page.before));
        const res = await authedRequest(
          'GET',
          `/api/context/revisions?${params.toString()}`,
          undefined,
          TEXT_DOC_TIMEOUT_MS,
        );
        const json = await parseEnvelope(res);
        if (readRefusesDocType(json, res.status, docType)) return DOC_TYPE_UNSUPPORTED;
        return revisionListResultFrom(json, res.status);
      } catch (err) {
        return failureFromException(err);
      }
    },

    async fetchRevision(
      brandSlug: string,
      docType: DocType,
      corpusName: string | undefined,
      revision: number,
    ): Promise<FetchRevisionResult> {
      try {
        const params = new URLSearchParams({ brand: brandSlug, type: docType });
        if (corpusName !== undefined) params.set('name', corpusName);
        params.set('rev', String(revision));
        const timeoutMs = docType === 'corpus' ? CORPUS_TIMEOUT_MS : TEXT_DOC_TIMEOUT_MS;
        const res = await authedRequest(
          'GET',
          `/api/context/revisions?${params.toString()}`,
          undefined,
          timeoutMs,
        );
        const json = await parseEnvelope(res);
        if (readRefusesDocType(json, res.status, docType)) return DOC_TYPE_UNSUPPORTED;
        return revisionDocResultFrom(json, res.status);
      } catch (err) {
        return failureFromException(err);
      }
    },
  };
}

const DOC_TYPE_UNSUPPORTED_MESSAGE =
  'The MixShift service does not store this file yet, so it has no saved revisions. ' +
  'Nothing was changed. Try again after the service is updated.';

const DOC_TYPE_UNSUPPORTED: RevisionFailure = {
  ok: false,
  kind: 'unsupported',
  message: DOC_TYPE_UNSUPPORTED_MESSAGE,
  friendly: DOC_TYPE_UNSUPPORTED_MESSAGE,
  http_status: 400,
};

/**
 * A doc or revisions read of a doc type the service predates. That refusal carries no
 * `issues`, only a sentence listing the types it knows ("... type one of:
 * context, narrative, ..."), so the type missing from that list is the tell.
 */
function readRefusesDocType(json: WireEnvelope, httpStatus: number, docType: DocType): boolean {
  if (httpStatus !== 400 || json.kind !== 'bad_params') return false;
  const known = /type one of: ([a-z_, ]+)/.exec(json.friendly ?? '')?.[1];
  return known !== undefined && !known.split(',').some((t) => t.trim() === docType);
}

/** Said when the service answers the revisions route as an unknown route. */
export const REVISIONS_UNSUPPORTED_MESSAGE =
  'Revision history is not available on this MixShift service yet (it answered the ' +
  'revisions request as an unknown route). Nothing was changed. Try again after the ' +
  'service is updated.';

/**
 * The failure half of both revisions reads (exported for tests). The 404s are
 * told apart by kind: `not_found` (no such doc) and `revision_not_found` come
 * from a service that has the route; a 404 with kind `unknown` (or no kind),
 * or a 405, is a service that predates it. That one must read as "not
 * available yet", never as "no such doc" or "no such revision".
 */
export function revisionFailureFrom(json: WireEnvelope, httpStatus: number): RevisionFailure {
  if (httpStatus === 404 && json.kind === 'revision_not_found') {
    const friendly = json.friendly ?? 'This doc has no such revision.';
    return {
      ok: false,
      kind: 'revision_not_found',
      message: friendly,
      friendly,
      http_status: httpStatus,
      ...(typeof json.head_revision === 'number' ? { head_revision: json.head_revision } : {}),
    };
  }
  if (json.kind === 'corpus_unavailable') {
    const friendly =
      json.friendly ??
      'That revision of the corpus file cannot be read: its stored file is no longer available.';
    return { ok: false, kind: 'corpus_unavailable', message: friendly, friendly, http_status: httpStatus };
  }
  if ((httpStatus === 404 && json.kind !== 'not_found') || httpStatus === 405) {
    return {
      ok: false,
      kind: 'unsupported',
      message: REVISIONS_UNSUPPORTED_MESSAGE,
      friendly: REVISIONS_UNSUPPORTED_MESSAGE,
      http_status: httpStatus,
    };
  }
  const base = failureFromEnvelope(json, httpStatus);
  return {
    ok: false,
    kind: base.kind,
    message: base.message,
    friendly: base.friendly,
    http_status: httpStatus,
  };
}

const OFF_CONTRACT_REVISIONS =
  'The MixShift service answered the revisions request in a shape this plugin does not recognize.';

function isRevisionMeta(r: unknown): boolean {
  if (typeof r !== 'object' || r === null) return false;
  const o = r as Record<string, unknown>;
  return (
    typeof o.revision === 'number' &&
    typeof o.content_hash === 'string' &&
    typeof o.created_at === 'string'
  );
}

/** Map a GET /api/context/revisions list response onto a result (exported for tests). */
export function revisionListResultFrom(json: WireEnvelope, httpStatus: number): ListRevisionsResult {
  if (httpStatus >= 200 && httpStatus < 300 && json.ok === true) {
    if (
      typeof json.head_revision === 'number' &&
      typeof json.has_more === 'boolean' &&
      Array.isArray(json.revisions) &&
      json.revisions.every(isRevisionMeta)
    ) {
      const list = json as unknown as WireRevisionList;
      return {
        ok: true,
        brand_slug: list.brand_slug,
        doc_type: list.doc_type,
        ...(list.corpus_name !== undefined ? { corpus_name: list.corpus_name } : {}),
        head_revision: list.head_revision,
        has_more: list.has_more,
        revisions: list.revisions,
      };
    }
    return {
      ok: false,
      kind: 'unknown',
      message: OFF_CONTRACT_REVISIONS,
      friendly: OFF_CONTRACT_REVISIONS,
      http_status: httpStatus,
    };
  }
  return revisionFailureFrom(json, httpStatus);
}

/** Map a GET /api/context/revisions?rev=<n> response onto a result (exported for tests). */
export function revisionDocResultFrom(json: WireEnvelope, httpStatus: number): FetchRevisionResult {
  if (httpStatus >= 200 && httpStatus < 300 && json.ok === true) {
    const doc = json.doc as Partial<WireRevisionDoc> | undefined;
    if (
      doc !== undefined &&
      isRevisionMeta(doc) &&
      typeof doc.content === 'string' &&
      typeof doc.head_revision === 'number'
    ) {
      return { ok: true, doc: doc as WireRevisionDoc };
    }
    return {
      ok: false,
      kind: 'unknown',
      message: OFF_CONTRACT_REVISIONS,
      friendly: OFF_CONTRACT_REVISIONS,
      http_status: httpStatus,
    };
  }
  return revisionFailureFrom(json, httpStatus);
}

/**
 * Map a POST /api/context/lifecycle response onto a result (exported for
 * tests). The two 404s are told apart by BODY, not status: the service that
 * knows brand retire answers an unknown slug with {error:'unknown_brand'},
 * while a service that predates it answers the unknown ROUTE with its
 * generic 404 (or a 405). That one must read as "not available on this
 * service yet", never as "no such brand".
 */
export function lifecycleResultFrom(
  json: WireEnvelope,
  httpStatus: number,
  requestedSlug: string,
): SetBrandLifecycleResult {
  const isUnknownBrand = json.error === 'unknown_brand' || json.kind === 'unknown_brand';
  if (httpStatus >= 200 && httpStatus < 300) {
    if (
      (json.state === 'active' || json.state === 'retired') &&
      typeof json.changed === 'boolean'
    ) {
      return {
        ok: true,
        brand_slug: typeof json.brand_slug === 'string' ? json.brand_slug : requestedSlug,
        state: json.state,
        changed: json.changed,
        at: typeof json.at === 'string' ? json.at : new Date().toISOString(),
        ...(typeof json.event_id === 'string' ? { event_id: json.event_id } : {}),
      };
    }
    return lifecycleFailure(
      'unknown',
      'The MixShift service answered in a shape this plugin does not recognize. ' +
        'Run `mixshift brand list --all` to see whether the brand changed.',
      httpStatus,
    );
  }
  if (isUnknownBrand) {
    return lifecycleFailure(
      'unknown_brand',
      `Your team has no shared brand context for "${requestedSlug}". Check the slug: ` +
        '`mixshift brand list --all` lists every brand you can access, and ' +
        '`mixshift context status` lists the brands set up on this computer. A brand ' +
        'has shared brand context once its brand setup has been run.',
      httpStatus,
    );
  }
  if (httpStatus === 404 || httpStatus === 405) {
    return lifecycleFailure(
      'unsupported',
      'Retiring a brand is not available on this MixShift service yet. Nothing was changed. ' +
        'Try again after the service is updated.',
      httpStatus,
    );
  }
  const base = failureFromEnvelope(
    {
      ...json,
      // The lifecycle route may answer with a bare {error:'...'} code; keep it
      // as the message when no friendly text came with it.
      ...(json.friendly === undefined &&
      json.message === undefined &&
      typeof json.error === 'string'
        ? { message: json.error }
        : {}),
    },
    httpStatus,
  );
  const friendly =
    httpStatus === 403 && json.friendly === undefined
      ? 'This sign-in is not allowed to change your team\'s shared brand context. ' +
        'Sign in with an account that can edit brand context, or ask your MixShift admin.'
      : base.friendly;
  return {
    ok: false,
    kind: httpStatus === 403 && base.kind === 'unknown' ? 'insufficient_scope' : base.kind,
    message: base.message,
    friendly,
    http_status: httpStatus,
  };
}

/**
 * Map a GET /api/context/dsp-advertisers response onto a result (exported for
 * tests). A 404/405 is a service that predates the route: `unsupported`.
 * Any answer that is not the documented shape is a failure, never "no brand".
 */
export function dspLookupResultFrom(
  json: WireEnvelope,
  httpStatus: number,
  advertiserId: string,
): DspAdvertiserLookupResult {
  if (httpStatus >= 200 && httpStatus < 300 && json.ok === true && Array.isArray(json.advertisers)) {
    const entry = (json.advertisers as unknown[]).find(
      (a): a is { advertiser_id: string; brands?: unknown } =>
        typeof a === 'object' &&
        a !== null &&
        (a as { advertiser_id?: unknown }).advertiser_id === advertiserId,
    );
    if (!entry) {
      // The contract answers `brands: []` for an id no brand declares. No entry at all
      // is an off-contract answer: unknown, never "no brand".
      const m = 'The MixShift service answered the DSP advertiser lookup without an entry for this advertiser.';
      return { ok: false, kind: 'unknown', message: m, friendly: m, http_status: httpStatus };
    }
    if (
      !Array.isArray(entry.brands) ||
      !entry.brands.every((b): b is string => typeof b === 'string' && b.length > 0)
    ) {
      return {
        ok: false,
        kind: 'unknown',
        message: 'The MixShift service answered the DSP advertiser lookup in a shape this plugin does not recognize.',
        friendly: 'The MixShift service answered the DSP advertiser lookup in a shape this plugin does not recognize.',
        http_status: httpStatus,
      };
    }
    return { ok: true, advertiser_id: advertiserId, brands: [...new Set(entry.brands)].sort() };
  }
  if (httpStatus === 404 || httpStatus === 405) {
    const friendly =
      'This MixShift service does not support the DSP advertiser lookup yet. Nothing was changed. ' +
      'Try again after the service is updated.';
    return { ok: false, kind: 'unsupported', message: friendly, friendly, http_status: httpStatus };
  }
  const base = failureFromEnvelope(json, httpStatus);
  return {
    ok: false,
    kind: base.kind,
    message: base.message,
    friendly: base.friendly,
    http_status: httpStatus,
  };
}

/**
 * Map a GET /api/context/amc-instances response onto a result (exported for
 * tests). Same rules as dspLookupResultFrom: a 404/405 is `unsupported`; any
 * answer that is not the documented shape is a failure, never "no brand".
 */
export function amcLookupResultFrom(
  json: WireEnvelope,
  httpStatus: number,
  instanceId: string,
): AmcInstanceLookupResult {
  if (httpStatus >= 200 && httpStatus < 300 && json.ok === true && Array.isArray(json.instances)) {
    const entry = (json.instances as unknown[]).find(
      (a): a is { instance_id: string; brands?: unknown } =>
        typeof a === 'object' && a !== null && (a as { instance_id?: unknown }).instance_id === instanceId,
    );
    if (!entry) {
      const m = 'The MixShift service answered the AMC instance lookup without an entry for this instance.';
      return { ok: false, kind: 'unknown', message: m, friendly: m, http_status: httpStatus };
    }
    if (
      !Array.isArray(entry.brands) ||
      !entry.brands.every((b): b is string => typeof b === 'string' && b.length > 0)
    ) {
      const m = 'The MixShift service answered the AMC instance lookup in a shape this plugin does not recognize.';
      return { ok: false, kind: 'unknown', message: m, friendly: m, http_status: httpStatus };
    }
    return { ok: true, instance_id: instanceId, brands: [...new Set(entry.brands)].sort() };
  }
  if (httpStatus === 404 || httpStatus === 405) {
    const friendly =
      'This MixShift service does not support the AMC instance lookup yet. Nothing was changed. ' +
      'Try again after the service is updated.';
    return { ok: false, kind: 'unsupported', message: friendly, friendly, http_status: httpStatus };
  }
  const base = failureFromEnvelope(json, httpStatus);
  return { ok: false, kind: base.kind, message: base.message, friendly: base.friendly, http_status: httpStatus };
}

function lifecycleFailure(
  kind: LifecycleFailureKind,
  friendly: string,
  httpStatus: number,
): SetBrandLifecycleResult {
  return { ok: false, kind, message: friendly, friendly, http_status: httpStatus };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Resolve the service base URL from the stored credentials (datahub block
 * wins; service block covers unattended installs). Never hardcodes the URL —
 * DEFAULT_API_BASE is only baked in at sign-in time (lib/net/api-base.ts).
 */
async function resolveApiBase(dataDirOverride?: string): Promise<string> {
  const { credentials } = await loadCredentials(dataDirOverride);
  const apiBase = credentials?.datahub?.api_base ?? credentials?.service?.api_base;
  if (!apiBase) {
    throw new Error(
      'No credentials found. Run `mixshift auth login` to sign in, or ' +
        '`mixshift auth service-setup` to configure a service credential ' +
        'for unattended runs.',
    );
  }
  return apiBase;
}

export interface WireEnvelope {
  ok?: boolean;
  kind?: string;
  friendly?: string;
  message?: string;
  server?: ConflictServerDoc;
  brands?: unknown;
  /** GET /api/context/dsp-advertisers. */
  advertisers?: unknown;
  /** GET /api/context/amc-instances. */
  instances?: unknown;
  doc?: unknown;
  status?: string;
  revision?: unknown;
  /** Validation refusals: which body fields were refused, and why. */
  issues?: unknown;
  /** Manifest (brand retire): how many of the tenant's brands are retired. */
  retired_count?: unknown;
  /** POST /api/context/lifecycle fields. */
  error?: unknown;
  brand_slug?: unknown;
  state?: unknown;
  changed?: unknown;
  at?: unknown;
  event_id?: unknown;
  /** GET /api/context/revisions fields. */
  head_revision?: unknown;
  has_more?: unknown;
  revisions?: unknown;
}

async function parseEnvelope(res: Response): Promise<WireEnvelope> {
  try {
    return (await res.json()) as WireEnvelope;
  } catch {
    return {};
  }
}

const KNOWN_FAILURE_KINDS: ReadonlySet<string> = new Set([
  'not_found',
  'revision_conflict',
  'insufficient_scope',
  'bad_params',
  'too_large',
]);

/**
 * A 400 whose ONLY complaint is the doc_type. The plugin sends doc types from
 * its own closed list, so this is a service that predates the type, never a
 * bad request. Any other refused field stays a plain bad_params.
 */
function refusesDocType(json: WireEnvelope, httpStatus: number): boolean {
  if (httpStatus !== 400 || json.kind !== 'bad_params') return false;
  if (!Array.isArray(json.issues) || json.issues.length === 0) return false;
  return json.issues.every((issue: unknown) => {
    const path = (issue as { path?: unknown } | null)?.path;
    return Array.isArray(path) && path.length === 1 && path[0] === 'doc_type';
  });
}

function failureFromEnvelope(json: WireEnvelope, httpStatus: number): ContextSyncFailure {
  const kind: ContextSyncFailureKind =
    json.kind !== undefined && KNOWN_FAILURE_KINDS.has(json.kind)
      ? (json.kind as ContextSyncFailureKind)
      : 'unknown';
  const friendly =
    json.friendly ?? json.message ?? `Context service returned HTTP ${httpStatus}.`;
  return {
    ok: false,
    kind,
    message: json.message ?? friendly,
    friendly,
    ...(kind === 'revision_conflict' && json.server ? { server: json.server } : {}),
  };
}

function failureFromException(err: unknown): ContextSyncFailure {
  if (err instanceof ContextSyncNetworkError) {
    return {
      ok: false,
      kind: 'host_unreachable',
      message: err.message,
      // Sandbox-aware + doctor-pointing (classified in authedRequest, where
      // the raw fetch failure's shape was still intact).
      friendly: err.friendly,
    };
  }
  const message = err instanceof Error ? err.message : String(err);
  return { ok: false, kind: 'unknown', message, friendly: message };
}
