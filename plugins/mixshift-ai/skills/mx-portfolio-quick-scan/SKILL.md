---
name: mx-portfolio-quick-scan
version: 1.1.6
description: >
  Multi-account daily triage. Produces one status card per account answering a single question:
  do I need to log into the platform today? GREEN / YELLOW / RED verdict per account based on
  CI anomalies, TACOS posture, and pacing proximity. No dimensional tables. No keyword data.
  Replaces on each run — this is a point-in-time snapshot.
  Triggers on: 'run portfolio scan', 'quick check all accounts', 'triage all accounts',
               'spring break check', 'multi-account check'.
author: Claude
last_updated: 2026-04-08
dependencies:
  - MySQL database (campaignmetric, business_reports, anomaly_detection_settings, anomaly_detection_MV)
  - portfolio account config file
  - brand context files for all accounts
sample_input: "Run portfolio quick scan"
sample_output: |
  ## Portfolio Quick Scan — 2026-03-24
  
  ### 🟢 example brand — No action required
  Spend $369 (CI: $187-$340 up), ACOS 88% (CI: 29-126%), TACOS 30.4% < 35% target
  March pacing $26,551 | Q1 $69,872 (-$128 vs $70K target)
  Easter sale Day 2 — spend spike expected, TACOS holding.
  
  ### 🟡 example brand — Watch: TACOS 2pts from ceiling
  Spend within CI, TACOS 48% vs 50% target, March pacing $XX
standalone: true
handoff_optional: true
changelog:
  - version: 1.1.6
    change: "Documentation currency: Full-Funnel and Review Requests now load for every agency account, refreshed daily."
  - version: 1.1.5
    change: "Documentation currency: Full-Funnel and Review Requests loading text now says most agency accounts, refreshed daily, not yet every one."
  - version: 1.1.4
    change: "Full-Funnel and Review Requests history goes back to when these ad types first became available for the account (an account added later may start later); a period before its first row has no rows for them, not zero spend. They are campaign level only."
  - version: 1.1.3
    change: "Spend, ACOS and TACOS answers use Full-Funnel and Review Requests spend from the warehouse where it is loaded, and say it may read low where it is not."
  - version: 1.1.2
    change: "Spend, ACOS and TACOS answers say that Full-Funnel and Review Requests campaigns are not in the warehouse and read low for accounts that run them."
  - version: 1.1.1
    change: "An ACoS target that is only the bootstrap placeholder (management.acos_target_source: default) counts as missing for the card's status and is labeled for the user to confirm."
  - version: 1.0.0
    change: "Initial skill — directive: multi-account triage, minimal footprint, point-in-time snapshot."
---

# Portfolio Quick Scan

> Invocation note: run `mixshift` commands via the Bash tool. The command is normally on PATH, registered by the plugin session hook. If `mixshift` is not found, run the same arguments through `node "$MIXSHIFT_CLI"`. If that variable is also unset (normal in Cowork, which does not run the session hook), scan for the bundled CLI with `find / -maxdepth 9 -type f -path '*/harness/dist/cli.js' 2>/dev/null`. **If that returns more than one path, take the highest version, not the first line.** A machine keeps every version it has ever installed. Skip any path under a `.trash` folder, and read each remaining copy's version from `.claude-plugin/plugin.json` in its plugin folder (the path minus `/harness/dist/cli.js`), not from the path text and not by running it: many paths carry no version, and text order is not version order (as text, `0.8.10` sorts before both `0.8.9` and `0.9.0`). Set `MIXSHIFT_CLI` to the path you picked, then run every command as `node "$MIXSHIFT_CLI" <args>`. If both `mixshift` and `$MIXSHIFT_CLI` come back empty that does NOT mean the plugin is missing. Its CLI ships inside the plugin directory (an ID-named folder that a PATH or npm check will not reveal), which the scan locates. Say the CLI could not be found only after the scan has run to the end and printed no path; a scan that timed out or was stopped has not finished, so run it again before concluding anything. A `not_authenticated` error, or "No credentials found", means the CLI ran and the user is not signed in (normal in every fresh Cowork sandbox): that is a sign-in, so use the `mx-auth-login` skill (Path A, device-init), and never report the plugin, its CLI or the connector as not installed. **In a resumed conversation, resolve the CLI again this way; never reuse an absolute `cli.js` path from earlier turns.** The plugin may have updated since, and an old path keeps running the old version.


