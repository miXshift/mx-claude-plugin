---
name: mx-amazon-amc
description: >
  Run ad-hoc Amazon Marketing Cloud (AMC) clean-room SQL analytics for a
  merchant, straight from Amazon through MixShift's service, and run the
  MixShift AMC app's tested reports (the app's own SQL and definitions).
  Owns the full AMC loop: find instances, inspect data sources, write
  dialect-correct SQL, submit, poll across turns, and fetch results. Also
  the surface for the Amazon Retail Purchases dataset
  (`amazon_retail_purchases`), which covers every Amazon store purchase with
  or without an ad, over a far longer history: use it for customer lifetime
  value, revenue and repeat rate by ASIN, acquisition cohorts, and
  repeat-purchase analysis. Also builds AMC audiences, rule-based (SQL, to a
  DSP advertiser or a sponsored-ads account) or lookalike (modeled from a
  seed, to DSP), with list, status, fix and delete for failed ones.
  Reporting is read-only; creating an audience is a write, dry-run first
  and `--commit` only after the user confirms. No brand setup needed, only
  sign-in (`mixshift auth login`).
metadata:
  version: "0.7.2"
  author: "MixShift"
trigger_phrases:
  - run an amc query
  - amazon marketing cloud query
  - amc analytics
  - amc workflow
  - amc clean room
  - query amazon marketing cloud
  - list my amc instances
  - what amc instances do I have
  - amc data sources
  - submit an amc workflow
  - amc sql
  - pull retail purchases
  - amazon retail purchases
  - retail purchases data set
  - customer lifetime value
  - ltv by asin
  - purchase cohorts
  - repeat purchase analysis
  - create an amc audience
  - build an audience from amc
  - amc audience
  - lapsed buyers audience
  - dsp audience from amc
  - list my amc audiences
  - why did my amc audience fail
  - resubmit an amc audience
  - delete a failed amc audience
  - amc lookalike audience
  - create a lookalike audience
  - lookalike from my seed audience
  - prospecting audience from amc
  - move a line item to a lookalike
  - run an amc app report
  - amc app report
  - list the amc app reports
---

# Amazon Marketing Cloud (AMC) Ad-hoc Analytics and Audiences

> Invocation note: run `mixshift` commands via the Bash tool. The command is normally on PATH, registered by the plugin session hook. If `mixshift` is not found, run the same arguments through `node "$MIXSHIFT_CLI"`. If that variable is also unset (normal in Cowork, which does not run the session hook), scan for the bundled CLI with `find / -maxdepth 9 -type f -path '*/harness/dist/cli.js' 2>/dev/null`. **If that returns more than one path, take the highest version, not the first line.** A machine keeps every version it has ever installed. Skip any path under a `.trash` folder, and read each remaining copy's version from `.claude-plugin/plugin.json` in its plugin folder (the path minus `/harness/dist/cli.js`), not from the path text and not by running it: many paths carry no version, and text order is not version order (as text, `0.8.10` sorts before both `0.8.9` and `0.9.0`). Set `MIXSHIFT_CLI` to the path you picked, then run every command as `node "$MIXSHIFT_CLI" <args>`. If both `mixshift` and `$MIXSHIFT_CLI` come back empty that does NOT mean the plugin is missing. Its CLI ships inside the plugin directory (an ID-named folder that a PATH or npm check will not reveal), which the scan locates. Say the CLI could not be found only after the scan has run to the end and printed no path; a scan that timed out or was stopped has not finished, so run it again before concluding anything. A `not_authenticated` error, or "No credentials found", means the CLI ran and the user is not signed in (normal in every fresh Cowork sandbox): that is a sign-in, so use the `mx-auth-login` skill (Path A, device-init), and never report the plugin, its CLI or the connector as not installed. **In a resumed conversation, resolve the CLI again this way; never reuse an absolute `cli.js` path from earlier turns.** The plugin may have updated since, and an old path keeps running the old version.


## About the AMC surface (authoritative, do not guess)

When characterizing this capability to the user, use these facts:

- **What it is:** Amazon Marketing Cloud is Amazon's privacy-safe clean room.
  You submit an ad-hoc SQL workflow against a tenant's AMC instance and Amazon
  returns aggregated results as CSV download urls. This skill drives that whole
  loop: discovery, schema, query authoring, execution, polling, and fetching.
- **Routing:** all calls flow through the harness CLI (`mixshift ads ...`),
  which talks to MixShift's service at `mcp.mixshift.io` using the same Bearer
  token as the other MixShift surfaces (from `~/.mixshift/auth/credentials`, no
  `.json` extension). The service holds the Amazon Advertising credentials
  server-side and the single static egress IP. The plugin never holds Ads
  secrets, and Claude never sees them.
- **Auth model (different from SP-API):** AMC rides the Amazon Ads API, whose
  tokens are PER ADVERTISING LOGIN, not per seller. The service reads the
  tenant's stored advertising refresh token (keyed by the seller row's
  `idUserAccount`) and mints access tokens in memory. Nothing for the plugin to
  handle. You select the merchant the same way as every Ads surface (see
  "Merchant selection" below).
- **The AMC header model is its own thing.** Unlike the Sponsored Ads
  operations, AMC calls are NOT profile-scoped. Instead the service derives two
  headers for you: the AMC ENTITY id (an advertiser id, passed as
  `--path entityId=...`) and a marketplace id (defaults to the resolved seller
  row's marketplace, overridable with `--path marketplaceId=...`). You never set
  these as raw HTTP headers; you pass them as `--path` values and the service
  places them.
- **Reporting is read-only; audiences are the one write.** Submitting and
  running an AMC workflow mutates nothing advertiser-facing, so reporting needs
  no `ads:write` scope. An AMC audience is different: creating one activates a
  real audience on the destination advertiser account, so the five audience
  operations need `ads:write`, preview by default, and apply only with
  `--commit` after the user has confirmed the preview. See "Audiences" below.

If the user asks "where does this data come from," lead with "Amazon Marketing
Cloud, queried through MixShift's service," not a guess.

## When to use this skill

Trigger when the user wants to **run an ad-hoc AMC SQL query**, for example:

- "Run an AMC query for path-to-conversion last month"
- "What AMC instances do I have for Ridgepak?"
- "List the AMC data sources I can query"
- "Submit this AMC SQL and get me the results"
- "Build me an AMC new-to-brand overlap query"
- "What was cost per new customer for Ridgepak in November?" (an AMC app
  report answers it: run the report, see "Check the app's reports first")

And when the user wants an **AMC audience** built or managed, for example:

- "Build an audience of everyone who bought in the last 365 days and push it to DSP"
- "Create a lapsed-buyer audience: bought 180 to 365 days ago, nothing since"
- "Why did my AMC audience fail?" / "Fix it and resubmit"
- "List the audiences on this instance"

The core user stories: *"I want to run a privacy-safe SQL analysis against my
AMC clean room, on demand, and get the aggregated results back as a file I can
analyze or build on,"* and *"I want to describe an audience in plain terms and
have it built and activated on my DSP or sponsored-ads account, without
learning the clean room's rules by trial and error."*

**Do NOT use this skill** for:

- Warehouse history or Sponsored Ads metrics MixShift already holds, that is
  `mx-data-explore`.
- SP-API report documents (orders, Brand Analytics, Sales and Traffic), that is
  `mx-amazon-report`.
- Live Sponsored Ads account state, lists, exports, or writes, that is
  `mx-amazon-ads`.
- Live SP-API retail lookups (catalog, fees, inventory), that is
  `mx-amazon-retail`.

AMC is a distinct surface: aggregated, clean-room SQL, not row-level warehouse
data and not a packaged report.

## AMC app reports or your own SQL

MixShift's AMC app (amc.mixshift.ai) runs a fixed set of tested reports (Overlap,
Campaign Performance, New-to-Brand Drivers, Path to Conversion and others): the
same definitions on every run, schedulable, and usable by a team with no SQL.
This skill is also for the questions those reports don't answer, and for joining
AMC with other data. Both run on the same AMC instance, so when the SQL logic
matches, the numbers match; differences come from definitions, the date window
and its time zone, the country filter, rows AMC drops under the aggregation
threshold, and on Overlap, ad traffic AMC could not tie to a shopper, which the app leaves
out of the exposure groups, so Overlap spend can sit slightly below Campaign Performance
spend.

- When the user asks for a number an app report already gives (new-to-brand
  customers, cost per new customer, overlap groups), name that report and use
  its definition, or say plainly that your query uses a different one.
