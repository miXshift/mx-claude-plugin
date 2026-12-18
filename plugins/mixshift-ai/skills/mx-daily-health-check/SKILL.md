---
name: mx-daily-health-check
description: >
  This skill should be used when the user asks to "run daily health check",
  "check account status", "how is the account", or needs comprehensive daily
  exception-based analysis of advertising account performance across campaign
  types, objectives, and item groups. Uses percentile-based confidence intervals
  to detect spend and ACOS anomalies requiring management attention.
metadata:
  version: "0.3.2"
  author: "MixShift"
  ported-from: "upstream/daily-advertising-performance-health-check"
---

# Daily Advertising Performance Health Check

> Invocation note: run `mixshift` commands via the Bash tool. The command is normally on PATH, registered by the plugin session hook. If `mixshift` is not found, run the same arguments through `node "$MIXSHIFT_CLI"`. If that variable is also unset (normal in Cowork, which does not run the session hook), scan for the bundled CLI with `find / -maxdepth 9 -type f -path '*/harness/dist/cli.js' 2>/dev/null`. **If that returns more than one path, take the highest version, not the first line.** A machine keeps every version it has ever installed. Skip any path under a `.trash` folder, and read each remaining copy's version from `.claude-plugin/plugin.json` in its plugin folder (the path minus `/harness/dist/cli.js`), not from the path text and not by running it: many paths carry no version, and text order is not version order (as text, `0.8.10` sorts before both `0.8.9` and `0.9.0`). Set `MIXSHIFT_CLI` to the path you picked, then run every command as `node "$MIXSHIFT_CLI" <args>`. If both `mixshift` and `$MIXSHIFT_CLI` come back empty that does NOT mean the plugin is missing. Its CLI ships inside the plugin directory (an ID-named folder that a PATH or npm check will not reveal), which the scan locates. Say the CLI could not be found only after the scan has run to the end and printed no path; a scan that timed out or was stopped has not finished, so run it again before concluding anything. A `not_authenticated` error, or "No credentials found", means the CLI ran and the user is not signed in (normal in every fresh Cowork sandbox): that is a sign-in, so use the `mx-auth-login` skill (Path A, device-init), and never report the plugin, its CLI or the connector as not installed. **In a resumed conversation, resolve the CLI again this way; never reuse an absolute `cli.js` path from earlier turns.** The plugin may have updated since, and an old path keeps running the old version.


## Hard Rules

These rules supersede any other instruction. Violating them produces inconsistent output across runs.

- **Do NOT read the `references/` folder during execution.** Brand context comes exclusively from the context snapshot (or `context.yaml` fallback) and `narrative.md`.
- **Do NOT read SQL library files. Do NOT execute queries.** All query results are pre-computed before this skill runs.
- **Do NOT supplement with general Amazon or e-commerce knowledge**, industry benchmarks, or assumed platform dynamics not present in the data.
- **Do NOT echo full data tables or raw query output** in your model response. The HTML report is the deliverable.
- **Begin output immediately.** Do not restate these instructions, summarize what you are about to do, or ask clarifying questions.

### Voice rules (user-facing output)

These apply ONLY to what you say to the user. Internal procedure notes
below can still use the IDs.

- **Never use internal query IDs (`DHC-01`, `DHC-12`, `CS-16`, etc.) in
  chat output.** Translate to human language:
    - "DHC-12 returned 86 rows" → "yesterday's inventory snapshot flagged 86 SKUs"
    - "DHC-01 spend_t1 was $928" → "yesterday's spend was $928"
    - "DHC-04 thresholds" → "the brand's CI thresholds"
- **Never say "slug" to the user.** Use "brand", "brand ID", or just the
  brand name. Slugs are an internal addressing scheme.
- **When an internal data source is unreliable (returns suspicious values),
  say so plainly + flag what you're falling back to.** Don't pretend a
  bad signal is real. Example: "yesterday's inventory check returned
  zero stock for every SKU, which contradicts your own count — treating
  as unreliable for now and flagging to ops."
- **Lead with the recommendation, not the methodology.** R², percentile
  windows, CI bounds, statistical tests are footnotes for the curious,
  not the headline.

---

## Preflight — Risk Tier 3 (Required)

Run on whatever brand context exists; never fail closed on it. The ONLY hard requirement is that the brand has at least one account (`accounts[].seller_id` + `account_type`, from `mixshift brand add`) — `account_type` also selects the SC vs VC data path. Targets and knobs resolve from the calibration card (Step 1.5) or a labeled default; they never block a run. The DHC-04 (anomaly_detection_settings) check below is a separate DATA gate — warehouse data, not brand context — and still stops the run when thresholds are absent.

```
PREFLIGHT — mx-daily-health-check — <brand> — <date>
[ ] Brand resolves with accounts[*].seller_id + accounts[*].account_type
      (validate via `mixshift brand validate <brand>`, or read context.yaml directly;
       if both absent → stop; ask the user to run `mixshift brand add`)
[ ] Calibration confirmed (Step 0.5): acos_target, tacos_target, min_spend_to_flag,
      hero_skus, quiet_paused each resolved from brand context, an OCL override, or a
      labeled default — never blocks
[ ] Data artifact present: ~/.mixshift/clients/<brand>/runs/mx-daily-health-check/<date>/data.md (or data.json)
[ ] DHC-04 (anomaly_detection_settings) present in artifact with non-null thresholds
    *** HARD GATE: if absent or thresholds null, STOP. Cannot compute CI. ***
[ ] DHC-13 (completeness gate) read before any T-1 breach is asserted (Step 3b)
[ ] Prior-run sidecar loaded: ~/.mixshift/clients/<brand>/runs/mx-daily-health-check/<latest>.json
    (if absent: continue — no baseline yet; note in report header)
[ ] No active escalation conditions:
      - context stale > 7 days → surface warning, do not block
      - verdict regresses RED without structural_events explanation → surface before delivering
```

Stop only if the brand has no accounts (or the DHC-04 data gate fails). Missing brand-context fields are expected — use the documented default, label it, and continue; never halt.

---

## Overview

Run this skill to get a comprehensive daily exception-based analysis of advertising account performance. The output tells the account manager whether action is required or they can move on with their day. "No intervention required" is a valid, complete outcome.

## Prerequisites

Before executing, you need:

1. **Tier-3 brand context directory** at `~/.mixshift/clients/<brand-slug>/`:
   - `context.yaml` — mechanical truth (SellerIDs, account_type, ACOS/TACOS targets, capture-rate calibration, structural events, posture, campaign_structure, sub-brands, goals)
   - `narrative.md` — interpretive prose (positioning, management history, per-skill guidance)
   - `corpora/` — ASIN lists if needed
   - Schema source of truth: the Zod schema in the harness. Validate with `mixshift brand validate <brand-slug>` before any skill run.
2. **Access to MySQL database** with advertising metrics tables (campaignmetric, business_reports_dpst_date for SC; vendor_sales_manufacturing_asin for VC; anomaly_detection_settings; anomaly_detection_MV)
3. **Account configuration** drawn from `context.yaml` — never hardcode

Brand context is optional (see Step 0): run on whatever is present; only `account_type` (the SC/VC data-path selector, from `mixshift brand add`) is truly required. The `anomaly_detection_settings` data gate in Step 1 still applies.

## Execution Steps

### Step 0: Bootstrap (Run in Parallel)

