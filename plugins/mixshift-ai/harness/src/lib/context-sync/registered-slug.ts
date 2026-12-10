/**
 * The write-path brand slug guard (mx-ops#119, AC1).
 *
 * `context push` and `timeline add` used to accept any slug, and the server
 * created a brand for a slug it had never seen. An agent that derived a slug
 * from a brand's display name ("Acme Snacks" -> "acme-snacks") instead of
 * reading the registered one ("acme") split that brand's context and
 * timeline across two names, silently, for months (fb-355437).
 *
 * Before either command writes, it checks the slug against the brands the
 * team has registered:
 *
 *   - every brand in the org manifest (GET /api/context/manifest?lifecycle=all,
 *     so a retired brand still counts as registered), and
 *   - every brand in the local brand list (`~/.mixshift/clients/index.yaml`,
 *     filled by `mixshift brand discover`). A brand `brand add` bootstrapped
 *     whose first push did not reach the server is in this list but not yet
 *     in the manifest, and the push-after-write notice tells the user to run
 *     `context push --brand <slug>` for it; refusing that retry would strand
 *     the brand.
 *
 * A slug in neither is refused before any network write, with a usage error
 * (BrandArgumentError, match 'unregistered') naming the closest registered
 * slugs. `--force` skips the check for a brand that really is new.
 */

import { readIndex } from '../clients/index.js';
import { BrandArgumentError } from '../errors.js';
import { createContextSyncClient, type ContextSyncClient } from './client.js';
import type { WireManifestBrand } from './types.js';

/** How many close slugs the refusal names. */
export const MAX_CLOSEST_SLUGS = 3;

export interface RegisteredBrands {
  /** Every registered slug: org manifest plus local brand list. */
  slugs: Set<string>;
  /** Display names from the local brand list, by slug (the manifest has none). */
  names: Map<string, string>;
}

/**
 * The registered slugs for this team. The local brand list is read best
 * effort: a missing or unreadable index.yaml leaves the manifest alone as
 * the registered set (it never fails the command).
 */
export async function loadRegisteredBrands(
  manifest: readonly WireManifestBrand[],
  dataDirOverride?: string,
): Promise<RegisteredBrands> {
  const slugs = new Set<string>(manifest.map((b) => b.brand_slug));
  const names = new Map<string, string>();
  try {
    const { index } = await readIndex(dataDirOverride);
    for (const b of index.brands) {
      slugs.add(b.slug);
      names.set(b.slug, b.display_name);
    }
  } catch {
    // Malformed index: the manifest is still a registered set.
  }
  return { slugs, names };
}

/** Lowercase, letters and digits only: "Acme & Co." -> "acmeco". */
function squash(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** Plain Levenshtein distance; registered lists are hundreds of short slugs. */
function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(
        prev[j]! + 1,
        cur[j - 1]! + 1,
        prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = cur;
  }
  return prev[b.length]!;
}

/**
 * The registered slugs closest to `input`, best first, at most `limit`:
 *
 *   1. a brand whose display name is the input once both are reduced to
 *      letters and digits ("acme-snacks" for "Acme Snacks": the derived-slug
 *      case this guard exists for);
 *   2. a slug that contains the input or is contained in it (3+ characters);
 *   3. a slug within a small edit distance (a typo).
 *
 * Ties sort by edit distance, then alphabetically. A slug that is none of
 * these is not named: a far-off list would only invite a wrong pick.
 */
export function closestRegisteredSlugs(
  input: string,
  registered: RegisteredBrands,
  limit: number = MAX_CLOSEST_SLUGS,
): string[] {
  const want = squash(input);
  if (want === '') return [];
  const ranked: Array<{ slug: string; tier: number; distance: number }> = [];
  for (const slug of registered.slugs) {
    const have = squash(slug);
    if (have === '') continue;
    const distance = editDistance(want, have);
    const name = registered.names.get(slug);
    let tier: number;
    if (name !== undefined && squash(name) === want) tier = 0;
    else if (Math.min(want.length, have.length) >= 3 && (have.includes(want) || want.includes(have))) tier = 1;
    else if (distance <= Math.max(2, Math.floor(want.length / 3))) tier = 2;
    else continue;
    ranked.push({ slug, tier, distance });
  }
  ranked.sort(
    (a, b) => a.tier - b.tier || a.distance - b.distance || a.slug.localeCompare(b.slug),
  );
  return ranked.slice(0, limit).map((r) => r.slug);
}

/**
 * Throw the usage error for an unregistered slug. `action` names what was
 * not done ("context push did not upload anything").
 */
export function unregisteredSlugError(
  slug: string,
  registered: RegisteredBrands,
  action: string,
): BrandArgumentError {
  const closest = closestRegisteredSlugs(slug, registered);
  const named = closest.map((s) => {
    const name = registered.names.get(s);
    return name !== undefined ? `${s} (${name})` : s;
  });
  const suggestion =
    named.length > 0
      ? `Closest registered slug${named.length === 1 ? '' : 's'}: ${named.join(', ')}. `
      : 'No registered slug is close to it. ';
  return new BrandArgumentError(
    'unregistered',
    closest.length,
    `brand '${slug}' is not registered for your team (it is not in the org brand list ` +
      `or the local brand list), so ${action}. ${suggestion}` +
      'Run `mixshift brand list` to see each slug with its name. ' +
      `If '${slug}' really is a new brand, re-run with --force to write to it anyway.`,
  );
}

/**
 * The single-brand guard for a write that has no manifest in hand yet
 * (`timeline add`). Reads the org manifest (one GET, no write) and throws
 * unregisteredSlugError when the slug is registered nowhere.
 *
 * Returns 'unchecked' when the manifest cannot be read (signed out, offline,
 * server error): the caller goes ahead, since the write itself meets the same
 * condition and reports it, and a manifest blip must not block a registered
 * brand's write.
 */
export async function assertRegisteredSlug(
  slug: string,
  options: { action: string; dataDirOverride?: string; client?: ContextSyncClient },
): Promise<'registered' | 'unchecked'> {
  const client =
    options.client ?? createContextSyncClient({ dataDirOverride: options.dataDirOverride });
  const manifest = await client.fetchManifest({ lifecycle: 'all' });
  if (!manifest.ok) return 'unchecked';
  if (manifest.brands.some((b) => b.brand_slug === slug)) return 'registered';
  const registered = await loadRegisteredBrands(manifest.brands, options.dataDirOverride);
  if (registered.slugs.has(slug)) return 'registered';
  throw unregisteredSlugError(slug, registered, options.action);
}

/**
 * Split local brand folders into registered and unregistered, keeping order.
 * Used by the bulk (no --brand) `context push`.
 */
export function partitionRegistered(
  brands: readonly string[],
  registered: RegisteredBrands,
): { registered: string[]; unregistered: string[] } {
  const out = { registered: [] as string[], unregistered: [] as string[] };
  for (const b of brands) (registered.slugs.has(b) ? out.registered : out.unregistered).push(b);
  return out;
}

/** The one warning a bulk `context push` prints for the folders it skipped. */
export function unregisteredSkipWarning(unregistered: readonly string[]): string {
  const n = unregistered.length;
  return (
    `warning: skipped ${n} local brand folder${n === 1 ? '' : 's'} not registered for your team ` +
    `(not in the org brand list or the local brand list), so nothing was pushed for ` +
    `${n === 1 ? 'it' : 'them'}: ${unregistered.join(', ')}. ` +
    'If a folder is a misnamed copy of a registered brand, move its files to that brand; ' +
    'if it really is a new brand, push it with `mixshift context push --brand <slug> --force`.'
  );
}
