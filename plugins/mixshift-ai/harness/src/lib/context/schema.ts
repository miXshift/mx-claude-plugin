/**
 * Zod schema for ~/.mixshift/clients/<brand>/context.yaml.
 *
 * Single source of truth for what skills can rely on. Mirrors the YAML
 * schema at plugins/mixshift-ai/shared/clients/_schema/
 * context.schema.yaml — the YAML version is canonical for documentation
 * and SKILL.md references, this Zod version is canonical for runtime
 * validation. A drift test (see schema.test.ts) asserts both versions
 * agree on required top-level fields.
 *
 * Schema policy:
 *   - Required fields fail closed (missing → validation error)
 *   - Optional fields are permissive (extra unknowns allowed at top level
 *     so users can store custom annotations, but typed where present)
 *   - To add a required field: update this file, update the YAML schema,
 *     update the template (shared/clients/_template/context.yaml), and
 *     backfill any existing brand contexts. Bump schema_version if
 *     the change is breaking.
 */

import { z } from 'zod';

// -----------------------------------------------------------------------
// Sub-shapes
// -----------------------------------------------------------------------

// A DSP advertiser id as the MixShift server reads it from context.yaml: a
// QUOTED string of digits (an unquoted ~18-digit id loses precision in YAML
// parsers, so the server ignores one). Declaring it wrongly must never cost a
// brand its whole context, since a schema violation stops the loader and sync:
// a bad value is DROPPED with a warning naming the expected form instead.
const DSP_ID_FORM = 'dsp_advertiser_id: "123456789012345678"';
const warnedDspShapes = new Set<string>();
function warnDspShapeOnce(key: string): void {
  if (warnedDspShapes.has(key)) return;
  warnedDspShapes.add(key);
  process.stderr.write(
    `[warn] context.yaml: ignoring an invalid ${key}. Write the DSP advertiser id as a quoted string of digits, e.g. ${DSP_ID_FORM} (or dsp_advertiser_ids: ["123456789012345678"]).\n`,
  );
}
const isDspId = (v: unknown): v is string => typeof v === 'string' && /^\d{1,64}$/.test(v);

// AMC instance ids (D-193): same discipline as the DSP ids above, a short
// alphanumeric token such as "amcabc123xyz". A bad value is dropped with a warning.
const AMC_ID_FORM = 'amc_instance_id: "amcabc123xyz"';
const warnedAmcShapes = new Set<string>();
function warnAmcShapeOnce(key: string): void {
  if (warnedAmcShapes.has(key)) return;
  warnedAmcShapes.add(key);
  process.stderr.write(
    `[warn] context.yaml: ignoring an invalid ${key}. Write the AMC instance id as a quoted string of letters and digits, e.g. ${AMC_ID_FORM} (or amc_instance_ids: ["amcabc123xyz"]).\n`,
  );
}
const isAmcId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9]{1,64}$/.test(v);

const amcInstanceIdSchema = z.unknown().transform((v): string | undefined => {
  if (v === undefined || v === null) return undefined;
  if (isAmcId(v)) return v;
  warnAmcShapeOnce('amc_instance_id');
  return undefined;
});

const amcInstanceIdsSchema = z.unknown().transform((v): string[] | undefined => {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v)) {
    warnAmcShapeOnce('amc_instance_ids');
    return undefined;
  }
  const kept = v.filter(isAmcId);
  if (kept.length !== v.length) warnAmcShapeOnce('amc_instance_ids');
  return kept;
});

const dspAdvertiserIdSchema = z.unknown().transform((v): string | undefined => {
  if (v === undefined || v === null) return undefined;
  if (isDspId(v)) return v;
  warnDspShapeOnce('dsp_advertiser_id');
  return undefined;
});

const dspAdvertiserIdsSchema = z.unknown().transform((v): string[] | undefined => {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v)) {
    warnDspShapeOnce('dsp_advertiser_ids');
    return undefined;
  }
  const kept = v.filter(isDspId);
  if (kept.length !== v.length) warnDspShapeOnce('dsp_advertiser_ids');
  return kept;
});

