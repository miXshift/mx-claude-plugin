/**
 * `mixshift brand context resolve <slug>` — the read side of the Brand
 * Context accessor seam (lib/brain/read.ts).
 *
 * Resolves every registered brand-level field across the tiers in one pass
 * (Tier 3 context.yaml wins, Tier 2 brand-brain.yaml pre-fills) and emits
 * { field: { value, source, fetched_at } | null }. Analytical skills call
 * this ONCE at Step 0 instead of N ad-hoc context reads, then label each
 * value ✓ (you confirmed it) / ⊙ (pre-filled from the brain) / gap (null →
 * use the skill default). The brand-level counterpart to `mixshift skill
 * config` (the per-skill OCL read).
 */

import type { Command } from 'commander';
import {
  resolveBrandFields,
  resolveProductAcosTargets,
  BRAND_FIELD_KEYS,
  isPlaceholderDefault,
  PLACEHOLDER_NOTE,
  type ResolvedField,
} from '../lib/brain/read.js';
import { readIndex } from '../lib/clients/index.js';
import { isSafeBrandSlug } from '../lib/context-sync/local.js';
import { noticeIfRetired } from '../lib/context-sync/lifecycle-notice.js';
import { BrandArgumentError } from '../lib/errors.js';
import type { ProductAcosTargets } from '../lib/context/product-targets.js';

interface RootOptions {
  json?: boolean;
  dataDir?: string;
}

export function registerBrandContextCommands(brand: Command): void {
  const context = brand
    .command('context')
    .description(
      'Resolved brand context — the brand-level fields skills read, each ' +
        'tagged with its source (Tier-3 context.yaml = you confirmed it, ' +
        'Tier-2 brain = auto pre-filled) so output can show confidence.',
    );

  context
    .command('resolve <slug>')
    .description(
      'Resolve every brand-level field across the tiers in one pass. Pass the ' +
        "brand's slug (`mixshift brand list`); an exact display name, any case, " +
        'also works. --json ' +
        'emits { field: { value, source, fetched_at, account_wide? } | null }; ' +
        'a null field means neither tier has it (use the skill default); ' +
        'account_wide is present and true only for a bound sub-brand whose ' +
        'pre-filled value describes the whole seller account, not this brand.',
    )
    .action(async (input: string, _opts: unknown, cmd: Command) => {
      const root = cmd.optsWithGlobals<RootOptions>();
      // An agent may pass the display name ("Acme & Co") instead of the slug
      // (mx-ops#214). Settle it here, before any path call; brandDir()'s guard
      // stays the backstop.
      const slug = await resolveBrandArgument(input, root.dataDir);
      // Explicit slug: a retired brand still resolves (and is fetched if this
      // machine has no copy yet). Brand retire only skips IMPLICIT bulk work.
      const fields = await resolveBrandFields(slug, root.dataDir, { explicit: true });
      // Product-level ACoS targets (mx-ops#291), beside fields.acos_target_pct.
      // Omitted entirely when the brand sets none, so such a brand's output is
      // byte-identical to before.
      const productTargets = await resolveProductAcosTargets(slug, root.dataDir);
      // Retired brand: one stderr line (who, when, how to undo). stdout below
      // is untouched, so the --json document stays byte-identical. Fails
      // open: an unknown lifecycle prints nothing.
      await noticeIfRetired(slug, { dataDirOverride: root.dataDir });

      if (root.json) {
        process.stdout.write(
          JSON.stringify(
            productTargets ? { slug, fields, product_acos_targets: productTargets } : { slug, fields },
            null,
            2,
          ) + '\n',
        );
        return;
      }

      const lines = [`\nResolved brand context for ${slug}:`];
      let confirmed = 0;
      let prefilled = 0;
      let gaps = 0;
      for (const key of BRAND_FIELD_KEYS) {
        const r: ResolvedField<unknown> | null = fields[key];
        if (r == null) {
          gaps++;
          lines.push(`  ◯ ${key}: (not set — skill default)`);
        } else if (isPlaceholderDefault(fields, key)) {
          // In context.yaml, but only the bootstrap placeholder: never "you
          // confirmed". --json is unchanged; consumers read acos_target_source.
          prefilled++;
          lines.push(`  ⊙ ${key}: ${formatValue(r.value)} (${PLACEHOLDER_NOTE})`);
        } else if (r.source === 'context') {
          confirmed++;
          lines.push(`  ✓ ${key}: ${formatValue(r.value)} (you confirmed)`);
        } else {
          prefilled++;
          lines.push(
            `  ⊙ ${key}: ${formatValue(r.value)} (pre-filled` +
              (r.fetched_at ? `, ${r.fetched_at}` : '') +
              (r.account_wide ? ', ACCOUNT-WIDE, not this sub-brand\'s own' : '') +
              ')',
          );
        }
      }
      if (productTargets) lines.push(...formatProductTargets(productTargets));
      lines.push(
        `\n${confirmed} confirmed · ${prefilled} pre-filled · ${gaps} not set` +
          ` — set any with \`mixshift brand config ${slug}\`, or run a skill that captures it.`,
      );
      process.stdout.write(lines.join('\n') + '\n');
    });
}