Triage check across all configured accounts. One card per account, one verdict per card. The account manager reads the scan and knows whether to open the platform or go back to what they were doing.

---

## Execution Prerequisites

**Step 0a — Read this SKILL.md.** Already done.

**Step 0b — Load account config:** Read the portfolio account configuration.
Extract the account list. Each entry provides: slug, seller_id, account_type (SC/VC), display_name.

**Step 0c — Load Tier-3 brand context in parallel:**
For each account in the config, read `~/.mixshift/clients/<brand-slug>/context.yaml` (schema-validated via `mixshift brand validate <brand-slug>`). Extract per-account, mechanically:
- `accounts[].seller_id`, `accounts[].account_type`
- `management.primary_metric`, `management.acos_target_pct`, `management.acos_target_source`, `management.tacos_in_bottom_line`, `management.tacos_reference_line`
- `goals.monthly_revenue_target`, `goals.quarterly_revenue_target`, `goals.report_quarterly_pacing`
- `posture.stance`, `posture.multiplier`
- `structural_events[]` filtered to currently active (stockouts, price tests, promos — used to downgrade RED to YELLOW)
- `capture_rate_calibration` (VC accounts only — for Adj. ACOS card line)
- `delivery.reports_local_dir`

Also read `~/.mixshift/clients/<brand-slug>/narrative.md` for prose card-line guidance only. Do not extract numbers from this file.

**Brand context is optional — never fail closed on it (per account).** Render each account's card from whatever context is present (Tier-2 Brand Brain as fallback); cards sharpen as context accrues but never require full brand setup. The only hard requirement per account is `seller_id` + `account_type` (from `mixshift brand add`) — without those, that account's card shows "not bootstrapped — run `mixshift brand add <slug>`". When an account is missing targets/posture, render its card in observational mode and label it ("no ACoS target configured — set with `mixshift brand config <slug>`") instead of an error card. An ACoS target whose `management.acos_target_source` is `default` is a bootstrap placeholder, not the brand's own number: treat it as missing for the card's status and label it ("placeholder ACoS target, confirm it with `mixshift brand config <slug>`"). Other accounts continue regardless. Per account, load the brand-context fields in one call via `mixshift brand context resolve <slug> --json` — each carries `{value, source, fetched_at}` (`source: context` = ✓ confirmed, `brain` = ⊙ pre-filled; `null` = use the default).

---

## Data Source: per-account mx-daily-health-check sidecars

This skill is a **pure aggregator** of per-account `mx-daily-health-check` runs. It does not query the warehouse directly. The per-account skill (mx-daily-health-check) does the heavy lifting via `mixshift prefetch` + the skill model's classification; mx-portfolio-quick-scan reads the resulting sidecars and composes the cross-account view.

