/**
 * Best-effort timeline emission for committed Ads changes.
 *
 * After `mixshift ads call --commit` succeeds, the command layer calls
 * emitAdsCommitEvent to append one `action.ads_change_committed` event per
 * committed change set to the brand timeline (POST /api/timeline/event).
 *
 * HARD CONSTRAINTS (mirrored in tests):
 *   - Never fails or delays the ads commit: the POST is bounded by a short
 *     timeout and every failure is swallowed (debug log via MIXSHIFT_DEBUG
 *     at most). The function never throws.
 *   - Never guesses the brand: the committed profile's legacySellerId must
 *     resolve to ONE brand in the local registry (index.yaml) by the seller
 *     rule (pickBrandForSeller, mx-ops#664, the gateway's rule). No match, or
 *     several the rule cannot pick between → skip emission silently.
 *   - AMC (`amc.*`) operations are never emitted from here either (D-193): the
 *     instance, not the selected seller, says which brand they belong to, and the
 *     server records them against it.
 *   - DSP (`dsp.*`) operations are never emitted from here. They are not
 *     seller- or profile-scoped (the advertiser rides only in the
 *     Amazon-Ads-AccountId header), so the selected seller says nothing about
 *     which brand they belong to; filing them by seller put a DSP change on
 *     whichever brand happened to be selected. The server already records the
 *     committed change on the brand that declares the advertiser, so this
 *     second event is dropped rather than risk one that disagrees with it.
 *
 * DEDUPE NOTE: the server already projects mcp_ads_changes rows into the
 * timeline read path, so this native event is ADDITIVE detail (richer
 * payload, proposal linkage, skill/model attribution). The payload carries
 * change_set_id (= the mcp_ads_changes audit row id) precisely so the P3
 * consolidation pass can dedupe the projection against this event.
 *
 * Attribution convention: callers that know which skill/model drove the
 * change set the env vars MIXSHIFT_SKILL_ID / MIXSHIFT_MODEL_ID before
 * invoking the harness; they land on the event verbatim.
 */

import { readFile, stat } from 'node:fs/promises';
import { parse as parseYaml } from 'yaml';
import { readIndex } from '../clients/index.js';
import { brandDir, contextPath } from '../paths/resolve.js';
import { createTimelineClient, type TimelineClient } from './client.js';
import { DEADLINE, raceDeadline } from '../utils/deadline.js';
import type { PostTimelineEventInput } from './types.js';

/** The POST must never make a committed change feel slow. */
export const ADS_EMIT_TIMEOUT_MS = 2_000;

/** entity_ids payload cap — enough to audit, never payload-bloating. */
export const ENTITY_IDS_CAP = 50;

/** before-state summaries are truncated to keep the payload well under the
 *  server's 32KB cap even with 50 entity ids alongside. */
const BEFORE_SUMMARY_MAX_CHARS = 2_000;

export interface AdsCommitEmitInput {
  /** Catalog operation id, e.g. 'sp.update_keywords'. */
  operation: string;
  /** Per-marketplace seller record id the commit ran against. */
  legacySellerId: number;
  /** mcp_ads_changes audit row id of THIS commit (the change-set id). */
  auditId?: string;
  /** Size of the applied change set, when the service reported it. */
  itemsCount?: number;
  /** The request body sent to Amazon (the change set) — entity-id source. */
  requestBody?: unknown;
  /** Pre-write snapshot (updates only, best-effort). */
  beforeState?: unknown;
  /** Amazon's multi-status response payload. */
  responsePayload?: unknown;
  /** The dry-run/preview audit id threaded via `--proposal-id`; falls back
   *  to this commit's own auditId when the flow didn't thread one. */
  proposalId?: string;
}

