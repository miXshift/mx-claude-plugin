# mx-brand-context changelog

*(formerly `mx-account-cold-start` — renamed in the Brand Context pivot. Old changelog entries below predate the rename and retain their original wording.)*

*Renamed `mx-account-cold-start` → `mx-brand-context` (mx- prefix convention + the pivot's "Brand Context" umbrella). `skill_id` and SKILL.md `name` are now `mx-brand-context`; `display_name` is "Brand Context Setup". The old cold-start trigger phrases ("cold start", "run cold start") are retained as deprecated aliases for a 1-2 release window. The per-brand run directory moves from `runs/mx-account-cold-start/<date>/` to `runs/mx-brand-context/<date>/`; old run-dir artifacts are regenerable and not migrated. Render layer (brand-context.html, `brand render-context`, `mixshift brand context`) was already named "Brand Context" and is unchanged.*

*v2.11.0 (mx-ops#903): separates public research (`brand-intelligence.yaml`) from brand context, and says what goes in each. The account's own search terms and reports are not research. Research entries can carry the date they were checked and a person's correction (who, when, why, the prior claim); a correction is applied everywhere the claim appears, including `narrative.md`, on the person's yes. New "Updating the research" section: only the re-checked entries change, a correction is never undone, a person's decision closes a disagreement, and removed or changed claims are shown first. Prose, competitors and terms found by research enter context only when a person confirms them. The page shows the research date, corrections, disagreements and open questions. Corrections reach teammates only when both the service and the plugin support syncing research. All new fields are optional.*

*v2.10.1: removed the check that `sellermonthmetric` is populated and the `sellermonthmetric_available` note. Ad metrics come from `campaignmetric` on every channel, never from a monthly rollup table, so setup no longer asks.*

*v2.10.0 (D-193, AMC instance): Phase 2 now also asks whether the brand uses Amazon Marketing Cloud and for its AMC instance id(s). Only after Phase 3a/4 validation, and only on the user's confirmation, each id is declared on the brand through `mixshift context amc-instance assign` (dry run first, one instance at a time), so audience changes on that instance show on this brand's change log. Never guessed, seeded or written in bulk; the command refuses when another brand already declares the instance.*

*v2.9.0 (mx-ops#205, DSP advertiser): for a brand that runs DSP, Phase 2 now asks whether it runs Amazon DSP and for its advertiser id(s). Only after Phase 3a/4 validation, and only on the user's confirmation, each id is declared on the brand through `mixshift context dsp-advertiser assign` (dry run first, one advertiser at a time), so DSP changes show on this brand's change log. Never guessed, seeded or written in bulk; the command refuses when another brand already declares the advertiser.*

*v2.8.0 (mx-ops#6 P2, sub-brand path): new Phase 0.3 (Shape Detection) runs
sub-brand label discovery (`mixshift brand discover --seller-id`) before any
deeper synthesis and presents the coverage report + classification proposal
for the AM to confirm — never auto-classified. A confirmed brand-nested
account forks into the new "Sub-brand path": label menu with per-label
mass, shared account-level questions asked once, then this skill's own
Fresh sequence re-run per selected label (seeded from discovery + the
shared answers, asking only per-brand deltas). Promotion writes go through
the new `mixshift brand promote`/`brand demote` harness commands (propose-
only by default; `--apply` executes one confirmed step at a time). Covers
the already-onboarded migration case (both known pilot accounts): the
promotion plan's CONTENT TRIAGE table proposes move/copy/retire per
existing fact, structural event, and instruction, presented as an editable
proposal, never auto-applied. Adds the three-way scope preamble (specific
sub-brand / account-with-split-outs / account-wide undifferentiated, the
last always an explicit choice) and the D-024 label-coverage nudge (light,
point-of-use, points at the existing Account Manager view — never a gate).
Single-brand accounts are unaffected: Phase 0.3 confirms the single_brand
proposal and the rest of the skill runs exactly as before. Documented
limitation: Phase 1's baseline queries do not yet thread a sub-brand's
label filter automatically, so early sub-brand baselines are flagged
account-wide in `open_gaps[]` until that harness wiring lands.*

*v2.7.0 (feedback #37499, flexible event taxonomy + timeline sync): `structural_events[]` gains three types so real customer events no longer have to masquerade as `portfolio_decision`: `off_amazon_media` (a standing off-Amazon media condition: outside demand gen, MMM attribution, non-Amazon ad lines), `assortment_change` (expected catalog rotation: seasonal flavors, planned discontinuations), and `other` as the explicit escape (requires a specific freeform `kind`, so specificity is never lost). Two new optional axes on every event: `kind` (lowercase snake_case slug naming what THIS event specifically is; syncs as the timeline's `structural.<kind>`) and `tags[]` (freeform lowercase slug list, max 16, the team-idiom axis). Structural events now PUBLISH to the org brand timeline as declared stakes: automatically after context writes (auto-publish seam), on `mixshift context push`/`migrate`, and explicitly via the new `mixshift timeline sync --brand <slug> [--dry-run]`. Undated events sync with recorded-now semantics plus an `event_date_known: false` evidence marker. Sync is idempotent (server-side keys), so re-runs create nothing twice.*

*v2.6.0 (Brand Context pivot, Phase 8) — the deep cold-start now READS brand taxonomy (sub-brands, item groups, top ASINs), campaign-structure shape, and the three enrichment analyses (capture-rate calibration incl. the daily settlement curve, stockout windows, brand-term typo clusters) from the Tier-2 Brand Brain (`brand-brain.yaml`, auto-filled on `brand key add`) instead of re-deriving them — restoring the v2.3 enrichment capability that had gone dormant. Retired the queries the brain now covers: CS-01 (identity → registry HARD GATE), CS-10/CS-19/CS-20 (catalog taxonomy → BRAIN-CATALOG), CS-27 (objective completeness → new `campaign_structure.objective_tag_completeness_pct` on BRAIN-CAMPAIGN), CS-16 (redundant with brain stockout), CS-21/CS-25 (skill-level diagnostics). Dropped CS-06/07/08 + CS-28/29/30/31 from the skill's prefetch (the brain computes capture-rate / settlement / stockout / typo from them). KEPT as runtime prefetch pulls: the historical baselines (CS-02/03/04/05/11/12/13/14/15/17/18/22/23/26) plus CS-09 and CS-24 (the brain stores only distinct sets, so the deep skill still pulls CS-09's sub-brand×item-group cross-structure and CS-24's per-campaign objective classification). Per the no-SQL-in-skills constraint: deleted `references/sql-queries.md` and forbade ad-hoc SQL / SQL-library reads in the skill body. Delta mode re-sourced from the brain: `brand merge-delta` now reads the settlement curve from `brand-brain.yaml` (not the retired per-run `enrichment.json`), and the renderer's Detected Anomalies section reads stockouts/typos from the brain; the now-vestigial `brand enrich` command + the `enrichment.json` storage layer were retired (also fixed a pre-existing typo-cluster render field, `total_variants` -> `variant_count`).*

*v2.5.2 (in progress, plugin 0.5.0) — Phase A recovery from drift audit. Restored: trigger phrase list in skill description (fixes Cowork natural-language activation), no-questions rule nuance ("no-preamble, not no-questions" — Phase 2 AMA is required procedure), brand intelligence quality rules (proof points status enum, neutral review labels, proof point vs internal metric distinction, TACOS-primary sales-target rule, readiness status rule), Phase 1.5 enrichment phase (settlement curve / stockout candidates / brand-name typo clusters — analysis ported from v2.3.x Python to TypeScript in Phase C work), Phase 2 Reporting Style Intake sub-step (extracts reporting-style.yaml when AM uploads a reference report), Brand Context page source contract (per-section source map), standardized gap text for label_completeness, target-refresh discipline in kickoff.md, Discoveries emit (typed observations as promotion proposals). brand-intelligence migrated back from .json to .yaml (matches v2.4.0+ convention). Manifest restored: post_execution block declaring renderer + headline + review paths, enrichment: true tags on CS-28-31 for delta-mode filtering, context_freshness_max_days: null exemption. HTML rendering pipeline (Phase B), enrichment processing + delta mode (Phase C) still ahead.*

*v2.5.1 — Tier 1 context-freshness preflight rolled out universally. Every context-consuming skill now reads `context.yaml::last_updated` against the per-skill `context_freshness_max_days` threshold declared in its manifest; cold-start declares `context_freshness_max_days: null` (exempt — this skill sets freshness rather than consuming it). The canonical procedure lives at `shared/preflight-context-freshness.md`. The `context_freshness_state` field (fresh | confirmed_stale | skipped | exempt) is now recorded in every run sidecar; cold-start always records `exempt`. The comparator treats `exempt` as a stable state and does not flag transitions to/from it.*

*v2.5.0 — Phase 2 sub-step: Reporting Style Intake. When the AM uploads a reference monthly report during Phase 2, cold-start extracts section list, ordering, render variants, voice notes, and emphasis signals into `~/.mixshift/clients/<brand-slug>/reporting-style.yaml` (schema: `shared/clients/_schema/reporting-style.schema.yaml`). `mx-monthly-report` consults this file when present and falls back to canonical defaults when absent. This is the per-brand customization mechanism that lets a brand's first monthly run match the AM's prior reports rather than a generic template; absent a reference, the canonical defaults apply.*

*v2.4.12 — Readiness cleanup: renderer treats runtime forecast/default delivery/voice-lint/future-market notes as non-blocking, accepts `brand-intelligence.yaml::source_map`, treats skill-owned/defaultable fields as ready for readiness checks, and Cold Start must data-check stockout/promo questions before asking the AM.*

*v2.4.11 — Phase 2 QA hard gate: fresh Cold Starts must ask numbered AM questions immediately when unresolved operating decisions or data anomalies remain, and may not stop after a YELLOW/OBSERVATIONAL draft render as if complete.*

*v2.4.10 — Buyer-language autopopulation contract: fresh Cold Starts must build a compact customer-language corpus from official/support/review/forum surfaces plus bounded CS-31 converting search-term aggregation, write it to `narrative.md` and `brand-intelligence.yaml::customer_language_corpus`, and avoid leaving Brand Voice partial when evidence is available.*

*v2.4.9 — Brand Identity fallback bugfix: stub narrative with no brand-intelligence hero now renders the intended missing-input stub instead of taking the source-backed fallback path.*

*v2.4.8 — Skill-readiness semantics cleanup: upstream skill/data-pull dependencies no longer downgrade Brand Context readiness; they are execution orchestration unless a manual runtime upload or real missing context exists.*

*v2.4.7 — TACOS-primary readiness cleanup: explicit no-sales-target accounts no longer show stale monthly/quarterly sales-target manifest warnings; empty paused_campaigns lists are treated as "none known"; stockout checks may close gaps with automated sales/session evidence when inventory snapshots are unavailable.*

*v2.4.6 — Competitive dictionary contract: Cold Start now carries source-backed competitor/reference brands in `negation.competitor_brands`, renders them separately from protected brand terms/misspellings, and treats ASIN-target corpora as valid competitive-set evidence.*

*v2.4.5 — Cold Start coverage contract: intake now asks for website, Amazon storefront, social/review surfaces, runtime forecast/bridge artifacts, and brand-manager wow facts; `brand-intelligence.yaml` is expected for fresh starts; renderer emits a source map for Brand Context page sections.*

*v2.4.4 — TACOS-primary target cleanup: Brand Context pages now lead with the true TACOS goal and label ACOS thresholds as bid-math proxies only, preventing ACOS proxy values from being misread as TACOS targets.*

*v2.4.3 — Brand Context polish: proof cards now style partial/needs-capture evidence honestly, enrichment advisories use neutral review-action language instead of raw follow-up prompts, and single-brand accounts are not penalized for intentionally empty `sub_brands`.*

*v2.4.2 — Identity readiness cleanup: CS-01 identity now uses the account-level `seller` table and prefetch hard-stops on empty identity; readiness treats manifest/context-contract drift as caveats instead of false "Blocked by Context" statuses where safe defaults exist.*

*v2.4.1 — Brand intelligence polish: proof chips are source-linked, the Brand Identity section can fall back to `brand-intelligence.yaml`, and Brand Voice gaps distinguish missing customer-language corpus from missing source-backed narrative.*

*v2.4.0 — Source-backed brand intelligence sidecar: Cold Start can write optional `brand-intelligence.yaml` for public web/social proof points, source map, PPC implications, and open research gaps without bloating `context.yaml` or requiring downstream skills to ingest HTML.*

*v2.3.6 — Brand Brain narrative refresh: the top "What I Know About This Brand" section now opens with a brand-intelligence paragraph, surfaces structural milestones and search-boundary knowledge from `context.yaml`, and uses `narrative.md` Brand Identity prose when available.*

*v2.3.5 — Brand Brain review refresh: renderer separates true missing context from manual runtime inputs, groups gaps into review buckets, adds skill-readiness status, and emits `review.json` for targeted machine consumption.*

*v2.3.4 — Token-efficiency cleanup: CS-28/29/30/31 enrichment rows stay in canonical `.data.json` and are omitted from model-facing `.data.md`; the model reads only synthesis-needed CS-01 through CS-27 tables in fresh mode and skips `.data.md` in delta mode.*

*v2.3.3 — Added deterministic bootstrap-context handoff for true fresh starts so the model no longer hand-writes the first context shell.*

*v2.3.2 — Execution-contract cleanup: explicit bootstrap context shell for true fresh starts, fresh vs delta sequence split, prefetch wording clarified as the only approved data path, commands standardized, and validation moved before final Bottom Line.*

*v2.3.1 — Typo clustering + plural/competitor-brand filters + multi-seller binding (fixes latent CS-25/26 bug; CS-28/29/30/31 now span all `accounts[].seller_id`s); removed retroactive change-point detection; renderer shows "insufficient data" instead of null for low-volume settlement-curve cells.*

*v2.3.0 — Automated enrichment (settlement curve, stockout candidates, typo candidates) + delta-update mode for re-running on existing accounts without overwriting AM-edited context.*
