---
name: mx-amazon-dsp
description: >
  Read and build an Amazon DSP advertiser straight from Amazon.
  REPORTING: how DSP did last year, history older than 90 days,
  year-over-year or monthly history. ACCOUNT READS: what is set up now:
  campaigns, line items, creatives, which creatives sit on which line items
  and whether they are live, approval or rejection reasons, eligible
  creatives, and which audiences a line item targets. Use it to audit a DSP
  account, explain why a creative is not delivering, or find an id. Also
  finds the DSP advertiser a login can reach. BUILDS ARE AVAILABLE: create orders (campaigns) and line items (ad
  groups) in bulk from a launch plan, always paused, plus audiences, other
  targeting, tracked products, existing creatives and a responsive ecommerce
  ad (cannot be deleted), with a readiness check before going live.
  EDITS: campaign budget, flights, state; line item budget, dates, bids,
  pacing. Previewed; applied on confirmation. Console only: other
  creatives, "Automatically create responsive ads". No brand setup, only sign-in.
metadata:
  version: "0.8.3"
  author: "MixShift"
trigger_phrases:
  - pull a dsp report
  - amazon dsp report
  - dsp campaign report
  - dsp reporting
  - dsp performance
  - get dsp data
  - dsp audience report
  - dsp inventory report
  - run a dsp report
  - dsp advertiser report
  - dsp creatives
  - dsp line items
  - dsp ad groups
  - what creatives are running on dsp
  - why is my dsp creative not delivering
  - dsp creative approval
  - is this creative eligible for dsp
  - audit dsp account
  - find my dsp advertiser id
  - dsp report last year
  - dsp historical data
  - dsp year over year
  - pull dsp data older than 90 days
  - dsp monthly report
  - dsp data before <date>
  - how far back can we pull dsp
  - create a dsp campaign
  - build dsp line items
  - launch a dsp campaign
  - bulk create dsp orders
  - build a dsp launch plan
  - add audiences to a dsp line item
  - attach creatives to dsp line items
  - what audiences is this line item targeting
  - will this dsp order deliver
  - dsp forecast
  - why is this dsp order underpacing
---

# Amazon DSP: reporting, account reads, edits and builds

> Invocation note: run `mixshift` commands via the Bash tool. The command is normally on PATH, registered by the plugin session hook. If `mixshift` is not found, run the same arguments through `node "$MIXSHIFT_CLI"`. If that variable is also unset (normal in Cowork, which does not run the session hook), scan for the bundled CLI with `find / -maxdepth 9 -type f -path '*/harness/dist/cli.js' 2>/dev/null`. **If that returns more than one path, take the highest version, not the first line.** A machine keeps every version it has ever installed. Skip any path under a `.trash` folder, and read each remaining copy's version from `.claude-plugin/plugin.json` in its plugin folder (the path minus `/harness/dist/cli.js`), not from the path text and not by running it: many paths carry no version, and text order is not version order (as text, `0.8.10` sorts before both `0.8.9` and `0.9.0`). Set `MIXSHIFT_CLI` to the path you picked, then run every command as `node "$MIXSHIFT_CLI" <args>`. If both `mixshift` and `$MIXSHIFT_CLI` come back empty that does NOT mean the plugin is missing. Its CLI ships inside the plugin directory (an ID-named folder that a PATH or npm check will not reveal), which the scan locates. Say the CLI could not be found only after the scan has run to the end and printed no path; a scan that timed out or was stopped has not finished, so run it again before concluding anything. A `not_authenticated` error, or "No credentials found", means the CLI ran and the user is not signed in (normal in every fresh Cowork sandbox): that is a sign-in, so use the `mx-auth-login` skill (Path A, device-init), and never report the plugin, its CLI or the connector as not installed. **In a resumed conversation, resolve the CLI again this way; never reuse an absolute `cli.js` path from earlier turns.** The plugin may have updated since, and an old path keeps running the old version.


## About the DSP reporting surface (authoritative, do not guess)

When characterizing this capability to the user, use these facts:

- **What it is:** Amazon DSP (Demand-Side Platform) is Amazon's programmatic
  display, video, and audio advertising platform. Its reporting API is a
  request-generate-download loop, separate from Sponsored Ads reporting: you
  POST a report request describing a `type`, `dimensions`, and `metrics` over a
  date range, Amazon generates it asynchronously, and you download the finished
  report from a presigned url. This skill drives that whole loop.
- **There are now TWO DSP reporting surfaces, and picking the wrong one is the
  main way this goes wrong.** The older one (`dsp.create_report`, at
  `/accounts/{accountId}/dsp/reports` with a `type` / `dimensions` / `metrics`
  body) only reaches back **90 days**. The unified one
  (`reporting_v1.create_report`, at `/adsApi/v1/create/reports` with a flat
  `fields` list) reaches back **years**. Neither is the Sponsored Ads v3
  surface (`configuration` / `reportTypeId` / `columns`). The three body shapes
  are not interchangeable. See "Which reporting surface" below, and never tell a
  user their older DSP data does not exist without checking the v1 surface.
- **Routing:** all calls flow through the harness CLI (`mixshift ads ...`),
  which talks to MixShift's service at `mcp.mixshift.io` using the same Bearer
  token as the other MixShift surfaces (from `~/.mixshift/auth/credentials`, no
  `.json` extension). The service holds the Amazon Advertising credentials
  server-side and the single static egress IP. The plugin never holds Ads
  secrets, and Claude never sees them.
- **Auth model (different from SP-API):** DSP rides the Amazon Ads API, whose
  tokens are PER ADVERTISING LOGIN, not per seller. The service reads the
  tenant's stored advertising refresh token (keyed by the seller row's
  `idUserAccount`) and mints access tokens in memory. Nothing for the plugin to
  handle.
- **Two different ids, and the advertiser has two parameter names.**
  `--legacy-seller-id` selects which advertising LOGIN's token the service uses
  (the seller row whose login holds the DSP seat). The DSP ADVERTISER is a
  separate id you discover first (see "Discovery" below), and it goes in
  `--path accountId=` on the REPORT operations but `--path advertiserId=` on the
  account reads. Same value, different name per surface, because Amazon names it
  differently. One login can reach many DSP advertisers.
- **Reports and reads change nothing.** Generating a report mutates nothing
  advertiser-facing, so reporting and the account reads need no `ads:write`
  scope. The one exception is the campaign and ad group edits in "Changing DSP
  campaigns and ad groups": they need `ads:write` and run only through the
  preview, confirm, commit contract there.

If the user asks "where does this data come from," lead with "Amazon DSP,
reported through MixShift's service," not a guess.

## When to use this skill

Trigger for either half of the surface.

**A DSP report** (how it performed):

- "Pull a DSP campaign report for Summit last week"
- "What did our DSP audience segments do this month?"
- "Get me DSP inventory performance by supply source"
- "Download a DSP report with impressions, clicks, and spend"

**A DSP account read** (how it is set up right now):

- "What creatives are running on DSP?"
- "Why is this DSP creative not delivering?"
- "Was that creative approved?"
- "Can this creative run on that line item?"
- "Audit our DSP account"
- "What is our DSP advertiser id?"
- "Which audiences is this line item targeting?"
- "Will this order spend its budget?" / "Why is this order underpacing?"

**A DSP change or build** (edit what exists, or build new):

- "Raise the budget on these three line items" / "Turn the new campaign on"
- "Build this launch plan in DSP: two orders, six line items, these audiences"
- "Create the line items for the Q4 test, paused, so I can check them"
- "Attach these creatives to the new line items"

The core user story: *"I want to know what my DSP advertiser is doing, either as
performance I can analyze or as the live setup I can act on, and to make or
build the changes, without opening the DSP console."*

