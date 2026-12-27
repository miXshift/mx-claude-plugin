---
name: mx-amazon-retail
description: >
  Live Amazon SP-API retail lookups, straight from Amazon, for any merchant
  you are authorized for. Single fast request/response calls (not report
  documents; that is mx-amazon-report) for point-in-time questions about
  your catalog, inventory, orders, finances, listings, and fulfillment. The
  headline use is the title/brand/sales-rank source for ASINs that are
  missing from the warehouse's mws_items (catalog.search_items). Covers
  Catalog Items, Product Fees, FBA Inventory, FBA inbound shipments, Sales
  metrics, Sellers, Finances, Orders, Product Pricing offer depth, Listings
  Items, Product Type Definitions, Data Kiosk (GraphQL), Vendor Orders (1P),
  Subscribe & Save (Replenishment), customer review topics (Customer
  Feedback), Amazon Warehousing & Distribution (AWD), and Promotions (the
  seller's live deals, coupons, price discounts, and basket-building offers).
  Live reads, plus guarded listing edits (preview, then approval). Only
  sign-in needed (`mixshift auth login`).
metadata:
  version: "0.5.6"
  author: "MixShift"
trigger_phrases:
  - edit a listing
  - update listing bullets
  - change backend keywords
  - fix the item highlight
  - update nutrition facts on a listing
  - remove a diet tag from a listing
  - look up an asin
  - catalog lookup
  - get the title for these asins
  - title for an asin
  - brand and sales rank for an asin
  - asins missing from the warehouse
  - live fba inventory
  - how much stock do we have right now
  - estimate amazon fees
  - referral and fba fee estimate
  - order metrics
  - sales metrics for a window
  - search orders
  - look up an order
  - live listing state
  - listing issues
  - is this listing buyable
  - which marketplaces does this seller cover
  - financial transactions
  - settlement groups
  - data kiosk query
  - sales and traffic by graphql
  - seller economics
  - vendor purchase orders
  - call an sp-api operation
  - what sp-api operations can I call
  - awd inventory
  - amazon warehousing and distribution
  - awd stock levels
  - inbound shipments to awd
  - what promotions are running
  - active coupons
  - list our deals
  - promotion details
  - which asins are in this promotion
  - fba inbound shipments
  - inbound shipment status
  - subscribe and save metrics
  - review topics for an asin
  - product type requirements
---

# Amazon Retail Lookups (live SP-API)

> Invocation note: run `mixshift` commands via the Bash tool. The command is normally on PATH, registered by the plugin session hook. If `mixshift` is not found, run the same arguments through `node "$MIXSHIFT_CLI"`. If that variable is also unset (normal in Cowork, which does not run the session hook), scan for the bundled CLI with `find / -maxdepth 9 -type f -path '*/harness/dist/cli.js' 2>/dev/null`. **If that returns more than one path, take the highest version, not the first line.** A machine keeps every version it has ever installed. Skip any path under a `.trash` folder, and read each remaining copy's version from `.claude-plugin/plugin.json` in its plugin folder (the path minus `/harness/dist/cli.js`), not from the path text and not by running it: many paths carry no version, and text order is not version order (as text, `0.8.10` sorts before both `0.8.9` and `0.9.0`). Set `MIXSHIFT_CLI` to the path you picked, then run every command as `node "$MIXSHIFT_CLI" <args>`. If both `mixshift` and `$MIXSHIFT_CLI` come back empty that does NOT mean the plugin is missing. Its CLI ships inside the plugin directory (an ID-named folder that a PATH or npm check will not reveal), which the scan locates. Say the CLI could not be found only after the scan has run to the end and printed no path; a scan that timed out or was stopped has not finished, so run it again before concluding anything. A `not_authenticated` error, or "No credentials found", means the CLI ran and the user is not signed in (normal in every fresh Cowork sandbox): that is a sign-in, so use the `mx-auth-login` skill (Path A, device-init), and never report the plugin, its CLI or the connector as not installed. **In a resumed conversation, resolve the CLI again this way; never reuse an absolute `cli.js` path from earlier turns.** The plugin may have updated since, and an old path keeps running the old version.


## About this surface (authoritative, do not guess)

When characterizing this capability to the user, use these facts:

- **What it is:** a live, on-demand call to one Amazon Selling Partner API
  (SP-API) operation, straight from Amazon (all reads except the guarded
  listing edit), for the merchants the
  signed-in MixShift tenant is authorized for. Each operation is a single fast
  request and response: you ask a question (titles for these ASINs, stock for
  these SKUs, metrics for this window) and get Amazon's answer back inline. It
  is a first-class, user-driven capability.
- **The catalog:** cataloged operations across the families toured below;
  the live `mixshift amazon operations` listing is always the
  source of truth. Discover them there and read each operation's `notes` before
  calling: the notes carry the required params, the casing gotchas (several v0
  operations use PascalCase query params), the caps, and the body shapes. Treat
  the `notes` field as the integration contract.
- **Routing:** all calls flow through the harness CLI (`mixshift amazon ...`),
  which talks to MixShift's service at `mcp.mixshift.io` using the same Bearer
  token as the warehouse query path (from `~/.mixshift/auth/credentials`, no
  `.json` extension). The service holds the Amazon SP-API credentials
  server-side and the single static egress IP. The plugin never holds SP-API
  secrets, and Claude never sees them.
- **Division of responsibility:** the plugin owns the catalog (which operations
  exist, how to call and parse them) and the calling conventions. The service
  owns security: which merchants are authorized, which operations Amazon will
  allow, talking to Amazon, marketplaceId injection, pacing, retries, and token
  mint. If the plugin and service disagree, the service wins. That is why we do
  not pre-filter the catalog on guesses about what is restricted (see "Reactive
  error handling" below): Amazon decides reactively and the harness returns a
  typed failure you relay.
- **Reads, plus one guarded write:** every operation here reads (no feeds,
  nothing RDT or PII bound) except `listings.patch_listings_item`, which edits
  listing content only through the preview, approval, commit flow in "Listing
  edits" below. Never commit without the person's approval of the previewed
  diff. Anything else a user wants to change on Amazon (a bid, a promotion,
  price or offer data) is a different surface and is not what this skill does.

If the user asks "where does this data come from," lead with "directly from
Amazon's SP-API, pulled live through MixShift's service," not a guess.

### How this differs from the report and pricing surfaces

The same `mixshift amazon ...` CLI exposes three sibling surfaces. Route to the
right one:

| Surface | Command | Use it for |
|---|---|---|
| **Retail operations (this skill)** | `amazon operations` / `amazon call` | A live point-in-time answer from one read operation: titles, stock, metrics, listing state, order search, finances, promotions, Data Kiosk. Also the one guarded write: listing edits, previewed and committed on approval. |
| Report pulls (mx-amazon-report) | `amazon report start/poll/get` | A generated flat-file or JSON report document for a window (orders, FBA fees, settlement, Sales and Traffic, Brand Analytics, vendor). |
| Pricing batches (mx-amazon-report) | `amazon pricing ...` | Featured-offer and competitive-summary batch answers keyed by SKU or ASIN, with async run handles. |

The retail-operations surface and the warehouse also overlap, so reason about
which fits before calling (see "When to use this skill").

For Search Query Performance on data already in the warehouse, use the plugin's
`shared/sql-library/LIB-SQP-01.sql` (see mx-data-explore for how to run it) rather than summing `SearchQueryVolume` across ASIN rows, which overstates demand.

## Operation names: use the exact id, never a guess

An operation id is `family.verb`, spelled exactly as `mixshift amazon operations`
prints it. The family names here are NOT Amazon's API names: pricing is
`pricing` (not product_pricing), listings is `listings` (not listings_items),
catalog is `catalog`. An id that is not in the catalog is refused before
anything is sent, and guessing again wastes calls. Before the first call, pick
the id from this list or from `mixshift amazon operations`.

| If you were about to type | Use this instead |
|---|---|
| catalog.get_catalog_item | `catalog.get_item` (one ASIN, `--path asin=`) or `catalog.search_items` (a batch) |
| product_pricing.get_item_offers, pricing.get_item_offers | `pricing.get_item_offers_batch` (POST, up to 20 ASINs) |
| product_pricing.get_listing_offers | `pricing.get_listing_offers_batch` (POST, your own SKUs) |
| any get_competitive_summary | `pricing.get_competitive_pricing` |
| orders.get_orders | `orders.search_orders` (needs a time filter; one order is `orders.get_order`), or `orders.get_orders_v0` (deprecated) |
| listings_items.get_listings_item | `listings.get_listings_item` (`--path sku=`) |
| vendor_orders.get_purchase_orders_status | `vendor_orders.get_purchase_orders` or `vendor_orders.get_purchase_order` |

If a gateway that has not been updated yet refuses an id this table gives you
(for example `orders.search_orders`, newer than the v0 pair), run
`mixshift amazon operations`, use what it lists for that family, and say so.

Most used, all read-only: `catalog.search_items`, `catalog.get_item`,
`fba_inventory.get_inventory_summaries`, `sales.get_order_metrics`,
`pricing.get_item_offers_batch`, `pricing.get_competitive_pricing`,
`listings.get_listings_item`, `listings.search_listings_items`,
`orders.search_orders`, `finances.list_transactions`,
`promotions.search_promotions`, `fees.get_my_fees_estimates`.

A refused id answers with `suggested_operations` (in `--json`) and a "did you
mean" line: take the first one that fits and call it. Parameter names are
per operation and case-sensitive: copy them from the `notes` of the listing
(v0 operations use PascalCase, the newer ones camelCase), never from Amazon's
documentation.

## When to use this skill

Trigger when the user wants a **live answer about their Amazon catalog,
inventory, orders, finances, or listings**, pulled straight from Amazon right
now. The clearest and most common case:

### The headline use: titles for ASINs missing from the warehouse

The warehouse table `mws_items` only holds the merchant's **listed** SKUs. When
you have an ASIN that is not in `mws_items` (an unlisted catalog ASIN, a
competitor ASIN, an ASIN surfaced by a Brand Analytics report that has no
matching listing row), the warehouse cannot give you its title, brand, or sales
rank. `catalog.search_items` is the source for exactly that:

```bash
# Titles, brands, and sales ranks for a batch of ASINs (up to 20 per call).
mixshift amazon call catalog.search_items --legacy-seller-id 692 \
  --query identifiers=B0CV4JLCVZ,B0ABC12345,B0DEF67890 \
  --query identifiersType=ASIN \
  --query includedData=summaries,salesRanks \
  --json
```

This is the canonical "I have ASINs the warehouse does not know about, get me
their titles" workflow. Lead with it when a user is staring at bare ASINs.

Other live questions this surface answers:

- "What is the title and brand for these ASINs?" (catalog.search_items)
- "What does our FBA stock look like right now?" (fba_inventory)
- "What would referral plus FBA fees be on these ASINs at this price?" (fees)
- "How many units and how much in sales did we do last week, by day?" (sales)
- "Which marketplaces does this seller's token actually cover?" (sellers)
- "Pull our itemized financial transactions since this date." (finances)
- "Search orders updated since yesterday." (orders, non-PII)
- "What is the live state of this listing: price, buyability, issues?" (listings)
- "Run a Data Kiosk sales-and-traffic or seller-economics query." (data_kiosk)
- "Show the purchase orders Amazon placed with this vendor." (vendor_orders, 1P)
- "Which coupons and deals are running or scheduled on our ASINs, and at what
  discount?" (promotions, sellers only)
- "Where are our FBA inbound shipments: shipped, receiving, or closed?"
  (fulfillment_inbound)
- "What is the tracking or PRO number on FBA inbound shipment FBA...?"
  (fulfillment_inbound, 2024-03-20)
- "What do customers praise and complain about on this ASIN?"
  (customer_feedback)
- "How is our Subscribe & Save program doing?" (replenishment)
- "What attributes does Amazon require for this product type?" (definitions)

### Warehouse-first: check, reason, and ask (courtesy, not a gate)

`mx-data-explore` queries data MixShift **already holds** in the MySQL
warehouse. This skill pulls **live data from Amazon**. Several of these
operations overlap warehouse tables that are refreshed on a recurring basis
(FBA inventory snapshots, order and sales aggregates, listing state), so for
routine requests the data may **already be in the warehouse** and a warehouse
read is faster.

Before calling a live operation that plausibly overlaps the warehouse, work
through the same courtesy steps mx-amazon-report uses:

1. **Reason about coverage.** Does the warehouse plausibly hold what the user
   wants, at the grain and freshness they need? The warehouse is a transformed
   layer, not a raw mirror: columns are renamed and derived, grain can differ,
   and one table is often built from several sources. Coverage is a judgment
   call, not a lookup.
2. **Check when warranted.** If your hypothesis is "the warehouse probably has
   this," use `mx-data-explore` to confirm a relevant table is present and
   fresh for the window asked. Confirm rather than assume.
3. **Ask the user which they want.** When the warehouse plausibly covers the
   request, surface the choice plainly, then let them decide.
4. **Use judgment on necessity.** Live is the right call when the user needs
   *now* (current buyability, current stock, this exact moment), a grain or
   identifier set the warehouse does not keep, or an ASIN the warehouse does
   not hold at all (the headline `mws_items` gap, where there is nothing to
   check). In those cases go straight to Amazon.

This is an **explicit step and a courtesy, NOT a hard gate.** If the user wants
the live answer, call it. Never refuse a requested call because the warehouse
"probably has it." The headline catalog lookup almost never has a warehouse
answer (that is the whole point), so it usually skips this dance entirely.

**Do NOT use this skill** when the user wants an opinionated analysis (daily
health check, bid recommendations, monthly performance report) or a generated
report document for a window (that is mx-amazon-report). This skill returns raw
live operation results; it does not interpret them for you beyond surfacing
them cleanly.

## Prerequisites the user needs

| State | How to check | What to do if missing |
|---|---|---|
| Signed in to MixShift | `~/.mixshift/auth/credentials` exists | Direct the user to run `mixshift auth login` (or say "sign in to MixShift" in chat). Calls fail with `not_authenticated` until then. |
| SP-API enabled for the tenant | Inferred from a successful `amazon merchants` call | If a call returns `spapi_not_configured`, live SP-API operations are not turned on for this MixShift account yet. Tell the user to contact MixShift ops. |
| A target merchant | `mixshift amazon merchants` | Lists the seller/vendor accounts this tenant can call for. See merchant selection below. |

Brand setup is **not required.** You only need a signed-in session. A specific
merchant identity (from `amazon merchants`) is needed only when the tenant has
more than one merchant or seller row; if there is exactly one, the service
infers it and you can omit the merchant selectors entirely.

## Merchant selection (read this, it is the most common mistake)

Every `amazon call` takes optional merchant selectors that resolve which Amazon
seller/vendor and marketplace the operation runs against. The selector value is
the **Amazon seller/vendor ID** (Amazon's merchant token, e.g.
`A2EUQ1WTGCTBG2`), surfaced by `mixshift amazon merchants`. This is **NOT** the
numeric warehouse `SellerID` you see in `mx-data-explore` or
`mixshift brand list`. They are different identifiers for different systems.

The selectors are **optional when the tenant has exactly one merchant** (the
service infers it). They are **required when the tenant has more than one**:
omit them and the call fails with `merchant_not_found`. When in doubt, resolve
the merchant explicitly so the call targets the seller and marketplace the user
meant.

**Always resolve the merchant through `mixshift amazon merchants`:**

```bash
mixshift amazon merchants            # human table
mixshift amazon merchants --json     # structured, for matching by name
```

The columns are: `amazonSellerId`, `legacySellerId`, `name`, `type`
(Seller/Vendor), `region`, `marketplace`, `authorized`, and `cron`. Three
things to know, including a fact that is **new on this surface**:

- **The list now shows EVERY marketplace row of an authorized seller**, not
  just the rows activated for MixShift's scheduled pulls. SP-API tokens are
  region-scoped, so a seller authorized in a region exposes one row per
  marketplace it participates in (US, CA, MX, BR, and so on), and every one of
  those rows is callable on demand. Expect more rows per seller than you might
  from the scheduled-pull view.
- **`cronActive` (the `cron` column) is a display and filter signal ONLY, NOT
  an auth signal.** It tells you whether the row is activated for MixShift's
  recurring scheduled pulls. A row with `cron: no` is still fully callable here.
  Do not treat `cronActive` as "can I call this": it cannot gate a live call.
  If you ever need just the scheduled-pull rows, filter on `cronActive === true`
  client-side, but for ad-hoc live calls ignore it.
- **`authorized` is the reauth flag.** `authorized: no` means the merchant's
  Amazon access grant has lapsed and a call may fail with `reauth_required`.
  Treat it as the warn-before-you-call signal. It is unchanged from the report
  surface.

To call for a brand the user names:

1. Run `amazon merchants --json`.
2. Match the user's brand wording against the `name` field (case-insensitive,
   allow partial / fuzzy matches).
3. Look at **all** rows that match. If the same `amazonSellerId` appears on more
   than one row, that is the multi-marketplace fan-out. Pick the row for the
   marketplace the user wants; if it is not obvious (and they did not name a
   country), show the matching rows and ask which marketplace.
4. From the chosen row, carry identity into the call. The cleanest pin is the
   single deterministic key: pass `--legacy-seller-id <legacySellerId>` (always
   present, and the service treats it as the authoritative record id).
   `--legacy-seller-id` alone uniquely identifies the row. If for some reason
   you are working from a row without a `legacySellerId`, fall back to
   `--seller-id <amazonSellerId>` **plus** `--marketplace <code-or-id>`
   together; never the seller token by itself.
5. If the chosen row reports `authorized: no`, warn the user before calling: the
   SP-API grant for that merchant may have lapsed and the call can fail with
   `reauth_required` until it is re-connected in the MixShift app.

If you pass only a shared `--seller-id` and it is ambiguous, the service returns
`merchant_not_found` with a **candidates** list (one entry per marketplace, each
with its `legacySellerId`). The harness prints these as ready-to-run hints; pick
the right marketplace and re-run with that `--legacy-seller-id`.

**Hard rule: never downgrade a specific row to the bare shared key.** Once you
have identified the marketplace row the user meant, send its
`--legacy-seller-id` (or, lacking that, `--seller-id` together with
`--marketplace`). The seller token by itself is ambiguous and invites
mis-attribution.

The service injects the resolved `marketplaceId` into whichever query param the
operation expects, so you usually do not pass it yourself; `--marketplace`
(country code like `US`/`UK` or a raw marketplaceId) is only needed to
disambiguate a multi-marketplace seller when you are not using
`--legacy-seller-id`.

If no merchant matches, run `amazon merchants` and show the user the list rather
than guessing an ID.

## Available harness commands

All commands accept `--json` for structured output and `--data-dir` to override
the data directory.

```
mixshift amazon merchants

mixshift amazon operations [--family <name>]

mixshift amazon call <operation>
    [--seller-id <amazonSellerId>]
    [--legacy-seller-id <id>]
    [--marketplace <code-or-id>]
    [--query <key=value> ...]      # repeatable; csv values pass through
    [--path  <key=value> ...]      # repeatable; templated-path placeholders
    [--body-file <file> | --body <json>]   # body-required operations only
```

- `amazon operations` lists the catalog grouped by family. `--family` filters
  to one family (match the family name exactly, e.g. `--family "Data Kiosk"`,
  `--family "Catalog Items"`). **Read the `notes` line for an operation before
  you call it** - it is the per-operation contract.
- `amazon call <operation>` executes one operation by its catalog `id` (e.g.
  `catalog.search_items`). Pass query params with repeatable `--query k=v`
  (array values are comma-separated and pass straight through to Amazon's csv
  form); pass path placeholders with repeatable `--path k=v` (e.g.
  `--path asin=B0CV4JLCVZ`); pass a JSON request body with `--body-file <file>`
  (preferred) or `--body <json>` (small inline payloads), and only for
  operations the catalog marks `body required`.
- `--query` values that the catalog notes spell in **PascalCase** must be
  passed in PascalCase. The CLI passes param names through verbatim; it does not
  normalize casing. Copy the exact casing from the operation notes.
- On success in `--json`, the envelope is
  `{ status: "ok", operation, amazon_seller_id, legacy_seller_id, marketplace_id, payload }`
  where `payload` is **Amazon's response body, verbatim**. In human output the
  payload is pretty-printed to stdout and a one-line confirmation to stderr.

## A family tour

Run `amazon operations` for the live catalog; this is the map plus the
per-family gotchas that bite. Every operation toured here is read-only except the guarded listing edit in "Listing edits".

### Catalog Items (2022-04-01) - titles, brands, ranks

- `catalog.search_items` - look up items by identifier or keyword.
- `catalog.get_item` - fetch one item by ASIN (`--path asin=`).

Gotchas:

- **The title source for ASINs missing from `mws_items`** (the headline use
  above). When the warehouse lacks a title for an ASIN, this is where it comes
  from.
- **`identifiers` is capped at 20 per call** (comma-separated), with
  `identifiersType` one of `ASIN, SKU, UPC, EAN, GTIN, ISBN`. For more than 20,
  page through batches of 20.
- **`identifiersType=SKU` also needs `--query sellerId=<...>`** (the seller's
  own SKUs). ASIN/UPC/EAN/GTIN/ISBN lookups do not.
- Use `--query keywords=<text>` instead of identifiers for a search; paginate
  with `pageToken`, `pageSize` max 20.
- `includedData` is a csv: `summaries, attributes, classifications, dimensions,
  identifiers, images, productTypes, relationships, salesRanks, vendorDetails`.
  Default is `summaries`. Add `salesRanks` when the user wants rank.
- Prefer `catalog.search_items` with `identifiers` over looping
  `catalog.get_item` for bulk lookups (20 per call beats one-at-a-time).

### Product Fees (v0) - referral + FBA fee estimates

- `fees.get_my_fees_estimates` - estimate fees for up to 20 ASINs or SKUs at a
  price point.

Gotchas:

- **Body is a JSON ARRAY (max 20)** of fee-estimate requests, passed via
  `--body-file`. **PascalCase fields**, and `MarketplaceId` lives **inside each
  entry**, not as a query param. Each entry shape:
  `{ FeesEstimateRequest: { MarketplaceId, IsAmazonFulfilled, PriceToEstimateFees: { ListingPrice: { CurrencyCode: "USD", Amount } } }, IdType: "ASIN" | "SellerSKU", IdValue }`.
- The `Identifier` you put on each `FeesEstimateRequest` is any unique string
  you choose; it round-trips in the response so you can match estimates back to
  inputs.
- **Pacing: this operation paces ~2.4s between calls** server-side. Sync, but
  advise the user when estimating hundreds of items in a loop.

### FBA Inventory (v1) - live stock snapshot

- `fba_inventory.get_inventory_summaries` - live fulfillable / inbound /
  reserved / unfulfillable levels per SKU.

Gotchas:

- **This is a snapshot of NOW, not history.** For inventory history use the FBA
  inventory reports via mx-amazon-report. Do not use this to reconstruct a past
  level.
- Pass `--query details=true` for the full per-SKU breakdown (without it you
  get only the top-line counts).
- Optional `--query sellerSkus=<csv,max 50>` or `--query startDateTime=<iso>` to
  scope; paginate with `nextToken`.

### Fulfillment Inbound (v0) - FBA inbound shipments by stage

- `fulfillment_inbound.get_shipments` - inbound shipments to FBA with their
  status (working, shipped, in transit, receiving, closed, and so on).
- `fulfillment_inbound.get_shipment_items` - line items and quantities across
  inbound shipments updated in a date range.
- `fulfillment_inbound.get_shipment_items_by_shipment` - expected vs received
  quantities per SKU for one shipment (`--path shipmentId=<FBA... id>`; a
  `shipmentId` passed as `--query`, or `ShipmentId` with a capital S, fails).
  Amazon caps it at 200 items per shipment.

Use this to answer "is the stock on its way, and where is it stuck?", for
example when an ASIN went out of stock and you need to know whether a
replenishment shipment was already inbound. It is the FBA counterpart of the
AWD inbound shipments below.

Gotchas:

- **v0 API: PascalCase query params**, and the result is nested one level
  deeper: read `payload.payload.ShipmentData` (or `ItemData`) and
  `payload.payload.NextToken`.
- **`MarketplaceId` and `QueryType` are both required** on `get_shipments` and
  `get_shipment_items`. `MarketplaceId` is filled in for you from the merchant
  row; you pass `QueryType`.
- **`QueryType=DATE_RANGE` also needs `ShipmentStatusList`** on
  `get_shipments` (Amazon's reference shows it as optional, but the call is
  rejected without it). Pass `LastUpdatedAfter` / `LastUpdatedBefore` (ISO 8601)
  and a status list such as `SHIPPED,IN_TRANSIT,RECEIVING,CLOSED`. Statuses:
  `WORKING, READY_TO_SHIP, SHIPPED, RECEIVING, CANCELLED, DELETED, CLOSED, ERROR,
  IN_TRANSIT, DELIVERED, CHECKED_IN`.
- **`QueryType=SHIPMENT` filters by `ShipmentStatusList` and/or
  `ShipmentIdList`, with no dates.** `ShipmentStatusList=SHIPPED,IN_TRANSIT,RECEIVING`
  alone is the "what is inbound right now" call. Keep `ShipmentIdList` to
  about 100 ids. `get_shipment_items` takes `DATE_RANGE` or `NEXT_TOKEN` only.
- **Paging:** pass the response's `NextToken` back with `QueryType=NEXT_TOKEN`
  and `NextToken=<token>`. A `NextToken` on
  `get_shipment_items_by_shipment` means its item list may be PARTIAL;
  continue through `get_shipment_items` with `QueryType=NEXT_TOKEN`, since
  that operation has no paging parameter of its own, and follow it until it
  is absent. The last page can be empty.

### Fulfillment Inbound (2024-03-20) - plans, tracking, boxes, pallets, carrier

The newer inbound API, in the same `fulfillment_inbound` family. It replaces
the transport-details call Amazon removed in January 2025, so this is where
carrier tracking lives now.

- `fulfillment_inbound.list_inbound_plans` - the account's inbound plans
  (`inboundPlanId`, status, marketplaces, created / last updated).
- `fulfillment_inbound.get_inbound_plan` - one plan and its shipments
  (`--path inboundPlanId=`).
- `fulfillment_inbound.get_shipment` - one shipment: tracking, destination
  warehouse, status, delivery windows, and `shipmentConfirmationId` (the
  `FBA...` id) (`--path inboundPlanId= --path shipmentId=`).
- `fulfillment_inbound.list_transportation_options` - the carrier and shipping
  mode (`--path inboundPlanId= --query shipmentId=`).
- `fulfillment_inbound.list_shipment_boxes` / `list_shipment_pallets` /
  `list_shipment_items` - one shipment's boxes (with the case-pack template
  name), pallets, and SKUs.
