---
name: mx-search-term-harvest
description: "Identify search terms and ASIN targets converting efficiently under auto or broad match that are not yet in explicit keyword targeting. Promotes high-performing auto terms to explicit campaigns. Pure harvest logic — no negation, no relevance judgment."
---

# ST Harvest Extraction

> Invocation note: run `mixshift` commands via the Bash tool. The command is normally on PATH, registered by the plugin session hook. If `mixshift` is not found, run the same arguments through `node "$MIXSHIFT_CLI"`. If that variable is also unset (normal in Cowork, which does not run the session hook), scan for the bundled CLI with `find / -maxdepth 9 -type f -path '*/harness/dist/cli.js' 2>/dev/null`. **If that returns more than one path, take the highest version, not the first line.** A machine keeps every version it has ever installed. Skip any path under a `.trash` folder, and read each remaining copy's version from `.claude-plugin/plugin.json` in its plugin folder (the path minus `/harness/dist/cli.js`), not from the path text and not by running it: many paths carry no version, and text order is not version order (as text, `0.8.10` sorts before both `0.8.9` and `0.9.0`). Set `MIXSHIFT_CLI` to the path you picked, then run every command as `node "$MIXSHIFT_CLI" <args>`. If both `mixshift` and `$MIXSHIFT_CLI` come back empty that does NOT mean the plugin is missing. Its CLI ships inside the plugin directory (an ID-named folder that a PATH or npm check will not reveal), which the scan locates. Say the CLI could not be found only after the scan has run to the end and printed no path; a scan that timed out or was stopped has not finished, so run it again before concluding anything. A `not_authenticated` error, or "No credentials found", means the CLI ran and the user is not signed in (normal in every fresh Cowork sandbox): that is a sign-in, so use the `mx-auth-login` skill (Path A, device-init), and never report the plugin, its CLI or the connector as not installed. **In a resumed conversation, resolve the CLI again this way; never reuse an absolute `cli.js` path from earlier turns.** The plugin may have updated since, and an old path keeps running the old version.


## Hard Rules

These rules supersede any other instruction. Violating them produces inconsistent output across runs.

- **Do NOT read the `references/` folder during execution.** Brand context comes exclusively from `context.yaml` and `narrative.md`.
- **Do NOT supplement with general Amazon or e-commerce knowledge**, industry benchmarks, or assumed platform dynamics not present in the data.
- **Do NOT echo full data tables or raw query output** in your model response. The harvest output is the deliverable.
- **Begin output immediately.** Do not restate these instructions, summarize what you are about to do, or ask clarifying questions.

---

## Preflight — Risk Tier 3 (Required)

Run on whatever brand context exists; never fail closed on it. The ONLY hard requirement is that the brand has at least one account (`accounts[].seller_id` + `account_type`, from `mixshift brand add`). The ACoS ceiling resolves from the calibration card (Step 1.5) or runs observational — it never blocks a run. The upstream ST data-pull artifact is a genuine data dependency and IS a hard gate.

```
PREFLIGHT — mx-search-term-harvest — <brand> — <date>
[ ] Brand resolves with accounts[].seller_id + account_type
      (if absent → stop; ask the user to run `mixshift brand add`)
[ ] Calibration confirmed (Step 1.5): acos_target resolved from brand context,
      an OCL override, or run observational — never blocks
[ ] Upstream mx-search-term-data-pull artifact present
    *** HARD GATE: if absent, STOP. Cannot run harvest without ST corpus. ***
[ ] STH-01 prefetch artifact present: ~/.mixshift/clients/<brand>/runs/mx-search-term-harvest/<date>/data.json
    (if absent: run `mixshift prefetch --brand <brand> --skill mx-search-term-harvest` — see Step 1)
[ ] Prior-run sidecar loaded from ~/.mixshift/clients/<brand>/runs/mx-search-term-harvest/ (most recent)
    (if absent: continue — no baseline yet)
[ ] Confirm no harvest candidate is in negation.lane_rules mismatch list before promoting
```

