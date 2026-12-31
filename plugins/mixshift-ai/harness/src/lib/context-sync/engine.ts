/**
 * Org-context sync engine — the logic behind `mixshift context
 * status|pull|push|sync|migrate`.
 *
 * Model: the server (/api/context) is the source of truth for org-shared
 * brand context docs; the local files under ~/.mixshift/clients/<brand>/
 * are the cache the skills read. Per doc we track the last-synced server
 * revision + content hash in a per-brand ledger (state.ts) and derive a
 * verdict:
 *
 *                       server unchanged      server moved
 *   local unchanged     in-sync               server-ahead
 *   local edited        local-ahead           diverged
 *
 * plus 'local-only' / 'server-only' for one-sided docs. Untracked docs that
 * exist on both sides are 'in-sync' when content hashes match, otherwise
 * 'diverged' (we can't attribute the difference). The engine NEVER merges
 * content — diverged docs need an explicit --force pull or push.
 *
 * Every function returns structured result objects; the command layer
 * (commands/context.ts) does all formatting.
 */

import { randomUUID } from 'node:crypto';
import { mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { contextSchema, normalizeLegacyTacosFields } from '../context/schema.js';
import { createContextSyncClient, type ContextSyncClient } from './client.js';
import {
  corpusKey,
  hashContent,
  isSafeCorpusName,
  listLocalBrands,
  localPathForKey,
  readLocalDocs,
} from './local.js';
import {
  ledgerDivergedDocs,
  ledgerUnsupportedDocs,
  loadState,
  resolveLedgerIdentity,
  saveState,
  type ContextSyncDocState,
  type ContextSyncState,
} from './state.js';
import type {
  ContextSyncFailureKind,
  DocActionReport,
  DocKey,
  DocStatusReport,
  DocType,
  DocVerdict,
  LocalDoc,
  PutDocResult,
  WireManifestBrand,
  WireManifestDoc,
} from './types.js';

// ---------------------------------------------------------------------------
// Public result shapes
// ---------------------------------------------------------------------------

export type BrandStatusResult =
  | { ok: true; brand: string; docs: DocStatusReport[] }
  | { ok: false; brand: string; message: string; kind?: ContextSyncFailureKind };

/**
 * A DocActionReport additionally carrying the classified failure `kind`
 * (red-team fix 6) when action:'error' came from a client call
 * (fetchDoc/putDoc) that itself returned one — additive and engine.ts-local
 * (DocActionReport itself, in types.ts, is unchanged). Only pull/push/sync's
 * BrandActionResult need this extra bit, to let autosync.ts's read-preflight
 * tell a network-shaped per-doc failure (kind:'host_unreachable') apart from
 * any other kind without re-parsing the report's `detail` text. Mirrors
 * exactly how BrandActionResult/BrandStatusResult already carry the
 * brand-level `kind` from a failed manifest fetch (see buildDocPairs).
 */
type DocActionReportWithKind = DocActionReport & { kind?: ContextSyncFailureKind };

export type BrandActionResult =
  | { ok: true; brand: string; reports: DocActionReportWithKind[] }
  | { ok: false; brand: string; message: string; kind?: ContextSyncFailureKind };

export interface MigrateBrandSummary {
  brand: string;
  reports: DocActionReport[];
}

export type MigrateResult =
  | { ok: true; brands: MigrateBrandSummary[] }
  | { ok: false; message: string };

export interface EngineOptions {
  dataDirOverride?: string;
  /** Injectable for tests; defaults to the real HTTP client. */
  client?: ContextSyncClient;
  /**
   * Pre-fetched manifest brands. One GET covers every brand, so the command
   * layer fetches once and reuses it across a multi-brand loop; when absent
   * the engine fetches the manifest itself.
   */
  manifest?: WireManifestBrand[];
  /**
   * Called with the manifest brands after a SUCCESSFUL live fetch made by the
   * engine itself (never when `manifest` above was supplied). autosync uses
   * it to keep the org-manifest cache warm, so the brand-lifecycle notice at
   * Step 0 reads a fresh cache instead of paying a second round trip. Errors
   * thrown by the callback are swallowed: it can never fail a sync.
   */
  onManifest?: (brands: WireManifestBrand[]) => void | Promise<void>;
  /**
   * Ledger identity override (tests). Defaults to resolveLedgerIdentity()
   * over the stored credentials; explicit null = "no identity available"
   * (identity checks are skipped).
   */
  identity?: string | null;
}

// ---------------------------------------------------------------------------
// Doc pairing + verdicts
// ---------------------------------------------------------------------------

interface DocPair {
  key: DocKey;
  docType: DocType;
  corpusName?: string;
  local?: LocalDoc;
  manifestDoc?: WireManifestDoc;
  state?: ContextSyncDocState;
  verdict: DocVerdict;
  /**
   * Set when this key folds (NFC + lowercase) onto at least one OTHER key:
   * on case-insensitive filesystems the group is one physical file, so no
   * read/write action may run for any member. Holds every raw key in the
   * group for the error message.
   */
  collision?: DocKey[];
}

/** The doc_types this plugin knows how to map to local files. A newer
 *  server may publish more; those are reported as skipped, never keyed
 *  (an unknown type must not fall through to a filesystem path). */
const KNOWN_DOC_TYPES: ReadonlySet<string> = new Set([
  'context',
  'narrative',
  'brain',
  'config',
  'research',
  'corpus',
]);

function verdictFor(
  local: LocalDoc | undefined,
  manifestDoc: WireManifestDoc | undefined,
  state: ContextSyncDocState | undefined,
): DocVerdict | null {
  if (!local && !manifestDoc) return null; // absent everywhere → not reported
  // A ledger entry is proof the doc WAS on the server: local + state with no
  // manifest entry means someone deleted it org-side — 'server-deleted', so
  // push/sync never silently resurrect it. Without state it's a plain
  // never-uploaded 'local-only'.
  if (local && !manifestDoc) return state ? 'server-deleted' : 'local-only';
  if (!local && manifestDoc) return 'server-only';
  // Both exist from here on.
  if (local!.hash === manifestDoc!.content_hash) return 'in-sync';
  if (!state) return 'diverged'; // untracked + contents differ: unattributable
  const locallyModified = local!.hash !== state.last_synced_hash;
  // "Server moved" means the server head's CONTENT differs from what we last
  // synced — compare content hashes, NOT revision numbers. A revision can
  // advance without a net content change (an add-then-revert round-trip, a
  // no-op re-save, another person's edit that lands the same bytes), and a
  // bare revision comparison would then flag a false 'diverged' on the next
  // local edit and push the user toward --force. This is the same content
  // test the in-sync branch above uses; keeping both on content keeps the two
  // paths in agreement. (adoptInSyncState fast-forwards the stale revision
  // pointer on the next pull/push/sync.)
  const serverMoved = manifestDoc!.content_hash !== state.last_synced_hash;
  if (locallyModified && serverMoved) return 'diverged';
  if (locallyModified) return 'local-ahead';
  if (serverMoved) return 'server-ahead';
  // Unreachable via content comparison (all three hashes would be equal ->
  // caught by the in-sync branch), but kept as a defensive fail-safe.
  return 'diverged';
}

/** Stable display order: fixed text docs first, then corpora alphabetically. */
const KEY_ORDER: Record<string, number> = { context: 0, narrative: 1, brain: 2, config: 3, research: 4 };

function compareKeys(a: DocKey, b: DocKey): number {
  const ra = KEY_ORDER[a] ?? 5;
  const rb = KEY_ORDER[b] ?? 5;
  if (ra !== rb) return ra - rb;
  return a < b ? -1 : a > b ? 1 : 0;
}

type PairsResult =
  | {
      ok: true;
      pairs: DocPair[];
      /** Per-doc problems found while MAPPING the manifest (unsafe corpus
       *  names → 'error', unknown doc types → 'skipped'). Never keyed, so
       *  they can't reach a filesystem path; pull/push/sync prepend them
       *  to their reports. */
      issues: DocActionReport[];
      state: ContextSyncState;
      /** True when housekeeping mutated the ledger (stale entries dropped)
       *  and the next saveState should persist even if no action ran. */
      stateDirty: boolean;
    }
  | { ok: false; message: string; kind?: ContextSyncFailureKind };

async function buildDocPairs(
  brandSlug: string,
  options: EngineOptions,
): Promise<PairsResult> {
  const client = options.client ?? createContextSyncClient({ dataDirOverride: options.dataDirOverride });

  let manifestBrands = options.manifest;
  if (!manifestBrands) {
    const manifest = await client.fetchManifest();
    // Thread the failure `kind` through (US4): a network/offline-shaped
    // manifest fetch (kind:'host_unreachable', see client.ts) is what lets
    // autosync.ts's read-preflight tell "could not reach the org store"
    // apart from a credentials/scope/server-side failure without having to
    // sniff the friendly TEXT, which only this call site can still classify
    // reliably — pull/push/sync/computeStatus just pass it through unchanged.
    if (!manifest.ok) return { ok: false, message: manifest.friendly, kind: manifest.kind };
    manifestBrands = manifest.brands;
    if (options.onManifest) {
      try {
        await options.onManifest(manifestBrands);
      } catch {
        // Advisory side channel (cache warm-up); never fails the sync.
      }
    }
  }
  const manifestBrand = manifestBrands.find((b) => b.brand_slug === brandSlug);

  const localDocs = await readLocalDocs(brandSlug, options.dataDirOverride);
  const identity =
    options.identity !== undefined
      ? options.identity
      : await resolveLedgerIdentity(options.dataDirOverride);
  const state = await loadState(brandSlug, options.dataDirOverride, identity);

  const localByKey = new Map<DocKey, LocalDoc>(localDocs.map((d) => [d.key, d]));
  const manifestByKey = new Map<DocKey, WireManifestDoc>();
  const issues: DocActionReport[] = [];
  for (const d of manifestBrand?.docs ?? []) {
    if (!KNOWN_DOC_TYPES.has(d.doc_type)) {
      // Forward compat: report and move on — the old fallthrough turned an
      // unknown type into a write to the corpora DIRECTORY path.
      issues.push({
        key: d.doc_type as DocKey,
        docType: d.doc_type,
        action: 'skipped',
        detail: `unknown doc_type '${String(d.doc_type)}' in the org manifest — update the plugin to sync it`,
      });
      continue;
    }
    if (d.doc_type === 'corpus') {
      // A corpus manifest entry without a name is malformed — skip defensively.
      if (d.corpus_name === undefined) continue;
      // SECURITY: the manifest is server-controlled and a corpus name
      // becomes a local path under corpora/ on pull. An unsafe name
      // ('../../evil', 'a:b' NTFS stream, ...) must never become a key.
      if (!isSafeCorpusName(d.corpus_name)) {
        issues.push({
          key: corpusKey(d.corpus_name),
          docType: 'corpus',
          corpusName: d.corpus_name,
          action: 'error',
          detail:
            `unsafe corpus name ${JSON.stringify(d.corpus_name)} in the org manifest — ` +
            'refusing to sync it; rename it server-side',
        });
        continue;
      }
      manifestByKey.set(corpusKey(d.corpus_name), d);
      continue;
    }
    manifestByKey.set(d.doc_type, d);
  }

  // Housekeeping: a ledger entry whose doc is gone from BOTH sides is stale
  // (e.g. a server-side deletion the user accepted by deleting the local
  // file). Drop it so it can't produce a spurious 'server-deleted' later.
  let stateDirty = false;
  for (const key of Object.keys(state.docs)) {
    if (!localByKey.has(key as DocKey) && !manifestByKey.has(key as DocKey)) {
      delete state.docs[key];
      stateDirty = true;
    }
  }

  const keys = [...new Set<DocKey>([...localByKey.keys(), ...manifestByKey.keys()])].sort(
    compareKeys,
  );

  // Case/unicode collision guard: distinct keys that fold (NFC + lowercase)
  // to the same string are one physical file on case-insensitive filesystems
  // (Windows, default macOS) — e.g. manifest 'corpus/Tone.md' vs local
  // 'corpus/tone.md' would let a 'server-only' pull overwrite unsynced local
  // edits without --force. Mark every member of such a group.
  const byFoldedKey = new Map<string, DocKey[]>();
  for (const key of keys) {
    const folded = key.normalize('NFC').toLowerCase();
    const group = byFoldedKey.get(folded);
    if (group) group.push(key);
    else byFoldedKey.set(folded, [key]);
  }

  const pairs: DocPair[] = [];
  for (const key of keys) {
    const local = localByKey.get(key);
    const manifestDoc = manifestByKey.get(key);
    const docState = state.docs[key];
    const verdict = verdictFor(local, manifestDoc, docState);
    if (verdict === null) continue;
    const docType: DocType = local?.docType ?? manifestDoc!.doc_type;
    const corpusName = local?.corpusName ?? manifestDoc?.corpus_name;
    const collisionGroup = byFoldedKey.get(key.normalize('NFC').toLowerCase())!;
    pairs.push({
      key,
      docType,
      ...(corpusName !== undefined ? { corpusName } : {}),
      ...(local ? { local } : {}),
      ...(manifestDoc ? { manifestDoc } : {}),
      ...(docState ? { state: docState } : {}),
      verdict,
      ...(collisionGroup.length > 1 ? { collision: collisionGroup } : {}),
    });
  }
  return { ok: true, pairs, issues, state, stateDirty };
}

// ---------------------------------------------------------------------------
// status
// ---------------------------------------------------------------------------

export async function computeStatus(
  brandSlug: string,
  options: EngineOptions = {},
): Promise<BrandStatusResult> {
  const built = await buildDocPairs(brandSlug, options);
  if (!built.ok) return { ok: false, brand: brandSlug, message: built.message, kind: built.kind };

  const unsupported = new Set(ledgerUnsupportedDocs(built.state));
  const docs: DocStatusReport[] = built.pairs.map((p) => ({
    key: p.key,
    docType: p.docType,
    ...(p.corpusName !== undefined ? { corpusName: p.corpusName } : {}),
    verdict: p.verdict,
    locallyModified: Boolean(
      p.local && (!p.state || p.local.hash !== p.state.last_synced_hash),
    ),
    serverRevision: p.manifestDoc?.revision ?? null,
    syncedRevision: p.state?.server_revision ?? null,
    ...localProblem(p),
    ...(p.verdict === 'local-only' && unsupported.has(p.key) ? { unsupported: true as const } : {}),
    ...(p.manifestDoc
      ? {
          serverUpdatedAt: p.manifestDoc.updated_at,
          serverUpdatedBy: p.manifestDoc.updated_by_actor,
        }
      : {}),
  }));
  return { ok: true, brand: brandSlug, docs };
}

// ---------------------------------------------------------------------------
// Content validation (pull, push, sync, migrate)
// ---------------------------------------------------------------------------

/**
 * Validate doc content before it touches the local cache (pull) or the org
 * store (push, sync, pushAfterWrite and migrate, all through pushOneDoc). context docs must be YAML AND pass the brand-context Zod
 * schema (with the legacy-tacos pre-normalization the loader applies);
 * brain/config/research must parse as YAML; narrative/corpus travel as-is.
 */
export function validateDocContent(
  docType: DocType,
  content: string,
): { ok: true } | { ok: false; detail: string } {
  if (docType === 'narrative' || docType === 'corpus') return { ok: true };

  let parsed: unknown;
  try {
    parsed = parseYaml(content);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, detail: `malformed YAML: ${message}` };
  }
  if (docType !== 'context') return { ok: true };

  const result = contextSchema.safeParse(normalizeLegacyTacosFields(parsed));
  if (!result.success) {
    const issues = result.error.issues
      .slice(0, 3)
      .map((i) => `${i.path.length > 0 ? i.path.join('.') : '(root)'}: ${i.message}`)
      .join('; ');
    const more = result.error.issues.length > 3 ? '; ...' : '';
    return { ok: false, detail: `schema violation: ${issues}${more}` };
  }
  return { ok: true };
}