/**
 * `accounts[].status` values. `retired` (mx-ops#652) marks an account of a
 * client the team no longer manages. A brand whose EVERY account is retired is
 * a retired brand: it validates without managed targets (see contextSchema's
 * refinement below), so retiring a client does not force it to keep live ACoS
 * or TACoS targets.
 *
 * MINIMUM VERSION: `retired` is new in the release after 0.8.25. An older
 * plugin rejects a context.yaml that uses it (its enum has no `retired`): on a
 * pull it reports "server copy is invalid" and leaves its local file untouched,
 * and a skill run on that brand stops with a validation error. Teammates who
 * still open a retired brand need this version or later.
 */
export const ACCOUNT_STATUSES = ['active', 'wind_down', 'inactive', 'retired'] as const;

const accountSchema = z.object({
  seller_id: z.number().int().positive(),
  seller_name: z.string().min(1),
  account_type: z.enum(['SC', 'VC']),
  status: z.enum(ACCOUNT_STATUSES),
  role: z.enum(['primary', 'legacy', 'secondary']),
  amazon_seller_id: z.string().optional(),
  marketplace: z.string().optional(),
  merchant_type: z.enum(['seller', 'vendor']).optional(),
  // MerchantAlias from the warehouse seller table — the Amazon storefront
  // label. Preserved here for reference; not used by grouping (Name is
  // canonical, see brand-grouping.ts). User shouldn't edit this manually.
  merchant_alias: z.string().nullable().optional(),
  region: z.string().nullable().optional(),
  ads_active: z.boolean().optional(),
  retail_active: z.boolean().optional(),
  // The DSP advertiser(s) this brand owns. MixShift files a DSP change on the
  // brand that declares its advertiser (and on none when two brands claim it),
  // so until one is declared a brand's DSP changes stay unassigned.
  dsp_advertiser_id: dspAdvertiserIdSchema.optional(),
  dsp_advertiser_ids: dspAdvertiserIdsSchema.optional(),
  amc_instance_id: amcInstanceIdSchema.optional(),
  amc_instance_ids: amcInstanceIdsSchema.optional(),
});

const sourcesSchema = z.object({
  ad_metrics: z.string().min(1),
  ops_revenue: z.string().min(1),
  ops_revenue_field: z.string().min(1),
  ops_units_field: z.string().min(1),
  ops_date_field: z.string().min(1),
});

const managementSchema = z.object({
  primary_metric: z.enum(['ACOS', 'TACOS']),
  // Required for every brand EXCEPT a retired one (every account has status
  // `retired`, mx-ops#652). Enforced by contextSchema's refinement, because
  // the rule depends on `accounts`. Present, it must still be positive.
  acos_target_pct: z.number().positive().optional(),
  // Provenance of acos_target_pct: 'warehouse' = derived from the account's
  // own data at bootstrap; 'default' = the bootstrap fallback nobody has
  // confirmed; 'user' = explicitly set by the user (the context editor stamps
  // this when management.acos_target_pct is edited). Optional so pre-existing
  // customer context.yaml files keep validating. ABSENT = written before
  // provenance existed: consumers must surface the value for confirmation
  // ("unverified") but must NOT downgrade behavior, because a pre-provenance
  // file may hold a genuinely user-set target.
  acos_target_source: z.enum(['warehouse', 'default', 'user']).optional(),
  attribution_window_days: z.number().int().positive(),
  // Canonical field for the TACOS-primary account-level goal.
  tacos_goal_pct: z.number().positive().optional(),
  // DEPRECATED ALIAS for tacos_goal_pct, kept only so existing customer
  // context.yaml files keep validating. normalizeLegacyTacosFields() (called
  // from lib/context/load.ts before this schema runs) maps this onto
  // tacos_goal_pct on read, so by the time a context reaches skill code only
  // tacos_goal_pct is populated. Do not write new fields against this key.
  tacos_target_pct: z.number().positive().optional(),
  tacos_in_bottom_line: z.boolean().optional(),
  implied_tacos_pct: z.number().positive().optional(),
  tacos_reference_line: z.string().optional(),
});

const postureSchema = z.object({
  stance: z.enum(['scale', 'efficiency', 'defend', 'clear_bleed']),
  multiplier: z.number().min(0).max(1),
});

const bidHealthSchema = z.object({
  scale_threshold_pct: z.number().positive(),
  pullback_threshold_pct: z.number().positive(),
});