For each account in the portfolio config (today's data_date = T-1):

1. Look for the day's mx-daily-health-check sidecar at:
   ```
   ~/.mixshift/clients/<brand-slug>/runs/mx-daily-health-check/<data-date>-*.json
   ```
   - If multiple exist for the same date (reruns), use the most recent by file mtime.
2. **If a sidecar for today is missing or older than 24 hours**, trigger the per-account skill via:
   ```bash
   mixshift prefetch --brand <brand-slug> --skill mx-daily-health-check --date <YYYY-MM-DD>
   ```
   Then run the mx-daily-health-check skill model on that account to compose its sidecar. Only after the per-account sidecar is on disk should you read it from this skill.
3. **Trigger per-account runs in parallel** — fire all `mixshift prefetch` invocations simultaneously for accounts missing today's sidecar, rather than serializing.

The per-account DHC sidecar carries everything mx-portfolio-quick-scan needs: `verdict`, `headline_metrics` (spend_t1, acos_t1, tacos_t30, pacing_*), `context_snapshot` (account_type, posture, primary_metric), and `structural_events_active`.

---

## Core Logic (Per Account)

After data is collected, apply this logic to produce the status verdict:

### Step 1 — CI Breach Detection
Compute CI bounds from Batch D (same P97.5/P2.5 percentile method).

Flag:
- spend_breach_upper: T-1 Spend > CI upper
- spend_breach_lower: T-1 Spend < CI lower
- acos_breach_upper: T-1 ACOS > CI upper
- tacos_breach_upper: T-1 TACOS > CI upper

### Step 2 — TACOS Posture Check
- tacos_above_target: T-1 TACOS > account's TACOS goal
- tacos_approaching_target: T-1 TACOS within 3pts of goal
- tacos_margin_pts: goal - T-1 TACOS

**Sub-brand TACOS (label-scoped brand).** When an account's brand context has a `binding` block, it is a sub-brand inside a shared Seller Central account, and account-wide sales (`business_reports_dpst_date`) are not its sales. Take its TACOS from its own DHC sidecar, which computes it from `LIB-BRAND-SALES-01` (`business_reports_dpst_sku` joined to each SKU's own `mws_items.Brand`, SKU grain), and read `context_snapshot.tacos_scope`:
- `sub_brand_sku`: show the TACOS line as "TACOS (sub-brand, SKU-level sales)" and run the posture check above against the sub-brand's goal.
- `account_wide_fallback`, or the field is missing: show it as "TACOS (ACCOUNT-WIDE, not <slug>)", give the reason the DHC report states (or "the health check did not record a brand-level TACOS" when the field is missing), and do not set `tacos_above_target` or `tacos_approaching_target` for that account: the whole account's TACOS is not the sub-brand's.
Never compute a sub-brand's TACOS in this skill from account-wide sales. If a by-hand figure is needed, use `shared/sql-library/LIB-BRAND-SALES-01.sql` as mx-data-explore Pattern 3c describes.

Full-Funnel and Review Requests campaigns load into `campaign` and `campaignmetric` for every agency account, refreshed daily (`CampaignType` `fullFunnel` and `reviewRequests`), at campaign level only: daily campaign metrics, with no ad group, keyword, target or search-term rows. Their history goes back to when these ad types first became available for the account (backfilled once; an account added after that backfill may start later), so earlier months have no rows for these types: say a month has no rows for them, not that their spend was zero, and do not guess why. Check each account separately before you rely on a total: `SELECT CampaignType, MIN(DateKey), MAX(DateKey), SUM(Cost) FROM campaignmetric WHERE SellerID = <seller id> AND CampaignType IN ('fullFunnel', 'reviewRequests') GROUP BY CampaignType`. Where the account has rows covering the period, a total summed from `campaignmetric` already includes them: do not create a unified report for these campaigns, and never add a unified-report figure to days the warehouse covers. If the account's earliest row is later than the start of a period you report or compare against, these campaign types have no rows before that day: say so, and say when a change between periods may partly come from them having rows in one period and not the other. If the account has no rows and you have reason to think it runs these campaigns (the user says so, or the ad console total is higher), say spend, ACOS and TACOS may read low, and only when the user asks for the full total, not on routine runs, get their spend from the unified reporting from Amazon (`reporting_v1.create_report`; see `mx-amazon-ads`) for the dates the warehouse does not cover, and say which of the two campaign types the report returned. Unified report slots are shared across everyone on MixShift, so run at most two at a time and reuse a report you already pulled.

### Step 3 — Goal Reporting Mode (MANDATORY)

Every account is evaluated in one of three modes depending on data availability.

**Mode A — Active period (mid-month, 3+ current-period days in DB):**
Report MTD actuals vs goal + pacing projection. Standard verdict escalation applies.