- The new-to-brand definition in Overlap, Campaign Performance and New-to-Brand
  Drivers: Amazon's 12-month new-to-brand flag, brand halo included,
  ad-attributed purchases only (the `new_to_brand_total_*` columns of
  `amazon_attributed_events_by_traffic_time`). Organic vs Ad-Exposed also counts
  the flag on purchases with no ad (`conversions_all`), and Customer Lifetime
  Value Trends counts "New customers" as a first purchase in the window, with
  Blended CAC on that. Name which one a number matches.
- A first purchase in the window from Amazon Retail Purchases is a different
  metric: it counts anyone with no earlier purchase of the brand inside the
  submitted window, ad-exposed or not. Call it "first purchase in the window",
  never "new-to-brand", so the two are never compared as if they were one
  number.
- For a metric an app report computes, run the report (below) rather than
  writing new SQL, or say plainly that your query uses a different definition.

### Check the app's reports first

When the advertiser is set up in the AMC app, an app report is the answer of
record: its SQL, definitions and country scope are the app's, and the run lands
in the app's Reports list ("Run from Claude", with the person), where the team
can open, share and re-run it.

1. **Read the catalog** before writing SQL: `mixshift amc reports` lists each
   report with the question it answers, and your advertisers in the app;
   `mixshift amc reports --report <id>` shows its metrics with their
   definitions, its tables, options and window rule.
2. **Match:** a report answers the question. Run it, answer from its tiles and
   tables, name the report, and give the link to the run in the app. Quote the
   app's values and labels; never re-derive a number from the raw CSV.
3. **Partial match:** the report has the metric but not the cut the user wants
   (by ASIN, by week). Run the report for the headline number, then write a
   small query for the extra cut with the report's own definition from the
   catalog, and label it as your query, not the report's.
4. **No match**, or the advertiser is not in the app: ad hoc SQL as below, with
   the country rule and the definition stated. If the user will need it again,
   offer to send it to MixShift as a report request through `mx-feedback` (the
   question and the SQL); MixShift reviews it and can add it as an app report.

### Running an app report

```
mixshift amc reports [--report <id>] [--advertiser <id>]
mixshift amc report run <id> --advertiser <id> [--window <YYYY-MM | day | week | current-month | previous-month>]
                             [--start YYYY-MM-DD --end YYYY-MM-DD] [--time-zone <zone>] [--option key=value ...]
mixshift amc report get <runId>
mixshift amc report csv <runId>
```

- The advertiser id is the app's (`adv_...` from `amc reports`), not an Amazon
  id. Only the advertisers listed under a report can run it.
- The window: a month (`--window 2026-11`) is the safest. `--end` is exclusive
  (a whole November is `--start 2026-11-01 --end 2026-12-01`). The zone
  defaults to the app's (America/New_York), so the hours match a run from the
  app. A report whose window comes from its options ignores the window.
- **Start a run ONCE per request, and never retry `amc report run`.** A start
  submits a query to AMC; a second start is a second AMC run in the team's
  Reports list. On `outcome_unknown` (exit 9) the run may exist: tell the user,
  and check the Reports list in the app (amc.mixshift.ai/reports) before anyone
  runs it again. Only a refusal (`bad_request`, `not_found`, `not_allowed`) is
  safe to fix and send again.