Read these sources simultaneously:
1. This SKILL.md (you are reading now)
2. **`~/.mixshift/clients/<brand-slug>/context.yaml (validated via `mixshift brand validate <brand-slug>`)`** — compact context snapshot pre-extracted by the pre-fetch script. Contains only the fields this skill consumes: `seller_id`, `account_type`, `primary_metric`, `acos_target_pct`, `attribution_window_days`, `capture_rate_calibration`, `goals`, `structural_events`, `posture.stance`, `posture.multiplier`, `sub_brands`, `campaign_structure.naming_pattern`, `delivery.report_url`, `delivery.archive_dir`. If absent, fall back to reading `~/.mixshift/clients/<brand-slug>/context.yaml` directly and extracting those fields.
3. **`~/.mixshift/clients/<brand-slug>/runs/mx-daily-health-check/ (most recent <date>-<run-id>.json)`** — prior run sidecar (~65 lines). If present, use for drift context and prior verdict. If absent, skip — no baseline yet.
4. `~/.mixshift/clients/<brand-slug>/narrative.md` — for prose context only (interpretation rules, per-skill guidance). Do not extract numbers from this file.

**Brand context is optional — never fail closed on it.** Run on whatever is present in the snapshot / `context.yaml`, via `mixshift brand context resolve <brand-slug> --json` — one call returns each field's `{value, source, fetched_at}` (`source: context` = ✓ confirmed, `brain` = ⊙ pre-filled). The skill sharpens as context accrues but never requires full brand setup. The only truly required field is `account_type` (it selects the SC vs VC data path and comes from `mixshift brand add`); if it is genuinely absent, stop and say "run `mixshift brand add <brand-slug>`". Otherwise default-and-label rather than stopping:
- `acos_target` / `tacos_target` — resolved in Step 0.5 from the calibration card (your set value, else the brand context / Brain seed). If a target is absent there, run that metric observational (report it as-is, no vs-target flagging) labeled "no target configured". Never invent a target.
- `min_spend_to_flag`, `hero_skus`, `quiet_paused` — resolved in Step 0.5 (defaults: $5 floor, empty protect list, hide paused). Label any value running on its default.
- `primary_metric` missing → assume ACoS, label "(assumed; tell me if it's TACoS)".
- `posture.stance` missing → default `scale`.
- other fields (`capture_rate_calibration`, `goals`, `structural_events`, `sub_brands`, `campaign_structure`) missing → omit the dependent line and note it.

(The `anomaly_detection_settings` / DHC-04 threshold check in the preflight is a separate DATA gate — warehouse data, not brand context — and still stops the run when thresholds are absent.)

### Step 0.5 — Confirm calibration

Get this run's knobs (and let the user sharpen them) via the confirm card:

```bash
mixshift skill config mx-daily-health-check --brand <brand-slug> --json
```

The show command above returns `confirmation.fields[]`, one entry per manifest field (find yours by `field.id`). Its `effective_value` is the calibration layer's internal [0,1] fraction, useful only for the confirm card display, not the shape this skill consumes. After the user confirms or edits below, resolve the working values from `effective_config` in that `--apply` response instead: percent fields come back denormalized to whole numbers there (e.g. `22` = 22%), matching every formula in this skill. `acos_target` and `tacos_target` (the targets DHC flags against) resolve this way; `min_spend_to_flag` is int dollars, `hero_skus` is an ASIN list, `quiet_paused` is bool. Each is seeded from brand context where set, else absent (falls back to the documented default below).

Show the user the card — it lists every field with its source, and on a brand's FIRST run it leads with a `capture_note` nudging the top unset fields. They can:
- **confirm / defer** → run on the shown values: `mixshift skill config mx-daily-health-check --brand <brand-slug> --apply '{"action":"confirm"}' --json`
- **edit** → e.g. `... --apply '{"action":"edit","edits":{"min_spend_to_flag":"10"},"save":true}' --json`. A shared field (`acos_target`, `tacos_target`) is proposed for brand-wide promotion (recorded for review); the DHC-specific knobs (`min_spend_to_flag`, `hero_skus`, `quiet_paused`) persist to this skill.

**Resolve the working values from `effective_config` (the `--apply` response):**
- `acos_target`: a whole-number percent (e.g. `22` = 22%). If absent, run observational (report ACoS as-is, do not flag vs target) per Step 0. Label any default in the report. If the card's `acos_target` came from the brand context (`source: seed`) and the brand context says `acos_target_source: default`, it is only the bootstrap placeholder: say the target is a placeholder, not the brand's own number, ask the user to confirm or edit it before flagging against it, and record their answer with `mixshift brand config <brand-slug> --apply '{"action":"edit","edits":{"acos_target_pct":N}}'` (that marks it confirmed for every skill). Until they answer, treat it as absent. A value saved on this card (`source: stored`) is the user's own, never a placeholder.
- `tacos_target`: a whole-number percent. If absent, run observational (report TACoS as-is, do not flag vs target). Label any default.
- `min_spend_to_flag`: int dollars; if absent, default `5`. Campaigns spending less than this on the analysis day are suppressed from the exception list.
- `hero_skus`: ASIN list; if absent, default empty (no SKUs protected).
- `quiet_paused`: bool; if absent, default `true` (paused campaigns hidden from the exception list).

**Product-level ACoS targets.** When the `--apply` response also carries `product_acos_targets` (only when the brand set per-ASIN or per-SKU targets in Brand Context; `mixshift brand context resolve <brand-slug> --json` shows the same map), judge each campaign or product row against its own product's target: `by_asin[ASIN]`, else `by_sku[SKU]`, else `acos_target`. Every value is a whole-number percent, like `acos_target`. A campaign's products are the brand's ASINs or SKUs it advertises, where this skill's data names them; a row that carries its own ASIN is that product. If every product on the row lands on the same target, use it. If they differ (a mixed campaign), or the data does not name the row's products, use `acos_target` and mark that row "brand target used" with the reason; do not split its spend and sales between products. The account-level ACoS line stays judged against `acos_target`. Label each flag with the target it used (for example "25%, ASIN target" or "20%, brand target"). A product target is the brand's own number even when `acos_target` is absent or only a placeholder, so judge those products against it and run the rest as `acos_target` says above. Name any entries in `product_acos_targets.skipped` once in the report summary: they could not be read, so those products used the brand target. When `product_acos_targets` is absent, run on `acos_target` exactly as described above.

Never block on this step — confirm-as-is is always available.

### Step 1: Verify Data Completeness

**Timing:** Do not run before 8:00 AM in the account's local timezone. For PST-based cron: 6:30 AM PST covers most US time zones.

**History tier check:** Before running CI-based anomaly detection, verify you have:
- **< 7 days of data:** Do not run. Insufficient baseline.
- **7–13 days:** Observational report only. Suppress anomaly claims. Add banner: "Provisional — fewer than 14 days of history."
- **14–29 days:** Provisional CI with footnote noting baseline length.
- **30+ days:** Standard mode (preferred).

**Null handling rules:** Distinguish three states:
- **Real zero:** Query returned 0 (e.g., spend ran but no sales). Render `$0` or `0 orders`.
- **Null/unavailable:** Data not yet settled. Render `--` with a data lag note.
- **Query failed:** Infrastructure error. Stop the run; do not render partial output.

A missing row is not a real zero. When campaignmetric has fewer campaigns than usual for a day, DHC-01 and DHC-06 still return numbers, summed over the rows that did load, and an absent campaign adds `0.00`. Only the completeness gate (DHC-13, Step 3b) can tell that day apart from a real collapse, so every T-1 figure built from campaignmetric waits on it.

### Step 2: Load Account Configuration

Determine the account type from brand context:
- **Seller Central (SC):** Use `business_reports_dpst_date` for Total Sales and TACOS windows. SC has a 1-day data lag. On a label-scoped sub-brand, TACOS takes the brand's SKU-level sales instead (Step 5, "Sub-brand TACOS").
- **Vendor Central (VC):** Use `vendor_sales_manufacturing_asin` for Ordered Revenue. The VC lag varies (2 days is common, longer happens), so VC windows end at the latest loaded VC date, not at a fixed lag. DHC-03 finds that date and returns it as `vc_window_end`.

