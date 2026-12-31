/**
 * Shared types for org-context sync (`mixshift context ...`).
 *
 * The server (mx-legacy-auth, /api/context/*) is the source of truth for
 * org-shared brand context docs; the local files under
 * ~/.mixshift/clients/<brand>/ are the cache the skills read. These types
 * cover both sides:
 *
 *   - LocalDoc          — one enumerated local file (see local.ts)
 *   - Wire*             — the frozen /api/context wire contract
 *   - DocVerdict        — per-doc comparison result (see engine.ts)
 *   - DocActionResult   — per-doc outcome of a pull/push/sync/migrate
 */

// ---------------------------------------------------------------------------
// Doc identity
// ---------------------------------------------------------------------------

/** Text doc types with a fixed filename in the brand dir. */
export type TextDocType = 'context' | 'narrative' | 'brain' | 'config' | 'research';

/** Wire doc_type enum (frozen contract). */
export type DocType = TextDocType | 'corpus';

/**
 * Stable per-brand doc key. Text docs use their doc_type verbatim; corpus
 * docs are namespaced by filename so `corpora/tone.md` and `corpora/faq.md`
 * track independently in the state ledger.
 */
export type DocKey = TextDocType | `corpus/${string}`;

/** One local file mapped into the doc space. Content is the VERBATIM file
 *  text — never re-serialized — so the AM's YAML formatting survives sync. */
export interface LocalDoc {
  key: DocKey;
  docType: DocType;
  corpusName?: string;
  /** Absolute path of the local file. */
  path: string;
  content: string;
  /** sha256 hex (lowercase) over the utf8 content bytes. */
  hash: string;
}

// ---------------------------------------------------------------------------
// Wire contract (FROZEN — mirror of the /api/context service)
// ---------------------------------------------------------------------------

export interface WireManifestDoc {
  doc_type: DocType;
  corpus_name?: string;
  revision: number;
  content_hash: string;
  sensitivity: string;
  updated_at: string;
  updated_by_actor: string;
}

/**
 * Brand lifecycle (brand retire, slice 1). A brand is `active` unless a
 * teammate retired it; the service stores that as reserved timeline events
 * and reports the latest one here. Retiring never deletes docs, revisions,
 * timeline history, Amazon accounts or warehouse data.
 */
export type BrandLifecycleState = 'active' | 'retired';

/** `lifecycle` query param of GET /api/context/manifest. The plugin always
 *  asks for `all` so retired brands stay visible (with the field) to the
 *  code that must know about them: bulk-sync skip lines, slug reservation,
 *  preflight warnings. */
export type ManifestLifecycleFilter = 'active' | 'all';

export interface WireBrandLifecycle {
  state: BrandLifecycleState;
  changed_at: string | null;
  changed_by: string | null;
  surface: string | null;
  reason_code: string | null;
}

export interface WireManifestBrand {
  brand_slug: string;
  docs: WireManifestDoc[];
  /**
   * OPTIONAL: a MixShift service older than brand retire sends no
   * `lifecycle` field at all. Absent always means `active`.
   */
  lifecycle?: WireBrandLifecycle;
}

/** Reason codes accepted by POST /api/context/lifecycle (retire only). */
export const RETIRE_REASON_CODES = ['client_left', 'duplicate', 'superseded', 'other'] as const;
export type RetireReasonCode = (typeof RETIRE_REASON_CODES)[number];

export type BrandLifecycleAction = 'retire' | 'restore';

/** Body of POST /api/context/lifecycle. Identity is NEVER sent: the service
 *  records the verified caller. `on_behalf_of` is free text, recorded as
 *  claimed. */
export interface SetBrandLifecycleInput {
  brand_slug: string;
  action: BrandLifecycleAction;
  reason_code?: RetireReasonCode;
  note?: string;
  on_behalf_of?: string;
}

/**
 * Failure kinds specific to the lifecycle endpoint, on top of the shared
 * ones:
 *   unknown_brand — 404 {error:'unknown_brand'}: the team has no shared
 *                   brand context for that slug.
 *   unsupported   — a 404/405 WITHOUT unknown_brand: the MixShift service
 *                   predates brand retire (old gateway).
 */