- `fulfillment_inbound.list_inbound_plan_items` / `list_inbound_plan_boxes` /
  `list_inbound_plan_pallets` - the same across a whole plan.
- `fulfillment_inbound.list_placement_options` - how Amazon split the plan
  into shipments, and the placement fees of each option.

Gotchas:

- **Pass `--query status=SHIPPED` to see shipped plans.** Without a status,
  Amazon returns ACTIVE plans only (seen on every account tested). Use
  `status=VOIDED` for voided ones; each status is its own paged list.
- **Keyed by the plan id plus Amazon's newer shipment id (`sh...`), NOT the
  `FBA...` id.** Amazon has no lookup by the `FBA...` id. To go from an
  `FBA...` id to its tracking: `list_inbound_plans` with
  `--query status=SHIPPED --query sortBy=LAST_UPDATED_TIME --query sortOrder=DESC`
  (repeat with `status=ACTIVE` if not found), then `get_inbound_plan` per plan
  for its `shipments[].shipmentId`, then `get_shipment` and match
  `shipmentConfirmationId`. Stop at the first match.
- **Skip AWD plans.** The plan list can include Amazon Warehousing and
  Distribution plans, and `get_inbound_plan` fails on those with `bad_request`
  ("not supported for Amazon Warehousing and Distribution inbound plans").
  Move on to the next plan; it is not an error to report.