Do not mix sources or discover the path mid-run. If account type is missing, stop and update brand context first.

Full-Funnel and Review Requests campaigns load into `campaign` and `campaignmetric` for most agency accounts, refreshed daily, but not yet for every account (`CampaignType` `fullFunnel` and `reviewRequests`), at campaign level only: daily campaign metrics, with no ad group, keyword, target or search-term rows. Their history goes back to when these ad types first became available for the account (backfilled once; an account added after that backfill may start later), so earlier months have no rows for these types: say a month has no rows for them, not that their spend was zero, and do not guess why. Check each account separately before you rely on a total: `SELECT CampaignType, MIN(DateKey), MAX(DateKey), SUM(Cost) FROM campaignmetric WHERE SellerID = <seller id> AND CampaignType IN ('fullFunnel', 'reviewRequests') GROUP BY CampaignType`. Where the account has rows covering the period, a total summed from `campaignmetric` already includes them: do not create a unified report for these campaigns, and never add a unified-report figure to days the warehouse covers. If the account's earliest row is later than the start of a period you report or compare against, these campaign types have no rows before that day: say so, and say when a change between periods may partly come from them having rows in one period and not the other. If the account has no rows and you have reason to think it runs these campaigns (the user says so, or the ad console total is higher), say spend, ACOS and TACOS may read low, and only when the user asks for the full total, not on routine runs, get their spend from the unified reporting from Amazon (`reporting_v1.create_report`; see `mx-amazon-ads`) for the dates the warehouse does not cover, and say which of the two campaign types the report returned. Unified report slots are shared across everyone on MixShift, so run at most two at a time and reuse a report you already pulled.

### Step 3: Load Pre-Fetched Data

**Do NOT read SQL library files. Do NOT execute queries.** All query results are pre-computed before this skill runs.

Read the data artifact — **prefer the `.md` file** (pre-formatted markdown tables, no parsing overhead):
```
~/.mixshift/clients/<brand-slug>/runs/mx-daily-health-check/<run_date>/data.md
```
Fallback to `.data.json` only if the `.md` file is absent.

This file contains pre-executed results for all queries, keyed by query ID:
- `DHC-01` — Campaign-level metrics (T-1, T-7, T-30, MTD, TACOS window): `spend, adsales, orders, acos` across all time windows
- `DHC-02` — Total Sales / SC accounts (business_reports_dpst_date): `total_sales` for T-1, T-7, T-30, MTD windows
- `DHC-03` — Ordered Revenue / VC accounts (vendor_sales_manufacturing_asin): `ordered_rev_t1, ordered_rev_t7_total, ordered_rev_t30_total, ordered_rev_mtd`, the ad spend over the same days (`spend_t1_vc_window, spend_t7_vc_window, spend_t30_vc_window, spend_mtd_vc_window`), and `vc_window_end`, the latest loaded VC date every window ends on. MTD columns are null when no VC day of this month has loaded yet.
- `DHC-04` — Anomaly Detection Settings: `UpperSensitivityLimit, LowerSensitivityLimit` by SellerID
- `DHC-05` — T-30 Daily Actuals (anomaly_detection_MV): daily `spend, adsales, acos, total_sales, tacos` for CI computation
- `DHC-06` — Campaign Type Performance (T-1, T-7, T-30): `campaign_type, spend, adsales, acos`
- `DHC-07` — Objective Performance (T-1, T-7, T-30): `objective, spend, adsales, acos`. Campaigns without an Objective label roll up under an `(unclassified)` row, so this table always foots to account spend.
- `DHC-08` — Item Group Performance (T-1, T-7, T-30): `item_group, spend, adsales, acos`. Campaigns without an ItemGroup label roll up under an `(unclassified)` row, same as DHC-07.
- `DHC-09` — Brand Performance (conditional — present only when sub-brand segmentation is active): `brand_label, spend, adsales, acos`
- `DHC-10` — Data lag check (campaign-level vs. keyword-level spend comparison): `campaign_spend_t1, keyword_spend_t1`. Both sides read the same ingest, so parity here never shows the day is complete; that is DHC-13's job.
- `DHC-11` — Keyword-level spend comparison supplemental data
- `DHC-13` — Completeness gate, one row per CampaignType: `max_date` (latest loaded day), `campaigns_t1`, `campaigns_t2`, `campaigns_t3` (distinct campaigns reported on T-1, T-2 and T-3), `baseline_days`, `baseline_avg`, `baseline_min` (distinct campaigns per day over T-17 to T-4), and `short_t1`, `short_t2`, `short_t3` (1 = that day is short). Read in Step 3b before anything else.
- `DHC-12` — Inventory snapshot (latest per ASIN, FBA-only): ASINs at risk by SellableQuantity / DaysOfSupply / Alert. Note: as of 2026-05-21, the SQL was patched to filter to the latest snapshot per ASIN — earlier behavior returned all historical OOS rows mixed with current state, producing false stockout alarms. If this query still surfaces every active SKU as zero-quantity, log a data-quality flag (do not draw inventory conclusions).
- `LIB-PT-01` — Price test query (conditional — present only when `structural_events` includes an active price_test): one row per ASIN, `Title, ChildAsin, sales_prior, sales_test, units_prior, units_test` (plus `sessions_prior, sessions_test`, not used here) for tested vs. untested sub-lines
- `LIB-BRAND-SALES-01`: sub-brand sales at SKU grain (conditional: runs only on a label-scoped sub-brand whose `binding.retail_label.source` is `mws_items.Brand`; on any other brand it is listed as deferred, which is expected): one row per day, `brand_sales, brand_units, unmapped_sales, other_label_sales, sku_table_sales, account_sales_dpst_date, brand_ad_spend, brand_ad_sales`. Read it in Step 5, "Sub-brand TACOS".

All queries share the join key: `(SellerID, date)` at account level; dimensional queries use `(SellerID, CampaignName/Objective/ItemGroup, date)` as appropriate.

**If the artifact is missing:** Run prefetch now — do not stop and ask the user:
```bash
mixshift prefetch --brand <brand-slug> --skill mx-daily-health-check --date <YYYY-MM-DD>
```
Use brand-slug derived from the brand context path and today's date as run_date. Wait for completion, then read the artifact and continue.

**Critical:** If DHC-04 (Anomaly Detection Settings) is absent or thresholds are null, stop immediately. Log the error and do not proceed. You cannot compute CI without these thresholds.

### Step 3a: Join Pre-Fetched Query Results

Join pre-fetched query results on the shared key to produce one unified record per row. DHC-01 forms the base campaign-level record; DHC-04/DHC-05 provide CI thresholds and T-30 daily actuals; DHC-06/DHC-07/DHC-08/DHC-09 provide dimensional breakdowns. DHC-02 or DHC-03 (account type determines which) provides total sales for TACOS computation.

### Step 3b: Completeness Gate (DHC-13)

Run this before Step 4. It decides which T-1 figures exist at all.

An ingest gap does not arrive as a clean outage. It shows at the trailing edge and grows: a CampaignType reports 28 campaigns a day for weeks, then 25, then 23, then none. A check that only asks "is there any data" passes the first two short days, while every figure built on them already reads low. DHC-13 compares each day with the CampaignType's own trailing baseline instead.

**A CampaignType day is short** when DHC-13 says `short_t1` (or `short_t2`, `short_t3`) = 1:

```
short_tN = baseline_days = 14
           AND campaigns_tN < baseline_min
           AND campaigns_tN < 0.9 × baseline_avg
```

