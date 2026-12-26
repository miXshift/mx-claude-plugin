/**
 * Client for the Amazon SP-API on-demand report surface on mx-legacy-auth
 * (https://mcp.mixshift.io). Same Bearer token as the warehouse query path
 * (see data/query-runner.ts) — this module is the amazon-report analogue.
 *
 * What this surface is FOR: pulling reports MixShift doesn't already hold in
 * the warehouse, or pulling a known report for a specific ad-hoc window, so
 * the user can analyze / build with / combine / store the result. This module
 * is pure transport: it never gates a pull. The skill layer may reason "does
 * the warehouse already have this?" and ask the user first, but that is a
 * skill-level optimization, not a constraint enforced here.
 *
 * Division of responsibility (server wins on disagreement):
 *   - PLUGIN side (here): calling conventions, the token plumbing, typed
 *     envelope handling, the report catalog + parse hints.
 *   - SERVICE side: which merchants are authorized, which reports are
 *     restricted, secret handling, talking to Amazon. We never see SP-API
 *     credentials; we send a Bearer token and a report request, and the service
 *     hands back Amazon's short-lived presigned download URL (never the bytes).
 *
 * Lifecycle (keyed by `runId`, a service-minted UUID):
 *   startReport  → POST   /api/amazon/reports                 → { runId }
 *   pollReport   → GET    /api/amazon/reports/:runId          → { ready, status }
 *   getReport... → GET    /api/amazon/reports/:runId/document → { ready, document?:{ url, ... } }
 *
 * `ready` (boolean) is the signal — do NOT parse Amazon's status string to
 * decide done-ness. `getReportDocument` is safe to call early: before the
 * report is ready it returns { ok:true, ready:false, status } (NOT an error),
 * which is what lets the chat skill poll across separate tool calls without a
 * blocking loop (Cowork caps Bash at ~45s — same constraint that forced the
 * two-phase device-code auth flow).
 *
 * Document fetch (a real gotcha): the service NEVER returns bytes inline. When
 * `ready`, `getReportDocument`'s response carries `document: { url,
 * compressionAlgorithm, reportDocumentId }`, where `url` is Amazon's presigned
 * S3 link (short-lived, minutes). THIS module fetches that URL directly — with
 * NO Authorization header (it is presigned; sending the Bearer makes S3 reject
 * it) — then gunzips when `compressionAlgorithm === 'GZIP'`, and returns the
 * decoded text in `document`. Flat-file reports decode to TSV (sometimes with a
 * UTF-8 BOM); vendor reports and Brand Analytics decode to JSON. We do not
 * transcode; the catalog's `document_format` tells callers which it is. If the
 * presigned URL has expired, re-call `getReportDocument` for a fresh one (the
 * underlying report stays DONE).
 *
 * Failure envelope (any call): { ok:false, kind, friendly, message?, ...extra }.
 * Callers branch on `kind`, never on HTTP status — the service normalizes
 * Amazon's many failure modes into a small set of kinds. The HTTP status is
 * carried through as `httpStatus` for diagnostics only.
 */

import { createWriteStream, type WriteStream } from 'node:fs';
import { mkdir, rename } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, gunzipSync } from 'node:zlib';

