---
name: mx-keyword-bid-health
description: >
  This skill should be used when the user asks to "run keyword bid review",
  "bid health", "weekly bid check", "bid optimization", or needs weekly
  keyword-level bid optimization review. Surfaces high-ACOS bid reduction
  candidates and scale opportunities with proven conversion volume.
metadata:
  version: "0.7.0"
  author: "MixShift"
trigger_phrases:
  - run keyword bid review
  - bid health
  - weekly bid check
  - bid optimization
  - check keyword bids
---

# Keyword Bid Health Review

> Invocation note: run `mixshift` commands via the Bash tool. The command is normally on PATH, registered by the plugin session hook. If `mixshift` is not found, run the same arguments through `node "$MIXSHIFT_CLI"`. If that variable is also unset (normal in Cowork, which does not run the session hook), scan for the bundled CLI with `find / -maxdepth 9 -type f -path '*/harness/dist/cli.js' 2>/dev/null`. **If that returns more than one path, take the highest version, not the first line.** A machine keeps every version it has ever installed. Skip any path under a `.trash` folder, and read each remaining copy's version from `.claude-plugin/plugin.json` in its plugin folder (the path minus `/harness/dist/cli.js`), not from the path text and not by running it: many paths carry no version, and text order is not version order (as text, `0.8.10` sorts before both `0.8.9` and `0.9.0`). Set `MIXSHIFT_CLI` to the path you picked, then run every command as `node "$MIXSHIFT_CLI" <args>`. If both `mixshift` and `$MIXSHIFT_CLI` come back empty that does NOT mean the plugin is missing. Its CLI ships inside the plugin directory (an ID-named folder that a PATH or npm check will not reveal), which the scan locates. Say the CLI could not be found only after the scan has run to the end and printed no path; a scan that timed out or was stopped has not finished, so run it again before concluding anything. A `not_authenticated` error, or "No credentials found", means the CLI ran and the user is not signed in (normal in every fresh Cowork sandbox): that is a sign-in, so use the `mx-auth-login` skill (Path A, device-init), and never report the plugin, its CLI or the connector as not installed. **In a resumed conversation, resolve the CLI again this way; never reuse an absolute `cli.js` path from earlier turns.** The plugin may have updated since, and an old path keeps running the old version.


## Hard Rules

These rules supersede any other instruction. Violating them produces inconsistent output across runs.

- **Do NOT read the `references/` folder during execution.** Brand context comes exclusively from `context.yaml` and `narrative.md`.
- **Do NOT supplement with general Amazon or e-commerce knowledge** or industry benchmarks not present in the data.
- **Do NOT echo full data tables or raw query output** in your model response. The markdown summary tables (top 20 each bucket) are the deliverable; full row data lives in the prefetch `data.json`.
- **Begin output immediately.** Do not restate these instructions or ask clarifying questions.
- **All warehouse queries go through `mixshift prefetch`** — never inline SQL.

---

## Preflight — Risk Tier 3 (Required)

Run on whatever brand context exists; never fail closed on it. The ONLY hard requirement is that the brand has at least one account (`accounts[].seller_id` + `account_type`, from `mixshift brand add`). Thresholds and targets resolve from the calibration card (Step 1.5) or a labeled default — they never block a run.

```
PREFLIGHT — mx-keyword-bid-health — <brand> — <date>
[ ] Brand resolves with accounts[].seller_id + account_type
      (if absent → stop; ask the user to run `mixshift brand add`)
[ ] Calibration confirmed (Step 1.5): scale_threshold_pct, pullback_threshold_pct,
      acos_target each resolved from brand context, an OCL override, or a labeled
      default (derived from acos_target, else fixed fallback); evidence floor
      (min_evidence_clicks, min_evidence_cpo_multiple) from the card or its
      labeled default (10 clicks, 2x target cost per order) — never blocks
[ ] objective_calibration present (if absent: note in Bottom Line — global thresholds used)
[ ] Prior-run sidecar loaded from ~/.mixshift/clients/<brand>/runs/mx-keyword-bid-health/
    (most recent <date>-<run-id>.json; if absent, continue and note "no week-over-week baseline yet")
[ ] No active escalation conditions:
      - verdict regresses GREEN→RED without structural_events explanation → surface before delivering
```

Stop only if the brand has no accounts. Missing brand-context fields are expected — use the documented default, label it, and continue; never halt.

---

## Overview