**Mode B — Period close-out (day 1-2 of new period, fewer than 3 current-period days):**
Prior period is closed. Report prior period final results vs goals.
No MTD-based YELLOW/RED escalation — current period has no meaningful data yet.
T-1 CI check still runs.

**Mode C — Quarter close-out (quarterly account, quarter just closed, fewer than 3 days of new quarter):**
Report Q1 Final results vs quarterly sales and TACOS goals.
Report prior month (Final) as secondary section.
No Q2 MTD-based escalation.

**Mode determination logic:**
- Count days in current period with campaign data in DB
- Quarterly account + quarter just closed: Mode C
- Current period days < 3: Mode B
- Otherwise: Mode A

### Step 4 — Pacing Check
Compute: `month_pacing = total_sales_mtd + (total_sales_t7_avg × days_remaining)`

**T-7 daily avg — active days correction (mandatory):**
`total_sales_t7_avg = T-7_sum / active_days_in_window`

Active days = days in T-7 window with actual data. For VC accounts (2-day lag), T-7 window typically has 5-6 active days. Dividing by 7 understates the daily rate by 14-28%.

**Default:** Use T-7 with active-day correction for mid-to-late month runs. If MTD day count < 7, fall back to MTD daily avg.

Flag:
- pacing_gap_pct: (month_pacing - monthly_run_rate_target) / monthly_run_rate_target × 100
- pacing_below_target: pacing_gap_pct < -8%

### Step 5 — Verdict Logic

**VC ACCOUNTS (ACOS-managed):**
- **GREEN:** Adjusted T-1 ACOS < acos_goal AND MTD ACOS < acos_goal
- **YELLOW:** Adjusted T-1 ACOS within 3pts of acos_goal OR MTD ACOS approaching ceiling
- **RED:** Adjusted T-1 ACOS > acos_goal AND MTD ACOS > acos_goal (both breached)

Raw ACOS CI breach alone on VC = informational note only, not a status driver.

**SC ACCOUNTS (TACOS-managed):**
- **RED:** acos_breach_upper == true AND tacos_above_target == true
  Both signals required. ACOS breach alone is not intervention.

**Critical check before RED:** If an active structural event (Easter sale, stockout, Prime Day) is in brand context active_conditions, downgrade RED to YELLOW and name the event.

**YELLOW (any of these):**
- spend_breach_upper == true AND tacos_above_target == false (promo ramp / traffic event)
- tacos_approaching_target == true (within 3pts of ceiling)
- pacing_below_target == true (more than 8% behind pace)
- acos_breach_upper == true AND tacos_above_target == false (hot ACOS read but TACOS healthy)

**GREEN:** No RED or YELLOW conditions met.

### Step 6 — Structural Event Check
Before finalizing verdict, cross-reference brand context active_conditions for:
- Active stockouts (inflated TACOS due to sales suppression)
- Active price tests (ACOS distorted)
- Active promotional windows (spend spike expected)

If a structural event explains a breach: keep the status flag but add a context note. A promo-driven spend breach is YELLOW, not RED — label it explicitly.

### Step 7 — Watch Item Sentence
One sentence per account:
- RED: name the specific metric pair that triggered it and what action to take
- YELLOW: name the specific condition and whether to watch or act
- GREEN: "All metrics inside normal range." or "[Structural event] is the likely cause."

---

## Output Format

Single HTML page, replaces on each run (append mode — newest at top, prior runs below).

### Page Structure
```
H1: Portfolio Quick Scan — [date]
P meta: [account count] accounts | Run date: [date] | Data date: T-1 [date]

[One card per account, in config order]
```

### Account Card Structure

**Headline row rule:** First 1-2 rows of every card must be the primary goal metric vs. its target. T-1 CI rows come after.

```
H2: [🟢|🟡|🔴] [Brand Name] — [No action required | Watch: [condition] | Intervention: [condition]]

T1 [Goal metric label]    [value]    Target [goal] ([margin] pts [below|above])    [pacing or MTD context]
T1 Spend                  $[t1]      CI: $[lower]-$[upper]                         T-7 avg $[t7_avg]
T1 ACOS                   [t1]%      CI: [lower]%-[upper]%                         MTD [mtd]%
T1 TACOS                  [t1]%      Target: [goal]% ([margin]pts [below|above])    MTD [mtd]%

March pacing $[pacing] [vs target: $[target] ([gap])] | Q1 $[q1_pacing] vs $[q1_target]

[Watch item sentence — one line]
```

