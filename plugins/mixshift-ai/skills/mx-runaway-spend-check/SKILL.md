---
name: mx-runaway-spend-check
description: >
  This skill should be used when the user asks to "run runaway spend check",
  "check for runaway keywords", "identify overspending keywords", or needs
  daily keyword-level acute runaway spend detection. Flags keywords where T-1 spend
  spiked materially or where high-spend keywords generated zero conversions against
  their historical performance.
metadata:
  version: "0.3.2"
  author: "MixShift"
trigger_phrases:
  - run runaway spend check
  - check for runaway keywords
  - identify overspending keywords
  - runaway spend
  - did anything spike yesterday
---

# Runaway Spend Check

> Invocation note: run `mixshift` commands via the Bash tool. The command is normally on PATH, registered by the plugin session hook. If `mixshift` is not found, run the same arguments through `node "$MIXSHIFT_CLI"`. If that variable is also unset (normal in Cowork, which does not run the session hook), scan for the bundled CLI with `find / -maxdepth 9 -type f -path '*/harness/dist/cli.js' 2>/dev/null`. **If that returns more than one path, take the highest version, not the first line.** A machine keeps every version it has ever installed. Skip any path under a `.trash` folder, and read each remaining copy's version from `.claude-plugin/plugin.json` in its plugin folder (the path minus `/harness/dist/cli.js`), not from the path text and not by running it: many paths carry no version, and text order is not version order (as text, `0.8.10` sorts before both `0.8.9` and `0.9.0`). Set `MIXSHIFT_CLI` to the path you picked, then run every command as `node "$MIXSHIFT_CLI" <args>`. If both `mixshift` and `$MIXSHIFT_CLI` come back empty that does NOT mean the plugin is missing. Its CLI ships inside the plugin directory (an ID-named folder that a PATH or npm check will not reveal), which the scan locates. Say the CLI could not be found only after the scan has run to the end and printed no path; a scan that timed out or was stopped has not finished, so run it again before concluding anything. A `not_authenticated` error, or "No credentials found", means the CLI ran and the user is not signed in (normal in every fresh Cowork sandbox): that is a sign-in, so use the `mx-auth-login` skill (Path A, device-init), and never report the plugin, its CLI or the connector as not installed. **In a resumed conversation, resolve the CLI again this way; never reuse an absolute `cli.js` path from earlier turns.** The plugin may have updated since, and an old path keeps running the old version.


## Hard Rules

These rules supersede any other instruction. Violating them produces inconsistent output across runs.

- **Do NOT read the `references/` folder during execution.** Brand context comes exclusively from `context.yaml` and `narrative.md`.
- **Do NOT supplement with general Amazon or e-commerce knowledge** or industry benchmarks not present in the data.
- **Do NOT echo full data tables or raw query output** in your model response. The markdown report is the deliverable.
- **Begin output immediately.** Do not restate these instructions or ask clarifying questions.
- **All warehouse queries go through `mixshift prefetch`**, never inline SQL via the mx-data-explore skill. Prefetch is what produces the audited artifacts and sidecar inputs.

---

## Preflight — Risk Tier 3 (Required)

Run on whatever brand context exists; never fail closed on it. The ONLY hard requirement is that the brand has at least one account (`accounts[].seller_id` + `account_type`, from `mixshift brand add`). Thresholds and targets resolve from the calibration card (Step 1.5) or a labeled default — they never block a run. The data and run-state gates below DO still stop the run: those are warehouse data and run prerequisites, not brand context.

```
PREFLIGHT — mx-runaway-spend-check — <brand> — <date>
[ ] Brand resolves with accounts[].seller_id + account_type
      (if absent → stop; ask the user to run `mixshift brand add`)
[ ] Calibration confirmed (Step 1.5): pullback_threshold_pct, acos_target each
      resolved from brand context, an OCL override, or a labeled default
      (derived from acos_target, else fixed fallback) — never blocks
[ ] Type 2 floors resolved (Step 1.5): min_t1_spend, min_expected_orders,
      each your set value or its labeled default (5; 1.0) — never blocks
[ ] anomaly_detection_settings row exists for SellerID (DHC-04 returns ≥1 row)
    *** HARD GATE: if absent, STOP. Cannot compute CI without the percentile cutoffs. ***
[ ] Data freshness ≤ 2 days for keywordtargetingmetric
    *** HARD GATE: if data older than 2 days, STOP and surface to user. ***
[ ] Prior-run sidecar loaded from ~/.mixshift/clients/<brand>/runs/mx-runaway-spend-check/
    (if absent: continue — no baseline yet; note in output header)
[ ] No active escalation conditions:
      - verdict regresses GREEN→RED without structural_events explanation → surface before delivering
```

