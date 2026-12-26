---
name: mx-amazon-report
description: >
  Pull Amazon SP-API reports on demand, directly from Amazon, for any
  merchant and window you need. This is the report analogue of mx-data-explore:
  a catalog-driven workhorse for fetching data MixShift may not already hold
  in the warehouse, or a known report for a specific ad-hoc time frame, so the
  user can analyze it, build with it, combine it with existing data, or store
  it for later workflows. Covers Seller Central flat-file reports (orders,
  listings, FBA inventory, FBA fees, returns, settlement), Sales and Traffic,
  Brand Analytics (JSON), and Vendor Central reports (JSON), plus the SP-API
  Product Pricing batch surface (featured offer expected price, competitive
  summary). Read-only, routes through the bundled harness CLI. Does not require
  brand setup, only that the user has signed in (`mixshift auth login`).
metadata:
  version: "0.5.4"
  author: "MixShift"
trigger_phrases:
  - pull a report
  - pull an amazon report
  - get a report from amazon
  - fetch a report
  - request a report
  - sales and traffic report
  - brand analytics report
  - search terms report
  - vendor sales report
  - fba inventory report
  - all orders report
  - settlement report
  - what reports can I pull
  - what amazon reports are available
  - get data amazon doesn't have in the warehouse
  - pull fresh data from amazon
  - buy box price
  - featured offer price
  - featured offer expected price
  - foep
  - what price wins the buy box
  - competitive pricing summary
  - competitor prices for my asins
---

# Amazon Report Pull

> Invocation note: run `mixshift` commands via the Bash tool. The command is normally on PATH, registered by the plugin session hook. If `mixshift` is not found, run the same arguments through `node "$MIXSHIFT_CLI"`. If that variable is also unset (normal in Cowork, which does not run the session hook), scan for the bundled CLI with `find / -maxdepth 9 -type f -path '*/harness/dist/cli.js' 2>/dev/null`. **If that returns more than one path, take the highest version, not the first line.** A machine keeps every version it has ever installed. Skip any path under a `.trash` folder, and read each remaining copy's version from `.claude-plugin/plugin.json` in its plugin folder (the path minus `/harness/dist/cli.js`), not from the path text and not by running it: many paths carry no version, and text order is not version order (as text, `0.8.10` sorts before both `0.8.9` and `0.9.0`). Set `MIXSHIFT_CLI` to the path you picked, then run every command as `node "$MIXSHIFT_CLI" <args>`. If both `mixshift` and `$MIXSHIFT_CLI` come back empty that does NOT mean the plugin is missing. Its CLI ships inside the plugin directory (an ID-named folder that a PATH or npm check will not reveal), which the scan locates. Say the CLI could not be found only after the scan has run to the end and printed no path; a scan that timed out or was stopped has not finished, so run it again before concluding anything. A `not_authenticated` error, or "No credentials found", means the CLI ran and the user is not signed in (normal in every fresh Cowork sandbox): that is a sign-in, so use the `mx-auth-login` skill (Path A, device-init), and never report the plugin, its CLI or the connector as not installed. **In a resumed conversation, resolve the CLI again this way; never reuse an absolute `cli.js` path from earlier turns.** The plugin may have updated since, and an old path keeps running the old version.


## About the Amazon report surface (authoritative, do not guess)

When characterizing this capability to the user, use these facts:

- **What it is:** an on-demand pull of Amazon Selling Partner API (SP-API)
  reports, straight from Amazon, for the merchants the signed-in MixShift
  tenant is authorized for. It is a first-class, user-driven capability. Before
  pulling, you check whether the warehouse already holds the data and let the
  user choose (see "Warehouse-first" below), but you never refuse a requested
  pull.
- **Routing:** all calls flow through the harness CLI (`mixshift amazon ...`),
  which talks to MixShift's service at `mcp.mixshift.io` using the same Bearer
  token as the warehouse query path (from `~/.mixshift/auth/credentials`, no
  `.json` extension). The service holds the Amazon SP-API credentials
  server-side and the single static egress IP. The plugin never holds SP-API
  secrets, and Claude never sees them.
- **Division of responsibility:** the plugin owns the catalog (which reports
  exist, how to call and parse them) and the calling conventions. The service
  owns security: which merchants are authorized, which reports Amazon will
  allow, talking to Amazon. If the plugin and service disagree, the service
  wins. That is why we do not pre-filter the catalog on guesses about what is
  restricted (see "Reactive error handling" below).
- **Lifecycle:** every pull is keyed by a `run_id` (a service-minted UUID).
  Three steps: start (kick off the run), poll (is it done?), get (fetch the
  document). A report can take anywhere from a few seconds to several minutes
  to generate on Amazon's side.
- **Document formats:** flat-file reports come back as TSV (tab-separated,
  sometimes with a leading UTF-8 byte-order mark). Vendor and Brand Analytics
  reports come back as JSON. The catalog's `document format` field tells you
  which. The bytes are returned as-is and never transcoded.
- **Pricing sibling:** the same CLI also exposes Amazon's Product Pricing
  batch endpoints (`mixshift amazon pricing ...`) for live featured offer /
  Buy Box pricing. Same Bearer token, same typed-failure envelope, but a few
  conventions differ from reports; see "Product Pricing pulls" below.

If the user asks "where does this data come from," lead with "directly from
Amazon's SP-API, pulled through MixShift's service," not a guess.

## When to use this skill

Trigger when the user wants to **pull a report from Amazon**, for example:

- "Pull the Sales and Traffic report for Ridgepak last month"
- "Get me the Brand Analytics search terms report for last week"
- "I need the all-orders report for a specific date range"
- "Fetch FBA inventory for Summit"
- "What Amazon reports can I pull?"
- "Get data Amazon has that isn't in the warehouse yet"
- "Pull the vendor sales report and save it so I can build on it"
- "What price would we need to win the Buy Box on these SKUs?"
- "Who is winning the featured offer on these ASINs right now?"

The core user story this serves: *"I want to get data MixShift doesn't yet
have, or for a specific time frame, on demand, so I can analyze it, build with
it, combine it with existing data, or store it for later workflows."*

### Warehouse-first: check, reason, and ask (do this before pulling)

`mx-data-explore` queries data MixShift **already holds** in the MySQL warehouse.
This skill pulls **fresh data from Amazon**. Most of the scheduled SP-API and
vendor feeds are already ingested into the warehouse on a recurring basis, so
for a lot of routine requests the data is **already there** and a fresh pull is
slower and redundant. Before you start a run, work through these four steps:

1. **Reason about coverage first.** Look at what the user actually wants (report
   type, grain, window, merchant) and form a hypothesis about whether the
   warehouse already holds it. The catalog's `warehouse coverage` tag (`have` /
   `partial` / `none`) is a **coarse hint**, not a verdict. It tells you a
   related table probably exists; it does NOT tell you the grain, window, or
   exact columns line up. Treat it as a starting prior, then reason.
2. **Check the warehouse.** When your hypothesis is "the warehouse probably has
   this," actually look: use `mx-data-explore` to see whether a relevant table is
   present and how fresh / complete it is for the window the user asked for.
   Confirm rather than assume.
3. **Ask the user which they want.** When the warehouse plausibly covers the
   request, surface the choice plainly, for example: *"MixShift's warehouse
   already holds Sales and Traffic data through yesterday, so I can pull that
   from the warehouse in seconds. Or I can pull the raw report straight from
   Amazon if you want the exact source file, a grain the warehouse doesn't
   keep, or a window it hasn't loaded. Which would you like?"* Let them decide.
4. **Reason about whether a fresh pull is actually necessary.** Even after they
   answer, use judgment. If they want something the warehouse genuinely cannot
   give (a specific historical window not loaded, a finer grain, the raw file to
   archive or combine), a fresh pull is the right call. If the warehouse copy
   fully satisfies the need, say so and save them the wait.

