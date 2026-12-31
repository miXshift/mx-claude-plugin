---
name: mx-monthly-report
version: 1.5.0
description: >
  Generates and publishes a monthly Amazon advertising performance report for a brand
  in MixShift's canonical analytical voice. Covers MoM and YoY comparisons, H-Bridge efficiency analysis,
  item group highlights, forecast beat/miss, and a Looking Ahead section.
  Saves report locally as /monthly-report.html in the brand's reports directory.
  Triggers on: 'write monthly report', 'build monthly report', 'monthly performance report',
               'run monthly report', 'generate monthly report for [brand]'.
author: Claude
last_updated: 2026-04-08
dependencies:
  - MySQL database (campaignmetric, business_reports_dpst_date, vendor_sales_manufacturing_asin)
  - brand context file (required)
sample_input: "Generate monthly report for example brand, March 2026"
sample_output: |
  ## March 2026 Monthly Report — example brand
  Bottom line: OPS $XX.XK (+$X.XK MoM), TACOS X.X% (+/-X.X pts), YoY growth +X.X%
  Full HTML report saved to [local reports dir]/monthly-report.html
standalone: true
handoff_optional: true
---

# Monthly Performance Report Skill

> Invocation note: run `mixshift` commands via the Bash tool. The command is normally on PATH, registered by the plugin session hook. If `mixshift` is not found, run the same arguments through `node "$MIXSHIFT_CLI"`. If that variable is also unset (normal in Cowork, which does not run the session hook), scan for the bundled CLI with `find / -maxdepth 9 -type f -path '*/harness/dist/cli.js' 2>/dev/null`. **If that returns more than one path, take the highest version, not the first line.** A machine keeps every version it has ever installed. Skip any path under a `.trash` folder, and read each remaining copy's version from `.claude-plugin/plugin.json` in its plugin folder (the path minus `/harness/dist/cli.js`), not from the path text and not by running it: many paths carry no version, and text order is not version order (as text, `0.8.10` sorts before both `0.8.9` and `0.9.0`). Set `MIXSHIFT_CLI` to the path you picked, then run every command as `node "$MIXSHIFT_CLI" <args>`. If both `mixshift` and `$MIXSHIFT_CLI` come back empty that does NOT mean the plugin is missing. Its CLI ships inside the plugin directory (an ID-named folder that a PATH or npm check will not reveal), which the scan locates. Say the CLI could not be found only after the scan has run to the end and printed no path; a scan that timed out or was stopped has not finished, so run it again before concluding anything. A `not_authenticated` error, or "No credentials found", means the CLI ran and the user is not signed in (normal in every fresh Cowork sandbox): that is a sign-in, so use the `mx-auth-login` skill (Path A, device-init), and never report the plugin, its CLI or the connector as not installed. **In a resumed conversation, resolve the CLI again this way; never reuse an absolute `cli.js` path from earlier turns.** The plugin may have updated since, and an old path keeps running the old version.


## Before You Start

Read these files:
- **`~/.mixshift/clients/<brand-slug>/context.yaml (validated via `mixshift brand validate <brand-slug>`)`** — compact context snapshot pre-extracted by the pre-fetch script. Required fields: `seller_id`, `account_type`, `primary_metric`, `implied_tacos_pct`, `attribution_window_days`, `tacos_in_bottom_line`, `tacos_reference_line`, `goals.*`, `capture_rate_calibration`, `sub_brands`, `brand_terms`, `structural_events`, `delivery.reports_local_dir`, `delivery.archive_dir`, `reporting.audience`, `reporting.voice_lint`, `attribution_rule`. If absent, fall back to reading `~/.mixshift/clients/<brand-slug>/context.yaml` directly. The efficiency-framing ACoS target (`acos_target`) comes from the calibration card in Step 1.5, not from this list.
- **`~/.mixshift/clients/<brand-slug>/runs/mx-monthly-report/ (most recent <date>-<run-id>.json)`** — prior run sidecar (~65 lines). If present, use for drift context and prior verdict. If absent, skip.
- `~/.mixshift/clients/<brand-slug>/narrative.md` — interpretive prose only (positioning, MoM/YoY narrative cues, per-skill guidance). Do not extract numbers from this file.
- `~/.mixshift/clients/<brand-slug>/brand-intelligence.yaml` (optional) — the brand's public research, for wording only. See "Using public research" below. If it is absent, write the report without it and do not mention it.