`baseline_*` covers T-17 to T-4, so the short days at the trailing edge do not pull the baseline down. A CampaignType without rows on all 14 baseline days (new, or running on some days only) is listed but never short. Use the flags DHC-13 returns; do not recompute them with other thresholds. Also compare `max_date` across CampaignTypes: a type whose `max_date` is before T-1 while another type has T-1 has not loaded T-1.

**When any CampaignType has `short_t1` = 1, T-1 is incomplete:**

1. **State it, by name and date.** Write one line per short type at the top of the report, before the summary table: `Data incomplete for <CampaignType> through <T-1 date>: <campaigns_t1> campaigns reported vs a usual <baseline_avg> (latest loaded day <max_date>).` When `short_t3` or `short_t2` is also 1, start the range at the first short day: `Data incomplete for <CampaignType> from <first short day> through <T-1 date>`. Use the plain campaign type name (Sponsored Products, Sponsored Brands, Sponsored Display) in chat and in the report.
2. **DHC-06: that type's T-1 is unavailable.** Render its T-1 Spend, T-1 Ad Sales and T-1 ACOS cells as `--` with the note "data incomplete", never `$0` or `0.00`. Complete types keep their numbers.
3. **DHC-01: account T-1 is unavailable.** Render T-1 Spend, T-1 Ad Sales and T-1 ACOS in the summary table as `--` with the note "data incomplete", never the sum of the rows that loaded. Do the same for the Objective, Item Group and Brand Total rows (DHC-07, DHC-08, DHC-09): their T-1 reads the same missing rows. Their per-row T-1 cells are `--` too, because a row cannot show which of its campaigns are missing.
4. **No T-1 spend, ACoS or TACoS breach is asserted that day.** Skip the Spend CI, ACOS CI and TACOS vs target checks of Step 6 for T-1, and say so in one line: "No spend, ACoS or TACoS call for <T-1 date>: the day's data is incomplete." Do not call a spend collapse, a spend underrun, an ACoS improvement or a TACoS move from it. DHC-11's budget-cap follow-up is not run for it either.
5. **TACoS T-1 reads an earlier day.** SC TACoS T-1 uses the T-2 day (`spend_t2`), so it is unavailable when any type has `short_t2` = 1, even if T-1 is complete. VC TACoS T-1 uses `vc_window_end`: unavailable when that date is a short day (T-1, T-2 or T-3) for any type. Render it `--` and assert no TACoS call either way.
6. **Windows that include a short day read low.** T-7, MTD and pacing include T-1 (and any short T-2 or T-3). Keep the numbers, mark each with "includes incomplete days through <T-1 date>", and do not flag pacing behind target from them.
7. **The verdict is `OBSERVATIONAL`, not GREEN, YELLOW or RED.** The Bottom Line status line becomes "Data incomplete for <CampaignType> through <date>; no verdict for <T-1 date>." The other four elements stay, written from the complete windows (T-30 and prior settled days), and the recommendation is to re-run once the day has loaded. If campaigns of that type were paused or archived on purpose, the gate clears by itself within three days, once the lower count reaches the baseline; say so in one sentence.

**When only `short_t2` or `short_t3` is 1** (T-1 complete): T-1 checks run as normal, and rule 6 applies to the windows. For an SC account rule 5 still applies to TACoS T-1.

**When DHC-13 failed:** it is a query like the others, so the Step 1 "Query failed" rule applies. Never assert a T-1 breach without it.

### Step 4: Compute Confidence Interval Bounds

From Batch D daily actuals:

1. Sort T-30 daily values for each metric (Spend, Ad Sales, ACOS, Sales, TACOS) in ascending order
2. Compute percentiles:
   - **Upper CI** = PERCENTILE(values, UpperSensitivityLimit / 100)  [e.g., 97.5th percentile]
   - **Lower CI** = PERCENTILE(values, LowerSensitivityLimit / 100)  [e.g., 2.5th percentile]
3. Use linear interpolation if no exact percentile match
4. Check for per-objective CI distributions in brand context (some accounts may have per-objective thresholds instead of account-level)

**Never hardcode CI thresholds.** Always read them dynamically from anomaly_detection_settings.

### Step 5: Compute All Metrics

**From Batch A (campaignmetric):**
- `spend_t1` = T-1 total spend
- `spend_t7_avg` = T-7 total spend / 7
- `spend_t30_avg` = T-30 total spend / 30
- `adsales_t1` = T-1 ad sales
- `acos_t1` = spend_t1 / adsales_t1 × 100
- `acos_t7` = spend_t7_total / adsales_t7_total × 100
- `acos_t30` = spend_t30_total / adsales_t30_total × 100
- `acos_mtd` = spend_mtd / adsales_mtd × 100

**From Batch B (Total Sales):**
- `total_sales_t1` = T-1 total sales (T-2 date for SC accounts; `vc_window_end` for VC)
- `total_sales_t7_avg` = T-7 total sales / 7 (or active days, see pacing rule below)
- `total_sales_t30_avg` = T-30 total sales / 30
- `total_sales_mtd` = MTD total sales

**TACOS (matched windows, both lagged to same date):**
- `tacos_t1` = spend_t2 / total_sales_t1 × 100  [both sides are T-2 date for SC]
- `tacos_t7` = spend_t7_window / total_sales_t7_window × 100
- `tacos_t30` = spend_t30_window / total_sales_t30_window × 100
- `tacos_mtd` = spend_mtd_window / total_sales_mtd_window × 100
- **SC:** spend from DHC-01's `spend_t2` / `*_tacos_window` columns, sales from DHC-02 (both end at T-2).
- **VC:** spend and revenue both from DHC-03, which ends every window at `vc_window_end`: `tacos_t1 = spend_t1_vc_window / ordered_rev_t1`, `tacos_t7 = spend_t7_vc_window / ordered_rev_t7_total`, `tacos_t30 = spend_t30_vc_window / ordered_rev_t30_total`, `tacos_mtd = spend_mtd_vc_window / ordered_rev_mtd`. Never divide DHC-01's `*_tacos_window` spend by VC revenue: those end at T-2 whatever the VC lag is, so the two sides would cover different days. If the MTD columns are null, MTD TACoS is `--`.