const goalsSchema = z.object({
  monthly_total_sales_target: z.number().nonnegative().optional(),
  quarterly_total_sales_target: z.number().nonnegative().optional(),
  // The brand's monthly ad budget, USD. Same shape as
  // monthly_total_sales_target. The Brand Context registry reads it from here
  // only (mx-ops#656, #449 slice S1): the legacy seller.MonthlyBudget value in
  // the brand brain is frozen and never pre-fills it.
  monthly_budget: z.number().nonnegative().optional(),
  tacos_goal_pct: z.number().positive().optional(),
});

// Mirrors the server stake category enum (mx-legacy-auth migration 018) MINUS
// the three server-side kinds (content_change / strategy_change /
// platform_external are minted by server write seams, not curated here), so
// every local type maps 1:1 onto a server category when events sync to the
// brand timeline. #37499 additions: off_amazon_media (a STANDING off-Amazon
// media condition — outside demand gen, MMM attribution, non-Amazon ad
// lines), assortment_change (products rotating in/out of the catalog as
// expected behavior — seasonal flavors, planned discontinuations), and
// `other` (the explicit escape: record what the user said, under a specific
// `kind`, instead of forcing a wrong type).
export const STRUCTURAL_EVENT_TYPES = [
  'brand_migration',
  'media_spike',
  'media_spike_recurring',
  'portfolio_decision',
  'promotional_window',
  'promotional_window_recurring',
  'stockout',
  'price_test',
  'launch',
  'off_amazon_media',
  'assortment_change',
  'other',
] as const;

/**
 * Kind slugs the SERVER reserves for its own machine-attested audit events
 * (mx-legacy-auth routes/timeline.ts RESERVED_KINDS, minus the knowledge
 * family). A curated event syncs as `structural.<kind>`, so a local kind of
 * `content_change` would collide with the guarded listings-write provenance
 * kind and be rejected 400 reserved_kind forever. Rejected at authoring time
 * so the user gets a clear message instead of a permanently failing sync.
 * Safe as a hard schema rule: `kind` is new in this release, so no existing
 * context.yaml can carry one.
 */
export const RESERVED_EVENT_KINDS = ['content_change', 'ads_change', 'corroboration'] as const;

/**
 * FORWARD TOLERANCE (#37499 review): `type` accepts a KNOWN value or any
 * lowercase slug. The 12 known values stay the documented, recommended set
 * (and the ones consumers key on), but an unrecognized slug must not hard-fail
 * the whole brand for every skill — that is exactly what a stricter enum did
 * to 0.8.7 clients when this release added three values, and context.yaml
 * travels between machines through the org store. An unknown type still syncs
 * losslessly: stake-sync maps it to the server's `other` category carrying the
 * original slug as `kind` (see lib/timeline/stake-sync.ts).
 */
const structuralEventTypeSchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]*$/, 'type must be a lowercase snake_case slug')
  .max(64);

const eventDateSchema = z
  .string()
  .regex(
    /^\d{4}-\d{2}(-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?)?$/,
    'expected a date (2026-08-03), a month (2026-08), or an ISO timestamp (2026-08-03T14:00:00Z)',
  );

const structuralEventSchema = z
  .object({
    id: z.string().min(1),
    type: structuralEventTypeSchema,
    // Freeform idiom axis mirroring the server timeline's `kind` (there it
    // syncs as `structural.<kind>`): what THIS event specifically is, in the
    // team's own words, when the fixed type is broader than the event.
    // REQUIRED when type is 'other' (see the refine below).
    kind: z
      .string()
      .regex(/^[a-z][a-z0-9_]*$/, 'kind must be a lowercase snake_case slug')
      .max(64)
      .refine((k) => !(RESERVED_EVENT_KINDS as readonly string[]).includes(k), {
        message: `kind cannot be one of ${RESERVED_EVENT_KINDS.join(', ')} (the timeline reserves those for MixShift's own audited write records). Pick a more specific slug, e.g. manual_content_change.`,
      })
      .optional(),
    // Freeform team-idiom tags; sync to the timeline stake's tags[] axis.
    tags: z
      .array(
        z
          .string()
          .regex(
            /^[a-z0-9][a-z0-9_-]{0,63}$/,
            'tags must be lowercase slugs (a-z, 0-9, -, _; max 64 chars)',
          ),
      )
      .max(16)
      .optional(),
    affects: z.array(z.unknown()).default([]),
    interpretation: z.string().min(1),
    // A date (YYYY-MM-DD), a month (YYYY-MM, pinned to its first / last day
    // when synced), or an ISO timestamp. Anything else fails here, at write
    // time, instead of on every timeline sync with no reason shown.
    start: eventDateSchema.optional(),
    end: eventDateSchema.optional(),
    active_through: eventDateSchema.optional(),
  })
  // `other` must not lose the specificity the fixed enum could not hold —
  // that is the whole point of the escape (#37499).
  .refine((e) => e.type !== 'other' || (e.kind !== undefined && e.kind.length > 0), {
    message: "a structural event of type 'other' requires a kind (what the event is, as a lowercase snake_case slug)",
    path: ['kind'],
  });

