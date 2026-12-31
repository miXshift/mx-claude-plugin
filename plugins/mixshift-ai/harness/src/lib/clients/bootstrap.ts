/**
 * Bootstrap a brand-context directory from a BrandSuggestion.
 *
 * What this does:
 *   - Takes a discovered brand (one BrandSuggestion = one Name +
 *     N account rows)
 *   - Builds a schema-valid context.yaml skeleton from the warehouse
 *     data we already have (SellerIDs, account types, marketplaces,
 *     ACOS target if populated)
 *   - Writes context.yaml, narrative.md, README.md, and an empty
 *     corpora/ directory under ~/.mixshift/clients/<slug>/
 *
 * What this does NOT do:
 *   - AM intake (positioning, goals, structural events, brand
 *     intelligence) — that's the `mx-brand-context` skill's job,
 *     and it runs in Claude after this bootstrap completes
 *   - Any warehouse mutation — read-only against `seller`
 *   - HTML rendering — also the skill's job
 *
 * The output of this function is enough to satisfy contextSchema. The
 * skill picks up from there.
 */

import { mkdir, rename, writeFile, access, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { stringify as stringifyYaml, parse as parseYaml } from 'yaml';
import { contextSchema, bindingSchema, type BrandContext, type BindingBlock } from '../context/schema.js';
import { formatZodError } from '../profile/format-error.js';
import { brandDir, contextPath, narrativePath } from '../paths/resolve.js';
import { pushAfterWrite, type PushAfterWriteResult } from '../context-sync/push-after-write.js';
import type { BrandSuggestion } from '../discovery/brand-grouping.js';
import type { SellerRow } from '../discovery/seller-query.js';

export interface BootstrapOptions {
  /** Override data dir (mostly tests). */
  dataDirOverride?: string;
  /** Overwrite an existing brand directory. Default false (errors). */
  force?: boolean;
  /** ISO date for last_updated. Default: today. */
  asOfDate?: string;
  /**
   * Skip the auto-publish at the end of bootstrap, leaving the caller
   * responsible for publishing. Default false (publish, unchanged behavior).
   *
   * Sub-brand promotion sets this: it bootstraps a brand and THEN writes the
   * `binding` block. Publishing in between would put a brand named after a
   * sub-brand label, carrying NO binding, into the shared org store — a brand
   * that reads account-wide data under a sub-brand's name, fleet-wide, which
   * is exactly the smearing the sub-brand design exists to prevent. Deferring
   * the push means the first thing teammates ever see is the bound brand.
   */
  deferPush?: boolean;
  /**
   * The ACoS target to start from in place of the warehouse's. Sub-brand promotion passes the parent brand's own target
   * (mx-ops#904). `source` is the parent's provenance; absent means the parent file predates provenance, and stays absent.
   */
  acosTarget?: { pct: number; source?: 'user' };
}

export interface BootstrapResult {
  brand_dir: string;
  context_path: string;
  narrative_path: string;
  context: BrandContext;
  written_files: string[];
  /** True when an existing sub-brand `binding` block was carried forward
   *  verbatim across a `--force` re-bootstrap (FINDING 3, red team over
   *  PR #131). Always false on a first-time bootstrap — there is nothing
   *  to preserve yet. */
  binding_preserved: boolean;
  /**
   * Outcome of the auto-publish that runs at the end of bootstrap (see
   * pushAfterWrite below), so a caller can tell whether this brand's first
   * context actually reached the team without re-deriving it.
   *
   * Populated whenever bootstrap attempted the push (`deferPush` false or
   * omitted — the normal case). `attempted` is false only when the kill
   * switch (MIXSHIFT_CONTEXT_AUTOPUBLISH=off) prevented a real attempt;
   * true for every other outcome, including a skip or failure that DID
   * reach pushAfterWrite's own logic. `reason`/`detail` mirror
   * PushAfterWriteResult's non-published variants verbatim.
   *
   * Left undefined when `deferPush` is true (e.g. sub-brand promotion,
   * which publishes once itself after the binding lands) — there is
   * nothing to report yet, and fabricating a status would misrepresent an
   * attempt that never happened.
   *
   * `pushed`/`created`/`errors` are ADDITIVE (populated whenever
   * `published` is true — there is nothing to count on a disabled/skipped/
   * failed attempt, which never reaches engine.push). A caller must NOT
   * infer "this brand's context reached the team" from `published` alone:
   * a published attempt can still carry `errors > 0` (a partial push) or
   * `pushed + created === 0` (every doc was already in sync — nothing
   * actually moved). See commands/brand.ts's `pushShared` gate for the
   * exact condition that earns the human-readable "shared: yes" line.
   */
  push?: {
    attempted: boolean;
    published: boolean;
    pushed?: number;
    created?: number;
    errors?: number;
    reason?: string;
    detail?: string;
  };
}

export async function bootstrapBrand(
  suggestion: BrandSuggestion,
  options: BootstrapOptions = {},
): Promise<BootstrapResult> {
  const dir = brandDir(suggestion.slug, options.dataDirOverride);
  const ctxPath = contextPath(suggestion.slug, options.dataDirOverride);
  const narrPath = narrativePath(suggestion.slug, options.dataDirOverride);

  // 1. Keep only account rows the context schema can represent. SC/VC
  //    only: DSP seats have no seller catalog and aren't cold-startable
  //    yet (the context schema's account_type enum is SC|VC; DSP
  //    analytical support is future work), and 'unknown' can't be
  //    classified at all.
  const validAccounts = suggestion.accounts.filter(
    (a) => a.account_type === 'SC' || a.account_type === 'VC',
  );
  if (validAccounts.length === 0) {
    throw new Error(
      `Cannot bootstrap "${suggestion.slug}": none of the ${suggestion.accounts.length} accounts ` +
        `are SC or VC (DSP-only and unclassified brands can't be set up yet). ` +
        `If the MerchantType looks wrong, fix the warehouse seller table and ` +
        `re-run \`mixshift brand discover\`.`,
    );
  }

  // 2. Check for existing directory unless --force
  if (!options.force) {
    try {
      await access(dir);
      throw new Error(
        `Brand directory already exists at ${dir}.\n` +
          `Either pick a different slug, delete the existing directory, or pass --force to overwrite.`,
      );
    } catch (err) {
      if (!isFileNotFoundError(err)) throw err;
      // ENOENT: good, directory doesn't exist yet
    }
  }

  // 3. Preserve an existing sub-brand `binding` block across a --force
  //    re-bootstrap (FINDING 3, red team over PR #131). buildContext below
  //    has no knowledge of bindings — it rebuilds context.yaml purely from
  //    fresh warehouse data — so without this, `mixshift brand add <slug>
  //    --force` on an already-bound sub-brand would silently erase the
  //    binding AND auto-push the stripped context to the org store: the
  //    exact cross-brand smearing this design exists to prevent. Only
  //    consulted under --force (the non-force path already errors out at
  //    step 2 above when the directory exists, so there is nothing to read
  //    there — no-force behavior is unchanged).
  const existingBinding = options.force ? await readExistingBinding(ctxPath) : null;

  // 4. Build and validate the context.yaml shape
  const context = buildContext(suggestion, validAccounts, options.asOfDate, options.acosTarget) as Record<
    string,
    unknown
  >;
  if (existingBinding) {
    context.binding = existingBinding;
  }
  const parsed = contextSchema.safeParse(context);
  if (!parsed.success) {
    // This would mean a bug in our bootstrap mapping — surface it loudly
    throw new Error(
      `Bootstrap produced an invalid context.yaml for "${suggestion.slug}". ` +
        `This is a bug in the harness; please report it.\n` +
        formatZodError(parsed.error),
    );
  }

  // 5. Write files (atomic per-file via tmp + rename)
  await mkdir(dir, { recursive: true });
  await mkdir(`${dir}/corpora`, { recursive: true });
  const yaml = stringifyYaml(parsed.data, { lineWidth: 0, indent: 2 });
  await writeAtomic(ctxPath, yaml);
  await writeAtomic(narrPath, narrativeTemplate(suggestion));
  const readmePath = `${dir}/README.md`;
  await writeAtomic(readmePath, readmeTemplate(suggestion));

  // Auto-publish the freshly-written context+narrative to the org store
  // (best-effort, bounded, non-throwing — the local write above is the
  // durable result; a failed publish is a no-op). The preserved binding
  // (if any) is already part of `parsed.data`/the just-written file, so it
  // travels through this push automatically — no separate handling needed.
  let pushStatus: BootstrapResult['push'];
  if (!options.deferPush) {
    const pushResult = await pushAfterWrite(suggestion.slug, {
      dataDirOverride: options.dataDirOverride,
    });
    pushStatus = toBootstrapPushStatus(pushResult);
  }

  return {
    brand_dir: dir,
    context_path: ctxPath,
    narrative_path: narrPath,
    context: parsed.data,
    written_files: [ctxPath, narrPath, readmePath, `${dir}/corpora/`],
    binding_preserved: existingBinding !== null,
    push: pushStatus,
  };
}

/** Map pushAfterWrite's result onto BootstrapResult['push'] (see its doc
 *  comment above for the `attempted` semantics and why `published:true`
 *  alone does not mean "reached the team"). */
function toBootstrapPushStatus(
  result: PushAfterWriteResult,
): NonNullable<BootstrapResult['push']> {
  if (result.published) {
    return {
      attempted: true,
      published: true,
      pushed: result.pushed,
      created: result.created,
      errors: result.errors,
    };
  }
  if (result.reason === 'disabled') {
    return { attempted: false, published: false, reason: result.reason };
  }
  return {
    attempted: true,
    published: false,
    reason: result.reason,
    detail: result.detail,
  };
}

// -----------------------------------------------------------------------
// Context shape construction
// -----------------------------------------------------------------------

function buildContext(
  suggestion: BrandSuggestion,
  accounts: SellerRow[],
  asOfDate?: string,
  acosTarget?: BootstrapOptions['acosTarget'],
): unknown {
  const sorted = sortAccountsForPrimary(accounts);
  const primaryAccount = sorted[0]!;

  // primaryAccount.account_type is 'SC' or 'VC' (we already filtered 'unknown')
  const primaryType = primaryAccount.account_type as 'SC' | 'VC';

  // ACOS target: use any non-null acos_target from accounts, else default 20.
  // acos_target_source records which case happened: 'default' means the number
  // is a bootstrap placeholder nobody confirmed, and downstream consumers
  // (calibration seed labels, bid-direction thresholds) must not present it
  // as brand-derived truth.
  const acosFromWarehouse = accounts
    .map((a) => a.acos_target)
    .find((v): v is number => typeof v === 'number' && v > 0);
  const acosTargetPct = acosTarget?.pct ?? acosFromWarehouse ?? 20.0;
  const acosTargetSource: 'warehouse' | 'default' | 'user' | undefined = acosTarget
    ? acosTarget.source
    : acosFromWarehouse !== undefined
      ? 'warehouse'
      : 'default';

  return {
    schema_version: 1,
    brand_slug: suggestion.slug,
    brand_name: suggestion.display_name,
    last_updated: asOfDate ?? todayISO(),
    accounts: sorted.map((a, i) => buildAccountEntry(a, i === 0)),
    sources: sourcesFor(primaryType),
    management: {
      primary_metric: 'ACOS',
      acos_target_pct: acosTargetPct,
      ...(acosTargetSource ? { acos_target_source: acosTargetSource } : {}),
      attribution_window_days: 14,
    },
  };
}

function buildAccountEntry(row: SellerRow, isPrimary: boolean): unknown {
  // Note: account_type is narrowed to 'SC' | 'VC' by the filter in bootstrapBrand.
  const account_type = row.account_type as 'SC' | 'VC';
  return {
    seller_id: row.seller_id,
    seller_name: row.seller_name,
    account_type,
    status: row.is_active ? 'active' : 'inactive',
    role: isPrimary ? 'primary' : 'secondary',
    ...(row.amazon_seller_id ? { amazon_seller_id: row.amazon_seller_id } : {}),
    ...(row.marketplace ? { marketplace: row.marketplace } : {}),
    merchant_type: account_type === 'SC' ? 'seller' : 'vendor',
    ...(row.merchant_alias ? { merchant_alias: row.merchant_alias } : {}),
    ...(row.region ? { region: row.region } : {}),
    ads_active: row.ads_active,
    retail_active: row.retail_active,
  };
}

function sourcesFor(primaryType: 'SC' | 'VC'): Record<string, string> {
  if (primaryType === 'SC') {
    return {
      ad_metrics: 'campaignmetric',
      ops_revenue: 'business_reports_dpst_date',
      ops_revenue_field: 'SalesAmount',
      ops_units_field: 'UnitsOrdered',
      ops_date_field: 'DateTime',
    };
  }
  return {
    ad_metrics: 'campaignmetric',
    ops_revenue: 'vendor_sales_manufacturing_asin',
    ops_revenue_field: 'OrderedRevenueAmount',
    ops_units_field: 'OrderedUnits',
    ops_date_field: 'DateTime',
  };
}

/**
 * Sort accounts so the most-likely "primary" comes first. Used to assign
 * role: primary to one account, role: secondary to the rest. The AM can
 * override during cold-start if needed.
 *
 * Order of preference:
 *   1. SC before VC (SC is the more common headline account)
 *   2. Both ads+retail active before partial-access accounts
 *   3. US marketplace before non-US
 *   4. Alphabetical by marketplace for stable output
 */
export function sortAccountsForPrimary(accounts: SellerRow[]): SellerRow[] {
  return [...accounts].sort((a, b) => {
    if (a.account_type !== b.account_type) {
      if (a.account_type === 'SC') return -1;
      if (b.account_type === 'SC') return 1;
    }
    const aFull = a.ads_active && a.retail_active;
    const bFull = b.ads_active && b.retail_active;
    if (aFull !== bFull) return aFull ? -1 : 1;
    const aUs = (a.marketplace ?? '').toLowerCase().includes('united states');
    const bUs = (b.marketplace ?? '').toLowerCase().includes('united states');
    if (aUs !== bUs) return aUs ? -1 : 1;
    return (a.marketplace ?? '').localeCompare(b.marketplace ?? '');
  });
}

// -----------------------------------------------------------------------
// Templates
// -----------------------------------------------------------------------

function narrativeTemplate(suggestion: BrandSuggestion): string {
  return `# ${suggestion.display_name}

*Generated by \`mixshift brand add ${suggestion.slug}\` on ${todayISO()}.*
*Run \`/mx-brand-context ${suggestion.slug}\` in Claude to complete AM intake (positioning, goals, structural events).*

---

## Brand Identity

_To be populated by AM intake._

## Current Quarter Context

_To be populated by AM intake._

## Historical Notes

_To be populated by AM intake._
`;
}

function readmeTemplate(suggestion: BrandSuggestion): string {
  return `# ${suggestion.display_name} brand context

Generated by \`mixshift brand add ${suggestion.slug}\`.

| File | Purpose |
|---|---|
| \`context.yaml\` | Mechanical truth: SellerIDs, account types, sources, management thresholds. Schema-validated. |
| \`narrative.md\` | Prose context: positioning, history, interpretation rules. Filled by the brand-context skill. |
| \`corpora/\` | Lists referenced by skills (manual-targeting ASINs, conquest sets, etc.). Empty at bootstrap. |
| \`runs/\` | Per-skill run sidecars accumulate here over time. Created by the runner; do not edit. |

**Next step:** run \`/mx-brand-context ${suggestion.slug}\` in Claude. The skill walks you through AM intake and fills in everything the bootstrap couldn't derive from the warehouse.
`;
}

// -----------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------

/**
 * Read an existing context.yaml's `binding` block, tolerantly. A raw YAML
 * parse rather than a full `contextSchema` validation, so a binding block
 * survives even if some OTHER field on the existing file happens to be
 * invalid — the goal here is narrowly "don't lose the binding", not "the
 * whole existing file must be pristine". The extracted binding is then
 * checked against `bindingSchema` on its own, so a malformed EXISTING
 * binding is never carried forward as if it were valid.
 *
 * Returns null when there is no existing file (ENOENT — the normal
 * first-time bootstrap), the file is unreadable/unparseable, there is no
 * `binding` key, or the binding itself fails its own schema.
 */
async function readExistingBinding(ctxPath: string): Promise<BindingBlock | null> {
  let raw: string;
  try {
    raw = await readFile(ctxPath, 'utf-8');
  } catch {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = parseYaml(raw);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const binding = (parsed as Record<string, unknown>).binding;
  if (binding === undefined) return null;
  const result = bindingSchema.safeParse(binding);
  return result.success ? result.data : null;
}

async function writeAtomic(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmpPath = `${path}.tmp.${process.pid}.${Date.now()}`;
  await writeFile(tmpPath, content, { encoding: 'utf-8' });
  await rename(tmpPath, path);
}

function todayISO(): string {
  return new Date().toISOString().slice(0, 10);
}

function isFileNotFoundError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code: unknown }).code === 'ENOENT'
  );
}