**Sub-brand TACOS (label-scoped brand).** A brand is label-scoped when its `context.yaml` has a `binding` block (the prefetch prints a "Sub-brand label lens" line, and it lists DHC-01 and DHC-02 as ACCOUNT-WIDE). DHC-02's `business_reports_dpst_date` has no brand column, so on such a brand it is the whole account's sales, never the brand's. Take TACOS from `LIB-BRAND-SALES-01` instead:
- **Sales:** `brand_sales` (`business_reports_dpst_sku` joined to each SKU's own `mws_items.Brand`, filtered to `binding.retail_label.value`), summed over the same days as the account windows: T-1 is the T-2 date, T-7 is T-8 through T-2, T-30 is T-31 through T-2, MTD is month start through T-2.
- **Spend:** `brand_ad_spend` over the same days (campaign spend where `campaign.Brand` is `binding.ads_label.value`). Never divide DHC-01's account spend by brand sales.
- **Grain:** say "SKU grain" next to the figure. Each SKU keeps its own label, so an ASIN whose SKUs carry different labels is split by SKU; an ASIN-grain figure (one label per ASIN, as in mx-data-explore Pattern 3c or the Report Max retail segment) can differ.
- **Coverage:** beside the TACOS line, give the T-30 `unmapped_sales` share of `sku_table_sales` (sales of SKUs with no brand label) and the gap between `sku_table_sales` and `account_sales_dpst_date` (within about 0.5% the two tables agree; a gap in the last few days is a reporting lag).
- **Label:** title the row "TACOS (sub-brand <label>, SKU-level sales)" and judge it against `tacos_target`.
- **Fall back to account-wide only with a stated reason.** Use the account TACOS above, title it "TACOS (ACCOUNT-WIDE, not <slug>)", do not judge it against the sub-brand's `tacos_target`, and give the reason in one line, when: the account is VC (this query is Seller Central only); `binding.retail_label` is missing or its source is not `mws_items.Brand`; `LIB-BRAND-SALES-01` is deferred or failed; `brand_ad_spend` is null (the binding has no `campaign.Brand` ads label); or `brand_sales` is 0 over T-30 while `sku_table_sales` is not (the label matches no SKU: check the spelling in Brand Context).
- The completeness gate (Step 3b) applies to `brand_ad_spend` the same way it applies to DHC-01.
- In the sidecar, `context_snapshot.tacos_scope` is `sub_brand_sku` when TACOS came from `LIB-BRAND-SALES-01`, `account_wide_fallback` when a label-scoped brand fell back, and `account` for an unbound brand; `headline_metrics.tacos_t30` is the figure the report showed.

**Pacing projection (universal rule for SC and VC):**
- `days_remaining` = (month_end_day - last_available_data_date_day) — NOT (month_end_day - run_date_day)
- Always project from the last date with actual data, not today's run date
- SC ends at T-2. VC ends at `vc_window_end` (DHC-03): use that as the last available data date for VC.
- `pacing_total_sales` = total_sales_mtd + (total_sales_t7_avg × days_remaining)
- `pacing_ad_sales` = adsales_mtd + (adsales_t7_avg × days_remaining)
- `pacing_spend` = spend_mtd + (spend_t7_avg × days_remaining)
- `pacing_acos` = pacing_spend / pacing_ad_sales × 100

**T-7 Active Days Correction (for lag accounts):**
- VC revenue windows from DHC-03 end at `vc_window_end`, so they hold loaded days only; still count active days, since a day can load with no revenue
- SC accounts with 1-day lag typically have 6 active days
- Do NOT divide T-7 sum by 7 automatically; count actual days with non-zero data
- `t7_avg = t7_total / active_days` (not `t7_total / 7`)
- Dividing by 7 on a lag account understates the daily rate by 14-28%

**VC-Specific: Adjusted ACOS (when attribution calibration exists in brand context):**
- When brand context documents an SP capture rate calibration, compute Adj. ACOS

**Selecting the capture rate (brand setup v2.3.1+):**
- **Preferred input** — `capture_rate_calibration.daily_settlement_curve.by_campaign_type.sponsoredProducts.settled_pct_at_1day` (decimal of 100). This is the per-campaign-type signal produced by brand setup v2.3.1; for example brand this is **82.7** (0.827 as a fraction). When present and non-null, use it as `capture_rate` instead of the legacy account-blended number.
- **Day-of-week refinement** — when the curve is present, look up `capture_rate_calibration.daily_settlement_curve.dow_offset_pts[<dow_of_t1_read>]` (e.g. `friday: 0.32` means Friday clicks settle 0.32 ACOS-pts slower than the weekly mean). Apply the offset additively to `improvement_pts_1_to_14` if you're computing the additive form (see below). Skip the DOW step if the offset map is absent or `stability_score == "low"` (the offsets aren't reliable enough to act on).
- **Fallback chain** — if the curve is absent or its SP row is null:
  1. Use legacy `capture_rate_calibration.capture_rate_pct / 100` (account-blended single number — example brand legacy: 80.93).
  2. If even that's absent, omit the Adj. ACOS row entirely with note "no calibration on file."
- **Surface the source** — render the table with a small footnote indicating which input was used (e.g. "calibration source: SP daily curve, settled 82.7% by Day 1, +Fri DOW offset"). AMs need to see whether a refined or blended number is in play.

**Computing Adj. ACOS:**
- **T-7 and T-1 windows:** fully open. Divide all ad sales by the selected `capture_rate`.
  - `adjusted_adsales_t1 = adsales_t1 / capture_rate`
  - `adj_acos_t1 = spend_t1 / adjusted_adsales_t1 × 100`
- **Equivalent additive form (preferred when the curve has `improvement_pts_1_to_14`):**
  - `effective_improvement_pts = improvement_pts_1_to_14 + dow_offset_pts[<dow>]` (DOW term defaults to 0 if curve absent or stability=low)
  - `adj_acos_t1 ≈ acos_t1 - effective_improvement_pts`
  - This form is more interpretable on the rendered table and matches the underlying math; either form is acceptable.
- **T-30 window:** split into settled (age >= 14 days) and open (age < 14 days)
  - Apply capture rate only to open-day ad sales
  - `adj_acos_t30 = spend_t30 / (settled_sales + open_sales / capture_rate) × 100`
- **MTD window:** similar split to T-30
- **Pacing:** forward days are fully open; apply capture rate
- Only compute Adj. ACOS if some calibration input exists; otherwise omit the row.

**Caveat on the per-CT curve:** the curve gives reliable numbers only for `sponsoredProducts` because SB and SD have insufficient 1-day attribution volume on most accounts. DHC operates at the account level; using the SP curve as the account-level capture_rate is a strict improvement for SP-dominant brands (example brand: SP is 91% of spend) but slightly under-corrects for the small SB/SD slice. For accounts with materially balanced SP/SB/SD mix, this is worth revisiting; for now, the SP curve is the canonical fresh-day input.

### Step 6: Detect Anomalies

**Completeness first:** run these checks only on T-1 figures the completeness gate (Step 3b) left available. When T-1 is incomplete, the Spend CI, ACOS CI and TACOS T-1 checks below are not run, and none of them is reported as breached or as clean.

**Exception-list floor:** Suppress any campaign whose T-1 spend is below `min_spend_to_flag` (from Step 0.5; default $5) from the YELLOW/RED exception list, even if its ACOS is high. A floor of 0 flags everything. This trims tiny campaigns from the action queue; it does not change account-level CI math.

**Spend CI Breach:**
- Flag if T-1 Spend > Upper CI (upper breach)
- Flag if T-1 Spend < Lower CI (lower breach)

**ACOS CI Breach:**
- Flag if T-1 ACOS > Upper CI

(CI bounds are read dynamically from anomaly_detection_settings — never from the calibration card. The `acos_target` / `tacos_target` from Step 0.5 are the vs-target reference for the summary table and dimensional narrative; if either is absent, report that metric as-is and do not flag it vs target.)

**TACOS vs. Target:**
- Flag if T-1 TACOS > `tacos_target` (from Step 0.5; if absent, run observational — do not flag vs target)
- Flag if T-1 TACOS within 3 percentage points of `tacos_target` (approaching)

**Pacing vs. Target:**
- Compute `pacing_gap_pct` = (pacing_total_sales - monthly_target) / monthly_target × 100
- Flag if gap < -8% (more than 8% behind pace)

### Step 7: Structural Event Check

Before making any intervention call, cross-reference brand context for:
- Active stockouts (inflated TACOS due to sales suppression)
- Active price tests (ACOS distorted by test period)
- Active promotional windows (spend spike expected)
- Recent bid or budget changes (check Account Actions Log)
- Confirmed data anomalies within the T-30 window

If a structural event explains a breach, keep the status flag but label it explicitly in narrative. A promo-driven spend breach during Easter sale is YELLOW, not RED, and must be named as such.

**Hero-SKU protection:** Any item in `hero_skus` (from Step 0.5; default empty) is excluded from RED/YELLOW recommendations to reduce bids or pause. It can still surface informationally with its metrics — protection downgrades the recommendation, it does not hide the row. With an empty list, standard rules apply to every SKU.

**Propose a stake for a manager-known cause (ask, never auto-write).** When an anomaly has a plausible cause an account manager would recognize (a promo that ran, a stockout, a price test, a creative refresh) but no structural event on record explains it, offer to record it on the brand timeline. Never write one silently; this is a labeled hypothesis, consistent with the Causal Integrity rules below, not an asserted cause.