/** A validation detail as one short line (YAML errors carry a multi-line excerpt of the file). */
function oneLine(detail: string): string {
  return detail.split('\n')[0]!.trim().replace(/:$/, '').slice(0, 300);
}

/** `problem` for a status row: a push would upload this file, and would refuse it as it is. */
function localProblem(pair: DocPair): { problem?: string } {
  if (!pair.local || pair.verdict === 'in-sync' || pair.verdict === 'server-ahead') return {};
  const valid = validateDocContent(pair.docType, pair.local.content);
  return valid.ok ? {} : { problem: oneLine(valid.detail) };
}

// ---------------------------------------------------------------------------
// Shared per-doc actions
// ---------------------------------------------------------------------------

/**
 * Self-heal the ledger for an in-sync doc. 'in-sync' means the local hash
 * equals the server content hash, so adopting the manifest revision + local
 * hash is exactly correct — this lets a lost/corrupt state file (which the
 * verdict matrix degrades to 'diverged' on the next edit) recover during any
 * pull/push/sync instead of forcing a --force resolution later.
 * Returns true when the ledger changed.
 */
function adoptInSyncState(pair: DocPair, state: ContextSyncState): boolean {
  if (!pair.local || !pair.manifestDoc) return false;
  const cur = state.docs[pair.key];
  if (
    cur &&
    cur.server_revision === pair.manifestDoc.revision &&
    cur.last_synced_hash === pair.local.hash
  ) {
    return false;
  }
  state.docs[pair.key] = {
    server_revision: pair.manifestDoc.revision,
    last_synced_hash: pair.local.hash,
    last_synced_at: new Date().toISOString(),
  };
  return true;
}