Decide which one the user is asking for before picking an operation. "How did
it do" is a report; "what is on it" or "why is it not delivering" is an account
read; "change it" or "build it" is a write (see "Changing DSP campaigns and ad
groups" and "Building DSP campaigns and line items").

**Do NOT use this skill** for:

- Sponsored Products / Brands / Display state, lists, or reporting, that is
  `mx-amazon-ads` (live state) or the warehouse via `mx-data-explore`.
- SP-API report documents (orders, Brand Analytics, Sales and Traffic), that is
  `mx-amazon-report`.
- AMC clean-room SQL analytics, that is `mx-amazon-amc`.
- Live SP-API retail lookups (catalog, fees, inventory), that is
  `mx-amazon-retail`.

DSP is a distinct advertising product with its own advertisers, report types,
and metric vocabulary, separate from Sponsored Ads.

## Prerequisites the user needs

| State | How to check | What to do if missing |
|---|---|---|
| Signed in to MixShift | `~/.mixshift/auth/credentials` exists | Direct the user to run `mixshift auth login` (or say "sign in to MixShift" in chat). Calls fail with `not_authenticated` until then. |
| Ads API enabled for the tenant | Inferred from a successful `ads profiles` call | If a call returns `ads_not_configured`, the Amazon Ads credentials are not set on the service for this MixShift account. Tell the user to contact MixShift ops. |
| An advertising login with DSP access | `accounts.list_manager_accounts` returns `linkedAccounts` rows with `accountType: DSP_ADVERTISING_ACCOUNT` | Empty here is NOT proof of "no DSP" on its own; work through Discovery below before saying so. Do NOT judge this by counting agency-type profiles: most agency profiles are Amazon Attribution, not DSP, and an account with none at all can still hold DSP advertisers. |
| That login is authorized for the DSP **API** | A DSP read returns 200 rather than `reauth_required` | Owning DSP advertisers and being able to call the DSP API are different things. Some accounts have advertisers linked and still cannot call, on every login. See "When a DSP read fails" below before telling anyone to re-authorize. |

Brand setup is **not required.** You only need a signed-in session.

## Merchant selection (resolve the login first)

DSP calls take the same merchant selectors as every Ads surface, and the
selector picks which advertising LOGIN's token to use. Resolve the row through
`mixshift ads profiles` (or `--json` to match by `name`); the columns are
`profileId`, `legacySellerId`, `name`, `type`, `region`, `marketplace`. Carry
identity end to end:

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

Region alignment: a DSP advertiser carries a region (NA, EU, FE). The login you
select routes to its own region, so use a login that reaches the advertiser's
region. If a report request 403s, a region or access mismatch between the login
and the DSP advertiser is the usual cause.

## Available harness commands

All commands accept `--json` for structured output and `--data-dir` to override
the data directory. DSP is one family inside the general Ads call surface, plus
two `dsp` commands that run a whole check in one go. Browse the catalog first:

```
mixshift ads profiles
mixshift ads operations --family DSP
mixshift ads call <operation> [--legacy-seller-id <id> | --seller-id <id> --marketplace <m> | --profile-id <id>]
                              [--path <k=v> ...] [--body-file <file> | --body <json>]
mixshift dsp readiness <campaignId> --advertiser-id <id> [--legacy-seller-id <id>]
mixshift dsp supply-preset <adGroupId> [...] --advertiser-id <id> [--legacy-seller-id <id>]
mixshift dsp creative-map list [--advertiser-id <id>] [--order <campaignId>]
mixshift dsp creative-map confirm <campaignId> --advertiser-id <id> --creative-id <id> [--reuse] [--commit]
mixshift dsp creative-map remove <campaignId> --advertiser-id <id> --creative-id <id> [--commit]
```

`dsp readiness` is the "Before activating an order" checklist (read-only).
`dsp supply-preset` plans an "Amazon O&O + Publisher Direct only" supply change
and previews it; see "Order of operations" step 10. `dsp creative-map` is the
record of which responsive ecommerce creative each order is meant to carry; see
"Which responsive creative belongs to which order".

`ads operations --family DSP` prints each DSP operation id with its notes; read
the notes before calling. The operations, used in the order below:

| Operation | Purpose |
|---|---|
| `accounts.list_manager_accounts` | **Start discovery here.** `linkedAccounts[]` rows of type `DSP_ADVERTISING_ACCOUNT` carry `dspAdvertiserId`. No parameters. |
| `accounts.query_advertiser_accounts` | Second discovery source (`alternateIds[].dspAdvertiserId`). Query both global filters and page both. |
| `dsp.create_report` | Submit an async DSP v3 report (type + dimensions + metrics). Returns a `reportId`. **Last 90 days only.** |
| `dsp.get_report` | Poll a v3 report (IN_PROGRESS, SUCCESS, FAILURE). SUCCESS carries the presigned `location` url. |
| `reporting_v1.create_report` | Submit a UNIFIED (v1) report. The only way to reach DSP data older than 90 days. |
| `reporting_v1.retrieve_report` | Poll a v1 report (PENDING, PROCESSING, COMPLETED, FAILED, DELETED). |
| `reporting_v1.delete_report` | Cancel a v1 report you created and no longer need. It does not free a place for new reports right away. |
| `dsp.list_campaigns` | Campaigns, with budgets, flights and state. Filter by id with a plain array, `"campaignIdFilter": ["<id>"]`. |
| `dsp.list_ad_groups` | Line items, with `inventoryType`, bid, flights and state. Filter by id with a plain array, `"adGroupIdFilter": ["<id>"]` (not `{"include": [...]}`). |
| `dsp.list_ad_creatives` | The advertiser's creatives, including console-built ones. |
| `dsp.list_creative_associations` | Creative-to-line-item placements and whether each is ACTIVE or INACTIVE. |
| `dsp.list_association_moderations` | Per-placement approval status with rejection reasons. |
| `dsp.get_ad_creative_validation` | Which ad experiences a creative is valid for. |
| `dsp.list_eligible_creatives` | Which creatives may attach to given line items. |
| `dsp.update_campaigns` | **Write.** Edit up to 5 campaigns: state, budget caps, flights, name. See "Changing DSP campaigns and ad groups". |
| `dsp.update_ad_groups` | **Write.** Edit up to 20 ad groups: state, budget, dates, bid, pacing, name. See "Changing DSP campaigns and ad groups". |
| `dsp.create_campaigns` | **Write.** Create up to 5 campaigns (orders) per call, always paused. See "Building DSP campaigns and line items". |
| `dsp.create_ad_groups` | **Write.** Create up to 20 ad groups (line items) per call in existing campaigns, always paused. |
| `dsp.create_targets` | **Write.** Add audiences, locations, domains and other targeting to ad groups. |
| `dsp.delete_targets` | **Write.** Remove targets by id (up to 1,000 per call), to change a default or swap an audience. |
| `dsp.create_ad_associations` | **Write.** Attach existing creatives to ad groups, up to 20 per call. |
| `dsp.create_ads` | **Write.** Create a responsive ecommerce ad, the only creative type MixShift builds: created paused, no `adGroupId` on the ad, then linked with `dsp.create_ad_associations`. A DSP ad cannot be deleted. See "Order of operations". |
| `dsp.query_campaigns` / `dsp.query_ad_groups` | Read campaigns and ad groups in the shape the creates write; check names before creating. |
| `dsp.query_ads` | Read ads back (needs `"adProductFilter": {"include": ["AMAZON_DSP"]}`). After a 5xx or unknown outcome on `dsp.create_ads`, check here before sending again. |
| `dsp.query_targets` | Read the targeting on ad groups, including **which audiences each line item targets**. |

**The two DSP families are addressed differently, and mixing them up is the
usual first failure.** The report operations take the advertiser as
`--path accountId=<id>`. The account-read operations take it as
`--path advertiserId=<id>`. Same value, two parameter names, because Amazon
names it differently on each surface. The edit, build and query operations
(`dsp.update_*`, `dsp.create_*`, `dsp.delete_targets`, `dsp.query_*`) take it as
`--path advertiserId=<id>` too.

## Discovery: find the DSP advertiser id

Every DSP call needs a DSP advertiser id. It is NOT the `profileId` and NOT the
`legacySellerId`; it is a numeric `dspAdvertiserId` in its own namespace. Note
its width VARIES (13 and 18 digits both occur), so never validate it by length.
It is also NOT the `ENTITY...` id that sits beside it, which Amazon rejects.

**Start here. `accounts.list_manager_accounts` is the authoritative source and
takes no parameters:**

```bash
mixshift ads call accounts.list_manager_accounts --legacy-seller-id <id> --json
```

Read `managerAccounts[].linkedAccounts[]` and keep the rows where
`accountType` is `DSP_ADVERTISING_ACCOUNT`. Each carries `dspAdvertiserId`,
`accountName` and `marketplaceId`.

Three things about that list that will bite otherwise:

- **De-duplicate by `dspAdvertiserId`.** One advertiser is commonly linked under
  more than one manager account, so the raw row count overstates how many
  advertisers exist.
- **The manager account holding DSP is often not named after the brand or the
  account.** Do not filter the list by name before looking at it.
- **The DSP row's `profileId` is empty, and seller rows carry no
  `dspAdvertiserId`.** There is no shared key between the two, by design. See
  "Matching an advertiser to a brand" below.

**Second source, worth querying when the first looks incomplete:**

```bash
# global accounts (default body)
mixshift ads call accounts.query_advertiser_accounts --legacy-seller-id <id> --json

# non-global accounts (pass the filter body)
mixshift ads call accounts.query_advertiser_accounts --legacy-seller-id <id> \
  --body '{"isGlobalAccountFilter":{"include":[false]}}' --json
```

- **Query BOTH global and non-global, and page BOTH.** The default body (`{}`)
  returns global accounts only. Skipping either half is the most common reason
  this endpoint appears to show no DSP when the advertiser is right there.
- **Pagination via `nextToken` in the body.** Empty pages with a valid
  `nextToken` are NORMAL; keep iterating until `nextToken` is absent.
- The DSP advertisers are the `alternateIds` entries carrying a
  `dspAdvertiserId` and a `region`.

If the user already knows the DSP advertiser id, skip discovery and use it.

**Several advertisers with one name.** When `accounts.query_advertiser_accounts`
returns more than one advertiser with the same name, do not pick. For each one,
check whether it holds campaigns (`dsp.query_campaigns`) and, when AMC
audiences are involved, which one the audiences were sent to (the `advertiserId`
on `amc.list_audiences` rows, `mx-amazon-amc`). Show the user what each holds
(name, id, campaign count, audiences) and ask which to use.

### Matching an advertiser to a brand

**There is no reliable automatic mapping, and you should not invent one.** A
brand appears as two unrelated records, one sponsored-ads and one DSP, with
different ids and no common key. The only thing connecting them is a display
name, and the two surfaces frequently name the same brand differently.

So: **present the candidate advertisers and have the user confirm which one they
mean**, then echo the id back. A confident wrong guess here reads every number
off the wrong advertiser, and nothing downstream will look wrong.

### Warehouse cross-check (fallback, and a gap-closer)

The warehouse is still worth querying, for two reasons: it shows which
advertiser is actually SPENDING, and it catches an advertiser the API calls
missed (for example when the login you resolved reaches a different manager
account than the one running DSP).

```bash
# dsp_campaigns_metric is keyed by SEAT, not the brand's seller row — match on
# advertiserName (NOT SellerID); read the id as a STRING (a long BIGINT that JS
# rounds, so always CAST AS CHAR); pick the one with recent spend.
mixshift data query --sql "SELECT CAST(advertiserId AS CHAR) AS advertiserId, advertiserName, entityId AS seat, MAX(DATE(DateTime)) AS last_day, ROUND(SUM(CASE WHEN DateTime >= DATE_SUB(CURDATE(), INTERVAL 30 DAY) THEN totalCost ELSE 0 END),0) AS spend_30d FROM dsp_campaigns_metric WHERE advertiserName LIKE '%<brand>%' GROUP BY advertiserId, advertiserName, entityId ORDER BY last_day DESC" --json
```

- **Amazon exposes no `isActive` flag on a DSP advertiser** — a brand can have an
  active advertiser AND an older/deprecated one on a different seat. Derive
  "active" from recent `spend_30d` / `last_day`; surface both and say which is
  current.
- Use the active row to identify WHICH advertiser the user means (by
  `advertiserName` and recent spend). Do NOT assume the warehouse `advertiserId`
  is interchangeable with the id Amazon's accounts API returns: reconcile it
  against a `list_manager_accounts` row before passing it to any call below.
  This matters more than it sounds. The account reads return **HTTP 200 with an
  empty array** for an id that is valid but not the one you wanted, so an
  unreconciled id produces "you have no creatives" rather than an error.

## Reading the DSP account (campaigns, creatives, placements)

These answer "what is set up right now", as opposed to the reports, which
answer "how did it perform". They are addressed DIFFERENTLY from the report
operations, so read this before using them.

**The advertiser id goes in `--path advertiserId=<id>`.** It is not put in the
URL; the service sends it as a header. It is REQUIRED on all seven. Omitting it fails
before the request is sent, with an error naming the operation, the parameter
and the header, so read that message rather than guessing at auth or access.

The merchant selector is still required, and it is not decoration: it chooses
which login's authorization the call is made with, and which regional host the
request goes to. Pick a merchant in the same region as the advertiser.

| Operation | Answers |
|---|---|
| `dsp.list_campaigns` | Which campaigns exist, with budgets, flights, state |
| `dsp.list_ad_groups` | Which line items exist, with `inventoryType` (ONLINE_VIDEO, STREAMING_TV, DISPLAY), bid, flights, state |
| `dsp.list_ad_creatives` | Which creatives the advertiser has, including ones built in the DSP console |
| `dsp.list_creative_associations` | Which creatives are attached to which line items, and whether each placement is ACTIVE or INACTIVE |
| `dsp.list_association_moderations` | Whether a placement was approved or rejected, with reasons |
| `dsp.get_ad_creative_validation` | Which ad experiences one creative is valid for (this is where ONLINE_VIDEO lives on the creative side) |
| `dsp.list_eligible_creatives` | Which creatives Amazon will let you attach to given line items |

```bash
mixshift ads call dsp.list_ad_groups --legacy-seller-id <id> \
  --path advertiserId=<dspAdvertiserId> --body '{"maxResults":100}' --json
```

#### Reading one campaign or line item by id: the filters are plain arrays

On `dsp.list_campaigns` and `dsp.list_ad_groups` the id filters are **plain
arrays of ids**: `"adGroupIdFilter": ["<adGroupId>"]`, not the
`{"include": [...]}` wrapper that `dsp.query_targets` and the other
`dsp.query_*` reads take. The two families look alike and do not share a filter
shape.

```bash
# one or more line items by id
mixshift ads call dsp.list_ad_groups --legacy-seller-id <id> \
  --path advertiserId=<dspAdvertiserId> \
  --body '{"adGroupIdFilter":["<adGroupId>"],"maxResults":100}' --json

# the line items of one or more campaigns
mixshift ads call dsp.list_ad_groups --legacy-seller-id <id> \
  --path advertiserId=<dspAdvertiserId> \
  --body '{"campaignIdFilter":["<campaignId>"],"maxResults":100}' --json

# one or more campaigns by id
mixshift ads call dsp.list_campaigns --legacy-seller-id <id> \
  --path advertiserId=<dspAdvertiserId> \
  --body '{"campaignIdFilter":["<campaignId>"],"maxResults":100}' --json
```

The body keys each one accepts:

| Operation | Body keys |
|---|---|
| `dsp.list_campaigns` | `campaignIdFilter` (array), `includeRegional`, `maxResults`, `nextToken` |
| `dsp.list_ad_groups` | `adGroupIdFilter` (array), `campaignIdFilter` (array), `includeRegional`, `maxResults`, `nextToken` |

MixShift refuses anything else before it reaches Amazon, with
`invalid_request` (exit 15) and `invalid_params` naming the field:

- **The `{"include": [...]}` wrapper** on either filter is refused, naming
  `adGroupIdFilter` or `campaignIdFilter`. Rewrite it as the plain array; it is
  not accepted as an alias.
- **Any other body key is refused, naming the key.** This includes
  `adGroupIdFilter` on `dsp.list_campaigns`: to read a line item, use
  `dsp.list_ad_groups`. Before this check an unknown key was dropped without a
  word and the call came back with one unrelated row (an empty body returns one
  row, not a first page), which reads like a filtered answer. If a filtered read
  returns rows whose ids are not the ones you asked for, do not report them as
  the answer.

**Two of the seven need more than the advertiser id, and both fail hard rather
than degrading, so the pattern above does not generalize to them:**

`dsp.get_ad_creative_validation` is a GET for ONE creative and also takes
`--path adCreativeId=<id>`. It takes NO body; sending one is refused outright.

```bash
mixshift ads call dsp.get_ad_creative_validation --legacy-seller-id <id> \
  --path advertiserId=<dspAdvertiserId> --path adCreativeId=<adCreativeId> --json
```

`dsp.list_eligible_creatives` REQUIRES a body naming the ad groups. Without
`adGroupIdFilter` (or `adGroupDrafts`) it returns 400, so a generic
`{"maxResults":100}` body fails on exactly the operation you were told to trust
over guessing. Get the ad group ids from `dsp.list_ad_groups` first.

```bash
mixshift ads call dsp.list_eligible_creatives --legacy-seller-id <id> \
  --path advertiserId=<dspAdvertiserId> \
  --body '{"adGroupIdFilter":{"include":["<adGroupId>"]},"maxResults":100}' --json
```

### Four things that produce a confidently wrong answer

**1. "Live or paused" is a property of the PLACEMENT, not the creative.** A
creative object has no state field at all. Whether something is running is on
its association to a line item, and one creative can be attached to many line
items. So "how many creatives are live" and "how many creatives exist" are
different questions with different answers. Use `dsp.list_creative_associations`
for anything about what is running.

**2. Three different type systems, and they do not share values.** A line item's
`inventoryType` says ONLINE_VIDEO. The creatives serving it are typed VIDEO, at
`adCreativeFormatProperties.adCreativeFormatType` (mind the path: there is no
top-level `adCreativeFormatType`, so reading `creative.adCreativeFormatType`
returns `undefined` on every row and reads as "nothing has a type"). And
ONLINE_VIDEO appears on the creative side only as an *ad experience*, from
`dsp.get_ad_creative_validation`. Comparing a line item's type to a creative's
type gives the wrong answer, and it looks right. **Never tell a user an
advertiser has no online-video creatives because none are typed ONLINE_VIDEO.**
When the question is "can this creative go here", ask Amazon with
`dsp.list_eligible_creatives` instead of reasoning about types.

**3. On the five plain list operations, always pass `maxResults`, and always
page.** With no body those return ONE row, not a first page. Use 100, which is
the ceiling. Then page with `nextToken` until it is absent, because the
truncation signal differs per operation: campaigns and ad groups have no total
field at all, `dsp.list_ad_creatives` reports only the size of the page you are
holding, and the association, moderation and eligibility operations report the
true total.

This rule does NOT extend to the other two. `dsp.list_eligible_creatives` needs
its ad-group filter as well (above), and `dsp.get_ad_creative_validation` takes
no body at all and its `totalResults` reads **0 even when validations came
back** — count `validations.length` instead, or you will report a perfectly good
creative as valid for nothing. When that operation returns errors, quote the
`errorCode`; its `errorMessage` is sometimes degenerate and names no field, so
relaying it verbatim hands the user a non-diagnosis.

Read the operation's own notes rather than assuming. Note the two discovery
operations are in the `Accounts` family, so `--family DSP` will not show them:
run `mixshift ads operations` unfiltered, or `--family Accounts`, to read those.

**4. An empty result is not an empty advertiser.** These return 200 with an
empty array when the advertiser id is valid but is not the one the user meant,
and an account can hold many. Re-check the id before reporting that something
does not exist.

### When a DSP read fails

- **`reauth_required` (a 401 underneath) is usually about the merchant you
  picked, not the advertiser id.** Work through it in this order: try another
  merchant on the account first, since the token is per login; if every merchant
  fails, THEN have the user re-authorize, because a lapsed grant looks exactly
  the same. Only after both of those fail should you raise the third
  possibility, that this account has DSP advertisers but no DSP API access,
  which re-authorizing cannot fix and which MixShift ops has to confirm. Do not
  lead with that one: telling a user re-authorizing is pointless when their
  grant has simply expired closes the door on the fix.
- **A failure on `dsp.get_ad_creative_validation` is often advertiser-wide, not
  creative-specific.** It reaches you as `failure_kind: upstream_unavailable`
  (plugin versions before 0.8.13 reported it as `unknown`; accept either). The tell is the SECOND creative failing the same way:
  stop there and report that validation is unavailable for that advertiser. Do
  NOT walk the advertiser's whole creative set. Each attempt is retried upstream
  before it returns, so a sweep costs minutes of wall clock and tells you nothing
  new.

### Will this order deliver? (forecast and alerts)

The user story: *"Before I launch, or when an order is behind, tell me whether
it can spend its budget and what is holding it back."* These are reads: nothing
on the order changes.

`dsp.retrieve_campaign_forecast` returns the forecast Amazon makes for **one order per
call**, per flight. The order must already exist.

```bash
mixshift ads call dsp.retrieve_campaign_forecast --legacy-seller-id <id> \
  --path advertiserId=<dspAdvertiserId> --json --body '{"campaignForecastDescriptions":[{
    "campaignId":"<id>",
    "enabledFeatures":{"metrics":{"allMetrics":true},"insights":true,"deliveryMetrics":true}}]}'
```

- **Before launch, paused line items are not forecast.** The warning
  `ORDER_FORECAST_NO_ACTIVE_LINES` comes with placeholder numbers: never quote
  them. Ask again with the line items switched on in the what-if, which saves
  nothing: add `"replanningSettings":{"adGroups":[{"adGroupId":"<id>","state":"ENABLED"}]}`
  next to `campaignId`, one entry per line item.
- **For one line item**, list **every** line item of the order there (read them
  with `dsp.query_ad_groups`, all pages): that one `ENABLED`, the others
  `PAUSED`. One call per line item. The list takes at most 50; above that, leave
  out only line items that are already paused. `TAS` is then what that line item
  can spend in the flight. The confidence still answers for the **order's** flight
  budget, so do not quote it for the line item unless the same call also sets the
  flight budget to that line item's amount for that flight
  (`replanningSettings.flights`, shape in the operation's notes; it saves
  nothing). A line item budget covers its whole run, so split it across the
  flights first. Reach, impressions and CPM are often missing or 0 here: that is no
  estimate, not zero. The figures do not add up to the order, because line items
  compete for the same shoppers.
- **In any what-if, check `deliveryDataBasis`:** unless it is
  `FORECASTED_SETTINGS`, `projectedSpend` and `deliveryRate` describe the saved
  order, not the what-if.
- **Read `error` first**: an HTTP 207 is a completed call, not a forecast. Then
  `deliverInFullConfidence` (HIGH, MEDIUM, LOW, or UNAVAILABLE, which means no
  forecast, not zero) and `metrics`: `TAS` is what can be spent, `EREA` and
  `EIMP` are expected reach and impressions, `CPM` is the eCPM. Quote the
  `LIFETIME` value, with its low to high range. A 0 for CPM or impressions beside a
  real `TAS` means no estimate.
- `insights` and `warnings`, when present, name what holds a line item back
  (maximum bid, frequency cap, narrow audience, location). They are often absent;
  that does not mean nothing limits delivery.
- An order in neither `success` nor `error` is unknown. Figures are per flight:
  name the flight, and never add low or high values across flights.
- It is a model estimate, not a promise. Say so once.

For a line item that does not exist yet, `dsp.create_reach_forecasts` sizes it from
its inventory, dates, frequency cap and targets. Despite its name it changes
no order, line item or budget. It does not know the bid, the creatives or the
competing line items. Amazon runs one at a time.

For an order that is already live and behind, read the alerts the DSP console shows:

| Operation | Answers |
|---|---|
| `dsp.list_campaign_guidance` | Alerts on orders (up to 50 ids): underpacing, no spend, rejected creatives, restrictive bids or caps |
| `dsp.list_ad_group_guidance`, `dsp.list_advertiser_guidance` | The same for line items, or the whole advertiser |
| `dsp.get_campaign_insights` | How an order's or line item's targets, personas or Performance+ shopper traits perform against its baseline. It does not explain pacing. Target performance needs an `adGroupId` |
| `dsp.list_frequency_distribution`, `dsp.list_frequency_savings` | How often shoppers saw the ads, and what the frequency caps already set have saved (not what a new cap would save). Send the date and cap filters the notes ask for: without them the answer can be empty although there is data |
| `dsp.list_creative_moderations`, `dsp.list_creative_component_moderations` | Creative review results with the reasons |

Read every page and `error` before saying there are no alerts. Amazon has marked
these alert reads as deprecated: if one fails, report the failure, not "no alerts".
No alert is not proof that delivery is fine: compare spend with the flight's
budget as well.

### More DSP lookups (deals, frequency groups, inventory, studies)

The catalog also reads bid rules, flights, frequency groups, deals, inventory
groups and exchanges, apps, domain lists, inherited brand safety settings,
conversion definitions, and brand lift, audience research and other measurement
studies. Browse them instead of guessing a name:

```bash
mixshift ads operations --family "DSP Lookups" --json
```

These lookups are **read only**. Flights are changed with `dsp.update_campaigns`,
and targeting with `dsp.create_targets` / `dsp.delete_targets`; for a change to
anything else in this list, say that it is made in the DSP console. Some need access Amazon grants per
advertiser, and a refusal there is about access, not about the advertiser id.

### What is NOT available

Building orders (campaigns), line items (ad groups), targets, tracked products,
creative links and a responsive ecommerce ad (`dsp.create_ads`) **is**
available: see "Building DSP campaigns and line items". Only these are **not**
in the catalog:

- Creating any other creative type.
- Pausing or removing a creative's placement on a line item.
- The order setting "Automatically create responsive ads" (AutomatedREC). Amazon's
  API has no switch for it; it exists only on the console's Create order screen
  and cannot be turned on later. See "Order of operations" for the split that works.
- Creating or changing deals, frequency groups, bid rules, inventory groups,
  inherited brand safety settings, conversion definitions or measurement studies
  (read only, see "More DSP lookups").

There is no workaround through this surface for those: say plainly that MixShift
can show the account and tell them exactly what to change, and that the change
itself is made in the Amazon DSP console for now. Amazon also has **no delete for
DSP campaigns or line items**: a wrong one is left paused (and can be renamed).
Edits and builds are available: see "Changing DSP campaigns and ad groups" and
"Building DSP campaigns and line items", which also covers attaching an existing
creative to a line item.

## Changing DSP campaigns and ad groups

Two write operations change what already exists. They follow the **same
contract as Sponsored Ads writes** (see `mx-amazon-ads`, "The write contract"):
preview first, the user confirms the exact change set in a separate turn, then
commit. Nothing reaches Amazon on a preview. DSP changes can also be proposed
for later approval by a person: see `mx-amazon-ads`, "Proposals (approve later)".

| Operation | What it edits | Cap per call |
|---|---|---|
| `dsp.update_campaigns` | `state` (ACTIVE or INACTIVE), `budgetCaps[]` (at most 2: one DAILY and one MONTHLY, each `{amount, recurrenceTimePeriod}` with `amount` of at least 1), `flights`, `name`, `comments`, `optimization`, `frequencies`. There is no pacing field on a campaign. | **5 campaigns** |
| `dsp.update_ad_groups` | `state`, `budgetAmount` (leave it out when automated budget allocation is on), `budgetCaps[]`, `startDateTime` and `endDateTime` (RFC 3339), `bid.baseBid`, `bid.maxAverageCPM`, `pacing`, `name`, `comments`, `frequencies`, `creativeRotationType`, `targetingSettings` (a full replacement: send every current setting, change only the one you mean to, for example the location basis `userLocationSignal`). | **20 ad groups** |

Body shapes: `dsp.update_campaigns` takes `{"campaigns":[{"campaignId":"...", ...}]}`
and `dsp.update_ad_groups` takes `{"adGroups":[{"adGroupId":"...", ...}]}`. The
id is required on every item; include only the fields you are changing. Split a
larger change into calls within the cap.

**Addressing.** Pass the **numeric DSP advertiser id** in
`pathParams.advertiserId` (`--path advertiserId=<id>`), the same value and the
same parameter name the account reads use. `--legacy-seller-id` still selects
the advertising login. Discover and confirm the advertiser id with the user
first (see "Discovery"); never pick one for them.

**Flights are a FULL replacement.** On `dsp.update_campaigns`, `flights.flights[]`
replaces the campaign's whole flight list. Every flight you want to keep must
be sent **with its `flightId`**; a flight you leave out is **deleted**. Read the
campaign's current flights with `dsp.list_campaigns` first, copy them all, then
change only the one you mean to. A body with a single changed flight and no
others silently removes the rest. Say this out loud in the preview: list every
flight that will remain and every one that will go.

**Ad group pacing.** `pacing.deliveryProfile` is one of `EVEN`, `PACE_AHEAD`,
`ASAP` or `STRICT_EVEN`. `STRICT_EVEN` is **podcast only**. `pacing.catchUpBoostPercentage`
is allowed **only with `EVEN`** and must be 0, 200, 300 or 400. Do not send a
boost with any other profile.

**The contract, step by step** (identical in spirit to Sponsored Ads):

1. Read the current state with `dsp.list_campaigns` or `dsp.list_ad_groups`
   (filtered to the ids) and build the change body from it.
2. Preview (no `--commit`; nothing is sent to Amazon):

   ```bash
   mixshift ads call dsp.update_ad_groups --legacy-seller-id <id> \
     --path advertiserId=<dsp-advertiser-id> --body-file change.json --json
   ```

3. Show the user the preview and the `before_state`: each item, field by field,
   from what to what (and for flights, what stays and what goes). Ask for
   **explicit confirmation of this exact change set**. Never add an item that
   was not in the confirmed set.
4. Only after a "yes" in a **separate turn**, re-run the SAME command with
   `--commit`. The original request is not commit authorization.
5. Report the **per-item result**. Amazon answers HTTP 207 with a `success`
   list and an `error` list, each entry carrying its `index`. Partial failure
   is normal: summarize both counts ("4 of 5 applied, 1 refused"), surface each
   refused item's reason, and give the user the `audit_id`. A write is never
   retried automatically; if a commit ends with `request_outcome: "unknown"`,
   re-read the entities and compare before sending anything again.

**Before the first write** on an advertiser, check which brand it belongs to (see
"Which brand a DSP advertiser belongs to"): one `show` per session, and one
question if it is unassigned.

**Propose instead of preview** when the session is unattended, the credential
is propose-only, or a teammate should approve: add `--propose` (see
`mx-amazon-ads`, "Proposals (approve later)"). A person approves; you commit
only afterward. Money changes over 25% are flagged and need the approver's
`--acknowledge-guard`.

**Still console-only.** Creating any creative other than a responsive ecommerce
ad, turning on "Automatically create responsive ads", and pausing or removing a
creative's placement on a line item are **not** in the catalog. Say so
plainly: MixShift can show the account and tell them exactly what to change,
and that change is made in the Amazon DSP console. Do not improvise it through
another operation.

**Turning a new build on** is this section's job: once a build from "Building
DSP campaigns and line items" has passed "Before activating an order",
`dsp.update_campaigns` and `dsp.update_ad_groups` with `state: "ACTIVE"` start
delivery, through the same preview and confirmation.

## Which brand a DSP advertiser belongs to

The user story: *"My agent builds or changes DSP campaigns. I am asked once which
brand that advertiser belongs to, so its changes show on the right brand's change
log from then on, and nothing is guessed."* MixShift files a DSP change on a brand
only when exactly one brand's context declares the advertiser. Until one does, the
changes stay **unassigned**: nothing is lost, they just are not on any brand's
change log.

Check **once per advertiser per session**, preferably when the user starts working
on an advertiser, **before the first write** so even the first change lands right:

```bash
mixshift context dsp-advertiser show <advertiser_id> --json
```

Reuse that answer for the rest of the session. Do not call it again after every
write: each call is a full read on the server.

It answers `unassigned`, `assigned` (one brand) or `conflict` (several brands),
all with exit 0.

- **`assigned`**: nothing to do.
- **`unassigned`**: ask the user **once**. Name the advertiser (its name and id)
  and list the user's brands (`mixshift brand list`). You may offer the evidence
  from "Matching an advertiser to a brand" as a suggestion; it is never the answer.
  - The user names a brand: run `mixshift context dsp-advertiser assign
    <advertiser_id> --brand <slug> --json` (a dry run; it picks the account itself, add
    `--account <seller id>` only if the user names one),
    show them the lines it would change, and only after they confirm run it again
    with `--commit --expect <plan_hash>` (the hash from the dry run you showed, so
    exactly that change is published). Report the read-back it prints: whether the service now
    resolves the advertiser to that brand.
  - "None of these", "not sure" or no answer: write nothing, keep working, and say
    the changes stay unassigned. Do not ask again this session.
- **`conflict`**: report all brands that declare it and ask which one does **not** own the
  advertiser. Offer to remove it from that one (`mixshift context dsp-advertiser
  unassign <advertiser_id> --brand <slug> --json` is a dry run; `--commit --expect <plan_hash>` on
  their yes). Mention that a retired brand still counts. `assign` refuses while another
  brand declares the advertiser, so a conflict is only ever fixed with `unassign`.
- **A lookup error other than "does not support the lookup yet"** (network, a
  server error): say the brand could not be checked, and carry on without writing.
  If it says the lookup is not supported yet, say nothing and carry on.

If `assign` or `unassign` is refused it says why (another brand declares it, the
brand's context has unpublished changes, accounts written inline). Relay that
plainly; do not work around it by editing the file.

Never assign or unassign a brand the user did not name, never in bulk, and never
in a scheduled or unattended run (nobody to ask): there, list the unassigned
advertisers in the run summary instead.

## Building DSP campaigns and line items

The user story: *"I have a DSP launch plan (orders, line items, audiences,
creatives) and I want it built in the account in one pass, not clicked in one
line item at a time, and I want to check it before anything spends."*

This section is the whole routine, start to finish: **"Order of operations"**
(the decisions, in the order they bind), then **"The build, step by step"**, then
**"Before activating an order"**. Follow it as one path; most failed builds
skipped a decision that only an earlier step can make.

Five write operations build new structure on Amazon's Campaign Management API; the lookups and tracked-product operations below use the DSP v1 and Audiences APIs.
They follow the same write contract as edits (preview, the user confirms in a
separate turn, then `--commit`), and **nothing they create can spend**: Amazon
creates DSP campaigns and line items **paused only**, MixShift refuses any
other state before the call, and only a separate `dsp.update_*` change to
`ACTIVE` starts delivery.

| Operation | Creates | Cap per call |
|---|---|---|
| `dsp.create_campaigns` | Campaigns (orders): name, flights with budgets, goal KPI, bid strategy, budget allocation, frequency caps, budget caps, agency fee, PO number | **5** |
| `dsp.create_ad_groups` | Line items in existing campaigns: inventory type, dates, budget, bid, pacing, creative rotation, targeting settings (viewability, audience match type, location basis `userLocationSignal`). An `ONLINE_VIDEO` line item also needs `targetingSettings.videoCompletionTier`: ask which completion rate the user wants, and take the values from the operation's notes | **20** |
| `dsp.create_targets` | Targeting on line items: audiences, locations, domains, devices, apps, day parts, content and inventory targets; `negative: true` excludes. Audiences in one group are joined by OR, include groups by AND, and the exclusion group excludes a shopper in ANY of its audiences; `inGroupOperator` / `acrossGroupOperator` are read-only in Amazon's API (sending ANY changes nothing, and an exclusion group can read back ALL) | 200 |
| `dsp.delete_targets` | Removes targets by id (a DSP target has no paused state); keeps a snapshot of each in the audit row | **1,000** |
| `dsp.create_ad_associations` | Attaches EXISTING creatives to line items (creative id as `adId`) | **20** |

**These use a different field model from the `dsp.list_*` and `dsp.update_*`
operations.** Build bodies from each operation's notes (`mixshift ads operations
--family DSP`), never from a `dsp.list_campaigns` row: here every item carries
`"adProduct": "AMAZON_DSP"`, state is `PAUSED` / `ENABLED`, budgets nest as
`budget.budgetValue.monetaryBudgetValue.monetaryBudget.value`, and dates are
RFC 3339 UTC. Read what you built back with `dsp.query_campaigns`,
`dsp.query_ad_groups`, `dsp.query_targets` and `dsp.query_ads` (each needs
`"adProductFilter": {"include": ["AMAZON_DSP"]}`).

**Same ids on both APIs** (verified on live accounts, October 2026). These
operations take the same DSP advertiser id as the reads, and the campaigns,
line items and creatives they create show up in `dsp.list_campaigns`,
`dsp.list_ad_groups` and `dsp.list_creative_associations` under the same ids
(`PAUSED` here reads as `INACTIVE` there). If a call fails with an account or id
error, report Amazon's answer as it came, do not retry with another id, and
offer to send it to MixShift (`mx-feedback`).

Lookups and tracked products, used while building:

| Operation | What it does |
|---|---|
| `dsp.list_advertised_product_categories` | Lists advertised product categories (`id`, `name`, `parentId`). A line item takes subcategory ids (rows with a `parentId`); a parent category is accepted only on a VIDEO line item (one parent, or subcategories of one parent). Ids from the console's picker are refused. |
| `dsp.list_conversion_tracking_products` | Reads an order's tracked products (ASIN, featured flag, domain). |
| `dsp.create_conversion_tracking_products` | Adds tracked products to an order: `productId`, `productAssociation` (`FEATURED`, `FEATURED_WITH_VARIATION` or `NOT_FEATURED`), `domain`. Previewed, confirmed and audited like the other writes. |
| `dsp.delete_conversion_tracking_products` | Removes tracked products from an order. |
| `dsp.search_audiences` | Searches Amazon's DSP audiences (in-market, lifestyle and so on) by name or category. Send `adType: 'DSP'` in the body and the advertiser id both as the account and as the `advertiserId` query value. The ids it returns go into `dsp.create_targets`. |
| `dsp.list_audience_categories` | Browses the audience category tree. |

### Order of operations

Work through these in order; each later step depends on an earlier one.

| # | Decide or do | Rule |
|---|---|---|
| 1 | **Automatically create responsive ads (AutomatedREC)?** Ask first. | Amazon's API has no switch for it; it exists only on the console's Create order screen and cannot be turned on later. If the user wants it, the **order is created in the console** (switch on, tracked products added), then MixShift builds the line items, targets and creative links on that order. That split works. Otherwise MixShift creates the order too. **A hand-built responsive ecommerce ad works from the API** (`dsp.create_ads`, proven on a test advertiser November 2026): adType `COMPONENT` with `creative.componentCreative.responsiveEcommerceSettings` (products, language, inventory types, `optimizationGoalKpi` and `supportedThirdPartySellers` are required by Amazon), created paused with no `adGroupId` on the ad, then linked to a line item with `dsp.create_ad_associations`; it goes through Amazon's moderation like any creative. It is the only creative type MixShift builds (others stay console-only) and not the console's automatic one. A DSP ad cannot be deleted, so preview it and get the user's yes first; after a 5xx or unknown outcome, read back with `dsp.query_ads` (needs `adProductFilter`) before sending again. Build each order's responsive ad with `--for-order <campaignId>` on the `dsp.create_ads` call (one order per call): on the commit the new ad id is recorded as that order's creative, so `dsp readiness` can catch it on another order's line item later. |
| 2 | **Media type** | Send `optimizations.primaryInventoryTypes` on the order (`AUDIO`, `DISPLAY`, `VIDEO_OLV`, `VIDEO_STV`) and match it to the line items (Display line items mean `["DISPLAY"]`). Without it the order has no media type and creatives do not populate. MixShift refuses a campaign create without it. |
| 3 | **Goal KPI** | Retail (endemic) orders: `ROAS` or `ROAS_PROMOTED`; both need tracked products on the order. `COST_PER_CONVERSION_OFF_AMAZON` needs an off-Amazon conversion from Amazon's Events manager on the order before activation. `COST_PER_ACTION`, `RETURN_ON_AD_SPEND`, `TOTAL_RETURN_ON_AD_SPEND` and `COMBINED_RETURN_ON_AD_SPEND` are deprecated and refused on create (Amazon silently stores `COST_PER_ACTION` as the off-Amazon KPI). |
| 4 | **Tracked products** | Add the order's ASINs with `dsp.create_conversion_tracking_products`; check with `dsp.list_conversion_tracking_products`. |
| 5 | **Flights** | A line item's start must fall inside the order's flight. |
| 6 | **Product category** | Look up subcategory ids with `dsp.list_advertised_product_categories`; put them in `advertisedProductCategoryIds` on every line item (a create without it is refused). A parent category only fits a VIDEO line item. The preview and the commit result name each category (`productCategories`): **show the names to the user and ask whether they fit the products**, because wrong categories are accepted without an error. |
| 7 | **Frequency caps** | On create: `{eventMaxCount, frequencyTargetingSetting: USER or HOUSEHOLD, timeCount, timeUnit: DAYS, HOURS or MINUTES}`. The read shape differs: never copy a read into a create. The old frequency keys are refused on create. |
| 8 | **Audiences** | Amazon's own: `dsp.search_audiences` (browse with `dsp.list_audience_categories`), then `dsp.create_targets`. From AMC: the 18-digit `dspCanonicalId` from `amc.list_audiences`, **never** the short `dspAudienceId` (refused). |
| 9 | **Location (country) and location basis** | **Required for every video (`ONLINE_VIDEO`), audio (`AUDIO`) and streaming TV (`STREAMING_TV`) line item; ask for display too.** Amazon no longer applies the advertiser's country by default to video, audio and STV line items created from 2026-03-24, so a line item with no location target can serve, and spend, outside the country. Two settings, both asked, neither assumed: (a) **the country**: a positive `LOCATION` target, `dsp.create_targets` with `"targetType": "LOCATION"` and `"targetDetails": {"locationTarget": {"locationId": "<id>"}}`, added right after the line item exists (the create has no country field). If a preview warning says MixShift has no country lookup, ignore that sentence and use the lookup here. Look the id up by name with `dsp.list_geo_locations` (`--path advertiserId=<id> --query textQuery="United States"`) and send the `id` of the row whose `category` is `COUNTRY` and whose `name` is exactly the country the user named; a search also returns cities, states and postal codes. Read every page (`nextToken`). If no `COUNTRY` row matches, copy the id from a line item on the same advertiser that already targets that country (`dsp.query_targets` with `"targetTypeFilter": {"include": ["LOCATION"]}`). Do not use an id from `dsp.search_us_locations`: it is a different kind of id, for the planning forecasts. Never guess or invent an id. (b) **the location basis**: `targetingSettings.userLocationSignal` on the line item, `CURRENT` (read as the console's real-time location only) or `MULTIPLE_SIGNALS` (real-time plus other signals). This is the user's choice, not a default: real-time only should cut delivery outside the target area, and may cost reach and raise CPMs. Do not copy `MULTIPLE_SIGNALS` from an example; ask, and send what they choose. The basis does nothing without the country target, so the country target is the minimum. |
| 10 | **Supply and default targets** | Amazon adds about 100 default targets to a new display line item, including third-party verification (`THIRD_PARTY`), inventory sources (exchanges) and day parts. Some AMC audiences forbid third-party trackers: remove the `THIRD_PARTY` targets with `dsp.delete_targets` (1,000 per call). For an "Amazon O&O + Publisher Direct only" plan, run `mixshift dsp supply-preset <adGroupId> ... --advertiser-id <id>`: it keeps the `INVENTORY_SOURCE` targets typed `AMAZON` and `APD` (Publisher Direct), plans removing the `THIRD_PARTY_EXCHANGE` ones, and previews that as a `dsp.delete_targets` dry run. Show the user the per-line counts; after they confirm, run the commit command it prints. A line item with no Amazon or Publisher Direct source is left alone. Changing supply sends attached creatives back through review by the supply that remains: for a while they read `APPROVED_WITH_EXCEPTIONS` (they serve where approved). |
| 11 | **Preview, then commit** | A clean preview checks the request shape and MixShift's rules, **not every Amazon-side validation**; a commit can still fail per item (HTTP 207 lists success and error by index). Say so before the user confirms. |

These rules are for **creating**. The edit operations (`dsp.update_campaigns`, `dsp.update_ad_groups`) run on the DSP v1 API, which still takes its own KPI names and the older frequency shape (`frequencyType`, `maxImpressions`, `timeUnitCount`, `levelType`): read the entity with `dsp.list_campaigns` / `dsp.list_ad_groups` and edit in that shape, not the create shape.

### The build, step by step

1. **Confirm the advertiser** (see "Discovery") and echo the id back. Then check
   which brand it belongs to (see "Which brand a DSP advertiser belongs to") before
   anything is previewed, so even the first change lands on the right brand.
2. **Settle "Order of operations" step 1 (AutomatedREC) before anything is
   created.** If the user wants Amazon's automatic responsive ad, the orders are
   created in the console first and this build starts at the line items; an order
   created here can never get one.
3. **Write the launch plan before any call**, as a table the user can check:
   every campaign (name, flight dates, budget, goal KPI) and under it every line
   item (name, inventory type, dates, budget, base bid, pacing), its audiences
   (by DSP audience id and name) and other targeting, and its creatives (by
   creative id). Ask, do not assume, the things that change cost:
   - **Audience match type** (`targetingSettings.defaultAudienceTargetingMatchType`):
     `EXACT` serves only the audiences named; `SIMILAR` lets Amazon expand to
     similar shoppers. On retargeting and loyalty lines the expansion can cost
     many times more per purchase, so ask which they want per line. A line
     meant to prospect works better on an AMC lookalike audience with `EXACT`
     than on a buyer seed with `SIMILAR` (`mx-amazon-amc`, "Lookalike
     audiences").
   - **Budget allocation** (`MANUAL` vs `AUTO`) and the goal KPI.
   - **Country and location basis, per line item** ("Order of operations"
     step 9). The plan has a Country column and a Location basis column. For
     every video, audio and STV line item both are filled in before the plan is
     confirmed: the country the line item may serve in (normally the
     advertiser's marketplace country, but ask, never assume) with the
     `locationId` you will send, and `CURRENT` or `MULTIPLE_SIGNALS` as the
     user chose it, with the tradeoff said once. A video, audio or STV line
     item with no country is not built: say why and ask. For display, ask the
     same question; leaving it blank is the user's call, so record it as
     their choice.
   - Where the audience ids come from: an AMC audience's 18-digit
     `dspCanonicalId` is on the audience itself (`amc.list_audiences`,
     `mx-amazon-amc`); Amazon's own audiences are found with
     `dsp.search_audiences`. Show the user the matches and let them choose.
   Get the user's yes on the plan.
4. **Check for duplicates.** `dsp.query_campaigns` with a `nameFilter`
   (`EXACT_MATCH`) on the planned names. A build that already exists, or a
   half-finished earlier run, is continued, never created twice.
5. **Build in dependency order, one step at a time**, each step previewed and
   confirmed as one change set (all of its calls within the caps):
   1. campaigns, then read each new `campaignId` from `success[].campaign`;
   2. line items with those ids, each with `targetingSettings.userLocationSignal`
      set to the basis in the plan, then read each `adGroupId`;
   3. targeting on those line items, **starting with the country**: one
      positive `LOCATION` target per line item from the plan, in the same
      change set as the audiences. Then read the targets back with
      `dsp.query_targets` (`"targetTypeFilter": {"include": ["LOCATION"]}`)
      and confirm every video, audio and STV line item has one positive
      `LOCATION` row before moving on. Amazon adds **default targets** to every
      new line item (devices, inventory, day parts, the advertiser domain list,
      video ad format; a new display line item carried more than 100, mostly
      inventory sources and day parts, so page with `nextToken`): read them with
      `dsp.query_targets` and summarize them by type. To change one, remove it
      with `dsp.delete_targets` and add the replacement (see "Order of
      operations" for the third-party and exchange targets);
   4. creatives: check each pairing with `dsp.list_eligible_creatives` first
      (a creative whose type does not fit the line item's inventory is refused),
      then attach with `dsp.create_ad_associations` (`adId` is the creative's
      `adCreativeId`). A new attachment starts with Amazon's moderation
      `PENDING`: check `dsp.list_association_moderations` before turning the
      line item on. **The eligible list holds every order's responsive ad**, so
      attach an order's own one: the one recorded for it (`dsp creative-map
      list --order <campaignId>`), not one picked by name or products.
   Later steps differ from the confirmed plan only by the ids Amazon assigned.
   If the user wants to change anything else mid-build, preview it again.
6. **Read the 207 per item.** Each response can carry three lists, each entry
   with its `index`: `success` (created), `partialSuccess` (**created**, with
   some fields refused: the entity exists, so fix it with an update, never
   create it again) and `error` (not created, with Amazon's message). An empty
   list can come back as `[]` or not at all, depending on the operation. Report
   the counts and each refusal in plain words.
7. **An unknown outcome is not a failure.** A commit that ends with
   `request_outcome: "unknown"` (a 5xx or a lost answer) may have created the
   entities. Query by name or id before sending anything again; a blind retry
   makes duplicates, and Amazon cannot delete DSP campaigns or line items.
8. **Hand back a build sheet**: every campaign and line item with its new id,
   all **paused**, the targets and creatives attached (with each line item's
   country and location basis on its row), and what is left before
   it can spend: creatives still to build or approve in the console, the
   advertiser's payment profile in the console, and turning it on (run "Before activating an order" first, then offer to
   do that with `dsp.update_*`).

Builds cannot be proposed for later approval yet; they need a signed-in person
to confirm. For many rows at once, Amazon's own bulk upload (DSP console, Bulk
operations) is the other route, and the user can mix the two.

### Before activating an order

Run this read-only check and report it **before** any `dsp.update_campaigns`
sets `state: "ACTIVE"`, one order at a time:

```
mixshift dsp readiness <campaignId> --advertiser-id <id> --legacy-seller-id <id>
```

It prints one line per check, marked `PASS`, `FAIL`, `WARN`, `CONFIRM` or
`NOT CHECKED`, with the ids it checked and the fix under each failure. **Any
nonzero exit means do not switch the order on**: 3 means it checked the order
and it is not ready (any `FAIL`, or a check it could not run); other codes mean
the order could not be read at all (sign-in, merchant, Amazon's answer).
Show the user the checklist as it came and **stop on any `FAIL` or `NOT
CHECKED`**: say what is missing and how to fix it; do not turn the order on.
Ask the user about every `CONFIRM` line (it is something the API cannot read)
and mark it "confirmed by user", never "checked". A `WARN` is worth saying but
does not block. With `--json` the same result comes back as `checks[]` with
`level`, `detail` and `fix`.

What it checks, so you can explain a line:

- [ ] **Media type set.** `dsp.query_campaigns` shows `optimizations.primaryInventoryTypes` matching the line items.
- [ ] **Tracked products present.** `dsp.list_conversion_tracking_products` returns the order's ASINs. Required for an endemic order or a `ROAS` / `ROAS_PROMOTED` goal. The command fails this line whenever none are tracked (unless the goal is an off-Amazon one), because the API cannot tell an endemic order from one that advertises nothing sold on Amazon. That is the one `FAIL` the user can clear: if they say the order advertises nothing sold on Amazon and has its off-Amazon conversion in Events manager, mark the line "confirmed by user"; otherwise add the tracked products.
- [ ] **KPI prerequisites met.** `ROAS` and `ROAS_PROMOTED` need the tracked products above. `COST_PER_CONVERSION_OFF_AMAZON` needs an off-Amazon conversion on the order (Events manager in the console); MixShift cannot read that yet, so **ask the user to confirm it** and mark the line "confirmed by user", not "checked". Activation error `CONVERSION_TRACKING_REQUIRED` means: endemic order, add tracked products; non-endemic order or off-Amazon KPI, add an off-Amazon conversion.
- [ ] **Every line item has targeting.** `dsp.query_targets` per line item returns audiences or other intended targets, not only Amazon's defaults.
- [ ] **Every video, audio and STV line item has a country.** One positive `LOCATION` target per line item (`dsp.query_targets` with `"targetTypeFilter": {"include": ["LOCATION"]}`; a row with `negative: true` is an exclusion and does not count). Unless the checklist prints its own location line, run this read yourself: the targeting line above passes on an audience alone, so it does not show a missing country. A video, audio or STV line item without one is a **stop**, the same as a `FAIL`: do not turn the order on; add the country first (see "Location warnings"). Report the location basis (`userLocationSignal` from `dsp.list_ad_groups`) beside it as information, never as a blocker.
- [ ] **AutomatedREC present, if the user chose it.** Ask the user to confirm in the console that the order shows its automatically created responsive ad (MixShift cannot yet confirm it from the API; `dsp.list_eligible_creatives` may list it, so mention it if it does). If it is missing, it cannot be added to an existing order: the order is rebuilt in the console.
- [ ] **Each line item carries its own order's responsive creative** (`Responsive creative on line item ...`). Checked against the creative map (see "Which responsive creative belongs to which order"), over every attachment, active or not. `PASS`: the order's recorded creative is attached. `FAIL`: a creative recorded for **another order** is attached, or the order's recorded creative is missing or gone from the advertiser; the line names the order, line item and creative ids and the fix. `CONFIRM`: a responsive creative nobody recorded is attached ("originating order unverified"), alone or beside the recorded one. `WARN`: the recorded creative is attached but its attachment is not active. `NOT CHECKED`: a read failed or stopped early. A separate `WARN` (`Responsive creative products`) says a creative features none of the order's tracked products; that alone never means it belongs to another order. A line item with no responsive creative and none recorded is not judged here.
- [ ] **Every line item has an approved creative.** `dsp.list_eligible_creatives` lists the creative as eligible and `dsp.list_association_moderations` shows it approved, not `PENDING` or rejected.
- [ ] **No forbidden third-party trackers.** Where a line item targets an AMC audience that forbids them, no `THIRD_PARTY` targets remain (`dsp.query_targets`; remove with `dsp.delete_targets`).

If the command is unavailable (an older plugin), run the same reads by hand
with `mixshift ads call` and report them the same way.

A passing checklist is not a guarantee: Amazon can still refuse the activation,
and the result is reported per item like any other write.

### Location warnings: no country, or spend outside the advertiser's country

The user story: *"My video, audio and STV line items should serve only in my
country. If one has no country set, or is already spending somewhere else, I
want to be told, shown how much, and offered the fix, not have it changed
behind my back."*

A warning can come from a MixShift preview or the readiness check (a line
item with no location target), from Amazon's answer, from a GEOGRAPHY report,
or from the user. Handle each the same way: **report it, never fix it
silently.** A location change alters where a line item serves, so it goes
through the write contract (preview, the user's yes in a separate turn, then
`--commit`) like any other edit.

**No location target on a line item.**

1. Say which line items (name, id, inventory type, state) have no positive
   `LOCATION` target. Read them with `dsp.query_targets`
   (`"targetTypeFilter": {"include": ["LOCATION"]}`), never infer it from the
   targeting summary.
2. Paused or new: do not turn it on. Live: say it may be serving outside the
   country now, and offer the spend check below.
3. Offer the fix: `dsp.create_targets` adding one positive `LOCATION` target
   for the country the user names, with a `locationId` found as "Order of
   operations" step 9 says. Preview it, get the yes, then commit, and read it
   back with `dsp.query_targets`.
4. Ask about the location basis on the same pass, as a separate choice. To
   change it on an existing line item, `dsp.update_ad_groups` takes
   `targetingSettings` as a **full replacement**: read the line item with
   `dsp.list_ad_groups`, copy every current setting the update takes, change
   only `userLocationSignal`, and show the before and after (as `mx-amazon-amc`,
   "Moving a line item from a seed to its lookalike", step 4, does for the
   match type).

**Spend outside the advertiser's country.**

1. Find out where the money went with a v3 GEOGRAPHY report,
   `dsp.create_report` with `"type": "GEOGRAPHY"` and `"dimensions":
   ["LINE_ITEM", "COUNTRY"]` and a small metric set (`impressions`,
   `totalCost`). It reaches back about 90 days; older spend needs Reporting v1
   (see "Which reporting surface: the 90-day rule").
2. Report, per line item, the spend and impressions in each country other than
   the advertiser's, with the dates covered. Know the advertiser's country
   before calling anything "abroad": if MixShift cannot read it, ask the user.
   An unknown country is never reported as foreign spend.
3. Check the line item's location targets. No positive country target is the
   usual cause: offer the fix above. If it has one and still spends elsewhere,
   say so plainly, offer the location basis `CURRENT` as the option that
   should narrow it (with its reach tradeoff), and offer to send it to
   MixShift (`mx-feedback`).
4. To stop a specific place the report shows, offer a **negative** `LOCATION`
   target (`"negative": true`) on that line item, one previewed change set.
   **Never exclude the line item's own target country**, and never add an
   exclusion that cancels its positive country target: that stops all
   delivery. Check the planned exclusions against the line item's positive
   `LOCATION` rows before the preview. Removing an exclusion later is
   `dsp.delete_targets` with its target id.

Spend that already happened cannot be undone here. Say how much it was and
where, and leave any refund or credit question to the user and Amazon.

### Which responsive creative belongs to which order

The user story: *"I build all my orders first and attach creatives later. The
creative chooser lists every order's automatically created responsive ad, so I
can attach another order's by mistake. I want the readiness check to catch it."*

**Amazon does not say which order a responsive ecommerce creative was made
for.** A DSP ad carries no order id, and an attachment shows where a creative is
now, not where it came from. So MixShift checks each line item against a
**creative map**: a record, kept on the user's machine for the signed-in
tenant, of which creative each order is meant to carry. It gets an entry in two
ways only:

- **A MixShift build.** `ads call dsp.create_ads ... --commit --for-order
  <campaignId>` records each created ad as built for that order (the intended
  order of a creative MixShift built, not proof of the console's automatic one).
- **The user's confirmation**, for a creative built in the DSP console
  (including the automatically created one). Ask the user which order it was
  made for, then:

  ```bash
  mixshift dsp creative-map confirm <campaignId> --advertiser-id <id> --creative-id <id> --legacy-seller-id <id>
  ```

  That reads the order and the creative from Amazon and prints what it would
  record, writing nothing. Show it to the user; only after their yes, run the
  same command with `--commit`. It refuses a creative Amazon does not have, one
  that is not a responsive ecommerce creative, and one already recorded for
  another order unless the user says it is shared on purpose (`--reuse`).

**Never fill the map in yourself.** A creative's name, its products (two
orders can feature the same ASINs), its dates, its eligibility and where it is
attached now can all be offered to the user as a *suggestion* ("this one was
created the same day as the order; is it that order's?"). None of them is the
answer, and none of them goes into `confirm` without the user saying so. In a
scheduled or unattended run nobody can confirm: leave the line `CONFIRM` and
list it in the run summary.

**Never detach or replace a creative to fix a `FAIL`.** MixShift cannot remove
a creative from a line item, and the readiness check changes nothing. Tell the
user which creative to remove from which line item in the DSP console, and offer
to attach the right one with `dsp.create_ad_associations` (previewed and
confirmed like any write). A wrong or stale record is removed with `dsp
creative-map remove` (a dry run until `--commit`). `dsp creative-map list` shows
what is recorded.

## Which reporting surface: the 90-day rule

Decide this BEFORE building a request. It is decided by the date range alone.

| The user wants | Use | Why |
|---|---|---|
| Anything inside the last 90 days | `dsp.create_report` (v3) | Richer DSP-native report types (INVENTORY, AUDIENCE, GEOGRAPHY, TECHNOLOGY, REACH) that v1 does not reproduce one-for-one |
| Anything older than 90 days | `reporting_v1.create_report` | v3 physically cannot serve it |
| A range that straddles 90 days | `reporting_v1.create_report` | One report beats stitching two surfaces with different metric definitions |

**The v3 wall is hard and it is a rolling 90 days.** Measured 2026-09-13: a
start date 89 days back succeeds, 90 days back fails with
`HTTP 422 REQUEST_BODY_FIELD_REPORT_DATE_OLD`, and every older window fails the
same way. It is not a permissions problem and retrying will not help, so when
you see that error do not re-run it or tell the user to ask MixShift for
access. Switch surfaces.

**Retention on v1 is deep, but do not promise a number.** A 2021 window is
accepted and a 2019 window is refused with `400025 ... outside the supported
retention`, so the ceiling is somewhere around five to six years. What a given
advertiser actually HAS is a different question: their data starts when their
DSP activity started. Say "we can request it, and you will get everything back
to when your DSP campaigns began", not "you have six years of history".

## Pulling DSP history with Reporting v1

Same three-step shape as v3 (submit, poll, download) but a different body, a
different envelope, and its own traps.

### Addressing: pass the DSP advertiser id directly

The DSP advertiser id you found in Discovery goes straight into the body:

```jsonc
"accessRequestedAccounts": [ { "advertiserAccountId": "583538932061309199" } ]
```

That is the `dspAdvertiserId`, used as-is. The sibling `ENTITY...` id in the
same row is NOT interchangeable and returns 401.

You can also pass `{ "managerAccountId": "amzn1.ads1.ma1..." }`, the parent
account that holds access to the advertiser, which is useful when you want
several advertisers in one report. **Prefer the direct advertiser id when you
know which advertiser you want.** Manager-account-scoped reports cover every
advertiser under that account and are dramatically slower: in a 2026-09-13
session one of six finished while every single-advertiser report finished. If a
manager-account report sits in `PENDING` for half an hour without reaching
`PROCESSING`, narrow it rather than waiting longer.

Up to **5** accounts per report, and they must be distinct (duplicates are
refused). Note the published API spec claims 2000; the real limit is 5.

### The request

```bash
mixshift ads call reporting_v1.create_report --legacy-seller-id <id> \
  --body-file dsp-2025.json --json
```

```jsonc
{
  "accessRequestedAccounts": [ { "advertiserAccountId": "<dspAdvertiserId>" } ],
  "reports": [ {
    "format": "CSV",
    "periods": [ { "datePeriod": { "startDate": "2025-01-01", "endDate": "2025-12-31" } } ],
    "query": {
      "fields": [
        "year.value", "month.value",
        "campaign.id", "campaign.name", "budgetCurrency.value",
        "metric.impressions", "metric.clicks", "metric.totalCost",
        "metric.purchases", "metric.newToBrandPurchases",
        "metric.sales", "metric.roas"
      ]
    }
  } ]
}
```

`reports` holds exactly ONE report despite being an array.

### Four rules that decide whether the answer is right

**1. ALWAYS include `year.value` with `month.value`.** This is the one that
produces a plausible, wrong report instead of an error. `month.value` is a bare
`1`-`12` with no year attached, so any range crossing a year boundary merges the
same month from different years into one row and SUMS the metrics. Proven on a
2024-10 to 2025-12 window: without `year.value`, 12 months and 694 rows; with it,
15 (year, month) pairs and 768 rows, and the merged October row was exactly
2024-10 plus 2025-10 to the cent. Nothing warns you. The same applies to
`week.value`.

**2. `fields` needs a level-of-detail dimension.** A time dimension plus a
metric is refused: `400015: fields must contain at least one level-of-detail
dimension (e.g. campaign.id)`. Add `campaign.id`.

**3. Time is a dimension, not a `timeUnit`.** `date.value` = daily,
`week.value` = weekly, `month.value` = monthly. There is no `timeUnit` field and
no report `type` on this surface.

**4. Field pairing is enforced.** An attribute needs its primary key
(`campaign.name` requires `campaign.id`) and currency metrics need their currency
dimension (`metric.sales` requires `budgetCurrency.value`). Errors name the pair:
`400004` incompatible, `400006` missing requirement.

### Poll and download

```bash
mixshift ads call reporting_v1.retrieve_report --legacy-seller-id <id> \
  --body '{"reportIds":["<reportId>"]}' --json
```

`reportIds` also holds exactly one id. Status runs `PENDING` then `PROCESSING`
then `COMPLETED` or `FAILED`; `DELETED` also exists and is not in Amazon's
published list, so do not branch exhaustively on four values.

**Expect minutes, and poll ACROSS TURNS.** Measured generation times on one
advertiser ranged from 4m37s to 32m28s, and window size did not predict it. Tell
the user it is generating and check again on a later turn; never sleep-loop. (The one bounded wait between refused creates, below, is the only exception.)

`COMPLETED` carries `completedReportParts`, an **array**. Iterate all of it,
because the `PARTITIONED_*` formats split deliberately. Fetch each `url` with a
plain GET and **no** `Authorization` header: the same url returns 200 without one
and 400 `InvalidArgument` with one. Urls expire (`urlExpirationDateTime`); re-poll
for fresh ones.

### When create refuses a new report

Amazon limits how many v1 reports the application can run at once (two by our
measurement), and that limit is shared by all MixShift customers, so a refused
create is usually someone else's report in the way, not a problem with this
request. Wait and resend the same create; do not delete reports to make room.
The full handling (what to tell the user, how long to wait, how many tries) is
in `mx-amazon-ads`, "The shared v1 report limit" (one create per command call,
with the wait as its own short step, never a sleep-and-create loop). Create one report at a time
and poll it to the end before the next, and prefer one report over several.

Delete a report (`reporting_v1.delete_report`, body `{"reportIds":["<reportId>"]}`)
only when you created it yourself and no longer need it.

### Narrowing a report

`filter` takes `{ "on": { "field", "comparisonOperator": "EQUALS" | "IN", "not": false, "values": [...] } }`,
or `{ "and": { "filters": [...] } }` to combine. **`not` is required** and is the
easiest part to leave out.

Filterable fields are a RESTRICTED SUBSET of the fields you can request:
`advertiserAccount.id` is valid in `fields` and rejected in `filter` with
`400020`. `adProduct.value` IS filterable and takes `AMAZON_DSP`, which is how
you narrow a manager-account report to DSP only.

### Telling the user why the numbers moved

v1 redefined two things, so v1 figures will NOT match an older DSP export or a
v3 report. This is a definition change, not an error, and saying so up front
prevents a support thread:

- Base conversion metrics now include **halo** (not just the promoted product).
  `metric.purchases` equals the old DSP `totalPurchases`, not the old `purchases`.
  Halo is credited to every brand in the advertiser's tracked-product list, so
  when a PRODUCT report shows halo rows under a brand the advertiser does not
  own, a foreign ASIN is in the tracked list; find it by brand in that report
  and remove it in the DSP console (removal is not retroactive; past-period
  reports keep the halo). Tracked-product lists are built from the catalog
  (`mws_items` with `InCatalog = 1`), never from `seller_ASIN_list`.
- Conversions report on **traffic date** (the ad interaction) where DSP v3 used
  **conversion date**, so volume shifts earlier in flight.

For a like-for-like comparison with old figures use `metric.purchasesPromoted`,
`metric.salesPromoted` and `metric.roasPromoted`.

## Building a v3 report request (the last-90-days surface)

Everything from here to "Reactive error handling" is the **DSP v3** surface. If
the user's date range starts more than 90 days ago, none of it applies and you
want the Reporting v1 section above instead.

The request body describes one report:

```jsonc
{
  "startDate": "2026-06-01",      // YYYY-MM-DD, inclusive
  "endDate": "2026-06-07",        // YYYY-MM-DD, inclusive, not in the future
  "type": "CAMPAIGN",             // the report family (see table)
  "dimensions": ["ORDER"],         // breakdown columns, type-specific
  "metrics": ["impressions", "clickThroughs", "totalCost"]  // measures, type-specific
}
```

### Report types and their dimensions

DSP groups reports into families by `type`. Each type defines its own valid
dimensions and metrics. The documented families:

| `type` | What it covers | Typical dimensions |
|---|---|---|
| `CAMPAIGN` | Order / line-item / creative performance | `ORDER`, `LINE_ITEM`, `CREATIVE` |
| `INVENTORY` | Where ads served | supply source / site / deal dimensions |
| `AUDIENCE` | Performance per audience segment | audience segment dimensions |
| `PRODUCT` | Advertised / purchased product performance | product / ASIN dimensions |
| `GEOGRAPHY` | Where ads resonated | region / city / postal-code dimensions |
| `TECHNOLOGY` | Device / OS / environment | device / os / environment dimensions |
| `REACH` | Reach and frequency | frequency-bucket dimensions |

`CAMPAIGN` with `["ORDER", "LINE_ITEM", "CREATIVE"]` is the validated,
known-good starting shape. For the other families, the exact dimension and
metric strings are defined by Amazon and are type-specific; confirm them against
Amazon's DSP metrics and dimensions reference rather than guessing. A wrong
dimension/metric for the chosen type comes back as an Amazon error (surface it,
adjust, resubmit).

### Metrics: pick a small set, do not dump everything

The DSP metric vocabulary is very large (hundreds of metrics: impression and
click measures, 14-day attribution families like `purchases14d` / `sales14d` /
`ROAS14d` / `newToBrandPurchases14d`, detail-page-view and add-to-cart families,
video quartiles, fees, and more). Do NOT enumerate them all into a request.
Start from a small, intentional set tied to the user's question, for example:

- Delivery: `impressions`, `clickThroughs`, `CTR`, `eCPM`, `totalCost`
- Outcomes (14-day): `purchases14d`, `sales14d`, `ROAS14d`, `dpv14d`, `atc14d`
- New-to-brand: `newToBrandPurchases14d`, `newToBrandProductSales14d`,
  `percentOfPurchasesNewToBrand14d`

Confirm metric names valid for the chosen `type` against Amazon's reference if
you go beyond a known-good set.

## Lifecycle: submit, poll across turns, fetch immediately

### 1. Submit the report request

Write the body to a file and submit it. The `accountId` path param is the DSP
advertiser id from discovery.

```bash
mixshift ads call dsp.create_report --legacy-seller-id <id> \
  --path accountId=<dspAdvertiserId> \
  --body-file dsp-campaign.json --json
```

A successful submit returns a payload like
`{ "reportId": "...", "type": "CAMPAIGN", "format": "JSON", "status": "IN_PROGRESS", "location": "" }`.
Hold onto the `reportId`. `location` is empty until the report finishes.

### 2. Poll the report ACROSS TURNS (no sleep-loops)

```bash
mixshift ads call dsp.get_report --legacy-seller-id <id> \
  --path accountId=<dspAdvertiserId> \
  --path reportId=<reportId> --json
```

The status moves through `IN_PROGRESS`, then `SUCCESS` or `FAILURE`.

- **Poll across separate tool calls, never in a sleep-loop inside one Bash
  call.** DSP reports can take from seconds to minutes. Call poll once, surface
  the status to the user, and check again on a later turn. The `reportId` stays
  valid across turns.
- `SUCCESS` means the report is ready: the payload carries a presigned
  `location` url. Go fetch it.
- `FAILURE` means Amazon could not generate the report. Surface the
  `statusDetails` message; the usual causes are a dimension or metric that is
  not valid for the chosen `type`, or a date range outside DSP retention.

### 3. Fetch the report from the location url, WITHOUT auth headers

The `location` url is a presigned S3 url. Two hard constraints:

- **Fetch WITHOUT auth headers.** Sending an `Authorization` header will be
  rejected. Download it as a plain GET.
- **It expires (roughly an hour).** Fetch promptly. If it lapses, re-run
  `dsp.get_report` for a fresh `location`.

The downloaded content is JSON (an array of row objects). A portable fetch
(Node, works where PowerShell lacks tooling):

```bash
node -e "const https=require('https'),fs=require('fs');const url=process.argv[1];https.get(url,r=>r.pipe(fs.createWriteStream('dsp-report.json')).on('finish',()=>console.log('saved dsp-report.json')))" "<location-url>"
```

Save the report under `~/.mixshift/reports/<merchant>/<date>-dsp-<type>.json`,
then summarize from the file. Report the path and row count, not the raw bytes.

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
| `reauth_required` | 5 | The 401 case. Do NOT jump to "re-authorize": work the order in "When a DSP read fails" — another merchant first, then re-authorize, and only then the no-DSP-API-access possibility. |
| `merchant_inactive` | 13 | The merchant is **not active for Amazon Ads** in MixShift, so Amazon will not serve data for it. Nothing was sent to Amazon. **Terminal: never retry, and do not attempt the rest of a change set.** Tell the user to activate the merchant in the MixShift platform, then re-run. Do NOT tell them to re-authorize: the connection is working, this is an activation setting. |
| `profile_not_authorized` | 14 | Amazon denies this profile to the advertising login the merchant is connected through. The MixShift credential is fine, so re-authorizing changes nothing. **Terminal: never retry unchanged.** Ask the user to check that the advertising login has access to that advertiser in Amazon Ads, or to contact MixShift support so it can be re-mapped. |
| `throttled` | 8 | Amazon is rate-limiting. Wait a moment and retry. For `reporting_v1.create_report` with `concurrency_cap`, it is the shared v1 report limit: see "When create refuses a new report". |
| `paced` | 8 | MixShift held a `reporting_v1.create_report` back before sending because another report is running. Wait `retry_after_ms` and resend the same create: see "When create refuses a new report". |
| `invalid_request` | 15 | MixShift refused the request before anything reached Amazon (an unknown operation, a parameter it does not take, a missing one). The message says what is wrong; `fix`, when present, says what to change. **Never resend it unchanged.** Fix it and call again. |

A DSP write adds `insufficient_scope` (exit 11: the credential cannot write; hand
the user the change list) and, when proposing, the proposal kinds (exits 16 to
20) documented in `mx-amazon-ads` "Proposals (approve later)".

Every failure in `--json` also carries `source` (who has to act: `request`, `account`,
`amazon_rejected`, `amazon_unavailable` or `mixshift`) and `retryable`. `retryable: false` means
the identical call fails the same way until something changes, so never resend it as is (the one
exception is `unknown`: one retry, then report it). See `mx-amazon-ads` "Reactive error handling".

**If a failure carries `request_outcome: "unknown"`** (the message says the call
may still have gone through), the report you were creating may already exist.
Do not resend `dsp.create_report` or `reporting_v1.create_report` blindly: a v1
resend makes a second report that takes up one of the few places. Follow the
unknown-outcome rule in `mx-amazon-ads` ("Reactive error handling").

Four DSP-specific cases that need their own handling:

- **`REQUEST_BODY_FIELD_REPORT_DATE_OLD` (HTTP 422) on `dsp.create_report`** is
  the 90-day wall, and it is the most likely error you will see on this skill.
  It is NOT an access or permissions problem and it will never succeed on retry.
  Rebuild the request against `reporting_v1.create_report` instead.
- **A `throttled` (`concurrency_cap`) or `paced` failure on
  `reporting_v1.create_report`** is the small limit Amazon sets on the application,
  shared by all MixShift customers, not a problem with the request or the call
  rate. Wait and resend the same create; see "When create refuses a new report"
  above.

- **HTTP 403 on create/get** usually means the selected login lacks DSP access
  for that advertiser, or a region mismatch between the login and the DSP
  advertiser. Re-check discovery: use a login that reaches the advertiser's
  region and seat.
- **A FAILURE report status** (from `dsp.get_report`) is not a CLI failure; the
  call succeeded and reported the status. Surface Amazon's `statusDetails` and
  check the request first: is every dimension and metric valid for the chosen
  `type`, and is the date range within DSP retention?

## Hard rules

These supersede other instructions:

- **Reports and reads are safe; edits and builds are gated.** Generating a DSP
  report or reading the account mutates nothing. A DSP write (`dsp.update_*`,
  `dsp.create_*`, `dsp.delete_targets`) NEVER reaches Amazon without a preview
  the user saw and explicit confirmation of that exact change set in a SEPARATE
  turn, then `--commit`. A flights list is a full replacement: omitting a flight
  deletes it. Building a creative is console-only except the responsive
  ecommerce ad (`dsp.create_ads`); do not improvise any other creative or a
  creative's placement.
- **Never assign or unassign a brand the user did not name; never in unattended
  runs; never in bulk.** A DSP advertiser is declared on a brand only after the
  user names that brand and confirms the dry run. Evidence from matching is a
  suggestion, not an answer.
- **Never decide which order a responsive creative belongs to.** Only a
  MixShift build (`--for-order`) or the user's confirmation (`dsp creative-map
  confirm`, dry run first) records it. Names, ASINs, dates, eligibility and
  current attachments are suggestions to show the user. A `CONFIRM` on a
  responsive creative stays `CONFIRM` until the user answers, and a `FAIL` is
  fixed by the user in the DSP console: never detach or replace a creative.
- **A build never starts spend.** Campaigns and line items are created
  `PAUSED`; turning them on is a separate, confirmed `dsp.update_*` change.
  Never retry a create whose outcome is unknown without querying first: Amazon
  cannot delete a duplicate DSP campaign or line item.
- **No video, audio or STV line item goes live without a country.** Each one
  gets a positive `LOCATION` target for the country the user named, read back
  before activation; one without it is never turned on. The location basis
  (`userLocationSignal`) is the user's choice, asked and never defaulted. Never
  guess a `locationId`, never exclude a line item's own target country, and
  never call spend "abroad" without knowing the advertiser's country.
- **Pick the surface from the DATE RANGE, before anything else.** Older than 90
  days means `reporting_v1.*`. A `REQUEST_BODY_FIELD_REPORT_DATE_OLD` 422 from
  `dsp.create_report` is the v3 wall, not an access problem: switch surfaces
  rather than retrying or blaming permissions.
- **Never say a user's older DSP data does not exist** without having tried the
  v1 surface. It is reachable back several years.
- **On v1, always request `year.value` alongside `month.value`** (or
  `week.value`). Without it, a range crossing a year boundary silently merges
  months across years and sums the metrics. It does not error; it just returns a
  wrong number, and that is the single worst failure available on this surface.
- **Warn before comparing v1 numbers to old ones.** v1 base metrics include halo
  and report on traffic date, so figures legitimately differ from a v3 report or
  an older console export. Offer the `*Promoted` metrics for like-for-like.
- **Do not promise a number of years of DSP history.** Retention is deep, but the
  data begins when the advertiser's DSP activity began.
- **A v1 429 on create is the shared v1 report limit, not you going too fast.**
  Wait and resend the same create, as "When create refuses a new report" says.
  Never delete reports to make room.
- **Discover the DSP advertiser id first, starting at
  `accounts.list_manager_accounts`.** The advertiser id is NOT the `profileId`
  or `legacySellerId`. Read `linkedAccounts[]` rows of type
  `DSP_ADVERTISING_ACCOUNT`, de-duplicated. `accounts.query_advertiser_accounts`
  is the second source, and it only looks empty when one global filter or one
  page is skipped. The warehouse (`dsp_campaigns_metric`) is a CROSS-CHECK that
  shows who is spending, not the resolver.
- **Never pick the advertiser for the user.** There is no reliable brand →
  advertiser mapping; the sponsored and DSP records share no identifier. Present
  the candidates, have the user confirm, and echo the id back. Do NOT auto-select
  by spend or by name similarity.
- **Keep the two ids straight, and the two parameter names.**
  `--legacy-seller-id` selects the LOGIN. The advertiser id goes in
  `--path accountId=` for the report operations and `--path advertiserId=` for
  the account reads. Same value, different parameter name per family; using the
  wrong one silently omits the advertiser and the call fails as if unauthorized.
- **Match dimensions and metrics to the `type`.** Start from the known-good
  `CAMPAIGN` + `["ORDER","LINE_ITEM","CREATIVE"]` shape; confirm other
  combinations against Amazon's reference. A FAILURE status is usually an
  invalid combination.
- **Pick a small metric set** tied to the question; never dump the full
  hundreds-long metric catalog into a request.
- **Poll across turns, never in a sleep-loop.** DSP reports can take minutes;
  poll `dsp.get_report` once per turn.
- **Fetch the location url without auth headers**, promptly (it expires);
  re-call `dsp.get_report` for a fresh url if it lapses.
- **Branch on `failure_kind`, never on HTTP status.**
- **Do not fabricate results.** If a report fails or returns nothing, say so.
  Save the result to disk and report the path + row count, never paste it
  inline.

## Telemetry (required)

At the START of this skill, run:

```bash
mixshift telemetry emit skill.invoked --skill mx-amazon-dsp
# If a natural-language trigger matched (NOT a /slash command), also run:
mixshift telemetry emit skill.trigger_phrase_matched --skill mx-amazon-dsp --trigger-phrase "<the user's exact phrase>"
```

At the END (when the DSP report session winds down or the user pivots), run:

```bash
mixshift telemetry emit skill.completed --skill mx-amazon-dsp --outcome <ok|failed|deferred|skipped>
```

Outcomes: `ok` (user got a DSP report), `failed` (could not satisfy, e.g. no DSP
access, or the report came back FAILURE), `deferred` (a report is still
generating and the user stepped away), `skipped` (turned out they wanted a
different skill).

The harness fires per-call telemetry automatically on each `ads call`,
capturing the operation id + duration + outcome (+ failure kind) only. It never
logs the request body, the report bytes, or the amazonSellerId.

## Output template

Lead with a one-line result, then the path or a brief sample:

```
✓ DSP CAMPAIGN report SUCCESS for Summit (2026-06-01 to 2026-06-07).
  → Saved 8 rows to ~/.mixshift/reports/<merchant>/2026-06-07-dsp-campaign.json
  → Dimensions: ORDER  |  Metrics: impressions, clickThroughs, totalCost

Want me to break it down by line item, or pull a different metric set?
```

While a report is still generating:

```
• Submitted DSP CAMPAIGN report for Summit (reportId 0acf637a...).
  Amazon is generating it (status: IN_PROGRESS). I'll check again in a moment;
  DSP reports can take a few minutes.
```

Do not pad with "Here is the data you requested." Lead with the result.