- First check whether an OPEN stake already covers the window. If the anomaly matches one, corroborate it instead of adding a duplicate:

  ```bash
  mixshift timeline corroborate <event-id> --status corroborated --note "<what today's data shows>"
  ```
  `--status` is one of `unverified` | `corroborated` | `disputed` | `no_effect`; add `--end <ISO>` to close a range that has since cleared, or `--evidence '<json-object>'` to attach a metric snapshot. At least one of `--status` / `--end` / `--evidence` is required.

- If nothing on record explains it, propose (do not run until the user confirms) a SUGGESTED stake:

  ```bash
  mixshift timeline add --brand <brand-slug> \
    --kind structural.<what> --category <best-fit> \
    --source suggested \
    --interpretation "<the proposed cause>" \
    --ts <anomaly-date-ISO> [--end <ISO>] [--affects marketplace:US]
  ```
  `--source suggested` marks it as a proposal from analysis, not an owner-declared fact, so the manager can later corroborate or dispute it. `--category` is the typed enum (`promotional_window`, `stockout`, `price_test`, `launch`, `content_change`, `strategy_change`, `media_spike`, `platform_external`, and the recurring/`brand_migration`/`portfolio_decision` variants). `--interpretation` is required.

### Step 8: Compute Summary Table

Build the core summary table with these columns:

| Metric | T-1 | T-7 (avg) | T-30 (avg) | MTD | Pacing | Lower CI | Upper CI |
|--------|-----|-----------|-----------|-----|--------|----------|----------|
| Spend | $XXX | $XXX | $XXX | $X,XXX | $X,XXX | $XXX | $XXX |
| Ad Sales | $XXX | $XXX | $XXX | $X,XXX | $X,XXX | $XXX | $XXX |
| ACOS | XX.X% | XX.X% | XX.X% | XX.X% | XX.X% | XX.X% | XX.X% |
| Total Sales* | $XXX | $XXX | $XXX | $X,XXX | $X,XXX | $XXX | $XXX |
| TACOS* | XX.X% | XX.X%† | XX.X%† | XX.X%† | XX.X% | XX.X% | XX.X% |

**Formatting rules:**
- Spend, Ad Sales, Total Sales: no decimal places (whole dollars)
- ACOS, TACOS: one decimal place
- Pacing: use pre-computed value from anomaly_detection_settings when available; otherwise compute fresh
- Lower CI / Upper CI columns show thresholds from anomaly_detection_settings
- Footnote: "Total Sales & TACOS are offset by one day (T-2 for SC accounts) due to Seller Central reporting delay"
- TACOS T-7/T-30/MTD marked with † noting "calculated from matched spend/sales windows"
- A T-1 cell the completeness gate (Step 3b) made unavailable shows `--` with "data incomplete", never `$0` or `0.0%`

**VC accounts:** Include Ordered Revenue pacing row (substitute for Total Sales pacing). Include a separate "Reference-only TACOS pacing" line labeled explicitly as reference-only if applicable.

### Step 9: Dimensional Table Output

For each dimension (Campaign Type, Objective, Item Group; Brand if applicable), build a table with these columns grouped by time window:

**Column structure (locked schema, identical across all dimensional tables):**
| Dimension | T-1 Spend | T-1 Ad Sales | T-1 ACOS | T-7 Avg Spend | T-7 Avg Sales | T-7 ACOS | T-30 Avg Spend | T-30 Avg Sales | T-30 ACOS |
|-----------|-----------|--------------|----------|---------------|---------------|----------|-----------------|-----------------|-----------|
| [Name] | $ | $ | % | $ | $ | % | $ | $ | % |

**Grouped column headers:** Use distinct background colors for T-1 / T-7 Avg / T-30 Avg bands to visually separate time windows.

**Always include:** A Total row (sum of spend/sales, blended ACOS).

**Incomplete T-1 (Step 3b):** in the Campaign Type table, a type with `short_t1` = 1 shows `--` ("data incomplete") in its three T-1 cells; in every table the Total row's T-1 cells are `--` when any type is short, and the Objective, Item Group and Brand rows' T-1 cells are `--` too.

**Never include:** T-1 Orders column, Rate labels, or "vs CI" inline annotations. CI context belongs in narrative only.

**Paused-campaign visibility:** When `quiet_paused` is true (from Step 0.5; default true), omit paused campaigns from the exception / action listing — they cannot bleed spend. They remain in the dimensional aggregate rows and the Total (do not drop them from the rollup numbers). When `quiet_paused` is false, surface paused campaigns in the exception listing too (useful during a cleanup sprint or for stale-targeting / pending-review flags).

### Step 10: Write Narrative Sections

**Begin output immediately. Do not restate these instructions, summarize what you are about to do, or ask clarifying questions.**

#### Summary Table Narrative
Lead with account-level verdict and posture. Reference specific metric rows from the summary table when anomalies are present.

#### Data Lag Note (if campaign vs. keyword spend gap > 10%)
State both the campaign-level and keyword-level T-1 figures and confirm their parity or flag the gap. Parity does not mean the day is complete: both figures read the same ingest, so a day missing campaign rows can show matching low numbers on both sides. Never write that parity confirms the data when the completeness gate (Step 3b) found a short day.

#### Bottom Line (Five Required Elements)

Write in this exact structure (validated pattern):

1. **Status line:** "No intervention required" / "Intervention required" — one plain declarative sentence
2. **Posture sentence:** Account context without metric restatement — "running lean," "efficiency posture holding," etc.
3. **Total Sales pacing:** Month and quarter projections (if quarterly target exists in brand context), gap to target named in one sentence
   - **VC accounts:** Substitute "Ordered Revenue pacing" for "Total Sales pacing"
4. **TACOS pacing:** Month and quarter (if applicable), explicit call on inside/at/above target
   - **VC accounts:** Include a separate "Reference-only TACOS pacing to ~X% for the month" line if TACOS is not the primary metric
5. **Recommendation:** One directive sentence closing the Bottom Line (e.g., "Hold current posture. No bid or budget changes warranted today.")

Example structure:
```
No intervention required.
Account is running lean and intentional — efficiency posture is holding where it should.
Total Sales pacing to $26,400 for March, $71,200 for Q1, on track against the $72K target.
TACOS pacing to 32.1% for the month, 33.8% for the quarter, inside the 35% target.
Recommendation: Hold current posture. No bid or budget changes warranted today.
```

**VC accounts:** When no quarterly target exists in brand context, omit the quarterly projection sentence entirely. Monthly ACOS vs. target is sufficient.

#### Performance by Brand (Conditional)
Only include if brand context documents sub-brand segmentation. Use campaign-side brand labels for ad metrics. Follow the table with narrative connecting brand findings to account-level pacing or goal proximity.

#### Performance by Campaign Type
Table first, then narrative. Lead with plain-language verdict ("This type is clean" / "Weak performance here requires attention"). For chronic inefficiency (100%+ ACOS, zero conversions): surface an explicit recommendation ("Consider pause or restructure"), not just a description.

#### Performance by Objective
Same structure as Campaign Type. When per-objective CI distributions exist (stored in SQL-REFERENCE.md), use those thresholds instead of account-level CI.

An `(unclassified)` row means those campaigns carry no Objective label in the account. Treat it as unlabeled spend, not as a real objective: never invent an objective for it, never apply per-objective thresholds to it, and when it holds most of the spend, say plainly that objective-level analysis is limited because the account does not label campaign objectives.

**When most of the spend is unclassified, offer to fix it.** Most accounts never fill these columns in, so a single `(unclassified)` row holding ~all the spend is the normal case rather than a data problem. It is also fixable in about a minute, and the fix persists.