- **Poll across turns** with `mixshift amc report get <runId>`, as for any AMC
  run: `queued` or `running` for a few minutes, then `complete` (tiles and
  tables) or `failed` (the app's error). Each check also advances the run; no
  other call is needed. A `failed` run is not a CLI failure: the call answers
  `ok: true` with `status: "failed"` and exit 0, so read `status`.
- `report get` prints the tiles and the first rows of each table and saves the
  whole run as JSON (the path is printed); read that file for more rows. Units
  are the app's: `pct` is a whole-number percent (12.5 means 12.5%), `money` is
  dollars, and `null` is n/a, never zero. The output also has a "Notes:" block
  (the run's `notices`): it says what the report's rows leave out, such as spend
  and impressions no row holds. Pass it on whenever you quote the totals.
- `report csv` saves the raw AMC result (the app's **Export AMC result**) when the user
  wants the file. The app's computed columns (CAC, rates) are not in it; for a file of the
  page as shown, with those columns, the filters and the notes, point the user to
  **Export what you see** on the run in the app.

| `failure_kind` | Exit | What to do |
|---|---|---|
| `not_authenticated` / `session_expired` | 2 | Sign in: `mixshift auth login`. |
| `insufficient_scope` | 11 | The sign-in lacks `amc:read` (or `amc:run` to start a run). Sign in again; a service credential needs the scope granted when it is made. |
| `not_allowed` | 3 | The app refused this person or credential (a Viewer cannot start runs; `credential_cannot_run`; no AMC app access). Relay the sentence; do not retry. |
| `bad_request` | 4 | A window, option or advertiser the report does not take. The message names it; fix it and send again. |
| `not_found` | 5 | No such report, run or advertiser for this organization. `amc reports` lists them. |
| `not_ready` | 6 | `report csv` before the run finished. Check with `report get`. |
| `throttled` / `unavailable` | 8 | Nothing was started. Try again after the wait it names. |
| `outcome_unknown` | 9 | The start may have reached AMC (including "the AMC app could not be reached" on a start). Never run it again before checking the Reports list. |
| `write_failed` | 10 | The run is fine; the file could not be saved. Pass `--out` with a folder you can write to. |
| `host_unreachable` | 1 | The request never left this machine (no network, no DNS). Nothing was started; try again once the network is back. |
| `service_error` | 1 | The MixShift service answered with an error. On a start it means nothing was started (the app refused the gateway); report it rather than retrying. |

## Prerequisites the user needs

| State | How to check | What to do if missing |
|---|---|---|
| Signed in to MixShift | `~/.mixshift/auth/credentials` exists | Direct the user to run `mixshift auth login` (or say "sign in to MixShift" in chat). Calls fail with `not_authenticated` until then. |
| Ads API enabled for the tenant | Inferred from a successful `ads profiles` call | If a call returns `ads_not_configured`, the Amazon Ads credentials are not set on the service for this MixShift account. Tell the user to contact MixShift ops. |
| An advertising login with AMC access | `mixshift ads call amc.list_accounts ...` returns rows | No AMC accounts means this login cannot reach an AMC instance. See the discovery chain below; an empty result is normal for tenants without AMC. |

Brand setup is **not required.** You only need a signed-in session.

## Merchant selection (resolve the row first)

AMC calls take the same merchant selectors as every Ads surface. Resolve the
row through `mixshift ads profiles` (or `--json` to match by `name`); the
columns are `profileId`, `legacySellerId`, `name`, `type`, `region`,
`marketplace`. Carry identity end to end:

- **Prefer `--legacy-seller-id <id>`** (the exact per-marketplace seller record
  id, the same ids as `amazon merchants`). It uniquely pins the row.
- Otherwise pass `--seller-id <id>` together with `--marketplace <code-or-id>`;
  never the seller token alone. `--profile-id <id>` also works.

Ambiguity returns `merchant_not_found` (exit 7) with a candidates list, one
entry per marketplace; pick the one the user meant and re-run with its
`--legacy-seller-id`.

**Only merchants ACTIVE for Ads are listed by default**, because Amazon will
not serve data for an inactive one. The response carries `activeCount`,
`inactiveCount` and, when any were withheld, a `note` saying so. Relay that
note: a brand missing from the list is usually inactive rather than absent.
Pass `--include-inactive` to see them, flagged `isActive: false`. Calling an
inactive merchant returns `merchant_inactive` (exit 13), which re-authorizing
cannot fix; activating it is the CUSTOMER's action in the MixShift platform.

AMC-specific nuance: **an AMC account's marketplace can differ from the seller
row's.** The service defaults the marketplace header to the resolved row's
marketplace; when the AMC account lives elsewhere, pass
`--path marketplaceId=<id>` to override it on the execution, poll, schema, and
download calls (see "Lifecycle" below).

## Available harness commands

All commands accept `--json` for structured output and `--data-dir` to
override the data directory. Ad hoc AMC is one family inside the general Ads
call surface (the app's tested reports are `mixshift amc`, above). Browse the
catalog first:

```
mixshift ads profiles
mixshift ads operations --family AMC
mixshift ads call <operation> [--legacy-seller-id <id> | --seller-id <id> --marketplace <m> | --profile-id <id>]
                              [--path <k=v> ...] [--query <k=v> ...]
                              [--body-file <file> | --body <json>]
```

`ads operations --family AMC` prints each AMC operation id with its notes (body
vs path conventions); read the notes before calling. The eight reporting
operations, used in the order below, then the six audience operations:

| Operation | Purpose |
|---|---|
| `amc.list_accounts` | Entity accounts (ENTITY ids + names + marketplaceIds) this login can reach. No params, no entity header. |
| `amc.list_instances` | Instances visible to one `(entityId, marketplaceId)` pair. |
| `amc.get_instance` | One instance, including `optionalDatasets`: which AMC Paid Features datasets Amazon lists as active on it (Amazon Retail Purchases and Flexible Shopping Insights are free to subscribe, per instance; a hint either way, step 4 has the decisive check). |
| `amc.list_data_sources` | Every data source (table) in an instance, with columns. Pages, and the response is large. |
| `amc.get_data_source` | Full column schema for ONE named table. Prefer it when you know the table. |
| `amc.create_workflow_execution` | Submit an ad-hoc AMC SQL workflow execution. |
| `amc.get_workflow_execution` | Poll an execution (PENDING, RUNNING, SUCCEEDED, FAILED, CANCELLED, REJECTED). |
| `amc.get_download_urls` | Presigned CSV download urls for a SUCCEEDED execution. |
| `amc.create_audience` | **Write.** Create a rule-based audience from SQL and activate it on one destination account. Dry run by default. |
| `amc.create_lookalike_audience` | **Write.** Create a lookalike audience from a seed query and activate it on one DSP advertiser. Dry run by default. |
| `amc.list_audiences` | Every audience on an instance (rule-based and lookalike) with type, status, destination, window and refresh. |
| `amc.get_audience` | One audience by execution id: status and Amazon's failure reason. |
| `amc.update_audience` | **Write.** Fix and resubmit a FAILED audience in place (same id). |
| `amc.delete_audience` | **Write.** Delete a FAILED audience. Immediate and irreversible. |

`--path` values for AMC are either sent as HTTP headers (entityId,
marketplaceId, and for the audience operations instanceId too) or filled into
templated paths (instanceId on reporting, workflowExecutionId,
audienceExecutionId); the service decides per operation. You always pass them
as `--path k=v`.

## Discovery chain (run IN ORDER)

You cannot submit a query without an `instanceId` and the `entityId` that
reaches it. Walk this chain in order; do not skip ahead.

### 1. List AMC accounts (entity ids + marketplaces)

```bash
mixshift ads call amc.list_accounts --legacy-seller-id <id> --json
```

No parameters, no entity header. Each row carries an `accountId` (use it as the
`entityId`) and a `marketplaceId`. BUT this returns only the entities the LOGIN
directly administers — for an agency/manager login that is MixShift's own manager
+ SANDBOX entities, usually NOT the merchant's own advertiser entity. Treat it as
a STARTING point, never the whole list: you MUST also run step 3 (the merchant's
own entity, where a managed brand's real production instance lives). An empty
result here is normal and NOT a stopping point.

### 2. List instances per (entityId, marketplaceId) pair, SEQUENTIALLY

For each account row, probe its instances. The `entityId` and `marketplaceId`
ride as HEADERS via `--path`:

```bash
mixshift ads call amc.list_instances --legacy-seller-id <id> \
  --path entityId=<accountId> \
  --path marketplaceId=<marketplaceId> --json
```

Rules for this step (all load-bearing):

- **Probe pairs SEQUENTIALLY, one call at a time.** Parallel probing trips
  429 throttling. Never fan these out concurrently.
- **The response shape varies.** It may come back as `{ "instances": [...] }`
  or as a single `{ "instance": {...} }`. Handle both: normalize to a list.
- **401 / 403 / 404 while probing is NORMAL.** It means no access for that
  pair, not a failure. Skip that pair and move on; do not surface it as an
  error to the user.
- **Dedupe by `instanceId`** across all entities — the same instance can surface
  under more than one entity.
- **Distinguish `instanceType`.** `STANDARD` is a real production clean room with
  the merchant's actual data; `SANDBOX` holds Amazon's synthetic test data (fine
  for validating SQL, NOT for real insights). If only sandboxes turn up under the
  step-1 manager accounts, that is EXPECTED — the production instance is under the
  merchant's OWN entity (step 3). NEVER conclude "no production AMC instance"
  until you have probed the merchant's own entities from step 3.

Each instance carries an `instanceId`, which you need for every execution,
poll, schema, and download call. If more than one STANDARD instance turns up,
show the list (instanceName + instanceType + customerCanonicalName) and let the
user pick.

### 3. ALWAYS resolve the merchant's OWN entityIds via query advertiser accounts

Run this on EVERY discovery, not only when step 1 is empty. `amc.list_accounts`
returns the login's manager/sandbox entities, but a managed brand's real
(STANDARD) instance lives under the brand's OWN advertiser entity, which only
appears here. The `alternateId` whose `profileId` matches the login you resolved
is the merchant's own entity — probe it (step 2) first. Discover via:

```bash
# global accounts (default body)
mixshift ads call accounts.query_advertiser_accounts --legacy-seller-id <id> --json

# non-global accounts (pass the filter body)
mixshift ads call accounts.query_advertiser_accounts --legacy-seller-id <id> \
  --body '{"isGlobalAccountFilter":{"include":[false]}}' --json
```

Rules for this step (query advertiser accounts):

- **This operation uses a different client-id header** than the AMC operations;
  the service sets it. You do nothing special beyond calling it.
- **Query BOTH global and non-global** for full coverage. The default body
  (`{}`) returns global accounts only; pass
  `{"isGlobalAccountFilter":{"include":[false]}}` for non-global.
- **Pagination via `nextToken` in the body.** Empty pages with a valid
  `nextToken` are NORMAL; keep iterating until `nextToken` is absent. Do not
  stop on the first empty page.
- The `alternateIds` carry Sponsored Ads `entityId`s. Feed each one back into
  `amc.list_instances` (step 2, sequentially) to surface its instances.

### 4. Check Paid Features datasets before promising them

Most AMC tables come with every instance. Two that lifetime value,
non-attributed and audience questions need, Amazon Retail Purchases
(`amazon_retail_purchases`) and Flexible Shopping Insights
(`conversions_all`), are AMC Paid Features datasets: each instance needs its
own subscription. Each is **free to subscribe, per instance; turn it on in the
instance's Paid features tab** in the AMC console (eligible advertisers, every
region that offers Paid Features). Amazon says
they stay free into 2027 and will give at least 60 days' notice before any
change. So when one is off, tell the user it is free to turn on; never present
it as a cost to weigh, and never quote a price.

Free does not mean on. A query against a table the instance is not subscribed
to fails at compile time with a message that does **not** mention the
subscription, so it reads as a broken query and sends you off fixing SQL that
was never wrong. Do this check before schema discovery, not after.

```bash
mixshift ads call amc.get_instance --legacy-seller-id <id>   --path instanceId=<instanceId>   --path entityId=<entityId>   --path marketplaceId=<the marketplace that found this instance> --json
```

`instance.optionalDatasets` is an array of `{ label, activationTime }`. A `label`
of `PURCHASE_RETAIL_PROGRAM` says this instance is subscribed to Amazon Retail
Purchases, so `amazon_retail_purchases` should be queryable here. The label is
corroboration, not the verdict; the decisive check is below.

`activationTime` is when the advertiser **subscribed**, and it is not where the
data starts. Amazon backfills roughly five years behind it, so an instance
activated last year can hold history from years before that. Never bound a window
with it: measure the real floor with `SELECT MIN(purchase_date_utc)` over a
window deliberately opened years earlier, then set every later window from that
result. Nothing in the API reports the floor, so this query is the only route to
it. `references/amazon-retail-purchases.md` has the full procedure and what goes
wrong without it.

`amc.list_instances` carries the same array for every instance it lists, so
either call answers this; prefer `amc.get_instance` once you hold an instance
id, since the list pages at 100.

**The label answers neither direction on its own.** A present label is not
proven sufficient, since the entry carries no expiry and a lapsed subscription
may still list. A missing label is not a reliable no either: on 2026-11-12 a
STANDARD US instance listed no `PURCHASE_RETAIL_PROGRAM` label (its labels were
the attributed-events and new-to-brand datasets), yet `amazon_retail_purchases`
passed a dry run, a live one-day query returned rows, and its schema reported
`isPremium: true`. Which label enables the table on such an instance is not
known, so do not refuse the table because the label is absent.

**Settle it with the table itself.** Run `amc.get_data_source` for
`amazon_retail_purchases` on the instance (the call in step 5): the full schema
back, with `isPremium: true`, means the instance can query it; a `bad_request`
whose detail says the data source does not exist means it cannot. A `dryRun`
submission ("Validate cheaply", below) is the other check that costs nothing. Read the label
for the subscription date and nothing else. If a query that used to work is
rejected, suspect a lapsed subscription before rewriting the SQL.

### 5. Find the schema before writing SQL

Never author SQL from guessed table or column names. Which call you make
depends on whether you already know the table.

**When you know the table** (the common case), ask for just that one. It is a
single small response instead of every table with all of its columns:

```bash
mixshift ads call amc.get_data_source --legacy-seller-id <id>   --path instanceId=<instanceId>   --path entityId=<entityId>   --path marketplaceId=<same marketplace>   --path dataSourceName=amazon_retail_purchases --json
```

**When you are exploring**, list everything, and page until the response carries
no `nextToken`. `limit` caps at 100, so do not assume one call covered it (a
subscribed instance checked 2026-09-09 held 46 tables, comfortably one page, but
that is not a guarantee). Every row carries that table's full column list, so
the response is large even at 46 tables:

```bash
mixshift ads call amc.list_data_sources --legacy-seller-id <id>   --path instanceId=<instanceId>   --path entityId=<entityId>   --path marketplaceId=<same marketplace> --json
```

**Pass the same `marketplaceId` that found the instance.** Without it the header
falls back to the seller row's marketplace, and an instance under a different
one returns 404.

A 404 (it also arrives as `bad_request`, with `status: 404` and no "does not
exist" detail), or a table absent from the list, is **inconclusive**: it can be
a mistyped name, the wrong marketplace, the wrong entity, or a table this
instance cannot see. It is not proof that a subscription is off. The proof is
the full schema back (on) or a `bad_request` whose detail says the data source
does not exist (off), as step 4 says.

Both calls return, per column, its `name`, `columnType` (DIMENSION or METRIC),
`dataType`, `description`, and — the one that matters most — its
**`sensitivity`**: `NONE`, `LOW`, `MEDIUM` or `VERY_HIGH`. That is the
aggregation threshold deciding whether a column may appear in your output, so
read it from the response rather than assuming. The next section explains what
each value means. The response also carries `isPremium`, which says whether the
table is a Paid Features dataset (one that needs the instance's subscription).

**For `amazon_retail_purchases` specifically** - the long-window dataset behind
lifetime value, repeat purchase and cohort analysis - read
`references/amazon-retail-purchases.md` before writing the query. It carries the
full column list with the output floors the API does not return, six traps that
silently produce wrong answers, the execution-window default that otherwise
turns a five-year question into one day, and three query recipes (one verified
live, two not).
## AMC SQL dialect rules (these bite, follow them)

AMC SQL is not standard SQL. These rules come straight from the operation
catalog notes; ignoring them produces a FAILED execution. Apply all of them
when authoring or reviewing a query:

- **Declare every CUSTOM_PARAMETER in `workflow.inputParameters`.** Any
  parameter the SQL references must be declared in the `inputParameters` array
  of the request body. Array-typed parameters additionally need
  `elementDataType` and `elementNullable`.
- **NTILE is unsupported.** Build quartiles (or any n-tile bucket) manually with
  `ROW_NUMBER()` plus `CEIL`: number the rows, then divide into buckets with
  `CEIL(row_number * n / total)`.
- **`COUNT(*) OVER ()` is rejected.** Use `COUNT(<col>) OVER ()` with a concrete
  column instead of the star.
- **No computed expressions inside `COLLECT`.** Pre-compute the value in a CTE,
  then `COLLECT` the already-computed column. Do not put arithmetic or function
  calls directly inside `COLLECT(...)`.

### One country per answer (instances that hold several countries)

An AMC instance covers a region (North America, Europe, Far East), so one
instance can hold several countries: a US brand's instance can also carry its
Canada campaigns and purchases. Before you add up spend, sales or customers:

1. Check what the instance holds, once per instance, for example
   `SELECT marketplace_name, currency_iso_code, COUNT(DISTINCT user_id) AS users
   FROM sponsored_ads_traffic GROUP BY 1, 2`, over the same window as the
   question (for a DSP-only advertiser, group `dsp_impressions` by
   `currency_iso_code`). The US store is `AMAZON.COM`; other countries read
   `AMAZON_CA`, `AMAZON_MX` and so on. Use the names it returns; never type one
   from memory.
2. Filter every reporting read to the country the user means, whatever the check
   showed (it reads one table, and on a one-country instance the filter changes
   nothing). Keep a row when its currency is blank or the country's currency and
   its marketplace name is not another country's:
   `COALESCE(NULLIF(<currency column>, ''), 'USD') = 'USD' AND COALESCE(<marketplace column>, '') NOT IN ('AMAZON_CA', 'AMAZON_MX')`,
   with the names the check returned. If it returned no other country, keep the
   currency test and leave out the name test (an empty `NOT IN ()` does not
   compile). A blank currency is a row with no
   purchase (a page view, an add to cart) on every table: keep it. Do not filter
   with `= 'AMAZON.COM'`: some US purchases carry another US store name. The
   columns per table:
   - `sponsored_ads_traffic`: `marketplace_name` and `currency_iso_code`.
   - `amazon_attributed_events_by_traffic_time`:
     `conversion_event_marketplace_name` (where the purchase happened; not
     `traffic_event_marketplace_name`, which can be another country or a site
     such as IMDb for a purchase in the US store) and `purchase_currency` (an
     empty string on rows without a purchase).
   - `conversions`, `conversions_all`: `marketplace_name` and
     `purchase_currency`.
   - `amazon_retail_purchases`: `marketplace_name` and `currency_code` (see
     references/amazon-retail-purchases.md).
   - `dsp_impressions`, `dsp_clicks`: no marketplace name; keep
     `currency_iso_code` to the country's currency. In Europe several countries
     share the euro, so the currency does not separate them: filter DSP by the
     user's own DSP campaigns instead, and say so. DSP reach can still include
     shoppers abroad.
3. Never add amounts in different currencies. If the user wants several
   countries, report each in its own currency, or say which conversion you used.
4. Say in the answer which country and currency the numbers cover.

### The clean-room output rule (a rejection that is not a SQL error)

This one is not about the SQL at all, and it is the most common reason a query
that reads perfectly well comes back rejected or empty.

- **Shopper-level identifiers may never reach the final `SELECT`, the final
  `GROUP BY`, or the final `ORDER BY`.** All three clauses count. `user_id`,
  `purchase_id`, `event_id`, and the session id columns can be grouped, joined,
  and counted **inside** common table expressions, but what you return has to be
  an aggregate: `COUNT`, `COUNT(DISTINCT ...)`, `APPROX_COUNT_DISTINCT`, sums,
  averages. Every worked example below follows that shape.
- **A returnable column can still carry a floor.** Each column's `sensitivity`
  says which: `NONE` has no floor, `LOW` needs two distinct shoppers per row,
  `MEDIUM` needs a hundred, and `VERY_HIGH` can never be returned. Fine grouping
  on a `MEDIUM` column therefore drops most rows. `amc.get_data_source` returns
  `sensitivity` per column, so read it rather than guessing.
- **An empty result may be redaction, not an absence of data.** Before telling a
  user a segment had no sales, coarsen the grouping or widen the window and
  re-run. Better, set `distinctUserCountColumn`,
  `filteredMetricsDiscriminatorColumn` and `filteredReasonColumn` on the
  execution body: they report what was filtered and why, instead of leaving you
  to guess.
- **A `REJECTED` status is this rule firing**, not a transient error. Do not
  retry the same query unchanged.
- **Validate cheaply.** Submitting with `dryRun` set compiles the query and
  comes back in seconds rather than minutes. Use it on anything freshly
  authored, before the real submit.

### Worked example (exercises the dialect rules)

This query buckets users into manual quartiles by impression count, which
exercises both the NTILE workaround (ROW_NUMBER + CEIL) and the
`COUNT(col) OVER ()` rule, and declares its one CUSTOM_PARAMETER. Save the body
to a file and pass it with `--body-file`.

`amc-quartiles.json`:

```json
{
  "workflow": {
    "sqlQuery": "WITH per_user AS (SELECT user_id, SUM(impressions) AS imps FROM dsp_impressions WHERE campaign_id = :campaign_id GROUP BY user_id), ranked AS (SELECT user_id, imps, ROW_NUMBER() OVER (ORDER BY imps DESC) AS rn, COUNT(user_id) OVER () AS total_users FROM per_user) SELECT CEIL(rn * 4.0 / total_users) AS quartile, COUNT(user_id) AS users, SUM(imps) AS impressions FROM ranked GROUP BY CEIL(rn * 4.0 / total_users) ORDER BY quartile",
    "inputParameters": [
      { "name": "campaign_id", "dataType": "STRING" }
    ]
  },
  "timeWindowType": "MOST_RECENT_WEEK",
  "parameterValues": { "campaign_id": "1234567890" }
}
```

Notes on the example:

- `NTILE(4)` would be the natural way to quartile, but it is unsupported, so the
  query ranks with `ROW_NUMBER()` and divides by `COUNT(user_id) OVER ()`
  (concrete column, not `COUNT(*)`).
- `campaign_id` is referenced in the SQL as `:campaign_id`, so it is declared in
  `workflow.inputParameters` and supplied in `parameterValues`.
- If any parameter were an array, its declaration would also carry
  `elementDataType` and `elementNullable`.
- Table and column names here (`dsp_impressions`, `user_id`, `impressions`) are
  illustrative. Confirm the real ones with `amc.get_data_source` first.
- `user_id` is grouped on inside the CTEs and never returned, per the clean-room
  output rule above.

## Lifecycle: submit, poll across turns, fetch immediately

### 1. Submit the workflow execution

```bash
mixshift ads call amc.create_workflow_execution --legacy-seller-id <id> \
  --path instanceId=<instanceId> \
  --path entityId=<entityId> \
  --body-file amc-quartiles.json --json
```

Body shape (from the catalog):

- `workflow.sqlQuery` (required) and optional `workflow.inputParameters` (see
  the dialect rules: declare every CUSTOM_PARAMETER here).
- `timeWindowType`, one of `EXPLICIT`, `MOST_RECENT_DAY`, `MOST_RECENT_WEEK`.
- For `EXPLICIT`, supply `timeWindowStart`, `timeWindowEnd`, and optionally
  `timeWindowTimeZone`.
- `parameterValues` supplies the runtime values for the declared parameters.

Pass `--path marketplaceId=<id>` here as well when the AMC account's
marketplace differs from the seller row's (see "Merchant selection"). The
service places it as the marketplace header for this call.

A successful submit returns a `workflowExecutionId`. Hold onto it.

### 2. Poll the execution ACROSS TURNS (no sleep-loops)

```bash
mixshift ads call amc.get_workflow_execution --legacy-seller-id <id> \
  --path instanceId=<instanceId> \
  --path entityId=<entityId> \
  --path workflowExecutionId=<workflowExecutionId> --json
```

The status moves through `PENDING`, `RUNNING`, `SUCCEEDED`, `FAILED`.

- **Poll across separate tool calls, never in a sleep-loop inside one Bash
  call.** AMC executions can take minutes, and chat Bash calls are capped around
  45 seconds. Call poll once, surface the status to the user, and check again on
  a later turn. The `workflowExecutionId` stays valid across turns.
- `SUCCEEDED` means results are ready: go fetch the download urls.
- `FAILED` means Amazon rejected or could not complete the query. Surface
  Amazon's error message and check the dialect rules first (NTILE,
  `COUNT(*) OVER ()`, COLLECT expressions, undeclared parameters are the usual
  culprits).

### 3. Get the download urls and FETCH THEM IMMEDIATELY

```bash
mixshift ads call amc.get_download_urls --legacy-seller-id <id> \
  --path instanceId=<instanceId> \
  --path entityId=<entityId> \
  --path workflowExecutionId=<workflowExecutionId> --json
```

This returns presigned CSV download urls for the SUCCEEDED execution. Two hard
constraints:

- **The urls expire in MINUTES.** Fetch them the moment you get them. Do not
  poll, summarize, or do anything else first. If they expire, re-run
  `amc.get_download_urls` for a fresh set (the execution itself stays valid).
- **Fetch WITHOUT auth headers.** The urls are presigned; sending a
  `Authorization` header will be rejected. Download them as plain GETs.

A portable fetch (Node, works where PowerShell lacks tooling):

```bash
node -e "const https=require('https'),fs=require('fs');const url=process.argv[1];https.get(url,r=>r.pipe(fs.createWriteStream('amc-result.csv')).on('finish',()=>console.log('saved amc-result.csv')))" "<presigned-url>"
```

Save the CSV under `~/.mixshift/reports/<merchant>/<date>-amc-<workflow>.csv`,
then summarize from the file. Report the path and row count, not the raw bytes.

## Which brand an AMC instance belongs to

The user story: *"My agent creates, fixes or deletes AMC audiences. I am asked once
which brand that AMC instance belongs to, so those changes show on the right
brand's change log from then on, and nothing is guessed."* MixShift files an AMC
audience change on a brand only when exactly one brand's context declares the
instance. The seller you happened to select does not decide it: an instance is its
own account. Until one brand declares it, the changes are held under the instance
itself (nothing is lost, they are just not on any brand's change log yet), and they
move onto the brand's change log as soon as one brand declares it. Once a brand
declares the instance, new changes are recorded on that brand itself, so `unassign` is
how to correct a wrong pick going forward only: changes already recorded on the
brand stay on it.

Check **once per instance per session**, **before the first audience
write** on it (`amc.create_audience`, `amc.update_audience`, `amc.delete_audience`),
so even the first change lands right:

```bash
mixshift context amc-instance show <instance_id> --json
```

Reuse that answer for the rest of the session. Do not call it again after every
write: each call is a full read on the server. Reads (listing instances, data
sources, audiences) and running a query or workflow need no brand and no check.

It answers `unassigned`, `assigned` (one brand) or `conflict` (several brands),
all with exit 0.

- **`assigned`**: nothing to do.
- **`unassigned`**: ask the user **once**. Name the instance (its id and name from
  `amc.get_instance`) and list the user's brands (`mixshift brand list`). You may
  offer evidence as a suggestion, for example the instance's name or its entity's
  account name resembling a brand or seller name; it is never the answer.
  - The user names a brand: run `mixshift context amc-instance assign
    <instance_id> --brand <slug> --json` (a dry run; it picks the account itself, add
    `--account <seller id>` only if the user names one), show them the lines it would
    change, and only after they confirm run it again with `--commit --expect
    <plan_hash>` (the hash from the dry run you showed, so exactly that change is
    published). Report the read-back it prints: whether the service now resolves the
    instance to that brand.
  - "None of these", "not sure" or no answer: write nothing, keep working, and say
    the changes stay held under the instance. Do not ask again this session.
- **`conflict`**: report all brands that declare it and ask which one does **not** own
  the instance. Offer to remove it from that one (`mixshift context amc-instance
  unassign <instance_id> --brand <slug> --json` is a dry run; `--commit --expect
  <plan_hash>` on their yes). Mention that a retired brand still counts. `assign`
  refuses while another brand declares the instance, so a conflict is only ever fixed
  with `unassign`.
- **A lookup error other than "does not support the lookup yet"** (network, a server
  error): say the brand could not be checked, and carry on without assigning. If it
  says the lookup is not supported yet, say nothing and carry on.

If `assign` or `unassign` is refused it says why (another brand declares it, the
brand's context has unpublished changes, accounts written inline). Relay that
plainly; do not work around it by editing the file.

Never assign or unassign a brand the user did not name, never in bulk, and never in a
scheduled or unattended run (nobody to ask): there, list the unassigned instances in
the run summary instead.

## Audiences (the write side of AMC)

An AMC audience is either **rule-based**: SQL that returns `user_id`s, run by
Amazon over the instance's audience tables, and activated on ONE destination
account, a DSP advertiser or a sponsored-ads entity; or a **lookalike**: a seed
query plus an expected-reach level, modeled by Amazon and activated on a DSP
advertiser (see "Lookalike audiences" below). Amazon then refreshes it
on a schedule and the advertiser targets or excludes it on line items. Every
rule in this section was learned from real rejections; none of them is in
Amazon's error text.

**Before the first write** on an instance, check which brand it belongs to (see
"Which brand an AMC instance belongs to"): one `show` per session, and one question
if it is unassigned.

### The five settings, in the user's words

| The user says | The setting | Rule |
|---|---|---|
| "last 90 days", "the past year" | `timeWindowStart` / `timeWindowEnd`, `timeWindowRelative: 'TRUE'` | **The window IS the lookback.** Amazon applies it to every audience table before the SQL runs, so the query carries NO date filter. "Last 90 days" = start 90 days back, end today. |
| "between 90 and 180 days ago" | the same two fields | start = 180 days back, end = 90 days back. Still no date filter in the SQL. |
| "refresh daily / weekly" | `refreshRateDays` | 1, 7, 14 or 21. **Amazon allows at most 21 days**, so monthly and quarterly do not exist: offer weekly or every three weeks. 0 runs once and Amazon deactivates the audience after 30 days. |
| "push it to DSP" / "to sponsored ads" | `advertiserId` | The DESTINATION, not the AMC entity: a DSP advertiser id or a sponsored-ads `ENTITY...` id. One per audience; to reach both, create it twice. |
| a global DSP advertiser | `countryCode` | Amazon rejects the create with "Country code is required for Global Buying advertisers" until it is sent. Codes include `UK`, not `GB`. |

Plus `audienceName` (Amazon prefixes it with "AMC " in the destination
account) and an optional `audienceDescription`.

### Which table, and check it exists FIRST

The SQL reads the `_for_audiences` twin of a table, never the measurement
table (Amazon fails the run with "Invalid tables in the SQL query"). Which twin
decides what "purchasers" means, so settle it with the user before writing SQL:

| Intent | Table | Population | Availability |
|---|---|---|---|
| every purchaser of these ASINs | `amazon_retail_purchases_for_audiences` | every Amazon purchase, ad-attributed or not, years deep | **Paid Features** (Amazon Retail Purchases): free to subscribe, per instance; many instances are not subscribed yet |
| purchasers, page views, add-to-cart, Subscribe & Save signups, wishlists | `conversions_for_audiences` | **ad-attributed events only**: shoppers who saw or clicked this advertiser's ad before the event | on every instance, no subscription |
| all conversions incl. non-attributed | `conversions_all_for_audiences` | every conversion | **Paid Features** (Flexible Shopping Insights): free to subscribe, per instance; most instances are not subscribed yet |
| DSP-exposed shoppers | `dsp_impressions_for_audiences` | shoppers served a DSP impression | on every instance once DSP delivers, no subscription |

**Check availability before writing against a Paid Features table.** Run
`amc.get_data_source` for the MEASUREMENT twin (`amazon_retail_purchases`,
`conversions_all`) on that instance: the full schema back means it is on; a
`bad_request` whose detail says the data source does not exist means the
dataset is not enabled there. The audience twin is listed by
`amc.list_data_sources` on every instance whether or not the dataset is
active, so a listing proves nothing. The service runs this same probe on every
create and refuses with the dataset name when it is missing. **Never swap the
ad-attributed table in for an "all purchasers" intent without saying so**: it
is a different population (ad-attributed only), and the user should decide
whether that is acceptable or whether to turn the dataset on first (free to
subscribe, per instance, in the instance's Paid features tab).

### The SQL rules that only show up as failures

- `SELECT user_id` (or `SELECT DISTINCT user_id`) is the whole output. Nothing
  else may be returned.
- **No date arithmetic.** `INTERVAL`, `DATE_SUB`, `DATEDIFF` and every
  function that adds or subtracts days from a date fail validation with
  "interval data types are not enabled". Put the lookback in the window. When
  a query genuinely needs a cut inside the window (bought 180 to 365 days ago
  AND nothing in the last 180, as one audience), compare seconds back from the
  window end:
  `SECONDS_BETWEEN(event_dt_utc, BUILT_IN_PARAMETER('TIME_WINDOW_END')) > 180 * 86400`.
  Verified to succeed. The alternative is two audiences, a "between 180 and
  365 days ago" include and a "last 180 days" exclude, combined on the line item.
- **`tracked_asin` is only populated for purchases.** For `detailPageView`,
  `shoppingCart`, `snsSubscription` and every other non-purchase subtype the
  ASIN is in `tracked_item`. A page-view audience joined on `tracked_asin`
  runs clean and returns nobody. On `amazon_retail_purchases_for_audiences` the
  column is plain `asin` and every row is a purchase, so there is no subtype.
- `snsSubscription` ("New SnS Subscription") is a real `event_subtype` on the
  conversions table; Subscribe & Save audiences build from it.
- **No trailing semicolon.** Amazon wraps the statement; a terminator is a
  parse error. The service strips one for you, but do not rely on that in
  SQL you hand the user for other tools.
- A `VALUES` list is fine for an ASIN set:
  `WITH asins (asin) AS (VALUES ('B0...'), ('B0...')) SELECT DISTINCT c.user_id FROM conversions_for_audiences c JOIN asins a ON c.tracked_asin = a.asin WHERE c.event_subtype = 'order'`.
  Build that set from the catalog (`mws_items` with `InCatalog = 1` for SC,
  `vendor_items` for VC), never from `seller_ASIN_list` (the SQP activation
  list, which keeps retired listings and FBA receiving placeholders that can be
  another brand's product). Every ASIN in the list widens the audience to that
  ASIN's shoppers, so an ASIN you cannot name gets a catalog lookup
  (mx-amazon-retail) before it goes in.
- The size floor is **2,000 user_ids**, and Amazon only tells you after the
  run (status FAILED with the reason). A narrow rule on a short window fails
  there; widen the window before touching the SQL.

### Worked example: lapsed buyers, weekly, to DSP

Body file `lapsed.json` (window 365 days back to today, relative, weekly):

```json
{
  "audienceName": "Lapsed buyers 180-365d",
  "audienceDescription": "Bought 180 to 365 days ago and nothing since. Win-back.",
  "advertiserId": "<dsp advertiser id>",
  "query": "WITH earlier AS (SELECT DISTINCT user_id FROM conversions_for_audiences WHERE event_subtype = 'order' AND SECONDS_BETWEEN(event_dt_utc, BUILT_IN_PARAMETER('TIME_WINDOW_END')) > 180 * 86400), recent AS (SELECT DISTINCT user_id FROM conversions_for_audiences WHERE event_subtype = 'order' AND SECONDS_BETWEEN(event_dt_utc, BUILT_IN_PARAMETER('TIME_WINDOW_END')) <= 180 * 86400) SELECT e.user_id FROM earlier e LEFT JOIN recent r ON e.user_id = r.user_id WHERE r.user_id IS NULL",
  "timeWindowStart": "<today minus 365 days>T00:00:00Z",
  "timeWindowEnd": "<today>T00:00:00Z",
  "timeWindowRelative": "TRUE",
  "refreshRateDays": 7,
  "countryCode": "US"
}
```

1. **Preview** (the default). The service normalises the body (trailing
   semicolon gone, booleans converted), runs the Paid Features table probe,
   and returns the exact body it would send without touching Amazon:

   ```bash
   mixshift ads call amc.create_audience --legacy-seller-id <id> \
     --path instanceId=<instanceId> --path entityId=<entityId> \
     --body-file lapsed.json --json
   ```

2. **Show the user the preview** in their terms: the name, where it lands, the
   window, the refresh, which table and therefore which population. Get an
   explicit yes.
3. **Commit** with the same command plus `--commit`. The response carries
   `audienceExecutionId` and `status: PENDING`.
4. **Poll** `amc.get_audience --path audienceExecutionId=<id>` once per turn.
   PENDING, then RUNNING, then SUCCEEDED or FAILED, usually within minutes; a
   full-year scan on a large catalog can take an hour. On FAILED, `statusReason`
   is Amazon's reason: read it before touching anything.
5. A SUCCEEDED audience takes a few hours to sync to the destination account,
   where it appears with "AMC " in front of its name.

### After a failure

- **Fix in place**: `amc.update_audience --path audienceExecutionId=<id>` with
  the WHOLE audience, not just the change: Amazon replaces the configuration and
  refuses a body without `advertiserId`, `audienceName` and `audienceType`. Read
  it with `amc.get_audience`, change `query`, `timeWindowStart`, `timeWindowEnd`
  or `timeWindowRelative`, and send the record back (the read-only fields such
  as `status` are dropped for you). Same preview then `--commit`. The audience
  keeps its id and re-runs. Whether a FAILED lookalike repairs this way is not
  yet confirmed; if Amazon refuses, delete it and create it again.
- **Remove it**: `amc.delete_audience --path audienceExecutionId=<id>` then
  `--commit`. Immediate and irreversible; confirm first.
- Both work on FAILED audiences ONLY. A SUCCEEDED or RUNNING audience is
  immutable: to change one, create a new audience from its definition and stop
  using the old one on the line items.
- **Never retry an ambiguous failure blind.** A create that timed out on the
  wire may have created the audience; an identical re-POST makes a SECOND one
  with a new id. List first.

### Lookalike audiences (a seed, modeled by Amazon)

A rule-based audience is the people your SQL names. A **lookalike** is new
people: the SQL names a **seed** (the shoppers to resemble), and Amazon models
shoppers like them and activates the result on a DSP advertiser. Use it for
prospecting and new-to-brand reach. Retargeting, loyalty and exclusions stay
rule-based.

It is NOT the same as a DSP line item's "reach similar audiences" setting. That
setting widens whatever audiences the line item targets, on the line item, and
a seed of existing buyers widened that way still spends mostly on existing
buyers. When a user says their "lookalike" line item is reaching mostly people
who already bought (an AMC overlap or new-to-brand check shows it), this is the
fix: build a modeled lookalike from the seed and move the line item onto it
(below).

Create it with `amc.create_lookalike_audience`. Same preview-then-`--commit` as
every audience write, same headers and path params as `amc.create_audience`.

| The user says | The setting | Rule |
|---|---|---|
| "most similar", "a bit broader", "as broad as possible" | `lookalikeAudienceExpectedReach` | One of `MOST_SIMILAR` (smallest, closest match to the seed), `SIMILAR`, `BALANCED`, `BROAD`, `MOST_BROAD` (largest reach, loosest match). These are the five choices the AMC console shows. The service converts "Most similar" and similar spellings. Ask which one; for a first prospecting test `MOST_SIMILAR` or `SIMILAR` keeps it close to the seed. |
| "from my high-value buyers" | `query` (the seed) | Same SQL and table rules as a rule-based audience (above): `SELECT user_id`, the `_for_audiences` tables, no date arithmetic, Paid Features tables checked first. Amazon's guide asks for a seed of 500 to 500,000 shoppers, known only once it runs. |
| "last 90 days", "keep it current" | `timeWindowStart` / `timeWindowEnd`, `timeWindowRelative: 'TRUE'` | **At most 90 days** (the limit in the AMC console); a longer window is refused before Amazon, not shortened. The window is still the lookback, so a seed written for 365 days has to be cut to the last 90, and "high-value buyers over the year" becomes "high-value buyers over the last 90 days": tell the user that before you shorten it. `timeWindowRelative: 'TRUE'` moves the window forward on each refresh, like the console's date auto-adjust. Send it as the same string form as for rule-based audiences: Amazon accepted `"TRUE"` on a lookalike in production. |
| "push it to DSP" | `advertiserId` | **A DSP advertiser only**, as a string (`"123456789012345678"`, never a JSON number: 18 digits lose their last digits as a number). Amazon activates lookalikes in DSP only, so a sponsored-ads `ENTITY...` id is refused. |
| a global DSP advertiser | `countryCode` | As for rule-based audiences. |

`refreshRateDays` does not apply: Amazon refreshes lookalikes itself and
ignores the field, so leave it out. A lookalike made without it still reads
back with `refreshRateDays: 7`, because Amazon sets 7 by default. That is the
value Amazon sets, not one that was sent, so do not report it as a setting
the user chose.

Amazon stores the name with `AMC ` in front: `"audienceName": "High-value
buyers lookalike"` reads back from `amc.get_audience` and `amc.list_audiences`
as `"AMC High-value buyers lookalike"`. So do not start the name with "AMC"
yourself (it would show as "AMC AMC ..."), and when you look an audience up by
name, match the stored name with the prefix, or match by
`audienceExecutionId`.

These three (the `"TRUE"` form accepted, refresh 7 by default, the `AMC `
prefix) were observed on the first lookalike created in production through
MixShift, not taken from Amazon's spec.

Body file `lookalike.json`:

```json
{
  "audienceName": "High-value buyers lookalike - most similar",
  "audienceDescription": "Modeled from shoppers in the top quartile of spend in the last 90 days. Prospecting.",
  "advertiserId": "<dsp advertiser id>",
  "query": "<the seed SQL, e.g. the high-value audience's query from amc.list_audiences>",
  "timeWindowStart": "<today minus 90 days>T00:00:00Z",
  "timeWindowEnd": "<today>T00:00:00Z",
  "timeWindowRelative": "TRUE",
  "lookalikeAudienceExpectedReach": "MOST_SIMILAR",
  "countryCode": "US"
}
```

```bash
mixshift ads call amc.create_lookalike_audience --legacy-seller-id <id> \
  --path instanceId=<instanceId> --path entityId=<entityId> \
  --body-file lookalike.json --json
```

Show the preview in the user's terms (seed, reach level, window and how it
was shortened if it was, destination), get a yes, then `--commit`. The response
carries `audienceExecutionId`; poll `amc.get_audience` once per turn as for any
audience. It lists in `amc.list_audiences` with `audienceType: "LOOKALIKE"` and
its `lookalikeAudienceExpectedReach`; a FAILED one deletes with
`amc.delete_audience`. Lookalikes made here also show in the MixShift AMC app,
which can build them too.

To start from an existing rule-based audience, read its row from
`amc.list_audiences` and take only `query`, `advertiserId`, `countryCode` and the
window (cut to 90 days), plus a new `audienceName` and the reach. Do not send
its `audienceType` (`RULE_BASED` is refused here) or its `refreshRateDays`
(refused outside 7 to 21, and ignored anyway). Only a LOOKALIKE row can be sent
back as is: the service drops the read-only fields (`status`, `createTime`,
`dspCanonicalId`, ...) and an `audienceType` of `LOOKALIKE`.

#### Moving a line item from a seed to its lookalike

**Stop unless** `amc.get_audience` shows the lookalike `SUCCEEDED` with an
18-digit `dspCanonicalId`, and the user can see it in DSP (it can take up to a
day to arrive there). Each step below is a preview and a yes:

1. **Read and write down the line item as it is**: `dsp.query_targets` for the
   ad group, and `dsp.list_ad_groups` for its `targetingSettings`. Show the user,
   in their terms, the seed audience target (its target id and `groupId`), any
   other include groups, the exclusion group (`negative: true`, for example
   past purchasers) and the current audience match type. This is the record
   to put it back from.
2. **Add the lookalike**: `dsp.create_targets` with an AUDIENCE target whose
   `audienceId.defaultValue` is the lookalike's 18-digit `dspCanonicalId`, in
   the seed's include group (same `groupId`) or a new one.
3. **Remove the seed**: `dsp.delete_targets` with the seed target's id. Leave
   the exclusion group alone. To undo, add the seed back with
   `dsp.create_targets` from the record in step 1.
4. **Turn off DSP's own widening**: `dsp.update_ad_groups` with the line item's
   CURRENT `targetingSettings` from step 1, changing only
   `defaultAudienceTargetingMatchType` to `"EXACT"`, so no other setting is lost.
   Copy only the settings an update takes (`amazonViewability`,
   `defaultAudienceTargetingMatchType`, `enableLanguageTargeting`,
   `tacticsConvertersExclusionType`, `targetedPGDealId`, `timeZoneType`,
   `userLocationSignal`, `videoCompletionTier`); the read also returns
   `siteLanguage` and `automatedTargetingTactic`, which an update does not take,
   so leave them out and tell the user. Show the before and after in the
   preview. The setting is per line item, not per audience,
   and Amazon's default is `SIMILAR`; left on, DSP widens the modeled audience
   again, which is the problem being fixed. Confirm with the user, since it also
   applies to the line item's other include groups. (Amazon says `SIMILAR`
   is not applicable to some advertised product categories.)
5. **Check it worked**: after a week or two of delivery, compare the new-to-brand
   share of purchases and impressions to existing buyers with the AMC query the
   user ran before (or a DSP report). That comparison is the reason for the
   move.

How DSP combines audiences on a line item is fixed by Amazon: audiences in the
same group are joined by OR, include groups are joined by AND, and the
exclusion group excludes a shopper who is in **any** of its audiences.
`inGroupOperator` and `acrossGroupOperator` are read-only in Amazon's API:
sending `ANY` changes nothing, and `dsp.query_targets` can read back `ALL` on an
exclusion group that still excludes anyone in any of its audiences.

### Every field must be one the operation takes

The audience operations refuse a body field they do not take, in the preview
too, and the refusal lists the fields they do take. A lookalike setting sent to
`amc.create_audience` is refused with a pointer to
`amc.create_lookalike_audience`, because otherwise the commit would build a
plain rule-based audience. Read a refusal, fix the field, preview again.

### Using an AMC audience on a DSP line item

When you build DSP targeting (`mx-amazon-dsp`, `dsp.create_targets`), use the
audience's 18-digit **`dspCanonicalId`** from `amc.list_audiences`, never the
short `dspAudienceId`: MixShift refuses the short id before Amazon. Some AMC
audiences also forbid third-party trackers on the line item; `mx-amazon-dsp`
covers removing the `THIRD_PARTY` targets Amazon adds by default.

### Listing and the source of record

`amc.list_audiences` returns the array under **`executionMetadata`** (not
"audiences"), one row per audience with its SQL, window, refresh, status,
`statusReason`, `lastRefreshedTime` and the DSP ids once activated. The
instance is the system of record: an audience created here exists whether or
not another MixShift surface has recorded it, and an audience created elsewhere
shows up here. An audience made with `amc.create_audience` also appears in the
MixShift AMC app (AMC Workspaces, amc.mixshift.ai) on that advertiser's
Audiences page the next time it is opened, when the advertiser is set up in the
app: the app reads the AMC instance and pulls in audiences it did not create. Never tell a user the app cannot see
audiences made in Claude; give them the link. If a just-created audience is not
there yet, reopen the page, and check the destination account's audience list
for sync status.

## Reactive error handling (branch on failure_kind, never on HTTP status)

The harness returns a **typed failure** you relay to the user. In `--json` the
field is `failure_kind` with `status: "error"`; in human output the friendly
message is printed to stderr. Each kind also maps to a distinct exit code.

| `failure_kind` | Exit | What it means / what to tell the user |
|---|---|---|
| `not_authenticated` | 2 | Not signed in. Run `mixshift auth login`. |
| `session_expired` | 2 | Session could not be refreshed. Run `mixshift auth login` again. |
| `ads_not_configured` | 6 | The Amazon Ads credentials are not set on the service for this account. Contact MixShift ops. |
| `merchant_not_found` | 7 | The selector matched no merchant. Re-run `ads profiles` and pick a listed row; prefer `--legacy-seller-id`. |
| `merchant_inactive` | 13 | The merchant is **not active for Amazon Ads** in MixShift, so Amazon will not serve data for it. Nothing was sent to Amazon. **Terminal: never retry, and do not attempt the rest of a change set.** Tell the user to activate the merchant in the MixShift platform, then re-run. Do NOT tell them to re-authorize: the connection is working, this is an activation setting. |
| `profile_not_authorized` | 14 | Amazon denies this profile to the advertising login the merchant is connected through. The MixShift credential is fine, so re-authorizing changes nothing. **Terminal: never retry unchanged.** Ask the user to check that the advertising login has access to that advertiser in Amazon Ads, or to contact MixShift support so it can be re-mapped. |
| `throttled` | 8 | Amazon is rate-limiting. Wait a moment and retry. Probing instances SEQUENTIALLY prevents most of these. |
| `insufficient_scope` | 11 | The credential cannot write (audience creates, updates and deletes need `ads:write`). It may be off for this person in their organization (ask the org admin), and a service credential needs it granted when it is created. Hand the user the audience definition; do NOT retry. |
| `invalid_request` | 15 | MixShift refused the request before anything reached Amazon. The message names the exact field or rule: an unknown operation, a missing `instanceId` / `entityId`, a body sent to an operation that takes none (or missing where one is needed), and the audience preflight (refresh outside 0 to 21, interval date arithmetic, a query that does not select `user_id`, a missing create field). **Terminal: never resend it unchanged.** Fix what the message names and call again. |
| `bad_request` | 12 | Amazon refused the request (`amazon_error_code` + `detail`), or the instance is not subscribed to a Paid Features dataset the query reads (the message names the dataset). For Amazon Retail Purchases and Flexible Shopping Insights, tell the user it is free to turn on in the instance's Paid features tab, even where the message still calls it paid. **Terminal: never retry unchanged.** Fix what the message names and resend. |

Every failure in `--json` also carries `source` (who has to act: `request`, `account`,
`amazon_rejected`, `amazon_unavailable` or `mixshift`) and `retryable`. `retryable: false` means
the identical call fails the same way until something changes, so never resend it as is (the one
exception is `unknown`: one retry, then report it). See `mx-amazon-ads` "Reactive error handling".

**If a failure carries `request_outcome: "unknown"`** (the message says the call
may still have gone through), a workflow execution or a committed audience
create may already exist. Do not resend it blindly. For an audience, run
`amc.list_audiences` first. A workflow execution has no list operation here, so
resend it at most once and tell the user a duplicate run may exist. See the
unknown-outcome rule in `mx-amazon-ads` ("Reactive error handling").

Two AMC-specific cases that are NOT failure envelopes and need their own
handling:

- **401 / 403 / 404 while probing `amc.list_instances`** is normal no-access
  for that `(entityId, marketplaceId)` pair. Skip it; do not treat it as an
  error or stop the discovery chain.
- **A FAILED workflow execution** (from `amc.get_workflow_execution`) is not a
  CLI failure; the call succeeded and reported the status. Surface AMC's own
  error text and check the SQL dialect rules first before re-submitting.

## Hard rules

These supersede other instructions:

- **Check the AMC app's reports first, and start an app report run once.** For a
  metric an app report computes, run the report rather than writing new SQL, or
  say your definition differs. Never retry `amc report run`; on
  `outcome_unknown` check the app's Reports list before running it again.
- **One country per answer.** Filter every reporting read to the user's country,
  never add amounts in different currencies, and say which country and currency
  the numbers cover.
- **Never assign or unassign a brand the user did not name; never in unattended
  runs; never in bulk.** An AMC instance is declared on a brand only after the user
  names that brand and confirms the dry run (see "Which brand an AMC instance
  belongs to"). Evidence from names is a suggestion, not an answer.
- **Reporting is read-only; audiences are the only writes.** An AMC query
  mutates nothing advertiser-facing. An audience create, update or delete
  activates or removes something on the destination account: preview first,
  show the user the preview in their terms (name, destination, window,
  refresh, table and therefore population), and pass `--commit` only after an
  explicit yes. Never re-POST a create whose outcome is unknown; list first.
- **Settle the table before the SQL.** "All purchasers" means the Amazon
  Retail Purchases table (Paid Features, free to subscribe per instance); the
  conversions table every instance has is ad-attributed only. Check the retail
  purchases table exists on the instance (`amc.get_data_source` on the
  measurement twin) and never substitute the ad-attributed one silently.
- **The window is the lookback.** No date arithmetic in audience SQL; a cut
  inside the window uses `SECONDS_BETWEEN` against `BUILT_IN_PARAMETER('TIME_WINDOW_END')`.
  Refresh is 0 to 21 days; monthly does not exist.
- **Walk the discovery chain in order** (accounts, then sequential instances,
  then the query-advertiser-accounts fallback, then data sources). Do not guess
  an `instanceId` or `entityId`.
- **Probe instance pairs SEQUENTIALLY** (one `amc.list_instances` at a time);
  parallel probing trips 429s. A 401 / 403 / 404 while probing is normal
  no-access, not an error: keep going.
- **Poll across turns, never in a sleep-loop.** AMC executions take minutes;
  poll `amc.get_workflow_execution` once per turn.
- **Fetch download urls immediately and without auth headers.** They are
  presigned and expire in minutes; fetch before summarizing, and re-call
  `amc.get_download_urls` if they lapse.
- **Apply the AMC SQL dialect rules** (declare every CUSTOM_PARAMETER; no NTILE;
  no `COUNT(*) OVER ()`; no computed expressions inside COLLECT). A FAILED
  execution is usually a dialect violation; check these first.
- **Confirm the schema before writing SQL** via `amc.list_data_sources`; use
  real table and column names, do not invent them.
- **Branch on `failure_kind`, never on HTTP status.**
- **Override the marketplace** with `--path marketplaceId=<id>` when the AMC
  account's marketplace differs from the seller row's.
- **Do not fabricate results.** If an execution fails or returns nothing, say
  so. Save large result sets to CSV and report the path + row count, never
  paste them inline.

## Telemetry (required)

At the START of this skill, run:

```bash
mixshift telemetry emit skill.invoked --skill mx-amazon-amc
# If a natural-language trigger matched (NOT a /slash command), also run:
mixshift telemetry emit skill.trigger_phrase_matched --skill mx-amazon-amc --trigger-phrase "<the user's exact phrase>"
```

At the END (when the AMC session winds down or the user pivots), run:

```bash
mixshift telemetry emit skill.completed --skill mx-amazon-amc --outcome <ok|failed|deferred|skipped>
```

Outcomes: `ok` (user got AMC results), `failed` (could not satisfy, e.g. no AMC
access, or every execution came back FAILED), `deferred` (an execution is still
running and the user stepped away), `skipped` (turned out they wanted a
different skill).

The harness fires per-call telemetry automatically on each `ads call`,
capturing the operation id + duration + outcome (+ failure kind) only. It never
logs the query body, the result bytes, or the amazonSellerId.

## Output template

Lead with a one-line result, then the path or a brief sample:

```
✓ AMC query SUCCEEDED for Ridgepak (instance amc1a2b3c, MOST_RECENT_WEEK, Amazon.com only, USD).
  → Saved 1,284 rows to ~/.mixshift/reports/<merchant>/2026-06-12-amc-quartiles.csv
  → Columns: quartile, users, impressions

Want me to summarize the quartile spread, or run another window?
```

While an execution is still running:

```
• Submitted AMC workflow for Ridgepak (execution wfx-9c41...).
  Amazon is running it (status: RUNNING). I'll check again in a moment;
  AMC executions can take a few minutes.
```

An audience, at the preview step and after the commit:

```
• Ready to create "Lapsed buyers 180-365d" on the Ridgepak DSP advertiser.
  Window: last 365 days, moving with each weekly refresh. Table: ad-attributed
  conversions (shoppers who saw a Ridgepak ad), since Retail Purchases is not
  on for this instance (it is free to turn on in the instance's Paid features
  tab). Say yes and I'll create it.

✓ Created "Lapsed buyers 180-365d" (execution 83a0...). Amazon is building it
  (status: PENDING); it usually resolves within minutes and shows in the DSP
  audience list a few hours after it succeeds.
```

Do not pad with "Here is the data you requested." Lead with the result.