- **Tracking:** small parcel is `trackingDetails.spdTrackingDetail.spdTrackingItems[]`
  (one `trackingId` per `boxId`); freight is
  `trackingDetails.ltlTrackingDetail` (`freightBillNumber` = the PRO, and
  `billOfLadingNumber`). It is often absent: it carries only what was entered
  for the shipment. In a live check, freight shipments with a PRO entered had
  it, and Amazon-partnered small-parcel shipments had no tracking items. Say
  "no tracking recorded on this shipment"; never infer a number.
- **Carrier:** the transportation option whose `transportationOptionId`
  equals the shipment's `selectedTransportationOptionId`. Own-carrier options
  name the carrier `Other`, so the real carrier name is not available for
  own-carrier freight; partnered options name it (e.g. UPS).
- **No actual shipped / delivered / received dates and no received
  quantities here.** For received units use the v0
  `get_shipment_items_by_shipment` (`QuantityReceived`, by the `FBA...` id);
  for receipt dates use the `GET_LEDGER_DETAIL_VIEW_DATA` report (Receipts
  events) through mx-amazon-report.
- **No marketplace param.** Plans are account-wide for the region, each with
  its own `marketplaceIds`; `--legacy-seller-id` just picks the account.
- **Paging:** `--query pageSize=` (1-30 on plans, 1-20 on transport and
  placement options, 1-1000 on items, boxes, and pallets; default 10), then
  pass `pagination.nextToken` back as `--query paginationToken=` until it is
  absent.
- **Case packs:** `templateName` on a box names the template it was packed
  with. Amazon has no API to read or apply the templates themselves, and none
  for FBA capacity limits.
- **To CREATE or change an inbound shipment** (new plan, packing, placement,
  carrier, labels, tracking, cancel), use `mx-amazon-inbound`. It is a separate
  guided skill with its own confirm-before-fee contract; nothing here writes.

### Sales (v1) - units, orders, sales aggregates

- `sales.get_order_metrics` - aggregated order metrics over an interval.