/** Names ONE doc: without --doc, --force would act on every diverged doc of the brand. */
function conflictInstructions(brandSlug: string, key: DocKey): string {
  return (
    `resolve with \`mixshift context pull --brand ${brandSlug} --doc ${key} --force\` (take the ` +
    `server version) or \`mixshift context push --brand ${brandSlug} --doc ${key} --force\` (overwrite it)`
  );
}

function serverDeletedDetail(brandSlug: string, key: DocKey): string {
  return (
    'deleted from the org store — delete the local file to accept the deletion, ' +
    `or recreate it with \`mixshift context push --brand ${brandSlug} --doc ${key} --force\``
  );
}

function collisionReport(pair: DocPair): DocActionReport {
  return reportFor(
    pair,
    'error',
    `case/unicode collision: ${(pair.collision ?? []).join(', ')} resolve to the same ` +
      'file on case-insensitive filesystems — resolve server-side or rename locally; not synced',
  );
}

/**
 * Record what a pull/push/sync run learned on the ledger (mx-ops#120): the
 * doc keys it reported as conflicts become `diverged_docs` (recomputed, so a
 * resolved doc drops off), and a push or two-way sync with no per-doc errors
 * clears a `last_push` the write hook marked 'failed'. A partial run (pull or
 * push with onlyKeys) saw only some docs: it updates the divergence of those
 * docs alone and leaves `last_push` as it is.
 * Returns true when the ledger changed.
 */