/** One curated Tier-3 structural event (the stake-sync input shape). */
export type StructuralEvent = z.infer<typeof structuralEventSchema>;

/**
 * A confirmed campaign->bucket map for one dimension (D-039).
 *
 * This is NOT a naming pattern. `naming_pattern` describes accounts whose
 * campaign names split positionally; most do not (one measured tenant carries
 * thousands of distinct name shapes across several coexisting conventions). For those,
 * an agent classifies the names semantically, the USER CONFIRMS the buckets,
 * and the result is stored here as explicit campaign ids. Ids, not patterns,
 * so no agency's naming convention is ever baked into shared logic.
 *
 * It rides in brand context because brand context already syncs server-side
 * (`context.yaml` -> doc_type 'context'), so a scheme confirmed on one machine
 * is available on the next without re-confirming.
 */
const derivedLabelMapSchema = z.object({
  // These ids are hand-written into YAML, where `71` and `"71"` look identical
  // to a person and parse differently, and rejecting the quoted form would fail
  // the WHOLE context file (loadBrandContext throws) and take every skill for
  // the brand offline. So the quoted form is accepted -- but NOT via
  // z.coerce.number(), which is far too generous: it turns `'0x10'` into 16,
  // `'1e3'` into 1000, `true` into 1 and `[5]` into 5, any of which would
  // silently label the wrong campaign. Accept a real number, or a string that
  // is nothing but digits, and nothing else.
  buckets: z
    .record(
      z.string(),
      z.array(
        z
          .union([z.number(), z.string().regex(/^\d+$/, 'campaign id must be digits only')])
          .transform(Number)
          .pipe(z.number().int().positive().safe()),
      ),
    )
    .default({}),
  confirmed_at: z.string().optional(),
});

/**
 * Bucket names are composed into SQL downstream (lib/labels/derived-labels.ts
 * builds a CASE from them), so they are validated against an ALLOWLIST here as
 * well as there.
 *
 * Validating in BOTH places is deliberate rather than redundant: the check in
 * the query builder fires at run time, where a rejection degrades to a stderr
 * warning and the report silently falls back to a single `(unclassified)` row.
 * The user sees a run that "worked" and a table that did not change. Checking
 * at SAVE time instead surfaces it while the user is still looking at the
 * bucket they just named and can simply rename it.
 */
const SAFE_BUCKET_LABEL = /^[A-Za-z0-9][A-Za-z0-9 ._/&+-]{0,63}$/;

const derivedLabelsForSellerSchema = z
  .object({
    objective: derivedLabelMapSchema.optional(),
    item_group: derivedLabelMapSchema.optional(),
  })
  // strict: a misspelled dimension (`objectives`) would otherwise parse clean,
  // read back as undefined, and no-op silently -- the user confirms a scheme,
  // nothing changes, and nothing says why.
  .strict()
  .superRefine((val, ctx) => {
    for (const [dimension, map] of Object.entries(val)) {
      if (!map) continue;
      const seen = new Map<number, string>();
      for (const [label, ids] of Object.entries(map.buckets ?? {})) {
        if (!SAFE_BUCKET_LABEL.test(label)) {
          ctx.addIssue({
            code: 'custom',
            path: [dimension, 'buckets', label],
            message:
              `Bucket name ${JSON.stringify(label)} cannot be used: names may contain only ` +
              'letters, digits, spaces and . _ / & + - (max 64 characters), because they are ' +
              'used to build the report query. Rename the bucket.',
          });
        }
        // A campaign in two buckets would be silently attributed to whichever
        // one is written first, producing a breakdown that still foots to the
        // account total while sending someone's spend to the wrong row. There
        // is no safe way to guess the intent, so refuse it at save time.
        for (const id of ids ?? []) {
          const prior = seen.get(id);
          if (prior && prior !== label) {
            ctx.addIssue({
              code: 'custom',
              path: [dimension, 'buckets', label],
              message:
                `Campaign ${id} is in both ${JSON.stringify(prior)} and ${JSON.stringify(label)}. ` +
                'Each campaign belongs to exactly one bucket per dimension.',
            });
          }
          seen.set(id, label);
        }
      }
    }
  });