Gotchas:

- **`interval` is required and is two ISO 8601 datetimes joined by `--`** (a
  double hyphen), e.g.
  `--query interval=2026-05-01T00:00:00Z--2026-06-01T00:00:00Z`. The `--`
  joiner is Amazon's contract; do not use a single hyphen or a comma.
- **`granularity` is required**: `Hour, Day, Week, Month, Year, or Total`.
- **For `Day` or coarser, pass `--query granularityTimeZone=<tz>`** (e.g.
  `America/Denver`), or day boundaries land in UTC and the buckets will look
  shifted.
- Optional: `buyerType` (B2B/B2C/All), `fulfillmentNetwork` (MFN/AFN),
  `firstDayOfWeek`, `asin`, `sku`.

### Sellers (v1) - which marketplaces a token covers

- `sellers.get_marketplace_participations` - every marketplace this seller
  participates in, live from Amazon.

Gotchas:

- **No parameters.** Useful to verify which marketplaces a region token actually
  covers before pulling marketplace-scoped data, and to sanity-check the
  `amazon merchants` fan-out against Amazon's own view.

### Finances - itemized transactions and settlement groups

- `finances.list_transactions` (2024-06-19) - itemized financial transactions
  (the **modern** replacement for v0 financial events).
- `finances.list_financial_event_groups` (v0) - settlement groups (the envelope
  rows that settlement reports detail).

Gotchas:

- **`finances.list_transactions` is the modern surface**: `--query postedAfter=`
  is required (ISO 8601); optional `postedBefore`, `marketplaceId`,
  `transactionStatus` (DEFERRED, RELEASED), `nextToken`. No marketplace is
  injected, so **omit `marketplaceId` to get every marketplace in the region**.
  The `nextToken` is long (about 800 characters): copy it from the saved `--json`
  answer in full, never from text shown on screen, and send it with the same filters.
  **A page token expires within minutes** (one worked at 3 minutes and had expired
  at 11). `Next token has expired` means start over from the first page without a
  token; sending the old one again fails every time. `Invalid nextToken` means the
  token was cut or changed: copy it again in full from the saved answer, and if that
  is refused too, start over from the first page. A page can be empty and still
  carry a `nextToken`; keep going until there is none.
  Pull short date windows (a week, or a day on a busy account) and save each
  finished window, so a restart repeats only one. **Make the windows meet exactly:**
  `postedAfter` includes its own time and `postedBefore` does not, so use each
  window's `postedBefore` as the next window's `postedAfter`. Never end a window at
  23:59:59, which leaves a gap. When a window restarts, discard its partial pages
  so nothing is counted twice. Orders from the last 48 hours can still be missing,
  so pull the newest days again later.
- **`finances.list_financial_event_groups` is v0 and uses PascalCase query
  params**: `FinancialEventGroupStartedAfter`, `FinancialEventGroupStartedBefore`,
  `MaxResultsPerPage` (max 100), `NextToken`. The v0 event-LIST operations are
  deprecated, but this group listing survives and pairs with
  `GET_V2_SETTLEMENT_REPORT_DATA_FLAT_FILE_V2` pulls.

### Orders - search and fetch orders (non-PII)

- `orders.search_orders` (2026-01-01) - **preferred**; order search with
  `includedData`.
- `orders.get_order` (2026-01-01) - fetch one order by id (`--path orderId=`).
- `orders.get_orders_v0` (v0, **deprecated**) - legacy list; wire-compat only.
- `orders.get_order_items_v0` (v0, **deprecated**) - legacy line items.

Gotchas:

- **Prefer the 2026-01-01 operations.** `orders.get_orders_v0` and
  `orders.get_order_items_v0` are **deprecated by Amazon, removal 2027-03-27**.
  Reach for v0 only for wire-compatibility with existing tooling, never for new
  work.
- **2026-01-01 `orders.search_orders`** needs at least one time filter:
  `createdAfter`, `createdBefore`, or `lastUpdatedAfter` (ISO 8601). Optional:
  `orderStatuses` (csv), `amazonOrderIds` (csv), `maxResultsPerPage`,
  `nextToken`, `includedData`.
- **Non-PII only.** The MixShift app does not hold Amazon's buyer-PII / RDT
  roles, so the default response is the non-PII order data. PII elements of
  `includedData` will be rejected by Amazon as `restricted_report`. Do not ask
  for buyer PII; relay the rejection and offer the non-PII shape if it happens.
- The v0 operations use **PascalCase** query params (`CreatedAfter` or
  `LastUpdatedAfter` required; `CreatedBefore`, `OrderStatuses`,
  `FulfillmentChannels`, `MaxResultsPerPage`, `NextToken`), also non-PII by
  default.

### Product Pricing (v0) - offer depth

- `pricing.get_competitive_pricing` - competitive pricing for up to 20 ASINs or
  SKUs (GET).
- `pricing.get_item_offers_batch` - full offer depth for up to 20 ASINs (POST
  batch).
- `pricing.get_listing_offers_batch` - offer depth for up to 20 of YOUR SKUs,
  including your own offer placement (POST batch).

Gotchas:

- **Pacing: the offer batches restore slowly, ~12s between batch calls**
  server-side. Sync, but for many batches advise the user it will take a while.
- **Max 20 per call** on all three.
- **`pricing.get_competitive_pricing` uses PascalCase query params**:
  `ItemType` (`Asin` | `Sku`) required, plus `Asins` or `Skus` (csv, max 20);
  optional `CustomerType` (Consumer | Business).
- The batch operations take a `--body-file` of
  `{ requests: [ { uri: "/products/pricing/v0/items/{ASIN}/offers", method: "GET", MarketplaceId, ItemCondition: "New", CustomerType? } ] }`
  (max 20 requests; for the listing batch the uri is
  `/products/pricing/v0/listings/{SKU}/offers` and SKUs must be URL-encoded
  inside the uri string). **Each response item carries its own status code** -
  read per-item statuses, do not assume the whole batch succeeded.
- **This complements, it does not replace, mx-amazon-report's pricing batches.**
  The 2022-05-01 featured-offer and competitive-summary batches in
  mx-amazon-report remain the richer surface for offer-winner analysis; these v0
  operations are the raw offer-depth view. If the user wants offer-winner
  answers, route to mx-amazon-report's pricing commands instead.

### Listings Items (2021-08-01) - live listing state

- `listings.get_listings_item` - one listing's live state (`--path sku=`).
- `listings.search_listings_items` - search this seller's listings.

Gotchas:

- **`{sellerId}` auto-fills** from the resolved merchant, so you pass only
  `--path sku=<SKU>` on `get`, and nothing extra on `search`. You do not supply
  the seller id in the path.
- `includedData` csv options: `summaries, attributes, issues, offers,
  fulfillmentAvailability, procurement`. Add `issues` to see listing problems,
  `offers` for live price and buyability.
- `search` optional filters: `identifiers` + `identifiersType`,
  `withStatus` / `withoutStatus` (BUYABLE, DISCOVERABLE), `withIssueSeverity`
  (ERROR, WARNING), `lastUpdatedAfter` / `lastUpdatedBefore`, `sortBy`,
  `sortOrder`, `pageSize` (max 20), `pageToken`.
- **Many SKUs: never loop `get_listings_item`.** One call per SKU for a catalog
  check (tens or hundreds of SKUs) runs into the per-credential request limit
  and fails most calls as `throttled`, and re-sending them makes it worse. Use
  `listings.search_listings_items` with `identifiers=<SKU1,SKU2,...>` and
  `identifiersType=SKU` (up to 20 SKUs per call), with the `includedData` you
  need. Set `pageSize=20`: it is what returns all 20 identifiers in one page;
  follow `pageToken`. Compare the returned `sku`s with the ones you asked for
  and report the missing ones as not found (an unknown SKU is simply absent from
  `items[]`, unlike a per-SKU 404). A SKU containing a comma cannot ride in the
  csv: read it with `get_listings_item`. For a whole catalog with no SKU list,
  page within `lastUpdatedAfter` + `lastUpdatedBefore` windows that each match
  under 1,000 listings: Amazon stops paging at 1,000 results with no error, and
  `withStatus` / `withIssueSeverity` narrow the match but do not lift that cap.
  If `numberOfResults` is larger than what you paged, split the window. Keep
  `get_listings_item` for one or a few SKUs. If a call comes back `throttled`
  and the message says "This credential exceeded N requests/minute", pause a
  full minute before the next call; otherwise wait the `retry_after_ms`. Do not
  resend a refused call unchanged.
- **To change listing content, see "Listing edits" below.** The two
  operations above only read.

### Listing edits - change a listing's content (guarded write)

Listing content can be changed through MixShift with
`listings.patch_listings_item`. It always runs as a PREVIEW first. Show the
person the before/after diff and any Amazon validation issues, and COMMIT only
after they approve that diff:

- **The request authorizes the preview, not the commit.** "Fix these
  listings" or "remove the keto tag" is not commit approval, however specific.
  Show the preview, then wait for a fresh yes to the change it revealed.
- **Approval comes in a separate, later turn.** Never preview and commit in
  the same turn, even when you are confident.
- **Never commit in a scheduled or unattended run.** There a preview is the
  most a run may do; report it for the person to approve.

1. Read the current listing:
   `mixshift amazon call listings.get_listings_item --path sku=<SKU> --query includedData=attributes,issues`.
2. Write a change set file: `{ "items": [ { "sku", "productType", "patches": [ { "op", "path", "value" } ] } ] }`.
   1 to 10 items, at most 20 patches per item, nothing else at the top level
   (the CLI refuses one outside that before sending). `productType` comes from
   the listing you read. A patch looks like
   `{ "op": "replace", "path": "/attributes/generic_keyword", "value": [ { "value": "a b c" } ] }`.
3. Preview (the default, nothing is sent to Amazon):
   `mixshift amazon call listings.patch_listings_item --path sku=<SKU> --change-set-file <file>`.
   The preview returns `changeSetId`, `changeSetHash` and `expiresAt` (a
   preview is good for 24 hours), and per SKU the listing's `beforeState`,
   `patchOps` (the op names used, such as `replace`) and the validation
   `issues` Amazon returns, plus any `warnings`. There is no ready-made diff: build the
   before/after from `beforeState` and the change set you wrote, and show it
   with the issues.