**Vendor Central (1P) is the clearest case.** The warehouse already holds
vendor sales (`vendor_sales_manufacturing_asin`, `vendor_sales_sourcing_asin`),
traffic (`vendor_traffic_asin_daily`), inventory
(`vendor_inventory_manufacturing_asin_daily`,
`vendor_inventory_sourcing_asin_daily`) and net pure product margin
(`vendor_netpureproductmargin_asin_daily`), typically about 3 days behind today
(the same lag Amazon's own vendor reports have). For a recurring or scheduled
vendor task, prefer the warehouse: a fresh vendor pull has strict window rules
(see Pattern 4), and a request that breaks one fails outright. Pull from Amazon
only for a window or grain the warehouse lacks.

This is an **explicit step and a courtesy, NOT a hard gate.** If the user wants
the Amazon report, pull it. Never refuse a requested pull because the warehouse
"probably has it" already. The goal is to inform the choice, not to block it.

#### The table <> report mapping is NOT 1:1 (reason, do not mechanically map)

The hard part of step 1 is that there is **no clean mapping** from a warehouse
table back to the SP-API report(s) that feed it. The warehouse is a transformed
layer, not a raw mirror, so you have to reason about coverage semantically
rather than looking it up:

- **Columns are renamed and derived.** Warehouse column names often differ from
  the report's raw field names, and many columns are computed (period
  roll-ups, normalized identifiers, blended or ratio metrics) and have no direct
  counterpart in any single report.
- **Grain can change.** A report might be ASIN-by-day while the warehouse table
  is rolled up to brand-by-week (or the reverse). "We have Sales and Traffic"
  can still mean the warehouse lacks the exact grain the user is asking for.
- **Sources are joined and merged.** One warehouse table is frequently built
  from **several** reports plus dimension tables, and some tables are populated
  from the **Ads API**, not SP-API reports at all. So a table existing does not
  cleanly imply "this one report is redundant."

Because of all this, **coverage is a judgment call, and that is exactly where
your reasoning is needed.** Do not mechanically equate a table name with a
report type. Reason about whether the *data the user wants* is present at the
*grain and window* they want, and when you are unsure, say you are unsure and
offer both paths (check the warehouse, or pull fresh) rather than guessing.

**Do NOT use this skill** when the user wants an opinionated analysis (daily
health check, bid recommendations, monthly performance report). Those are
separate skills with their own context prerequisites. This skill pulls raw
report data; it does not interpret it for you beyond surfacing it cleanly.

## Prerequisites the user needs

| State | How to check | What to do if missing |
|---|---|---|
| Signed in to MixShift | `~/.mixshift/auth/credentials` exists | Direct the user to run `mixshift auth login` (or say "sign in to MixShift" in chat). Reports fail with `not_authenticated` until then. |
| SP-API enabled for the tenant | Inferred from a successful `amazon merchants` call | If a call returns `spapi_not_configured`, on-demand report pulls are not turned on for this MixShift account yet. Tell the user to contact MixShift ops. |
| A target merchant | `mixshift amazon merchants` | Lists the seller/vendor accounts this tenant can pull for. See merchant selection below. |

Brand setup is **not required.** You only need a signed-in session. A specific
`amazonSellerId` (from `amazon merchants`) is needed only when the tenant has
more than one merchant; if there is exactly one, the service infers it and you
can omit `--seller-id` entirely.

## Merchant selection (read this, it is the most common mistake)

Report commands take a `--seller-id` that is the **Amazon seller/vendor ID**
(Amazon's merchant token, e.g. `A2EUQ1WTGCTBG2`), surfaced by
`mixshift amazon merchants`. This is **NOT** the numeric warehouse `SellerID`
you see in `mx-data-explore` or `mixshift brand list`. They are different
identifiers for different systems.

`--seller-id` is **optional when the tenant has exactly one merchant** (the
service infers it). It is **required when the tenant has more than one**: omit
it and the run fails with `merchant_not_found`. When in doubt, resolve it
explicitly so the pull targets the merchant the user meant.

**Always resolve the merchant through `mixshift amazon merchants`:**

```bash
mixshift amazon merchants            # human table
mixshift amazon merchants --json     # structured, for matching by name
```

The base columns are: `amazonSellerId`, `legacySellerId`, `name`, `type`
(Seller/Vendor), `region`, `marketplace`, `authorized`. Two things to know:

- **`legacySellerId` is always present** and is the exact per-marketplace
  warehouse record id. It is the deterministic disambiguator: prefer it over
  `amazonSellerId` + `--marketplace` whenever you have it (which is always).
- **The list shows EVERY marketplace row of an authorized seller**, not just
  the cron-activated ones, because SP-API tokens are region-scoped. There is a
  `cronActive` field: it marks the rows MixShift has activated for its own
  scheduled pulls. It is a display/filter signal only, NOT an auth gate: a row
  with `cronActive: false` is still pullable on demand here. Filter on it
  client-side only if you specifically want the cron-activated subset.
- **`authorized` is the reauth signal**: `authorized: no` means the merchant's
  Amazon access grant has lapsed and the pull may fail with `reauth_required`.
  Treat it as the warn-before-you-pull signal.

### One seller-id can span several marketplaces

A single `amazonSellerId` is **not** unique per row. The same merchant token
fans out to one record per marketplace (US, CA, MX, BR, and so on), and each is
a distinct warehouse record with its own `legacySellerId`. If you pick a brand
and pass only its `amazonSellerId`, the service has to guess which marketplace
you meant, and it can attribute the run to the wrong one (for example Brazil
instead of US) even though the report data still comes back correct. Carry the
full identity so attribution is exact.

To pull for a brand the user names:

1. Run `amazon merchants --json`.
2. Match the user's brand wording against the `name` field (case-insensitive,
   allow partial / fuzzy matches).
3. Look at **all** rows that match. If the same `amazonSellerId` appears on more
   than one row, that is the multi-marketplace fan-out. Pick the row for the
   marketplace the user wants; if it is not obvious (and they did not name a
   country), show the matching rows and ask which marketplace.
4. From the chosen row, carry identity end to end. The cleanest pin is the
   single deterministic key:
   - pass `--legacy-seller-id <legacySellerId>` (always present, and the
     service treats it as the authoritative record id).

   `--legacy-seller-id` alone uniquely identifies the row, so you do not need
   anything else with it. If for some reason you are working from a row without
   a `legacySellerId`, fall back to `--seller-id <amazonSellerId>` **plus**
   `--marketplace <marketplaceId>` together; never the seller token by itself.
5. If the chosen row reports `authorized: no`, warn the user before pulling: the
   SP-API grant for that merchant may have lapsed and the pull can fail with
   `reauth_required` until it is re-connected in the MixShift app.

If you do pass only a shared `--seller-id` and it is ambiguous, the service
returns `merchant_not_found` with a **candidates** list (one entry per
marketplace, each with its `legacySellerId`). The harness prints these as ready
to-run hints; pick the right marketplace and re-run with that
`--legacy-seller-id`.

**Hard rule: never downgrade a specific row to the bare shared key.** Once you
have identified the marketplace row the user meant, send its `--legacy-seller-id`
(or, lacking that, `--seller-id` together with `--marketplace`). Do not send the
bare `--seller-id` alone. The seller token by itself is ambiguous and invites
mis-attribution.

If no merchant matches, run `amazon merchants` and show the user the list
rather than guessing an ID.

## Available harness commands

All commands accept `--json` for structured output and `--data-dir` to
override the data directory.

```
mixshift amazon merchants
mixshift amazon list-reports [--applies-to seller|vendor] [--group <name>]
mixshift amazon describe-report <reportType>

mixshift amazon report start [--seller-id <amazonSellerId>] --type <reportType>
                             [--legacy-seller-id <id>]
                             [--start <date>] [--end <date>]
                             [--marketplace <id>]
                             [--option <key=value> ...]
mixshift amazon report poll <runId>
mixshift amazon report get  <runId> [--out <path>]

mixshift amazon report run   ...same flags as start... [--out <path>]
                             [--interval-ms <n>] [--max-wait-ms <n>]

mixshift amazon pricing get-featured-offer-expected-price-batch   # alias: foep-batch
mixshift amazon pricing get-competitive-summary-batch             # alias: cs-batch
mixshift amazon pricing poll-run <runId>
mixshift amazon pricing get-run-result <runId>
```