**Never offer this in an unattended run.** This health check is designed to run as a scheduled
task, where there is nobody to show buckets to and nobody to confirm them. If no user is present,
report the unclassified share as part of the normal output and stop there.

Offer it when the `(unclassified)` row holds **more than 30% of T-30 spend** — spend, never campaign count, because a real account has a long tail of dead campaigns and the money concentrates in a few dozen live ones. Do not offer more than once per run, and never interrupt the report to do it: finish the report, then raise it at the end.

How to do it when the user says yes:

1. Read the campaign names for the campaigns that actually spent, with their ids. **Skip any
   campaign that already carries a label in the account**: those are the operator's own
   classification, the report already groups them by it, and claiming them in a proposed
   bucket would both overstate what that bucket controls and leave a stale guess behind if
   the operator ever clears the label. Group them into the smallest set of buckets that explains the spend, using the names' own vocabulary rather than a house taxonomy — if the account says `NB` and `BRND`, the buckets are Non-Brand and Brand, not your preferred wording.
2. **Show the user the buckets before anything is saved**: each bucket, its campaign count, and its share of T-30 spend, plus anything you could not place. Ask them to rename, merge, split or reject. The scheme is what gets confirmed, not each campaign — nobody reviews hundreds of rows.
3. Save the confirmed result to `campaign_structure.derived_labels.<seller_id>.objective.buckets` in brand context (`item_group` for DHC-08), as bucket name to campaign ids, with `confirmed_at`. Brand context syncs server-side, so this holds for later runs and other machines.
4. Re-run the prefetch. DHC-07/08 will group by the confirmed buckets automatically.

Three rules that keep this honest:

- **A label the operator typed always wins.** Derived buckets only fill rows where the warehouse column is empty. Never propose overwriting a label someone entered.
- **Nothing is written back to Amazon or the warehouse.** This changes how the report groups, and nothing else.
- **Say which rows are derived, in EVERY report that uses them, not just the first.** Confirmed
  schemes persist and sync across machines, so later reports are read by people who were not
  there for the confirmation and have no way to tell an inferred bucket from an operator's own
  classification. The prefetch output marks it for you: a query section whose **Grouping** line
  says the labels are derived must carry one plain sentence in the narrative saying so.
- **Do not apply per-objective thresholds to a derived bucket.** The stored per-objective CI
  distributions were calibrated on operator-typed labels, so testing an inferred bucket against
  them reads a naming guess as a statistical baseline. Treat derived buckets the way the
  `(unclassified)` rule already treats unlabeled spend: describe them, do not threshold them,
  until an operator has confirmed the scheme is how they actually run the account.

New campaigns appear constantly and will show up unclassified in later runs; the same threshold catches them, so top the scheme up rather than rebuilding it.

#### Performance by Item Group
Same structure. An `(unclassified)` row follows the same rule as in the Objective table: unlabeled spend, not a real item group. When brand context documents a price test on any item group, add a sub-section within this table:

**Price Test Sub-Section:**
- Use same-day-count prior period comparison (e.g., 9 test days vs 9 prior days)
- Source: business_reports_dpst_sku (total ordered product sales, not ad sales alone)
- Segment by tested vs untested sub-line using ASIN-level ASP as classifier. From 2026-01-01 LIB-PT-01 can return ASINs with 0 units in both windows (traffic-only rows): drop them before the ASP classification
- Present as compact table: sub-line rows, Total row, Sales/Units/Change columns
- Narrative: (1) overall line revenue direction, (2) unit velocity on tested sub-line, (3) mix shift between tested/untested, (4) hedge on interpretation if < 14 days
- Do NOT use sessions or CVR here. ASIN-level sessions before 2026-01-01 exist only on days a SKU sold (survivorship bias), and from 2026-01-01 the traffic-only rows for the newest day or two have not landed yet, so a price-test window that touches either is not like for like

#### Areas to Monitor
3–4 bullets, one sentence each. Recap of callouts made above; no new analysis. This is a decision queue, not an analysis section. Format: name the thing, state the watch condition or action.

### Step 11: Compose HTML Output

Build a single HTML page with:
1. Report header (account name, run date, data date, CI sensitivity from settings), followed by any "Data incomplete for ..." lines from Step 3b
2. Summary table
3. Data lag note (if applicable)
4. Bottom Line
5. Performance by Brand (if applicable)
6. Performance by Campaign Type (with narrative)
7. Performance by Objective (with narrative)
8. Item Group Performance (with narrative; price test sub-section if applicable)
9. Areas to Monitor

Use consistent CSS styling with:
- System font stack
- Clear table styling with borders
- Grouped column headers with distinct background colors per time window
- No em dashes anywhere in output

### Step 12: Self-Review (Before Delivery)

Before delivering output:

- [ ] Every section follows the five-element Bottom Line structure (status, posture, sales pacing, TACOS pacing, recommendation)
- [ ] Summary table has all required columns (T-1, T-7, T-30, MTD, Pacing, Lower CI, Upper CI)
- [ ] All dimensional tables include Total row with blended ACOS
- [ ] No em dashes in any narrative
- [ ] T-7 Avg columns present in all dimensional tables
- [ ] Grouped column headers with distinct visual bands for T-1 / T-7 / T-30
- [ ] CI sensitivity level shown in header (never hardcoded; CI is dynamic, not from the calibration card)
- [ ] acos_target / tacos_target taken from the calibration card (Step 0.5); if either absent, that metric reported observational and any default labeled
- [ ] min_spend_to_flag floor (Step 0.5) applied to the exception list; quiet_paused (Step 0.5) governs paused-campaign visibility without dropping them from dimensional totals
- [ ] hero_skus (Step 0.5) protected from RED/YELLOW cut/pause recommendations, still shown informationally
- [ ] Causal statements verified against actual query data (no day-of-week assumptions, no attribution language)
- [ ] Structural events cross-referenced; if present, named in relevant sections
- [ ] VC accounts: Adj. ACOS row present with all five columns (T-1, T-7, T-30, MTD, Pacing)
- [ ] VC accounts: Ordered Revenue pacing computed (never `--`)
- [ ] VC accounts: Reference TACOS pacing line present in Bottom Line
- [ ] Label-scoped sub-brand: TACOS is brand_ad_spend / brand_sales from LIB-BRAND-SALES-01, titled with "SKU-level sales" and the grain, with the unmapped share and table gap; or titled ACCOUNT-WIDE with the reason, and not judged against the sub-brand's target
- [ ] Prior run format anchored (section count, narrative length, column format, naming consistency)
- [ ] Prior day trend comparisons use fresh DB queries on settled dates, not prior run HTML captures
- [ ] Data lag check completed (campaign vs. keyword spend difference noted)
- [ ] Completeness gate (Step 3b) read: every type with `short_t1` = 1 named with its date range; its DHC-06 T-1 cells and the account T-1 cells show `--`, never `$0` or `0.00`; no spend, ACoS or TACoS breach asserted for that day; verdict `OBSERVATIONAL`
- [ ] Anomaly with a manager-known cause: proposed a suggested stake or corroborated the matching open stake (Step 7); never auto-wrote one

### Step 13: Deliver Output

Compose the report as **markdown** (default) or HTML (if the user explicitly requests HTML).

Save the report to the brand's local reports directory using the Write tool:
```
~/.mixshift/clients/<brand-slug>/reports/<YYYY-MM-DD>/health-check.md
```
(or `.html` if HTML was requested.) If `context.yaml::delivery.reports_local_dir` is set, save there instead — honor that override.

Inspect the most recent prior sidecar under `~/.mixshift/clients/<brand-slug>/runs/mx-daily-health-check/` to spot config or verdict drift before delivering.

### Step 14: Emit Run Sidecar (canonical, drift-detection input)