function recordRunMarkers(
  state: ContextSyncState,
  reports: readonly DocActionReportWithKind[],
  run: { onlyKeys?: readonly DocKey[]; publishes: boolean },
): boolean {
  let changed = recordUnsupportedDocs(state, reports, run.onlyKeys);
  const before = ledgerDivergedDocs(state);
  const notCovered = run.onlyKeys
    ? before.filter((k) => !run.onlyKeys!.includes(k as DocKey))
    : [];
  const conflicts = [
    ...new Set([
      ...notCovered,
      ...reports.filter((r) => r.action === 'conflict').map((r) => r.key as string),
    ]),
  ].sort();
  if (conflicts.length !== before.length || conflicts.some((k, i) => k !== before[i])) {
    if (conflicts.length > 0) state.diverged_docs = conflicts;
    else delete state.diverged_docs;
    changed = true;
  }
  if (
    run.onlyKeys === undefined &&
    run.publishes &&
    state.last_push?.outcome === 'failed' &&
    !reports.some((r) => r.action === 'error')
  ) {
    state.last_push = { outcome: 'success', at: new Date().toISOString() };
    changed = true;
  }
  return changed;
}

/**
 * Keep `unsupported_docs` on the ledger current: a doc the service refused for
 * its type goes on, a doc the service now holds comes off, and a full run also
 * drops keys that no longer exist on either side. Returns true when it changed.
 */