Stop only if the brand has no accounts or the upstream ST data-pull artifact is absent. Missing brand-context fields are expected — use the documented default, label it, and continue; never halt.

---

The auto campaigns are your market research engine. When a search term is converting efficiently there, you're leaving money on the table by not targeting it explicitly.

This skill finds those terms and recommends promotion to explicit targeting.

---

## Core Principle

The original monolithic negation skill buried harvest as an afterthought. Harvest is the primary signal. A converting term discovered in auto/broad at 0.9% ACOS is a far higher-value finding than a non-converting term to negate. The negation action saves wasted spend. The harvest action grows revenue.

---

## Execution

**Step 0 — Load inputs:**
- Data artifact: ST data pull output (JSON)
- **Tier-3 brand context** at `~/.mixshift/clients/<brand-slug>/context.yaml`. Extract mechanically:
  - `accounts[].seller_id`
  - `sub_brands[]` and `campaign_structure.naming_pattern`, `campaign_structure.account_codes`, `campaign_structure.objectives` — drive item-group taxonomy mapping and placement campaign naming
  - `brand_terms` — for brand-adjacent term routing (BRAND vs RSCH-NONBRAND placement)
  - `negation.lane_rules` — confirm harvest candidates are not in a `mismatch` list before promoting (schema-validated by `mixshift brand validate <brand-slug>`)
  - `paused_campaigns` — exclude from harvest recommendations and starting-bid CPC math
  - `posture.stance` — informs starting-bid conservatism
- `~/.mixshift/clients/<brand-slug>/narrative.md` — prose interpretation only (account norms for "unusual bid" sanity check). Do not extract numbers from this file.

ASIN harvest cross-references manual conquest lists in `~/.mixshift/clients/<brand-slug>/corpora/*.csv` when available.

**Brand context is optional — never fail closed on it.** Run on whatever context is present (the snapshot / `context.yaml`, Tier-2 Brand Brain as fallback); harvest sharpens as context accrues but never requires full brand setup. The only hard requirement is `accounts[].seller_id` + `account_type` (from `mixshift brand add`) — plus the upstream ST data-pull artifact (a data dependency, gated below). The ACoS ceiling (`acos_target`) comes from the calibration card in Step 1.5, not here; when it is absent, run observational (surface harvest candidates by absolute efficiency, do not bar vs a target). When `campaign_structure.*` item-group taxonomy is missing, omit the "Recommended Campaign" placement and say so. Do not infer ACOS target or taxonomy from prose — label them missing instead. Load the structured brand-context fields (taxonomy, brand_terms, lane_rules) in one call via `mixshift brand context resolve <brand-slug> --json` — each carries `{value, source, fetched_at}` (`source: context` = ✓ confirmed, `brain` = ⊙ pre-filled; `null` = use the default).

**Paused campaign rule (mandatory):** A ST converting in a paused campaign is valid signal for the corpus and lifetime data — include it. But never recommend promoting a ST to explicit targeting inside a paused campaign. Do not credit a paused campaign's CPC data for starting bid calculations. Filter paused campaign rows from harvest recommendations.

**Granularity slices from the artifact:**
- `lifetime_keyword_aggregate` — confirm account-wide conversion before promoting
- `lifetime_keyword_by_item_group` — determine which item group the ST is performing in
- `lifetime_keyword_by_location` — identify which specific ad group is capturing the converting traffic
- `stream1_keyword` — window location data for CPC calculation

**Step 1.5 — Confirm calibration**

Get this run's knob (and let the user sharpen it) via the confirm card:

```bash
mixshift skill config mx-search-term-harvest --brand <brand-slug> --json
```

The show command above returns `confirmation.fields[]`, one entry per manifest field (find yours by `field.id`). Its `effective_value` is the calibration layer's internal [0,1] fraction, useful only for the confirm card display, not the shape this skill consumes. After the user confirms or edits below, resolve the working values from `effective_config` in that `--apply` response instead: percent fields come back denormalized to whole numbers there (e.g. `22` = 22%), matching every formula in this skill. `acos_target` (the ACoS ceiling a converting term must beat to be a harvest candidate) resolves this way; if absent, run observational (surface efficient converters on ACoS as-is, do not bar vs a target). It is seeded from brand context where set, else absent.