export interface AdsEmitOptions {
  dataDirOverride?: string;
  /** Injectable for tests; defaults to the real HTTP client. */
  client?: TimelineClient;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

export type AdsEmitResult =
  | { posted: true; id: string; brand_slug: string }
  | {
      posted: false;
      reason: 'no_brand' | 'post_failed' | 'error' | 'server_recorded';
      detail?: string;
    };

/** AMC operations are instance-scoped, not seller-scoped (D-193). */
export function isAmcOperation(operation: string): boolean {
  return operation.startsWith('amc.');
}

/** DSP operations are advertiser-scoped, not seller-scoped. */
export function isDspOperation(operation: string): boolean {
  return operation.startsWith('dsp.');
}

/**
 * Emit one action.ads_change_committed event for a successful commit.
 * Best-effort and non-throwing by contract — callers fire it after the
 * commit output and ignore the result beyond optional debug logging.
 */
export async function emitAdsCommitEvent(
  input: AdsCommitEmitInput,
  options: AdsEmitOptions = {},
): Promise<AdsEmitResult> {
  const env = options.env ?? process.env;
  try {
    if (isDspOperation(input.operation) || isAmcOperation(input.operation)) {
      debugLog(env, `ads-emit: ${input.operation} is advertiser- or instance-scoped; the server records it`);
      return { posted: false, reason: 'server_recorded' };
    }
    const brandSlug = await resolveBrandSlugForSeller(
      input.legacySellerId,
      options.dataDirOverride,
    );
    if (brandSlug === null) {
      debugLog(env, `ads-emit: no unique brand for seller ${input.legacySellerId}; skipped`);
      return { posted: false, reason: 'no_brand' };
    }

    const client =
      options.client ?? createTimelineClient({ dataDirOverride: options.dataDirOverride });

    const event: PostTimelineEventInput = {
      brand_slug: brandSlug,
      family: 'action',
      kind: 'action.ads_change_committed',
      payload: buildPayload(input),
      // The preview/commit linkage: the dry-run's audit id when the flow
      // threaded it (--proposal-id), else this commit's own audit id.
      ...(input.proposalId ?? input.auditId
        ? { proposal_id: input.proposalId ?? input.auditId }
        : {}),
      // A commit only happens after the user confirmed the preview.
      decision: 'approved',
      ...(env.MIXSHIFT_SKILL_ID ? { skill_id: env.MIXSHIFT_SKILL_ID } : {}),
      ...(env.MIXSHIFT_MODEL_ID ? { model_id: env.MIXSHIFT_MODEL_ID } : {}),
    };

    // The per-request timeoutMs passed to postEvent only bounds the FETCH;
    // authedRequest first awaits getValidAccessToken, and a token
    // refresh/mint rides the GLOBAL fetch with its own 30s timeout — so a
    // stale token against a blackholed host could otherwise hold the
    // (already applied!) commit's exit for ~30s+. Racing the whole POST
    // against the same wall-clock budget keeps the ads command snappy no
    // matter where the hang is. On deadline the detached POST is left to
    // finish on its own: postEvent never rejects by contract, and a late
    // success simply means the timeline converged after all.
    const timeoutMs = options.timeoutMs ?? ADS_EMIT_TIMEOUT_MS;
    const raced = await raceDeadline(client.postEvent(event, { timeoutMs }), timeoutMs);
    if (raced === DEADLINE) {
      debugLog(env, `ads-emit: post exceeded the ${timeoutMs}ms budget; detached`);
      return {
        posted: false,
        reason: 'post_failed',
        detail: `timed out after ${timeoutMs}ms`,
      };
    }
    if (!raced.ok) {
      debugLog(env, `ads-emit: post failed (${raced.kind}): ${raced.message}`);
      return { posted: false, reason: 'post_failed', detail: raced.friendly };
    }
    return { posted: true, id: raced.id, brand_slug: brandSlug };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    debugLog(env, `ads-emit: swallowed error: ${message}`);
    return { posted: false, reason: 'error', detail: message };
  }
}

/**
 * Map a legacy seller id to ONE brand by the seller rule (mx-ops#664,
 * pickBrandForSeller), over every registry brand whose accounts contain it.
 * Null when the registry is missing/unreadable, no brand matches, a declarer's
 * local context.yaml is missing or unreadable and the brand is not parked, or
 * the rule cannot pick one (it never guesses).
 *
 * Before #664 any second declarer gave null. After `brand promote` both the
 * old brand and the new sub-brand carry the same seller accounts (promote.ts
 * upsertIndexRow), so every CLI Ads commit for that seller was skipped with
 * reason `no_brand`.
 */
export async function resolveBrandSlugForSeller(
  legacySellerId: number,
  dataDirOverride?: string,
): Promise<string | null> {
  let brands;
  try {
    ({
      index: { brands },
    } = await readIndex(dataDirOverride));
  } catch {
    return null; // malformed registry — the discover flow owns that error
  }
  // Every registry row counts, retired ones included (a retired brand's row
  // stays; retire_old_brand only parks its local folder). See pickBrandForSeller.
  const matches = brands.filter((b) =>
    b.accounts.some((a) => a.seller_id === legacySellerId),
  );
  if (matches.length === 0) return null;
  if (matches.length === 1) return matches[0]!.slug;
  const facts = new Map<string, SellerBrandFacts>();
  for (const b of matches) {
    const scope = await readBrandLabelScope(b.slug, dataDirOverride);
    // A declarer whose context this machine cannot read (and that is not
    // parked) is unknown, not account-wide: counting it as unscoped would let
    // the brand we know least about win step 2. Unknown -> skip.
    if (scope === 'unknown') return null;
    facts.set(b.slug, {
      labelScoped: scope === 'scoped',
      createdAt: b.cold_started_at ?? null,
    });
  }
  return pickBrandForSeller(new Set(matches.map((b) => b.slug)), facts);
}

/** What the seller rule needs to know about one brand that declares a seller. */
export interface SellerBrandFacts {
  /** The brand's context.yaml has a label-scoped binding (hasLabelScopedBinding). */
  labelScoped: boolean;
  /**
   * When the brand's context was created, or null when unknown. The plugin
   * cannot read the org-store doc's created_at (the context wire carries only
   * updated_at), so it uses the registry's `cold_started_at`: stamped when
   * `brand add` bootstraps the brand and when `brand promote` writes the new
   * sub-brand's row, and carried forward by every discovery refresh.
   */
  createdAt: string | null;
}

/**
 * THE SELLER RULE (mx-ops#664). The same rule as the gateway's
 * `pickBrandForSeller` (mx-gateway src/context/store.ts, gw#724 at 4c11771),
 * so a CLI timeline event and the server's own record of the same commit land
 * on the same brand. Given every brand that declares the seller:
 *
 *   1. One brand declares it: that brand (unchanged).
 *   2. Several do, and exactly one has no label-scoped binding: that one. An
 *      Ads commit carries no label, so it is account-wide, and a label-scoped
 *      sub-brand's own scope_note says account-wide numbers must never be
 *      attributed to it. This is the state after `brand promote` with
 *      `promote_label` alone: the old brand keeps the account.
 *   3. Several do and EVERY one is label-scoped: the one created first. That
 *      is the brand the others were promoted out of (`promote_label` plus
 *      `rebind_old_brand`), so the seller's events stay where its history
 *      already lives. A missing or equal creation time gives null.
 *   4. Two or more brands WITHOUT a label scope declare it: null, as before.
 *      Two account-wide brands on one seller is a real conflict, not a promote.
 *
 * Retired brands still count as declarers, as in the gateway: dropping one
 * would leave a seller whose only brand was retired with no brand at all.
 */
export function pickBrandForSeller(
  brands: ReadonlySet<string> | undefined,
  facts: ReadonlyMap<string, SellerBrandFacts>,
): string | null {
  if (!brands || brands.size === 0) return null;
  const list = [...brands];
  if (list.length === 1) return list[0]!;
  const unscoped = list.filter((b) => !facts.get(b)?.labelScoped);
  if (unscoped.length === 1) return unscoped[0]!;
  if (unscoped.length > 1) return null;
  const dated = list.map((b) => ({ b, t: Date.parse(facts.get(b)?.createdAt ?? '') }));
  if (dated.some((d) => !Number.isFinite(d.t))) return null;
  dated.sort((x, y) => x.t - y.t);
  return dated[0]!.t < dated[1]!.t ? dated[0]!.b : null;
}

/**
 * Whether a context.yaml text carries a LABEL-SCOPED binding: a top-level
 * `binding` with a `retail_label` or `ads_label` that names a value. Same
 * test as the gateway's hasLabelScopedBinding. Any parse failure reads as
 * not scoped (the brand is still a declarer).
 */
export function hasLabelScopedBinding(content: string): boolean {
  if (!/^binding:/m.test(content)) return false; // cheap gate: most docs have no binding
  let parsed: unknown;
  try {
    parsed = parseYaml(content);
  } catch {
    return false;
  }
  if (!parsed || typeof parsed !== 'object') return false;
  const binding = (parsed as Record<string, unknown>).binding;
  if (!binding || typeof binding !== 'object') return false;
  const named = (v: unknown): boolean => {
    if (!v || typeof v !== 'object') return false;
    const value = (v as Record<string, unknown>).value;
    return typeof value === 'string' && value.trim() !== '';
  };
  const b = binding as Record<string, unknown>;
  return named(b.retail_label) || named(b.ads_label);
}

/**
 * Read one brand's local context.yaml and test it:
 *   - 'scoped' / 'unscoped': the file was read; hasLabelScopedBinding decides.
 *   - 'unscoped' also for a parked (retired) brand: `retire_old_brand` moves
 *     clients/<slug> to clients/<slug>.parked and keeps the registry row, so
 *     it still counts as an account-wide declarer, as in the gateway.
 *   - 'unknown': the file is missing or unreadable and the brand is not
 *     parked. The caller skips rather than guess.
 * Never throws, never logs.
 */
async function readBrandLabelScope(
  slug: string,
  dataDirOverride?: string,
): Promise<'scoped' | 'unscoped' | 'unknown'> {
  try {
    const content = await readFile(contextPath(slug, dataDirOverride), 'utf-8');
    return hasLabelScopedBinding(content) ? 'scoped' : 'unscoped';
  } catch {
    return (await isParkedBrand(slug, dataDirOverride)) ? 'unscoped' : 'unknown';
  }
}

/** Whether clients/<slug>.parked exists as a directory (promote.ts parkBrandDirectory). */
async function isParkedBrand(slug: string, dataDirOverride?: string): Promise<boolean> {
  try {
    return (await stat(brandDir(`${slug}.parked`, dataDirOverride))).isDirectory();
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Payload construction
// ---------------------------------------------------------------------------

function buildPayload(input: AdsCommitEmitInput): Record<string, unknown> {
  const entityType = deriveEntityType(input.operation);
  const entityIds = extractEntityIds(input.requestBody);
  return {
    operation: input.operation,
    ...(entityType !== null ? { entity_type: entityType } : {}),
    ...(entityIds.length > 0 ? { entity_ids: entityIds } : {}),
    ...(typeof input.itemsCount === 'number' ? { items_count: input.itemsCount } : {}),
    ...(input.beforeState !== undefined
      ? { before_summary: truncatedJson(input.beforeState, BEFORE_SUMMARY_MAX_CHARS) }
      : {}),
    ...buildResultSummary(input.responsePayload),
    // The mcp_ads_changes audit row id — the P3 dedupe key against the
    // server-side projection of the same commit.
    ...(input.auditId ? { change_set_id: input.auditId } : {}),
  };
}

/** 'sp.update_keywords' → 'keywords'; null when the id doesn't follow the
 *  <family>.<verb>_<entity> catalog convention. */
function deriveEntityType(operation: string): string | null {
  const m = /^[a-z0-9]+\.(?:create|update|delete|add|remove)_(.+)$/i.exec(operation);
  return m ? m[1]! : null;
}

const ENTITY_ID_KEY_RE =
  /^(campaign|adGroup|keyword|target|targeting|ad|productAd|negativeKeyword|negativeTarget|portfolio)Id$/i;

/**
 * Best-effort entity-id extraction from the change-set body. Amazon Ads
 * write bodies vary (bare arrays, { keywords: [...] } wrappers), so this
 * walks the structure depth-limited and collects values under conventional
 * *Id keys. Deduped, capped at ENTITY_IDS_CAP, stringified (Ads ids exceed
 * JS safe-integer range on the wire elsewhere; strings are lossless).
 */
export function extractEntityIds(body: unknown, cap: number = ENTITY_IDS_CAP): string[] {
  const found = new Set<string>();
  const walk = (node: unknown, depth: number): void => {
    if (found.size >= cap || depth > 4 || node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) {
        if (found.size >= cap) return;
        walk(item, depth + 1);
      }
      return;
    }
    for (const [key, value] of Object.entries(node)) {
      if (found.size >= cap) return;
      if (
        ENTITY_ID_KEY_RE.test(key) &&
        (typeof value === 'string' || typeof value === 'number')
      ) {
        found.add(String(value));
      } else {
        walk(value, depth + 1);
      }
    }
  };
  walk(body, 0);
  return [...found];
}

/** success/error counts from Amazon's multi-status response, when its shape
 *  exposes them ({ success: [...], error: [...] } per the v3 convention). */
function buildResultSummary(payload: unknown): Record<string, unknown> {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return {};
  const p = payload as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  if (Array.isArray(p.success)) out.success_count = p.success.length;
  if (Array.isArray(p.error)) out.error_count = p.error.length;
  return out;
}

function truncatedJson(value: unknown, maxChars: number): string {
  let json: string;
  try {
    json = JSON.stringify(value) ?? 'null';
  } catch {
    return '[unserializable]';
  }
  return json.length > maxChars ? `${json.slice(0, maxChars)}…` : json;
}

function debugLog(env: NodeJS.ProcessEnv, message: string): void {
  if (env.MIXSHIFT_DEBUG) process.stderr.write(`[debug] ${message}\n`);
}
