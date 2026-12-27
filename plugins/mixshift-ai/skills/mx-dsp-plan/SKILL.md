---
name: mx-dsp-plan
description: >
  Plan a month or quarter of Amazon DSP that is aimed at defined customer
  stages and personas and measures what it adds, using Amazon Marketing
  Cloud. Checks the AMC datasets the plan needs, reads what the DSP account
  and the brand already run, audits past DSP (including where it actually
  served), sets the success bar from the brand's own margins, profiles
  customer pools and the traits that set buyers apart, writes a plan page
  that leads with the bottom line (lines, budgets, landing pages, a holdout
  that shows what DSP added, read dates), and builds the AMC audiences behind
  it, previewed and created only on your yes. Records the plan in brand
  context. Builds nothing in DSP itself: the line build goes to
  mx-amazon-dsp. Requires brand context.
metadata:
  version: "0.1.2"
  author: "MixShift"
trigger_phrases:
  - plan dsp
  - build a dsp plan
  - dsp plan for next month
  - plan next quarter's dsp
  - measurable dsp plan
  - dsp holdout plan
  - who should dsp target
  - dsp personas
  - customer personas from amc
  - amc personas
  - dsp audience plan
  - dsp strategy
  - plan dsp with amc
---

# DSP Plan with AMC

> Invocation note: run `mixshift` commands via the Bash tool. The command is normally on PATH, registered by the plugin session hook. If `mixshift` is not found, run the same arguments through `node "$MIXSHIFT_CLI"`. If that variable is also unset (normal in Cowork, which does not run the session hook), scan for the bundled CLI with `find / -maxdepth 9 -type f -path '*/harness/dist/cli.js' 2>/dev/null`. **If that returns more than one path, take the highest version, not the first line.** A machine keeps every version it has ever installed. Skip any path under a `.trash` folder, and read each remaining copy's version from `.claude-plugin/plugin.json` in its plugin folder (the path minus `/harness/dist/cli.js`), not from the path text and not by running it: many paths carry no version, and text order is not version order (as text, `0.8.10` sorts before both `0.8.9` and `0.9.0`). Set `MIXSHIFT_CLI` to the path you picked, then run every command as `node "$MIXSHIFT_CLI" <args>`. If both `mixshift` and `$MIXSHIFT_CLI` come back empty that does NOT mean the plugin is missing. Its CLI ships inside the plugin directory (an ID-named folder that a PATH or npm check will not reveal), which the scan locates. Say the CLI could not be found only after the scan has run to the end and printed no path; a scan that timed out or was stopped has not finished, so run it again before concluding anything. A `not_authenticated` error, or "No credentials found", means the CLI ran and the user is not signed in (normal in every fresh Cowork sandbox): that is a sign-in, so use the `mx-auth-login` skill (Path A, device-init), and never report the plugin, its CLI or the connector as not installed. **In a resumed conversation, resolve the CLI again this way; never reuse an absolute `cli.js` path from earlier turns.** The plugin may have updated since, and an old path keeps running the old version.

## Bottom line

This skill turns a DSP budget for a period into a plan where every dollar is
aimed at a named customer stage and persona, and every line can be measured
against shoppers who were held back. The user ends with four things:

1. **A plan page the client can approve**, written bottom line up front.
2. **The AMC audiences behind each line**, sized, previewed and created only
   after the user says yes.
3. **A measurement design**: one holdout, the bar each line must clear, and
   the dates the results are read.
4. **A record in brand context**: the plan, the audience definitions and the
   SQL, so the next period starts from this one.

Nothing in DSP is built or changed here. Building the orders and line items is
`mx-amazon-dsp`, created paused. Every AMC audience write goes through
`mx-amazon-amc` rules: preview first, commit only on an explicit yes.

Write everything this skill produces bottom line up front (BLUF): the page
opens with the conclusion and the decision needed, every section heading
states its point, and every section's first sentence is its conclusion. The
same goes for what you say in chat.

## What is fixed and what the user shapes