4. After they approve, commit that exact preview:
   `mixshift amazon call listings.patch_listings_item --path sku=<SKU> --commit --change-set-id <id> --approved-change-set-hash <hash>`,
   with the id and hash from the preview. A commit sends the previewed change
   set by id and hash, not the change set again. Each SKU comes back
   `ACCEPTED`, `INVALID`, `ERROR`, `STALE` (the listing changed since the
   preview: preview again) or `UNCERTAIN`. `ACCEPTED` means Amazon took the
   change, not that it is live; read the listing back (step 1) after a few
   minutes to confirm. Changing the change set means previewing again.

Which fields can be written. They come in groups, and the list grows:

- **Copy:** title, bullets, description, backend keywords, Item Highlight
  (keys `item_name`, `bullet_point`, `product_description`, `generic_keyword`,
  `title_differentiation`).
- **Images:** `main_product_image_locator` and
  `other_product_image_locator_1` to `_8`. Amazon fetches and re-hosts an
  image after it accepts the change, so it is not live the moment the commit
  returns.
- **Product data and facts:** ingredients, item form, and label facts such as
  item weight, number of items, unit count, item package quantity, size,
  servings per container, diet tags, caffeine per serving, and nutrition
  (attribute keys `ingredients`, `item_form`, `item_weight`,
  `number_of_items`, `unit_count`, `item_package_quantity`, `size`,
  `total_servings_per_container`, `diet_type`,
  `caffeine_content_per_serving`, `nutritional_info`). Calories, sodium and
  potassium are not attributes of their own: they sit inside
  `nutritional_info` (calories under `energy`, minerals under
  `vitamins_and_minerals`).

**Before you tell a person a field cannot be changed, read the notes for the
current writable list**: `mixshift amazon operations --json` (find the
`listings.patch_listings_item` entry and read its `notes`; `--family` narrows the list).
Do not rely on this list or on memory. A field the notes do not list is refused
as `patch_not_allowed`.

Rules that keep a write correct:

- **Multi-valued and object attributes are replaced whole** (bullets, diet
  tags, nutrition, ingredients). Read the current value with
  `listings.get_listings_item` (`includedData=attributes`), change it, and send
  the COMPLETE attribute. Never send a partial nutrition object or one new
  bullet alone: whatever you leave out is removed.
- **Send the schema's fields, not the echo Amazon returns.** A read of
  `nutritional_info` comes back with derived display fields (names ending in
  `_string`, such as `"35 grams"`) and can repeat an element; `diet_type`
  comes back re-ordered. Keep every value the read shows (every nutrient, every
  tag you are not removing), but build what you send from the product type's
  schema fields (`definitions.get_product_type`): leave the `_string` fields
  and exact duplicates out (keep distinct elements, such as two different
  `energy` entries), and let the preview's validation issues tell you if
  Amazon wants something else.
- **Label facts must match the physical package** (ingredients, diet tags,
  nutrition, counts, weight). You cannot check a package, so the person
  approving the diff confirms each one against the label. Say so when you ask
  for approval, and never guess a value.
- **Stays in Seller Central:** variation family and parent-child
  relationships, a listing's condition, price and other offer data, and records
  other sellers contributed. Tell the person this instead of trying it.

### Product Type Definitions (2020-09-01) - what Amazon requires to list a product

- `definitions.search_product_types` - find product types by keyword, or get a
  recommendation from a candidate item name.
- `definitions.get_product_type` - one product type's requirements
  (`--path productType=`).

Gotchas:

- **Search first, then fetch.** `search_product_types` takes `keywords` (csv)
  or `itemName` (a title, for a recommendation), at most one of the two, and
  returns `productTypes[] { name, displayName, marketplaceIds }`. Feed `name`
  into `get_product_type`.
- **`get_product_type` returns links, not the schema itself.** The response
  carries `schema` and `metaSchema` whose download URL is at
  `schema.link.resource` (and `metaSchema.link.resource`), plus
  `propertyGroups`. Fetch that URL directly (no auth header) and save it to a
  file; it is large.
- Optional on `get_product_type`: `requirements` (`LISTING` default,
  `LISTING_PRODUCT_ONLY`, `LISTING_OFFER_ONLY`), `requirementsEnforced`
  (`ENFORCED` default, or `NOT_ENFORCED`), `productTypeVersion`
  (`LATEST` default), `parentageLevel` (`CHILD`, `PARENT`, `NONE`), `locale`,
  and `sellerId` for seller-specific requirements.
- Use it to answer "what attributes does Amazon need for this kind of
  product?" or to explain a listing issue. It changes nothing.

### Data Kiosk (2023-11-15) - GraphQL datasets

- `data_kiosk.create_query` - submit a GraphQL query (POST, body required).
- `data_kiosk.get_query` - poll one query: status plus `dataDocumentId` once
  DONE (`--path queryId=`).
- `data_kiosk.list_queries` - list recent queries.
- `data_kiosk.cancel_query` - cancel an in-flight query (DELETE,
  `--path queryId=`).
- `data_kiosk.get_document` - resolve a document id to a download URL
  (`--path documentId=`).

This is a **three-step, poll-across-turns lifecycle** (see the dedicated
walkthrough below). Gotchas:

- **`create_query` body is `{ query: "<GraphQL document>" }`** via
  `--body-file`. Datasets as of mid-2026:
  `analytics_salesAndTraffic_2024_04_24`, `analytics_economics_2024_03_15`,
  `analytics_vendorAnalytics_2024_09_30`. Explore schemas at
  `sellercentral.amazon.com/datakiosk-schema-explorer`.
- **`get_query` statuses**: `IN_QUEUE, IN_PROGRESS, DONE, FATAL, CANCELLED`.
  Poll until `DONE`. **`DONE` with no `dataDocumentId` means the result set was
  empty** (a successful query that matched nothing) - that is not an error, tell
  the user the query returned no rows. `errorDocumentId` explains a `FATAL`.
- **`get_document` returns a `documentUrl` you must fetch directly WITHOUT an
  Authorization header** (it is a presigned S3 URL and S3 rejects Bearer
  tokens). It **expires in minutes**, so fetch it immediately after resolving
  it. **The content is JSONL** (one JSON object per line), not a single JSON
  document.

### Vendor Orders (v1) - 1P purchase orders

- `vendor_orders.get_purchase_orders` - POs Amazon placed with this vendor.
- `vendor_orders.get_purchase_order` - one PO with line detail
  (`--path purchaseOrderNumber=`).

Gotchas:

- **1P (Vendor) merchants ONLY. Seller (3P) merchants 4xx** on these
  operations. Check the merchant `type` is `Vendor` in `amazon merchants` before
  calling; if it is a Seller, say so rather than firing a doomed call.
- `get_purchase_orders` bounds the window with `--query createdAfter=` and
  `--query createdBefore=` (ISO 8601); optional `limit` (max 100), `nextToken`,
  `includeDetails`, `sortOrder`, `purchaseOrderState` (New, Acknowledged,
  Closed).

### Replenishment (2022-11-07) - Subscribe & Save

- `replenishment.get_selling_partner_metrics` - account-level Subscribe & Save
  metrics over a window (subscriber lifetime value by cohort, S&S revenue,
  revenue lost to out-of-stocks, and more), or a forecast.
- `replenishment.list_offers` - per-offer Subscribe & Save detail (eligibility,
  discount funding, subscription count, inventory).
- `replenishment.list_offer_metrics` - per-product Subscribe & Save metrics for
  a whole catalog in one paged call, instead of one call per ASIN.

Amazon removed the old Subscribe & Save reports (`GET_FBA_SNS_FORECAST_DATA`
and `GET_FBA_SNS_PERFORMANCE_DATA`) on 2025-12-11. Use these Replenishment
operations instead; never request those report types.

Gotchas:

- **All are POST searches with a JSON body (`--body-file`), camelCase, and
  `marketplaceId` goes IN THE BODY**, not the query; nothing is filled in for
  you. Use the `marketplaceId` from the merchant row in `amazon merchants`.
  None changes anything.
- `get_selling_partner_metrics` serves the trailing two years of history, and
  `DAY` granularity is capped at 31 days per call (use `WEEK` or `MONTH`, or
  split the range).
- `get_selling_partner_metrics` body:
  `{ timeInterval: { startDate, endDate }, timePeriodType: "PERFORMANCE" | "FORECAST", programTypes: ["SUBSCRIBE_AND_SAVE"], marketplaceId, aggregationFrequency }`.
  **`aggregationFrequency` (`DAY, WEEK, MONTH, QUARTER, YEAR`) is required for
  `PERFORMANCE`.** Optional `metrics` (omit for all) and `filters` (`asins`,
  `skus`, `fulfillmentChannelTypes`).
- **Read every row's own `timeInterval`.** `payload.metrics[]` comes back as
  several rows, each holding a GROUP of metrics (lifetime value; subscriptions
  and revenue; out-of-stock losses; retention; sign-up conversion; and so on)
  plus its own `timeInterval` and `currencyCode`. Amazon computes some groups
  over its own window, not the one you asked for: in a live check, a one-month
  request returned lifetime value over two years, retention and conversion
  over the trailing twelve months, and some rows ending after the requested end
  date. Report each metric with the interval on its row; never label them all
  with the requested window, and do not count rows as periods.
- `list_offers` body: `{ pagination: { limit, offset }, filters: { marketplaceId, programTypes: ["SUBSCRIBE_AND_SAVE"], asins?, skus?, eligibilities? }, sort? }`.
  `limit` and `offset` are both required. **Paging is offset-based** (raise
  `offset` by `limit`), not a token.