import { loadCredentials, getValidAccessToken } from '../auth/credentials.js';
import { intentHeader } from '../auth/intent.js';
import { insufficientScopeCopy, isScopeRefusalReason } from '../auth/refusal-copy.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** A merchant the signed-in tenant can pull reports for. Mirrors the service
 *  MerchantView. The service lists one row per (account, marketplace), gated
 *  on a stored SP-API authorization. SP-API tokens are REGION-scoped, so the
 *  list includes every marketplace row the seller's region token covers — not
 *  just the rows MixShift pulls on a cron (`cronActive`). A row with
 *  cronActive=false is still fully pullable on demand.
 *
 *  Disambiguation: one `amazonSellerId` (Amazon's merchant token) is SHARED
 *  across a seller's marketplaces, so a seller live in US / CA / MX / BR shows
 *  up as four rows that share an `amazonSellerId` but each have a distinct
 *  `legacySellerId` + `marketplaceId`. `amazonSellerId` alone is therefore NOT
 *  a unique selector: a report-start that sends only the shared token lets the
 *  service re-resolve and can attribute the run to the wrong marketplace.
 *  `legacySellerId` is the exact, per-marketplace record id and the
 *  deterministic disambiguator — carry it through report-start (it takes
 *  precedence over sellerId + marketplace). */
export interface MerchantView {
  amazonSellerId: string;
  name: string;
  merchantType: 'Seller' | 'Vendor';
  merchantRegion: string;
  /** Real Amazon marketplace id for THIS row, e.g. ATVPDKIKX0DER. The service
   *  now populates it on every row (COALESCE of the seller's own value with the
   *  marketplace lookup). */
  marketplaceId: string | null;
  /** Marketplace country code for this row, e.g. US / CA / MX / BR. */
  countryCode?: string | null;
  /** Marketplace display name (e.g. "Amazon.com"), when the service provides
   *  it. Display-only. */
  marketplaceName?: string | null;
  /** Exact per-marketplace warehouse seller record id (warehouse `seller.ID`).
   *  UNIQUE per (account, marketplace) even when `amazonSellerId` is shared.
   *  The authoritative disambiguator: carry it through report-start. */
  legacySellerId?: number | string | null;
  /** Service-derived flag: true when the SP-API authorization is believed live;
   *  false is the warn-before-pull signal (a pull may fail with reauth_required).
   *  Derived server-side (mx-legacy-auth) — NOT from a single `iLostAccess`
   *  column (the warehouse has none; lost-access is surface-specific:
   *  isAdLostAccess / isBrandAnalyticsLostAccess / isFinanceLostAccess). The
   *  derivation can false-negative (false on a fully-active seller), so treat
   *  false as "warn and verify", not "blocked". */
  authorized: boolean;
  /** True when this row is activated for MixShift's SCHEDULED cron pulls
   *  (legacy IsMwsUser). Display/filter signal only — NOT an auth gate; rows
   *  with cronActive=false are still pullable on demand. Optional because
   *  older service deploys do not send it. */
  cronActive?: boolean;
}

/** One candidate row returned in a `merchant_not_found` failure when a shared
 *  `amazonSellerId` trades in several marketplaces and no `marketplace` /
 *  `legacySellerId` was given to disambiguate. Re-run report-start with one of
 *  these `legacySellerId`s (or the matching `marketplace`). */
export interface MerchantCandidate {
  legacySellerId?: number | string;
  amazonSellerId?: string;
  marketplaceId?: string | null;
  countryCode?: string | null;
  marketplaceName?: string | null;
  name?: string;
}

/** Kinds the service emits, plus two local-only kinds for client-side states
 *  the service never sees (no creds on disk; refresh failed). Branch on this. */
export type ReportFailureKind =
  // --- service-emitted ---
  | 'spapi_not_configured' // 503 — SP-API not enabled for this tenant
  | 'ads_not_configured' // 503 — Amazon Ads API creds not set on the service
  | 'insufficient_scope' // 403 — credential lacks a required scope (ads:write)
  | 'reauth_required' // 409 — merchant grant lapsed; +amazonSellerId
  // --- added 2026-09-15 (mx-ops#57): the two halves reauth_required used to
  // swallow. A dead credential and an unreachable/inactive merchant had the
  // same kind and the same "re-authorize" copy, so users re-connected
  // healthy accounts. Measured: zero dead credentials across six tenants.
  | 'merchant_inactive' // 422 — merchant is not ACTIVE for Ads in MixShift. Terminal: activate it, do not retry
  | 'profile_not_authorized' // 403 — credential is fine; Amazon denies this profile to that advertising login
  | 'bad_request' // 400 — AMAZON rejected the request; +amazonErrorCode. Terminal: do not retry
  // --- added 2026-10-19 (mx-ops#144 P5): the gateway has emitted this since
  // P2 (2026-10-15) for its own pre-Amazon refusals. Unlisted, it arrived as
  // `unknown` with "try again shortly" copy, and agents re-sent the identical
  // refused call 4-5 times in seconds (telemetry 10-16..10-19).
  | 'invalid_request' // 400 — MIXSHIFT refused the request before sending it; +fix. Nothing reached Amazon. Terminal: change the request
  | 'too_many_items' // 400 — a sync pricing call exceeded the sync cap (100 ASINs / 200 SKUs). Terminal: use --async
  | 'restricted_report' // 403 — Amazon needs an RDT/PII role we lack; +reportType
  | 'merchant_not_found' // 404 — no merchant matched the selector
  | 'throttled' // 429 — Amazon rate limit; +retryAfterMs
  | 'paced' // 429 — MixShift held the call back before sending (e.g. another v1 report is running); +retryAfterMs. Wait, then resend the same call
  | 'report_fatal' // 502 — Amazon returned FATAL/CANCELLED; +reportId,status
  | 'host_unreachable' // 502 — service couldn't reach Amazon
  // --- service-emitted, added 2026-09-04 (mx-ops#43) ---
  // All kinds the GATEWAY already emits (ALL_SPAPI_ERROR_KINDS in
  // mx-legacy-auth token-source.ts). Until now the plugin did not list them,
  // so every one arrived and was stamped `unknown` — undoing at the client
  // exactly the split the service made on purpose. User-facing copy is
  // unaffected: the envelope's own `friendly` is preferred over ours.
  | 'report_retired' // 400 — report type Amazon has retired. Terminal
  | 'upstream_unavailable' // 502 — service reached Amazon, Amazon was down
  | 'listings_write_disabled' // 503 — listings writes off service-wide
  | 'listings_media_write_disabled' // 503 — media writes off service-wide
  | 'listings_write_not_enabled' // 403 — not enabled for this tenant
  | 'patch_not_allowed' // 422 — the requested patch is not permitted
  | 'change_set_not_found' // 404 — no such change set
  | 'change_set_expired' // 409 — change set aged out before commit
  | 'change_set_already_committed' // 409 — already committed
  | 'approval_mismatch' // 409 — approval does not match the change set
  | 'stale_approval' // 409 — approval superseded
  | 'schema_drift' // 409 — listing schema moved under the change set
  // --- Ads proposals (deferred approval; gateway ads-proposals routes) ---
  | 'proposal_not_found' // 404 - no such proposal for this tenant
  | 'proposal_expired' // 409 - proposal aged out; propose again
  | 'proposal_not_approved' // 409 - wrong state for this call; +proposalStatus
  | 'proposal_hash_mismatch' // 409 - the hash sent is not the stored one
  | 'proposal_stale' // 409 - live values moved since the proposal; +drift
  | 'proposal_guard_ack_required' // 409 - a flagged change needs --acknowledge-guard
  | 'proposal_before_state_unavailable' // 409 - no snapshot to compare; propose again
  | 'approval_requires_human' // 403 - approve/reject need a person in a different session
  | 'proposal_limit_reached' // 429 - too many open proposals for this tenant
  // --- FBA inbound shipment writes (shipping:write; gateway PR #279) ---
  | 'shipping_write_disabled' // 503 - inbound writes switched off service-wide. Do not retry
  | 'shipping_write_not_enabled' // 403 - inbound writes not enabled for this account
  | 'preview_required' // 400 - a fee-committing step needs previewId + approvedQuoteHash
  | 'preview_not_found' // 404 - no such preview for this account
  | 'preview_expired' // 409 - the preview aged out; run the dry run again
  | 'preview_already_used' // 409 - a preview is good for one commit
  | 'preview_mismatch' // 409 - the commit is not the previewed request
  | 'quote_changed' // 409 - the live fee moved since the preview; nothing confirmed
  | 'option_not_offered' // 409 - Amazon no longer offers that option; nothing confirmed
  | 'idempotency_key_conflict' // 409 - the key was used for a different request
  // --- refused writes (mx-ops#748, mx-ops#778): Amazon answered NO item by item; nothing was changed ---
  | 'ads_write_refused' // 400 - every item of an Ads commit refused; +refusedItems (index, code, reason)
  | 'listings_write_refused' // 400 - every SKU of a listings commit INVALID or ERROR; +perSku
  | 'inbound_write_failed' // 400 - Amazon ended an FBA inbound operation FAILED; +operationProblems
  // --- local-only (this module) ---
  | 'not_authenticated' // no datahub creds on disk; run `mixshift auth login`
  | 'session_expired' // 401 even after a forced refresh
  | 'download_failed' // presigned document download stalled/dropped after retries
  | 'unknown'; // anything else (500, unparseable body, ...)

export interface ReportFailure {
  ok: false;
  kind: ReportFailureKind;
  /** User-facing, safe to print verbatim. */
  friendly: string;
  /** Raw server/exception message — for logs and `--json`, not the headline. */
  message?: string;
  // kind-specific extras (present when the service includes them):
  amazonSellerId?: string;
  reportType?: string;
  retryAfterMs?: number;
  reportId?: string;
  status?: string;
  /** The gateway's low-cardinality reason token when it sent one (e.g. `report_cancelled` on a report Amazon
   *  cancelled for lack of data, mx-ops#621). Token characters only; never free text. */
  reason?: string;
  /** On `merchant_not_found` when the seller is multi-marketplace: the rows to
   *  choose from. Re-run report-start with one row's `legacySellerId` (or the
   *  matching `marketplace`). */
  candidates?: MerchantCandidate[];
  /** On a failed commit (and any proposal error that names one): the proposal
   *  the failure belongs to. Sanitized and length-capped. */
  proposalId?: string;
  /** The proposal's state after the failure: `FAILED` (Amazon refused, nothing
   *  applied), `UNCERTAIN` (Amazon may have applied it), `COMMITTING` (another
   *  commit is in flight), `COMMITTED`, `REJECTED`, `PROPOSED`, `EXPIRED`... */
  proposalStatus?: string;
  /** On `proposal_stale`: which fields moved (bounded, primitives only). */
  drift?: Array<Record<string, string | number | boolean | null>>;
  /** HTTP status of the failing call — diagnostics only; do not branch on it. */
  httpStatus?: number;
  /** Set ONLY when the service sent a `kind` this build does not recognize
   *  (or sent none at all, recorded as `(absent)`). Carries the raw wire
   *  value so gateway/client contract drift stays visible instead of being
   *  normalized away into `unknown`. Empty on every healthy response. */
  unrecognizedKind?: string;
  /** AMAZON's own error code on `bad_request` (`InvalidInput`,
   *  `InvalidParameterValue`, ...). Low-cardinality and identifier-free, which
   *  is why this is the field worth recording and quoting in a bug report. */
  amazonErrorCode?: string;
  /** AMAZON's own HTTP status, distinct from `httpStatus` (ours).
   *
   *  Previously lost: the service sends it as a NUMBER under `status`, but
   *  `status` is also used as a report-processing STRING by report_fatal, and
   *  the string-only coercion silently dropped the number. */
  amazonStatus?: number;
  /** Amazon's full response body, passed through verbatim when the service
   *  captured it. Dropped entirely until now, which meant a user reporting a
   *  failure had nothing complete to send us. */
  responsePayload?: unknown;
  /** Bounded raw text, when the body was not JSON. */
  responseText?: string;
  /** On `report_fatal`: AMAZON's own explanation of why it refused the report
   *  (the gateway's `amazon_error`). It is Amazon's text about the caller's own
   *  request and often names the one parameter to change. Absent when Amazon
   *  gave no reason. Sanitized and length-capped (see `cleanAmazonError`). */
  amazonError?: string;
  /** `'unknown'` when the request may still have taken effect: the service
   *  sends some calls (report creation) to Amazon only once, and a 5xx,
   *  timeout, redirect or lost response then cannot prove nothing happened.
   *  Also set by this client when its OWN timeout fires on a call that can
   *  change something. A caller must not resend a create or a write blindly
   *  on it. Absent when the outcome is known. Kept as a string so a new
   *  service value stays visible instead of being dropped. */
  requestOutcome?: string;
  /** The service's own word on a failed write, where it gives one (the asset
   *  upload commit: `'unknown'` when the image may have been added,
   *  `'not_added'` when it was not). Sanitized like an id. */
  serviceOutcome?: string;
  /** `false` when the service deliberately did NOT retry the call itself. */
  automaticRetry?: boolean;
  /** On `throttled` from report creation: Amazon's cap on reports running at
   *  the same time is full (shared by all MixShift customers), not the request
   *  rate. Wait about a minute and resend the same create. */
  concurrencyCap?: boolean;
  // --- the gateway error contract (D-117, mx-ops#144 P2/P3), read since P5 ---
  /** Who has to act: `request` (the caller's input), `account` (a MixShift
   *  setting or Amazon authorization), `amazon_rejected` (Amazon answered no),
   *  `amazon_unavailable` (Amazon is down or rate-limiting) or `mixshift`
   *  (our fault). Kept as a string so a new value stays visible. */
  source?: string;
  /** The gateway's verdict on whether the SAME call can succeed later.
   *  `false` means it fails the same way until something changes. */
  retryable?: boolean;
  /** On `invalid_request`: the concrete change to make, in the gateway's
   *  words. Sanitized and length-capped (see `cleanServerText`). */
  fix?: string;
  /** Amazon's reference page for the operation, when the refusal names one. */
  docsUrl?: string;
  /** On an unknown-operation refusal: the nearest valid operation ids, best
   *  first (at most 5). Ids only, validated to the `family.verb` shape. */
  suggestedOperations?: string[];
  /** Parameter NAMES (never values) the refusal is about. */
  missingParams?: string[];
  conflictingParams?: string[];
  invalidParams?: string[];
  /** Amazon's own words, when Amazon answered (the envelope's `amazon.message`).
   *  It is about the caller's own request, so it goes to the caller and into
   *  `--json`, never into telemetry. */
  amazonMessage?: string;
  // --- a refused write (mx-ops#778): what Amazon said about each item ---
  /** The gateway's one-line count ("0 of 2 items applied; 2 refused. ..."). */
  summary?: string;
  /** On `ads_write_refused`: each refused item with Amazon's code and reason. */
  refusedItems?: RefusedWriteItem[];
  /** True when Amazon refused more items than `refusedItems` lists. */
  refusedItemsTruncated?: boolean;
  /** On `listings_write_refused`: each SKU's verdict with Amazon's issues or the send's detail. */
  perSku?: SkuVerdict[];
  /** On `inbound_write_failed`: Amazon's problems with the operation. */
  operationProblems?: OperationProblem[];
  /** The audit row of the refused write (ids only). */
  auditId?: string;
  /** On `listings_write_refused`: the change set that ended FAILED. */
  changeSetId?: string;
  /** On `inbound_write_failed`: Amazon's operation id and its final status. */
  operationId?: string;
  operationStatus?: string;
}

/** One item of an Ads write Amazon refused (the gateway's `refusedItems`). */
export interface RefusedWriteItem {
  /** Position in the change set as sent; null when Amazon's answer did not say. */
  index: number | null;
  /** Amazon's error code or type, or null. */
  code: string | null;
  /** Amazon's own words for the item. */
  reason: string;
}

/** One issue Amazon raised on a listing SKU. */
export interface SkuIssue {
  code: string | null;
  message: string | null;
  severity: string | null;
  attributeNames?: string[];
}

/** One SKU's verdict in a listings commit (the gateway's `perSku`). */
export interface SkuVerdict {
  sku: string;
  /** INVALID (Amazon refused it), ERROR (failed before or at the send), ACCEPTED, ... */
  status: string | null;
  issues?: SkuIssue[];
  /** The transport's message on an ERROR verdict. */
  detail?: string;
}

/** One problem Amazon reported on an FBA inbound operation (`operationProblems`). */
export interface OperationProblem {
  code: string | null;
  severity: string | null;
  message: string | null;
  details?: string;
}

export interface ListMerchantsResult {
  ok: true;
  merchants: MerchantView[];
}

export interface StartReportInput {
  /** Which merchant to pull for. The plugin keys merchants on amazonSellerId
   *  (from `listMerchants`); on the wire it goes as `sellerId`. Optional when
   *  the tenant has exactly one merchant (the service infers it); required when
   *  there's more than one. NOTE: a shared amazonSellerId is NOT unique across
   *  marketplaces — pair it with `legacySellerId` (and/or `marketplace`) so the
   *  service targets the intended record rather than re-resolving and guessing. */
  amazonSellerId?: string;
  /** Exact per-marketplace warehouse seller record id (`legacySellerId` from
   *  `listMerchants`). When present this is the AUTHORITATIVE disambiguator: it
   *  pins the run to one record so the service does not re-resolve a shared
   *  amazonSellerId to the wrong marketplace. Send it whenever the merchants
   *  row provides one; goes on the wire as `legacySellerId`. */
  legacySellerId?: number | string;
  /** Amazon report type enum, e.g. GET_FLAT_FILE_ALL_ORDERS_DATA_BY_ORDER_DATE_GENERAL. */
  reportType: string;
  /** Report window. YYYY-MM-DD or ISO 8601. Required by some report types,
   *  rejected by snapshot types (see the catalog's window field). The service
   *  maps these to Amazon's dataStartTime / dataEndTime. */
  start?: string;
  end?: string;
  /** Single marketplace: a country code (US / UK / DE / JP) or a raw
   *  marketplaceId. Omit to default server-side to the merchant's marketplace. */
  marketplace?: string;
  /** Report-type-specific knobs (e.g. { reportPeriod: 'WEEK' } for Brand
   *  Analytics). Passed through to Amazon untouched. */
  reportOptions?: Record<string, string>;
}

export interface StartReportResult {
  ok: true;
  /** Service-minted handle for the lifecycle. Poll + fetch with this. */
  runId: string;
  /** Initial Amazon processing status, when the service returns it. */
  status?: string;
}

export interface PollReportResult {
  ok: true;
  /** THE done-ness signal. When true, the document is fetchable. */
  ready: boolean;
  /** Amazon processing status (IN_QUEUE | IN_PROGRESS | DONE | FATAL |
   *  CANCELLED). Surface it for UX, but gate on `ready`. */
  status: string;
  /** Amazon's reportId once assigned — for cross-referencing in support. */
  reportId?: string;
}

/** Amazon's own report timestamps, passed straight through by the service.
 *  All optional: Amazon omits a field until that phase completes. Use them to
 *  record the true data window / processing latency. */
export interface ReportTimings {
  createdTime?: string;
  processingStartTime?: string;
  processingEndTime?: string;
}

export interface GetReportDocumentResult {
  ok: true;
  /** False when the report isn't done yet (this is NOT an error; keep
   *  polling). True when `document` is populated. */
  ready: boolean;
  status?: string;
  /** Decoded document text (TSV or JSON per the catalog). This module fetched
   *  Amazon's presigned URL and gunzipped it for you. Undefined while `ready`
   *  is false. May carry a leading UTF-8 BOM for flat files; strip before
   *  parsing if your parser doesn't. */
  document?: string;
  /** Decoded byte length of `document` (post-gunzip). Present when `ready`. */
  bytes?: number;
  /** Amazon's reportDocumentId, for cross-referencing in support. */
  reportDocumentId?: string;
  /** The compression Amazon applied to the presigned object ("GZIP" | null).
   *  Informational once decoded. */
  compressionAlgorithm?: string | null;
  /** Amazon's create / processing timestamps, when present. */
  timings?: ReportTimings;
}

/** Metadata-only result of the document GET: readiness + Amazon's presigned
 *  URL, WITHOUT downloading the bytes. This is the large-report-safe entry
 *  point. Pass `document` to streamReportDocumentToFile to write the bytes to
 *  disk in chunks, never materializing them as a string (which would crash
 *  toString() at V8's ~2 GB string limit on multi-GB reports). */
export interface GetReportDocumentMetaResult {
  ok: true;
  /** False when the report isn't done yet (NOT an error; keep polling). */
  ready: boolean;
  status?: string;
  /** Present only when ready AND the service returned a usable presigned URL. */
  document?: DocumentMeta;
  timings?: ReportTimings;
}

/** Result of streaming a presigned document straight to a file. */
export interface StreamReportDocumentResult {
  ok: true;
  /** Bytes written to disk (decompressed, post-gunzip when GZIP). */
  bytes: number;
  /** The presigned object's compression. Informational once written. */
  compressionAlgorithm?: string | null;
  /** Amazon's reportDocumentId, for support cross-reference. */
  reportDocumentId?: string;
}

export interface ReportClientOptions {
  /** Forwarded to credential resolution (the --data-dir override). */
  dataDirOverride?: string;
  /** Skip credential lookup for the base URL (tests / local mx-legacy-auth). */
  apiBaseOverride?: string;
  /** Injectable for tests. Defaults to getValidAccessToken bound to dataDir.
   *  Takes the same forceRefresh flag so the 401-retry path works. */
  tokenProvider?: (forceRefresh?: boolean) => Promise<string>;
  /** Injectable for tests. Defaults to the global fetch. */
  fetchImpl?: typeof fetch;
  /** Per-call network timeout. Defaults: 30s for start/poll/merchants,
   *  120s for document fetch (documents can be large). */
  timeoutMs?: number;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function isReportFailure(
  x: { ok: boolean } | ReportFailure,
): x is ReportFailure {
  return x.ok === false;
}

/**
 * Map a failure kind to an exit code so terminal scripts can branch. Chat
 * reads the typed kind from --json instead. The one mapping for every command
 * surface that emits ReportFailure (reports, pricing) — the codes are a
 * documented contract in the mx-amazon-report skill, so the surfaces must not
 * drift apart. Mirrors data.ts using 4 for the "Amazon won't let us" case
 * (restricted) like access_denied_table=4.
 */
export function exitCodeForKind(kind: ReportFailureKind): number {
  switch (kind) {
    case 'not_authenticated':
    case 'session_expired':
      return 2; // sign in / re-login (run `mixshift auth login`)
    case 'restricted_report':
      return 4; // Amazon needs an RDT/PII role MixShift lacks
    case 'reauth_required':
      return 5; // merchant grant lapsed — reconnect this merchant
    case 'merchant_inactive':
      return 13; // merchant is not active for Ads — activate it in MixShift
    case 'profile_not_authorized':
      return 14; // Amazon denies this profile to the advertising login
    case 'spapi_not_configured':
    case 'ads_not_configured':
      return 6; // the relevant Amazon API is not enabled on the service
    case 'merchant_not_found':
      return 7; // selector matched no merchant
    case 'insufficient_scope':
      return 11; // credential lacks a required scope (e.g. ads:write)
    case 'throttled':
    case 'paced':
      return 8; // rate limit or MixShift pacing — wait, then retry
    case 'report_fatal':
      return 9; // Amazon returned FATAL / CANCELLED
    case 'bad_request':
      return 12; // Amazon rejected the request itself — terminal, fix and resend
    case 'proposal_not_found':
    case 'proposal_expired':
    case 'proposal_not_approved':
    case 'proposal_hash_mismatch':
    case 'proposal_before_state_unavailable':
      return 16; // the proposal cannot go forward as it stands: read it, or propose again
    case 'proposal_stale':
      return 17; // live values changed since the proposal: propose again
    case 'proposal_guard_ack_required':
      return 18; // a flagged money change needs the approver's acknowledgement
    case 'approval_requires_human':
      return 19; // approve/reject need a signed-in person, not a machine credential
    case 'proposal_limit_reached':
      return 20; // too many open proposals: approve, reject or let some expire
    case 'invalid_request':
      return 15; // MixShift refused it before sending; nothing reached Amazon — read `fix`, change the request
    case 'host_unreachable':
    case 'download_failed': // transient download failure — retry the fetch
    case 'unknown':
    default:
      return 1;
  }
}

/** Cap for the exponential backoff FALLBACK (used only when the service does
 *  not report a retry-after). A server-reported retryAfterMs is honored in full
 *  (bounded by the run deadline), since Amazon told us exactly how long to wait. */
export const THROTTLE_BACKOFF_CAP_MS = 30_000;

/** Floor for the effective poll interval used by the backoff. Guards a
 *  degenerate/zero/NaN `--interval-ms` (and a very small one) so a 429 still
 *  yields a real wait instead of a 0ms "give up" or a hammer-the-limit retry. */
export const THROTTLE_BACKOFF_FLOOR_MS = 1_000;

/**
 * How long (ms) to wait before the next poll after Amazon rate-limits us
 * (429 -> `throttled`). `report run` polls in a loop; a single 429 is transient
 * (the poll was rate-limited, not the pull), so instead of failing the whole run
 * we back off and re-poll. This computes the wait:
 *   - honor the service-reported `retryAfterMs` when present (Amazon told us);
 *     a missing/zero/negative/NaN retryAfterMs is treated as absent;
 *   - otherwise exponential backoff off the (floored) interval, capped, so a
 *     sustained rate-limit spaces polls out instead of hammering the limit;
 *   - floor the effective interval at THROTTLE_BACKOFF_FLOOR_MS, and never wait
 *     past the run deadline. Returns 0 ONLY once the deadline has passed, which
 *     the caller uses as the "stop now" sentinel — so a positive `remaining`
 *     always yields a positive wait.
 *
 * `streak` is the count of consecutive throttled polls (1 on the first). Pure
 * and deterministic (caller passes `now`) so it is unit-testable.
 */
export function throttleBackoffMs(
  retryAfterMs: number | undefined,
  intervalMs: number,
  streak: number,
  now: number,
  deadline: number,
): number {
  const remaining = deadline - now;
  if (remaining <= 0) return 0;
  // Sanitize the interval (0/NaN/negative -> floor) so the wait is always real.
  const eff = Math.max(intervalMs || 0, THROTTLE_BACKOFF_FLOOR_MS);
  const base =
    retryAfterMs && retryAfterMs > 0
      ? retryAfterMs
      : Math.min(
          eff * 2 ** Math.min(Math.max(streak, 1) - 1, 5),
          THROTTLE_BACKOFF_CAP_MS,
        );
  return Math.min(Math.max(base, eff), remaining);
}

/** Number of consecutive not-ready polls that stay at the plain `--interval-ms`
 *  before the queued backoff starts widening. Reports that finish in the normal
 *  window (SCP returns in ~23s; most types are ready inside a minute) never
 *  reach this, so their timing is byte-for-byte unchanged. */
export const QUEUED_BACKOFF_GRACE_POLLS = 10;

/** Ceiling for the queued backoff. A report Amazon has parked IN_QUEUE for
 *  hours does not become ready faster because we asked more often, so the wait
 *  widens to at most this. */
export const QUEUED_BACKOFF_CAP_MS = 300_000;

/**
 * How long (ms) to wait before the next poll while a report is merely QUEUED
 * (accepted by Amazon, not ready, not throttled). Distinct from
 * `throttleBackoffMs`, which answers a 429.
 *
 * Why this exists: the run loop used to sleep a flat `intervalMs` for the whole
 * wait, so a report Amazon parked in IN_QUEUE was polled at a constant rate for
 * as long as the caller was willing to wait. Observed live: ~100-160 polls an
 * hour against a single SQP report for 20 hours, ~3,100 polls that could not
 * have changed the outcome, on an account that was also being rate-limited.
 * Polling a queue harder does not drain it; it competes with the very quota the
 * report needs.
 *
 * The shape deliberately preserves current behaviour for healthy reports:
 *   - the first QUEUED_BACKOFF_GRACE_POLLS not-ready polls wait exactly
 *     `intervalMs`, so anything that completes in the normal window is
 *     unaffected and no existing timing expectation moves;
 *   - past the grace window the wait doubles per poll, capped at
 *     QUEUED_BACKOFF_CAP_MS;
 *   - the interval is floored (shared with the throttle path) so a degenerate
 *     `--interval-ms` cannot produce a 0ms hammer loop;
 *   - the wait never runs past the deadline, and returns 0 ONLY once the
 *     deadline has passed, which the caller uses as the "stop now" sentinel.
 *     A positive `remaining` therefore always yields a positive wait, matching
 *     `throttleBackoffMs` so the two are interchangeable at the call site.
 *
 * `queuedPolls` is the count of not-ready polls so far (1 on the first). Pure
 * and deterministic (caller passes `now`) so it is unit-testable.
 */
export function queuedBackoffMs(
  intervalMs: number,
  queuedPolls: number,
  now: number,
  deadline: number,
): number {
  const remaining = deadline - now;
  if (remaining <= 0) return 0;
  const eff = Math.max(intervalMs || 0, THROTTLE_BACKOFF_FLOOR_MS);
  const over = Math.max(queuedPolls, 1) - QUEUED_BACKOFF_GRACE_POLLS;
  if (over <= 0) return Math.min(eff, remaining);
  // Cap the exponent before it is applied so a very long wait cannot overflow
  // to Infinity on the way to being capped.
  const base = Math.min(eff * 2 ** Math.min(over, 20), QUEUED_BACKOFF_CAP_MS);
  return Math.min(Math.max(base, eff), remaining);
}

// ---------------------------------------------------------------------------
// Search Query Performance (SQP) ASIN-option chunking + merge
//
// SQP (GET_BRAND_ANALYTICS_SEARCH_QUERY_PERFORMANCE_REPORT) is the one report
// type modeled here that REQUIRES a reportOptions.asin value: a
// space-separated ASIN list, capped by Amazon at SQP_ASIN_OPTION_CHAR_LIMIT
// characters per report (~18 ASINs). Omit it and Amazon accepts the
// createReport call, then fails the run with FATAL during processing -- a
// slow, confusing failure with no useful error (confirmed live against a
// beta user's account). The product requirement is that a caller can ask for
// ANY number of ASINs; `report run` (commands/amazon.ts) uses these two pure
// helpers to auto-batch a long ASIN list into multiple <=200-char pulls and
// merge the resulting JSON documents back into one.
// ---------------------------------------------------------------------------

/** Amazon's Search Query Performance report type enum. */
export const SQP_REPORT_TYPE = 'GET_BRAND_ANALYTICS_SEARCH_QUERY_PERFORMANCE_REPORT';

/** Amazon's hard cap on the reportOptions.asin value for SQP: a
 *  space-separated ASIN list, at most this many characters (about 18 real
 *  10-character ASINs plus separators). Amazon rejects a longer value
 *  outright -- this is not a soft/throughput limit. */
export const SQP_ASIN_OPTION_CHAR_LIMIT = 200;

/**
 * Split a whitespace-separated ASIN list into chunks that each fit within
 * `charLimit`, so a caller can auto-batch an arbitrarily long list into
 * multiple SQP report pulls.
 *
 *   - Splits on any run of whitespace (not just single spaces); empty tokens
 *     are dropped.
 *   - Dedupes, preserving first-seen order -- a repeated ASIN would otherwise
 *     double-count in the merged report.
 *   - Greedily packs tokens into space-joined chunks, each <= charLimit.
 *   - A single token longer than charLimit cannot be a valid ASIN (real
 *     ASINs are 10 characters) and cannot fit in any chunk on its own, so it
 *     throws rather than silently emitting a chunk Amazon would reject.
 *   - Blank/empty input returns `{ asins: [], chunks: [] }`; the caller
 *     decides whether an empty ASIN list is an error (see the SQP preflight
 *     in commands/amazon.ts).
 */
export function chunkAsinList(
  raw: string,
  charLimit: number = SQP_ASIN_OPTION_CHAR_LIMIT,
): { asins: string[]; chunks: string[] } {
  const seen = new Set<string>();
  const asins: string[] = [];
  for (const tok of raw.split(/\s+/)) {
    if (!tok) continue;
    if (seen.has(tok)) continue;
    seen.add(tok);
    asins.push(tok);
  }
  if (asins.length === 0) return { asins: [], chunks: [] };

  const chunks: string[] = [];
  let current: string[] = [];
  let currentLen = 0;
  for (const asin of asins) {
    if (asin.length > charLimit) {
      throw new Error(
        `"${asin}" is ${asin.length} characters, longer than the ${charLimit}-character ` +
          'reportOptions.asin cap by itself -- it cannot be a valid ASIN (Amazon ASINs are ' +
          '10 characters).',
      );
    }
    const candidateLen = current.length === 0 ? asin.length : currentLen + 1 + asin.length;
    if (candidateLen > charLimit) {
      chunks.push(current.join(' '));
      current = [asin];
      currentLen = asin.length;
    } else {
      current.push(asin);
      currentLen = candidateLen;
    }
  }
  if (current.length > 0) chunks.push(current.join(' '));

  return { asins, chunks };
}

/**
 * Merge N SQP report documents (one per chunked reportOptions.asin pull)
 * into a single document matching Amazon's official
 * sellingPartnerSearchQueryPerformanceReport.json shape: a top-level
 * `reportSpecification` object plus a `dataByAsin` array.
 *
 * Concatenates every chunk's `dataByAsin` array in order into the first
 * chunk's document (which supplies the base `reportSpecification` and any
 * other top-level fields). When that base's
 * `reportSpecification.reportOptions.asin` is a string, it is rewritten to
 * `fullAsinList` so the merged document's spec reflects the full request
 * rather than just the first chunk's slice.
 *
 * A single document is a valid (degenerate) input: it comes back
 * re-serialized with the same asin fix-up applied.
 */
export function mergeSqpDocuments(docs: string[], fullAsinList: string): string {
  if (docs.length === 0) {
    throw new Error('mergeSqpDocuments: no documents to merge');
  }

  let base: Record<string, unknown> | undefined;
  let dataByAsin: unknown[] = [];

  docs.forEach((doc, i) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(doc);
    } catch (err) {
      throw new Error(
        `SQP chunk ${i + 1} of ${docs.length} is not valid JSON: ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      !Array.isArray((parsed as Record<string, unknown>).dataByAsin)
    ) {
      throw new Error(
        `SQP chunk ${i + 1} of ${docs.length} is missing a dataByAsin array -- not a ` +
          'recognizable SQP report document.',
      );
    }
    const obj = parsed as Record<string, unknown>;
    if (i === 0) base = obj;
    dataByAsin = dataByAsin.concat(obj.dataByAsin as unknown[]);
  });

  const merged: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  merged.dataByAsin = dataByAsin;

  const spec = merged.reportSpecification;
  if (typeof spec === 'object' && spec !== null) {
    const specObj = spec as Record<string, unknown>;
    const options = specObj.reportOptions;
    if (
      typeof options === 'object' &&
      options !== null &&
      typeof (options as Record<string, unknown>).asin === 'string'
    ) {
      merged.reportSpecification = {
        ...specObj,
        reportOptions: { ...(options as Record<string, unknown>), asin: fullAsinList },
      };
    }
  }

  return JSON.stringify(merged);
}

/** List merchants the signed-in tenant can pull reports for. */
export async function listMerchants(
  opts: ReportClientOptions = {},
): Promise<ListMerchantsResult | ReportFailure> {
  // Deliberately NO surface: the merchant list is shared by reports, the
  // passthrough, Ads and pricing alike, so naming any one of them here would
  // be the very mislabelling this change removes. Falls back to
  // surface-free wording.
  const r = await amazonRequest(
    { method: 'GET', path: '/api/amazon/merchants' },
    { ...opts, timeoutMs: opts.timeoutMs ?? 30_000 },
  );
  if (!r.ok) return r;
  // Tolerate both { merchants: [...] } and a bare [...] in case the surface
  // shape shifts; normalize to MerchantView[].
  const raw = Array.isArray(r.json)
    ? r.json
    : ((r.json as { merchants?: unknown }).merchants ?? []);
  const merchants = Array.isArray(raw) ? (raw as MerchantView[]) : [];
  return { ok: true, merchants };
}

/** Kick off a report run. Returns immediately with a `runId` to poll. */
export async function startReport(
  input: StartReportInput,
  opts: ReportClientOptions = {},
): Promise<StartReportResult | ReportFailure> {
  // Wire shape per the service handoff doc (POST /api/amazon/reports):
  //   { reportType, sellerId?, legacySellerId?, marketplace?, start?, end?, reportOptions? }
  // The plugin's internal field is amazonSellerId; it goes on the wire as
  // `sellerId`. `legacySellerId` (when present) is the exact per-marketplace
  // record id and the authoritative disambiguator — it stops the service
  // re-resolving a shared sellerId to the wrong marketplace. Omit any field
  // that's absent so the service applies its defaults (e.g. single-merchant
  // sellerId inference, default marketplace).
  const body: Record<string, unknown> = {
    reportType: input.reportType,
  };
  if (input.amazonSellerId) body.sellerId = input.amazonSellerId;
  if (
    input.legacySellerId !== undefined &&
    input.legacySellerId !== null &&
    input.legacySellerId !== ''
  ) {
    // The warehouse `seller.ID` is numeric; the CLI passes it as a string. Send
    // it as a number when it is purely numeric (the service's example payloads
    // use a JSON number), else pass through as-is.
    const n =
      typeof input.legacySellerId === 'string'
        ? Number(input.legacySellerId)
        : input.legacySellerId;
    body.legacySellerId =
      typeof n === 'number' && Number.isFinite(n) ? n : input.legacySellerId;
  }
  if (input.start) body.start = input.start;
  if (input.end) body.end = input.end;
  if (input.marketplace) body.marketplace = input.marketplace;
  if (input.reportOptions) body.reportOptions = input.reportOptions;

  const r = await amazonRequest(
    { method: 'POST', path: '/api/amazon/reports', body, surface: 'report' },
    { ...opts, timeoutMs: opts.timeoutMs ?? 30_000 },
  );
  if (!r.ok) return r;
  const json = r.json as { runId?: unknown; status?: unknown };
  const runId = typeof json.runId === 'string' ? json.runId : undefined;
  if (!runId) {
    return {
      ok: false,
      kind: 'unknown',
      friendly:
        'The service accepted the report request but did not return a run ' +
        'handle. Try again, or contact MixShift ops if it persists.',
      message: `start response missing runId: ${safeJsonPreview(r.json)}`,
    };
  }
  return {
    ok: true,
    runId,
    status: typeof json.status === 'string' ? json.status : undefined,
  };
}

/** Check whether a run is done. Gate on `ready`, not `status`. */
export async function pollReport(
  runId: string,
  opts: ReportClientOptions = {},
): Promise<PollReportResult | ReportFailure> {
  const r = await amazonRequest(
    { method: 'GET', path: `/api/amazon/reports/${encodeURIComponent(runId)}`, surface: 'report' },
    { ...opts, timeoutMs: opts.timeoutMs ?? 30_000 },
  );
  if (!r.ok) return r;
  const json = r.json as { ready?: unknown; status?: unknown; reportId?: unknown };
  return {
    ok: true,
    ready: json.ready === true,
    status: typeof json.status === 'string' ? json.status : 'UNKNOWN',
    reportId: typeof json.reportId === 'string' ? json.reportId : undefined,
  };
}

/**
 * Metadata-only document fetch: the document GET, WITHOUT downloading the
 * bytes. Safe to call before the report is ready (returns ready:false, which
 * is NOT an error). When ready, `document` carries Amazon's short-lived
 * presigned URL. Pair this with streamReportDocumentToFile for the
 * large-report-safe path (the --out flow); getReportDocument is the
 * convenience that also downloads + decodes a size-capped inline copy.
 */
export async function getReportDocumentMeta(
  runId: string,
  opts: ReportClientOptions = {},
): Promise<GetReportDocumentMetaResult | ReportFailure> {
  const r = await amazonRequest(
    {
      method: 'GET',
      path: `/api/amazon/reports/${encodeURIComponent(runId)}/document`,
      surface: 'report',
    },
    { ...opts, timeoutMs: opts.timeoutMs ?? 30_000 },
  );
  if (!r.ok) return r;
  const json = r.json as {
    ready?: unknown;
    status?: unknown;
    document?: unknown;
    timings?: unknown;
  };
  const ready = json.ready === true;
  const status = typeof json.status === 'string' ? json.status : undefined;
  const timings = parseTimings(json.timings);
  const document = parseDocumentMeta(json.document);
  // `document` is undefined until ready (and until the presigned URL exists),
  // which callers treat as "keep polling."
  return { ok: true, ready, status, document, timings };
}

/**
 * Fetch + decode an INLINE copy of the document. A convenience for small docs
 * and the stdout path. Safe to call before ready (returns ready:false).
 *
 * IMPORTANT: this materializes the decoded document as a single JS string, so
 * it enforces an inline size cap (MAX_INLINE_DOCUMENT_BYTES) and fails cleanly
 * on anything larger, pointing the caller at --out. It will NOT crash on a
 * multi-GB report the way an unbounded toString() would. For arbitrarily large
 * reports use getReportDocumentMeta + streamReportDocumentToFile instead.
 */
export async function getReportDocument(
  runId: string,
  opts: ReportClientOptions = {},
): Promise<GetReportDocumentResult | ReportFailure> {
  const meta = await getReportDocumentMeta(runId, opts);
  if (!meta.ok) return meta;

  // Not ready (or no document yet): keep polling. NOT an error.
  if (!meta.ready || !meta.document) {
    return { ok: true, ready: meta.ready, status: meta.status, timings: meta.timings };
  }

  // Ready: fetch Amazon's presigned URL ourselves and decode a capped copy.
  const fetched = await fetchDocumentBytes(
    meta.document.url,
    meta.document.compressionAlgorithm,
    opts,
  );
  if (!fetched.ok) return fetched;

  return {
    ok: true,
    ready: true,
    status: meta.status,
    document: fetched.text,
    bytes: fetched.bytes,
    reportDocumentId: meta.document.reportDocumentId,
    compressionAlgorithm: meta.document.compressionAlgorithm,
    timings: meta.timings,
  };
}

/** How many times to (re)attempt the presigned download before giving up. A
 *  large report doc that stalls or drops mid-stream is transient; earlier this
 *  bucketed as a single-shot `unknown` failure that forced manual re-runs
 *  (one agency, 0.8.5, re-ran 3x by hand). */
export const DEFAULT_DOWNLOAD_ATTEMPTS = 3;
/** Per-attempt STALL timeout: abort an attempt only after this long with NO
 *  progress (no headers, no bytes). A download that keeps making progress is
 *  never killed, however long the whole transfer takes — the fix for the old
 *  single 120s TOTAL timeout that failed large-but-healthy downloads. */
export const DEFAULT_DOWNLOAD_STALL_MS = 60_000;
/** Per-attempt overall backstop: abort even a steadily-progressing attempt past
 *  this, so a pathological trickle can't run unbounded. Generous — a legitimate
 *  multi-hundred-MB report at target scale finishes well within it. */
export const DEFAULT_DOWNLOAD_DEADLINE_MS = 10 * 60_000;
const DOWNLOAD_BACKOFF_BASE_MS = 500;
const DOWNLOAD_BACKOFF_CAP_MS = 8_000;

/** Tuning knobs for the streaming download, on top of the shared client opts.
 *  All optional; the defaults above apply. Injectable for tests. */
export interface StreamDocumentOptions extends ReportClientOptions {
  /** Max download attempts (default {@link DEFAULT_DOWNLOAD_ATTEMPTS}). */
  maxDownloadAttempts?: number;
  /** Per-attempt inactivity timeout (default {@link DEFAULT_DOWNLOAD_STALL_MS}). */
  downloadStallMs?: number;
  /** Per-attempt overall deadline (default {@link DEFAULT_DOWNLOAD_DEADLINE_MS}). */
  downloadDeadlineMs?: number;
  /** Backoff sleeper between retries. Defaults to a real timer; tests inject a
   *  no-op so the retry path runs instantly. */
  sleepImpl?: (ms: number) => Promise<void>;
}

/** One attempt's outcome. `retryable` says whether re-attempting could help;
 *  `expired` marks a presigned-link expiry (403/410) whose fix is a fresh link,
 *  not a retry of the same URL; `opened` is true once THIS attempt created the
 *  output file (so the loop only salvages a file we actually wrote, never a
 *  pre-existing file we failed before touching). */
type DownloadAttempt =
  | { ok: true; bytes: number }
  | { ok: false; retryable: boolean; expired: boolean; opened: boolean; failure: ReportFailure };

/**
 * Stream a presigned report document straight to a file, in chunks, never
 * materializing it as a string. THIS is the large-report-safe path behind
 * --out on `report get` / `report run`: it pipes Amazon's presigned response
 * body through a gunzip transform (when GZIP) into the destination file, so a
 * report of any size lands on disk without the V8 string-length crash.
 *
 * Reliability (v2): a large doc can take minutes and can stall or drop
 * mid-stream. Instead of one 120s TOTAL timeout with no retry (which bucketed
 * failures as `unknown` and forced manual re-runs), each attempt uses a STALL
 * timeout (reset on every chunk) plus a generous overall backstop, and a
 * transient failure (network drop, stall, 5xx, mid-stream error) is retried
 * with backoff. A link expiry (403/410) is NOT retried against the same URL —
 * it surfaces the clear "re-run get for a fresh link" message. When every
 * attempt fails transiently, the result is classed `download_failed` (a real
 * error_class, never `unknown`) so telemetry and the reliability sweep see a
 * clean, actionable signature.
 *
 * Sends NO Authorization header (presigned link; a Bearer makes S3 reject it).
 * The parent directory is created if missing; a partially-written file from the
 * final failed attempt is renamed to `<outPath>.partial` so no consumer reads a
 * truncated report as complete.
 */
export async function streamReportDocumentToFile(
  document: DocumentMeta,
  outPath: string,
  opts: StreamDocumentOptions = {},
): Promise<StreamReportDocumentResult | ReportFailure> {
  const maxAttempts = Math.max(1, opts.maxDownloadAttempts ?? DEFAULT_DOWNLOAD_ATTEMPTS);
  const stallMs = opts.downloadStallMs ?? DEFAULT_DOWNLOAD_STALL_MS;
  const deadlineMs = opts.downloadDeadlineMs ?? DEFAULT_DOWNLOAD_DEADLINE_MS;
  const sleep = opts.sleepImpl ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  let last: ReportFailure | null = null;
  let opened = false;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const a = await attemptDownloadOnce(document, outPath, opts, stallMs, deadlineMs);
    if (a.ok) {
      return {
        ok: true,
        bytes: a.bytes,
        compressionAlgorithm: document.compressionAlgorithm,
        reportDocumentId: document.reportDocumentId,
      };
    }
    last = a.failure;
    opened = opened || a.opened;
    // An expired presigned link won't heal by re-fetching the SAME url, and a
    // non-retryable status (a plain 4xx) won't heal at all — surface at once.
    if (a.expired || !a.retryable) {
      if (opened) await renamePartial(outPath);
      return a.failure;
    }
    if (attempt < maxAttempts) {
      await sleep(downloadBackoffMs(attempt));
    }
  }
  // Every attempt failed transiently. Rename any truncated file and return a
  // real, retryable error_class (never `unknown`).
  if (opened) await renamePartial(outPath);
  return {
    ok: false,
    kind: 'download_failed',
    friendly: defaultFriendly('download_failed'),
    message:
      `report document download failed after ${maxAttempts} attempt(s)` +
      (last?.message ? `: ${last.message}` : last?.friendly ? `: ${last.friendly}` : ''),
    httpStatus: last?.httpStatus,
  };
}

/** Exponential backoff between download retries, capped. */
function downloadBackoffMs(attempt: number): number {
  return Math.min(DOWNLOAD_BACKOFF_BASE_MS * 2 ** (attempt - 1), DOWNLOAD_BACKOFF_CAP_MS);
}

/** One fetch+stream attempt with a stall timeout (reset on progress) and an
 *  overall backstop, both wired to an AbortController that aborts the fetch (and
 *  thus the body stream) when it fires. */
async function attemptDownloadOnce(
  document: DocumentMeta,
  outPath: string,
  opts: StreamDocumentOptions,
  stallMs: number,
  deadlineMs: number,
): Promise<DownloadAttempt> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const controller = new AbortController();
  let stallTimer: ReturnType<typeof setTimeout> | undefined;
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  let abortedReason: 'stall' | 'deadline' | null = null;

  const armStall = (): void => {
    if (stallTimer) clearTimeout(stallTimer);
    stallTimer = setTimeout(() => {
      abortedReason = 'stall';
      controller.abort();
    }, stallMs);
    // Don't let a pending timer keep the event loop alive on its own.
    stallTimer.unref?.();
  };
  const clearTimers = (): void => {
    if (stallTimer) clearTimeout(stallTimer);
    if (deadlineTimer) clearTimeout(deadlineTimer);
  };

  let res: Response;
  try {
    armStall();
    deadlineTimer = setTimeout(() => {
      abortedReason = 'deadline';
      controller.abort();
    }, deadlineMs);
    deadlineTimer.unref?.();
    res = await fetchImpl(document.url, { signal: controller.signal });
  } catch (err) {
    clearTimers();
    return {
      ok: false,
      retryable: true,
      expired: false,
      opened: false,
      failure: transientDownloadFailure(err, abortedReason),
    };
  }

  if (!res.ok) {
    clearTimers();
    const expired = res.status === 403 || res.status === 410;
    // A 5xx from S3/CDN is worth retrying; other non-2xx (plain 4xx) is not.
    const retryable = res.status >= 500 && res.status < 600;
    return { ok: false, retryable, expired, opened: false, failure: presignedFetchFailure(res.status) };
  }
  if (!res.body) {
    clearTimers();
    return {
      ok: false,
      retryable: true,
      expired: false,
      opened: false,
      failure: hostUnreachable('the report download returned an empty response body'),
    };
  }

  // mkdir + open + stream are INSIDE the try so a directory/open failure
  // (EACCES, ENOTDIR, a Windows AV/file-lock EBUSY, ENOSPC) is classified and
  // retried through the same path as a stream error, rather than throwing out
  // of the retry loop as a raw, unclassified error. `source` (which wraps the
  // presigned body) is created immediately before `pipeline` with no `await`
  // in between, so pipeline attaches its error handling before any stream error
  // can be delivered — an early await here would let an errored body emit an
  // UNHANDLED 'error' before a listener exists.
  let out: WriteStream | undefined;
  try {
    await mkdir(dirname(outPath), { recursive: true });
    out = createWriteStream(outPath);
    const source = Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]);
    // Reset the stall timer on every chunk that flows: a steadily-progressing
    // download never trips the inactivity timeout, only a truly stuck one does.
    const monitor = new Transform({
      transform(chunk, _enc, cb) {
        armStall();
        cb(null, chunk);
      },
    });
    if (document.compressionAlgorithm === 'GZIP') {
      await pipeline(source, monitor, createGunzip(), out);
    } else {
      await pipeline(source, monitor, out);
    }
  } catch (err) {
    clearTimers();
    if (out) {
      // pipeline() destroys the source + `out` on error, but the fd release is
      // async; on Windows a rename of a still-open handle throws EPERM/EBUSY, so
      // wait for the writable to actually close before the caller salvages it.
      await closeWritable(out);
    } else {
      // mkdir threw before we wrapped the body into a pipeline — cancel the
      // presigned stream directly so the connection is not leaked.
      try {
        await res.body?.cancel();
      } catch {
        /* already locked/consumed — nothing to release */
      }
    }
    return {
      ok: false,
      retryable: true,
      expired: false,
      // `opened` only when we actually created the file (mkdir succeeded and
      // createWriteStream ran) — otherwise there is nothing to salvage.
      opened: out !== undefined,
      failure: transientDownloadFailure(err, abortedReason),
    };
  }
  clearTimers();
  // Reached only when the try body completed, so `out` was assigned.
  return { ok: true, bytes: out!.bytesWritten };
}

/** Resolve once a write stream is fully closed (fd released). Idempotent:
 *  returns immediately if already closed, else destroys and awaits 'close'. */
function closeWritable(out: WriteStream): Promise<void> {
  if (out.closed) return Promise.resolve();
  return new Promise<void>((resolve) => {
    out.once('close', () => resolve());
    if (!out.destroyed) out.destroy();
  });
}

/** Build the intermediate failure for a network/stall/stream error (retried;
 *  only surfaced verbatim if it is the terminal cause and non-retryable, which
 *  these are not — the loop reclassifies to `download_failed`). Keeps the raw
 *  cause in `message` for logs. */
function transientDownloadFailure(
  err: unknown,
  abortedReason: 'stall' | 'deadline' | null,
): ReportFailure {
  const raw = err instanceof Error ? err.message : String(err);
  const message =
    abortedReason === 'stall'
      ? `download stalled (no progress): ${raw}`
      : abortedReason === 'deadline'
        ? `download exceeded the per-attempt deadline: ${raw}`
        : `download stream error: ${raw}`;
  return {
    ok: false,
    kind: 'download_failed',
    friendly: defaultFriendly('download_failed'),
    message,
  };
}

/** Best-effort: rename a partially-written download to `<outPath>.partial` so a
 *  truncated report is never mistaken for a complete one. Never throws. */
async function renamePartial(outPath: string): Promise<void> {
  try {
    await rename(outPath, `${outPath}.partial`);
  } catch {
    // No file to salvage (attempt failed before opening it), or rename raced —
    // either way there is nothing complete-looking left behind to worry about.
  }
}

/** Amazon's presigned-document descriptor, returned by getReportDocumentMeta
 *  when a run is ready. `url` is short-lived (minutes). Hand this to
 *  streamReportDocumentToFile to download the bytes without buffering them. */
export interface DocumentMeta {
  reportDocumentId?: string;
  url: string;
  compressionAlgorithm: string | null;
}

/** Parse the `document` sub-object the service returns when ready. Returns
 *  undefined when there is no usable URL (treated as not-ready upstream). */
function parseDocumentMeta(v: unknown): DocumentMeta | undefined {
  if (typeof v !== 'object' || v === null) return undefined;
  const o = v as Record<string, unknown>;
  const url = typeof o.url === 'string' ? o.url : undefined;
  if (!url) return undefined;
  return {
    url,
    reportDocumentId: strOrUndef(o.reportDocumentId),
    compressionAlgorithm:
      typeof o.compressionAlgorithm === 'string' ? o.compressionAlgorithm : null,
  };
}

function parseTimings(v: unknown): ReportTimings | undefined {
  if (typeof v !== 'object' || v === null) return undefined;
  const o = v as Record<string, unknown>;
  const t: ReportTimings = {
    createdTime: strOrUndef(o.createdTime),
    processingStartTime: strOrUndef(o.processingStartTime),
    processingEndTime: strOrUndef(o.processingEndTime),
  };
  if (!t.createdTime && !t.processingStartTime && !t.processingEndTime) {
    return undefined;
  }
  return t;
}

type DocBytesResult = { ok: true; text: string; bytes: number } | ReportFailure;

/** Inline-decode cap for getReportDocument / fetchDocumentBytes. A document
 *  larger than this is NOT decoded to a string (that would risk crashing
 *  toString() at V8's ~2 GB string limit, kMaxInt); the caller is told to use
 *  --out, which streams to disk with no size limit. 25 MB comfortably covers
 *  the small status-and-peek case while staying far below the string ceiling. */
const MAX_INLINE_DOCUMENT_BYTES = 25 * 1024 * 1024;

/** Thrown by readCapped when the download exceeds the inline cap. Carries the
 *  byte count seen so far (>= the cap) for the log message. */
class DocumentTooLargeError extends Error {
  constructor(public readonly bytesSeen: number) {
    super(
      `document exceeds the ${MAX_INLINE_DOCUMENT_BYTES}-byte inline cap ` +
        `(saw >= ${bytesSeen} bytes)`,
    );
    this.name = 'DocumentTooLargeError';
  }
}

/** Fetch Amazon's presigned document URL directly and decode a SIZE-CAPPED
 *  inline copy. Sends NO Authorization header (it is a presigned S3 link; the
 *  Bearer would make S3 reject it). Gunzips when the service reported GZIP. A
 *  non-2xx (e.g. an expired link) surfaces as a friendly "re-fetch" failure; a
 *  document over the inline cap fails cleanly pointing at --out, rather than
 *  buffering multiple GB and crashing toString(). */
async function fetchDocumentBytes(
  url: string,
  compressionAlgorithm: string | null,
  opts: ReportClientOptions,
): Promise<DocBytesResult> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 120_000;

  let res: Response;
  try {
    res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    return hostUnreachable(err instanceof Error ? err.message : String(err));
  }

  if (!res.ok) return presignedFetchFailure(res.status);

  // Read with a byte cap so an oversized document fails cleanly instead of
  // buffering multiple GB. The --out path (streamReportDocumentToFile) streams
  // to disk and has no such limit.
  let raw: Buffer;
  try {
    raw = await readCapped(res, MAX_INLINE_DOCUMENT_BYTES);
  } catch (err) {
    if (err instanceof DocumentTooLargeError) return documentTooLarge();
    return hostUnreachable(err instanceof Error ? err.message : String(err));
  }

  let buf: Buffer;
  try {
    buf = compressionAlgorithm === 'GZIP' ? gunzipSync(raw) : raw;
  } catch (err) {
    return {
      ok: false,
      kind: 'unknown',
      friendly:
        'The report downloaded but could not be decompressed. Try fetching it ' +
        'again; if it persists, contact MixShift ops.',
      message: `gunzip failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  // A small compressed payload can still inflate past the cap. Guard the
  // decoded length too so we never hand toString() a multi-GB buffer.
  if (buf.length > MAX_INLINE_DOCUMENT_BYTES) return documentTooLarge();

  return { ok: true, text: buf.toString('utf8'), bytes: buf.length };
}

/** Read a Response body into a Buffer, aborting once `cap` bytes is exceeded.
 *  Consumes the body chunk-by-chunk so an oversized document is cancelled
 *  mid-download rather than fully buffered. Falls back to a capped
 *  arrayBuffer() read when the body isn't async-iterable. */
async function readCapped(res: Response, cap: number): Promise<Buffer> {
  const body = res.body as
    | (ReadableStream<Uint8Array> & AsyncIterable<Uint8Array>)
    | null;
  if (
    body &&
    typeof (body as AsyncIterable<Uint8Array>)[Symbol.asyncIterator] === 'function'
  ) {
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of body) {
      total += chunk.byteLength;
      if (total > cap) {
        try {
          await body.cancel();
        } catch {
          /* best-effort cancel; we are throwing regardless */
        }
        throw new DocumentTooLargeError(total);
      }
      chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }
  const ab = await res.arrayBuffer();
  if (ab.byteLength > cap) throw new DocumentTooLargeError(ab.byteLength);
  return Buffer.from(ab);
}

/** A non-2xx from the presigned S3 fetch. 403/410 means the short-lived link
 *  expired (the report itself is still DONE; re-fetch for a fresh link). */
function presignedFetchFailure(status: number): ReportFailure {
  const expired = status === 403 || status === 410;
  return {
    ok: false,
    kind: 'unknown',
    friendly: expired
      ? 'The report download link expired before it could be fetched. The ' +
        'report itself is still ready; re-run `mixshift amazon report get ' +
        '<runId>` for a fresh link.'
      : `Could not download the report document (HTTP ${status}). Try ` +
        'fetching it again.',
    message: `presigned document fetch returned HTTP ${status}`,
    httpStatus: status,
  };
}

/** The document is too large to decode inline. Tell the caller to stream it to
 *  a file with --out, which has no size limit. */
function documentTooLarge(): ReportFailure {
  const mb = Math.round(MAX_INLINE_DOCUMENT_BYTES / (1024 * 1024));
  return {
    ok: false,
    kind: 'unknown',
    friendly:
      `This report is larger than the inline limit (${mb} MB), so it was not ` +
      'returned to the screen. Re-run with `--out <file>` to stream it straight ' +
      'to disk; the --out path handles reports of any size.',
    message: `document exceeds the ${MAX_INLINE_DOCUMENT_BYTES}-byte inline cap; use --out`,
  };
}

// ---------------------------------------------------------------------------
// Internal request plumbing (mirrors query-runner's datahub branch)
// ---------------------------------------------------------------------------

interface RequestSpec {
  method: 'GET' | 'POST';
  path: string;
  body?: Record<string, unknown>;
  /**
   * Which caller-facing surface this call belongs to. Used ONLY to pick the
   * fallback wording when the service did not send a `friendly` (see
   * `defaultFriendly`) -- the service's own text always wins.
   *
   * This transport is shared by reports, the live SP-API passthrough, Ads and
   * pricing, so it cannot infer the surface and the caller has to say. Omitted
   * yields wording that names no surface: vaguer, never wrong.
   */
  surface?: AmazonSurface;
  /**
   * The call can create or change something at Amazon (an Ads create, or a
   * committed write). When the request may have reached the service but no
   * usable answer came back (THIS client's timeout fired, the socket closed
   * mid-call, the edge answered a non-JSON 5xx, or a 2xx body was
   * unreadable), the failure says the outcome is unknown instead of
   * "unreachable, try again". Refused, DNS and TLS failures are unaffected:
   * nothing was sent. Known limit, erring the safe way: behind an HTTP proxy
   * a CONNECT that hangs also ends as a timeout, so a request that never
   * left can be reported as "may have gone through".
   */
  mayChangeState?: boolean;
}

export type AmazonRequestSpec = RequestSpec;
export type AmazonRequestSuccess = { ok: true; json: unknown };
type RequestSuccess = AmazonRequestSuccess;

/**
 * One authenticated round-trip to the report surface, with the same token
 * lifecycle as the query path: send the Bearer; on a mid-session 401,
 * force-refresh once and retry; map network/DNS/TLS failures to
 * host_unreachable; map a server failure envelope to a typed ReportFailure.
 *
 * Exported so sibling client modules (pricing, future catalog/orders/...) can
 * reuse the auth + retry + envelope-mapping plumbing without duplicating it.
 * Same staged-refactor principle as the service side: build new domain
 * clients against this transport; do not re-route reports through anything
 * different until we have a second user proving the shape is right.
 */
export async function amazonRequest(
  spec: RequestSpec,
  opts: ReportClientOptions,
): Promise<RequestSuccess | ReportFailure> {
  const resolved = await resolveBaseAndToken(opts);
  // Only ReportFailure carries an `ok` key; ResolvedConn does not — so this
  // is a clean discriminant and the else-branch narrows to ResolvedConn.
  if ('ok' in resolved) return resolved;
  const { apiBase, tokenProvider } = resolved;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 30_000;

  const doFetch = async (
    bearer: string,
  ): Promise<{ res: Response } | { networkError: string; mayHaveArrived: boolean }> => {
    try {
      const res = await fetchImpl(`${apiBase}${spec.path}`, {
        method: spec.method,
        headers: {
          Authorization: `Bearer ${bearer}`,
          ...(spec.body ? { 'Content-Type': 'application/json' } : {}),
          ...intentHeader(),
        },
        body: spec.body ? JSON.stringify(spec.body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
      return { res };
    } catch (err) {
      return {
        networkError: err instanceof Error ? err.message : String(err),
        mayHaveArrived: mayHaveArrived(err),
      };
    }
  };
  const networkFailure = (a: { networkError: string; mayHaveArrived: boolean }): ReportFailure =>
    a.mayHaveArrived && spec.mayChangeState
      ? uncertainOutcome(
          'host_unreachable',
          `No answer came back from MixShift (it can take up to ${Math.ceil(timeoutMs / 1000)} ` +
            'seconds), so this call may still have gone through.',
          a.networkError,
        )
      : hostUnreachable(a.networkError);

  let token: string;
  try {
    token = await tokenProvider(false);
  } catch (err) {
    return sessionFailureFromError(err);
  }

  let attempt = await doFetch(token);
  if ('networkError' in attempt) return networkFailure(attempt);
  let res = attempt.res;

  // Mid-session 401: token looked fresh client-side but the server rejected
  // it. Force a refresh and retry exactly once (matches query-runner).
  if (res.status === 401) {
    try {
      token = await tokenProvider(true);
    } catch (err) {
      return sessionFailureFromError(err);
    }
    attempt = await doFetch(token);
    if ('networkError' in attempt) return networkFailure(attempt);
    res = attempt.res;
    if (res.status === 401) {
      return {
        ok: false,
        kind: 'session_expired',
        friendly:
          'Your MixShift session expired and could not be refreshed. Run ' +
          '`mixshift auth login` to re-authenticate.',
        httpStatus: 401,
      };
    }
  }

  // Parse the body. The surface always speaks JSON (success or the failure
  // envelope). A non-JSON body means an infra layer (proxy/gateway) answered
  // instead of the service — fall back to a status-derived kind.
  let json: unknown;
  try {
    json = await res.json();
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    // An unreadable 2xx (a body cut off, our timeout firing mid-read, or a
    // proxy page), or a non-JSON 5xx from the hosting edge (the service
    // restarting mid-call): either way the request may have been processed.
    if (spec.mayChangeState && (res.ok || res.status >= 500)) {
      return uncertainOutcome(
        res.ok ? 'unknown' : 'host_unreachable',
        `An answer came back (HTTP ${res.status}) but it was not MixShift's reply, so this call ` +
          'may still have gone through.',
        detail,
        res.status,
      );
    }
    return statusOnlyFailure(res.status, undefined, spec.surface);
  }

  if (isServerFailureEnvelope(json)) {
    return toReportFailure(json, res.status, spec.surface);
  }

  // Some infra errors arrive as valid JSON without our envelope (e.g. a CDN
  // error object). If the HTTP status is non-2xx and the body isn't our
  // success/ failure shape, treat it as a status-derived failure.
  if (!res.ok) {
    return statusOnlyFailure(res.status, safeJsonPreview(json), spec.surface);
  }

  return { ok: true, json };
}

interface ResolvedConn {
  apiBase: string;
  tokenProvider: (forceRefresh?: boolean) => Promise<string>;
}

/** Resolve the base URL + a token provider, or a local failure envelope. */
async function resolveBaseAndToken(
  opts: ReportClientOptions,
): Promise<ResolvedConn | ReportFailure> {
  let apiBase = opts.apiBaseOverride;
  if (!apiBase) {
    const { credentials } = await loadCredentials(opts.dataDirOverride);
    // datahub (user session) wins; service (machine credential) is the
    // unattended fallback. getValidAccessToken applies the same precedence
    // for the Bearer itself.
    const base = credentials?.datahub?.api_base ?? credentials?.service?.api_base;
    if (!base) {
      return {
        ok: false,
        kind: 'not_authenticated',
        friendly:
          "You're not signed in to MixShift. Run `mixshift auth login` (or " +
          'say "sign in to MixShift" in chat) before pulling reports. For ' +
          'unattended runs, configure `mixshift auth service-setup`.',
      };
    }
    apiBase = base;
  }
  const tokenProvider =
    opts.tokenProvider ??
    ((forceRefresh?: boolean) =>
      getValidAccessToken(opts.dataDirOverride, forceRefresh));
  return { apiBase, tokenProvider };
}

// ---------------------------------------------------------------------------
// Failure mapping
// ---------------------------------------------------------------------------

/**
 * Which Amazon-facing surface a failure came from.
 *
 * `defaultFriendly` below is reached from every client module in this
 * directory, not just reports, so any fallback message that names a surface
 * has to take the name from here. Hardcoding is how the `unknown` fallback
 * came to tell an Ads or passthrough caller that "the report request failed",
 * mirroring the same defect the gateway carried in SpApiError.
 */
export type AmazonSurface = 'report' | 'spapi' | 'ads' | 'pricing';

/** Sentence-initial request noun: `${label} failed ...`. */
const SURFACE_REQUEST_LABEL: Record<AmazonSurface, string> = {
  report: 'The report request',
  spapi: 'The SP-API request',
  ads: 'The Amazon Ads API request',
  pricing: 'The pricing request',
};

/** Mid-sentence plural: `Amazon is rate-limiting ${plural} right now`. */
const SURFACE_REQUEST_PLURAL: Record<AmazonSurface, string> = {
  report: 'report requests',
  spapi: 'SP-API requests',
  ads: 'Amazon Ads API requests',
  pricing: 'pricing requests',
};

/** Surface-free fallbacks. Vague on purpose; never name a surface here. */
const NEUTRAL_REQUEST_LABEL = 'The request';
const NEUTRAL_REQUEST_PLURAL = 'requests to this Amazon API';

function requestLabel(surface?: AmazonSurface): string {
  return surface ? SURFACE_REQUEST_LABEL[surface] : NEUTRAL_REQUEST_LABEL;
}

function requestPlural(surface?: AmazonSurface): string {
  return surface ? SURFACE_REQUEST_PLURAL[surface] : NEUTRAL_REQUEST_PLURAL;
}

const KNOWN_KINDS: ReadonlySet<string> = new Set<ReportFailureKind>([
  'spapi_not_configured',
  'ads_not_configured',
  'insufficient_scope',
  'reauth_required',
  'merchant_inactive',
  'profile_not_authorized',
  'bad_request',
  'too_many_items',
  'restricted_report',
  'merchant_not_found',
  'throttled',
  'paced',
  'report_fatal',
  'host_unreachable',
  'not_authenticated',
  'session_expired',
  // Gateway kinds added 2026-09-04 (mx-ops#43) — keep in step with
  // ALL_SPAPI_ERROR_KINDS in mx-legacy-auth.
  'report_retired',
  'upstream_unavailable',
  'listings_write_disabled',
  'listings_media_write_disabled',
  'listings_write_not_enabled',
  'patch_not_allowed',
  'change_set_not_found',
  'change_set_expired',
  'change_set_already_committed',
  'approval_mismatch',
  'stale_approval',
  'schema_drift',
  'proposal_not_found',
  'proposal_expired',
  'proposal_not_approved',
  'proposal_hash_mismatch',
  'proposal_stale',
  'proposal_guard_ack_required',
  'proposal_before_state_unavailable',
  'approval_requires_human',
  'proposal_limit_reached',
  'shipping_write_disabled',
  'shipping_write_not_enabled',
  'preview_required',
  'preview_not_found',
  'preview_expired',
  'preview_already_used',
  'preview_mismatch',
  'quote_changed',
  'option_not_offered',
  'idempotency_key_conflict',
  // Refused writes (gateway v0.3.29 / v0.3.33; mx-ops#778).
  'ads_write_refused',
  'listings_write_refused',
  'inbound_write_failed',
  // The gateway's pre-Amazon refusal (P2, 2026-10-15; listed here in P5).
  'invalid_request',
  'unknown',
]);

function isServerFailureEnvelope(
  json: unknown,
): json is Record<string, unknown> & { ok: false } {
  return (
    typeof json === 'object' &&
    json !== null &&
    (json as { ok?: unknown }).ok === false
  );
}

/** Cap on the Amazon reason we carry and print. Amazon's explanations are a
 *  sentence or two; this only stops a pathological body flooding stdout. */
export const AMAZON_ERROR_MAX_CHARS = 1000;

/** The placeholder MixShift stored on old runs when Amazon's own explanation
 *  was not fetched. It is not Amazon's reason, so it counts as no reason. */
const NO_REASON_PLACEHOLDER = 'amazon processingstatus=fatal';

/** Normalize the gateway's `amazon_error`: only a non-empty string counts
 *  (anything else, or whitespace only, means "Amazon gave no reason").
 *
 *  The gateway forwards Amazon's raw error DOCUMENT, which is JSON
 *  (`{ "errorDetails" : "..." }` or `{"reportRequestError":"..."}`); the
 *  sentence inside is the reason, so unwrap it. Other text is kept as is.
 *
 *  Control characters (C0, DEL, C1 including U+009B) and bidirectional
 *  overrides/isolates become spaces so the text is inert on a terminal;
 *  newlines and tabs are kept. Over-long text is cut at a code point (never
 *  inside a surrogate pair) and marked. */
export function cleanAmazonError(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  let text = v.trim();
  if (text.startsWith('{')) {
    try {
      const doc = JSON.parse(text) as Record<string, unknown> | null;
      if (doc && typeof doc === 'object') {
        for (const key of ['errorDetails', 'reportRequestError']) {
          const inner = doc[key];
          if (typeof inner === 'string' && inner.trim() !== '') {
            text = inner.trim();
            break;
          }
        }
      }
    } catch {
      // Not JSON: keep the raw text.
    }
  }
  // eslint-disable-next-line no-control-regex
  const cleaned = text
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g, ' ')
    .trim();
  if (cleaned.length === 0 || cleaned.toLowerCase() === NO_REASON_PLACEHOLDER) return undefined;
  const points = Array.from(cleaned);
  return points.length > AMAZON_ERROR_MAX_CHARS
    ? points.slice(0, AMAZON_ERROR_MAX_CHARS).join('') + '... [truncated]'
    : cleaned;
}

/** A gateway contract word (`source` values: request, amazon_rejected, ...). */
export const CONTRACT_WORD = /^[a-z_]{1,32}$/;

/** Cap on gateway-authored text we carry and print (`fix`, Amazon's message). */
export const SERVER_TEXT_MAX_CHARS = 2000;

/** Server text made inert for a terminal: control characters and bidi
 *  overrides become spaces (newlines and tabs kept), over-long text is cut at
 *  a code point and marked. Non-strings and blank text count as absent. */
export function cleanServerText(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  // C0/C1 controls, bidi marks/overrides/isolates (incl. U+061C) and the
  // Unicode line/paragraph separators, which some terminals treat as newlines.
  // eslint-disable-next-line no-control-regex
  const cleaned = v.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, ' ').trim();
  if (cleaned.length === 0) return undefined;
  const points = Array.from(cleaned);
  return points.length > SERVER_TEXT_MAX_CHARS
    ? points.slice(0, SERVER_TEXT_MAX_CHARS).join('') + '... [truncated]'
    : cleaned;
}

/** The gateway sends `fix` as one string. The P3 design sketched an object
 *  ({ expected, example, docsUrl }); accept that shape too, joined into one
 *  line, so a later gateway change does not silently drop the fix. */
function fixText(v: unknown): unknown {
  if (typeof v === 'string' || typeof v !== 'object' || v === null) return v;
  const o = v as Record<string, unknown>;
  const parts = [o.expected, o.example, o.docsUrl].filter(
    (p): p is string => typeof p === 'string' && p.trim() !== '',
  );
  return parts.length > 0 ? parts.join(' ') : undefined;
}

/** A docs link only when it is a plain https URL; anything else is dropped
 *  rather than printed to a terminal. */
function safeDocsUrl(v: unknown): string | undefined {
  const s = cleanServerText(v);
  return s !== undefined && /^https:\/\/[^\s]{1,500}$/.test(s) ? s : undefined;
}

/** The zod-style `issues` a route sends on a schema miss: their paths as
 *  parameter names, and "path: message" pairs as one detail line. */
export function parseRouteIssues(v: unknown): { paths: string[]; detail?: string } | undefined {
  if (!Array.isArray(v) || v.length === 0) return undefined;
  const paths: string[] = [];
  const parts: string[] = [];
  for (const item of v.slice(0, 20)) {
    if (typeof item !== 'object' || item === null) continue;
    const o = item as { path?: unknown; message?: unknown };
    const path = Array.isArray(o.path)
      ? o.path.filter((p) => typeof p === 'string' || typeof p === 'number').join('.')
      : '';
    const msg = cleanServerText(o.message);
    if (path) paths.push(path);
    if (msg) parts.push(path ? `${path}: ${msg}` : msg);
  }
  const detail = cleanServerText(parts.join('; '));
  return { paths, ...(detail !== undefined ? { detail } : {}) };
}

/** Parameter NAMES the refusal is about (strings only, capped). */
function paramNames(
  key: 'missingParams' | 'conflictingParams' | 'invalidParams',
  v: unknown,
): Partial<Pick<ReportFailure, 'missingParams' | 'conflictingParams' | 'invalidParams'>> {
  if (!Array.isArray(v)) return {};
  const names = v
    .filter((n): n is string => typeof n === 'string' && n.trim() !== '')
    .slice(0, 50)
    .map((n) => cleanServerText(n)!)
    .filter(Boolean);
  return names.length > 0 ? { [key]: names } : {};
}

/** The nearest valid operation ids an unknown-operation refusal names. Only
 *  `family.verb` shaped strings survive, capped at 5, so nothing else the
 *  server sends can reach a terminal or an agent through this field. */
export function parseSuggestedOperations(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const ids = v
    .filter((x): x is string => typeof x === 'string' && /^[a-z0-9_]+\.[a-z0-9_]+$/.test(x))
    .slice(0, 5);
  return ids.length > 0 ? ids : undefined;
}

/** The contract fields of a failure, for a command's `--json` output. One
 *  helper so every Amazon command prints the same names (snake_case, like the
 *  rest of the output). Undefined fields drop out of JSON.stringify. */
export function failureContractJson(f: ReportFailure): Record<string, unknown> {
  const amazon =
    f.amazonStatus !== undefined || f.amazonErrorCode !== undefined || f.amazonMessage !== undefined
      ? { status: f.amazonStatus, code: f.amazonErrorCode, message: f.amazonMessage }
      : undefined;
  return {
    source: f.source,
    retryable: f.retryable,
    fix: f.fix,
    docs_url: f.docsUrl,
    missing_params: f.missingParams,
    conflicting_params: f.conflictingParams,
    invalid_params: f.invalidParams,
    suggested_operations: f.suggestedOperations,
    amazon,
    // A refused write (mx-ops#778): what Amazon said about each item.
    summary: f.summary,
    refused_items: f.refusedItems,
    refused_items_truncated: f.refusedItemsTruncated,
    per_sku: f.perSku?.map((s) => ({
      sku: s.sku,
      status: s.status,
      ...(s.issues
        ? {
            issues: s.issues.map((i) => ({
              code: i.code,
              message: i.message,
              severity: i.severity,
              ...(i.attributeNames ? { attribute_names: i.attributeNames } : {}),
            })),
          }
        : {}),
      ...(s.detail !== undefined ? { detail: s.detail } : {}),
    })),
    operation_problems: f.operationProblems,
    audit_id: f.auditId,
    change_set_id: f.changeSetId,
    operation_id: f.operationId,
    operation_status: f.operationStatus,
  };
}

/** Kinds whose failure is Amazon refusing a committed write item by item. */
const REFUSED_WRITE_KINDS: ReadonlySet<ReportFailureKind> = new Set<ReportFailureKind>([
  'ads_write_refused',
  'listings_write_refused',
  'inbound_write_failed',
]);

/** "code: reason", leaving out whichever part Amazon did not give. */
function codeAndText(code: string | null | undefined, text: string | null | undefined): string {
  if (code && text) return `${code}: ${text}`;
  return code || text || '(Amazon gave no reason)';
}

/** One line per refused item, SKU or operation problem, for text output. Each
 *  names the item (position or SKU) and Amazon's code and reason. */
export function refusedWriteLines(f: ReportFailure): string[] {
  const lines: string[] = [];
  for (const item of f.refusedItems ?? []) {
    const where = item.index === null ? 'item (position not given)' : `item ${item.index}`;
    lines.push(`  ${where}: ${codeAndText(item.code, item.reason)}`);
  }
  if (f.refusedItemsTruncated) lines.push('  (Amazon refused more items than are listed here.)');
  for (const s of f.perSku ?? []) {
    const head = `  SKU ${s.sku}${s.status ? ` (${s.status})` : ''}`;
    if (s.issues && s.issues.length > 0) {
      for (const i of s.issues) {
        const sev = i.severity ? `[${i.severity}] ` : '';
        const attrs = i.attributeNames && i.attributeNames.length > 0 ? ` (attributes: ${i.attributeNames.join(', ')})` : '';
        lines.push(`${head}: ${sev}${codeAndText(i.code, i.message)}${attrs}`);
      }
    } else if (s.detail) {
      lines.push(`${head}: ${s.detail}`);
    } else {
      lines.push(`${head}: (no reason given)`);
    }
  }
  for (const p of f.operationProblems ?? []) {
    const sev = p.severity ? `[${p.severity}] ` : '';
    lines.push(`  problem: ${sev}${codeAndText(p.code, p.message)}${p.details ? ` (${p.details})` : ''}`);
  }
  return lines;
}

/** The same fields as lines for text output (stderr, under the headline). */
export function failureContractLines(f: ReportFailure): string[] {
  const lines: string[] = [];
  const refused = refusedWriteLines(f);
  if (refused.length > 0) {
    lines.push("  What Amazon said:");
    lines.push(...refused.map((l) => `  ${l}`));
  }
  if (REFUSED_WRITE_KINDS.has(f.kind)) {
    if (f.auditId) lines.push(`  audit: ${f.auditId}`);
    if (f.changeSetId) lines.push(`  change set: ${f.changeSetId}`);
    if (f.operationId) lines.push(`  operation: ${f.operationId}${f.operationStatus ? ` (${f.operationStatus})` : ''}`);
    lines.push(
      '  Nothing was changed at Amazon. Fix what is named above and preview again; ' +
        'sending it unchanged is refused again.',
    );
  }
  if (f.fix) lines.push(`  fix: ${f.fix}`);
  if (f.docsUrl && !(f.fix ?? '').includes(f.docsUrl)) lines.push(`  docs: ${f.docsUrl}`);
  if (f.suggestedOperations && f.suggestedOperations.length > 0) {
    // The gateway's fix text usually carries the same list; do not print it twice.
    if (!(f.fix ?? '').includes(f.suggestedOperations[0]!)) {
      lines.push(`  did you mean: ${f.suggestedOperations.join(', ')}`);
    }
    lines.push('  list every operation: mixshift amazon operations');
  }
  if (f.retryable === false && (f.source === 'request' || f.kind === 'invalid_request')) {
    lines.push('  Not retryable as sent: change the request before calling again.');
  }
  return lines;
}

/** Contract fields for telemetry: enums and a flag only. The fix text and
 *  Amazon's words can carry the caller's own identifiers, so they never go. */
export function failureContractTelemetry(f: ReportFailure): Record<string, unknown> {
  return {
    // Contract values are short snake_case words; anything else is not one,
    // and free-form server text does not go to telemetry.
    ...(f.source !== undefined && CONTRACT_WORD.test(f.source) ? { source: f.source } : {}),
    ...(f.retryable !== undefined ? { retryable: f.retryable } : {}),
    ...(f.fix !== undefined ? { has_fix: true } : {}),
    // A refused write: how many items Amazon named, a count only (the reasons
    // are the caller's own data and never go to telemetry).
    ...(f.refusedItems || f.perSku || f.operationProblems
      ? { refused_count: (f.refusedItems?.length ?? 0) + (f.perSku?.length ?? 0) + (f.operationProblems?.length ?? 0) }
      : {}),
  };
}

export type ReportReasonClass =
  | 'deprecated'
  | 'wrong_merchant_type'
  | 'generic'
  | 'data_not_available'
  | 'period_alignment'
  | 'span_exceeds_max'
  | 'missing_option'
  | 'invalid_option_value'
  | 'other';

/** Low-cardinality class of Amazon's FATAL reason, for telemetry. Derived
 *  from the text by pattern; the text itself is NEVER sent. Order matters:
 *  the first matching class wins. `generic` means Amazon's boilerplate and
 *  nothing else; a boilerplate sentence next to a real one classifies by the
 *  real one. */
export function classifyAmazonError(text: string): ReportReasonClass {
  const t = text.toLowerCase();
  if (/deprecated|no longer (available|supported)/.test(t)) return 'deprecated';
  if (/not available (to|for) (vendors|sellers)/.test(t)) return 'wrong_merchant_type';
  if (/not yet available|not available yet|data is not available|may not have finished processing|outside the available data range/.test(t)) {
    return 'data_not_available';
  }
  if (/must (be|start on|begin on) (a )?(sunday|monday|saturday)|must start on|calendar month|first day of|not a sunday|not a saturday|does not align|last day of|span exactly one|prohibited date range/.test(t)) {
    return 'period_alignment';
  }
  if (/more than \d+ (days?|years?)|more than (one|two|three|four|five|six|seven|eight|nine|ten) (days?|years?)|exceeds? |maximum|at most \d+/.test(t)) {
    return 'span_exceeds_max';
  }
  if (/requires? the .* to be specified|requires? the report option|please provide|must (be )?(provided|specified)|is required|missing/.test(t)) {
    return 'missing_option';
  }
  if (/valid values? (are|is)|not a valid|invalid/.test(t)) return 'invalid_option_value';
  if (/double check that your parameters/.test(t)) {
    const rest = t
      .replace(/a client error occurred/g, ' ')
      .replace(
        /(please )?double check that your parameters are valid( and fulfill the requirements of the report type)?/g,
        ' ',
      )
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
    return rest === '' ? 'generic' : 'other';
  }
  return 'other';
}

/**
 * TEMPORARY phrase match. Today the gateway (token-source.ts) words one insufficient_scope message as
 * "Delegated user sessions hold it...", which is wrong for a person whose organization turned the
 * permission off. Drop that one text and use the plugin's copy; pass every other gateway text through
 * (for example the accurate shipping:write one). Remove this match when the gateway sends a `reason`
 * (planned in gateway slice S4), because a known `reason` already wins below.
 */
const STALE_SCOPE_CLAIM = /delegated user sessions? hold/i;

function scopeRefusalFriendly(json: Record<string, unknown>, serverFriendly: string | undefined): string {
  const scopes = json.required_scopes ?? json.required_scope ?? json.required;
  if (isScopeRefusalReason(json.reason)) return insufficientScopeCopy(json.reason, scopes);
  if (serverFriendly !== undefined && !STALE_SCOPE_CLAIM.test(serverFriendly)) return serverFriendly;
  return insufficientScopeCopy(undefined, scopes);
}

/** Map a server `{ ok:false, kind, ... }` envelope to a typed ReportFailure,
 *  trusting the server's kind when recognized and filling a friendly default
 *  when the server omitted one. */
export function toReportFailure(
  json: Record<string, unknown>,
  httpStatus: number,
  surface?: AmazonSurface,
): ReportFailure {
  const rawKind = typeof json.kind === 'string' ? json.kind : '';
  const recognized = KNOWN_KINDS.has(rawKind);
  // Amazon's answer: the structured `amazon` object first (P2), then the
  // top-level copies the gateway still sends during the duplication window.
  const amazon =
    typeof json.amazon === 'object' && json.amazon !== null
      ? (json.amazon as Record<string, unknown>)
      : {};
  const amazonErrorCode = strOrUndef(amazon.code) ?? strOrUndef(json.amazon_error_code);
  const amazonStatus = numOrUndef(amazon.status) ?? numOrUndef(json.status);
  const amazonMessage = cleanServerText(amazon.message ?? json.amazon_message);
  const amazonError = cleanAmazonError(json.amazon_error);
  const source = cleanServerText(json.source);
  const kind: ReportFailureKind = recognized
    ? (rawKind as ReportFailureKind)
    : safeKindForStatus(httpStatus, amazonErrorCode, source);
  const fix = cleanServerText(fixText(json.fix));
  const docsUrl = safeDocsUrl(json.docsUrl);
  // A route-level schema miss carries no fix and no message, only zod-style
  // `issues`; without them the caller is told to change the request but not
  // what (red-team 2026-10-19).
  const issues = parseRouteIssues(json.issues);
  const rawFriendly =
    typeof json.friendly === 'string' ? json.friendly : undefined;
  // The gateway's report_fatal copy points at `amazon_error` ONLY when it
  // attached one. If the reason did not survive (absent, empty, not a string),
  // drop the pointer rather than send the caller looking for nothing.
  const serverFriendly =
    kind === 'report_fatal' && amazonError === undefined && rawFriendly !== undefined
      ? rawFriendly.replace(/\s*See amazon_error for the reason Amazon gave\.?/, ' Check the report type and date range.').trim()
      : rawFriendly;
  const message = typeof json.message === 'string' ? json.message : issues?.detail;
  const proposalId = cleanProposalToken(json.proposalId);
  const proposalStatus = cleanProposalToken(json.proposalStatus)?.toUpperCase();
  // The wording of a wrong-state refusal comes from the ACTUAL state, so it is
  // rendered here and wins over generic server copy.
  const friendly =
    kind === 'proposal_not_approved' && proposalStatus !== undefined
      ? proposalNotApprovedText(proposalStatus)
      : kind === 'insufficient_scope'
        ? scopeRefusalFriendly(json, serverFriendly)
        : (serverFriendly ?? defaultFriendly(kind, surface));
  return {
    ok: false,
    kind,
    friendly,
    message,
    amazonSellerId: strOrUndef(json.amazonSellerId),
    reportType: strOrUndef(json.reportType),
    retryAfterMs: numOrUndef(json.retryAfterMs) ?? numOrUndef(json.retry_after_ms),
    reportId: strOrUndef(json.reportId),
    status: strOrUndef(json.status),
    reason: typeof json.reason === 'string' && CONTRACT_WORD.test(json.reason) ? json.reason : undefined,
    candidates: parseCandidates(json.candidates),
    httpStatus,
    ...(proposalId !== undefined ? { proposalId } : {}),
    ...(proposalStatus !== undefined ? { proposalStatus } : {}),
    ...(parseDrift(json.drift) !== undefined ? { drift: parseDrift(json.drift) } : {}),
    ...(recognized ? {} : { unrecognizedKind: rawKind || '(absent)' }),
    ...(amazonErrorCode !== undefined ? { amazonErrorCode } : {}),
    ...(amazonStatus !== undefined ? { amazonStatus } : {}),
    ...(amazonMessage !== undefined ? { amazonMessage } : {}),
    ...(source !== undefined ? { source } : {}),
    ...(typeof json.retryable === 'boolean' ? { retryable: json.retryable } : {}),
    ...(fix !== undefined ? { fix } : {}),
    ...(docsUrl !== undefined ? { docsUrl } : {}),
    ...paramNames('missingParams', json.missing_params),
    ...paramNames('conflictingParams', json.conflicting_params),
    ...paramNames('invalidParams', json.invalid_params ?? issues?.paths),
    ...(parseSuggestedOperations(json.suggested_operations) !== undefined
      ? { suggestedOperations: parseSuggestedOperations(json.suggested_operations) }
      : {}),
    ...(json.responsePayload !== undefined ? { responsePayload: json.responsePayload } : {}),
    ...(amazonError !== undefined ? { amazonError } : {}),
    ...(strOrUndef(json.responseText) !== undefined
      ? { responseText: strOrUndef(json.responseText) }
      : {}),
    ...(strOrUndef(json.requestOutcome) !== undefined
      ? { requestOutcome: strOrUndef(json.requestOutcome) }
      : {}),
    ...(cleanProposalToken(json.outcome) !== undefined
      ? { serviceOutcome: cleanProposalToken(json.outcome) }
      : {}),
    ...(typeof json.automaticRetry === 'boolean' ? { automaticRetry: json.automaticRetry } : {}),
    ...(json.concurrencyCap === true ? { concurrencyCap: true } : {}),
    ...refusedWriteFields(json),
  };
}

/** What a refused write carries (mx-ops#778): Amazon's answer per item, SKU or
 *  operation, and the ids to find the write again. Read on any kind, so an
 *  envelope from a newer gateway keeps its reasons even before its kind is known. */
function refusedWriteFields(json: Record<string, unknown>): Partial<ReportFailure> {
  const summary = cleanServerText(json.summary);
  const refusedItems = parseRefusedItems(json.refusedItems);
  const perSku = parsePerSku(json.perSku);
  const operationProblems = parseOperationProblems(json.operationProblems);
  const auditId = cleanProposalToken(json.auditId);
  const changeSetId = cleanProposalToken(json.changeSetId);
  const operationId = cleanProposalToken(json.operationId);
  const operationStatus = cleanProposalToken(json.operationStatus);
  return {
    ...(summary !== undefined ? { summary } : {}),
    ...(refusedItems !== undefined ? { refusedItems } : {}),
    ...(json.refusedItemsTruncated === true ||
    (Array.isArray(json.refusedItems) && json.refusedItems.length > MAX_REFUSED_ENTRIES)
      ? { refusedItemsTruncated: true }
      : {}),
    ...(perSku !== undefined ? { perSku } : {}),
    ...(operationProblems !== undefined ? { operationProblems } : {}),
    ...(auditId !== undefined ? { auditId } : {}),
    ...(changeSetId !== undefined ? { changeSetId } : {}),
    ...(operationId !== undefined ? { operationId } : {}),
    ...(operationStatus !== undefined ? { operationStatus } : {}),
  };
}

/** An id or state name from the failure envelope: letters, digits, `-` and
 *  `_` only, 64 characters at most, so it is safe to print and forward. */
function cleanProposalToken(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const t = v.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
  return t === '' ? undefined : t;
}

/** Why a commit (or approve) was refused for a proposal in this state. */
export function proposalNotApprovedText(status: string): string {
  switch (status) {
    case 'PROPOSED':
      return 'This proposal is still waiting for approval, so it cannot be committed. Nothing was changed. A person has to approve it first.';
    case 'COMMITTING':
      return 'Another commit of this proposal is in flight right now. Do not send it again: wait, then check its state with `mixshift ads proposals show`. Nothing new was sent.';
    case 'COMMITTED':
      return 'This proposal was already committed, so it was not sent again. Nothing new was changed. See the audit id with `mixshift ads proposals show`.';
    case 'UNCERTAIN':
      return 'An earlier commit of this proposal ended uncertain: Amazon may have applied it. It was not sent again. Re-list the targeted entities and check them first, and do not propose it again until you have.';
    case 'FAILED':
      return 'An earlier commit of this proposal failed (Amazon refused it, nothing was applied), so it cannot be committed again. Propose the change again if it is still wanted.';
    case 'REJECTED':
      return 'This proposal was rejected, so it can never be committed. Nothing was changed. Propose the change again if it is still wanted.';
    case 'EXPIRED':
      return 'This proposal expired before it was approved and committed. Nothing was changed. Propose the change again.';
    case 'STALE':
      return 'This proposal went stale: the live values moved after it was written. Nothing was changed. Propose the change again from the current values.';
    default:
      return `This proposal is in state ${status}, not APPROVED, so it cannot be committed. Nothing was changed. Check it with \`mixshift ads proposals show\`.`;
  }
}

/** The `drift` list the gateway attaches to `proposal_stale`: one object per
 *  field whose live value moved. Bounded (50 rows, 20 keys, short strings) and
 *  primitives only, because it is printed and forwarded verbatim. */
function parseDrift(
  v: unknown,
): Array<Record<string, string | number | boolean | null>> | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: Array<Record<string, string | number | boolean | null>> = [];
  for (const item of v.slice(0, 50)) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) continue;
    const row: Record<string, string | number | boolean | null> = {};
    for (const [k, val] of Object.entries(item as Record<string, unknown>).slice(0, 20)) {
      if (val === null || typeof val === 'number' || typeof val === 'boolean') row[k] = val;
      else if (typeof val === 'string') row[k] = val.slice(0, 200);
    }
    out.push(row);
  }
  return out.length > 0 ? out : undefined;
}

/** Most refused items, SKUs or problems carried and printed (the gateway caps at 200 too). */
export const MAX_REFUSED_ENTRIES = 200;

function textOrNull(v: unknown): string | null {
  return cleanServerText(typeof v === 'number' ? String(v) : v) ?? null;
}

/** The gateway's `refusedItems` (`{ index, code, reason }`, Amazon's words),
 *  bounded and made inert for a terminal. */
export function parseRefusedItems(v: unknown): RefusedWriteItem[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: RefusedWriteItem[] = [];
  for (const item of v.slice(0, MAX_REFUSED_ENTRIES)) {
    if (typeof item !== 'object' || item === null) continue;
    const o = item as Record<string, unknown>;
    out.push({
      index: typeof o.index === 'number' && Number.isInteger(o.index) && o.index >= 0 ? o.index : null,
      code: textOrNull(o.code),
      reason: textOrNull(o.reason) ?? textOrNull(o.message) ?? 'Amazon refused this item without a reason.',
    });
  }
  return out.length > 0 ? out : undefined;
}

/** The gateway's `perSku` on a refused listings commit: each SKU's verdict,
 *  with Amazon's issues (INVALID) or the transport's detail (ERROR). */
export function parsePerSku(v: unknown): SkuVerdict[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: SkuVerdict[] = [];
  for (const item of v.slice(0, MAX_REFUSED_ENTRIES)) {
    if (typeof item !== 'object' || item === null) continue;
    const o = item as Record<string, unknown>;
    const sku = textOrNull(o.sku);
    if (sku === null) continue;
    const issues = Array.isArray(o.issues)
      ? o.issues
          .slice(0, 50)
          .filter((i): i is Record<string, unknown> => typeof i === 'object' && i !== null)
          .map((i) => {
            const attrs = Array.isArray(i.attributeNames)
              ? i.attributeNames.slice(0, 20).map(textOrNull).filter((a): a is string => a !== null)
              : [];
            return {
              code: textOrNull(i.code),
              message: textOrNull(i.message),
              severity: textOrNull(i.severity),
              ...(attrs.length > 0 ? { attributeNames: attrs } : {}),
            };
          })
      : [];
    const detail = cleanServerText(o.detail);
    out.push({
      sku,
      status: textOrNull(o.status),
      ...(issues.length > 0 ? { issues } : {}),
      ...(detail !== undefined ? { detail } : {}),
    });
  }
  return out.length > 0 ? out : undefined;
}

/** The gateway's `operationProblems` on a FAILED inbound operation
 *  (Amazon's `{ code, severity, message, details }`). */
export function parseOperationProblems(v: unknown): OperationProblem[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: OperationProblem[] = [];
  for (const item of v.slice(0, MAX_REFUSED_ENTRIES)) {
    if (typeof item !== 'object' || item === null) continue;
    const o = item as Record<string, unknown>;
    const details = cleanServerText(o.details);
    out.push({
      code: textOrNull(o.code),
      severity: textOrNull(o.severity),
      message: textOrNull(o.message),
      ...(details !== undefined ? { details } : {}),
    });
  }
  return out.length > 0 ? out : undefined;
}

/** The gateway's preview/commit `warnings` (`string[]`; its own notes, such as
 *  the DSP location warning). Strings only, bounded, inert for a terminal. */
export function parseWarnings(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = v
    .slice(0, 50)
    .map((w) =>
      typeof w === 'object' && w !== null
        ? cleanServerText((w as Record<string, unknown>).message)
        : cleanServerText(w),
    )
    .filter((w): w is string => w !== undefined);
  return out.length > 0 ? out : undefined;
}

/** Text lines for preview warnings (stderr). */
export function warningLines(warnings: string[] | undefined): string[] {
  return (warnings ?? []).map((w) => `  warning: ${w}`);
}

/** Pass through the `candidates` array the service attaches to a multi-
 *  marketplace `merchant_not_found`. Keeps only the fields we render/forward. */
function parseCandidates(v: unknown): MerchantCandidate[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: MerchantCandidate[] = [];
  for (const item of v) {
    if (typeof item !== 'object' || item === null) continue;
    const o = item as Record<string, unknown>;
    const legacySellerId =
      typeof o.legacySellerId === 'number' || typeof o.legacySellerId === 'string'
        ? o.legacySellerId
        : undefined;
    out.push({
      legacySellerId,
      amazonSellerId: strOrUndef(o.amazonSellerId),
      marketplaceId: strOrUndef(o.marketplaceId) ?? null,
      countryCode: strOrUndef(o.countryCode) ?? null,
      marketplaceName: strOrUndef(o.marketplaceName) ?? null,
      name: strOrUndef(o.name),
    });
  }
  return out.length > 0 ? out : undefined;
}

/** Fallback when an infra layer answered with a bare status (no envelope). */
function statusOnlyFailure(
  httpStatus: number,
  detail?: string,
  surface?: AmazonSurface,
): ReportFailure {
  const kind = statusToKind(httpStatus);
  return {
    ok: false,
    kind,
    friendly: defaultFriendly(kind, surface),
    message:
      `Service returned HTTP ${httpStatus} without a recognized error ` +
      `envelope${detail ? `: ${detail}` : '.'}`,
    httpStatus,
  };
}

/** Reverse-map a status to a kind, but ONLY where doing so is sound.
 *
 * The service's own kind->status map is NOT injective, so a general reverse
 * mapping invents facts. Measured against mx-legacy-auth `STATUS_BY_KIND`:
 * 404 is BOTH `merchant_not_found` and `change_set_not_found`; 409 covers six
 * kinds (`reauth_required`, `change_set_expired`, `change_set_already_
 * committed`, `approval_mismatch`, `stale_approval`, `schema_drift`); 403,
 * 502 and 503 are each ambiguous too. Labelling a 404 `merchant_not_found`
 * would tell a user with an expired change set to go fix their merchant
 * selection — worse than saying nothing, because it points at the wrong fix.
 *
 * So this narrows to the cases where the answer cannot be wrong:
 *   400 + amazon_error_code -> bad_request. 400 ALONE is not enough: the
 *       service emits `bad_request`, `report_retired`, `too_many_items` and
 *       `invalid_request` at 400. `bad_request` is documented to users as
 *       "AMAZON rejected the request" with the code attached, so it is only
 *       honest when Amazon's code is actually present; that code is the
 *       evidence Amazon, not the service, did the rejecting.
 *   400 + source 'request' (no Amazon code) -> invalid_request. The gateway's
 *       own contract field says the caller's input was refused, and every
 *       request-sourced kind at 400 means "change the request", so a future
 *       kind of that shape still reads as terminal rather than "try again".
 *   429 -> throttled    (sole occupant of that status)
 * Everything else stays `unknown`, which is honest rather than confident.
 *
 * Used only when the service sends a kind we do not recognize. See mx-ops#43.
 */
function safeKindForStatus(
  httpStatus: number,
  amazonErrorCode?: string,
  source?: string,
): ReportFailureKind {
  if (httpStatus === 400 && amazonErrorCode) return 'bad_request';
  if (httpStatus === 400 && source === 'request') return 'invalid_request';
  if (httpStatus === 429) return 'throttled';
  return 'unknown';
}

function statusToKind(httpStatus: number): ReportFailureKind {
  switch (httpStatus) {
    case 400:
      return 'bad_request';
    case 403:
      return 'restricted_report';
    case 404:
      return 'merchant_not_found';
    case 409:
      return 'reauth_required';
    case 429:
      return 'throttled';
    case 503:
      return 'spapi_not_configured';
    case 502:
    case 504:
      return 'host_unreachable';
    default:
      return 'unknown';
  }
}

/** A call that can change something ended without an answer we can trust.
 *  Mirrors the service's own unknown-outcome envelope (`requestOutcome`), so a
 *  caller handles a lost answer the same way wherever it was lost. */
/** A call that can change something ended without an answer we can trust.
 *  Mirrors the service's own unknown-outcome envelope, kind included: the
 *  service keeps `host_unreachable` for an Amazon timeout and `unknown` for a
 *  lost 2xx body, and adds `requestOutcome: 'unknown'` to both. */
function uncertainOutcome(
  kind: 'host_unreachable' | 'unknown',
  lead: string,
  message: string,
  httpStatus?: number,
): ReportFailure {
  return {
    ok: false,
    kind,
    friendly:
      `${lead} Check whether it did before sending it again: resending can create a ` +
      "duplicate report or apply a change twice. For a report, the operation's notes " +
      '(`mixshift ads operations`) say how to check.',
    message,
    ...(httpStatus !== undefined ? { httpStatus } : {}),
    requestOutcome: 'unknown',
  };
}

/** The request may have reached the service: our own deadline fired
 *  (`AbortSignal.timeout` rejects with a DOMException named TimeoutError), or
 *  the socket closed after the request went out (undici UND_ERR_SOCKET).
 *  A refused, DNS, TLS or connect-timeout failure means nothing was sent. */
function mayHaveArrived(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const e = err as { name?: unknown; cause?: { code?: unknown } };
  return e.name === 'TimeoutError' || e.cause?.code === 'UND_ERR_SOCKET';
}

function hostUnreachable(message: string): ReportFailure {
  return {
    ok: false,
    kind: 'host_unreachable',
    friendly:
      'The MixShift service is unreachable. Check your network or try again ' +
      'in a minute.',
    message,
  };
}

function sessionFailureFromError(err: unknown): ReportFailure {
  const message = err instanceof Error ? err.message : String(err);
  // getValidAccessToken throws two shapes: "No datahub credentials found..."
  // (never signed in) and "Your MixShift session expired..." (refresh 401).
  const expired = /expired|refresh/i.test(message);
  return {
    ok: false,
    kind: expired ? 'session_expired' : 'not_authenticated',
    friendly: expired
      ? 'Your MixShift session expired. Run `mixshift auth login` to ' +
        're-authenticate.'
      : "You're not signed in to MixShift. Run `mixshift auth login` first.",
    message,
  };
}

function defaultFriendly(kind: ReportFailureKind, surface?: AmazonSurface): string {
  switch (kind) {
    case 'spapi_not_configured':
      return (
        "Amazon SP-API isn't enabled for this MixShift account yet. Contact " +
        'MixShift ops to turn it on.'
      );
    case 'ads_not_configured':
      return (
        "The Amazon Ads API isn't enabled on the MixShift service yet. " +
        'Contact MixShift ops.'
      );
    case 'insufficient_scope':
      return insufficientScopeCopy();
    case 'reauth_required':
      return (
        'This Amazon merchant needs to be re-authorized in MixShift before ' +
        'this call can run. Until someone re-connects the account in the ' +
        'MixShift app, every call against it will fail the same way, so do ' +
        'not retry this one or run the rest of a change set against it.'
      );
    case 'merchant_inactive':
      return (
        'This merchant is not active for Amazon Ads in MixShift, so Amazon ' +
        'will not serve data for it. Someone has to activate it in the ' +
        'MixShift platform first. Re-authorizing will not help: the Amazon ' +
        'connection is working, this is an activation setting. Until it is ' +
        'activated every call against this merchant fails the same way, so ' +
        'do not retry this one or run the rest of a change set against it.'
      );
    case 'profile_not_authorized':
      return (
        'Amazon says the advertising account this merchant is connected ' +
        'through does not have access to it. The MixShift connection itself ' +
        'is working, so re-authorizing will not change this. Check that the ' +
        'advertising login has access to this advertiser in Amazon Ads, or ' +
        'contact MixShift support so the merchant can be re-mapped. Retrying ' +
        'unchanged will not help.'
      );
    case 'bad_request':
      return (
        `${requestLabel(surface)} was rejected by Amazon because of the ` +
        'request itself, not a MixShift or Amazon outage. Retrying it ' +
        'unchanged will not help.'
      );
    case 'ads_write_refused':
      return 'Amazon refused every item of this write. Nothing was changed at Amazon.';
    case 'listings_write_refused':
      return 'Amazon applied no SKU of this listings change. Nothing was changed at Amazon.';
    case 'inbound_write_failed':
      return 'Amazon ended this inbound operation FAILED. Nothing was applied.';
    case 'invalid_request':
      return (
        `${requestLabel(surface)} was refused by MixShift before anything was ` +
        'sent to Amazon: something in the request has to change. Retrying it ' +
        'unchanged will fail the same way.'
      );
    case 'too_many_items':
      return (
        'That is too many items for a single synchronous call. Start it as a ' +
        'background run (--async) and poll it, or send fewer items. Retrying ' +
        'it unchanged will not help.'
      );
    case 'restricted_report':
      return (
        surface === 'report'
        ? 'Amazon rejected this report as restricted. It requires a Restricted ' +
          'Data Token / PII role that MixShift does not hold. Pull the report in ' +
          'its default (non-PII) form, or choose a different report.'
        : 'Amazon denied access to this operation. It may need a role or ' +
          'restricted-data access that MixShift does not hold, or this ' +
          "merchant's authorization may predate that role and need " +
          're-authorizing.'
      );
    case 'merchant_not_found':
      return (
        'No Amazon merchant matched that selector. Run `mixshift amazon ' +
        'merchants` to see which merchants you can pull for.'
      );
    case 'proposal_not_found':
      return 'No proposal with that id exists for this account. Run `mixshift ads proposals list` to see them.';
    case 'proposal_expired':
      return 'This proposal expired before it was committed. Nothing was changed. Propose the change again.';
    case 'proposal_not_approved':
      return 'This proposal is not in an approved state, so it cannot be committed. Nothing was changed. Check its state with `mixshift ads proposals show`.';
    case 'proposal_hash_mismatch':
      return 'The proposal on file is not the one that was approved. Nothing was changed. Fetch it again with `mixshift ads proposals show` and review it.';
    case 'proposal_stale':
      return 'The live values changed after this proposal was written, so it was not applied. Nothing was changed. Propose the change again from the current values.';
    case 'proposal_guard_ack_required':
      return 'This proposal changes a money value by more than the safety threshold. The person approving it must pass --acknowledge-guard to confirm they saw that.';
    case 'proposal_before_state_unavailable':
      return 'An item in this proposal is missing from the live account snapshot, so the values to check against are unavailable and it cannot be written or committed safely. Re-list the entities to confirm the ids, then propose the change again.';
    case 'approval_requires_human':
      return 'Approval has to come from a person\'s own sign-in, in a different session from the one that proposed it. Service credentials and scheduled routines cannot approve or reject. Ask the person to approve from their own session or the claude.ai app.';
    case 'proposal_limit_reached':
      return 'This account already has the maximum number of open proposals. Approve, reject or wait for some to expire, then propose again.';
    case 'throttled':
      return (
        `Amazon is rate-limiting ${requestPlural(surface)} right now. Wait a ` +
        'moment and retry.'
      );
    case 'paced':
      return (
        'MixShift is spacing out these requests to stay inside a limit Amazon sets. ' +
        'Wait a moment and send this again.'
      );
    case 'report_fatal':
      return (
        'Amazon did not produce this report. A FATAL status usually means the ' +
        'report type does not apply to this merchant or the window is invalid; ' +
        'a CANCELLED status usually means Amazon had no data for this request ' +
        'and window, which is not an access problem. When a status line (or ' +
        'report_status in --json) is shown, it says which.'
      );
    case 'host_unreachable':
      return (
        'The MixShift service is unreachable. Check your network or try again ' +
        'in a minute.'
      );
    case 'download_failed':
      return (
        'The report download did not complete (it kept timing out or dropping ' +
        'the connection). The report itself is still ready; try fetching it ' +
        'again in a moment.'
      );
    case 'not_authenticated':
      return (
        "You're not signed in to MixShift. Run `mixshift auth login` first."
      );
    case 'session_expired':
      return (
        'Your MixShift session expired. Run `mixshift auth login` to ' +
        're-authenticate.'
      );
    case 'unknown':
    default:
      return (
        `${requestLabel(surface)} failed unexpectedly. Try it once more; if it ` +
        'fails again, tell MixShift with `mixshift feedback` rather than retrying.'
      );
  }
}

function strOrUndef(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

function numOrUndef(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function safeJsonPreview(json: unknown): string {
  try {
    const s = JSON.stringify(json);
    return s.length > 300 ? s.slice(0, 300) + '...' : s;
  } catch {
    return String(json);
  }
}