Stop only if the brand has no accounts or a HARD GATE (data freshness / `anomaly_detection_settings` row) fails. Missing brand-context fields are expected — use the documented default, label it, and continue; never halt on a context field.

---

## Overview

Detects acute keyword spend anomalies in real time. Two exception-based checks:
1. **T-1 Spend or ACOS CI Breach** — a keyword's T-1 spend (or ACoS) moved against its own T-30 baseline further than the account's percentile cutoffs allow, judged across this account's keywords
2. **Zero T-1 Conversions with Material Spend** — keyword with significant T-30 history generated zero conversions on T-1, above both materiality floors (minimum T-1 spend, minimum expected orders)

This is the second step in the keyword bid management workflow (after daily health check, before keyword bid health review).

---

## Execution Steps

### Step 1 — Load brand context

Read the brand context directly from disk:

- Open `~/.mixshift/clients/<brand-slug>/context.yaml` (YAML — parse mechanically, never interpret prose)
- Open `~/.mixshift/clients/<brand-slug>/narrative.md` only for prose interpretation; **do not extract numbers from it**

If you want a schema-validated round-trip first, run:

```bash
mixshift brand validate <brand-slug> --json
```

Extract mechanically (do NOT infer from narrative prose):
- `accounts[*].seller_id`, `accounts[*].account_type`
- `management.attribution_window_days`
- `posture.stance`, `posture.multiplier`
- `structural_events[]` filtered to currently active
- `attribution_rule` — per-campaign-type window
- `paused_campaigns` — exclude flagged keywords inside these

The pullback threshold (`pullback_threshold_pct`) and `acos_target` come from the calibration card in Step 1.5, not here.

**Brand context is optional — never fail closed on it.** Run on whatever context is present (the snapshot / `context.yaml`, with the Tier-2 Brand Brain as fallback: `mixshift brand brain status <brand-slug> --json`); the check sharpens as context accrues but never requires full brand setup. The only hard requirement is `accounts[].seller_id` + `account_type` (from `mixshift brand add`) — if both are absent, stop and say so. When a brand-context field is missing, use the documented default and label it in output rather than stopping: `management.acos_target_pct` → observational (flag absolute spend spikes only, not vs-target; "no ACoS target configured — set with `mixshift brand config <brand-slug>`"); `posture.stance` → `scale`; the pullback threshold → resolved in Step 1.5 (your set value, else derived from `acos_target`, else a fixed fallback — labeled). (This is separate from the `anomaly_detection_settings` data gate below, which still stops the run — that is warehouse data, not brand context.) Load the non-threshold fields in one call via `mixshift brand context resolve <brand-slug> --json` — each carries `{value, source, fetched_at}` (`source: context` = ✓ confirmed, `brain` = ⊙ pre-filled; `null` = use the default above).

### Step 1.5 — Confirm calibration

Get this run's knobs (and let the user sharpen them) via the confirm card:

```bash
mixshift skill config mx-runaway-spend-check --brand <brand-slug> --json
```

The show command above returns `confirmation.fields[]`, one entry per manifest field (find yours by `field.id`). Its `effective_value` is the calibration layer's internal [0,1] fraction, useful only for the confirm card display, not the shape this skill consumes. After the user confirms or edits below, resolve the working values from `effective_config` in that `--apply` response instead: percent fields come back denormalized to whole numbers there (e.g. `22` = 22%), matching every formula in this skill. `pullback_threshold_pct` (the runaway bid-cut ceiling) and `acos_target` (reference ACoS, an optional override of the brand target) resolve this way. Each is seeded from brand context where set, else absent.