function recordUnsupportedDocs(
  state: ContextSyncState,
  reports: readonly DocActionReportWithKind[],
  onlyKeys?: readonly DocKey[],
): boolean {
  const before = ledgerUnsupportedDocs(state);
  const next = new Set(
    onlyKeys ? before : before.filter((k) => reports.some((r) => r.key === k)),
  );
  for (const r of reports) {
    if (r.kind === 'unsupported_doc_type') next.add(r.key);
    else if (['created', 'pushed', 'noop', 'pulled', 'up-to-date'].includes(r.action)) {
      next.delete(r.key);
    }
  }
  if (next.size === before.length && before.every((k) => next.has(k))) return false;
  if (next.size > 0) state.unsupported_docs = [...next].sort();
  else delete state.unsupported_docs;
  return true;
}

function reportFor(pair: DocPair, action: DocActionReport['action'], detail?: string): DocActionReport {
  return {
    key: pair.key,
    docType: pair.docType,
    ...(pair.corpusName !== undefined ? { corpusName: pair.corpusName } : {}),
    action,
    ...(detail !== undefined ? { detail } : {}),
  };
}

/**
 * Atomic write: tmp file + rename in the target directory. The tmp BASENAME
 * is dot-prefixed so corpora enumeration can never pick a half-written file
 * up (a bare `<name>.tmp.<pid>.<ts>` leftover would be treated as a corpus
 * doc and PUSHED ORG-WIDE on the next push); on any failure the tmp is
 * best-effort unlinked before the error propagates. The suffix carries a
 * random component: pid + timestamp alone collide when two same-process
 * pulls of one doc land in the same millisecond (e.g. an autosync racing
 * an explicit pull), and interleaved writes to a SHARED tmp path could
 * rename mixed bytes into place — which a later push would then propagate
 * org-wide.
 */
async function writeFileAtomic(path: string, content: string): Promise<void> {
  const dir = dirname(path);
  await mkdir(dir, { recursive: true });
  const tmpPath = join(
    dir,
    `.${basename(path)}.tmp.${process.pid}.${Date.now()}.${randomUUID()}`,
  );
  try {
    await writeFile(tmpPath, content, 'utf8');
    await rename(tmpPath, path);
  } catch (err) {
    await unlink(tmpPath).catch(() => {});
    throw err;
  }
}

/**
 * Pull one doc: fetch → validate → atomic local write → ledger entry.
 * Returns the report plus the new ledger entry (undefined when nothing
 * changed). The local file is untouched on any failure.
 */
async function pullOneDoc(
  brandSlug: string,
  pair: DocPair,
  client: ContextSyncClient,
  dataDirOverride: string | undefined,
): Promise<{ report: DocActionReportWithKind; stateEntry?: ContextSyncDocState }> {
  const fetched = await client.fetchDoc(brandSlug, pair.docType, pair.corpusName);
  if (!fetched.ok && fetched.kind === 'unsupported_doc_type') {
    // Same rule as the PUT side: an older service is not an error.
    return {
      report: {
        ...reportFor(
          pair,
          'skipped',
          'the MixShift service cannot send this file yet; nothing was changed on this computer, ' +
            'and it is fetched by the first sync after the service is updated',
        ),
        kind: fetched.kind,
      },
    };
  }
  if (!fetched.ok) {
    // Red-team fix 6: thread the client failure's classified `kind`
    // additively onto the report — see DocActionReportWithKind above.
    return {
      report: { ...reportFor(pair, 'error', `fetch failed: ${fetched.friendly}`), kind: fetched.kind },
    };
  }
  const { doc } = fetched;

  const valid = validateDocContent(pair.docType, doc.content);
  if (!valid.ok) {
    return {
      report: reportFor(
        pair,
        'error',
        `server copy is invalid (${valid.detail}) — local file untouched`,
      ),
    };
  }

  // SECURITY re-check immediately before the local write (defense in depth
  // with the manifest-mapping filter): a corpus name resolves to a path
  // under corpora/, so an unsafe one must never reach the filesystem.
  if (pair.docType === 'corpus' && !isSafeCorpusName(pair.corpusName ?? '')) {
    return {
      report: reportFor(
        pair,
        'error',
        `unsafe corpus name ${JSON.stringify(pair.corpusName ?? '')} — refusing to write it locally`,
      ),
    };
  }

  try {
    const path = localPathForKey(brandSlug, pair.key, dataDirOverride);
    await writeFileAtomic(path, doc.content);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { report: reportFor(pair, 'error', `local write failed: ${message}`) };
  }
  return {
    report: reportFor(pair, 'pulled', `rev ${doc.revision}`),
    stateEntry: {
      server_revision: doc.revision,
      last_synced_hash: hashContent(doc.content),
      last_synced_at: new Date().toISOString(),
    },
  };
}