| Fixed by this skill (same for every brand) | Shaped by the user or discovered for the brand |
|---|---|
| The phases below and their order | Budget, period and markets |
| Stage definitions (PROSPECT, CONSIDER, NEW, REORDER, XSELL, LOYAL, WINBACK) | Product lines and pack sizes (from item labels, sub-brands or titles) |
| How pools are profiled and how traits are indexed | Which personas exist: discovered from the brand's own data each time, then named in the user's words |
| The holdout design and the read schedule | Economics: contribution margin, new-buyer value, any blended target |
| How audiences are sized, checked, previewed and built | Category, brand and competitor search terms (brand context or the user) |
| The plan page structure (BLUF) | Naming prefix and codes; an existing naming pattern wins |
| The traps in `references/traps.md` | Which optional steps to run (each discloses its time and cost) |
| | Landing pages: which brand store pages exist or are planned |
| | Creative: what exists, what the brand can make, what policy allows |

Never carry one brand's personas, lines, numbers or names into another brand's
plan. Every figure on the page comes from the brand's data or the user.

## Telemetry (required)

At the START of this skill, run:

```bash
mixshift telemetry emit skill.invoked --skill mx-dsp-plan
# If a natural-language trigger matched (NOT a /slash command), also run:
mixshift telemetry emit skill.trigger_phrase_matched --skill mx-dsp-plan --trigger-phrase "<the user's exact phrase>"
```

At the END (when the plan is delivered, or the user stops), run:

```bash
mixshift telemetry emit skill.completed --skill mx-dsp-plan --outcome <ok|failed|deferred|skipped>
```