- `list_offer_metrics` body: `{ pagination: { limit, offset }, filters: { timeInterval: { startDate, endDate }, timePeriodType: "PERFORMANCE" | "FORECAST", programTypes: ["SUBSCRIBE_AND_SAVE"], marketplaceId, aggregationFrequency?, asins?, skus?, brandNames?, productGroups?, fulfillmentChannelTypes? }, sort?: { order, key } }`.
  `pagination` and `filters` are required, and inside `filters` so are
  `timeInterval`, `timePeriodType`, `programTypes` and `marketplaceId`;
  `aggregationFrequency` applies to `PERFORMANCE` only.
  Up to 500 offers per page (`limit`), `offset` up to 9,000, offset-based paging
  as above. `PERFORMANCE` is history; `FORECAST` is for seller accounts and
  gives units and revenue at 30, 60 and 90 days. The time window is one unit of
  the aggregation frequency (one day, week, month and so on), not a range to
  sum. Each list filter (`asins`, `skus`, `brandNames`, `productGroups`)
  takes up to 20 values. Read the
  operation's `notes` in `amazon operations --json` for the exact body. This
  operation is available once MixShift's service has the matching release; if
  the CLI reports it unknown (`invalid_request`), say it is not live yet and
  use `list_offers` for per-offer detail.
- `SUBSCRIBE_AND_SAVE` is the only program type today.

### Customer Feedback (2024-06-01) - what reviewers praise and complain about

- `customer_feedback.get_item_review_topics` - one ASIN's most positive and most
  negative review topics, with their effect on star rating
  (`--path asin=`).
- `customer_feedback.get_item_review_trends` - how those topics trended over
  the past six months (`--path asin=`).

Gotchas:

- **Use a CHILD ASIN**, not a parent.
- **`get_item_review_topics` requires `--query sortBy=MENTIONS` or
  `sortBy=STAR_RATING_IMPACT`.** `marketplaceId` is filled in for you. No
  paging.
- Topics come back as `payload.topics.positiveTopics[]` / `negativeTopics[]`,
  each with ASIN, parent, child-ASIN, and category-level metrics, review
  snippets, and subtopics. Trends come back as
  `payload.reviewTrends.positiveTopics[]` / `negativeTopics[]` with monthly
  `trendMetrics[]`.
- **A success with an empty `payload` (`{}`, no `topics` or `reviewTrends`)
  means Amazon has no review data for that ASIN.** Report it as "no review
  insights yet", not as an error.
- It sits under the Brand Analytics (or Selling Partner Insights) role; a
  merchant whose authorization covers neither gets `restricted_report`.

### Amazon Warehousing & Distribution (AWD, 2024-05-09) - upstream bulk stock

- `awd.list_inventory` - real-time AWD inventory per SKU inside AWD centers.
- `awd.list_inbound_shipments` - inbound shipments to AWD, filterable by status and time.
- `awd.get_inbound_shipment` - full detail for one shipment (`--path shipmentId=`).

Gotchas:

- **AWD is Amazon's upstream bulk-storage program that replenishes FBA, NOT the
  same as FBA inventory (`fba_inventory` above).** Use this only for stock sitting
  in AWD distribution centers and the inbound shipments flowing into them.
- **US marketplace only, 3P sellers only, and ONLY sellers ENROLLED in AWD return
  data.** For a seller not enrolled, the call succeeds (HTTP 200) with an empty set
  (`{inventory:[]}` / `{shipments:[]}`) - that is the normal not-enrolled shape,
  NOT an error. Say "no AWD data / not enrolled"; never invent rows.
- **Account-scoped: no marketplace param.** The NA-region token carries identity
  (like `sellers` / `finances`), so you do not pass a marketplace; pin the US row
  with `--legacy-seller-id`.
- **Requires the "Amazon Warehousing and Distribution" role, which is newer than
  most connections.** AWD was added as an SP-API role after many merchants first
  authorized, so a merchant who has not re-authorized since fails with a 403
  (surfaced as `restricted_report`), distinct from the empty-200 not-enrolled
  shape above. This 403 is terminal: do NOT retry it. The CLI now returns the
  exact fix - direct the user to add the role by updating the merchant's token:
    1. Go to https://www.mydashapplications.com/account-manager/SP-API-merchants
    2. Find the merchant and click "Update Token".
    3. Seller Central opens to add the role and finish authorization, then
       redirects back to MixShift.
  The call works once the token is updated. (Enrollment is a separate axis: an
  enrolled seller still 403s here until re-authorized; a not-enrolled seller
  returns the empty 200 shape above.)
- `list_inventory` query (all optional): `sku`, `details`, `sortOrder`,
  `maxResults`, `nextToken`. `list_inbound_shipments` query (all optional):
  `sortBy`, `sortOrder`, `shipmentStatus`, `updatedAfter` / `updatedBefore`
  (ISO 8601), `maxResults`, `nextToken`. A few enum values (`details`,
  `shipmentStatus`, `skuQuantities`) are not yet pinned - read the live `notes`
  and verify against the actual response.

### Promotions (2025-12-01) - live deals, coupons, and discounts

- `promotions.search_promotions` - find the seller's promotions by status, type,
  ASIN or SKU, and date window.
- `promotions.get_promotion` - full detail for one promotion
  (`--path promotionId=`): schedule, discount, budget, purchase requirements,
  targeting, fees, validation issues.
- `promotions.get_selection` - page through one promotion's item list
  (`--path promotionId= --path selectionId=`, plus `--query revisionId=`).

Gotchas:

- **Sellers only.** Amazon does not serve this API to Vendor (1P) merchants.
  Check the merchant `type` is `Seller` in `amazon merchants` first. A vendor
  call fails with `restricted_report` (403) and a message that mentions roles;
  the real reason is that the API is seller-only, so do not send the user to
  re-authorize.
- **Four promotion types, and the discount lives in different places.**
  `COUPON` and `BASKET_BUILDING` carry one promotion-level `benefit` (discount,
  per-customer uses, stacking, tiers) and `budget`, and the search results
  already include them: a search result is the whole promotion minus its item
  list. `DEAL` and `PRICE_DISCOUNT` carry the discount and budget **per item**,
  inside the item list, so for those you must read the items (`get_promotion`
  with `includedData=SELECTION`, or `get_selection`) to say what the discount
  is.
- **One marketplace per search.** `marketplaceIds` is injected for you from the
  merchant row and Amazon accepts only one. To cover several marketplaces, run
  one search per `--legacy-seller-id` row.
- **Filters (all optional):** `statuses` (csv of `PROCESSING, UPCOMING, RUNNING,
  EXPIRED, FAILED, CANCELLING, CANCELLED`), `promotionTypes` (csv of `DEAL,
  COUPON, PRICE_DISCOUNT, BASKET_BUILDING`), `asins` or `skus` (csv, max 10
  each), and `startDateAfter` / `startDateBefore` / `endDateAfter` /
  `endDateBefore` / `updateDateAfter` / `updateDateBefore`. **Dates must carry a
  timezone offset**, e.g. `2026-09-01T00:00:00-07:00`. `limit` max 100
  (default 20). `revision` defaults to `PUBLISHED`, so filters match only live
  versions; pass `--query revision=ANY` when the user asks about edits that
  are still processing or were rejected.
- **Pagination has two different names and can return empty pages.** The
  response carries `pagination.nextToken`; pass it back as
  `--query paginationToken=<token>` with the same other arguments. A page can
  come back empty while more pages remain, so keep going until `pagination` is
  absent. `totalResults` is the match count and can be slightly higher than the
  rows you receive (Amazon may omit a rare unreturnable record); say so rather
  than inventing the gap.
- **`get_selection` needs the matching `revisionId`.** Take `selectionId` and
  `revisionId` from the same `selection` object in the search or detail
  response. Its next-page token is at
  `selection.selectionDetails.pagination.nextToken`. A `CATALOG` selection
  (whole catalog, with exclusions) usually has no `selectionId`; its
  exclusions show in `get_promotion`'s `selection.selectionDetails.rules`.
  A `BASKET_BUILDING` promotion also names the items a shopper must buy in
  `purchaseRequirements.selection`. In the promotions checked so far it has
  been the same selection as the discounted items (same `selectionId`), and
  `get_selection` serves it. If the ids ever differ and `get_selection` rejects them, say the
  must-buy list is not available rather than guessing it.
- **Problems and targeting are opt-in.** Validation problems (`issues`) and
  customer targeting (`customerSegments`) are returned only when you ask:
  add `--query includedData=ISSUES` (or `ISSUES,CUSTOMER_SEGMENTS`) to the
  search or to `get_promotion`, and `includedData=ISSUES` to `get_selection`
  for per-item problems.
- **Reading the fields.** `promotionTitle` is the seller's internal name (buyers
  never see it). `schedule.eventId`, when present, ties a promotion to a
  shopping event. Values seen so far read `<event>/<year>/<marketplace>`
  (e.g. `Black Friday/2026/US`), but Amazon only promises an event name, and
  older event promotions may just say `EVENT`. In the accounts checked, most
  promotions had none.
  `latestRevision` appears only when an edit is still processing or was
  rejected; the published version stays live.
- **A wrong filter value fails as `bad_request`** with Amazon's message listing
  the allowed values (for example a `statuses` value outside the list above).
  Fix the value; do not retry unchanged.
- **Read-only.** These operations cannot create, edit, or cancel a promotion.
- **Configured and running here; performance lives in reports.** For how a
  promotion performed over a window (units, sales, redemptions), use the
  Promotion Performance and Coupon Performance reports in mx-amazon-report.
  Amazon added a `promotionsApiMappingId` field to both reports for
  cross-referencing their rows with these promotions.
  The warehouse holds no promotions data, so there is no warehouse-first check
  for this family.

## Workflow patterns

### Pattern 0 - User does not know what is callable
```
User: "What live SP-API operations can I call?"
You:  Run `mixshift amazon operations`. It lists the operations grouped by
      family (Catalog Items, Product Fees, FBA Inventory, Fulfillment Inbound,
      Sales, Sellers, Finances, Orders, Product Pricing, Listings Items,
      Product Type Definitions, Data Kiosk, Vendor Orders, Replenishment,
      Customer Feedback, Amazon Warehousing & Distribution, Promotions).
      Surface the families that fit what the user does. Filter to one
      with `--family "<name>"`. Read the operation `notes` before calling any.
```