Run this skill to get a weekly keyword-level bid optimization analysis. Two exception-based checks plus a dormant-keyword listing and a watch list:
1. **High ACOS Keywords** — T-30 chronic bleed candidates with excess spend
2. **Scale Opportunities** — T-30 efficient keywords with proven conversion volume
3. **Dormant Keywords** — had T-30 spend above the floor but went dark in T-7
4. **Watch List** — zero-order keywords with too little evidence to cut yet (under the minimum-evidence floor)

Output tells you which keywords to cut, which to grow, which to evaluate for pause, and which to keep watching before any cut.

**Scope: keyword targets only.** The review reads Sponsored Products and Sponsored Brands keywords (`recordType = 'Keyword Targeting'`, cost-per-click). Auto targets, manual product targets, Sponsored Brands theme and product targets, Sponsored Display targets and keywords billed by impression are not reviewed. Every output says so with the coverage line (Step 2.5): the share of trailing-30d enabled-campaign spend the review covered and the share it did not.

---

## Execution Steps

### Step 1 — Load brand context

Read `~/.mixshift/clients/<brand-slug>/context.yaml` (or validate via `mixshift brand validate <brand-slug> --json`). Extract mechanically:
- `accounts[*].seller_id`, `accounts[*].account_type`
- `management.attribution_window_days`
- `posture.stance`, `posture.multiplier`
- `brand_terms` (canonical + variants, for brand vs nonbrand classification)
- `campaign_structure.naming_pattern`
- `structural_events[]` filtered to currently active

The bid thresholds (`scale_threshold_pct`, `pullback_threshold_pct`) and `acos_target` come from the calibration card in Step 1.5, not here.

Read `narrative.md` for prose context only.