export type LifecycleFailureKind = ContextSyncFailureKind | 'unknown_brand' | 'unsupported';

export type SetBrandLifecycleResult =
  | {
      ok: true;
      brand_slug: string;
      state: BrandLifecycleState;
      /** false = the brand was already in that state; nothing was recorded. */
      changed: boolean;
      at: string;
      event_id?: string;
    }
  | {
      ok: false;
      kind: LifecycleFailureKind;
      message: string;
      friendly: string;
      http_status?: number;
    };

export interface WireDoc {
  brand_slug: string;
  doc_type: DocType;
  corpus_name?: string;
  revision: number;
  content_hash: string;
  content: string;
  sensitivity: string;
  source_ref?: string;
  updated_at: string;
  updated_by_actor: string;
}

export interface PutDocInput {
  brand_slug: string;
  doc_type: DocType;
  corpus_name?: string;
  content: string;
  base_revision?: number;
  sensitivity?: string;
  source_ref?: string;
}

/** The 409 envelope's `server` block — current server-side head. */
export interface ConflictServerDoc {
  revision: number;
  content: string;
  content_hash: string;
  updated_at: string;
  updated_by_actor: string;
}

// ---------------------------------------------------------------------------
// Client result envelopes (see client.ts)
// ---------------------------------------------------------------------------

export type ContextSyncFailureKind =
  | 'not_found'
  | 'revision_conflict'
  | 'insufficient_scope'
  | 'bad_params'
  | 'too_large'
  /** Doc reads and PUT: the MixShift service predates this doc type (mx-ops#903). */
  | 'unsupported_doc_type'
  | 'host_unreachable'
  | 'unknown';

export interface ContextSyncFailure {
  ok: false;
  kind: ContextSyncFailureKind;
  /** Raw message (server `friendly` when present, else transport detail). */
  message: string;
  /** User-facing message. */
  friendly: string;
  /** kind 'revision_conflict' only: the server's current head. */
  server?: ConflictServerDoc;
}

export type FetchManifestResult =
  | {
      ok: true;
      brands: WireManifestBrand[];
      /** Present on a service that knows brand retire; absent on older ones. */
      retired_count?: number;
    }
  | ContextSyncFailure;

/**
 * GET /api/context/dsp-advertisers?id=<digits>: which brands' context declares
 * a DSP advertiser id. `brands` is empty when none does. `unsupported` is a
 * 404/405 from a service that predates the route.
 */
export type DspAdvertiserLookupResult =
  | { ok: true; advertiser_id: string; brands: string[] }
  | {
      ok: false;
      kind: ContextSyncFailureKind | 'unsupported';
      message: string;
      friendly: string;
      http_status?: number;
    };

/**
 * GET /api/context/amc-instances?id=<instance id>: which brands' context
 * declares an AMC instance id. `brands` is empty when none does. `unsupported`
 * is a 404/405 from a service that predates the route.
 */
export type AmcInstanceLookupResult =
  | { ok: true; instance_id: string; brands: string[] }
  | {
      ok: false;
      kind: ContextSyncFailureKind | 'unsupported';
      message: string;
      friendly: string;
      http_status?: number;
    };

export type FetchDocResult = { ok: true; doc: WireDoc } | ContextSyncFailure;

// ---------------------------------------------------------------------------
// Revision history (mx-ops#651): GET /api/context/revisions, read-only
// ---------------------------------------------------------------------------

/** One saved revision of a doc, without its content. */
export interface WireRevisionMeta {
  revision: number;
  /** `create` for revision 1, `update` after. */
  op: string;
  base_revision: number | null;
  content_hash: string;
  /** Who saved it. */
  actor: string;
  /** Through which app. */
  client_id: string;
  source_ref?: string;
  created_at: string;
}

/** A page of a doc's revisions, newest first. */
export interface WireRevisionList {
  brand_slug: string;
  doc_type: DocType;
  corpus_name?: string;
  head_revision: number;
  /** True when older revisions exist: ask again with before=<last listed>. */
  has_more: boolean;
  revisions: WireRevisionMeta[];
}

/** One revision with its content. */
export interface WireRevisionDoc extends WireRevisionMeta {
  brand_slug: string;
  doc_type: DocType;
  corpus_name?: string;
  content: string;
  head_revision: number;
}