The four `pricing` commands are a sibling surface with their own flags and
conventions; the full synopsis lives in "Product Pricing pulls" below.

- `report start` returns a `run_id` immediately (it does NOT wait for the
  document). **Only a start that succeeded has one.** A start that failed
  (throttled, paced, refused) prints `"status": "error"` and a `failure_kind`,
  and no `run_id`: no report was requested, so there is nothing to poll. Check
  every start before you poll; see "Check every start for a run_id" below.
- `report poll <runId>` returns `{ ready, status }`. **Gate on `ready`
  (boolean), never on the `status` string.**
- `report get <runId>` fetches the document once ready. It is safe to call
  before ready: it returns `ready: false` and exit code 10 (not an error),
  so you can use it as the poll itself. **With `--out`, it streams the document
  straight to the file in chunks, so a report of ANY size lands on disk** (it
  never buffers the whole thing in memory, so there is no size ceiling and no
  crash on multi-GB reports). Without `--out`, a small document prints inline
  and a large one is auto-saved to a file and returned as a handle + preview
  (pass `--inline` to force the full doc inline). **Default to `--out`** so
  document size is never the user's concern; reserve the no-`--out` path for a
  quick peek at a small result.
- `report run` does start + poll-until-ready + get in one blocking call. It is
  **TERMINAL-ONLY** (see the Cowork constraint below).

## The poll-across-calls pattern (CRITICAL for chat surfaces)

Chat hosts (Cowork, claude.ai) cap the Bash tool at roughly **45 seconds**. A
report can take minutes to generate on Amazon's side. A blocking wait will be
killed mid-flight and you will lose the run.

So in chat, **never block**. Run start, poll, and get as **separate tool
calls**, each of which returns in well under a second:

```bash
# 1. Start the run (returns immediately with a run_id).
#    Carry full identity from the chosen `amazon merchants` row: --seller-id,
#    --marketplace, and --legacy-seller-id (when the row has one), so the run is
#    attributed to the exact merchant + marketplace and not re-guessed.
mixshift amazon report start --seller-id A2EUQ1WTGCTBG2 \
  --marketplace ATVPDKIKX0DER \
  --type GET_SALES_AND_TRAFFIC_REPORT \
  --start 2026-05-01 --end 2026-05-31 \
  --option dateGranularity=DAY --json

# -> { "status": "ok", "run_id": "3f2c...", "report_status": "IN_QUEUE" }

# 2. Poll. Repeat this across separate turns until ready is true.
mixshift amazon report poll 3f2c... --json
# -> { "status": "ok", "ready": false, "report_status": "IN_PROGRESS" }
# ...a turn or two later...
# -> { "status": "ok", "ready": true,  "report_status": "DONE" }

# 3. Fetch once ready true, writing to a file.
mixshift amazon report get 3f2c... --out ~/.mixshift/reports/<merchant>/sat-may.json --json
# -> { "status": "ok", "ready": true, "out_path": "...", "bytes": 48213 }
```

Practical guidance for chat:

- After `start`, tell the user the run is going and that you will check on it.
  Then call `poll` once. If `ready` is false, surface the status ("Amazon is
  still generating it, status IN_PROGRESS") and either wait for the user's next
  turn or poll again after a short beat. Do not sit in a tight Bash loop.
- You can skip a separate `poll` and just call `report get` repeatedly: it
  returns `ready: false` (exit 10) until the document is available, then
  returns the bytes. Either approach works; `get` is one fewer command.
- The `run_id` stays valid across turns and even across separate CLI
  invocations, so a slow report is never lost: poll it again later.

**`report run` (the blocking convenience) is for a real terminal only.** It can
run for minutes, which blows past the chat Bash ceiling. Use it when you know
you are in a terminal session (not Cowork, not claude.ai). In chat, always use
start / poll / get separately.

### Check every start for a run_id (before you poll)

A report exists only if `report start` returned a `run_id`. Read the answer of
**every** start before you poll anything:

- **`run_id` present** (`"status": "ok"`): the report is requested. Poll that
  `run_id`.
- **No `run_id`** (`"status": "error"` with a `failure_kind`, or exit code not
  0): **the start failed and no report was requested. Do not poll.** There is
  nothing to wait for, and `report poll` / `report get` refuse anything that is
  not a run id. Read `failure_kind`:
  - `throttled` or `paced` (exit 8): Amazon or MixShift held the start back.
    Wait `retry_after_ms` (about 30 seconds if it is absent), then **start the
    same report again**, and check that answer the same way. A throttled start
    is never a run in progress.
  - Any other kind: follow the failure table below (fix the request, sign in,
    and so on). Do not start it again unchanged.
- **Never pass an empty value, the word `undefined`, or a variable you did not
  check to `report poll` or `report get`.** If you have no `run_id` for a
  report, tell the user that report did not start and why, instead of saying
  it is generating.

### Starting several reports

When the user wants several reports (several types, windows, merchants or ASIN
groups), **start them one by one and check each `run_id` before you start the
next.** Do not fire several starts at once in a background or parallel script
that never reads their answers: Amazon throttles starts that arrive together,
and the ones that were throttled come back with no `run_id`.

1. Start the first report and read its answer.
2. If it has a `run_id`, write it down next to the report it belongs to. If it
   came back `throttled` or `paced`, wait `retry_after_ms` and start that same
   report again before moving on. If it failed any other way, record the
   failure for that report and move on.
3. Start the next report, and repeat.
4. Poll only the reports that have a `run_id`. Tell the user which reports
   started and which did not, and why.

In chat, make each start its own tool call so it returns well inside the Bash
ceiling; when a start is throttled, tell the user and start it again on a later
call after the wait. In a real terminal, a script can do the same in sequence:

```bash
# One at a time: start, check run_id, start again after a throttle, then the next.
for type in GET_MERCHANT_LISTINGS_ALL_DATA GET_FBA_MYI_UNSUPPRESSED_INVENTORY_DATA; do
  while :; do
    out=$(mixshift amazon report start --legacy-seller-id <id> --type "$type" --json)
    run_id=$(printf '%s' "$out" | sed -n 's/.*"run_id": "\([^"]*\)".*/\1/p')
    if [ -n "$run_id" ]; then echo "$type $run_id"; break; fi   # started: keep this run_id
    kind=$(printf '%s' "$out" | sed -n 's/.*"failure_kind": "\([^"]*\)".*/\1/p')
    case "$kind" in
      throttled|paced)                                          # not started: wait, start again
        ms=$(printf '%s' "$out" | sed -n 's/.*"retry_after_ms": \([0-9]*\).*/\1/p')
        sleep $(( ${ms:-30000} / 1000 + 1 )) ;;
      *) echo "$type did not start ($kind): no run_id, nothing to poll" >&2; break ;;
    esac
  done
done
```

(Both example types are snapshots, which take no window. For a type that
needs one, add `--start` / `--end` and any `--option`; check `describe-report`
for its window rule.) Then poll each printed `run_id`.

## Set duration expectations before you start (do this every time)

Report generation is genuinely slow on Amazon's side, and users who aren't
warned read the wait as the plugin being broken. Before calling `report
start`, tell the user plainly that this is not instant: report generation
commonly takes several minutes, and for some report types longer. Do not let
the first sign of duration be silence.

**Brand Analytics search-terms reports are a special case.** Amazon throttles
`GET_BRAND_ANALYTICS_SEARCH_TERMS_REPORT` heavily per account. When you pull
this report type, say so up front: this one is slow even by report-pull
standards, you expect to see `429`/`throttled` responses while polling, and
that is Amazon rate-limiting, not a failure. The right behavior on a
`throttled` response **while polling a `run_id`** is to back off and keep
polling patiently, not to treat it as an error or stop. A `throttled` answer
to `report start` is different: it has no `run_id`, so no report was
requested. Wait `retry_after_ms` and start it again (see "Check every start
for a run_id").

**Never suggest canceling a pull just because it is slow.** This is an
established team rule: slowness alone is not a reason to stop. The only
legitimate reason to stop polling a run is a real terminal outcome:
`failure_kind: report_fatal` (Amazon returned FATAL/CANCELLED) or another
genuine error surfaced by the harness. Once a run has a `run_id`,
`IN_QUEUE`, `IN_PROGRESS`, and `throttled` are all normal mid-flight states;
keep going.

**Give periodic progress updates while polling**, especially across a string
of turns: restate what you're waiting on, how long it's been, and the last
status you saw (e.g. "Still waiting on the search-terms report, about 4
minutes in, Amazon returned a rate-limit on the last check so I'm backing off
and trying again"). Silence during a multi-minute wait is what reads as
broken, not the wait itself.

## Product Pricing pulls (FOEP and Competitive Summary)

Shipped in harness 0.5.18 as a sibling of `amazon report`, sharing its Bearer
token and typed failure handling. Instead of asking Amazon to generate a
document, these commands return live pricing answers per item. Two operations,
named verbatim after Amazon's:

| Command (alias) | Keyed by | What it answers |
|---|---|---|
| `pricing get-featured-offer-expected-price-batch` (`foep-batch`) | **SKU** | What would this SKU need to be priced at to win the Featured Offer (the Buy Box)? |
| `pricing get-competitive-summary-batch` (`cs-batch`) | **ASIN** | Who currently wins the Featured Offer for this ASIN, with reference prices and (opt-in) lowest-priced offers? |

The keying is Amazon's contract, not ours: FOEP takes **SKUs** (your own
listings), Competitive Summary takes **ASINs** (anyone's products). Do not
swap them.

```
mixshift amazon pricing get-featured-offer-expected-price-batch
    --skus <sku1,sku2,...>
    [--amazon-seller-id <id>] [--legacy-seller-id <id>] [--marketplace <code>]
    [--async]

mixshift amazon pricing get-competitive-summary-batch
    --asins <asin1,asin2,...>
    [--amazon-seller-id <id>] [--legacy-seller-id <id>] [--marketplace <code>]
    [--included-data featuredBuyingOptions,referencePrices,lowestPricedOffers]
    [--async]

mixshift amazon pricing poll-run <runId>
mixshift amazon pricing get-run-result <runId>
```

Item lists travel inline (comma-separated) or via `--skus-file` /
`--asins-file` (one item per line, `#` comments allowed; fixed in 0.5.28,
broken in 0.5.18-0.5.27). Prefer the file flags past a couple dozen items:
they sidestep shell command-length limits entirely. `--included-data`
(Competitive Summary only) defaults to
`featuredBuyingOptions,referencePrices`; add `lowestPricedOffers` when the
user wants the cheapest competing offers too.

### Merchant flags: pricing does NOT take `--seller-id`

The same Amazon merchant token that report commands accept as `--seller-id`
travels here as **`--amazon-seller-id`**. There is no `--seller-id` flag on
the pricing subcommands. Everything else (resolving the row via
`amazon merchants --json`, preferring `--legacy-seller-id`, the marketplace
fan-out rules) carries over unchanged from "Merchant selection" above.
`--marketplace` accepts a country code (`US`, `UK`, ...) or a raw
marketplaceId, same as the report commands.

### Sync vs --async (the sync caps, and what it means in chat)

- **Sync is the default.** It returns the full per-item `responses` array
  inline and caps at 200 items for FOEP and 100 ASINs for Competitive Summary.
  The service works the list in batches (40 for FOEP, 20 for Competitive
  Summary, Amazon's limit) with ~35 s pacing between batches, so a full sync
  job can take ~2.5 to 3 minutes. Fine in a terminal; fatal in chat, where the
  Bash tool ceiling is ~45 seconds. **In chat, keep Competitive Summary sync
  calls to 20 ASINs (one batch) and FOEP to a couple dozen items at most**
  (one service-side batch each); anything larger goes `--async`. A second
  batch for the same seller within about a minute waits ~35 s for pacing, so
  in chat use `--async` for anything past one batch. A sync call over the cap
  (100 ASINs Competitive Summary, 200 SKUs FOEP) fails fast with kind
  `too_many_items` (HTTP 400): switch to `--async`, do not retry it unchanged.
- **`--async` is for larger lists** (the client models up to 5,000 items per
  run; chunk beyond that). It returns `{ runId, status, itemsTotal }`
  immediately and you poll across calls, same discipline as reports.

### Poll across calls (async pricing runs in chat)

```bash
# 1. Start (returns immediately with a runId)
mixshift amazon pricing cs-batch --legacy-seller-id 574 \
  --asins B0ABC1234,B0DEF5678,B0GHI9012 --async --json
# -> { "ok": true, "runId": "9c41...", "status": "IN_QUEUE", "itemsTotal": 3 }

# 2. Poll across turns until status is DONE
mixshift amazon pricing poll-run 9c41... --json
# -> { ..., "status": "IN_PROGRESS", "itemsTotal": 3, "itemsCompleted": 0, ... }

# 3. Fetch the per-item responses once status is DONE
mixshift amazon pricing get-run-result 9c41... --json
# -> { ..., "status": "DONE", "itemsSucceeded": 3, "itemsFailed": 0,
#      "responses": [ ... one entry per ASIN/SKU ... ] }
```

**Done-ness on the pricing surface is the `status` string.** This is the one
deliberate inversion from reports: pricing runs have no `ready` boolean and no
exit-code-10 "not ready" convention. `poll-run` exits 0 while the run is still
`IN_QUEUE` / `IN_PROGRESS`; keep polling until `status` is `DONE`, then call
`get-run-result`. `poll-run` is the only poll on this surface: do NOT use
`get-run-result` as the poll the way `report get` doubles as one (it has no
"not ready" signal). Pace polls as for reports: poll once, surface progress
(`itemsCompleted` counts finished BATCHES, not items: progress is
`itemsCompleted` / ceil(`itemsTotal` / 20) for Competitive Summary, / 40 for
FOEP), and wait a beat or the user's next turn
before polling again; catalog-size runs take minutes. `FATAL` and `CANCELLED`
are terminal; `errorDetail` says why. The runId stays valid across turns and
CLI invocations, so a slow run is never lost.

A run can finish `DONE` and still contain per-item failures: check
`itemsFailed`, and each entry in `responses` carries its own HTTP-style
`status` and `errors`. Report partial failures to the user instead of
averaging over them.

### Recovering a run after the process died (scheduled tasks)

Every `--async` submit is recorded to `<data dir>/pricing-runs.json` (0.5.28+),
and the server persists every run independently, so a killed process loses
NOTHING. From any later shell call, even a brand-new session with no memory of
the submit:

```bash
mixshift amazon pricing runs            # newest first: runId, op, last-seen status
mixshift amazon pricing poll-run <id>   # refreshes status from the server
mixshift amazon pricing get-run-result <id> --json > result.json
```

This is the backbone of the **scheduled-task pattern** (Cowork scheduled runs,
where each Bash call is capped around 45 s and a sync batch can be killed
mid-flight):

1. First call: submit with `--async` (returns in ~1 s). Do nothing else.
2. Next call(s): `pricing runs` to find the handle if you do not have the
   runId, then `poll-run` once per call until `DONE`.
3. Final call: `get-run-result` redirected to a file.

Never run a large sync batch inside a scheduled task; submit async and spread
the poll over separate calls instead of shrinking the batch size. The ledger
lives in the data dir, so the anchored `MIXSHIFT_DATA_DIR` that keeps service
credentials alive across fresh sandboxes (see mx-auth-service-setup) keeps run
handles alive too. Statuses shown by `pricing runs` are last-seen on this
machine; `poll-run` is the source of truth.

### Reading and persisting pricing results

- Results print to stdout as pretty-printed JSON; there is no `--out` flag on
  this surface. Past a few dozen items the inline output can blow the chat
  Bash output cap and truncate mid-array, so redirect to a file and read
  slices from the file:
  `mixshift amazon pricing get-run-result <runId> --json > ~/.mixshift/reports/<merchant>/<date>-pricing.json`.
- FOEP answers live in each response item's
  `body.featuredOfferExpectedPriceResults[]` (the expected listing price plus
  the current and competing featured offers). Competitive Summary answers live
  in `body.featuredBuyingOptions`, `body.referencePrices`, and (when
  requested) `body.lowestPricedOffers`.
- These are live, point-in-time prices. The warehouse does not serve a
  "current Buy Box price" lookup, so the warehouse-first courtesy check from
  reports usually has nothing to offer here; going straight to Amazon is
  normal.
- Failures use the same failure kinds and remediation as the table below,
  and the same numeric exit codes: the harness shares one exit-code mapping
  across the report and pricing commands, so the table's exit column applies
  on both surfaces. One 0.5.18 caveat remains: in `--json` the pricing
  surface reports the kind under `kind` (with `status: "failed"`), not
  `failure_kind`. Branch on the typed kind, never the exit number.

## Workflow patterns

### Pattern 0 - User does not know what is available
```
User: "What Amazon reports can I pull?"
You:  Run `mixshift amazon list-reports`. It is grouped (Orders, FBA
      Inventory, Brand Analytics, Vendor, etc.). Surface the groups that fit
      what the user does (seller vs vendor). If they are a vendor, filter:
      `mixshift amazon list-reports --applies-to vendor`. Point them at
      `describe-report <type>` for the details on any one.
```

### Pattern 1 - Detail on one report type before pulling
```
User: "What's in the Sales and Traffic report?"
You:  Run `mixshift amazon describe-report GET_SALES_AND_TRAFFIC_REPORT`.
      It shows purpose, who it applies to, document format, the window rule
      (required / optional / forbidden), reportOptions knobs, parse hints,
      and warehouse coverage. Read the window rule before starting a run:
      some reports REQUIRE a --start/--end, some REJECT one.
```

### Pattern 2 - Straightforward pull (chat, poll-across-calls)
```
User: "Pull last month's Sales and Traffic for Ridgepak, daily grain"
You:  1. Resolve the merchant: `amazon merchants --json`, match "Ridgepak"
         by name, take its amazonSellerId.
      2. Check the window rule via describe-report if unsure. Sales and
         Traffic REQUIRES a window.
      3. Start:
         mixshift amazon report start --seller-id <amazonSellerId> \
           --type GET_SALES_AND_TRAFFIC_REPORT \
           --start 2026-05-01 --end 2026-05-31 \
           --option dateGranularity=DAY --json
      4. Poll across turns until ready (see the pattern above).
      5. Get with --out to save, then report the path + byte size.
```

### Pattern 3 - Report with reportOptions (Brand Analytics)
```
User: "Get the Brand Analytics search terms report for last week"
You:  1. Resolve merchant (must have Brand Registry; if Amazon rejects with
         restricted_report, relay that - it means this tenant/merchant lacks
         the Brand Analytics entitlement).
      2. describe-report GET_BRAND_ANALYTICS_SEARCH_TERMS_REPORT to confirm
         the reportPeriod option and window rule.
      3. Before starting, tell the user this report type is heavily
         throttled by Amazon per account: it can take several minutes, and
         429/throttled responses while polling are expected and normal, not
         an error.
      4. Start with the option:
         mixshift amazon report start --seller-id <id> \
           --type GET_BRAND_ANALYTICS_SEARCH_TERMS_REPORT \
           --option reportPeriod=WEEK \
           --start 2026-05-24 --end 2026-05-30 --json
         (A WEEK window runs Sunday to Saturday: 2026-05-24 is a Sunday.
         Amazon refuses a Monday-to-Sunday week.)
      5. Poll, then get with --out (this one is JSON; use a .json file).
         The Search Terms report has NO server-side filter, so the whole
         marketplace term set comes back and it can be very large. Always
         pull it with --out (it streams to disk at any size). Keep polling
         patiently through any `throttled` responses and give the user a
         progress update every turn or two; only a real `report_fatal`
         warrants stopping.
```

**Window rules for every Brand Analytics report** (the catalog's
`describe-report` states them per report): WEEK runs Sunday to Saturday (a
start date that is not a Sunday is refused), MONTH is a whole calendar month,
QUARTER is a whole calendar quarter, and a request cannot span two periods. A
period that ended very recently, or that falls outside the data range Amazon
still serves, is refused as "not available yet"; end the window at least 3 days
back.

**Two Brand Analytics reports are deprecated by Amazon and always fail:**
`GET_BRAND_ANALYTICS_ALTERNATE_PURCHASE_REPORT` and
`GET_BRAND_ANALYTICS_ITEM_COMPARISON_REPORT`. Amazon answers every request for
them with "This report is now deprecated." If the user asks for one, say so up
front and do not start a run. `list-reports` and `describe-report` mark them
as deprecated. Offer the live Brand Analytics reports instead, after checking
`describe-report` to see whether any of them answers the user's question.

**Filtering to a set of products (use Search Catalog Performance, not Search
Terms).** If the user wants Brand Analytics narrowed to specific ASINs, the
clean answer is `GET_BRAND_ANALYTICS_SEARCH_CATALOG_PERFORMANCE_REPORT`, which
takes a real server-side `asins` filter (a space-separated ASIN list). The
Search Terms report has no filter at all, so do not promise filtering there.
```
User: "Brand Analytics search performance for just these 3 ASINs, last week"
You:  1. Resolve merchant (Brand Registry required, same as above).
      2. describe-report GET_BRAND_ANALYTICS_SEARCH_CATALOG_PERFORMANCE_REPORT.
         Note the window rule: a WEEK window must run Sunday to Saturday and
         cannot span two periods.
      3. Start with reportPeriod + the asins filter (space-separated, so quote
         the whole value):
         mixshift amazon report start --seller-id <id> \
           --type GET_BRAND_ANALYTICS_SEARCH_CATALOG_PERFORMANCE_REPORT \
           --option reportPeriod=WEEK \
           --option "asins=B0XXXX1111 B0XXXX2222 B0XXXX3333" \
           --start 2026-05-24 --end 2026-05-30 --json
      4. Poll, then get with --out (JSON).
```

**ASIN-level Search Query Performance (SQP): the `asin` reportOption is
REQUIRED.** `GET_BRAND_ANALYTICS_SEARCH_QUERY_PERFORMANCE_REPORT` is the one
Brand Analytics report type where Amazon will not generate anything without a
`reportOptions.asin` value. Omitting it does not fail fast: Amazon accepts the
request and then fails the report with FATAL during processing, with no
useful error message, so always pass it. Watch the key name: this report uses
the SINGULAR `asin`, while Search Catalog Performance (above) uses the PLURAL
`asins`. Gather the ASIN list first (from brand context's hero SKUs, a quick
warehouse pull, or by asking the user), and remember the window rule: a WEEK
window must run Sunday to Saturday (MONTH/QUARTER are calendar periods
instead), and a request cannot span two periods. Amazon caps this option at
200 characters per report (about 18 ASINs), but you do not need to chunk
anything yourself: `amazon report run` auto-batches any-size ASIN lists into
multiple pulls and merges the resulting JSON into one file, so pass the full
list. A large list means a proportionally longer, more throttle-heavy run;
poll patiently through it the same as the Search Terms report above, and give
the user a progress update every turn or two.
```
User: "Search Query Performance for these 40 ASINs, last week"
You:  1. Resolve merchant (Brand Registry required, same as above).
      2. describe-report GET_BRAND_ANALYTICS_SEARCH_QUERY_PERFORMANCE_REPORT
         to confirm the reportPeriod and asin options and the window rule.
      3. Start (or, in a real terminal, run) with reportPeriod + the full
         ASIN list under the singular `asin` key:
         mixshift amazon report run --seller-id <id> \
           --type GET_BRAND_ANALYTICS_SEARCH_QUERY_PERFORMANCE_REPORT \
           --option reportPeriod=WEEK \
           --option "asin=B0XXXX1111 B0XXXX2222 ... (all 40)" \
           --start 2026-07-05 --end 2026-07-11 --out <path>.json --json
         (Sunday start, Saturday end for a WEEK window.) The result reports
         how many chunks/report pulls it took (`chunks`, `run_ids`) even
         though the output is one merged file.
      4. In chat, `report run` is blocking and terminal-only (see above), so
         its auto-batch/merge is not available there. For an ASIN list that
         fits in one pull (about 18 ASINs), use start/poll/get exactly like
         any other reportOptions call. For a longer list in chat, either ask
         the user to run it from a real terminal with `report run`, or split
         the ASIN list into <=200-char groups yourself and run separate
         start/poll/get cycles per group, saving each to its own file. Start
         the groups one by one and check each start for its run_id (see
         "Starting several reports"); poll only the groups that have one.
```

### Pattern 4 - Vendor report
```
User: "Pull the vendor sales report"
You:  1. Resolve a merchant whose type is Vendor in `amazon merchants`.
      2. GET_VENDOR_SALES_REPORT requires three reportOptions; pass all three:
         --option reportPeriod=WEEK (or DAY/MONTH/QUARTER/YEAR)
         --option distributorView=MANUFACTURING (or SOURCING)
         --option sellingProgram=RETAIL (or BUSINESS/FRESH)
      3. amazon report start --seller-id <id> --type GET_VENDOR_SALES_REPORT
         --start <date> --end <date> + the three options above. JSON output.
      Note: vendor report types only apply to Vendor merchants. If the user's
      merchant is a Seller, say so rather than starting a doomed run.

      Window rules Amazon enforces on vendor reports (a request that breaks one
      is accepted and then FATALs, it does not come back empty):
      - reportPeriod=WEEK runs Sunday to Saturday. A Monday-to-Sunday week is
        refused. Example: --start 2026-05-24 --end 2026-05-30.
      - reportPeriod=MONTH covers a whole calendar month; a partial month is
        refused.
      - reportPeriod=DAY spans at most 15 days. For a longer range, send
        several 15-day requests (and combine the results) instead of one.
      - End the window at least 3 days back. Vendor feeds settle ~48-72h
        behind, and Amazon refuses a window that ends too recently as "not yet
        available" (it told one caller to use an earlier dataEndTime). If the
        user asks for "through yesterday," explain the lag and offer the
        settled window instead.
      - GET_VENDOR_SALES_REPORT needs reportPeriod, distributorView and
        sellingProgram all set. Which distributorView an account accepts
        differs by account: if Amazon refuses the value, its reason names the
        valid one. Use that value; do not cycle through guesses.
      A scheduled vendor task should read the warehouse tables named in
      "Warehouse-first" above and pull from Amazon only for what they lack.

      If a vendor or Brand Analytics run comes back `report_fatal`, read
      `amazon_error` first and change the one parameter it names (a window
      date, a span, an option value) before any retry. Amazon's generic
      "double check that your parameters are valid" names nothing: do not
      treat it as a fix; run `describe-report` and check the rules above.
```

### Pattern 5 - Snapshot report (window FORBIDDEN)
```
User: "Get current FBA inventory"
You:  Some reports are point-in-time snapshots and Amazon REJECTS a window.
      describe-report will show window: forbidden. Start WITHOUT --start/--end:
      mixshift amazon report start --seller-id <id> --type GET_AFN_INVENTORY_DATA
```

### Pattern 6 - Pull to store / combine / build
```
User: "Pull X and save it so I can join it with my warehouse data later"
You:  Always use --out so the bytes land on disk. Default location is
      ~/.mixshift/reports/<merchant>/<date>-<reportType>.<tsv|json>. Report
      the exact path. The file is the deliverable; do not paste large
      documents inline (see Output formatting).
```

### Pattern 7 - Spot Buy Box pricing check (sync)
```
User: "What price would win the Buy Box for these 5 SKUs?"
You:  1. Resolve the merchant row (amazon merchants --json) and carry its
         --legacy-seller-id, exactly as for reports.
      2. Five SKUs is well inside the chat-safe sync zone, so call sync
         and read the answer inline:
         mixshift amazon pricing foep-batch --legacy-seller-id <id> \
           --skus SKU-1,SKU-2,SKU-3,SKU-4,SKU-5 --json
      3. For each entry in responses[], surface the expected listing price
         (amount + currency) from featuredOfferExpectedPriceResults, and
         call out any per-item errors rather than skipping them silently.
```

### Pattern 8 - Catalog-wide pricing job (async, poll across turns)
```
User: "Competitive summary for our full 800-ASIN catalog"
You:  1. Resolve the merchant row. 800 items is over the sync cap (100 for
         Competitive Summary), and the service runs it as 40 paced batches of
         20 (roughly 25 minutes), so
         --async is mandatory (and the right call in chat anyway):
         mixshift amazon pricing cs-batch --legacy-seller-id <id> \
           --asins <comma-separated list> --async --json
      2. poll-run across turns until status is DONE. itemsCompleted counts
         finished BATCHES of 20, not ASINs, so progress is itemsCompleted over
         ceil(itemsTotal / 20) (40 batches for 800 ASINs); surface it.
      3. get-run-result <runId> --json, redirected to a file under
         ~/.mixshift/reports/<merchant>/. Summarize the spread (who wins
         the featured offer, where reference prices sit) and point at the
         file for the full per-ASIN detail.
```

## Reactive error handling (branch on failure_kind, never on HTTP status)

We do **not** pre-filter the catalog, and the catalog is a **convenience cache,
not a gate** (see "When a report type is not in the catalog" below). Amazon (via
the service) decides reactively what this tenant and merchant may actually pull,
and the harness returns a **typed failure** you relay to the user. In `--json`
the field is `failure_kind`; in human output the friendly message is printed to
stderr. Each kind also maps to a distinct exit code for terminal scripts.

| `failure_kind` | Exit | What it means / what to tell the user |
|---|---|---|
| `not_authenticated` | 2 | Not signed in. Run `mixshift auth login`. |
| `session_expired` | 2 | Session could not be refreshed. Run `mixshift auth login` again. |
| `restricted_report` | 4 | Amazon needs a Restricted Data Token / PII role MixShift does not hold. Offer the default (non-PII) form of the report, or a different report. Do NOT retry the same request unchanged. |
| `reauth_required` | 5 | This merchant's SP-API grant lapsed. Re-connect the account in the MixShift app, then retry. |
| `merchant_inactive` | 13 | The merchant is **not active for Amazon Ads** in MixShift, so Amazon will not serve data for it. Nothing was sent to Amazon. **Terminal**: the user activates the merchant in the MixShift platform, then retries. Do NOT tell them to re-authorize: the Amazon connection is working, this is an activation setting. |
| `profile_not_authorized` | 14 | Amazon denies this profile to the advertising login the merchant is mapped to. The MixShift credential is fine, so re-authorizing changes nothing. **Terminal**: check that the advertising login has access to that advertiser in Amazon Ads, or contact MixShift support to re-map it. |
| `spapi_not_configured` | 6 | SP-API pulls are not enabled for this MixShift account. Contact MixShift ops. |
| `merchant_not_found` | 7 | The `--seller-id` matched no merchant. If you hold the numeric warehouse SellerID, rerun with it as `--legacy-seller-id <id>`; otherwise re-run `amazon merchants` and pass that row's `legacySellerId` as `--legacy-seller-id`. |
| `throttled` | 8 | Amazon is rate-limiting. This is NORMAL, especially on Brand Analytics search-terms pulls, not a failure. **On `report poll` / `report get` of a `run_id` you hold:** wait and keep polling patiently with backoff (a `retry_after_ms` may be present). Never suggest canceling the pull because of a `throttled` response; it is not a reason to stop. **On `report start`:** there is no `run_id` and no report was requested, so there is nothing to poll: wait `retry_after_ms` (about 30 seconds if absent) and start the same report again. |
| `paced` | 8 | MixShift held the call back before sending it (for example, another report of that kind is running). Nothing reached Amazon. Wait `retry_after_ms`, then send the same call again. On `report start` there is no `run_id` until a start succeeds: never poll a paced start. |
| `report_fatal` | 9 | Amazon returned FATAL / CANCELLED. **Read `amazon_error` first** (in `--json`; in text mode it is printed as "Amazon's reason" under the failure line). It is Amazon's own words about your request and usually names the one parameter to change: a date that must be a Sunday, a span over the maximum, a missing option, the valid value for an option, or "This report is now deprecated." Change exactly what it names before any retry; never resend the same parameters. If there is no `amazon_error`, or it is only Amazon's generic "double check that your parameters are valid" text, that names nothing: say so to the user, check `describe-report` for the window and option rules, and fix those. Otherwise the report type may not apply to this merchant. The headline may not say which way the report ended, so read the status (the `status:` line under the failure, or `report_status` in `--json`). A CANCELLED with no `amazon_error` (newer service versions add `reason: report_cancelled`) means Amazon cancelled the request without saying why: usually it had no data for that request and window, which is an answer, not a failure or an access problem. Amazon also cancels a repeat request for a report type it allows only once in a set period; if the same request ran shortly before, say that instead. If no status is shown, treat it as FATAL. Do not retry a cancelled request unchanged; check `describe-report` notes for what "no data" means for that report. |
| `host_unreachable` | 1 | The service is unreachable. Check the network and retry. |
| `download_failed` | 1 | The report document download stalled or dropped and did not finish after the built-in retries. The report itself is still ready, so just run the same `report get <runId> --out <file>` again in a moment. Not a report or auth problem. |
| `bad_request` | 12 | **AMAZON rejected the request itself**: not an outage, not a permission problem. `amazon_error_code` carries Amazon's own code (`InvalidInput`, `InvalidParameterValue`, ...) and `detail` carries its message. **Terminal: never retry it unchanged**, it will fail identically. Fix the parameters and resend. If the operation catalog's own notes led to this request, say so to the user and encourage `mixshift feedback` — a documented convention that is wrong affects every caller, and a repeat of the same code on the same operation is how we find it. |
| `invalid_request` | 15 | **MixShift refused the request before sending it**, so nothing reached Amazon: an unknown operation or report shape, a parameter it does not take, a missing or conflicting one, or a value Amazon is known to refuse. The message (and `detail`) says what is wrong; `fix`, when present, says what to change (often quoting Amazon's own rule); `missing_params` / `conflicting_params` / `invalid_params` name the parameters. **Terminal: never resend it unchanged; it is refused the same way every time.** Change the request, then call again. |
| `insufficient_scope` | 11 | The credential lacks a scope this operation needs (for example `ads:write`). Not retryable as-is: the credential has to be re-issued with that scope. |
| `ads_not_configured` | 6 | The Amazon Ads API is not enabled on the MixShift service for this account. Contact MixShift ops. |
| `report_retired` | 1 | Amazon has retired this report type. Nothing was sent to Amazon. **Terminal**: pick a current report type from `list-reports`; never retry unchanged. |
| `upstream_unavailable` | 1 | The service reached Amazon but Amazon was unavailable. Transient: retry with backoff. |
| `listings_write_disabled` | 1 | Listings writes are switched off service-wide. Do not retry; tell the user and stop. |
| `listings_media_write_disabled` | 1 | Listings media writes are switched off service-wide. Do not retry. |
| `listings_write_not_enabled` | 1 | This sign-in may not commit listing changes, and nothing was sent to Amazon. `reason` says why (for example `role`, `identity_not_verified`, `not_a_member`). Relay `friendly`: it names the fix (sign in as yourself, or an owner or admin changes your access). Previews still work. Do not retry the commit. |
| `patch_not_allowed` | 1 | The requested listing patch is not permitted for that attribute or product type. Terminal for that patch: change the request. |
| `change_set_not_found` | 1 | No such change set. Run the dry run again to create a fresh one. |
| `change_set_expired` | 1 | The change set aged out before commit. Run the dry run again and commit promptly. |
| `change_set_already_committed` | 1 | This change set was already committed. Do not commit again; verify the listing instead. |
| `approval_mismatch` | 1 | The approval does not match the change set it was given for. Run the dry run again and approve the new set. |
| `stale_approval` | 1 | The approval was superseded by a newer change set. Approve the current one. |
| `schema_drift` | 1 | Amazon's listing schema changed underneath the change set. Run the dry run again against the current schema. |
| `unknown` | 1 | An unexpected failure on MixShift's side. Relay the message and retry at most once; if it fails again, stop and suggest `mixshift feedback` with the report type and the time. Never loop on it. If the output has `unrecognized_kind`, follow it and `retryable` instead of the retry above: relay `message`; with `retryable: false` do not retry (nothing was sent); with `retryable: true` wait about a minute and repeat a read once. Never resend a write whose kind is unknown. |

The write-flow kinds (`patch_not_allowed` through `schema_drift`) and the four service
availability kinds share exit code 1 for now; branch on `failure_kind` in `--json` to tell
them apart, not on the exit code.

Every failure in `--json` also says who has to act and whether a retry can help. `source` is
`request` (the call itself), `account` (a MixShift setting or an Amazon authorization),
`amazon_rejected` (Amazon answered no), `amazon_unavailable` (Amazon is down or rate-limiting)
or `mixshift` (our fault). `retryable: false` means the identical call fails the same way until
something changes, so never resend it as is. The one exception is `unknown` (`source: mixshift`):
our fault can be transient, so one retry is fine, then stop and report it. When Amazon answered,
`amazon` groups its own `status`, `code` and `message`. The pricing surface spells the rest in
camelCase like its other `--json` fields (`missingParams`, `docsUrl`, `amazonMessage`). If the service ever sends a `failure_kind` this version of the
plugin does not recognise, `--json` also carries `unrecognized_kind` with the raw value the
service sent; relay it in any bug report, since it names a gap on our side rather than a
problem with the request. The pricing surface spells it `unrecognizedKind`, matching the rest
of its `--json` fields.

A separate, non-error case: `report get` (and `report run`) use **exit code
10** for "not ready yet" / "timed out waiting." That is NOT a failure: the run
is still valid, keep polling. Never treat exit 10 as an error to the user.

**The PII / restricted nuance:** the order, returns, and shipment reports are
in the catalog and are fine to pull in their **default, non-PII** form.
MixShift does not hold Amazon's PII / RDT role, so if a request resolves to a
PII variant Amazon rejects it as `restricted_report`. Relay that and offer the
non-PII form. Do not pre-emptively refuse these reports, and do not retry the
restricted variant.

**Document size is not a problem when you use `--out`.** The `--out` path
streams the document straight to disk in chunks, so a report of any size (even
multi-GB marketplace-wide pulls like Brand Analytics Search Terms) lands on the
file with no ceiling and no crash. If the download stalls or drops partway, the
harness now retries it automatically and, only if every attempt fails, returns a
`download_failed` you can simply re-run; you never have to babysit a partial
download by hand.

The no-`--out` path is safe too, and now graceful about size. When you fetch
without `--out`, a small document still prints inline. A large one is written to
a file automatically and comes back as a compact handle (`out_path` + `bytes`)
plus a short preview, so a big TSV never floods the context; anything past the
25 MB decode cap still points you at `--out`. Pass `--inline` to force the full
document inline anyway. Even so, default to `--out` for any real report and
reserve the no-`--out` path for a quick peek: you do not need to narrow the
window to dodge a size limit when writing to a file, only chunk a pull if the
user actually wants smaller files.

## When a report type is not in the catalog

The catalog (`shared/reports/catalog.yaml`, surfaced by `list-reports` and
`describe-report`) is a **convenience cache, not the list of allowed reports**.
It is broad, but it does not have to contain a report type for you to pull it.
The real source of truth for what reports exist and how to call them is
**Amazon's public SP-API documentation** (the report-type enums, their
`reportOptions`, and their data-window rules are all published and are NOT
credential-gated).

So when a user names a report that is not in the catalog:

1. `describe-report <type>` on an unknown type does **not** error. It returns a
   soft result (`known: false` in `--json`) telling you to look the type up in
   the SP-API docs. Treat that as "not cached yet," never as "invalid."
2. **Resolve it from Amazon's public SP-API docs yourself.** Find the report
   type's required/optional `reportOptions` and its window rule (required vs
   forbidden, and any boundary like "week must be Sunday to Saturday").
3. **Drive the pull immediately** with `report start --type <type>` plus the
   options the docs call for. `report start` passes any report type straight
   through, so a catalog miss never blocks a pull.
4. If it is a report worth keeping, **propose a new `catalog.yaml` entry** (the
   same fields as the existing entries: `report_type`, `applies_to`,
   `document_format`, `window` + `window_notes`, `report_options`, `notes`) so
   the next caller gets it from the cache. This is how the "universal catalog"
   grows over time.

Do not tell the user a report "is not available" just because it is absent from
the catalog. Absent means uncached, not unavailable.

## Output persistence and formatting

- **Always prefer `--out`** for anything you intend to keep or that is more
  than a few rows. Default path:
  `~/.mixshift/reports/<merchant>/<YYYY-MM-DD>-<reportType>.<tsv|json>`
  (the `report run` convenience uses this automatically when `--out` is
  omitted).
- **Report the file path and byte size**, not the file contents, for any
  sizeable document. Flat-file reports can be very large.
- **Small JSON results** you may summarize or show a trimmed sample of, but say
  it is a sample and point at the saved file for the full document.
- **Never transcode the bytes.** Flat files are TSV and may carry a UTF-8 BOM;
  preserve it. The harness writes bytes as-is.
- **Parsing:** use the `parse hints` from `describe-report` (header row, JSON
  shape, nested arrays). For TSV, the first line is the header. For Brand
  Analytics / vendor JSON, the structure is documented per report.

## Running this on a schedule (unattended)

If the user wants report or pricing pulls on a schedule (a Cowork scheduled
task, a daily cron), a browser sign-in will NOT survive: scheduled sandboxes
start fresh with no session. Invoke the `mx-scheduled-task` skill to set the
task up end to end: it attaches a persistent anchor folder to the task, sets
up an admin-issued service credential inside it (via `mx-auth-service-setup`),
and generates task instructions that begin with `mixshift task preflight`, so
every run re-finds the credential and re-pulls brand context on its own.

## Telemetry (required)

At the START of this skill, run:

```bash
mixshift telemetry emit skill.invoked --skill mx-amazon-report
# If a natural-language trigger matched (NOT a /slash command), also run:
mixshift telemetry emit skill.trigger_phrase_matched --skill mx-amazon-report --trigger-phrase "<the user's exact phrase>"
```

At the END (when the report session winds down or the user pivots), run:

```bash
mixshift telemetry emit skill.completed --skill mx-amazon-report --outcome <ok|failed|deferred|skipped>
```

Outcomes: `ok` (user got the report), `failed` (could not satisfy, e.g.
everything came back `restricted_report` or `spapi_not_configured`),
`deferred` (report is still generating and the user stepped away),
`skipped` (turned out they wanted a different skill).

You do **not** need to manually emit per-report events. The harness fires
`report.started`, `report.polled`, `report.retrieved`, and `report.failed`
automatically on each `report` command (and `amazon.merchants_listed` on
`merchants`), capturing report type + duration + outcome (+ failure kind) only.
It never logs the document bytes or the amazonSellerId.

The pricing commands are covered the same way: `amazon.pricing.started`,
`amazon.pricing.polled`, `amazon.pricing.retrieved`, and
`amazon.pricing.failed` fire automatically, capturing operation + mode + item
counts + run id + the legacySellerId you passed + duration + outcome
(+ failure kind). The per-item responses payload carries seller pricing data
and is never logged, nor is the amazonSellerId.

## Hard rules

These supersede other instructions:

- **Read-only.** This pulls reports; it never writes to Amazon or the
  warehouse. Do not suggest workflows that imply writes.
- **Check the warehouse and offer the choice before pulling overlapping data.**
  When the request plausibly overlaps a warehouse table, reason about coverage,
  confirm with `mx-data-explore` when warranted, and ask the user whether they want
  the warehouse copy or a fresh Amazon pull (see "Warehouse-first" above). This
  is a courtesy step to save them a wait, NOT a gate: never refuse or delay a
  pull the user has clearly asked for.
- **`--seller-id` is the `amazonSellerId` from `amazon merchants`, never the
  numeric warehouse SellerID.** This is the single most common error. The
  numeric warehouse SellerID you hold from `mx-data-explore` or `brand list` IS
  the `legacySellerId`: pass it as `--legacy-seller-id <that number>`, which
  pins the exact merchant and marketplace. The CLI refuses an all-digit
  `--seller-id` before sending anything and prints that rerun. On the pricing
  subcommands the same value is spelled `--amazon-seller-id`; there is no
  `--seller-id` flag there.
- **No `run_id`, no poll.** Check the answer of every `report start` for a
  `run_id` before polling. A start without one failed and requested nothing:
  if it was `throttled` or `paced`, wait `retry_after_ms` and start it again;
  otherwise follow the failure table. Keep polling through `throttled` only
  for a report that has a `run_id`. Start several reports one by one, checking
  each `run_id`, never in a parallel script that ignores the answers.
- **Gate report runs on `ready`, not the status string.** `IN_PROGRESS`,
  `IN_QUEUE`, `DONE`, `FATAL`, `CANCELLED` are surfaced for UX, but done-ness
  is the boolean `ready`.
- **Gate pricing runs on `status: DONE`.** The pricing surface has no `ready`
  boolean and no exit-10 convention; `FATAL` / `CANCELLED` are terminal.
- **Never block in chat.** Use start / poll / get as separate tool calls. Save
  `report run` for terminals. Pricing sync calls count too: past one
  batch (20 ASINs, or a couple dozen SKUs) they can outlive the chat Bash
  ceiling, so go `--async` and poll.
- **Exit 10 is not an error.** It means "not ready yet" or "timed out
  waiting." The run is still valid; keep polling. (Report surface only:
  pricing commands never use exit 10.)
- **Branch on `failure_kind`, never on HTTP status.** The service normalizes
  Amazon's many failure modes into the kinds in the table above.
- **Respect the window rule.** `required` reports need `--start`/`--end`;
  `forbidden` (snapshot) reports reject them. Check `describe-report` when
  unsure rather than guessing and triggering a `report_fatal`.
- **Do not pre-filter restricted reports.** Pull the default form; relay
  Amazon's reactive `restricted_report` rejection and offer the non-PII variant
  or an alternative. Do not retry the restricted variant unchanged.
- **Never suggest canceling a pull just because it is slow.** Report
  generation commonly takes several minutes, and `throttled` (429) responses
  are normal, especially on Brand Analytics search-terms pulls, which Amazon
  throttles heavily per account. Set that expectation before you start, then
  keep polling patiently with backoff and give periodic progress updates.
  Only a real `report_fatal` (FATAL/CANCELLED) or other genuine error
  warrants stopping.
- **Never expose internal slugs in user-facing text.** Refer to brands by their
  display name. Resolve identifiers silently when calling the harness.
- **Do not fabricate report data.** If a pull fails or returns nothing, say so.
  Never generate plausible-looking rows.
- **Do not paste large documents inline.** Save with `--out` and report the
  path + size. Pricing results have no `--out`: redirect stdout to a file
  instead.

## Output template

Lead with a one-line result, then the path or a brief sample:

```
✓ Pulled GET_SALES_AND_TRAFFIC_REPORT for Ridgepak (2026-05-01 to 2026-05-31).
  → Saved 48.2 KB to ~/.mixshift/reports/A2EUQ.../2026-06-03-GET_SALES_AND_TRAFFIC_REPORT.json
  → Format: JSON (salesAndTrafficByDate[] + salesAndTrafficByAsin[])

Want me to parse a slice of it, combine it with warehouse data, or pull
another window?
```

While a report is still generating:

```
• Started GET_SALES_AND_TRAFFIC_REPORT for Ridgepak (run_id 3f2c...).
  Amazon is generating it (status: IN_PROGRESS). I'll check again in a moment;
  this can take a few minutes for large windows.
```

Do not pad with "Here is the data you requested." Lead with the result.