**Do NOT read the references/ folder.** Brand context comes only from context.yaml and narrative.md above; public research can add wording as described next. The references/ folder contains cross-brand architecture documents that are not inputs to skill execution.

**Using public research.** When `brand-intelligence.yaml` exists:
- If the file cannot be read, or a part of it has an unexpected shape, ignore that part and continue as if it were absent; never stop for it.
- Use only `proof_points[]` with `status: strong` or with a `correction`. Where there is a `correction`, use `correction.claim`, never the claim it replaced. A correction that changed only the title (no `prior_claim`) does not count here: that entry still needs `status: strong` and cites its `evidence`. Leave out an entry whose `disagreement` has no `decision`, and tell the person why in chat.
- Use only facts about the brand whose evidence is a public source. Leave out any entry that rests on account reports, search terms or performance, corrected or not, whatever its status says.
- Every research claim in the report cites its source beside it (the entry's `evidence`). A corrected claim cites the correction instead, because the original source may still say the old thing: "corrected by the account team, 2026-11-10". Write "confirmed by the brand" only when the correction has `confirmed_by_brand: true`. In a client report, do not print a person's name.
- Research never supplies a number, a target or a forecast, and it never explains a result. It says who the brand is, not why sales moved.
- **Context wins.** If research and context disagree, write what context says and mention the conflict to the person in chat, not in the report.
- When a claim you use was last checked more than 90 days before the report date (`checked_at`, or `researched_at` when the entry has no date of its own), give the date with the claim ("as of August 2026"). If neither date exists, tell the person in chat that the research is undated. A corrected claim already carries the correction's date.

**Brand context is optional — never fail closed on it.** Run on whatever context is present (the snapshot / `context.yaml`, with the Tier-2 Brand Brain as fallback: `mixshift brand brain status <brand-slug> --json`); the report sharpens as context accrues but never requires full brand setup. The only hard requirement is `accounts[].seller_id` + `account_type` (from `mixshift brand add`) — if both are absent, stop and say so. When a brand-context field is missing, use the documented default and label it rather than stopping: `management.primary_metric` → assume ACoS ("assumed; tell me if it's TACoS"); the efficiency-framing ACoS target (`acos_target`) is resolved in Step 1.5, not here (if absent there, run observational — report ACoS as-is, don't frame vs a target); revenue/pacing targets absent → omit the pacing-vs-target line and say so; `posture.stance` → `scale`. Still do NOT invent numbers from prose — label them missing instead. Load the brand-context fields in one call via `mixshift brand context resolve <brand-slug> --json` — each carries `{value, source, fetched_at}` (`source: context` = ✓ confirmed, `brain` = ⊙ pre-filled; `null` = use the default).

**Capture-rate calibration (brand setup v2.3.1+):** the `capture_rate_calibration` field now includes an optional `daily_settlement_curve` sub-block with per-campaign-type and per-day-of-week settlement data. Monthly-report operates primarily on completed month-end figures (ad metrics from `campaignmetric`; business-reports for SC sales) so no fresh-day correction is applied for prior-month metrics. **For in-progress-month MTD projections** where a fresh-day correction would be useful, prefer `daily_settlement_curve.by_campaign_type.sponsoredProducts` over the legacy account-blended `capture_rate_pct` — the curve is more precise and has DOW offsets. Fall back to the legacy `capture_rate_pct` if the curve is absent or the SP row is null.

---

## Audience Flag (REQUIRED — set before writing)

Determine the audience before generating any output:
- `internal` — full report with nav, prior month section, skill-context notes, internal references
- `client` — clean report: no nav tabs, no prior month section, no internal-only context

**Client report rules:**
- No bid health action items
- No internal tool references
- No "confirmed" on plan items not yet shared with client
- No ASIN codes in narrative (use product nicknames)
- No agency-internal language

When audience=client: strip nav, strip prior-month section. Save to same local reports directory.

---

## Anti-Fabrication Rules (No Exceptions)

**Use only data returned by the pre-fetched queries and context.yaml, plus cited public research for wording. Do not supplement with general Amazon or e-commerce knowledge, industry benchmarks, or assumed platform dynamics not present in the data.**

1. **DB or screenshot only.** Every number must be from a DB query result or screenshot. No inference.

1a. **Ad metrics come from `campaignmetric` on every channel, never from a monthly rollup.** Do not read spend, ad sales, orders, clicks or ACOS from `sellermonthmetric` or any other monthly rollup table: it covers only Sponsored Products, Sponsored Brands and Sponsored Display, so other campaign types are missing from its totals, and its ACoS columns are unreliable. MPR-01 (Vendor Central) and MPR-02 (Seller Central) both read `campaignmetric`. MPR-01 sums the `Sales` and `Orders` columns, which the platform writes with the proper attribution window per row (for a vendor account that is 14-day on every row); MPR-02 uses 7-day for Sponsored Products and 14-day otherwise. Ad sales and orders keep filling in for up to 14 days after a day ends, so if the report for a month runs within 14 days of month end, say that month's ad sales and ACOS are not final.

1b. **For sub-brand ACOS, use campaignmetric JOIN campaign ON campaign.Brand.** Cross-check against platform screenshot. Expect ~0.2–0.6 pt gap.

1d. **Use Full-Funnel and Review Requests spend where it is loaded, and say when a period has no rows for them.** Full-Funnel and Review Requests campaigns load into `campaign` and `campaignmetric` for every agency account, refreshed daily (`CampaignType` `fullFunnel` and `reviewRequests`), at campaign level only: daily campaign metrics, with no ad group, keyword, target or search-term rows. Their history goes back to when these ad types first became available for the account (backfilled once; an account added after that backfill may start later), so earlier months have no rows for these types: say a month has no rows for them, not that their spend was zero, and do not guess why. Where the account has rows covering the period, a total summed from `campaignmetric` (MPR-01, MPR-02) already includes them: do not create a unified report for these campaigns, and never add a unified-report figure to days the warehouse covers. Read MPR-05, which the prefetch already ran: it gives, for each of the reported month, the month before it and the same month a year earlier, the first and last day with rows and the spend for each of the two campaign types. Where a reported or compared month has rows but `first_day` is later than the first day of that month, or a compared month has no rows while a later month does, these campaign types have no rows for the earlier days: say so (no rows, not zero spend, and do not guess why), and say when a change between periods may partly come from them having rows in one period and not the other. Where a complete month's `last_day` is more than two days before the end of that month, its later days may leave them out: say that they may, not that they do. If MPR-05 ran and returned no rows at all and you have reason to think the account runs these campaigns (the user says so, or the ad console total is higher), say spend, ACOS and TACOS may read low. The one exception to the no-queries rule in Step 1: only when the user asks for the full total, get the spend from the unified reporting from Amazon (`reporting_v1.create_report`; see `mx-amazon-ads`) for the dates the warehouse does not cover, and say which of the two campaign types the report returned. Unified report slots are shared across everyone on MixShift, so run at most two at a time and reuse a report you already pulled.

1c. **For MoM efficiency deltas, require the prior month's settled figure from platform screenshot.** Raw DB prior-month values carry restatement lag.

2. **Multi-month periods require their own DB query.** Never apply single month's growth rate to quarterly figures.

3. **Never invent a product nickname.** Use ItemNickname from database or ask.

4. **Never assert a forward metric value** unless from MixShift Revenue Forecasting Model or confirmed target.

5. **Never reference a seasonal driver** without grounding in the forecasting model's seasonal index.

6. **Never state OOS status** without checking inventory history table.

7. **Bid vs. spend:** Lower spend = consequence of lower bids, not budget decision. Always say "bid pullback."

8. **Attribution window gate:** Check MerchantType. SC: SP=7day, SB=14day, SD=14day. VC: all=14day.

9. **"Blended ACOS" is banned.** Use "ACOS" or "Total ACOS."

10. **Sign all change metrics.** "-8.1 pts" not "8.1 pts."

11. **No invented causality.** Do not write "X drove Y" unless the mechanism is explicit. State the metric, state direction.

12. **No editorial certainty without brand owner validation.** Use "consistent with" for correlated trends.

13. **MoM and YoY labels are mandatory on every delta in prose.**

---

## Verify Step (Run Before Writing Any Narrative)

1. Confirm account type from brand context (SC or VC) before pulling ad metrics
2. Verify every MoM and YoY figure against DB output
3. Scan computed values for suspicious rounding or anomalies
4. Check: any forward-looking assertions? Each needs a model projection or confirmed data
5. Voice scan: em dashes? "blended ACOS"? unsigned deltas? invented causality?
6. Check item group callouts for internal consistency

---

## Step 1.5 — Confirm calibration

Get this run's knobs (and let the user sharpen them) via the confirm card:

```bash
mixshift skill config mx-monthly-report --brand <brand-slug> --json
```

The show command above returns `confirmation.fields[]`, one entry per manifest field (find yours by `field.id`). Its `effective_value` is the calibration layer's internal [0,1] fraction, useful only for the confirm card display, not the shape this skill consumes. After the user confirms or edits below, resolve the working values from `effective_config` in that `--apply` response instead: percent fields come back denormalized to whole numbers there (e.g. `22` = 22%), matching every formula in this skill. `acos_target` (reference ACoS for the efficiency narrative / beat-miss framing, an optional override of the brand target) resolves this way. Seeded from brand context where set, else absent.

Show the user the card — it lists every field with its source, and on a brand's FIRST run it leads with a `capture_note` nudging the top unset fields. They can:
- **confirm / defer** → run on the shown values: `mixshift skill config mx-monthly-report --brand <brand-slug> --apply '{"action":"confirm"}' --json`
- **edit** → e.g. `... --apply '{"action":"edit","edits":{"acos_target":"22"},"save":true}' --json`. A shared field (`acos_target`) is proposed for brand-wide promotion (recorded for review).

**Resolve the working value (a whole-number percent) from `effective_config` (the `--apply` response):**
- `acos_target`: reference ACoS for the efficiency narrative / beat-miss framing; if absent, run observational (report ACoS as-is, do not frame vs a target). If the card's `acos_target` came from the brand context (`source: seed`) and the brand context says `acos_target_source: default`, it is only the bootstrap placeholder: say the target is a placeholder, not the brand's own number, ask the user to confirm or edit it before framing against it, and record their answer with `mixshift brand config <brand-slug> --apply '{"action":"edit","edits":{"acos_target_pct":N}}'` (that marks it confirmed for every skill). Until they answer, treat it as absent. A value saved on this card (`source: stored`) is the user's own, never a placeholder.

**Product-level ACoS targets.** When the `--apply` response also carries `product_acos_targets` (only when the brand set per-ASIN or per-SKU targets in Brand Context; `mixshift brand context resolve <brand-slug> --json` shows the same map), frame each product or campaign line against its own product's target: `by_asin[ASIN]`, else `by_sku[SKU]`, else `acos_target`. Every value is a whole-number percent, like `acos_target`. A product line is that product; a campaign's products are the brand's ASINs or SKUs it advertises, where this skill's data names them. If every product on the line lands on the same target, use it. If they differ (a mixed campaign), or the data does not name the products, use `acos_target` and mark that line "brand target used" with the reason; do not split its spend and sales between products. Brand-level totals stay framed against `acos_target`. Label each beat or miss with the target it used (for example "25%, ASIN target" or "20%, brand target"). A product target is the brand's own number even when `acos_target` is absent or only a placeholder, so frame those products against it and run the rest as `acos_target` says above. Name any entries in `product_acos_targets.skipped` once in the report: they could not be read, so those products used the brand target. When `product_acos_targets` is absent, run on `acos_target` exactly as described above.

Never block on this step — confirm-as-is is always available.

---

## Step 1 — Load Pre-Fetched Data

**Settle the reported month first.** Use the month the user named. If they named none, use the most recent complete calendar month, and say which month you picked.

**Always run the prefetch at the start of the run**, so the figures are fresh (ad sales keep settling for 14 days after a day ends). Set `--date` to the last day of the reported month, or to today's date when the reported month is the current, in-progress month. The date decides which months the queries fetch: the reported month, the month before it, and the same month a year earlier.
```bash
mixshift prefetch --brand <brand-slug> --skill mx-monthly-report --date <YYYY-MM-DD>
```
Use the brand slug from the brand context path. Wait for it to finish. A repeat run for the same date replaces the earlier files. If the command ends with an error, do not read a `data.md` left by an earlier run: say the data could not be refreshed, and why.

**Do NOT read SQL library files. Do NOT execute queries yourself.** The prefetch command is the only thing that runs queries (the one exception is the unified-report pull in rule 1d, and only when the user asks for the full total).

Read the data artifact — **prefer the `.md` file** (pre-formatted markdown tables, no parsing overhead):
```
~/.mixshift/clients/<brand-slug>/runs/mx-monthly-report/<prefetch date>/data.md
```
Fallback to `data.json` only if the `data.md` file is absent or capped.

This file contains pre-executed results for all queries, keyed by query ID:
- `MPR-01` — VC account-level monthly ad totals (campaignmetric, all campaign types, `Sales` and `Orders` columns): `total_spend, total_ad_sales, total_orders, total_clicks` per month for curr_month, prior_month, and prior_year_month (derive ACOS from them)
- `MPR-02`: SC account-level monthly metrics (campaignmetric with attribution CASE block): `ad_spend, ad_sales, orders` per month for the reported month, the month before it, and the same month a year earlier, with 7d/14d attribution split by campaign type
- `MPR-03`: VC account-level monthly revenue and units (`vendor_sales_manufacturing_asin`, ordered basis): `ops, units` per month for curr_month, prior_month, and prior_year_month
- `MPR-04`: SC account-level monthly revenue and units (`business_reports_dpst_date`): `ops, units` per month for the reported month, the month before it, and the same month a year earlier
- `MPR-05`: Full-Funnel and Review Requests coverage (`campaignmetric`, both account types): per month and `CampaignType`, `first_day, last_day, spend` for the reported month, the month before it, and the same month a year earlier (rule 1d)
- `LIB-PT-01`: Price test query (conditional, present only when `structural_events` includes an active price_test): one row per ASIN, `Title, ChildAsin, sales_prior, sales_test, units_prior, units_test, sessions_prior, sessions_test` for tested vs. untested sub-lines (sessions are on selling days only before 2026-01-01; from that date the table also has traffic-only rows)
- `LIB-BRAND-SALES-02`: sub-brand sales at SKU grain (conditional: runs only on a label-scoped sub-brand whose `binding.retail_label.source` is `mws_items.Brand`; on any other brand it is listed as deferred, which is expected): per month for the same three months as MPR-04, `brand_sales, brand_units, unmapped_sales, other_label_sales, sku_table_sales, account_sales_dpst_date, brand_ad_spend, brand_ad_sales`. Read it in Step 1a, "Sub-brand TACOS".

The prefetch runs all five. Both ad queries return rows on any account; the revenue query for the other account type returns none. Use only the pair for the account type: MPR-01 with MPR-03 for Vendor Central, MPR-02 with MPR-04 for Seller Central. A month with no row had no rows loaded: report it as no data, not zero. MPR-05 applies to both account types.

MPR-01 to MPR-04 share the join key `(SellerID, month)` at account level. MPR-05 has one row per month and `CampaignType`: read it for rule 1d, do not join it.

**If the artifact is still missing after the prefetch:** run the same prefetch command again once. Do not stop and ask the user unless it fails twice; then report the error. A query id with no section at all in the file failed (a query that ran and found nothing has a section that says no rows were returned): treat its figures as unknown, not as zero or as no data, and say so.

### Step 1a: Join Pre-Fetched Query Results

Join pre-fetched query results on the shared key to produce one unified monthly record per row. Use MPR-01 and MPR-03 for VC accounts; MPR-02 and MPR-04 for SC accounts.

**Determine account type first — then use correct data path:**

| Account type | Ad metrics source | Revenue/Units source |
|---|---|---|
| VC (Vendor Central) | MPR-01 (campaignmetric `Sales`/`Orders` columns) | MPR-03 (`vendor_sales_manufacturing_asin`: ordered revenue and units) |
| SC (Seller Central) | MPR-02 (campaignmetric CASE attribution block) | MPR-04 (`business_reports_dpst_date`: sales and units ordered) |

The 7d/14d CASE block in MPR-02 is the canonical SC attribution rule. It must match `context.yaml::attribution_rule.per_campaign_type` for every client. If they diverge, fix the YAML — do not patch the SQL inline.

**Computed metrics:**
- ACOS = ad_spend / ad_sales * 100
- TACOS = ad_spend / ops * 100
- AOV = ad_sales / orders

MPR-01 names these columns `total_spend`, `total_ad_sales` and `total_orders`; MPR-02 names them `ad_spend`, `ad_sales` and `orders`. `ops` and `units` are the columns of MPR-03 (VC) or MPR-04 (SC), joined to the ad rows on the month.

**Sub-brand TACOS (label-scoped brand).** A brand is label-scoped when its `context.yaml` has a `binding` block (the prefetch prints a "Sub-brand label lens" line, and it lists MPR-02 and MPR-04 as ACCOUNT-WIDE). MPR-04's `business_reports_dpst_date` has no brand column, so on such a brand `ops` is the whole account's sales, never the brand's. Take TACOS from `LIB-BRAND-SALES-02` instead, per month:
- **Sales:** `brand_sales` (`business_reports_dpst_sku` joined to each SKU's own `mws_items.Brand`, filtered to `binding.retail_label.value`).
- **Spend:** `brand_ad_spend` (campaign spend where `campaign.Brand` is `binding.ads_label.value`, the same column rule 1b uses for sub-brand ACOS). Never divide MPR-02's account spend by brand sales.
- **Grain:** say "SKU grain" next to the figure. Each SKU keeps its own label, so an ASIN whose SKUs carry different labels is split by SKU; an ASIN-grain figure (one label per ASIN, as in mx-data-explore Pattern 3c or the Report Max retail segment) can differ.
- **Coverage:** give the month's `unmapped_sales` share of `sku_table_sales` (sales of SKUs with no brand label) and the gap between `sku_table_sales` and `account_sales_dpst_date` (within about 0.5% the two tables agree; a gap in the last few days of the month is a reporting lag).
- **Label:** write it "TACOS (sub-brand <label>, SKU-level sales)", and use `brand_sales` as the brand's OPS in the bottom line, labeled the same way. MoM and YoY TACOS deltas compare these figures month to month, never a brand month with an account month.
- **Fall back to account-wide only with a stated reason.** Use MPR-02 and MPR-04, label the figures "ACCOUNT-WIDE, not <slug>", and give the reason in one line, when: the account is VC (this query is Seller Central only); `binding.retail_label` is missing or its source is not `mws_items.Brand`; `LIB-BRAND-SALES-02` is deferred or failed; `brand_ad_spend` is null (the binding has no `campaign.Brand` ads label); or `brand_sales` is 0 in a month where `sku_table_sales` is not (the label matches no SKU: check the spelling in Brand Context).

**Cross-check:** After computing blended ACOS, verify it matches MixShift platform output. If diverges >0.2 pts, stop and check attribution window.

---

## Step 2 — Parse Screenshot Data

The brand owner provides screenshots for:
1. MoM item group bridge — item group OPS, deltas, ACOS, TACOS
2. Forecast file — projected OPS vs actual, beat/miss by month
3. Prior report (if new template features needed)

Extract all numeric values exactly. Do not round or infer. If conflict with DB totals, surface before writing.

---

## Step 3 — Compute Derived Metrics

```python
# MoM deltas
ops_delta = mar_ops - feb_ops
ops_delta_pct = ops_delta / feb_ops * 100
acos_delta_pts = mar_acos - feb_acos
tacos_delta_pts = mar_tacos - feb_tacos

# YoY deltas
ops_yoy_delta = mar_ops - mar_prior_ops
ops_yoy_pct = ops_yoy_delta / mar_prior_ops * 100

# Beat/miss vs forecast
beat_delta = actual_ops - projected_ops
beat_pct = beat_delta / projected_ops * 100
```

Format all deltas per `report-template.md` formatting rules before writing.

---

## Step 4 — Write the Report

**Begin output immediately. Do not restate these instructions, summarize what you are about to do, or ask clarifying questions.**

Follow the structure and voice rules in `report-template.md` exactly.

**Key checks before finalizing:**
- [ ] Bottom line: conclusion first, mechanism second
- [ ] All change figures consistently signed and truncated (+$3.9K)
- [ ] Units and sessions growth in same format (both %)
- [ ] Volume leader identified correctly from item group OPS totals
- [ ] ACOS driver named directly
- [ ] No sessions column in item group table
- [ ] Forward events in future tense

---

## Step 4.5: Capture the Story Behind an Unexplained Swing

When the draft surfaces a MoM or YoY swing the data alone does not explain (a spend or ACOS jump, an OPS gap versus forecast, a launch-shaped ramp), do not invent a cause (Anti-Fabrication rule 11). Ask the brand owner directly, one plain question per swing that names the metric and window: "What happened here?"

If they name a real cause (a promotion or Prime Day, a stockout, a PR or press moment, a price test, a content or strategy change), record it as a DECLARED stake on the brand timeline so the next report already knows the story and does not have to re-ask:

```bash
mixshift timeline add --brand <brand-slug> \
  --kind structural.<what> \
  --category <best-fit> \
  --source declared \
  --interpretation "<the cause, in the owner's words>" \
  --ts <window-start-ISO> [--end <window-end-ISO>] \
  [--affects marketplace:US] [--affects asin:B0XXXXXXXX]
```

- `--category` is the typed enum; pick the closest fit: `promotional_window` (a promo or Prime Day), `stockout`, `price_test`, `launch`, `content_change`, `strategy_change`, `media_spike` (a PR or press moment), `platform_external`. Full set: `brand_migration`, `media_spike`, `media_spike_recurring`, `portfolio_decision`, `promotional_window`, `promotional_window_recurring`, `stockout`, `price_test`, `launch`, `content_change`, `strategy_change`, `platform_external`.
- `--kind` is `structural.<what>` (free-form, e.g. `structural.promo`, `structural.stockout`); `--category` carries the typed meaning.
- `--source declared` marks it as owner-asserted, not a model guess. `--interpretation` is required and holds what the swing meant.
- `--ts` is the window start; add `--end` for a ranged event (a multi-day promo, a stockout that has since cleared). `--affects` is repeatable and scopes the stake to a marketplace or ASIN when the owner names one.

The command prints the new event id and reports the stake as `unverified`; that is expected on create.

Then cite the stake in the narrative where the swing appears: name the cause and attribute it to the owner, hedged per rule 12 (e.g. "the April OPS lift is consistent with the brand-confirmed Easter promotion, April 8 to 14"). This in-context capture is what separates an annotation layer the team keeps using from one it abandons: the answer becomes a durable record every future report reads.

If the owner does not know or does not answer, do not write a stake and do not assert a cause; describe the pattern and move on per rule 11. This step never blocks delivery.

---

## Step 5 — Pre-Publication Review Gate (MANDATORY)

### Pass 1: Substantiation Review
For every causal claim ("X drove Y"), confirm it's supported by DB data or brand owner context.
Remove claims relying on inference or general knowledge.

### Pass 2: Language ("Squish") Review
Remove "squishy" language: "meaningfully," "significant," "dominant signal," "clean result," "primary vehicle."
Replace with specific data values.

This two-pass gate is a hard requirement before Step 6.

---

## Step 6 — Build and Deliver the Report

Compose the report as **HTML** — the canonical deliverable (a monthly HTML report; manifest artifact `monthly-report.html`, type `report_html`).

Save the report to the brand's local reports directory using the Write tool:
```
~/.mixshift/clients/<brand-slug>/reports/<YYYY-MM>/monthly-report.html
```

The `<YYYY-MM>` segment is the reported month, not the run wall-clock date — e.g., the March 2026 report lives under `reports/2026-03/`.

If `context.yaml::delivery.reports_local_dir` is set, save there instead. Honor that override.

Inspect the most recent prior sidecar under `~/.mixshift/clients/<brand-slug>/runs/mx-monthly-report/` to spot config or verdict drift before publishing.

---

## Step 7 — Update Brand Context File

After report is published, append to the brand's monthly_report_outs section:

```markdown
## [Month] [Year] Monthly Report — Key Numbers
- OPS: $X.XK | Spend: $X.XK | ACOS: X.X% (MoM Δ: X.X pts) | TACOS: X.X%
- vs Forecast: +/-$X.XK, +/-X.X%
- Top item group: [name] $X.XK (+/-$X.XK)
- Notable: [one-line summary of the month's key story]
```

---

## Self-Review Checklist

- [ ] Audience flag set (internal/client)
- [ ] Account type confirmed (SC/VC)
- [ ] All metrics source-verified (DB or screenshot)
- [ ] No em dashes in prose
- [ ] No "blended ACOS"
- [ ] All deltas signed
- [ ] MoM/YoY labels on every delta
- [ ] Item group totals cross-checked vs DB
- [ ] Substantiation review passed
- [ ] Language review passed (no squishy language)
- [ ] Forecast beat/miss included where available
- [ ] Efficiency framing used the resolved `acos_target` (Step 1.5); if absent, framed observational (ACoS as-is, not vs a target)
- [ ] Unexplained MoM/YoY swings: owner asked, any named cause recorded as a declared stake (Step 4.5) and cited in the narrative

---

## Step 8 — Emit Run Sidecar (canonical, drift-detection input)

After delivery, write a structured JSON sidecar capturing this run's inputs and headline outputs. Sidecars live at `~/.mixshift/clients/<brand-slug>/runs/mx-monthly-report/<data-date>-<run-id>.json`. Schema source of truth: `plugins/mixshift-ai/shared/run-sidecar.schema.yaml`.

Use the **last day of the reported month** for `data_date` (e.g., `2026-03-31` for the March report), not the run wall-clock date.

Compose the input JSON (write to a temp file, then invoke the harness). Pick the VC pair (MPR-01, MPR-03) or the SC pair (MPR-02, MPR-04), never both:

```jsonc
// /tmp/mpr-sidecar-input.json
{
  "skill": "mx-monthly-report",
  "skill_version": "1.5.0",
  "brand_slug": "<brand-slug>",
  "run_kind": "per_account",
  "data_date": "YYYY-MM-DD",
  "verdict": "GREEN|YELLOW|RED|OBSERVATIONAL",
  "context_snapshot": {
    "account_type": "SC|VC",
    "seller_id": 0,
    "primary_metric": "ACOS|TACOS",
    "acos_target_pct": 20,
    "attribution_window_days": 14,
    "tacos_goal_pct": 8,
    "reporting_audience": "client|internal"
  },
  "headline_metrics": {
    "total_spend_curr_month": 0,
    "total_ad_sales_curr_month": 0,
    "total_ops_curr_month": 0,
    "acos_blended": 0,
    "acos_mom_pct_delta": 0,
    "acos_yoy_pct_delta": 0,
    "tacos_blended": 0,
    "ops_mom_pct_delta": 0,
    "ops_yoy_pct_delta": 0,
    "forecast_beat_pct": 0
  },
  "sql_calls": [
    // VC: MPR-01 and MPR-03, plus MPR-05 (both account types)
    {"id": "MPR-01", "params": {"seller_id": 0, "curr_month": "YYYY-MM-01", "prior_month": "YYYY-MM-01", "prior_year_month": "YYYY-MM-01"}},
    {"id": "MPR-03", "params": {"seller_id": 0, "curr_month": "YYYY-MM-01", "prior_month": "YYYY-MM-01", "prior_year_month": "YYYY-MM-01"}},
    {"id": "MPR-05", "params": {"seller_id": 0, "curr_month": "YYYY-MM-01", "prior_month": "YYYY-MM-01", "prior_year_month": "YYYY-MM-01"}}
    // SC alternate (replace the two VC entries, keep MPR-05):
    // {"id": "MPR-02", "params": {"seller_id": 0, "prior_month_start": "YYYY-MM-01", "current_month_end": "YYYY-MM-DD", "prior_year_month": "YYYY-MM-01"}},
    // {"id": "MPR-04", "params": {"seller_id": 0, "prior_month_start": "YYYY-MM-01", "current_month_end": "YYYY-MM-DD", "prior_year_month": "YYYY-MM-01"}}
  ],
  "artifacts": {
    "report_html_path": "~/.mixshift/clients/<brand-slug>/reports/<YYYY-MM>/monthly-report.html"
  }
}
```

Then write it:

```bash
mixshift sidecar write --input-file /tmp/mpr-sidecar-input.json
```

**Verdict rule:** `GREEN` = on or ahead of pace (vs forecast / monthly target). `YELLOW` = pacing within 10% of target. `RED` = pacing >10% behind target. `OBSERVATIONAL` = first month for a new account or insufficient prior-year data; no MoM/YoY claims made.

Sidecars accumulate read-only for retrospective inspection. Compare the current file with the most recent prior run when drift context matters.


## Telemetry (required)

At the START of this skill, run:

```bash
mixshift telemetry emit skill.invoked --skill mx-monthly-report
# If natural-language trigger matched (NOT a /slash command), also run:
mixshift telemetry emit skill.trigger_phrase_matched --skill mx-monthly-report --trigger-phrase "<the user's exact phrase>"
```

At the END of this skill, run:

```bash
mixshift telemetry emit skill.completed --skill mx-monthly-report --outcome <ok|failed|deferred|skipped>
```

Outcomes: `ok` (skill ran cleanly), `failed` (CLI errored or prereq missing), `deferred` (paused waiting for user input that didn't come back), `skipped` (user opted out or prereq guard fired).