/**
 * Push one doc via PUT, mapping the wire result onto an action report + a
 * ledger entry. `baseRevision` undefined = unconditional create-or-conflict
 * (the local-only / migrate path). When `force` is set, a revision conflict
 * is retried exactly once against the conflict envelope's server revision.
 *
 * `force` may ONLY be set for docs whose computed verdict was 'diverged' or
 * 'server-deleted' (the states --force exists to resolve). A 'local-ahead'
 * doc that 409s mid-flight — the server moved after the manifest snapshot —
 * must surface as a conflict even under --force, never be steamrolled.
 */
async function pushOneDoc(
  brandSlug: string,
  pair: DocPair,
  client: ContextSyncClient,
  baseRevision: number | undefined,
  force: boolean,
): Promise<{ report: DocActionReportWithKind; stateEntry?: ContextSyncDocState }> {
  const local = pair.local!;
  // mx-ops#791: validate BEFORE any PUT, on every path that publishes
  // (push, push --force, sync, pushAfterWrite, migrate). An invalid doc
  // never becomes the shared state teammates pull, and --force does not
  // override this: force resolves revision conflicts, not bad content.
  // The detail names the error class ("malformed YAML" or "schema
  // violation") and where it is; the 'error' action makes the CLI exit 1.
  const valid = validateDocContent(pair.docType, local.content);
  if (!valid.ok) {
    return {
      report: {
        ...reportFor(
          pair,
          'error',
          `local file is invalid (${valid.detail}); not published, fix it and push again`,
        ),
        problem: oneLine(valid.detail),
      },
    };
  }
  const put = (base: number | undefined): Promise<PutDocResult> =>
    client.putDoc({
      brand_slug: brandSlug,
      doc_type: pair.docType,
      ...(pair.corpusName !== undefined ? { corpus_name: pair.corpusName } : {}),
      content: local.content,
      ...(base !== undefined ? { base_revision: base } : {}),
    });

  let result = await put(baseRevision);
  if (!result.ok && result.kind === 'revision_conflict' && force && result.server) {
    // Forced overwrite: re-put against the server's CURRENT revision.
    result = await put(result.server.revision);
  }

  if (result.ok) {
    const stateEntry: ContextSyncDocState = {
      server_revision: result.revision,
      last_synced_hash: local.hash,
      last_synced_at: new Date().toISOString(),
    };
    if (result.status === 'created') {
      return { report: reportFor(pair, 'created', `rev ${result.revision}`), stateEntry };
    }
    if (result.status === 'updated') {
      return { report: reportFor(pair, 'pushed', `rev ${result.revision}`), stateEntry };
    }
    // noop: the server already held identical content — adopt its revision.
    return {
      report: reportFor(pair, 'noop', `server already current (rev ${result.revision})`),
      stateEntry,
    };
  }

  if (result.kind === 'revision_conflict') {
    const who = result.server
      ? `server changed by ${result.server.updated_by_actor} at ${result.server.updated_at}; `
      : '';
    return {
      report: reportFor(pair, 'conflict', `${who}${conflictInstructions(brandSlug, pair.key)}`),
    };
  }
  if (result.kind === 'unsupported_doc_type') {
    // The service is older than this doc type (mx-ops#903). Nothing is wrong
    // with the file and the user can do nothing about it, so it is not an
    // error: the rest of the sync stands, no ledger entry is written, and the
    // doc stays 'local-only' so the first sync after the service is updated
    // uploads it.
    return {
      report: {
        ...reportFor(
          pair,
          'skipped',
          'the MixShift service cannot store this file yet; it stays on this computer and is ' +
            'shared by the first sync after the service is updated',
        ),
        kind: result.kind,
      },
    };
  }
  // Red-team fix 6: thread the client failure's classified `kind`
  // additively onto the report — see DocActionReportWithKind above.
  return {
    report: { ...reportFor(pair, 'error', `push failed: ${result.friendly}`), kind: result.kind },
  };
}

// ---------------------------------------------------------------------------
// pull / push / sync
// ---------------------------------------------------------------------------