Show the user the card — it lists the field with its source, and on a brand's FIRST run it leads with a `capture_note` nudging the top unset fields. They can:
- **confirm / defer** → run on the shown value: `mixshift skill config mx-search-term-harvest --brand <brand-slug> --apply '{"action":"confirm"}' --json`
- **edit** → e.g. `... --apply '{"action":"edit","edits":{"acos_target":"22"},"save":true}' --json`. `acos_target` is a shared field, it is proposed for brand-wide promotion (recorded for review).

**Resolve the working ACoS ceiling (a whole-number percent) from `effective_config` (the `--apply` response):**
- `acos_target`: if present, use it; if absent, run observational (surface efficient converters on ACoS as-is, do not bar vs a target). If the card's `acos_target` came from the brand context (`source: seed`) and the brand context says `acos_target_source: default`, it is only the bootstrap placeholder: say the target is a placeholder, not the brand's own number, ask the user to confirm or edit it before barring against it, and record their answer with `mixshift brand config <brand-slug> --apply '{"action":"edit","edits":{"acos_target_pct":N}}'` (that marks it confirmed for every skill). Until they answer, treat it as absent. A value saved on this card (`source: stored`) is the user's own, never a placeholder.

**Product-level ACoS targets.** When the `--apply` response also carries `product_acos_targets` (only when the brand set per-ASIN or per-SKU targets in Brand Context; `mixshift brand context resolve <brand-slug> --json` shows the same map), bar each search term against its own product's ceiling: `by_asin[ASIN]`, else `by_sku[SKU]`, else `acos_target`. Every value is a whole-number percent, like `acos_target`. A search term's products are the brand's ASINs or SKUs advertised in the ad group it ran in, where this skill's data names them. If every product there lands on the same target, use it. If they differ (a mixed campaign or ad group), or the data does not name the products, use `acos_target` and mark that term "brand target used" with the reason; do not split its spend and sales between products. Label each harvest candidate with the target it used (for example "25%, ASIN target" or "20%, brand target"). A product target is the brand's own number even when `acos_target` is absent or only a placeholder, so bar those products against it and run the rest as `acos_target` says above. Name any entries in `product_acos_targets.skipped` once in the report summary: they could not be read, so those products used the brand target. When `product_acos_targets` is absent, run on `acos_target` exactly as described above.

Never block on this step — confirm-as-is is always available.

**Step 1 — Run prefetch:**

```bash
mixshift prefetch --brand <brand-slug> --skill mx-search-term-harvest
```

This executes **STH-01** (explicit keyword inventory — the mask used to filter out already-targeted terms). Read the resulting `data.md` (or `data.json` for full rows) at:

```
~/.mixshift/clients/<brand-slug>/runs/mx-search-term-harvest/<date>/data.md
```

Build: `explicit_keywords = {row.KeywordText.lower() for row in STH-01.rows}`

The lifetime/window search-term corpus itself comes from the upstream `mx-search-term-data-pull` artifact at `~/.mixshift/clients/<brand-slug>/runs/mx-search-term-data-pull/<latest-date>/data.json`. If absent, run that skill first.

**Stop on an empty pull** (`shared/skill-runtime-contract.md`, "Empty Prefetch"). Never report an empty harvest as completed.

- **The data-pull artifact is empty** (its prefetch printed `⚠ Prefetch found NO DATA`, or `STDP-03`, the window pull, has 0 rows): stop here. Do not run Phase 1 or any later phase and do not report a harvest. Tell the user in one line that the search-term pull for this brand and window found no data, give the reason line the prefetch printed, and end with `--outcome skipped`.
- **This skill's own prefetch prints `⚠ Prefetch found NO DATA`** (`STH-01` returned 0 rows, so `all_empty: true`): stop and tell the user the account shows no explicit keyword targeting, with the reason line the prefetch printed. That usually means the wrong brand or account, or data not yet pulled. Continue with an empty mask only if the user confirms the account really has no explicit keywords; otherwise end with `--outcome skipped`.