Show the user the card — it lists every field with its source, and on a brand's FIRST run it leads with a `capture_note` nudging the top unset fields. They can:
- **confirm / defer** → run on the shown values: `mixshift skill config mx-runaway-spend-check --brand <brand-slug> --apply '{"action":"confirm"}' --json`
- **edit** → e.g. `... --apply '{"action":"edit","edits":{"pullback_threshold_pct":"50"},"save":true}' --json`. A shared field (`acos_target`) is proposed for brand-wide promotion (recorded for review); the pullback threshold persists to this skill.

**Resolve the working thresholds (whole-number percents) from `effective_config` (the `--apply` response):**
- `pullback_threshold_pct`: if present, use it; else `acos_target × 1.5`; else (no target) `45` (45%). Label any default "default, set to sharpen".
- `acos_target`: if absent, run observational (report ACoS as-is, do not flag vs target) per Step 1. If the card's `acos_target` came from the brand context (`source: seed`) and the brand context says `acos_target_source: default`, it is only the bootstrap placeholder: say the target is a placeholder, not the brand's own number, ask the user to confirm or edit it before judging against it, and record their answer with `mixshift brand config <brand-slug> --apply '{"action":"edit","edits":{"acos_target_pct":N}}'` (that marks it confirmed for every skill). Until they answer, treat it as absent (so the pullback threshold takes the fixed fallback). A value saved on this card (`source: stored`) is the user's own, never a placeholder.
- `min_t1_spend` (Type 2 floor, account currency): if present, use it; else `5`. Label the default "default, set to sharpen".
- `min_expected_orders` (Type 2 floor, orders): if present, use it; else `1.0`. Label the default "default, set to sharpen".

Both floors are plain numbers in `effective_config` (not percents). The card returns each with `source: default` until the user sets it; edit them like any other field, e.g. `--apply '{"action":"edit","edits":{"min_t1_spend":"10"},"save":true}'`.

**Product-level ACoS targets.** When the `--apply` response also carries `product_acos_targets` (only when the brand set per-ASIN or per-SKU targets in Brand Context; `mixshift brand context resolve <brand-slug> --json` shows the same map), judge each keyword against its own product's target: `by_asin[ASIN]`, else `by_sku[SKU]`, else `acos_target`. Every value is a whole-number percent, like `acos_target`. A keyword's products are the brand's ASINs or SKUs advertised in its ad group, where this skill's data names them. If every product on the keyword lands on the same target, use it. If they differ (a mixed campaign or ad group), or the data does not name the keyword's products, use `acos_target` and mark that keyword "brand target used" with the reason; do not split its spend and sales between products. Where `pullback_threshold_pct` is derived from the target (the brand did not set it), derive it from the keyword's own target (target × 1.5); a threshold the brand set stays as set. Label each flag with the target it used (for example "25%, ASIN target" or "20%, brand target"). A product target is the brand's own number even when `acos_target` is absent or only a placeholder, so judge those products against it and run the rest as `acos_target` says above. Name any entries in `product_acos_targets.skipped` once in the Bottom Line: they could not be read, so those products used the brand target. When `product_acos_targets` is absent, run on `acos_target` exactly as described above.

Never block on this step — confirm-as-is is always available.

### Step 2 — Run prefetch

Pull T-1 keyword performance + T-30 baseline + CI thresholds in one batch:

```bash
mixshift prefetch --brand <brand-slug> --skill mx-runaway-spend-check
```

This executes the SQL declared in `skill.manifest.yaml`:
- **RSC-01** — keyword-level T-1 + T-30 metrics joined with campaign state
- **DHC-04** — account-level CI thresholds from `anomaly_detection_settings`

The runner writes:
- `~/.mixshift/clients/<brand>/runs/mx-runaway-spend-check/<date>/data.json` (machine-readable, all rows)
- `~/.mixshift/clients/<brand>/runs/mx-runaway-spend-check/<date>/data.md` (capped markdown summary, ≤ 48 KB)

Read `data.md` for inline analysis. Load the full `data.json` only if you need rows that didn't fit in the markdown cap.

If any query fails, the prefetch exits with code 2 and prints the failing query IDs + friendly errors. Surface the failure and stop.

### Step 3 — Compute Confidence Intervals