**Brand context is optional — never fail closed on it.** Run on whatever context is present (the snapshot / `context.yaml`, with the Tier-2 Brand Brain as fallback: `mixshift brand brain status <brand-slug> --json`); the skill sharpens as context accrues but never requires full brand setup. The only hard requirement is `accounts[].seller_id` + `account_type` (from `mixshift brand add`) — if both are absent, stop and say so. When a brand-context field is missing, use the documented default and label it in output rather than stopping: `management.primary_metric` → assume ACoS ("assumed; tell me if it's TACoS"); `management.acos_target_pct` → observational (report ACoS as-is, don't flag vs target; "no ACoS target configured — set with `mixshift brand config <brand-slug>`"); **check the target's provenance via `management.acos_target_source` (in the context snapshot, and resolvable via `mixshift brand context resolve`): `default` means a bootstrap placeholder, not the brand's own number. Treat it as unconfirmed: either the user confirms it on the Step 1.5 card or you run observational and label the value "bootstrap default, not from your data". If the field is ABSENT (context written before provenance existed), do NOT downgrade to observational, because the value may be a genuinely set target: keep normal flagging, label the target "unverified", and ask the user to confirm it once on the Step 1.5 card. A card confirm, or an explicit `mixshift brand config` edit (which stamps `acos_target_source: user`), settles it permanently**; `posture.stance` → `scale`; the bid thresholds → resolved in Step 1.5 (your set value, else derived from `acos_target`, else a fixed fallback — labeled). Load the non-threshold fields in one call via `mixshift brand context resolve <brand-slug> --json` — each carries `{value, source, fetched_at}` (`source: context` = ✓ confirmed, `brain` = ⊙ pre-filled; `null` = use the default above).

### Step 1.5 — Confirm calibration

Get this run's knobs (and let the user sharpen them) via the confirm card:

```bash
mixshift skill config mx-keyword-bid-health --brand <brand-slug> --json
```

The show command above returns `confirmation.fields[]`, one entry per manifest field (find yours by `field.id`). Its `effective_value` is the calibration layer's internal [0,1] fraction, useful only for the confirm card display, not the shape this skill consumes. After the user confirms or edits below, resolve the working values from `effective_config` in that `--apply` response instead: percent fields come back denormalized to whole numbers there (e.g. `22` = 22%), matching every formula in this skill. `scale_threshold_pct`, `pullback_threshold_pct` (bid math thresholds) and `acos_target` (reference ACoS, an optional override of the brand target) resolve this way. Each is seeded from brand context where set, else absent.

Show the user the card — it lists every field with its source, and on a brand's FIRST run it leads with a `capture_note` nudging the top unset fields. They can:
- **confirm / defer** → run on the shown values: `mixshift skill config mx-keyword-bid-health --brand <brand-slug> --apply '{"action":"confirm"}' --json`
- **edit** → e.g. `... --apply '{"action":"edit","edits":{"pullback_threshold_pct":"50"},"save":true}' --json`. A shared field (`acos_target`) is proposed for brand-wide promotion (recorded for review); the bid thresholds persist to this skill.

**Both thresholds are ACoS levels, not offsets from the target.** `scale_threshold_pct: 21` means "keyword ACoS below 21%", and `pullback_threshold_pct: 45` means "keyword ACoS above 45%". Older brand templates described them as "% above/below target" and shipped 50/50, so some brands saved offsets (mx-ops#409). When the values read like offsets (scale at or above pullback, or pullback below the ACoS target), the show response carries `confirmation.threshold_check` with `warnings[]`, and the card shows them. If `threshold_check.reconfirm_required` is true, a plain `confirm` returns `validation_failed` with those warnings. Show the user each `warnings[].message` and ask once:
- **fix** → edit the thresholds to the ACoS levels they meant (the message suggests target × 0.7 / × 1.5), with `"save":true`;
- **keep** → run on the values as they are: `--apply '{"action":"confirm","acknowledge_warnings":true}'`. That records the kept values, so the card does not ask again for the same values.
Never pick for the user and never rewrite their values yourself. When the user kept flagged values, say so in the Bottom Line (for example "pullback 20% is below the 30% target: kept by you").

**Resolve the working thresholds (whole-number percents) from `effective_config` (the `--apply` response):**
- `pullback_threshold_pct`: if present, use it; else `acos_target × 1.5`; else (no target) `45` (45%). Label any default in the Bottom Line ("default, set to sharpen").
- `scale_threshold_pct`: if present, use it; else `acos_target × 0.7`; else `30` (30%). Label any default.
- `acos_target` — if absent, run observational (report ACoS as-is, do not flag vs target) per Step 1. If it is present only via the bootstrap placeholder (`management.acos_target_source: default` in the context snapshot) and the user has not confirmed it on this card, treat it as absent for flagging purposes and say so: thresholds derived from an unconfirmed placeholder must be labeled, never presented as the brand's target. If `acos_target_source` is absent entirely (pre-provenance context), keep normal flagging but label the target "unverified" and ask for a one-time confirmation on this card.
- `min_evidence_clicks` (whole number of clicks): if present, use it; else `10`. Label the default in the Bottom Line ("evidence floor: 10 clicks, default, set to sharpen").
- `min_evidence_cpo_multiple` (a multiple, e.g. `2` = 2×): if present, use it; else `2`. Label the default the same way. Together these two are the **minimum-evidence floor** for zero-order keywords (Step 3).

**Product-level ACoS targets.** When the `--apply` response also carries `product_acos_targets` (only when the brand set per-ASIN or per-SKU targets in Brand Context; `mixshift brand context resolve <brand-slug> --json` shows the same map), judge each keyword against its own product's target: `by_asin[ASIN]`, else `by_sku[SKU]`, else `acos_target`. Every value is a whole-number percent, like `acos_target`. A keyword's products are the brand's ASINs or SKUs advertised in its ad group, where this skill's data names them. If every product on the keyword lands on the same target, use it in the Excess Spend formula and the buckets. If they differ (a mixed campaign or ad group), or the data does not name the keyword's products, use `acos_target` and mark that keyword "brand target used" with the reason; do not split its spend and sales between products. Where `pullback_threshold_pct` or `scale_threshold_pct` is derived from the target (the brand did not set it), derive it from the keyword's own target; a threshold the brand set stays as set. Label each verdict with the target it used (for example "25%, ASIN target" or "20%, brand target"). A product target is the brand's own number even when `acos_target` is absent or only a placeholder, so judge those products against it and run the rest as `acos_target` says above. Name any entries in `product_acos_targets.skipped` once in the Bottom Line: they could not be read, so those products used the brand target. When `product_acos_targets` is absent, run on `acos_target` exactly as described above.

Never block on this step — confirm-as-is is always available (after the one-time threshold answer above, when the card asks for it).

### Step 2 — Run prefetch

```bash
mixshift prefetch --brand <brand-slug> --skill mx-keyword-bid-health
```

Executes:
- **KBH-01** — T-30 keyword performance (spend, ad sales, ACOS, conversions, clicks, cpc_t30)
- **KBH-01a** — T-7 keyword performance (same columns, _t7 suffix)
- **KBH-02** — Current bid + Amazon bid guidance (SuggestedBid, BidRangeStart, BidRangeEnd) per enabled keyword
- **KBH-03** — Lifetime keyword performance
- **KBH-04** — Coverage denominator: trailing-30d spend on enabled campaigns by targeting surface (`surface`, `in_kbh_scope`, `spend_t30`, `campaigns`)

Artifacts:
- `~/.mixshift/clients/<brand-slug>/runs/mx-keyword-bid-health/<date>/data.json` — full machine-readable
- `~/.mixshift/clients/<brand-slug>/runs/mx-keyword-bid-health/<date>/data.md` — capped markdown summary

Read `data.md` for analysis. If any query failed (exit code 2), surface the failing IDs + friendly errors and stop. The one exception is KBH-04: when it is the only failed query, continue the review and print the coverage line as "Coverage: not measured (KBH-04 failed: <error>)".

### Step 2.5 — Coverage (what this review covers)

This review reads keyword targets only, so state how much of the account's spend that is. From KBH-04 (one row per surface):
```
total_spend      = SUM(spend_t30)                           # every surface
reviewed_spend   = SUM(spend_t30 WHERE in_kbh_scope = 1)    # sp_keywords, sb_keywords, other_keywords
not_reviewed     = total_spend - reviewed_spend
spend_reviewed_pct     = round(100 × reviewed_spend / total_spend, 1)
spend_out_of_scope_pct = round(100 × not_reviewed / total_spend, 1)
```
Name each not-reviewed surface in plain words: `sp_auto_targets` "SP auto targets", `sp_product_targets` "SP product targets", `sb_theme_targets` "SB theme targets", `sb_product_targets` "SB product targets", `sd_targets` "SD targets", `keywords_vcpm` "keywords billed by impression", `other_targets` "other targets".

**Coverage line** (print it exactly in this shape; list only surfaces with spend, largest first):
```
Reviewed: SP and SB keywords, X% of trailing-30d enabled-campaign spend ($A of $T). Not reviewed: Y% ($B): SP auto targets $..., SP product targets $..., SD targets $....
```
- When `not_reviewed` is 0: "Reviewed: SP and SB keywords, 100% of trailing-30d enabled-campaign spend ($T)."
- When KBH-04 returns no rows (no enabled-campaign spend in the window): "Coverage: no enabled-campaign spend in the last 30 days." Leave both percentages out of the sidecar.
- Cross-check: `reviewed_spend` should equal the total of KBH-01 `spend_t30` (same rows, same window). If they differ by more than 1%, add "(coverage figures differ from the keyword table by Z%)" to the line.

The coverage line informs; it never changes a bucket, a recommended bid or the verdict (Step 7). Campaign types with no target rows (Full-Funnel, Review Requests, Sponsored TV) are not in this spend.

### Step 3 — Classify keywords

For each keyword, join the four keyword query outputs (KBH-01, KBH-01a, KBH-02, KBH-03; KBH-04 is the coverage denominator and is not joined) on `(KeywordText, MatchType, CampaignName, AdGroupName)` and classify. `MatchType` arrives lowercase from every KBH query (normalized with `LOWER()` at the SQL layer, because the two warehouse source tables disagree on letter case; an exact-case join across them matches zero rows). If you write any ad-hoc variant of these queries, apply the same normalization before joining.

**Minimum-evidence floor (zero-order keywords) — apply BEFORE the Excess Spend formula.** A keyword with no ad sales in T-30 has no ACoS to judge, so one or two unlucky clicks must not count as a bleed. Compute once per run:
```
account_aov  = SUM(adsales_t30) / SUM(conversions_t30)        # all reviewed keywords; null if no conversions
target_cpo   = account_aov × acos_target / 100                # the spend one order "should" cost at target
                                                               # (use the keyword's own product target when
                                                               #  Step 1.5 resolved one for it)
```
Then, for each keyword with `adsales_t30 == 0` (no order in T-30):
```
evidence_met = clicks_t30 ≥ min_evidence_clicks                          (Step 1.5; default 10)
           AND spend_t30  ≥ min_evidence_cpo_multiple × target_cpo       (Step 1.5; default 2×)
if target_cpo is null (no acos_target, or no conversions on the account):
    evidence_met = clicks_t30 ≥ min_evidence_clicks                      (label: "spend test skipped, no target cost per order")
```
- **evidence_met** → the keyword continues to the High ACOS test below, where "no ad sales" still means all of its spend is excess.
- **NOT evidence_met** → route it to the **Watch bucket** (below). It is never a cut candidate this run, whatever its spend percentile. Its Rationale names the reason, e.g. "Watch: 0 orders on 4 clicks / $3.10; floor is 10 clicks and $16.00 (2× target cost per order)".

Keywords with at least one ad sale are unaffected by the floor: their ACoS is real evidence.

**Excess Spend formula:**
```
excess_spend = spend_t30 - (adsales_t30 × acos_target / 100)   # acos_target from Step 1.5 (whole %)
if adsales_t30 == 0: excess_spend = spend_t30                    # only reached when evidence_met (above)
```

**High ACOS bucket — bid CUT candidates:**
```
Flag if: spend_t30 ≥ p25(spend_t30)         (only material-spend keywords)
     AND acos_t30 > pullback_threshold_pct   (from Step 1.5; a zero-sales keyword counts as above it)
     AND (adsales_t30 > 0 OR evidence_met)   (zero-order keywords under the floor go to Watch instead)
```
Sort by `excess_spend DESC`. Top 20 to summary table.

**Watch bucket — zero-order keywords under the evidence floor (no bid action):**
```
Flag if: adsales_t30 == 0
     AND NOT evidence_met
     AND spend_t30 ≥ p25(spend_t30)          (the same materiality gate as High ACOS)
     AND spend_t7 > 0                         (spend_t7 == 0 routes to Dormant, below)
```
Sort by `spend_t30 DESC`. Top 20 to summary table. Rec Bid is always "--": no cut until the keyword reaches the floor.

**Scale Opportunity bucket — bid RAISE candidates:**
```
Flag if: acos_t30 < scale_threshold_pct   (from Step 1.5)
     AND conversions_t30 ≥ 3
     AND spend_t30 ≥ p25(spend_t30)
```
Sort by `adsales_t30 DESC`. Top 20 to summary table.

**Dormant bucket — pause/evaluate candidates:**
```
Flag if: spend_t7 == 0 (or null)
     AND spend_t30 > spend_floor (default $5)
```
Sort by `spend_t30 DESC`. Top 20 to summary table. **Routing rule: any keyword with spend_t7==0 goes here regardless of T-30 ACOS.**

### Step 4 — Compute recommended bids

**Rec Bid (High ACOS — cut):**
```
cut_ratio = clamp(excess_spend / spend_t30, 0, 1) × posture.multiplier
```

**T-7 pace gate (uses the KBH-01a numbers already pulled).** A cut on a keyword whose spend is already falling can push it out of the auction, so compare its last-7-day daily spend with its 30-day daily pace before applying the cut:
```
pace_ratio = (spend_t7 / 7) / (spend_t30 / 30)       # 1.0 = spending at its T-30 pace

if pace_ratio < 0.50:   cut_ratio = 0                 # SKIP: Rec Bid "Hold", Rationale
                                                      #   "Cut skipped: T-7 spend already falling (X% of T-30 pace)"
elif pace_ratio < 1.00: cut_ratio = cut_ratio × pace_ratio
                                                      # SOFTEN: Rationale
                                                      #   "Cut softened: T-7 spend at X% of T-30 pace"
else:                   cut_ratio unchanged           # spend steady or rising: full cut

rec_bid = current_bid × (1 - cut_ratio)
```
A skipped keyword stays in Table 1 (it is still a High ACOS keyword) with Rec Bid "Hold", and still counts in `pullback_count`; count it in `pace_skipped_count` too, and softened rows in `pace_softened_count`. Its excess spend still counts toward the total. Keywords with `spend_t7 == 0` never reach this gate: they are Dormant. The gate scales whatever `cut_ratio` the sizing above produces, so it applies on top of any later change to how a cut is sized.

**Rec Bid (Scale — raise):**
```
rec_bid = current_bid × (1 + 0.20 × posture.multiplier)
```

**Headroom rule for nonbrand keywords at the bid range ceiling:**
```
if NOT brand_match(KeywordText, brand_terms):
    headroom_pct = (current_bid - cpc_t7) / current_bid
    if headroom_pct > 0.15:
        hold (do not raise — headroom is the constraint, not the bid)
```

Brand keywords ignore Amazon's suggested range as a floor/ceiling.

**Brand classification:** case-insensitive substring match of KeywordText against the canonical + variant strings in `brand_terms`.

### Step 5 — Apply structural events

For each flagged keyword, check `structural_events[]` for currently-active entries that overlap the keyword's campaign / item group:
- Active price test → annotate "(price test active)" on High-ACOS rows; do NOT suppress
- Recent bid change → annotate "(attribution settling)" on scale rows
- Active promotion → annotate on High-ACOS rows
- Stockout → annotate on Scale rows (conversions may be artificially low)

Annotations color the recommendation; they do not zero it out.

### Step 6 — Compose output

Start the output with the header, and put the coverage line from Step 2.5 in it, right under the account and run date, before any table.

Four tables, each capped at top 20 by sort key. Show all columns; right-align numerics.

**Table 1 — High ACOS (bid cut candidates):**

| Keyword | Match | Campaign | Ad Group | Spend T-30 | Spend T-7 | Clicks T-30 | Sales T-30 | ACOS T-30 | Conv T-30 | Current Bid | Rec Bid | Excess Spend | Note |

The Note carries the T-7 pace gate outcome when it applied ("Cut skipped: ..." or "Cut softened: ...", Step 4).

**Table 2 — Scale Opportunities (bid raise candidates):**

| Keyword | Match | Campaign | Ad Group | Spend T-30 | Sales T-30 | ACOS T-30 | Conv T-30 | Current Bid | Rec Bid | Headroom % | Note |

**Table 3 — Dormant Keywords:**

| Keyword | Match | Campaign | Ad Group | Spend T-30 | Spend T-7 | ACOS T-30 | Conv T-30 | Days Since Last Spend | Note |

**Table 4 — Watch List (zero orders, under the evidence floor; no bid action):**

| Keyword | Match | Campaign | Ad Group | Spend T-30 | Spend T-7 | Clicks T-30 | Floor (clicks / spend) | Current Bid | Note |

The Note names what is missing, e.g. "Watch: 4 of 10 clicks; $3.10 of $16.00".

### Worked example — evidence floor and T-7 pace gate

Inputs: `acos_target` 25, `pullback_threshold_pct` 37.5 (derived), posture multiplier 1.0, floor at its defaults (10 clicks, 2×). Across the account, T-30 ad sales are $40,000 on 1,250 conversions, so `account_aov` = $32.00 and `target_cpo` = $32.00 × 25 / 100 = $8.00; the spend floor is 2 × $8.00 = $16.00. Say `p25(spend_t30)` = $2.50.

| Keyword | Clicks T-30 | Spend T-30 | Sales T-30 | Spend T-7 | Evidence floor | T-7 pace | Outcome |
|---|---:|---:|---:|---:|---|---:|---|
| A "steel water bottle" | 1 | $3.10 | $0 | $0.90 | not met (1 < 10 clicks) | n/a | **Watch**, Rec Bid "--". Before this rule: a full 100% × 1.0 cut |
| B "insulated tumbler" | 14 | $18.20 | $0 | $4.20 | met (14 ≥ 10, $18.20 ≥ $16.00) | (4.20/7)/(18.20/30) = 0.99 | High ACOS, excess $18.20, cut_ratio 1.0 × 0.99 = 0.99, "Cut softened: T-7 spend at 99% of T-30 pace" |
| C "kids bottle" | 22 | $26.40 | $0 | $1.40 | met | (1.40/7)/(26.40/30) = 0.23 | High ACOS, cut skipped: Rec Bid "Hold", "Cut skipped: T-7 spend already falling (23% of T-30 pace)" |
| D "bottle with straw" | 30 | $45.00 | $90 | $12.00 | n/a (has sales) | (12/7)/(45/30) = 1.14 | ACoS 50% > 37.5%: excess = 45 − 90 × 0.25 = $22.50, cut_ratio 0.50, full cut |

Keyword A is the reported case: one click and no order used to earn the full cut. It now sits on the Watch List until it reaches 10 clicks and $16.00 with no order.

### Step 7 — Compute verdict

Watch-list keywords are not pullbacks and do not count toward the verdict. Neither does coverage (Step 2.5): the verdict is about the keywords reviewed, and the coverage line says how much of spend that is.

```
total = pullback_count + scale_count
if keywords_reviewed < 5:           verdict = OBSERVATIONAL
elif pullback_count > total × 0.50: verdict = RED
elif pullback_count > scale_count:  verdict = YELLOW
else:                               verdict = GREEN
```

### Step 8 — Bottom Line

Open with the coverage line from Step 2.5, as written there, so the verdict is never read as a review of the whole account.

Then three sentences:
1. **Bid cut totals** — "X keywords flagged for bid cuts. $Y in excess spend at risk."
2. **Scale opportunities** — "Z keywords with proven efficiency available for bid raises ($W ad sales)."
3. **Dormant counsel** — "K keywords went dark in T-7 with prior material spend — review for pause."

Then one line on the evidence gates, when either applied: "W zero-order keywords are on the Watch List (under the evidence floor of N clicks and $F); S cuts skipped and T softened because T-7 spend was already below the T-30 pace." Label the floor as a default when it is one.

Add up to two sentences referencing:
- Week-over-week drift if prior-run sidecar exists (e.g., "Pullback count up from 12 last week to 18.")
- Active structural events that should temper interpretation
- Narrative.md cues (current quarter posture, etc.)

### Step 9 — Self-Review

- [ ] Coverage line (Step 2.5) in the header and the Bottom Line, with both the reviewed and the not-reviewed share of trailing-30d enabled-campaign spend
- [ ] All four buckets surfaced (or explicitly noted empty)
- [ ] Minimum-evidence floor applied before "no ad sales = all spend is excess": no zero-order keyword under the floor has a cut
- [ ] T-7 pace gate applied to every cut; each skipped or softened row says so in its Note
- [ ] Excess Spend formula applied with the resolved acos_target (Step 1.5)
- [ ] Pullback / scale thresholds from the calibration card (Step 1.5); any derived/fallback default labeled
- [ ] Headroom rule applied to nonbrand scale candidates
- [ ] Brand keywords classified using brand_terms (not hardcoded brand strings)
- [ ] Structural events annotated, not used to suppress
- [ ] Dormant routing: spend_t7==0 with material T-30 spend
- [ ] No em dashes in output

### Step 10 — Emit Run Sidecar

After delivery, write a structured JSON sidecar capturing this run's inputs and headline outputs. Sidecars live at `~/.mixshift/clients/<brand-slug>/runs/mx-keyword-bid-health/<data-date>-<run-id>.json`.

Compose the input JSON (write to a temp file, then invoke the harness):

```jsonc
// /tmp/kbh-sidecar-input.json
{
  "skill": "mx-keyword-bid-health",
  "skill_version": "0.7.0",
  "brand_slug": "<brand-slug>",
  "run_kind": "per_account",
  "data_date": "YYYY-MM-DD",   // T-1 (yesterday) for daily-recency analyses
  "verdict": "GREEN|YELLOW|RED|OBSERVATIONAL",
  "context_snapshot": {
    "account_type": "SC|VC",
    "seller_id": 0,
    "primary_metric": "ACOS|TACOS",
    "acos_target_pct": 20,
    "attribution_window_days": 14,
    "posture_stance": "scale|efficiency|defend|clear_bleed",
    "posture_multiplier": 0,
    "bid_health_pullback_threshold_pct": 30,
    "bid_health_scale_threshold_pct": 15,
    "min_evidence_clicks": 10,
    "min_evidence_cpo_multiple": 2
  },
  "headline_metrics": {
    "keywords_reviewed": 0,
    "pullback_count": 0,
    "scale_count": 0,
    "dormant_count": 0,
    "watch_count": 0,
    "pace_skipped_count": 0,
    "pace_softened_count": 0,
    "total_excess_spend": 0,
    "scale_adsales_t30": 0,
    "dormant_spend_t30": 0,
    "spend_reviewed_pct": 0,       // Step 2.5; leave out when coverage was not measured
    "spend_out_of_scope_pct": 0    // Step 2.5; leave out when coverage was not measured
  },
  "sql_calls": [
    {"id": "KBH-01",  "params": {"seller_id": 0, "run_date": "YYYY-MM-DD", "lookback_days": 30}},
    {"id": "KBH-01a", "params": {"seller_id": 0, "run_date": "YYYY-MM-DD"}},
    {"id": "KBH-02",  "params": {"seller_id": 0}},
    {"id": "KBH-03",  "params": {"seller_id": 0}},
    {"id": "KBH-04",  "params": {"seller_id": 0, "run_date": "YYYY-MM-DD", "lookback_days": 30}}
  ],
  "artifacts": {
    "report_html_path": "<path-to-rendered-output>"
  }
}
```

Then write it:

```bash
mixshift sidecar write --input-file /tmp/kbh-sidecar-input.json
```

**Verdict rule:** see Step 7.

Sidecars accumulate read-only for retrospective inspection. Compare the current file with the most recent prior run when drift context matters.

---

## Key Constraints

- **Prefetch is the only data path** — no inline SQL, no general Amazon knowledge supplements
- **Excess Spend uses brand's `acos_target_pct`** — not hardcoded
- **Pullback and scale thresholds from `bid_health`** — never hardcode percentiles
- **Brand keywords ignore Amazon range constraints**
- **Structural events annotate, never suppress**
- **Dormant routing is absolute** — spend_t7==0 with material T-30 spend always routes here regardless of T-30 ACOS
- **No cut without evidence** — a zero-order keyword under the minimum-evidence floor goes to the Watch List, never to a cut
- **No full cut on falling spend** — the T-7 pace gate skips or softens a cut when T-7 daily spend is below the T-30 pace
- **Top 20 per bucket in output** — full row data lives in `data.json`
- **Coverage is always stated** — every output carries the Step 2.5 coverage line (reviewed and not-reviewed shares of trailing-30d enabled-campaign spend); it never changes a bucket, a bid or the verdict

## Output Format

1. Header (account, run date, coverage line, posture, pullback/scale thresholds, evidence floor)
2. Table 1: High ACOS (bid cuts, top 20)
3. Table 2: Scale Opportunities (bid raises, top 20)
4. Table 3: Dormant Keywords (top 20)
5. Table 4: Watch List (top 20)
6. Summary metrics + verdict
7. Bottom Line with structural-event and WoW drift context

## Live bid refresh (optional, requires Ads API access)

The bids and Amazon guidance in the KBH data pull are warehouse values and can
lag the live account. Before you finalize verdicts or build a change set, you
can optionally refresh both from the Ads API. This is a read step; nothing is
mutated. If the user has not asked for live data and the warehouse pull is
recent, the standard flow is fine.

1. Refresh CURRENT bids. Call `sp.list_keywords` with a filter body of the
   keyword ids you are reviewing:
   `mixshift ads call sp.list_keywords --legacy-seller-id <id> --body-file kw-filter.json --json`
   where `kw-filter.json` is `{ "keywordIdFilter": { "include": ["...", "..."] } }`.
   Use the live `bid` as the before-bid. Never apply a change against a stale
   warehouse before-bid: if the live bid differs from the KBH `current_bid`,
   flag that row and recompute its recommended bid off the live value.
2. Refresh SUGGESTED ranges. Call `sp.bid_recommendations` once per
   (campaignId, adGroupId) pair, one ad group per call: group the flagged rows
   by ad group first. Body:
   `{ "campaignId": "...", "adGroupId": "...", "recommendationType": "BIDS_FOR_EXISTING_AD_GROUP", "targetingExpressions": [ { "type": "KEYWORD_EXACT_MATCH", "value": "..." } ] }`
   with at most 100 expressions per call. These live ranges are fresher than
   the warehouse SuggestedBid and should replace it where present.
3. Failures degrade gracefully. On `ads_not_configured`, `throttled`, or any
   other error, skip the refresh for that batch, note that live values were
   unavailable, and fall back to the warehouse bids and guidance. A failed
   refresh never blocks the review.

For the general Ads API surface (exports, other recommendations, live state),
see mx-amazon-ads.

## Applying bid changes (optional, requires explicit user confirmation)

The verdict tables are recommendations. When the user asks to apply some or
all bid changes, use the audited Ads write surface instead of manual entry:

1. Build the change set from the rows the user selected. `sp.update_keywords`
   takes `{ "keywords": [ { "keywordId": "...", "bid": <new bid> } ] }`. Use
   each row's keyword id from the KBH data pull; if a row carries only
   campaign/ad-group/keyword text, resolve the id first via
   `mixshift ads call sp.list_keywords` with a filter body.
2. Dry-run it (the default; nothing reaches Amazon):
   `mixshift ads call sp.update_keywords --legacy-seller-id <id> --body-file changes.json --json`
3. Show the user the preview AND the `before_state` snapshot (current bids),
   then ask for explicit confirmation of this exact change set. Never skip
   this step, and never include bids that were not in the confirmed table.
4. Only after the user confirms — in a SEPARATE turn, having seen the dry-run — re-run the SAME command with `--commit`. The user's original request (even a specific one) is NOT commit authorization: it authorizes the dry-run, not the mutation; never run the dry-run and the `--commit` in the same turn.
   Report per-item success/error counts and the `audit_id`.

Hard rules: never pass `--commit` without the user's confirmation of this
specific change set; cap change sets at 200 items per call (split larger
sets); on `insufficient_scope` the credential cannot write, so hand the user
the change list for manual application instead.

## Telemetry (required)

At the START of this skill, run:

```bash
mixshift telemetry emit skill.invoked --skill mx-keyword-bid-health
# If natural-language trigger matched (NOT a /slash command), also run:
mixshift telemetry emit skill.trigger_phrase_matched --skill mx-keyword-bid-health --trigger-phrase "<the user's exact phrase>"
```

At the END of this skill, run:

```bash
mixshift telemetry emit skill.completed --skill mx-keyword-bid-health --outcome <ok|failed|deferred|skipped>
```

Outcomes: `ok` (skill ran cleanly), `failed` (CLI errored or prereq missing), `deferred` (paused waiting for user input that didn't come back), `skipped` (user opted out or prereq guard fired).