const campaignStructureSchema = z
  .object({
    /**
     * OPTIONAL since 0.8.11, and the reason matters: `derived_labels` exists
     * precisely FOR the accounts whose campaign names do not split
     * positionally, so requiring a naming pattern in order to record derived
     * labels demanded the one thing those accounts cannot supply. Because
     * loadBrandContext throws on a validation failure, that made "accept the
     * health check's offer to classify your campaigns" a way to take every
     * skill for the brand offline until someone hand-repaired the YAML.
     */
    naming_pattern: z.string().min(1).optional(),
    account_codes: z.array(z.string()).default([]),
    objectives: z.array(z.string()).optional(),
    /**
     * Fallback labels for the dimensions the operator left empty in the
     * platform. The raw warehouse column always wins where it is filled; these
     * only fill gaps. Keyed by seller id, because one brand can span several
     * sellers and a campaign id is only unique within one.
     */
    derived_labels: z.record(z.string(), derivedLabelsForSellerSchema).optional(),
  })
  .refine((v) => v.naming_pattern !== undefined || v.derived_labels !== undefined, {
    // Both may be absent by omitting the block entirely; what is not useful is
    // a campaign_structure that claims to describe campaign structure and
    // describes neither, which is how a half-written edit would look.
    message:
      'campaign_structure needs either naming_pattern or derived_labels. Omit the whole block ' +
      'if the account has neither.',
    path: ['naming_pattern'],
  });

const negationSchema = z.object({
  protected_terms: z.array(z.string()).default([]),
  lane_rules: z.record(z.string(), z.unknown()).default({}),
  competitor_brands: z.array(z.string()).optional(),
  asin_negation: z.unknown().optional(),
});

const subBrandSchema = z.object({
  slug: z.string().min(1),
  name: z.string().min(1),
  item_groups: z.array(z.string()).optional(),
});

// -----------------------------------------------------------------------
// Sub-brand binding (mx-ops#6 P1; docs/subbrand-architecture.md §2.1-2.3)
// -----------------------------------------------------------------------
//
// Identifies a brand as a LABEL-SCOPED sub-brand of an agency's Amazon
// seller account (D-023: identifier-only, no stored account entity). Every
// field is optional so the block itself is additive and a partially-filled
// binding (e.g. discovered but not yet fully confirmed) still validates.
//
// Known label source columns, documented for humans reading context.yaml.
// Deliberately NOT a closed enum on the schema below — see the comment on
// bindingLabelSourceSchema for why.
export const KNOWN_RETAIL_LABEL_SOURCES = [
  'mws_items.Brand',
  'vendor_items.CustomBrand',
] as const;
export const KNOWN_ADS_LABEL_SOURCE = 'campaign.Brand';

/**
 * FORWARD TOLERANCE, same lesson as `structural_events[].type` (#37499
 * review, see structuralEventTypeSchema above): a fixed enum of label
 * source columns would hard-fail an OLDER client the instant the design
 * adds a new source (a future retail-side table, a second ads table). The
 * two known values are documented above for humans; the schema itself only
 * requires a non-empty short string so a client that has never heard of a
 * newer source still loads the brand instead of failing the whole context.
 */
const bindingLabelSourceSchema = z.string().min(1).max(128);

const bindingLabelSchema = z.object({
  source: bindingLabelSourceSchema,
  value: z.string().min(1),
});

/**
 * `binding.kind` is a lowercase snake_case slug, not a fixed enum — the
 * same forward-tolerance treatment as `structural_events[].type`. 'sub_brand'
 * is the only kind minted by P1; a later design could add another kind
 * (e.g. a joint-venture binding) without breaking a client built against
 * this release.
 */
const bindingKindSchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]*$/, 'binding.kind must be a lowercase snake_case slug')
  .max(64);