After delivery, write a structured JSON sidecar capturing this run's inputs and headline outputs. Sidecars live at `~/.mixshift/clients/<brand-slug>/runs/mx-daily-health-check/<data-date>-<run-id>.json`. Schema source of truth: `plugins/mixshift-ai/shared/run-sidecar.schema.yaml`.

Compose the input JSON (write to a temp file, then invoke the harness). Pick DHC-02 for SC OR DHC-03 for VC in sql_calls — never both. DHC-09 (sub-brand) is conditional on `sub_brands` segmentation. LIB-PT-01 is conditional on an active price_test in `structural_events`:

```jsonc
// /tmp/dhc-sidecar-input.json
{
  "skill": "mx-daily-health-check",
  "skill_version": "0.3.2",
  "brand_slug": "<brand-slug>",
  "run_kind": "per_account",
  "data_date": "YYYY-MM-DD",   // T-1 (yesterday)
  "verdict": "GREEN|YELLOW|RED|OBSERVATIONAL",
  "history_tier": "provisional|tier-14|tier-30",
  "context_snapshot": {
    "account_type": "SC|VC",
    "seller_id": 0,
    "primary_metric": "ACOS|TACOS",
    "acos_target_pct": 20,
    "attribution_window_days": 14,
    "tacos_goal_pct": 5,
    "posture_stance": "scale|efficiency|defend|clear_bleed",
    "posture_multiplier": 0,
    "tacos_scope": "account|sub_brand_sku|account_wide_fallback"   // see Step 5 "Sub-brand TACOS"; account = unbound brand
  },
  "headline_metrics": {
    "spend_t1": 0,
    "spend_t7_avg": 0,
    "spend_t30_avg": 0,
    "adsales_t1": 0,
    "acos_t1": 0,
    "acos_t30": 0,
    "tacos_t30": 0,
    "pacing_total_sales": 0,
    "pacing_acos": 0,
    "pacing_gap_pct": 0,
    "upper_ci_spend": 0,
    "lower_ci_spend": 0,
    "incomplete_campaign_types_t1": 0   // DHC-13: count of types with short_t1 = 1
  },
  "sql_calls": [
    {"id": "DHC-01", "params": {"seller_id": 0, "yesterday": "YYYY-MM-DD", "month_start": "YYYY-MM-01"}},
    // Pick ONE: DHC-02 (SC) or DHC-03 (VC) -- never both
    {"id": "DHC-02", "params": {"seller_id": 0, "yesterday": "YYYY-MM-DD"}},
    {"id": "DHC-04", "params": {"seller_id": 0}},
    {"id": "DHC-05", "params": {"seller_id": 0, "lookback_days": 30}},
    {"id": "DHC-06", "params": {"seller_id": 0, "yesterday": "YYYY-MM-DD"}},
    {"id": "DHC-07", "params": {"seller_id": 0, "yesterday": "YYYY-MM-DD"}},
    {"id": "DHC-08", "params": {"seller_id": 0, "yesterday": "YYYY-MM-DD"}},
    {"id": "DHC-10", "params": {"seller_id": 0, "yesterday": "YYYY-MM-DD"}},
    {"id": "DHC-11", "params": {"seller_id": 0}},
    {"id": "DHC-12", "params": {"seller_id": 0}},
    {"id": "DHC-13", "params": {"seller_id": 0, "yesterday": "YYYY-MM-DD"}}
    // Optional: DHC-09 when sub_brands segmentation is active
    // Optional: LIB-PT-01 when structural_events includes an active price_test
    // Optional: LIB-BRAND-SALES-01 when it ran (label-scoped sub-brand)
  ],
  "artifacts": {
    "report_html_path": "<path-to-rendered-output>"
  }
}
```

Then write it:

```bash
mixshift sidecar write --input-file /tmp/dhc-sidecar-input.json
```

**Verdict rule:** `GREEN` = no intervention required. `YELLOW` = approaching threshold or structural-event-explained anomaly. `RED` = intervention required. `OBSERVATIONAL` = history tier <14 days, or T-1 data incomplete (Step 3b); no claims made.

**Incomplete T-1 in the sidecar:** `headline_metrics` takes numbers only, so leave out `spend_t1`, `adsales_t1` and `acos_t1` when Step 3b made them unavailable (never write `0` for them), and set `incomplete_campaign_types_t1` to the number of types with `short_t1` = 1 (`0` on a complete day).

Sidecars accumulate read-only for retrospective inspection. Compare the current file with the most recent prior run when drift context matters.

## Writing Rules

- **No em dashes** anywhere in output
- **MoM and YoY labels mandatory** on every delta in prose (e.g., "up 3% MoM", not just "up 3%")
- **One sentence per finding:** Combine number and judgment into one tight sentence
- **No hedging adverbs:** Cut "modestly," "somewhat," "currently," "largely"
- **TACOS direction:** Lower is better. Say "below target" or "ahead of goal" when numerically lower
- **Spend vs Volume:** Always "spend" not "volume"
- **Percentage points:** Always use "pts" (e.g., "3 pts above target")
- **No restatement:** Table handles numbers; narrative handles story and decision
- **Causal integrity:** Describe the data pattern; do not assert causes without supporting data

## Causal Integrity (Critical)

Never assert a causal explanation without data that directly supports it. This is IP integrity — MixShift's patent claims attribution via deterministic functional relationships, not probabilistic inference.

- ✅ Describe the data pattern: "ACOS rose 4pp vs T-30; spend was flat"
- ✅ Label hypotheses explicitly: "spend mix shifted toward Headline Search which carries higher ACOS — but campaign-level confirmation needed"
- ✅ State when causation is indeterminate: "cause not determinable from available data"
- ❌ Never assert without data: "Thursday volume pullback," "seasonal demand shift," "competitive pressure"

If you cannot point to specific query data supporting a causal claim, describe the pattern and stop.

## Key Constraints

- **Always read SellerID from brand context** — never hardcoded
- **Always read anomaly_detection_settings dynamically** — never hardcoded CI thresholds
- **SC vs VC branch is mandatory** — use correct data source for account type
- **T-7 active days correction required for lag accounts** — do not divide T-7 by 7
- **Pacing always projects from last available data date**, not run date
- **Price test analysis uses total sales** (organic + ad), not ad sales alone
- **No ASIN-level sessions or CVR**: before 2026-01-01 they cover selling days only (survivorship bias), and the newest day or two lack their traffic-only rows
- **Structural events checked before final verdict** — account context can downgrade severity

All SQL queries are pre-fetched before skill execution. Do not read the references/ folder during skill execution.

## Running this on a schedule (unattended)

If the user wants this health check on a schedule (a Cowork scheduled task, a
daily cron), a browser sign-in will NOT survive: scheduled sandboxes start
fresh with no session. Invoke the `mx-scheduled-task` skill to set the task up
end to end: it attaches a persistent anchor folder to the task, sets up an
admin-issued service credential inside it (via `mx-auth-service-setup`), and
generates task instructions that begin with `mixshift task preflight --brand
[slug]`, so every run re-finds the credential and re-pulls this brand's
context on its own.

## Telemetry (required)

At the START of this skill, run:

```bash
mixshift telemetry emit skill.invoked --skill mx-daily-health-check
# If natural-language trigger matched (NOT a /slash command), also run:
mixshift telemetry emit skill.trigger_phrase_matched --skill mx-daily-health-check --trigger-phrase "<the user's exact phrase>"
```

At the END of this skill, run:

```bash
mixshift telemetry emit skill.completed --skill mx-daily-health-check --outcome <ok|failed|deferred|skipped>
```

Outcomes: `ok` (skill ran cleanly), `failed` (CLI errored or prereq missing), `deferred` (paused waiting for user input that didn't come back), `skipped` (user opted out or prereq guard fired).