/**
 * Failure kinds of the revisions route, on top of the shared ones:
 *   revision_not_found — 404: the doc has no such revision (head_revision says
 *                        which is current).
 *   corpus_unavailable — 502: an old corpus revision's stored file is gone.
 *   unsupported        — 404 kind 'unknown' (or a 405): the MixShift service
 *                        predates revision history.
 */
export type RevisionFailureKind =
  | ContextSyncFailureKind
  | 'revision_not_found'
  | 'corpus_unavailable'
  | 'unsupported';

export interface RevisionFailure {
  ok: false;
  kind: RevisionFailureKind;
  message: string;
  friendly: string;
  http_status?: number;
  /** kind 'revision_not_found' only. */
  head_revision?: number;
}

export type ListRevisionsResult = ({ ok: true } & WireRevisionList) | RevisionFailure;
export type FetchRevisionResult = { ok: true; doc: WireRevisionDoc } | RevisionFailure;

export type PutDocResult =
  | { ok: true; status: 'created' | 'updated' | 'noop'; revision: number }
  | ContextSyncFailure;

// ---------------------------------------------------------------------------
// Engine verdicts + action results (see engine.ts)
// ---------------------------------------------------------------------------

/**
 * Per-doc comparison verdict:
 *
 *   in-sync        — local content matches the server head (or neither moved)
 *   local-ahead    — local edited since last sync; server unchanged
 *   server-ahead   — server moved since last sync; local unchanged
 *   diverged       — both moved (or untracked and contents differ) — needs
 *                    an explicit --force pull/push to resolve
 *   local-only     — file exists locally, never seen on the server
 *   server-only    — server has the doc, no local file
 *   server-deleted — file exists locally AND the ledger proves it was on
 *                    the server, but the manifest no longer lists it:
 *                    someone deleted it org-side. push/sync SKIP it so a
 *                    deliberate deletion is never silently resurrected —
 *                    delete the local file to accept the deletion, or
 *                    `push --brand <slug> --force` to recreate it.
 */
export type DocVerdict =
  | 'in-sync'
  | 'local-ahead'
  | 'server-ahead'
  | 'diverged'
  | 'local-only'
  | 'server-only'
  | 'server-deleted';

/**
 * Per-doc outcome of one pull/push/sync/migrate action:
 *
 *   pushed      — local content updated an existing server doc
 *   pulled      — server content written to the local file
 *   created     — push created the doc server-side (first upload)
 *   noop        — server already held identical content (state adopted)
 *   up-to-date  — nothing to do (verdict was in-sync)
 *   conflict    — revision conflict / diverged; not touched (see detail)
 *   skipped     — intentionally not acted on (e.g. local edits during pull,
 *                 or invalid local doc during migrate)
 *   error       — the action failed (see detail); local file untouched
 */
export type DocActionResult =
  | 'pushed'
  | 'pulled'
  | 'created'
  | 'noop'
  | 'up-to-date'
  | 'conflict'
  | 'skipped'
  | 'error';

/** One row of a pull/push/sync/migrate report. */
export interface DocActionReport {
  key: DocKey;
  docType: DocType;
  corpusName?: string;
  action: DocActionResult;
  /** Human-readable amplification (conflict instructions, error cause, ...). */
  detail?: string;
  /** Set when the local file itself was refused before any upload: why, on one line. */
  problem?: string;
}

/** One row of a `context status` report. */
export interface DocStatusReport {
  key: DocKey;
  docType: DocType;
  corpusName?: string;
  verdict: DocVerdict;
  /** Local file differs from the last-synced hash (false when no local file). */
  locallyModified: boolean;
  /** Server revision from the manifest; null when the doc isn't on the server. */
  serverRevision: number | null;
  /** Revision recorded at last sync; null when untracked. */
  syncedRevision: number | null;
  /** Why a push would refuse this local file (it does not validate), on one line. */
  problem?: string;
  /** The last upload attempt found that the MixShift service does not support this file yet. */
  unsupported?: true;
  /** Server-side attribution (manifest), when the doc exists server-side. */
  serverUpdatedAt?: string;
  serverUpdatedBy?: string;
}