**What DHC-04 holds.** `anomaly_detection_settings` returns ONE row per metric for the whole account (`Sales`, `Units`, `Spend`, `AdSale`, `ACOS`, `TACOS`). Its `UpperSensitivityLimit` and `LowerSensitivityLimit` are percentile LEVELS (for example `97.50` and `2.50`), not dollar or ACoS bounds, and nothing in the warehouse holds a per-keyword spend or ACoS band. So Type 1 does not compare a keyword's dollars or ACoS with these numbers directly. It uses them as they are: the percentile levels at which this account's own keywords, compared with their own T-30 baselines, are cut off on T-1.

From DHC-04 take the `Spend` row and the `ACOS` row. Use their limits as given (do not change the levels). If the row for the SellerID is missing, **HARD GATE — STOP** (preflight should already have caught this). If only one of the two rows is present, run the Type 1 leg it covers and say in the header which leg was skipped.

Then build the two bands from RSC-01's rows (one row per keyword):

```
spend_ratio = spend_t1 / spend_t30_daily_avg        (every row; RSC-01 keeps only rows with T-30 spend > 0)
acos_ratio  = acos_t1  / acos_t30                   (only rows with adsales_t1 > 0 AND adsales_t30 > 0)

Upper_spend_ratio = PERCENTILE(all spend_ratio, Spend.UpperSensitivityLimit / 100)
Lower_spend_ratio = PERCENTILE(all spend_ratio, Spend.LowerSensitivityLimit / 100)
Upper_acos_ratio  = PERCENTILE(all acos_ratio,  ACOS.UpperSensitivityLimit  / 100)
```

Use linear interpolation between ranks when no value sits exactly on the percentile (the same method as mx-daily-health-check). A percentile over fewer than 20 keywords is not meaningful: if fewer than 20 rows enter a ratio, skip that Type 1 leg and say so in the header ("Type 1 spend leg skipped: 12 keywords, need 20"). Report the levels and the resulting bands in the header as the CI sensitivity (for example "Spend P97.5 = 3.4x T-30 daily average").

### Step 4 — Identify Anomalies

**Type 1: T-1 CI Breach** (account percentile cutoffs applied across keywords; see Step 3)
```
Flag if: (spend_ratio > Upper_spend_ratio AND spend_t1            >= min_t1_spend)   → "Spend spike"
      OR (spend_ratio < Lower_spend_ratio AND spend_t30_daily_avg >= min_t1_spend)   → "Spend drop"
      OR (acos_ratio  > Upper_acos_ratio  AND spend_t1            >= min_t1_spend)   → "ACOS breach"
```

The `min_t1_spend` guard keeps a keyword that went from cents to a dollar off the list: its ratio is large, its money is not. A spend drop is judged on the baseline it fell from, so it uses `spend_t30_daily_avg`. A "Spend drop" row has Excess Spend 0 and Action "Monitor" (lost delivery, not runaway spend).

**Type 2: Zero Conversions with Material History**
```
expected_orders_t1 = clicks_t1 × (conversions_t30 / clicks_t30)      (0 when clicks_t30 = 0)

Flag if: conversions_t30 >= 1
     AND conversions_t1  = 0
     AND spend_t1 > (spend_t30_daily_avg × 1.5)
     AND spend_t1 >= min_t1_spend                    (floor 1: minimum T-1 spend, default 5)
     AND expected_orders_t1 >= min_expected_orders   (floor 2: minimum expected orders, default 1.0)
```

Both floors must pass; neither replaces the other. Floor 1 drops keywords whose spend is too small to act on. Floor 2 drops keywords for which a zero-order day is normal: a keyword whose T-1 clicks, at its own T-30 conversion rate, would be expected to bring in fewer than `min_expected_orders` orders has not shown an anomaly by bringing in none. `conversions_t30` and `clicks_t30` are the T-30 window as RSC-01 returns it (it ends on T-1).

Count the keywords that met the first three Type 2 conditions but failed a floor, and give that count in one line under the table ("51 zero-conversion keywords under the floors (spend under 5 or under 1.0 expected order) not listed"). Do not list them.

### Step 4b — Intraday budget usage check (optional, live)

Run this only when the user is asking about TODAY (intraday) or wants to know
whether a T-1 flag is still burning right now. The warehouse data this skill
reads is T-1, so for same-day pacing you can pull live budget consumption from
the Ads API. Skip it for a routine T-1 retrospective.