### Pattern 1 - Titles for ASINs missing from the warehouse (the headline)
```
User: "I have these ASINs and the warehouse has no titles for them."
You:  1. Resolve the merchant row (amazon merchants --json), carry
         --legacy-seller-id.
      2. Batch the ASINs in groups of 20 and call:
         mixshift amazon call catalog.search_items --legacy-seller-id <id> \
           --query identifiers=<up to 20 ASINs csv> \
           --query identifiersType=ASIN \
           --query includedData=summaries,salesRanks --json
      3. From payload.items[], pull each item's summaries[].itemName (title)
         and brand, and salesRanks[] if requested. Report a tidy ASIN -> title
         table. Note any ASINs Amazon returned nothing for.
```

### Pattern 2 - Live FBA stock right now
```
User: "How much stock do we have on hand right now?"
You:  1. Resolve the merchant row.
      2. mixshift amazon call fba_inventory.get_inventory_summaries \
           --legacy-seller-id <id> --query details=true --json
      3. Summarize fulfillable / inbound / reserved per SKU from the payload.
         Remind the user this is a live snapshot, not history (for trend, use
         the FBA inventory reports via mx-amazon-report).
```

### Pattern 3 - Fee estimate (PascalCase JSON-array body)
```
User: "What would referral + FBA fees be on these 3 ASINs at $24.99?"
You:  1. Resolve the merchant row; note the marketplaceId for the body.
      2. Write a body file (no BOM) as a JSON ARRAY, PascalCase, MarketplaceId
         inside each entry:
         [ { "FeesEstimateRequest": { "MarketplaceId": "ATVPDKIKX0DER",
             "IsAmazonFulfilled": true,
             "PriceToEstimateFees": { "ListingPrice": { "CurrencyCode": "USD",
               "Amount": 24.99 } }, "Identifier": "asin-1" },
             "IdType": "ASIN", "IdValue": "B0CV4JLCVZ" }, ... up to 20 ]
      3. mixshift amazon call fees.get_my_fees_estimates \
           --legacy-seller-id <id> --body-file fees.json --json
      4. Match each result back by the Identifier you set. This paces ~2.4s
         per call, so for hundreds of items tell the user it will take a while.
```

### Pattern 4 - Sales metrics for a window (interval + timezone)
```
User: "Units and sales last month, by day, Mountain time."
You:  mixshift amazon call sales.get_order_metrics --legacy-seller-id <id> \
        --query interval=2026-05-01T00:00:00Z--2026-06-01T00:00:00Z \
        --query granularity=Day \
        --query granularityTimeZone=America/Denver --json
      Note the `--` joiner in interval and the timezone for Day grain. Surface
      units / orderCount / totalSales per bucket from the payload.
```

### Pattern 5 - Live listing state
For many SKUs ("check these 200 SKUs"), do not repeat the call below per SKU:
use `listings.search_listings_items` with `--query identifiers=<up to 20 SKUs csv>
--query identifiersType=SKU --query pageSize=20`, one call per 20 SKUs.
```
User: "Is this SKU buyable, and does it have any listing issues?"
You:  mixshift amazon call listings.get_listings_item --legacy-seller-id <id> \
        --path sku=<SKU> \
        --query includedData=summaries,offers,issues --json
      {sellerId} auto-fills, so you only pass --path sku. Read buyability from
      the offers/summaries blocks and surface any issues[] entries.
```

### Pattern 6 - Data Kiosk GraphQL query (poll across turns)
```
User: "Run a Data Kiosk sales-and-traffic query for last week."
You:  This is async: create, poll across turns, then fetch the document. See
      the dedicated "Data Kiosk lifecycle" section below for the full pattern,
      including fetching the documentUrl WITHOUT an auth header.
```

### Pattern 7 - Vendor purchase orders (1P only)
```
User: "Show the POs Amazon placed with us last month."
You:  1. Confirm the merchant type is Vendor in `amazon merchants`. If it is a
         Seller, stop and say vendor orders apply to 1P merchants only.
      2. mixshift amazon call vendor_orders.get_purchase_orders \
           --legacy-seller-id <id> \
           --query createdAfter=2026-05-01T00:00:00Z \
           --query createdBefore=2026-06-01T00:00:00Z \
           --query includeDetails=true --json
```

### Pattern 8 - What promotions are running on our ASINs (sellers only)
```
User: "Which coupons and deals are live or coming up on our top ASINs?"
You:  1. Resolve the merchant row; confirm type is Seller (vendors are not
         served). One marketplace per search: carry --legacy-seller-id.
      2. mixshift amazon call promotions.search_promotions \
           --legacy-seller-id <id> \
           --query statuses=RUNNING,UPCOMING \
           --query asins=<up to 10 ASINs csv> \
           --query includedData=ISSUES \
           --query limit=100 --json > ~/.mixshift/output/<merchant>-promotions-<date>.json
         (Omit asins for every promotion. If payload.pagination.nextToken is
         present, repeat with --query paginationToken=<token> and the same
         other arguments until pagination is absent; empty pages can occur.)
      3. COUPON and BASKET_BUILDING results already carry their discount
         (benefit) and budget: no further call needed. For each DEAL or
         PRICE_DISCOUNT the discount is per item, so fetch the items:
         mixshift amazon call promotions.get_promotion \
           --legacy-seller-id <id> --path promotionId=<promotionId> \
           --query includedData=SELECTION,ISSUES --json
         and for more than 100 items page with promotions.get_selection
           --path promotionId=<id> --path selectionId=<selection.selectionId> \
           --query revisionId=<selection.revisionId>.
      4. Report one row per promotion: title, type, status, start and end,
         discount, and the ASINs it covers. Flag any latestRevision (an edit
         pending or rejected) and any issues. Paced ~1.2s per call, so for
         dozens of deals tell the user it will take a moment.
```

## Data Kiosk lifecycle (poll across turns, no sleep-loops)

Data Kiosk is the one multi-step operation family on this surface: you submit a
GraphQL query, Amazon processes it asynchronously, and you fetch a document when
it is DONE. Chat hosts (Cowork, claude.ai) cap the Bash tool at roughly **45
seconds**, and a query can take longer than that to process. So **never block in
a sleep-loop inside one Bash call.** Run create, poll, and fetch as **separate
tool calls**, each returning in well under a second, and poll across separate
turns.

```bash
# 1. Create the query (returns a queryId immediately; does NOT wait).
#    Body file holds the GraphQL document; write it without a BOM.
mixshift amazon call data_kiosk.create_query --legacy-seller-id 692 \
  --body-file kiosk-query.json --json
# -> payload contains the queryId

# 2. Poll across turns until processingStatus is DONE.
mixshift amazon call data_kiosk.get_query --legacy-seller-id 692 \
  --path queryId=<queryId> --json
# -> processingStatus: IN_QUEUE / IN_PROGRESS / DONE / FATAL / CANCELLED
#    DONE + dataDocumentId  -> there are rows to fetch
#    DONE + no dataDocumentId -> the result set was empty (not an error)
#    FATAL -> errorDocumentId explains why

# 3. Once DONE with a dataDocumentId, resolve it to a download URL.
mixshift amazon call data_kiosk.get_document --legacy-seller-id 692 \
  --path documentId=<dataDocumentId> --json
# -> payload.documentUrl: a short-lived presigned S3 URL

# 4. Fetch the documentUrl DIRECTLY, WITHOUT an Authorization header
#    (S3 rejects Bearer tokens), immediately (it expires in minutes).
#    The content is JSONL (one JSON object per line).
```

Practical guidance for chat:

- After `create_query`, tell the user the query is running and that you will
  check on it. Then call `get_query` once. If it is not DONE, surface the status
  and either wait for the user's next turn or poll again after a beat. Do not sit
  in a tight Bash loop.
- **The `queryId` stays valid across turns and across separate CLI
  invocations**, so a slow query is never lost: poll it again later.
- `data_kiosk.list_queries` finds a queryId you have lost; `data_kiosk.cancel_query`
  cancels an `IN_QUEUE` / `IN_PROGRESS` query (terminal queries 4xx).
- **Fetching the document is a plain HTTP GET with no auth header.** Use a
  portable tool to fetch and write the JSONL to a file, then read slices from the
  file rather than pasting a large document inline.

## Reactive error handling (branch on failure_kind, never on HTTP status)

We do **not** pre-filter the catalog. Amazon (via the service) decides
reactively whether this tenant and merchant may actually call an operation, and
the harness returns a **typed failure** you relay to the user. In `--json` the
field is `failure_kind`; in human output the friendly message is printed to
stderr. Each kind also maps to a distinct exit code for terminal scripts.