---

## Phase 1 — Tier S Classification (Keyword Stream)

From the data artifact Stream 1, classify as Tier S (`acos_target` is the Step-1.5 resolved value, whole %; if absent, run observational — surface efficient converters on ACoS as-is, do not apply the `acos_target`-gated tiers below):

```
lifetime_orders >= min_keep_orders
AND lifetime_acos <= acos_target * 0.75          # acos_target from Step 1.5 (whole %)
AND SearchTerm.lower() NOT IN explicit_keywords
```

The `acos_target * 0.75` threshold identifies terms performing well below the account target — these are the highest-priority extraction candidates. They have proven efficiency and unexploited scale potential.

**Secondary Tier S (converting but not exceptional):**
```
lifetime_orders >= min_keep_orders
AND lifetime_acos <= acos_target                 # acos_target from Step 1.5 (whole %)
AND SearchTerm.lower() NOT IN explicit_keywords
```

Label these as `harvest_tier: primary` vs `harvest_tier: secondary` in output.

---

## Phase 2 — ASIN Harvest Classification

From the data artifact Stream 2, classify ASIN targets as harvest candidates (`acos_target` is the Step-1.5 resolved value, whole %; if absent, run observational — surface efficient converters on ACoS as-is, do not apply the `acos_target` gate):

```
lifetime_orders >= min_keep_orders
AND lifetime_acos <= acos_target                 # acos_target from Step 1.5 (whole %)
AND bare_asin NOT IN manual_targets (from data artifact)
```

These are competitor ASINs or adjacent ASINs that are converting on conquest placement in auto campaigns — not yet explicitly targeted.

---

## Phase 3 — Campaign Placement Recommendation

For each harvest candidate, recommend the specific campaign and match type to add it to:

**Keyword stream placement logic:**
- Non-brand term, proven conversion → `RSCH-NONBRAND-EXACT-[ItemGroup]` (exact match)
- If no exact campaign exists for the item group → `RSCH-NONBRAND-PHRASE-[ItemGroup]`
- Brand-adjacent term (check brand term dictionary) → `BRAND-[ItemGroup]`
- Determine item group from campaign name where ST was discovered (use item group taxonomy from brand context)

**ASIN stream placement logic:**
- ASIN is a competitor product → `CONQ-NONBRAND-ASIN-[ItemGroup]`
- ASIN is an adjacent product (same buyer, different category) → `PROF-[ItemGroup]` or new conquest ad group
- If campaign structure unclear → flag as "placement TBD — needs AM review"

---

## Phase 4 — Bid Recommendation

For each harvest candidate, surface the observed CPC from window data as a bid starting point:

```
observed_cpc = window_spend / window_clicks (if window_clicks > 0)
recommended_starting_bid = observed_cpc * 1.1  (10% above observed to ensure delivery)
```

Flag if `recommended_starting_bid` would be unusual given account norms (from brand context).
Do not recommend bids outside the account's typical range without flagging.

---

## Output Structure

### Section 1: Keyword Harvest Candidates

Sorted by lifetime conversion count DESC (most proven performers first), then by ACOS ASC.

Columns:
```
Search Term | Harvest Tier | Lifetime Spend | Lifetime Orders | Lifetime ACOS |
vs ACOS Target | Current Capture (Campaign/Ad Group) | Recommended Campaign |
Recommended Match Type | Suggested Starting Bid
```

### Section 2: ASIN Harvest Candidates

Sorted by lifetime conversion count DESC.

Columns:
```
ASIN | Product Title (from data artifact or TBD) | Lifetime Spend | Lifetime Orders |
Lifetime ACOS | Already in Manual? | Recommended Campaign | Placement Rationale
```

### Footer

```
Keyword harvest candidates: [N] primary | [N] secondary
ASIN harvest candidates: [N]
Note: [N] terms are already in explicit targeting — excluded
```

---

## Brand Context Feedback Loop

Every harvest candidate that is confirmed by the account manager and added to explicit targeting should be added to the brand context file's `known_converting_adjacencies` list. This prevents future relevance check runs from mis-classifying them as BORDERLINE.