1. Resolve the account's legacy seller id (the per-marketplace record id,
   same ids as `mixshift amazon merchants`). This is the `--legacy-seller-id`
   the call needs.
2. Collect the Amazon `campaignId` values for the campaigns behind the flagged
   keywords. Write them to a JSON body file, max 100 ids per call:
   `{ "campaignIds": ["...", "..."] }`. Split into multiple files if more than
   100 campaigns are flagged.
3. Call the budget-usage surface (a read; nothing is mutated):
   `mixshift ads call sp.budget_usage --legacy-seller-id <id> --body-file ids.json --json`
4. Read `budgetUsagePercent` and `usageUpdatedTimestamp` per campaign. A
   campaign already at or above 80 percent before midday (local account time)
   strengthens a RED verdict: the budget is on track to exhaust early and the
   spike is live, not a settled T-1 artifact. Note the percent and the
   timestamp next to the affected rows.

If the call returns `ads_not_configured`, `throttled`, or any other failure,
skip the step, note that live budget usage was unavailable, and proceed on the
T-1 warehouse signal alone. This check never blocks or gates the daily run. For
the general Ads API surface (other live reads, recommendations), see
mx-amazon-ads.

### Step 5 — Apply Structural Events

Cross-reference active `structural_events[]` from context:
- Active price tests → ACOS elevated (downgrade severity)
- Recent bid changes → attribution settling (note, don't flag aggressively)
- Active promotions → spend spikes planned (downgrade)
- Stockouts → conversions suppressed (downgrade Type 2 only)

### Step 6 — Compute Excess Spend

```
Excess_Spend = spend_t1                    (if zero-conversions flag)
             | (spend_t1 - recoverable)    (if CI-breach flag with some sales)
```

**Proportionality heuristic:** Compare flagged keywords' share of total account T-1 spend:
- < 5% of account spend = localized issue
- 25%+ of account spend = systemic issue, investigate structure

### Step 7 — Compose Output

| Keyword | Campaign | T-1 Spend | T-1 ACOS | T-30 ACOS | Flag Type | Excess Spend | Action |
|---------|----------|-----------|----------|-----------|-----------|--------------|--------|
| [kw] | [camp] | $XX | XX% | XX% | ACOS breach | $XX | Pause |

Sort by `Excess Spend DESC`. Limit to top 20 — the long tail gets summarized in the bottom-line count.

### Step 8 — Write Bottom Line

Three elements:
1. **Count and total excess spend** — "3 keywords flagged. $127 in excess spend detected."
2. **Proportionality** — "Represents 12% of account T-1 spend — localized issue."
3. **Recommendation** — "Recommend pausing all three and investigating the Campaign Type structure."

### Step 9 — Self-Review

- [ ] Two anomaly types checked (CI breach AND zero conversions)
- [ ] Type 1 percentile levels from `anomaly_detection_settings` (not hardcoded), applied across this account's keyword ratios (Step 3), never compared with a keyword's dollars or ACoS directly
- [ ] Pullback threshold / acos_target from the calibration card (Step 1.5); any derived/fallback default labeled
- [ ] Material history filter applied to zero-conversion flag
- [ ] Both Type 2 floors applied (`min_t1_spend` AND `min_expected_orders`), their values (and "default" where defaulted) stated in the header, and the count of keywords under the floors given
- [ ] Structural events cross-referenced
- [ ] Paused campaigns excluded
- [ ] Excess Spend computed per keyword
- [ ] Proportionality heuristic applied
- [ ] No em dashes in output
- [ ] Bottom Line includes keyword count, excess spend, proportion
- [ ] Recommendations actionable (Pause, Bid Cut, Monitor)

### Step 10 — Emit Run Sidecar

After delivery, write a structured JSON sidecar capturing this run's inputs and headline outputs. The sidecar is the input to the (future) cross-run drift comparator.

Compose the sidecar input JSON (write to a temp file, then call the harness):

```jsonc
// /tmp/rsc-sidecar-input.json
{
  "skill": "mx-runaway-spend-check",
  "skill_version": "0.3.2",
  "brand_slug": "<brand-slug>",
  "run_kind": "per_account",
  "data_date": "YYYY-MM-DD",     // T-1 date (yesterday)
  "verdict": "GREEN|YELLOW|RED|OBSERVATIONAL",
  "context_snapshot": {
    "account_type": "SC|VC",
    "seller_id": 0,
    "primary_metric": "ACOS|TACOS",
    "acos_target_pct": 0,                    // acos_target resolved in Step 1.5 (whole %), else null if observational
    "attribution_window_days": 0,
    "posture_stance": "scale|efficiency|defend|clear_bleed",
    "posture_multiplier": 0,
    "bid_health_pullback_threshold_pct": 0,  // pullback_threshold_pct resolved in Step 1.5 (whole %; your set value, else derived/fallback)
    "min_t1_spend": 0,                       // Type 2 floor 1 resolved in Step 1.5 (account currency; default 5)
    "min_expected_orders": 0                 // Type 2 floor 2 resolved in Step 1.5 (orders; default 1.0)
  },
  "headline_metrics": {
    "runaway_count": 0,
    "runaway_total_spend": 0,
    "runaway_pct_of_account_spend": 0,
    "top_offender_spend": 0,
    "top_offender_acos": 0,
    "zero_conv_flagged_count": 0,
    "ci_breach_flagged_count": 0,
    "excess_spend_total": 0
  },
  "sql_calls": [
    {"id": "RSC-01", "params": {"seller_id": 0, "yesterday": "YYYY-MM-DD", "lookback_days": 30}},
    {"id": "DHC-04", "params": {"seller_id": 0}}
  ],
  "artifacts": {
    "report_html_path": "<path-to-rendered-report-or-data.md>"
  },
  "structural_events_active": []   // list of event IDs that influenced interpretation
}
```

Then write it:

```bash
mixshift sidecar write --input-file /tmp/rsc-sidecar-input.json
```

**Verdict rule:**
- `GREEN` — no runaway keywords found
- `YELLOW` — runaway found but small (under spend floor / localized, e.g. <5% of account spend)
- `RED` — runaway found above floor; bid cuts or pauses recommended

The sidecar lives at `~/.mixshift/clients/<brand>/runs/mx-runaway-spend-check/<data-date>-<run-id>.json`. Compare it with the most recent prior sidecar when reviewing config, query-inventory, metric, or verdict drift.

---

## Key Constraints

- **T-30 baseline always** — never compare single days to other single days
- **Material history check required** — zero conversions on low-spend keywords are noise
- **Type 2 floors, both required** — a zero-conversion keyword is flagged only if its T-1 spend is at least `min_t1_spend` (default 5 in the account's currency) AND its expected orders (T-1 clicks × T-30 conversion rate) are at least `min_expected_orders` (default 1.0). Defaults are labeled in output; the calibration card sets either one
- **Structural events checked first** — context can downgrade severity
- **Paused campaigns excluded** — bid actions have no effect
- **CI bounds from settings** — never hardcode percentiles. DHC-04's limits are account-level percentile levels (e.g. 97.5 / 2.5), one row per metric, not per-keyword bands: Type 1 applies them across this account's keyword spend and ACoS ratios (Step 3), with `min_t1_spend` as its spend guard and at least 20 keywords per band
- **Proportionality matters** — 2% of spend is noise; 25% is systemic

## Output Format

1. Header (account name, run date, T-1 date, CI sensitivity: percentile levels and the resulting ratio bands, Type 2 floors with "default" where defaulted)
2. Flagged keywords table (sorted by excess spend, top 20)
3. Summary metrics and proportionality check
4. Bottom Line with keyword count and recommendation
5. Areas to Monitor (if applicable)

## Telemetry (required)

At the START of this skill, run:

```bash
mixshift telemetry emit skill.invoked --skill mx-runaway-spend-check
# If natural-language trigger matched (NOT a /slash command), also run:
mixshift telemetry emit skill.trigger_phrase_matched --skill mx-runaway-spend-check --trigger-phrase "<the user's exact phrase>"
```

At the END of this skill, run:

```bash
mixshift telemetry emit skill.completed --skill mx-runaway-spend-check --outcome <ok|failed|deferred|skipped>
```

Outcomes: `ok` (skill ran cleanly), `failed` (CLI errored or prereq missing), `deferred` (paused waiting for user input that didn't come back), `skipped` (user opted out or prereq guard fired).