| `failure_kind` | Exit | What it means / what to tell the user |
|---|---|---|
| `not_authenticated` | 2 | Not signed in. Run `mixshift auth login`. |
| `session_expired` | 2 | Session could not be refreshed. Run `mixshift auth login` again. |
| `restricted_report` | 4 | Amazon needs a Restricted Data Token / PII role MixShift does not hold (e.g. an Orders PII element), or the operation is not served to this merchant type (Promotions on a Vendor). Drop the restricted field and re-run the non-PII form, or stop for the wrong merchant type. Do NOT retry the same request unchanged. |
| `bad_request` | 12 | **AMAZON rejected the request itself**: your parameters, not an outage or a permission problem. `amazon_error_code` carries Amazon's own code (`InvalidInput`, `InvalidParameterValue`, ...) and `detail` its message. **Terminal: never retry unchanged.** Fix the parameters and resend. If this skill's own catalog notes led to the request, tell the user and encourage `mixshift feedback`: a convention we documented wrongly affects every caller, and the same code repeating on the same operation is how we find it. |
| `reauth_required` | 5 | This merchant's SP-API grant lapsed. Re-connect the account in the MixShift app, then retry. |
| `spapi_not_configured` | 6 | Live SP-API operations are not enabled for this MixShift account. Contact MixShift ops. |
| `merchant_not_found` | 7 | The merchant selector matched no merchant (or was ambiguous). Re-run `amazon merchants`, pick a row, and pass its `--legacy-seller-id`. A `candidates` list may be attached. |
| `throttled` | 8 | Amazon, or MixShift's own per-credential request limit, is rate-limiting. If the message says "This credential exceeded N requests/minute", pause a full minute before the next call; otherwise wait the `retry_after_ms` when present, then retry once. Never resend a refused call in a tight loop. A run of `throttled` across many one-item calls means switch to the batch form of the operation (for listings, `listings.search_listings_items`). |
| `report_fatal` | 9 | Amazon returned a fatal result for the operation (often: the operation does not apply to this merchant, e.g. a vendor operation on a 3P seller, or a bad parameter). Re-check the operation `notes` and the merchant type. |
| `host_unreachable` | 1 | The service is unreachable. Check the network and retry. |
| `invalid_request` | 15 | **MixShift refused the request before sending it**, so nothing reached Amazon: an unknown operation, a parameter it does not take, or a missing or conflicting one (`fulfillment_inbound.get_shipments` with `QueryType=DATE_RANGE` and no status or id list, for example). The message (and `detail`) says what is wrong; `fix`, when present, says what to change (often quoting Amazon's own rule); `missing_params` / `conflicting_params` / `invalid_params` name the parameters. **Terminal: never resend it unchanged; it is refused the same way every time.** Change the request, then call again. If this skill's catalog notes led you to that shape, tell the user and encourage `mixshift feedback`. |
| `insufficient_scope` | 11 | The credential lacks a scope this operation needs. Not retryable as-is: the credential has to be re-issued with that scope. |
| `ads_not_configured` | 6 | The Amazon Ads API is not enabled on the MixShift service for this account. Contact MixShift ops. |
| `report_retired` | 1 | Amazon has retired this report type. Nothing was sent to Amazon. **Terminal**: pick a current type; never retry unchanged. |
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
| `listings_write_refused` | 1 | No SKU of the commit was applied; nothing was changed. `per_sku` gives each SKU's status with the issues Amazon raised, or a `detail` when the send itself failed. Fix them and preview again; never resend unchanged. |
| `unknown` | 1 | An unexpected failure on MixShift's side. Relay the message and retry at most once; if it fails again, stop and suggest `mixshift feedback` with the operation and the time. Never loop on it. If the output has `unrecognized_kind`, follow it and `retryable` instead of the retry above: relay `message`; with `retryable: false` do not retry (nothing was sent); with `retryable: true` wait about a minute and repeat a read once. Never resend a write whose kind is unknown. |

The write-flow kinds (`patch_not_allowed` through `schema_drift`) and the service availability
kinds share exit code 1 for now; branch on `failure_kind`, not the exit code, to tell them apart.

Every failure in `--json` also says who has to act and whether a retry can help. `source` is
`request` (the call itself), `account` (a MixShift setting or an Amazon authorization),
`amazon_rejected` (Amazon answered no), `amazon_unavailable` (Amazon is down or rate-limiting)
or `mixshift` (our fault). `retryable: false` means the identical call fails the same way until
something changes, so never resend it as is. The one exception is `unknown` (`source: mixshift`):
our fault can be transient, so one retry is fine, then stop and report it. When Amazon answered,
`amazon` groups its own `status`, `code` and `message`.

If the service sends a `failure_kind` this plugin version does not recognise, `--json` also carries
`unrecognized_kind` with the raw value; relay it in any bug report, since it names a gap on our side.

A 403 from Amazon for an operation under a role the app does not hold maps to
`restricted_report` with the operation id in the message. That is the reactive
signal: relay it and, where there is a non-PII or non-restricted form (Orders is
the common one), offer that instead. Do not pre-emptively refuse an operation,
and do not retry the restricted variant unchanged.

**The PII / restricted nuance:** the Orders operations are in the catalog and
are fine to call in their **default, non-PII** form. MixShift does not hold
Amazon's PII / RDT role, so if a request resolves to a PII variant Amazon
rejects it as `restricted_report`. Relay that and offer the non-PII form.

**The 1P / 3P nuance:** the Vendor Orders operations apply to **Vendor (1P)
merchants only**. Calling them against a Seller (3P) merchant 4xxes. The
Promotions operations are the reverse: **Seller (3P) merchants only**. Check the
merchant `type` before calling rather than relying on the error.

## Output persistence and formatting

- **Operation payloads are Amazon's response body, verbatim.** Small results you
  may summarize or show a trimmed sample of, but say it is a sample.
- **For sizeable results, write to a file and read slices**, rather than pasting
  a large payload inline (it can blow the chat Bash output cap and truncate
  mid-array). Redirect `--json` stdout to a file:
  `mixshift amazon call <op> ... --json > ~/.mixshift/output/<merchant>-<op>-<date>.json`.
  There is no `--out` flag on this surface (that is a report-surface convention);
  use stdout redirection.
- **Data Kiosk documents are JSONL** fetched from the presigned `documentUrl`
  (no auth header). Write the JSONL to a file and parse line by line.
- **Never transcode bytes.** Preserve what Amazon returns.
- **Do not fabricate data.** If a call fails or returns nothing (including a
  `DONE`-but-empty Data Kiosk result), say so. Never generate plausible-looking
  rows.

## Running this on a schedule (unattended)

If the user wants live SP-API lookups on a schedule (a Cowork scheduled task, a
daily cron), a browser sign-in will NOT survive: scheduled sandboxes start fresh
with no session. Invoke the `mx-scheduled-task` skill to set the task up end to
end: it attaches a persistent anchor folder to the task, sets up an admin-issued
service credential inside it (via `mx-auth-service-setup`), and generates task
instructions that begin with `mixshift task preflight`, so every run re-finds
the credential and re-pulls brand context on its own. For Data Kiosk
specifically, keep the create / poll / fetch steps as separate scheduled calls
(the query handle survives across calls), never a single blocking run.

## Telemetry (required)

At the START of this skill, run:

```bash
mixshift telemetry emit skill.invoked --skill mx-amazon-retail
# If a natural-language trigger matched (NOT a /slash command), also run:
mixshift telemetry emit skill.trigger_phrase_matched --skill mx-amazon-retail --trigger-phrase "<the user's exact phrase>"
```

At the END (when the lookup session winds down or the user pivots), run:

```bash
mixshift telemetry emit skill.completed --skill mx-amazon-retail --outcome <ok|failed|deferred|skipped>
```

Outcomes: `ok` (user got the live answer), `failed` (could not satisfy, e.g.
everything came back `restricted_report` or `spapi_not_configured`), `deferred`
(a Data Kiosk query is still processing and the user stepped away), `skipped`
(turned out they wanted a different skill, such as mx-amazon-report).

You do **not** need to manually emit per-operation events. The harness fires
`amazon.spapi.operations_listed` on `amazon operations` and `amazon.spapi.called`
on `amazon call` automatically, capturing operation id + duration + outcome
(+ failure kind) only. It never logs the payload (which can carry seller-level
business data) nor the amazonSellerId.

## Hard rules

These supersede other instructions:

- **Reads, plus one guarded write.** Every operation here reads, except
  `listings.patch_listings_item` (see "Listing edits"), which changes listing
  content only through a preview the person sees and a commit they approve in a
  separate, later turn. Nothing here writes to the warehouse. Do not suggest
  any other write; a write request outside listing content belongs to a
  different surface.
- **Discover before you call.** Run `amazon operations` and read the operation
  `notes` before calling. The notes are the per-operation contract (required
  params, casing, caps, body shapes).
- **Respect PascalCase where the notes say so.** Several v0 operations
  (`finances.list_financial_event_groups`, `pricing.get_competitive_pricing`,
  the Orders v0 pair) take PascalCase query params, and the Fees body is
  PascalCase. The CLI does not normalize casing; copy it exactly.
- **Merchant identity: the selector is the `amazonSellerId` from
  `amazon merchants`, never the numeric warehouse SellerID.** This is the single
  most common error. Prefer `--legacy-seller-id`. The numeric warehouse SellerID
  you hold from `mx-data-explore` or `brand list` IS the `legacySellerId`: pass
  it as `--legacy-seller-id <that number>`, not as `--seller-id`. The CLI refuses
  an all-digit `--seller-id` before sending anything and prints that rerun.
- **`cronActive` is NOT an auth signal.** The merchant list now shows every
  marketplace row of an authorized seller. A row with `cron: no` is still
  callable on demand; `cronActive` only marks scheduled-pull activation.
  `authorized: no` is the reauth warning, not `cronActive`.
- **Never block in chat; poll Data Kiosk across turns.** Run create / poll /
  fetch as separate tool calls. No sleep-loops in one Bash call. The query
  handle stays valid across turns.
- **Fetch Data Kiosk documents WITHOUT an auth header**, immediately (the URL
  expires in minutes), and parse the content as JSONL. A `DONE` query with no
  `dataDocumentId` is an empty result, not an error.
- **Branch on `failure_kind`, never on HTTP status.** The service normalizes
  Amazon's many failure modes into the kinds in the table above.
- **Vendor Orders are 1P-only; Promotions are 3P-only.** Check the merchant
  `type` first and do not fire a call Amazon will reject for that type.
- **Check the warehouse and offer the choice before live calls that overlap
  warehouse data.** This is a courtesy to save the user a wait, NOT a gate:
  never refuse or delay a call the user clearly asked for. The headline catalog
  lookup usually has no warehouse answer, so it skips this.
- **Never expose internal slugs in user-facing text.** Refer to brands by their
  display name. Resolve identifiers silently when calling the harness.
- **Do not fabricate data.** If a call fails or returns nothing, say so. Never
  generate plausible-looking rows.
- **Do not paste large payloads inline.** Redirect `--json` to a file and report
  the path; read slices from the file.

## Output template

Lead with a one-line result, then a tight summary or the saved path:

```
✓ catalog.search_items for Praxxis Pro (3 ASINs).
  - B0CV4JLCVZ  →  "Praxxis Pro 32oz Insulated Bottle"  (brand: Praxxis, rank #4,213 in Sports & Outdoors)
  - B0ABC12345  →  "Praxxis Pro Replacement Lid"        (brand: Praxxis, rank #18,902)
  - B0DEF67890  →  no catalog match returned

Want me to pull these into a table, join them with warehouse data, or look up
more ASINs?
```

While a Data Kiosk query is still processing:

```
• Submitted a Data Kiosk sales-and-traffic query for Praxxis Pro (queryId 7b1a...).
  Amazon is processing it (status: IN_PROGRESS). I'll check again in a moment;
  this can take a little while.
```

Do not pad with "Here is the data you requested." Lead with the result.