### No Narrative Sections
No dimensional tables. No "Performance by Objective" sections. If AM wants depth, they run the daily health check. This skill's job is triage, not analysis.

---

## Account Config File

Location: portfolio account configuration file.

```yaml
accounts:
  - slug: <brand-slug-1>
    seller_id: <integer-seller-id>
    account_type: SC
    display_name: <Brand 1 Display Name>

  - slug: <brand-slug-2>
    seller_id: <integer-seller-id>
    account_type: SC
    display_name: <Brand 2 Display Name>

  - slug: <brand-slug-3>
    seller_id: <integer-seller-id>
    account_type: VC
    display_name: <Brand 3 Display Name>
```

**Adding a new account:** Add an entry here. Ensure brand context file exists with at minimum: acos_target, tacos_goal, account_type. Skill will error-fail that account gracefully if missing — other accounts still run.

---

## No SQL of its own

Portfolio-quick-scan emits no library-SQL itself. All warehouse access happens via per-account `mixshift prefetch --brand <slug> --skill mx-daily-health-check`. Each account's sidecar is the canonical input.

If you find yourself wanting to query the warehouse directly inside mx-portfolio-quick-scan, that signal probably belongs in the mx-daily-health-check skill instead — adding it there keeps the per-account drill-down and the portfolio view in lockstep.

---

## Delivery

Compose the report as **markdown** (default) or HTML (if the user explicitly requests HTML).

Save to:
```
~/.mixshift/portfolio/reports/<YYYY-MM-DD>/portfolio-scan.md
```

If the portfolio config provides `delivery.reports_local_dir`, honor that override. Newer scans are written as new files (one per day); the prior day's scan remains on disk for retrospective comparison.

Inspect the most recent prior sidecar under `~/.mixshift/clients/portfolio/runs/mx-portfolio-quick-scan/` before delivery if you suspect roster or verdict drift.

**Per-account summary JSON** (optional, alongside the report):
```json
{
  "data_date": "YYYY-MM-DD",
  "run_date": "YYYY-MM-DD",
  "accounts": [
    { "slug": "<brand-slug-1>", "status": "GREEN", "flags": [], "watch_item": "..." },
    { "slug": "<brand-slug-2>", "status": "YELLOW", "flags": ["tacos_approaching_target"], "watch_item": "..." }
  ]
}
```

---

## Writing Rules

- No em dashes
- No hedging adverbs
- One sentence watch items — number + judgment combined
- "TACOS" not "tacos" or "TACOS%"
- "pts" for percentage point differences
- Status label after badge: "No action required" / "Watch: [condition]" / "Intervention: [metrics]"

---

## Causal Integrity

- Describe the data pattern; do not assert causes without supporting data
- A structural event from brand context can explain a breach — name it explicitly
- Never use day-of-week characterizations without supporting T-30 data

---

## Self-Review (Minimal — Point-in-Time Skill)

Before deploying:
- [ ] Every account in config produced a verdict
- [ ] No account card without all three triage metrics (Spend, ACOS, TACOS)
- [ ] Each RED card names specific metrics that triggered it
- [ ] Each YELLOW card names the specific condition
- [ ] Pacing line present on every card
- [ ] Structural events from brand context cross-referenced
- [ ] No em dashes in output
- [ ] No dimensional tables in output

---

## Relationship to Other Skills

This skill is the intake filter. It answers "which accounts need attention today?"

If an account comes back RED or YELLOW:
- Run the daily health check on that account for the full picture
- Then follow the health check's drill-down sequence

This skill does not replace the daily health check. It replaces manual scanning of 3+ accounts to figure out which one to look at first.

---