export async function pull(
  brandSlug: string,
  options: EngineOptions & {
    force?: boolean;
    /** Fetch only these docs; every other doc is left exactly as it is. */
    onlyKeys?: readonly DocKey[];
  } = {},
): Promise<BrandActionResult> {
  const built = await buildDocPairs(brandSlug, options);
  if (!built.ok) return { ok: false, brand: brandSlug, message: built.message, kind: built.kind };
  const client =
    options.client ?? createContextSyncClient({ dataDirOverride: options.dataDirOverride });

  const wanted = (key: DocKey): boolean => !options.onlyKeys || options.onlyKeys.includes(key);
  const reports: DocActionReportWithKind[] = built.issues.filter((r) => wanted(r.key));
  let stateChanged = built.stateDirty;

  for (const pair of built.pairs) {
    if (!wanted(pair.key)) continue;
    if (pair.collision) {
      reports.push(collisionReport(pair));
      continue;
    }
    switch (pair.verdict) {
      case 'server-ahead':
      case 'server-only': {
        const { report, stateEntry } = await pullOneDoc(
          brandSlug,
          pair,
          client,
          options.dataDirOverride,
        );
        reports.push(report);
        if (stateEntry) {
          built.state.docs[pair.key] = stateEntry;
          stateChanged = true;
        }
        break;
      }
      case 'diverged': {
        if (options.force) {
          const { report, stateEntry } = await pullOneDoc(
            brandSlug,
            pair,
            client,
            options.dataDirOverride,
          );
          reports.push(report);
          if (stateEntry) {
            built.state.docs[pair.key] = stateEntry;
            stateChanged = true;
          }
        } else {
          reports.push(
            reportFor(pair, 'conflict', `diverged — ${conflictInstructions(brandSlug, pair.key)}`),
          );
        }
        break;
      }
      case 'in-sync':
        if (adoptInSyncState(pair, built.state)) stateChanged = true;
        reports.push(reportFor(pair, 'up-to-date'));
        break;
      case 'server-deleted':
        // There is no server copy to pull; deleting the local file is the
        // user's call. Never destructive, even under --force.
        reports.push(reportFor(pair, 'skipped', serverDeletedDetail(brandSlug, pair.key)));
        break;
      case 'local-ahead':
      case 'local-only':
        reports.push(
          reportFor(
            pair,
            'skipped',
            `local changes — push them with \`mixshift context push --brand ${brandSlug}\``,
          ),
        );
        break;
    }
  }

  if (recordRunMarkers(built.state, reports, { onlyKeys: options.onlyKeys, publishes: false })) {
    stateChanged = true;
  }
  if (stateChanged) await saveState(brandSlug, built.state, options.dataDirOverride);
  return { ok: true, brand: brandSlug, reports };
}

export async function push(
  brandSlug: string,
  options: EngineOptions & {
    force?: boolean;
    /** Publish only these docs; every other doc is left exactly as it is. */
    onlyKeys?: readonly DocKey[];
  } = {},
): Promise<BrandActionResult> {
  const built = await buildDocPairs(brandSlug, options);
  if (!built.ok) return { ok: false, brand: brandSlug, message: built.message, kind: built.kind };
  const client =
    options.client ?? createContextSyncClient({ dataDirOverride: options.dataDirOverride });

  const wanted = (key: DocKey): boolean => !options.onlyKeys || options.onlyKeys.includes(key);
  const reports: DocActionReportWithKind[] = built.issues.filter((r) => wanted(r.key));
  let stateChanged = built.stateDirty;

  for (const pair of built.pairs) {
    if (!wanted(pair.key)) continue;
    if (pair.collision) {
      reports.push(collisionReport(pair));
      continue;
    }
    switch (pair.verdict) {
      case 'local-ahead':
      case 'local-only': {
        // local-ahead pushes against the last-synced revision so the server
        // can detect a concurrent move; local-only omits base_revision (the
        // server creates, or reports a conflict when someone else created
        // different content first). NEVER force-retried: --force scopes to
        // diverged/server-deleted docs, so a 409 here (server moved after
        // the manifest snapshot) surfaces as a conflict.
        const baseRevision =
          pair.verdict === 'local-ahead' ? pair.state?.server_revision : undefined;
        const { report, stateEntry } = await pushOneDoc(
          brandSlug,
          pair,
          client,
          baseRevision,
          false,
        );
        reports.push(report);
        if (stateEntry) {
          built.state.docs[pair.key] = stateEntry;
          stateChanged = true;
        }
        break;
      }
      case 'server-deleted': {
        if (options.force) {
          // Deliberate recreate: PUT without base_revision; the force-retry
          // covers a racing re-create on the server side.
          const { report, stateEntry } = await pushOneDoc(
            brandSlug,
            pair,
            client,
            undefined,
            true,
          );
          reports.push(report);
          if (stateEntry) {
            built.state.docs[pair.key] = stateEntry;
            stateChanged = true;
          }
        } else {
          reports.push(reportFor(pair, 'skipped', serverDeletedDetail(brandSlug, pair.key)));
        }
        break;
      }
      case 'diverged': {
        if (options.force) {
          const { report, stateEntry } = await pushOneDoc(
            brandSlug,
            pair,
            client,
            pair.manifestDoc?.revision,
            true,
          );
          reports.push(report);
          if (stateEntry) {
            built.state.docs[pair.key] = stateEntry;
            stateChanged = true;
          }
        } else {
          const who = pair.manifestDoc
            ? `server changed by ${pair.manifestDoc.updated_by_actor} at ${pair.manifestDoc.updated_at}; `
            : '';
          reports.push(
            reportFor(pair, 'conflict', `diverged — ${who}${conflictInstructions(brandSlug, pair.key)}`),
          );
        }
        break;
      }
      case 'in-sync':
        if (adoptInSyncState(pair, built.state)) stateChanged = true;
        reports.push(reportFor(pair, 'up-to-date'));
        break;
      case 'server-ahead':
      case 'server-only':
        reports.push(
          reportFor(
            pair,
            'skipped',
            `server is ahead — fetch with \`mixshift context pull --brand ${brandSlug}\``,
          ),
        );
        break;
    }
  }

  if (
    recordRunMarkers(built.state, reports, {
      onlyKeys: options.onlyKeys,
      publishes: true,
    })
  ) {
    stateChanged = true;
  }
  if (stateChanged) await saveState(brandSlug, built.state, options.dataDirOverride);
  return { ok: true, brand: brandSlug, reports };
}