/** How many slugs a "no brand matches" message lists before "and N more". */
const MAX_LISTED_SLUGS = 25;

/**
 * Turn the `<slug>` argument into a brand slug that is safe to reach a path
 * (mx-ops#214):
 *
 *   - a safe slug (isSafeBrandSlug) is returned unchanged, so every caller
 *     that already passes a slug behaves exactly as before;
 *   - otherwise the brand registry is searched for a display name equal to the
 *     input, ignoring case and surrounding or repeated whitespace. Exactly one
 *     match returns that brand's slug;
 *   - no match, or several, throws a BrandArgumentError (`usage_error`) that
 *     lists the slugs to pass instead.
 *
 * Only an exact name counts: a prefix or a partial name could load the wrong
 * brand's context without anyone noticing.
 *
 * `command` names the caller in the no-match message; the write commands
 * (`context push --brand`, `timeline add --brand`, mx-ops#119) pass their own.
 */
export async function resolveBrandArgument(
  input: string,
  dataDir?: string,
  command: string = 'brand context resolve',
): Promise<string> {
  if (isSafeBrandSlug(input)) return input;

  const { index } = await readIndex(dataDir);
  const wanted = normalizeName(input);
  const matches = wanted === '' ? [] : index.brands.filter((b) => normalizeName(b.display_name) === wanted);
  const safeMatches = matches.filter((b) => isSafeBrandSlug(b.slug));

  if (matches.length === 1 && safeMatches.length === 1) return safeMatches[0]!.slug;

  if (matches.length > 1) {
    const listed = matches
      .map((b) => `  - ${b.slug} (${b.display_name})`)
      .sort()
      .join('\n');
    throw new BrandArgumentError(
      'ambiguous',
      matches.length,
      `"${input}" is the name of ${matches.length} brands. Pass the slug of the one you mean:\n${listed}`,
    );
  }

  const slugs = index.brands
    .map((b) => b.slug)
    .filter((s) => isSafeBrandSlug(s))
    .sort();
  const shown = slugs.slice(0, MAX_LISTED_SLUGS);
  const more = slugs.length - shown.length;
  const available =
    slugs.length === 0
      ? 'No brands are in the local brand list yet; run `mixshift brand list` to load it.'
      : `Available slugs: ${shown.join(', ')}${more > 0 ? `, and ${more} more` : ''}. ` +
        'Run `mixshift brand list` to see each slug with its name.';
  throw new BrandArgumentError(
    'none',
    0,
    `"${input}" is not a brand slug and no brand has that name. ` +
      `\`${command}\` takes the brand's slug. ${available}`,
  );
}

/** Lowercase, trimmed, inner whitespace collapsed: "  Acme  SNACKS " -> "acme snacks". */
function normalizeName(s: string): string {
  return s.trim().replace(/\s+/g, ' ').toLowerCase();
}

/** The product-target lines of the text output (only when the brand sets any). */
export function formatProductTargets(t: ProductAcosTargets): string[] {
  const asins = Object.keys(t.by_asin).length;
  const skus = Object.keys(t.by_sku).length;
  const out = [
    `  ✓ product_acos_targets: ${asins} per-ASIN, ${skus} per-SKU ` +
      `(you confirmed; from ${t.source_paths.join(', ')}). ` +
      'Skills use these per product and acos_target_pct everywhere else.',
  ];
  if (t.skipped.length > 0) {
    out.push(
      `    ${t.skipped.length} entr${t.skipped.length === 1 ? 'y' : 'ies'} could not be read and use the brand target: ` +
        t.skipped
          .slice(0, 5)
          .map((s) => `${s.id} (${s.reason})`)
          .join('; ') +
        (t.skipped.length > 5 ? `; and ${t.skipped.length - 5} more` : ''),
    );
  }
  return out;
}

function formatValue(v: unknown): string {
  if (Array.isArray(v)) return `[${v.length} item${v.length === 1 ? '' : 's'}]`;
  if (v !== null && typeof v === 'object') return '{…}';
  return String(v);
}