After AM approves extractions, flag the following for brand context update:
- Any ST not already in `known_converting_adjacencies` that is being promoted
- Any ASIN not already in `known_competitor_asins` that is being targeted

---

## Delivery

Append to negation report (Section 4) or deliver as standalone output if run independently.
Write to runs archive with timestamp: `YYYY-MM-DD-harvest.json`

---

## Step: Emit Run Sidecar (canonical, drift-detection input)

After delivery (harvest output written to runs archive as `YYYY-MM-DD-harvest.json`), write a structured JSON sidecar capturing this run's inputs and headline outputs. Sidecars live at `~/.mixshift/clients/<brand-slug>/runs/mx-search-term-harvest/<data-date>-<run-id>.json`. Schema source of truth: `plugins/mixshift-ai/shared/run-sidecar.schema.yaml`.

Use the **window end date** of the upstream mx-search-term-data-pull artifact for `data_date`, not the run wall-clock date.

Compose the input JSON (write to a temp file, then invoke the harness):

```jsonc
// /tmp/sth-sidecar-input.json
{
  "skill": "mx-search-term-harvest",
  "skill_version": "1.1.2",
  "brand_slug": "<brand-slug>",
  "run_kind": "per_account",
  "data_date": "YYYY-MM-DD",
  "verdict": "GREEN|YELLOW|RED|OBSERVATIONAL",
  "context_snapshot": {
    "account_type": "SC|VC",
    "seller_id": 0,
    "primary_metric": "ACOS",
    "acos_target_pct": 20,
    "attribution_window_days": 14,
    "campaign_naming_pattern_present": true,
    "brand_terms_count": 0,
    "lane_rules_present": true,
    "paused_campaigns_count": 0
  },
  "headline_metrics": {
    "harvest_candidates_count": 0,
    "auto_to_phrase_count": 0,
    "auto_to_exact_count": 0,
    "expected_keep_acos": 0,
    "keywords_already_explicit_excluded": 0
  },
  "sql_calls": [
    {"id": "STH-01", "params": {"seller_id": 0, "window_start": "YYYY-MM-DD", "window_end": "YYYY-MM-DD", "acos_target_pct": 20}},
    {"id": "UPSTREAM:mx-search-term-data-pull",
     "params": {"sidecar_path": "runs/<brand-slug>/mx-search-term-data-pull/<latest>.json"}}
  ],
  "artifacts": {
    "report_html_path": "<path-to-rendered-output>"
  }
}
```

Then write it:

```bash
mixshift sidecar write --input-file /tmp/sth-sidecar-input.json
```

**Verdict rule:** `GREEN` = balanced harvest mix (candidates split between auto-to-phrase and auto-to-exact; conversion-rich auto traffic is being captured). `YELLOW` = many candidates already explicit (corpus saturation — auto campaigns are doing their discovery job but explicit campaigns may be over-built; reduce harvest cadence). `RED` = zero candidates (auto campaigns are not running or not generating measurable conversion volume — escalate to campaign structure review). `OBSERVATIONAL` = window too short or first run after brand setup; no historical band yet.

Sidecars accumulate read-only for retrospective inspection. Compare the current file with the most recent prior run when drift context matters.

---

*Skill version: 1.1.2 — focused harvest extraction*
*Ported from upstream with full domain logic preserved*

## Telemetry (required)

At the START of this skill, run:

```bash
mixshift telemetry emit skill.invoked --skill mx-search-term-harvest
# If natural-language trigger matched (NOT a /slash command), also run:
mixshift telemetry emit skill.trigger_phrase_matched --skill mx-search-term-harvest --trigger-phrase "<the user's exact phrase>"
```

At the END of this skill, run:

```bash
mixshift telemetry emit skill.completed --skill mx-search-term-harvest --outcome <ok|failed|deferred|skipped>
```

Outcomes: `ok` (skill ran cleanly), `failed` (CLI errored or prereq missing), `deferred` (paused waiting for user input that didn't come back), `skipped` (user opted out or prereq guard fired).