/**
 * Two-way, non-destructive sync: pull every non-conflicting server-side
 * change, push every non-conflicting local change, and LIST diverged docs
 * as conflicts. Never merges content.
 */
export async function sync(
  brandSlug: string,
  options: EngineOptions = {},
): Promise<BrandActionResult> {
  const built = await buildDocPairs(brandSlug, options);
  if (!built.ok) return { ok: false, brand: brandSlug, message: built.message, kind: built.kind };
  const client =
    options.client ?? createContextSyncClient({ dataDirOverride: options.dataDirOverride });

  const reports: DocActionReportWithKind[] = [...built.issues];
  let stateChanged = built.stateDirty;

  for (const pair of built.pairs) {
    if (pair.collision) {
      reports.push(collisionReport(pair));
      continue;
    }
    let outcome: { report: DocActionReport; stateEntry?: ContextSyncDocState } | null = null;
    switch (pair.verdict) {
      case 'server-ahead':
      case 'server-only':
        outcome = await pullOneDoc(brandSlug, pair, client, options.dataDirOverride);
        break;
      case 'local-ahead':
      case 'local-only':
        outcome = await pushOneDoc(
          brandSlug,
          pair,
          client,
          pair.verdict === 'local-ahead' ? pair.state?.server_revision : undefined,
          false,
        );
        break;
      case 'server-deleted':
        // A deliberate org-side deletion must never be resurrected by a
        // plain sync — surface the resolution options instead.
        reports.push(reportFor(pair, 'skipped', serverDeletedDetail(brandSlug, pair.key)));
        break;
      case 'diverged':
        reports.push(
          reportFor(pair, 'conflict', `diverged — ${conflictInstructions(brandSlug, pair.key)}`),
        );
        break;
      case 'in-sync':
        if (adoptInSyncState(pair, built.state)) stateChanged = true;
        reports.push(reportFor(pair, 'up-to-date'));
        break;
    }
    if (outcome) {
      reports.push(outcome.report);
      if (outcome.stateEntry) {
        built.state.docs[pair.key] = outcome.stateEntry;
        stateChanged = true;
      }
    }
  }

  if (recordRunMarkers(built.state, reports, { publishes: true })) {
    stateChanged = true;
  }
  if (stateChanged) await saveState(brandSlug, built.state, options.dataDirOverride);
  return { ok: true, brand: brandSlug, reports };
}

// ---------------------------------------------------------------------------
// migrate — the "first push" flow
// ---------------------------------------------------------------------------

/**
 * Seed the org store from this machine's local brand dirs. For every local
 * brand (or the given subset): validate context.yaml (an invalid context doc
 * is skipped with a message; the brand's OTHER docs still migrate), then PUT
 * every doc — untracked docs go up with no base_revision, so the server
 * creates them, dedupes identical content as 'noop', and reports differing
 * existing content as a conflict (surfaced for reconciliation, never forced).
 *
 * After a migrate, state ledgers exist and normal status/pull/push/sync
 * take over.
 */
export async function migrate(
  options: EngineOptions & { brands?: string[] } = {},
): Promise<MigrateResult> {
  const client =
    options.client ?? createContextSyncClient({ dataDirOverride: options.dataDirOverride });
  const brands = options.brands ?? (await listLocalBrands(options.dataDirOverride));
  const identity =
    options.identity !== undefined
      ? options.identity
      : await resolveLedgerIdentity(options.dataDirOverride);

  const summaries: MigrateBrandSummary[] = [];
  for (const brandSlug of brands) {
    const localDocs = await readLocalDocs(brandSlug, options.dataDirOverride);
    const state = await loadState(brandSlug, options.dataDirOverride, identity);
    const reports: DocActionReport[] = [];
    let stateChanged = false;

    for (const local of localDocs) {
      const pair: DocPair = {
        key: local.key,
        docType: local.docType,
        ...(local.corpusName !== undefined ? { corpusName: local.corpusName } : {}),
        local,
        verdict: 'local-only',
      };

      const valid = validateDocContent(local.docType, local.content);
      if (!valid.ok) {
        reports.push(
          reportFor(
            pair,
            'skipped',
            `local file is invalid (${valid.detail}) — fix it and re-run migrate`,
          ),
        );
        continue;
      }

      const { report, stateEntry } = await pushOneDoc(
        brandSlug,
        pair,
        client,
        state.docs[local.key]?.server_revision,
        false,
      );
      reports.push(report);
      if (stateEntry) {
        state.docs[local.key] = stateEntry;
        stateChanged = true;
      }
    }

    if (recordUnsupportedDocs(state, reports)) stateChanged = true;
    if (stateChanged) await saveState(brandSlug, state, options.dataDirOverride);
    summaries.push({ brand: brandSlug, reports });
  }
  return { ok: true, brands: summaries };
}