Outcomes: `ok` (a plan page was delivered, audiences previewed or built),
`failed` (no AMC instance, or the required datasets are missing and the user
cannot subscribe), `deferred` (waiting on AMC runs, a subscription, or the
user's decisions), `skipped` (the user wanted a different skill).

## Hard rules

- **Preview before every write; commit only on an explicit yes.** AMC
  audience creates, updates and deletes, brand-context pushes of decisions,
  and any rename or relabel of live campaigns or line items. Renaming is a
  write: show the full old-to-new mapping first.
- **Check where DSP served before judging a tactic.** Filter every DSP read to
  the brand's country (`iso_country_code` on `dsp_impressions`). A tactic whose
  spend served mostly outside that country is unproven, not failed. Never write
  that targeting existed (location, audience, anything) unless the account
  shows it did.
- **Economics come from the brand,** from brand context or the user, never from
  benchmarks. If no margin is known, ask before setting any bar.
- **Disclose time and cost before long queries** (table in Phase 5) and let the
  user decide. Never start the population baseline without saying it can take
  about three hours of AMC time.
- **Customer lists stay aggregate.** An uploaded customer list (for example a
  D2C export) is only ever counted, never output or saved row by row.
- **Personas must beat the average shopper** before they become targeting. A
  trait that only beats your own buyers (or only beats category shoppers) can
  shape the message, not the audience. See the worked trap in
  `references/traps.md`.
- **One holdout, excluded everywhere.** A per-line holdout leaks through any
  line that cannot take exclusions. Use one holdout audience on every line;
  automated campaigns that cannot take it (Performance+) sit out the period or
  the read is labeled as diluted.
- **Client-facing copy:** bottom line up front, plain words, no em dashes, and
  follow the user's own writing-style skill when one is installed.

## Phase 0: Readiness

**BLUF: confirm the AMC instance, the datasets the plan needs, and the brand
context before any analysis; tell the user what each missing dataset costs the
plan and where to subscribe.**

1. **Brand context.** Load the brand's `context.yaml`. Read
   `management.primary_metric` and targets, `goals`, `accounts[].amc_instance_id`,
   `brand_terms`, `campaign_structure`, `sub_brands`, `structural_events` and any
   cost or margin data. No brand context: stop and route to `mx-brand-context`.
2. **AMC instance.** Use `mx-amazon-amc`'s discovery chain. Check which brand the
   instance belongs to with `mixshift context amc-instance show <instance_id>`
   once per session; if unassigned, ask the user once before the first audience
   write (that skill's "Which brand an AMC instance belongs to").
3. **Datasets.** Check each table with `amc.get_data_source` on the
   measurement table (full schema back means on; "does not exist" means off).
   A listing alone proves nothing.

| Dataset (table) | What it powers | Without it |
|---|---|---|
| Amazon Retail Purchases (`amazon_retail_purchases`) | Buyer pools, repurchase timing, new-buyer value, reorder and win-back audiences | **Required.** Buyer pools fall back to ad-attributed purchases only; say so plainly |
| Audience segments (`audience_segments_amer_inmarket`, `_lifestyle`, `segment_metadata`) | Persona traits and layered audiences | **Required for personas.** The plan runs on stages only |
| All conversions, Flexible Shopping Insights (`conversions_all`) | Shoppers who viewed, carted, saved or searched without an ad; Subscribe & Save on every order; new-to-brand on every order | CONSIDER audiences see ad-exposed shoppers only; Subscribe & Save falls back to the warehouse |
| Brand store (`amazon_brand_store_page_views`, `_engagement_events`) | How store landing pages perform; store-visitor and video-viewer audiences | No store-page evidence; landing advice is generic |
| Prime Video viewing (`pv_streaming_events_feed`) | Reach of streaming TV among known shoppers | Skip; it rarely separates personas |
| Publisher insights (`publisher_impressions`) | Only DSP deals bought through Amazon Publisher Cloud with outside publishers | Skip unless the brand buys those deals |
| Sponsored ads traffic, DSP impressions (free) | Search pools, reach, delivery country | Always present |

   When a needed dataset is off, tell the user to open the Paid features tab in
   their AMC console. Amazon Retail Purchases and Flexible Shopping Insights are
   free to subscribe, per instance, for eligible advertisers (`mx-amazon-amc`,
   step 4). For the others, the console shows the current terms. Never promise a
   price.

## Phase 1: Set the bar

**BLUF: decide what a line must earn before planning any line.**

- Contribution margin before ads (brand context or the user) gives break-even:
  extra sales needed per $1 = 1 / contribution.
- Year-one value of a new Amazon buyer: from Retail Purchases, first-time buyers
  in a past year, year-one revenue per buyer times contribution. That is the most
  to pay for the next new customer. Show it by first-purchase month; the period
  being planned may be worth more or less than average.
- A blended target (average cost per new buyer across the program) if the brand
  has one.
- Write the bar in the user's words and keep it on the page.

## Phase 2: Read what exists

**BLUF: map what the brand already runs to stages and personas, so the plan
builds on it and the gaps are explicit.**

- **DSP account** (`mx-amazon-dsp` account reads): orders, line items, the
  audiences each targets, Performance+ campaigns (automated; they cannot take
  audience exclusions), creatives, landing pages, naming.
- **AMC audiences already on the instance** (`amc.list_audiences`): reuse, rebuild
  or retire each; note the naming pattern already in use.
- **Sponsored ads structure**: `campaign_structure`, objectives and campaign tags
  (`mx-labels`). Sponsored ads have no location targeting; only DSP does.
- **Brand store pages** (`amazon_brand_store_page_views`, `page_title`): which
  landing pages exist.
- **Output: a current-state map**, one row per existing line: stage, persona,
  audience, landing, how it is measured today. Gaps are the stages or personas
  with no line, no audience or no measurement.

## Phase 3: Audit past DSP

**BLUF: learn what DSP has earned, but only from delivery that reached the
brand's country.**

- By tactic: spend, cost per 1,000, attributed sales per $1, new-to-brand share
  (`mx-amazon-dsp` reporting, or the warehouse via `mx-data-explore`).
- Where it served: `dsp_impressions` by `iso_country_code` and `creative_type`
  (`total_cost` is in 1/100,000 of the currency). Template in
  `references/sql-templates.md`.
- Optional, for a past test: exposed vs unexposed buying in AMC, matched on prior
  purchase history.
- Attributed returns overstate what ads caused; say so, and use them to rank
  tactics, not to justify them.

## Phase 4: Demand and timing

**BLUF: put money where and when demand is, and time stage audiences to the
brand's real repurchase windows.**

- Category search volume by week around the period (Search Query Performance in
  the warehouse) and last year's sales by week.
- If geography is a lever (DSP only): each state's share of the period vs its
  share of the year, two years running.
- Repurchase timing by product line and pack size from Retail Purchases (365-day
  lookahead): share who repurchase, median days, middle half.
- Subscribe & Save share by line: `conversions_all.sns_subscription_id` when
  subscribed; otherwise warehouse orders (`PromotionIds`). Subscribers reorder on
  their own, so reorder lines exclude them.
- New-buyer value by first-purchase month (Phase 1).

## Phase 5: Pools and personas

**BLUF: profile the brand's customer pools, then find the traits that set
buyers apart, and keep only traits that beat the average shopper.**

1. **Build the stage pools** (definitions in `references/sql-templates.md`):
   buyers in 12 months, repeat buyers, one-order buyers, lapsed, due to reorder
   by line, single-line buyers by line, non-buyers who viewed, carted, saved or
   searched the brand, store visitors, and category searchers.
2. **Profile each pool**: size, DSP reach in 90 days (brand's country), search
   ad reach, brand and competitor search, and overlap with an uploaded customer
   list if one exists. Run the list overlap as its own query: joining it into
   the wide profile blanks most rows.
3. **Index traits between pools**: buyers vs category shoppers (who becomes a
   customer), repeat vs one-order (who stays), non-buyers vs buyers (who stalls).
   Keep segments that hold at least 4% of the pool; collapse duplicate segment
   names to the largest.
4. **Optional, check against the average shopper**: segment population baseline,
   normalized by each pool's median index. This is what turns a trait into a
   targeting audience.
5. **Name personas** as clusters of over-indexing traits with enough reach, in
   the user's words. Add a loyalty sign (what repeat buyers have that one-order
   buyers lack): it decides lookalike seeds and which win-back shoppers to pay for.

| Step | Typical AMC time | What it gets you |
|---|---|---|
| Pool profile | 10 to 40 minutes | Sizes, reach gaps, search behavior per pool |
| Segment membership by pool | 20 to 60 minutes | The trait index between pools |
| Population baseline (optional) | About 3 hours | Each trait against the average shopper; catches traits that only beat your own buyers |
| Prime Video by pool (optional) | 20 to 40 minutes | Streaming reach among known shoppers |
| Store page outcomes (optional) | 10 to 20 minutes | Whether story pages hold attention and what they cost in same-visit sales |

## Phase 6: The plan

**BLUF: one line per stage worth paying for, each with its audience, persona
layer, landing, budget and the bar it must clear.**

- **Lines by stage.** Size budgets to audiences (frequency cap and reach) and to
  what each stage has earned. Place each shopper in one line, in priority order.
  Exclude recent buyers from lines that would otherwise reach them.
- **Persona layers.** On prospecting, require a category audience AND a persona
  trait (DSP joins include groups with AND).
- **Landing.** Store pages explain; product pages close. Land prospecting,
  newcomer, launch and kit traffic on a matching store page; land considering,
  reorder and branded traffic on the product page; retarget store visitors who
  didn't buy within 14 days with product ads to the product page. Where it is
  unproven for the brand, split a line: half store page, half product page.
- **New buyers.** The default is to leave them alone for 14 days. A small
  welcome line that teaches how and when to use the product is a fair test,
  read on second orders.
- **What is needed to support the targeting**, listed on the page: audiences to
  build, creative per stage (product, story, education), landing pages, sponsored
  support (Sponsored Display audiences, a campaign tag for stage), the naming
  mapping, and the DSP build.
- **Naming.** AMC audiences `[Brand] | STAGE | PERSONA | rule | window`; DSP
  orders `[CODE]-STAGE-PERSONA-YYYYMM`; line items
  `[CODE]-STAGE-PERSONA-tactic-audience-creative-landing`; sponsored campaigns
  keep their names and carry the stage in a campaign tag. Reuse the brand's
  existing pattern where one exists.

## Phase 7: How success is measured

**BLUF: one holdout tells you what DSP added, line by line, against the bar
from Phase 1; attributed returns are a sanity check only.**

- **Holdout rule:** shoppers whose anchor date falls on the 5th, 10th, 15th,
  20th, 25th or 30th (about 19%). Anchor: last order day for buyers, last
  engagement day for non-buyers. Run the balance check in
  `references/sql-templates.md` before relying on it.
- **One holdout audience**, the union of held-back members across every pool,
  built once the day before the period (no refresh), excluded on every line.
  Lines whose shoppers are new every day (first-time buyers) hold out inside
  their own audience on the first-order day.
- **Per line:**

| Stage | Success metric | Bar |
|---|---|---|
| REORDER | Extra repeat purchases vs held back | Break-even per $1 |
| WINBACK | Extra reactivations vs held back | Break-even per $1 |
| XSELL | Extra second-line purchases vs held back | Break-even per $1 |
| CONSIDER | Extra purchases and new-to-brand buyers vs held back | Break-even per $1; cost per extra new buyer under the ceiling |
| PROSPECT | New-to-brand buyers per $1,000 vs a matched comparison | Cost per extra new buyer under the ceiling |
| NEW (welcome) | Second orders within 60 days; Subscribe & Save starts | Extra second orders worth more than the line cost |

- **Program:** extra sales per $1 against break-even; average cost per extra new
  buyer against the blended target.
- **Read dates:** a checkpoint mid-period; the full read a week after the period
  with purchases through its last day; a late read two weeks after that;
  welcome-line reads about 60 days on.
- **Close the loop:** record each read on the brand timeline against the plan's
  stake (`mixshift timeline corroborate`), and start the next plan from it.

## Phase 8: Build the audiences

**BLUF: size, compile-check, preview, then create on the user's yes.**

Follow `mx-amazon-amc` "Audiences" exactly (audience tables, the window is the
lookback, no date arithmetic, 2,000-shopper floor, lookalike seeds at most 90
days). Templates by stage are in `references/audience-templates.md`.

1. **Size** each audience with a reporting query on the measurement tables,
   split into the holdout and the rest.
2. **Compile-check**: wrap each audience query as
   `WITH aud AS (<query on measurement tables>) SELECT COUNT(DISTINCT user_id)`
   and submit it as a reporting dry run. The audience preview does not validate
   SQL.
3. **Preview** each with `amc.create_audience` (or `create_lookalike_audience`)
   and show the user name, destination, window, refresh, table and population.
4. **Commit on yes**, poll `amc.get_audience` across turns, fix a FAILED one in
   place, and record each `audienceExecutionId` and, once activated, its
   18-digit `dspCanonicalId` for the DSP build.
5. **Schedule the holdout build** for the day before the period if the session
   can schedule a check-in; otherwise put it on the page's timeline.

## Phase 9: The plan page

**BLUF: one page the client can read in two minutes and approve.** Structure in
`references/plan-page.md`. Publish it as a page when the session can, and keep
the HTML.

## Phase 10: Record and hand off

**BLUF: the plan, its audiences and its SQL live in brand context, so the next
period and the next person start from here.**

- Brand context: a `structural_events` entry for the plan (interpretation under
  4,000 characters, or the timeline refuses it), plus corpus files: the plan
  page HTML, the audience definitions, created ids, and the SQL used.
- Push with `mixshift context push --brand <slug>` after the user agrees.
- Hand the line build to `mx-amazon-dsp` (paused; the holdout excluded on every
  line).
- Schedule check-ins: the holdout build, the checkpoint, the full read.
- Refresh pools and personas each quarter on a rolling 12 months.

## Output template

```
✓ DSP plan for [brand], [period]: [N] lines, $[budget], bar $[x] extra sales per $1.
  → Plan page: [link]
  → Audiences: [N] previewed ([sizes]); [N] created on your yes; holdout built [date]
  → Needed before launch: [creative, landing pages, DSP build, approvals]
  → Reads: checkpoint [date], full read [date]
```