// Exported (not just the inferred type) so callers that must PRESERVE a
// binding block across a rewrite — e.g. lib/clients/bootstrap.ts's --force
// re-bootstrap path, FINDING 3 red team over PR #131 — can validate a
// binding extracted from an existing file on its own, independent of the
// rest of contextSchema.
export const bindingSchema = z.object({
  kind: bindingKindSchema.optional(),
  amazon_seller_id: z.string().min(1).optional(),
  seller_ids: z.array(z.number().int()).optional(),
  retail_label: bindingLabelSchema.optional(),
  ads_label: bindingLabelSchema.optional(),
  // Plain-language note, MODEL-VISIBLE on ANY plugin version (design doc
  // §11 "old clients are the residual smearing hazard"): an install that
  // predates this schema cannot read `binding` at all, but an LLM-driven
  // skill run still reads context.yaml's prose. This field exists so even
  // that old-client path carries a human sentence saying the brand is
  // label-scoped and account-wide fetches must not be attributed to it.
  scope_note: z.string().max(2000).optional(),
});

/** A sub-brand's binding to its parent Amazon seller account and label. */
export type BindingBlock = z.infer<typeof bindingSchema>;

const captureRateCalibrationSchema = z.object({
  enabled: z.boolean(),
  capture_rate_pct: z.number().optional(),
  fresh_day_acos_improvement_pts: z.number().optional(),
  settlement_application_rule: z.string().optional(),
  daily_settlement_curve: z.unknown().optional(),
  last_calibrated: z.string().optional(),
  stability_score: z.enum(['high', 'medium', 'low']).optional(),
});

// Skill overlay map (skill-shaping overlay design). Permissive: each skill's
// configurable_fields define its own validation; here we just accept arbitrary
// objects keyed by skill_id.
const skillConfigSchema = z.record(
  z.string(),
  z.record(z.string(), z.unknown()),
);

// -----------------------------------------------------------------------
// Top-level
// -----------------------------------------------------------------------

export const contextSchema = z
  .object({
    // Required
    schema_version: z.literal(1),
    brand_slug: z
      .string()
      .min(1)
      .regex(
        /^[a-z][a-z0-9-]*$/,
        'brand_slug must be lowercase, start with a letter, and contain only letters / digits / hyphens',
      ),
    brand_name: z.string().min(1),
    last_updated: z.iso.date(),
    accounts: z.array(accountSchema).min(1, 'At least one account is required'),
    sources: sourcesSchema,
    management: managementSchema,

    // Optional
    capture_rate_calibration: captureRateCalibrationSchema.optional(),
    sub_brands: z.array(subBrandSchema).optional(),
    brand_terms: z.unknown().optional(),
    // DEPRECATED (Phase 5 — Brand Context pivot): bid_health.* are single-skill
    // scalar knobs whose canonical home is now KBH's OCL (config.yaml). Run
    // `mixshift brand migrate-config <slug>` to copy them across. Kept
    // `.optional()` + still resolvable as a seed (and runaway's pullback seed)
    // for back-compat; a future release drops it. No schema_version bump —
    // the field moved, the envelope is unchanged. See lib/migrations/config-migrations.ts.
    bid_health: bidHealthSchema.optional(),
    goals: goalsSchema.optional(),
    active_watch: z.unknown().optional(),
    structural_events: z.array(structuralEventSchema).optional(),
    // Operator lifecycle declarations, keyed by ASIN. Canonical states today:
    // end_of_life | discontinued | seasonal_out | launch. `state` is a plain string
    // with the same FORWARD TOLERANCE as structural_events[].type: consumers frame
    // known states and pass unknown ones through as labels, never reject.
    item_lifecycle: z
      .record(
        z.string(),
        z
          .object({
            state: z.string(),
            date: z.string().optional(),
            note: z.string().optional(),
          })
          .passthrough(),
      )
      .optional(),
    objective_calibration: z.unknown().optional(),
    delivery: z.unknown().optional(),
    open_gaps: z.array(z.unknown()).optional(),
    posture: postureSchema.optional(),
    paused_campaigns: z.array(z.string()).optional(),
    campaign_structure: campaignStructureSchema.optional(),
    attribution_rule: z.unknown().optional(),
    negation: negationSchema.optional(),
    reporting: z.unknown().optional(),
    thresholds: z.record(z.string(), z.unknown()).optional(),
    detected_anomalies: z.unknown().optional(),
    skill_config: skillConfigSchema.optional(),
    // Sub-brand binding (mx-ops#6 P1). Additive + fully optional; absent on
    // every normal brand and on every context.yaml written before this field
    // existed. See the binding schema block above for the forward-tolerance
    // rationale on kind and the label sources.
    binding: bindingSchema.optional(),
  })
  // Managed targets are required for every brand that is not retired.
  //   - management.acos_target_pct must be set (positive; the shape check is
  //     on managementSchema).
  //   - TACOS-primary accounts must define a TACOS goal (per the YAML schema's
  //     management note). tacos_target_pct is the deprecated alias;
  //     normalizeLegacyTacosFields() maps it onto tacos_goal_pct before this
  //     schema runs, but the OR-check is kept here too so the refinement stays
  //     correct if this schema is ever invoked directly against un-normalized
  //     input (e.g. from a future caller).
  // A retired brand (every account has status `retired`, mx-ops#652) needs
  // neither: a client the team no longer manages should not have to carry
  // live targets for its context to validate.
  .superRefine((ctx, issues) => {
    if (isRetiredBrand(ctx)) return;
    if (ctx.management.acos_target_pct === undefined) {
      issues.addIssue({
        code: 'custom',
        message:
          'management.acos_target_pct is required (a positive number). Only a retired brand, where every account has status: retired, may leave it out.',
        path: ['management', 'acos_target_pct'],
      });
    }
    if (
      ctx.management.primary_metric === 'TACOS' &&
      ctx.management.tacos_goal_pct === undefined &&
      ctx.management.tacos_target_pct === undefined
    ) {
      issues.addIssue({
        code: 'custom',
        message:
          'TACOS-primary accounts must define management.tacos_goal_pct (or the deprecated alias management.tacos_target_pct). Only a retired brand, where every account has status: retired, may leave it out.',
        path: ['management'],
      });
    }
  });