## Narrative Discipline Rules

- **No invented causality.** Do not write "X drove Y" unless mechanism is explicit.
- **MoM and YoY labels are mandatory on every delta.** Unlabeled deltas are ambiguous.
- **No editorial certainty without validation.** Use "consistent with" for correlated trends.
- **Ad metrics come from `campaignmetric` on every channel, never from a monthly rollup table.** `sellermonthmetric` covers only Sponsored Products, Sponsored Brands and Sponsored Display, and its ACoS columns are unreliable.

---

## Step: Emit Run Sidecar (canonical, drift-detection input)

After delivery, write a portfolio-level sidecar capturing this run's roster, verdict counts, and flagged accounts. Sidecars live at `~/.mixshift/clients/portfolio/runs/mx-portfolio-quick-scan/<data-date>-<run-id>.json`. Use the literal slug `portfolio` for `brand_slug` — this is the only skill that emits a portfolio-level sidecar; per-account sidecars belong to the per-account skills it triggers. Schema source of truth: `plugins/mixshift-ai/shared/run-sidecar.schema.yaml`.

Use the **data date** (T-1; the day the scan answers "do I need to log in today?") for `data_date`, not the wall-clock run time.

Compose the input JSON (write to a temp file, then invoke the harness):

```jsonc
// /tmp/pqs-sidecar-input.json
{
  "skill": "mx-portfolio-quick-scan",
  "skill_version": "1.1.6",
  "brand_slug": "portfolio",
  "run_kind": "portfolio",
  "data_date": "YYYY-MM-DD",
  "verdict": "GREEN|YELLOW|RED|OBSERVATIONAL",
  "context_snapshot": {
    "portfolio_account_count": 0,
    "portfolio_config_path": "~/.mixshift/portfolio.yaml",
    "account_type_mix": {"SC": 0, "VC": 0},
    "flagged_account_slugs": []
  },
  "headline_metrics": {
    "accounts_scanned": 0,
    "green_count": 0,
    "yellow_count": 0,
    "red_count": 0,
    "total_spend_today": 0
  },
  "sql_calls": [
    {"id": "UPSTREAM:mx-daily-health-check",
     "params": {"sidecar_glob": "runs/*/mx-daily-health-check/YYYY-MM-DD-*.json",
                "consumed_metrics": ["verdict", "spend_t1", "acos_t1", "tacos_t30", "data_lag_pct"],
                "accounts_in_scope": 0, "data_date": "YYYY-MM-DD"}}
  ],
  "artifacts": {
    "report_html_path": "<path-to-rendered-output>"
  }
}
```

Then write it:

```bash
mixshift sidecar write --input-file /tmp/pqs-sidecar-input.json
```

**Verdict rule (portfolio-level):** `GREEN` = all accounts GREEN or YELLOW (no intervention required at the portfolio level today). `YELLOW` = 1–2 accounts RED (per-account drill-downs required, but not a systemic issue). `RED` = ≥3 accounts RED, or a systemic issue spans multiple accounts (e.g., a shared structural event, a vendor-wide data lag). `OBSERVATIONAL` = portfolio config incomplete or several accounts in provisional history tier — verdict suspended.

Portfolio sidecars accumulate read-only for retrospective inspection. Compare the current file with the most recent prior scan when drift context matters.


## Telemetry (required)

At the START of this skill, run:

```bash
mixshift telemetry emit skill.invoked --skill mx-portfolio-quick-scan
# If natural-language trigger matched (NOT a /slash command), also run:
mixshift telemetry emit skill.trigger_phrase_matched --skill mx-portfolio-quick-scan --trigger-phrase "<the user's exact phrase>"
```

At the END of this skill, run:

```bash
mixshift telemetry emit skill.completed --skill mx-portfolio-quick-scan --outcome <ok|failed|deferred|skipped>
```

Outcomes: `ok` (skill ran cleanly), `failed` (CLI errored or prereq missing), `deferred` (paused waiting for user input that didn't come back), `skipped` (user opted out or prereq guard fired).