export type BrandContext = z.infer<typeof contextSchema>;

/**
 * True for a retired brand: it has at least one account and EVERY account has
 * status `retired` (mx-ops#652). One account still active, winding down or
 * inactive keeps the brand managed, and its targets stay required.
 */
export function isRetiredBrand(ctx: { accounts: ReadonlyArray<{ status: string }> }): boolean {
  return ctx.accounts.length > 0 && ctx.accounts.every((a) => a.status === 'retired');
}

/**
 * Normalize the deprecated `management.tacos_target_pct` alias onto the
 * canonical `management.tacos_goal_pct` field.
 *
 * Existing customer context.yaml files may still use tacos_target_pct (the
 * pre-consolidation field name). Rather than force a migration, the loader
 * calls this on the raw parsed YAML before Zod validation, so:
 *   - callers downstream of load.ts only ever see tacos_goal_pct populated
 *   - tacos_target_pct stays accepted for parsing/back-compat, but never
 *     becomes the field skills branch on
 *
 * If both fields are present, tacos_goal_pct (canonical) wins and
 * tacos_target_pct is dropped rather than overwritten. Mutates nothing —
 * returns a new object (or the same reference when there's nothing to do).
 */
export function normalizeLegacyTacosFields(raw: unknown): unknown {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return raw;
  }
  const obj = raw as Record<string, unknown>;
  const management = obj.management;
  if (
    management === null ||
    typeof management !== 'object' ||
    Array.isArray(management)
  ) {
    return raw;
  }
  const mgmt = management as Record<string, unknown>;
  if (mgmt.tacos_target_pct === undefined) return raw;

  const normalizedMgmt = { ...mgmt };
  if (normalizedMgmt.tacos_goal_pct === undefined) {
    normalizedMgmt.tacos_goal_pct = normalizedMgmt.tacos_target_pct;
  }
  delete normalizedMgmt.tacos_target_pct;

  return { ...obj, management: normalizedMgmt };
}

/**
 * The required top-level field names — used by the drift test to assert
 * this Zod schema is in sync with the canonical YAML schema.
 */
export const REQUIRED_TOP_LEVEL_FIELDS = [
  'schema_version',
  'brand_slug',
  'brand_name',
  'last_updated',
  'accounts',
  'sources',
  'management',
] as const;
