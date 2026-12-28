# Changelog

All notable changes to the `mixshift-ai` plugin are recorded here. This log
starts at 0.5.39; earlier versions predate the changelog.

## 0.8.27

### Added

- **Hold a brand to a monthly ad budget with a portfolio.** Claude can create a portfolio, set a
  monthly or date-range budget cap, change or remove the cap, and move Sponsored Products, Sponsored
  Brands and Sponsored Display campaigns into it. It can also tell you how much of each cap is used.
  Every change is previewed first and needs your yes, and Claude tells you that reaching the cap
  stops every campaign in the portfolio. MixShift can move a campaign to another portfolio later, but
  cannot take it out of every portfolio. Updated December 28: setting a
  monthly cap, removing a cap and moving campaigns have now worked on a live account; a date-range cap
  and creating a portfolio have not been tried live yet. Claude reads the result back and compares it before saying it is set.

- **Ask whether a DSP order will deliver before you launch it.** Claude can read the delivery
  forecast Amazon makes for an order: what it can spend, expected reach and impressions, eCPM and how
  likely it is to spend its budget. It works for an order whose line items are still paused, and it can
  tell you how much one line item can spend. For an order already running behind, it reads the
  alerts the DSP console shows, such as underpacing, no spend or a rejected creative.
  The forecast is an estimate, not a promise. Amazon has marked the alert reads as deprecated, so they
  may stop working; if one fails, Claude says so.

- **More of your DSP account is readable.** Claude can look up deals, frequency groups, bid rules,
  inventory groups, brand safety settings, conversion definitions and measurement studies. These are
  read only: changes to them are still made in the DSP console. Some need access that Amazon
  grants per advertiser.

### Changed

- **Claude now tells you Retail Purchases and Flexible Shopping Insights in AMC are free to turn
  on.** Amazon lets eligible advertisers subscribe to these two AMC Paid Features datasets at no
  cost, one instance at a time, in the instance's Paid features tab, and says they stay free into
  2027 with at least 60 days' notice before any change. When your question needs one that is not
  on yet, Claude says it is free to turn on instead of treating it as a cost for you to weigh. It
  still checks each instance before it relies on either dataset.

- **Sending feedback now needs a MixShift sign-in.** `mixshift feedback` sends only
  when you are signed in, or when a service credential is set up on the machine. With
  neither, your feedback is not submitted: the command exits with an error and tells you to run
  `mixshift auth login` first. Feedback sent while signed out used to go in
  without a name, so the MixShift team could not see who sent it or reply. The message you
  type is also stripped from the usage data the CLI records about the command.

- **Full-Funnel and Review Requests results come from the warehouse in campaign work too.** When you
  build or edit these campaigns with Claude and ask about spend, impressions or clicks, it reads the
  daily figures already in MixShift instead of requesting a new report, so the answer comes back
  sooner. Other metrics, such as reach, and the most recent day or two can still need a report. These two
  campaign types now refresh daily for every active account.

### Fixed

- **Signing in from an agent shows the sign-in link at once.** When an agent runs
  `mixshift auth login` and it would sign in with a link and a code (in a remote or
  cloud session, with `--mode device`, or when the browser does not open), it now
  prints the link and code and returns right away, with the next command to finish
  sign-in, instead of waiting up to 10 minutes while the link stays out of sight. In a
  terminal, sign-in works as before. When a code runs out, the message now says how to
  sign in with a link and a code.

- **Live bid recommendations work for automatic targets and single-product (ASIN) targets.** Amazon uses different names for
  these targets in its lists and in its recommendations, and refused the mismatch. Claude now
  translates them first.

- **When Amazon refuses a change, the CLI now says which item and why.** A commit Amazon
  refused in full used to print only "0 of 2 items applied; 2 refused" and was recorded as an
  unknown error. It now lists each refused item (its position, or its SKU for a listing change, or
  each problem on an FBA inbound step) with the code and reason Amazon gave, in text and in
  `--json`, and exits with a failure, so you can fix the item and send it again. A partly applied
  Ads commit lists the items Amazon refused too, and warnings on a preview (such as a DSP line item
  that still needs a location target) are shown in both output modes.

- **A brand context doc that has diverged from your team's copy is no longer silent.** When
  both your copy and the team's had changed, automatic sync left the doc alone (by design) and
  said nothing, so edits could sit unshared for weeks. Now a command that
  reads a brand's context and finds a diverged doc prints one line naming the brand and the doc, with
  `mixshift context status --brand <brand>` to see what differs. A save that could not share a
  diverged doc says so instead of staying quiet. In Claude Code, a new session also lists any brand
  with a diverged doc, or whose last save did not reach the team, from this computer's sync records.

- **DSP builds find the country and show the product categories by name.** Claude now looks up a
  country by name when it adds the location to a line item, so you no longer have to copy an id from
  the console. The preview names each product category, and Claude asks whether they fit your
  products. Online video line items also ask for a completion rate up front, because Amazon refuses
  them without one.

- **Claude no longer waits on a report that never started.** When Amazon turns away a report
  request because too many arrived at once, Claude now sees that no report was requested and asks
  again after the wait, instead of telling you the report is generating. When you ask for several
  reports, it requests them one at a time and tells you which started and which did not.

- **A product page read as 0 stars and 0 reviews is no longer taken as proof of no reviews.** For some
  variations the review count comes back as zero even though the page shows reviews. Claude now
  says the count could not be confirmed and asks you to check the page before using it.

- **A transactions pull that gets interrupted now starts over instead of failing again and again.** Amazon
  stops accepting a page's link to the next one soon after it is issued, so a job that lost its
  connection kept getting refused. Claude now restarts that pull and works in short date ranges, so
  little is repeated.

## 0.8.26

### Added

- **Per-ASIN traffic now covers days without orders.** The SKU-level
  Sales and Traffic report from Amazon lists an ASIN only on days it had an order,
  so days with sessions but no orders were missing from per-ASIN traffic in
  MixShift data, while account totals always had them. Since December 9 the daily
  pull adds those days from the child-ASIN report as rows with a blank SKU and
  zero units, about two days after each day. A one-time fill is adding
  those days back to January 1, 2026. Updated December 28: this note first said the fill was
  complete. It is still running, and some accounts are missing some days until it finishes.
  Where days were added, past per-ASIN sessions and page views rose, and rates built on them, such
  as unit session percentage and conversion, went down, because those days carry
  traffic but no orders. Rows for a real SKU and account totals did not change.
  Claude now reads per-ASIN conversion over the days loaded from January 1,
  2026, and still takes account sessions and conversion from the account totals.

- **Sessions can now add one fact to a brand's context without rewriting it.** When a
  session learns something about a brand (a new competitor, a resolved question, a
  launch date), it can propose just that change. You see a short preview of exactly
  what would change, and nothing is saved until you approve it. Everything outside the
  change, including your comments and layout, stays as it was. Approved changes are
  shared with your team and noted on the brand's timeline with where they came from.

- **New: turn meeting notes into follow-ups and brand context (Meeting Intake).** Point
  it at your recorded meetings (Fireflies to start) and it proposes clear follow-ups,
  dated check-backs, open questions and brand facts, each linked to the moment in the
  meeting. You approve, edit or reject them in one pass. Approved follow-ups go to your
  task tool (it helps you connect one) or to the brand's timeline, and approved facts go
  into brand context. It never creates a task on its own, and it gets better at telling
  a real task from a passing remark as you correct it.

- **You can now look back at earlier versions of a brand's shared context.**
  `mixshift context revisions --brand <slug>` lists each saved version of a
  brand's context.yaml (or another doc with `--doc`), newest first, with who
  saved it, when, and through which app. `mixshift context pull --brand <slug>
  --rev <n>` shows one earlier version, or saves it to a file with `--out`, and
  `mixshift context diff --brand <slug> --rev <n>` shows what changed since then.
  None of them changes your team's shared copy. To put an earlier version back,
  save it over your local copy and publish it with `mixshift context push`: it
  becomes the newest version, and the earlier versions are all kept.

- **A retired client no longer has to keep live targets.** `accounts[].status`
  in a brand's context.yaml now accepts `retired`. When every account of a
  brand is retired, `mixshift brand validate` and every skill accept the brand
  with its ACoS target and TACoS goal removed, as they already did for revenue
  targets. `mixshift brand retire` now says the targets stay as written and how
  to clear them. Minimum version: teammates who open a brand marked retired
  need this release or later. An older plugin reports that brand's context as
  invalid on a pull and keeps its local copy unchanged.

- **Your agent now knows which listing fields MixShift can edit, and how.** Titles, bullets, descriptions, backend keywords, the Item Highlight, images, and product facts such as ingredients, diet tags, nutrition, item weight, counts and size can be changed through a preview you approve. The agent shows you the before and after and any validation issues from Amazon, and commits only after you say yes. Lists such as bullets and nutrition are always replaced in full, never half-sent, and you confirm label facts against the package. Variations, condition, price and offer data stay in Seller Central.

- **Subscribe & Save metrics for a whole catalog, not one call per product.** With the old Subscribe & Save reports removed by Amazon, the agent now pages per-product performance and, for seller accounts, forecast (units and revenue at 30, 60 and 90 days) across a whole catalog, and knows that account-level history reaches back two years and daily detail is limited to 31 days per request.

- **Claude can run the AMC app's tested reports and quote the app's own numbers.**
  Ask a question an AMC app report answers (new-to-brand customers, cost per new
  customer, audience overlap) and Claude runs that report for your advertiser with
  the same query, definitions and country as the app, then answers from the app's
  tiles and tables with a link to the run. The run shows in the app's Reports list
  as "Run from Claude" with your name, so your team can open, share or re-run it.
  A run is started once: if its answer is lost on the way back, Claude asks you to
  check the Reports list instead of starting a second one. When no report fits,
  Claude writes its own AMC query and says so. New commands: `mixshift amc reports`,
  `mixshift amc report run`, `mixshift amc report get` and `mixshift amc report csv`.
  When a report says what its rows leave out (spend and impressions no row
  holds), Claude passes that note on with the totals.

- **New: a shared dashboard of every brand you manage (Portfolio Dashboard, beta).**
  Set it up once and your team gets one page, shared through Claude with your
  organization, that shows what needs attention across all your brands and accounts:
  data that stopped, sales or ad spend outside the normal range, ACoS or TACoS over
  target, best sellers out of stock or low on cover, Buy Box share, slow movers,
  suppressed listings and account health, with each brand's recent team activity.
  Vendor Central accounts show ad figures only for now. The person who sets it up
  schedules the daily refresh, which runs on their computer while the Claude app is
  open. Account managers can filter to their own brands, every alert comes with a
  prompt to dig in with Claude, and you change any brand's alert rules by asking. It
  only reads your Amazon accounts and never changes them. When a best seller runs out
  of stock or gets suppressed, it notes that on the brand's timeline, with the dates,
  so later reports can explain the dip.

- **Plan a month of DSP that measures what it adds.** Say "plan DSP" and the new
  DSP plan skill walks the work with Amazon Marketing Cloud: it checks you have
  the AMC datasets it needs (and where to subscribe if not), reads what your DSP
  account already runs, checks where past DSP actually served, sets the bar from
  your own margins, profiles your customer pools and the traits that set buyers
  apart, and writes a plan page that leads with the bottom line. It builds the
  AMC audiences behind each line, plus one holdout that shows what DSP added,
  and creates them only after you confirm the preview. Longer optional steps
  say how long they take before they run.

- **Claude can now build Review Requests and Full-Funnel campaigns (beta).** The
  Amazon Ads skill gives the order (campaign, ad groups, targets, ads), previews
  every change before it is made, and reads back what Amazon created before any
  retry. Review Requests ads go through `sp.create_review_request_ads`, never
  `sp.create_product_ads`, which fails on every item in a Review Requests ad group;
  each ASIN is one `ads[]` item, and many may share one ad group. Review Requests is
  a US beta at Amazon: the advertiser account has to be enabled for it, and a
  product with 1,000 or more ratings is not eligible. Full-Funnel campaigns use the
  `ff.*` operations. Neither has been built through MixShift on a live account yet,
  and the request shapes follow the Amazon specification, so the skill has you
  create one small set (including one parent and one child ASIN for Review
  Requests) and read it back before a larger build.

### Changed

- **Shelf tracking sets can now read up to 7 results pages a day, up from 5.**
  `mixshift shelf tracking create --pages` takes 1 to 7, so daily rank
  tracking reaches further down the search results. Each extra page adds up
  to one call a day per keyword, zip and view against the monthly shelf
  allowance. On-demand `shelf search` stays at 5 pages.

- **A sub-brand's TACOS uses that brand's own sales.** When a brand is one
  label inside a shared Seller Central account, the daily health check, the
  monthly report, the Report Max brief and the portfolio scan now divide that
  brand's ad spend by that brand's sales, read SKU by SKU from the Business
  Reports by SKU data and each SKU's brand label. They used to divide by the
  whole account's sales. Each figure says it is SKU-level, shows how much of
  the account's sales carry no brand label, and is marked ACCOUNT-WIDE, with
  the reason, when a brand-level figure cannot be built (for example on a
  Vendor Central account or when the brand has no ads label).

- **Settlement dates now say which time zone they are in.** In settlement data, `Posted-date` is the UTC calendar date Amazon gives a posting, while `Posted-date-time` and the settlement start, end and deposit dates are the date in your agency's own time zone, and none of them carries a time of day. The settlement table's description now says this, so a total by day names the calendar it is cut on, and Claude points to the Finances API from Amazon when the time of a posting matters.

- **Who you are comes only from your own sign-in, never from a typed address.**
  `mixshift auth login`, `auth device-init` and `auth device-poll` ignore
  `--person-label` and say so in one line: a typed work email is no longer sent to
  the sign-in page and is never saved or reported as you. Sign in as yourself with
  your Google or Microsoft work account. Help text, the sign-in steps and the docs
  no longer point at a shared team login. When you send feedback, Claude now checks
  that you are signed in first and offers to sign you in, so MixShift can see who
  sent it and reply; you can still send it without signing in.

### Fixed

- **The Brand Context page shows the monthly budget from your brand context.**
  Set a brand's monthly ad budget as `goals.monthly_budget` in its brand
  context, next to its monthly sales target, and the page shows that value. The
  page used to show an old account budget that no longer updated, or nothing.
  When the brand context has no budget, the page now says "not set yet" instead
  of showing the old value.

- **The featured offer check no longer blames delivery when you were not slower.**
  It used to report every loss to a seller who was not cheaper as "lost on
  delivery promise", even when you promised faster delivery. It now compares
  your delivery promise and the winner's at the same zip, using the earlier of
  the fastest and free-delivery dates for each, so a seller who shows only a
  free-delivery date is counted too. A loss that neither price nor delivery
  explains is reported as "lost, not explained by price or delivery", with
  both sellers' days and the zip.

- **A sign-in your organization refuses now says why.** When an organization
  requires everyone to sign in as themselves, a sign-in started with a shared
  team login now stops with a message saying so, and Claude helps you sign in
  with your own Google or Microsoft work account, instead of reporting that the
  code expired. If MixShift briefly cannot check your organization, the sign-in
  says nothing was signed in and to try again in a minute.

- **Report Max quotes Seller Central stock.** The brief now reads sellable units,
  inbound units and weeks of cover for Seller Central accounts from the figures it
  already pulls, one count per FBA pool, instead of a separate stock query.

- **Long ids in a request body are no longer rounded.** An 18-digit campaign, ad
  group, keyword or target id written as a plain number in `--body` or
  `--body-file` (on `ads call`, `amazon call` and `walmart ads call`) used to be
  rounded before it was sent, so Amazon or Walmart could answer "not found" or
  silently match nothing. Such ids are now sent with every digit exact. Ids
  written in quotes were never affected.

- **Ads changes show on the brand timeline again after a sub-brand
  promote.** Once a sub-brand was promoted out of a brand, both brands listed
  the same seller account, so an Ads change committed from the CLI for that
  account was left off the timeline. It now goes to one brand by the same rule
  the server uses: the brand that reads the whole account, or, when every
  brand on the account reads only its own label, the brand that was set up
  first (the one the others were promoted out of). Two brands that both read
  the whole account still get nothing, as before.

## 0.8.25

### Changed

- **Everyone signs in as themselves, and signing in no longer asks for your work email.** MixShift organizations no longer share one team login: each person signs in as themselves with Sign in with Google or Sign in with Microsoft. Say "sign in to MixShift" and you get a sign-in link right away; the sign-in page works out who you are, so Claude no longer asks for your email first. The sign-in code now always comes with the link, because Google and Microsoft sign-in ask for it at the end. Someone with a work account on their organization's company domain who is not on its list yet can ask for access from the page that turns them away.

- **Heads-up: past per-ASIN traffic is being filled in, so per-ASIN sessions and page views will rise.** The SKU-level Sales and Traffic report from Amazon lists an ASIN only on days it had an order, so days with sessions but no orders were not in per-ASIN traffic in MixShift data, while account totals always had them. Since December 9 the daily pull adds those days from the child-ASIN report as rows with a blank SKU and zero units, and a one-time fill back to January 1, 2026 started on December 11 and runs on weekday evenings until each account's history has landed. As it lands, past per-ASIN sessions and page views rise, and rates built on them, such as unit session percentage, go down, because the added days carry traffic but no orders. Rows for a real SKU do not change, and account totals do not change.

- **Claude names the AMC app report behind a number you ask for.** When the advertiser is set up in the MixShift AMC app and one of its reports already gives the number, Claude says which report and which new-to-brand definition it uses, and still answers with that definition if you want it here. When its own query uses a different definition, it says so, so two numbers that sound alike are not compared as if they were the same.

- **AMC answers now keep to one country.** An AMC instance covers a region, so a
  US brand's instance can also hold its Canada data. Claude now filters every
  report query to the country you mean, still counts page views and
  add-to-carts, never adds amounts in different currencies, and says which
  country and currency the numbers cover.

- **Claude now says how far back Full-Funnel and Review Requests history goes.** In MixShift data, these two campaign types go back to when they first became available for your account (an account added more recently may start later). Claude reports a month before the first one MixShift holds as having no rows for them, not as zero spend, and no longer suggests that history stops about 60 days before your account was loaded. They are loaded at campaign level only, so ad group, keyword, target and search-term views still leave them out.

- **Checking many listings now uses the paged search, not one call per SKU.** The
  retail skill used to leave an assistant free to read each SKU with its own
  listing call, which for a catalog-sized check ran past the request limit and
  failed most calls as rate-limited. It now points a many-SKU check at the paged
  listings search (20 SKUs per call) and says to wait out a rate limit instead of
  resending the same call.

- **A query that times out now also suggests a MixShift skill.** When a data query runs past the 60-second limit, the guidance now names a MixShift skill whose library query already answers the question, beside a shorter date window and fewer sellers.

- **The privacy page now says how MixShift uses your activity to help you get set up.** If someone looks stuck partway through setup, MixShift may send them a service email offering help. Those emails are about your own setup, not marketing.

### Added

- **DSP builds now set the country on every video, audio and streaming TV line item, and ask how location is read.** Amazon no longer applies the advertiser's country by default to those line items, so one built without a location could serve and spend abroad. The launch plan now asks for each line item's country and its location basis (real-time location only, or real-time plus other signals). The build adds the country target, and the line item is not switched on without it. When a preview, the readiness check or a report shows a line item with no country set, or one already spending outside the advertiser's country, Claude shows where and how much and offers a fix you confirm first.

### Fixed

- **Sponsored Brands search terms now include theme targeting.** Search terms that came from Sponsored Brands theme targets ("keywords related to your brand" and "keywords related to your landing pages") were missing from MixShift search-term data, so Sponsored Brands search-term spend came in below campaign spend, by up to about a quarter on accounts that rely on themes. They now load every day, and the last 60 days (as far back as Amazon keeps this report) were filled in. Search-term data before early October 2026 still leaves theme traffic out and cannot be filled, so a jump in Sponsored Brands search-term spend or sales around early October mostly reflects this fix, not a change in performance. Campaign-level Sponsored Brands numbers were never affected.

- **Creating an FBA inbound plan now takes each SKU's label and prep owners from its prep details.** The skill's example used to name you or your team as the label and prep owner for every SKU, so Amazon could refuse the whole plan for a SKU that needs no label or no prep. Your assistant now checks each SKU's prep details first and uses the owner Amazon allows, asking you only when more than one is allowed. When Amazon still refuses a plan for missing package dimensions, dangerous-goods information, a missing prep category or storage capacity, it now says what that means and what to do next.

- **Asking for a brand's context by its name no longer ends in an internal error.** `mixshift brand context resolve` now takes a brand's display name with a space in it (such as "Acme Home"), in any case, as well as its slug. When the name matches no brand, or more than one, it stops with a usage error that lists the slugs to pass instead, rather than an "unsafe brand slug" crash. A slug works exactly as before.

- **`mixshift context status` now names every brand your team's store holds, not only the
  ones set up on this computer.** A brand with no folder here, whether retired or simply never
  pulled, used to be left out without a word, so it could look gone while the server still kept
  it. Status now lists each one with its state (`on the server only` or `retired`, with who
  retired it and how to bring it back), prints how many brands are local and how many are on
  the server, and still lists the server's brands when nothing is set up locally. With `--json`
  these come back as `server_only` and `brand_counts`. Bulk `context sync`, `pull` and `push`
  name the same brands they skip.

- **The daily health check no longer reads a partly loaded day as a spend collapse.** When fewer campaigns than usual have loaded for a campaign type on the analysis day, the check now says the data is incomplete for that campaign type and names the dates, shows that day's spend, ad sales and ACoS as unavailable instead of $0.00, and makes no spend, ACoS or TACoS call for it. A new completeness check compares each campaign type's campaigns per day with its own last two weeks, so it also catches a gap that builds over several days rather than dropping to zero at once.

- **Reading one DSP campaign or line item by id now has a documented, working
  body.** The DSP skill shows that `dsp.list_campaigns` and `dsp.list_ad_groups`
  take their id filters as plain arrays (`"adGroupIdFilter": ["<id>"]`), unlike
  the `dsp.query_*` reads, and lists the body keys each accepts. A wrong shape or
  an unknown key is now refused with a message naming the field, instead of
  coming back with one unrelated row that looks like the answer.

- **A wrong column name on four more tables now comes with the right one.** When a data
  query names a date, name or money column that does not exist on `campaignmetric`,
  `keywordtargetingmetric`, `mws_inventory_health` or `asinmetric` (for example
  `ReportDate`, `SnapshotDate`, `TargetingText` or `DailyBudget`), the check that stops it
  before it is sent now says which real column to use, and the table's description names
  its date, name and money columns.

- **Keyword bid review no longer cuts a keyword's bid on one unlucky click.** A
  keyword with no orders in the last 30 days is now a bid-cut candidate only once
  it has enough evidence: at least 10 clicks and spend of at least twice what one
  order should cost at your ACoS target. Below that it goes to a new Watch List
  with no bid change. You can set both numbers on the skill's confirm card. A cut
  is also skipped when the keyword's last 7 days of spend are already under half
  its 30-day pace, and made smaller when they are under that pace, and the row
  says which.

- **Keyword bid review now says how much of your ad spend it covered.** The review looks at Sponsored Products and Sponsored Brands keywords only. Its header and Bottom Line now state the share of the last 30 days of spend on enabled campaigns that it reviewed, and the share it did not (such as auto targets, product targets and Sponsored Display), with the amount on each. On some accounts most spend sits outside keywords, so a verdict on the keywords alone is not a verdict on the whole account. The keyword tables, recommended bids and verdict are unchanged.

- **A labels search that keeps paging after the last page now stops with a plain message.** Passing `null`, `none` or an empty value as `--cursor` (what a script does when it feeds the last page's empty `next_cursor` back in) is now refused on your machine with "There is no next page", before any call, in `labels search`, `drift` and `changes`. A cursor from another account or search now fails with a message that names the cause and says to start again without it, and the `mx-labels` skill tells your assistant to use `--all`, never to write its own paging loop, and to stop at the first failure.

- **A data pull that finds nothing now says so instead of reporting success.** When
  every query in a skill's data pull comes back with no rows, the pull used to say
  "Prefetch complete" and the skill carried on as if it had data, so you got an
  empty result with no explanation. It now says the pull found no data, names the
  empty queries, and lists what to check (brand and account, date window, whether
  the data source is turned on and pulled, account type). The search term data pull
  and search term harvest stop there and tell you, rather than reporting an empty
  analysis as done. A pull where only some queries are empty still runs, and now
  names the empty ones.

- **A query the warehouse refuses for a bad value now says what kind of error it is.** A wrong date literal, a GROUP BY that does not cover a selected column, or a LIMIT inside an IN subquery now fails as `query_invalid`, and a bad date or time value names the literal. When one literal holds two dates, such as `'2026-10-01 2026-10-18'`, the message says to quote each date separately, so your assistant fixes the query instead of running it again.

- **A report that Amazon cancelled now shows that it was cancelled.** Amazon cancels a report, usually without saying why, when it has no data for the request and window (or when a report it allows once in a set period was already requested). The plugin used to show the same failure line for that as for a report Amazon could not generate. It now prints the status under the failure (`status: CANCELLED`, or `report_status` and `reason` in `--json`), and Claude tells you what a cancellation usually means rather than reporting an access problem.

- **Checking on an Amazon report with something that is not a run id now stops at once.**
  When `report start` failed, an agent could carry on and check the report with a word
  it read off the screen, such as `None` or `IN_QUEUE`, and get back a blank "not found"
  over and over. `report poll` and `report get` now refuse anything that is not a run id
  before contacting MixShift, and say where the real one is: the `run_id` that
  `report start --json` returns, or, if it returned none, the start error to read instead.

- **The runaway spend check no longer lists keywords that spent pennies with no
  orders.** Its zero-conversion list compared each keyword only with its own
  average, so a keyword that usually spends cents a day was flagged for spending
  under a dollar, and an ordinary zero-order day counted as a problem. A keyword is
  now listed only when it spent at least 5 yesterday (in your account's currency)
  and its clicks would normally have brought in at least one order at its 30-day
  conversion rate. Both numbers are on the calibration card, where you can change
  them, and the report says how many keywords fell under them. The spend and ACoS
  spike check now uses your account's sensitivity settings the way they are
  stored, as percentile levels applied across your keywords, and it also leaves
  out keywords under the spend minimum (skill 0.3.2).

- **A scheduled task's usage settings now come from its own MixShift folder.** When a scheduled task's first step finds your MixShift folder in a fresh session, or a command is pointed at a folder with `--data-dir`, the plugin's usage events and the once-only usage notice now use that folder's settings. Before, a folder where you had turned usage tracking off could still send events, and the usage notice could show again on every scheduled run.

- **A cancelled seller feedback report now reads as good news, not a failure.** The seller feedback
  report from Amazon holds only negative and neutral (1 to 3 star) feedback, and Amazon cancels it
  when there is none in the window. When the report comes back cancelled, Claude now says there was
  no negative or neutral feedback in that window, instead of calling it a failure or an access
  problem, and does not retry it.

- **A numeric warehouse SellerID given to `--seller-id` on `amazon call`,
  `ads call`, `ads upload-image` and `amazon report start` / `run` is now
  refused before anything is sent.** These commands take the AmazonSellerID
  (merchant token) there, and no merchant token is all digits, so a number
  used to reach the service and come back as `merchant_not_found`. The CLI now
  stops with the rerun to use instead (`--legacy-seller-id <the same number>`),
  and each command's `--help` says the warehouse id goes in
  `--legacy-seller-id`. The SP-API, report, Ads and data-explore skills say the
  same.

- **Settlement queries are steered to the date column that is fast.** `spapi_settlement`
  has three date columns, and a filter on `Posted-date` or `Deposit-date` reads the whole
  table, so fee and settlement audits on large sellers could run into the 60 second
  limit however short the date range. `mixshift data describe spapi_settlement` now says
  to filter on `Posted-date-time` with the numeric seller id, one month at a time on large
  sellers, and notes that `Posted-date` can fall one day later, which can move rows near
  a month boundary.

- **Sharing a skill now sends its web and template files, and says what it left out.** `mixshift share-skill` used to drop a skill's .html, .css, .svg, .xml and template files as "not text". They are now sent when they are plain text. Files that are left out are named with the real reason (not text, too large, over the size cap, a skipped folder, or a possible secret), and the preview says when a file-count or size cap cut the list short. Dotfiles such as `.env` and key or credentials files are never sent. Pointing at a .zip or .skill file now tells you to unzip it and point at the folder, instead of "Nothing to share".

- **`mixshift timeline list` now shows how many items a committed Ads change touched.**
  The summary line for a commit used to count the campaign, ad group and keyword ids
  found in the request and label that number as the item count, so 70 keywords added
  across 9 ad groups read as `keywords×18`. It now shows the number of items in the
  change set (`keywords×70`). Older entries recorded before the item count was stored
  show their id count as `refs×N` instead, so it is not mistaken for an item count.
  Nothing stored on the timeline is changed.

- **Brand context and timeline events no longer split across two names.** `mixshift context push --brand` and `mixshift timeline add --brand` now check the slug against the brands your team has registered before writing. A slug that is not registered (for example one made from a brand's display name) is refused, nothing is written, and the message names the closest registered slugs. A display name with a space in it, in any case, writes to its registered slug. If the brand really is new, add `--force` to write anyway. Pushing every brand at once now skips folders that are not registered and names them in one warning.

- **The "Updated" notice shows once per real update, even with two copies installed.** When
  an older and a newer copy of the plugin both run on one computer (for example an
  automation pinned to an older version next to your own up-to-date copy), switching between
  them used to show "Updated" again each time the newer copy came back. It now shows only the
  first time the newer version runs, and running the older copy no longer resets it.

## 0.8.24

### Added

- **Sub-brand reports in Report Center 2.0.** In an account that holds several brands, open one brand's retail, traffic and Sponsored Ads figures on their own at https://reports.mixshift.ai, save that as a view, and make a read-only share link for each brand in one step. Moving around a report is easier too: one Views & share menu on every report, a breadcrumb back to Reports, links to each section, a report menu that says what each report shows, and Vendor reports that open with one row per item. Report Center 2.0 still only reads data.

- **Claude can add a new logo or custom image to your Creative Asset Library from a link.** Give Claude an https link to a PNG or JPEG and the name it should have, for example "Using MixShift, add this logo to the Creative Asset Library for <brand>: <link>, named <name>." Claude downloads and checks the image first and shows you its type, size and dimensions and any asset that already has a similar name; nothing reaches Amazon until you say yes. An image added this way is shared with everyone on that ad account and cannot be removed from MixShift, so add only images you want to keep there. Video still goes in through the Amazon Ads console.

### Fixed

- **Signing in from a remote or cloud session no longer hangs.** In Claude Code on the
  web, the claude.ai app, Cowork or an SSH shell, your browser cannot reach the machine
  the session runs on, so `mixshift auth login` used to wait on a browser sign-in that
  could never finish. It now gives you a link and a code instead, and says why. On your
  own computer the browser sign-in stops after 5 minutes and tells you what to do next
  (sign in with a code, or run it again), rather than waiting with no end. In chat, say "sign in to MixShift", open the
  link, and enter the code.

- **The monthly report for a past month now compares the right months.** A report for last month that you ran this month used to compare this month so far, last month, and this month a year ago. It now compares the month you asked for with the month before it and the same month a year earlier. If you do not name a month, the report covers the most recent complete month and says which one it picked.

- **The monthly report now loads revenue and units alongside the ad figures before it starts.** TACOS and month-over-month revenue comparisons come from the same prepared data on Vendor Central and Seller Central accounts.

- **Seller Central monthly reports now include the same month a year earlier.** Year-over-year ad and revenue comparisons used to come up empty on Seller Central accounts. A month with no data is reported as no data, not zero.

- **A monthly report run on the 29th to 31st no longer picks the wrong months.** On those days the prior month, the month end, or the month a year earlier could come out a month off (for example, a run on December 31 compared December with December).

- **The Vendor Central monthly report now builds ad totals from daily campaign data, like every other report.** Totals now include every campaign type MixShift holds, not only Sponsored Products, Sponsored Brands and Sponsored Display, so they can differ slightly from earlier monthly reports. Setup no longer checks for a monthly rollup table.

- **Claude in Cowork no longer tells you MixShift is not installed when it is.** In Cowork the `mixshift` command is never on PATH and each new conversation starts signed out, and Claude could read either one as a missing plugin, CLI or connector. It now looks for the plugin's CLI to the end before saying it cannot find it, treats "No credentials found" as a sign-in and sends you the sign-in link, and no longer points Cowork users at the remote connector. The FAQ has a new entry for this; the quick fix is to say "sign in to MixShift".

- **Budget Balance no longer recommends a raise for campaigns that had budget left over.** It read the time-in-budget figure Amazon reports backwards: a campaign that stayed within its budget most of the week could count as budget-capped and land in the raise list, and one that ran out of budget most of the week missed that signal. A campaign now counts as capped on that figure only when it stayed in budget less than half of the last 7 days, and its reason says so ("in budget only 30 percent of the last 7 days"). Earlier raise lists may have included campaigns that were not budget-capped: before acting on one, check the raises whose reason cited time in budget rather than days at 90 percent of budget.

- **Keyword bid health no longer flags keywords under your ACoS target for a bid cut because of how the thresholds were described.** The scale and pullback thresholds are ACoS levels: a pullback of 45 means keywords above 45% ACoS. The brand template used to describe them as a percent above or below your target and filled both in at 50, so brands that followed it could see many keywords under target listed for a cut. The template now describes them as ACoS levels and leaves them unset, so the skill uses your target x 0.7 to scale and x 1.5 to pull back. When saved thresholds look like offsets (scale at or above pullback, or pullback below your target), the calibration card shows a warning and asks you once to fix them or keep them. Your values are never changed for you.

- **The daily health check now lines up ad spend and sales on the same days for Vendor Central accounts.** Vendor Central sales arrive a few days late, and how late varies. The check used to assume a fixed delay, so on many days it compared ad spend with sales from different days, and month-to-date counted spend for days whose sales had not arrived yet. Now ad spend and sales for the 1-day, 7-day, 30-day and month-to-date windows cover the same days, each ending on the latest day Vendor Central sales data has arrived for. Seller Central reports are unchanged.

- **A report that Amazon is limiting is no longer requested again and again.** When Amazon limits how many reports an account can request, `mixshift amazon report run` now stops at the first refusal and says so, instead of asking again until it timed out. Asking again that soon was refused too and kept the account at its limit. Wait before you run the report again. A report that has already started is still waited on as before.

- **When the small limit Amazon sets on one kind of report is full, Claude now tells you why and waits.** Amazon lets only a couple of its older-style (v1) reports run at once for the whole MixShift application, so that limit is shared by all MixShift customers and the report in the way may not be yours. Claude now says this in plain words, then waits and tries again for up to about 15 minutes instead of failing, creates these reports one at a time, and no longer suggests deleting reports to make room (deleting does not free a place right away).

- **Claude builds Sponsored Brands product collection ads the way Amazon now accepts them.** Claude creates the ad group, then the ad, and only then its keywords or targets, since Amazon can refuse targets in an ad group that has no ad yet. Each ad needs at least 3 products and a headline of 32 characters or fewer, and it can land on your Store or on a product list that needs no Store, but not on a product detail page. Custom images are left out: Amazon accepts them on this ad type and then drops them without saying so, so Claude tells you an image cannot be added this way. The preview now flags too few products, a long headline, a product detail landing page and a custom image before anything reaches Amazon.

- **Asking for a new sign-in link now says it replaced the earlier one.** Each new sign-in
  request replaces the code from the one before. You are now told plainly to use the new
  link, or to say so if you already finished signing in on the earlier one (that sign-in
  is still collected), and checking an old code says it was replaced instead of only that
  it expired.

- **Seller Central FBA stock totals now count each pooled unit once.** When several of your SKUs share one stock pool, Amazon delivers that pool's full quantity on every SKU row. Claude now takes the pool's quantity once per day when it adds up FBA stock for an ASIN or an account, so stock totals count each unit Amazon holds for you once.

### Changed

- **Builders can change rank tracking too.** A person with the Builder role, signed in to MixShift as themselves, can now create, edit, pause and delete your organization's rank tracking sets, as owners, admins and managers already could. The shelf skill, `mixshift shelf tracking` help and its messages now say so.

- **Claude describes a new AMC lookalike audience the way Amazon actually stores it.** A lookalike reads back with a weekly refresh even though none was asked for, because Amazon sets that itself, and its name comes back with "AMC " in front. Claude now says so instead of reporting the refresh as your setting, does not add a second "AMC" to the name, and finds the audience by its stored name or id. The "keep it current" window setting is accepted on lookalikes.

- **Full-Funnel and Review Requests ad spend is coming to MixShift data, and Claude uses it where it is loaded.** We are adding these two campaign types to MixShift data account by account. Where an account has them, Claude counts that spend in totals, ACOS and TACOS without requesting a separate report. Until your account is loaded, totals for an account that runs these campaigns can still read low, and you can still ask Claude for Full-Funnel spend on demand.

- **Usage events now carry your sign-in.** When you are signed in to the same MixShift service the plugin reports to, your usage events carry your sign-in token, so MixShift can attribute them to you once its check is switched on. Nothing changes in what you do or see, events still send when you are signed out, and the privacy page describes it.

## 0.8.23


### Added

- **Read and change the labels on your items and campaigns by asking Claude.** Labels are the fields you use to organize your items (ASINs) and Amazon campaigns: Item Group, Brand, Item Label 1 and 2, and Tags 1 to 4 on both, plus Nickname and Parent ASIN on items and Manager and Objective on campaigns. Ask things like "Using MixShift, which item label fields do we have, and what is each one named?" or "Using MixShift, set Item Label 1 to Spring for these ASINs". Claude looks the labels up first, then shows a preview of exactly what would change, and nothing changes until you say yes. Every change made this way records who made it and can be undone, and the Legacy platform's screens show it within a few minutes. An item change reaches every marketplace of the merchant and cannot be limited to one marketplace; a campaign change reaches its one marketplace. One change can cover up to 1,000 items or campaigns, counting an item once for each marketplace it reaches. Scripts and automations can do the same with the `mixshift labels` commands, the REST API or the MCP tools. Labels are being turned on account by account. If yours is not on yet, say "Using MixShift, ask to turn on labels for our account" and MixShift will turn them on and let you know. The guide is at https://mixshift.ai/knowledge-base/labels.

- **Heads-up: Full-Funnel and Review Requests ad spend is not in MixShift totals yet.** For an account that runs Full-Funnel or Review Requests campaigns, ad spend in Report Center, Report Center 2.0 and the other MixShift reports built on our warehouse reads low, and so does the TACOS built on it; ACOS leaves these campaigns out. Amazon sends Full-Funnel campaigns in the unified report, not in the reports MixShift loads today, and we are looking at how to bring them in. Until then, Claude says so when a spend total, ACOS or TACOS matters, and you can get Full-Funnel spend on demand: say "Using MixShift, what was our total ad spend last week, including Full-Funnel?" and Claude requests it from the unified report, which can take several minutes. Amazon does not send Review Requests spend in any report MixShift can pull yet, so MixShift totals cannot include it for now.

- **Claude can now find your Creative Asset Library images by name and build
  Sponsored Display creatives.** Ask for a logo or image by name and Claude
  looks for it in the library of the merchant whose brand owns it. Amazon
  returns only the newest assets in a library, so in a large library an older
  image can be out of reach: Claude says when only part of the library was
  searched and asks you for the image's id instead. For Sponsored Display it can list
  creatives, preview one before it is built, create or edit the headline,
  logo and custom images on a creative, and tell you why a creative was
  rejected. Creative changes preview first and wait for your confirmation,
  like every other ads change, and Claude builds one creative and checks it
  before the rest.

- **Build an AMC lookalike audience.** Ask the
  Amazon Marketing Cloud skill for a lookalike of a seed audience, such as your
  high-value buyers, and it builds one: the seed query picks the shoppers to
  resemble, you choose how close or how broad (Most similar, Similar, Balanced,
  Broad or Most broad, the same choices as the AMC console), and Amazon models
  new shoppers like them and activates the audience on your DSP advertiser. You
  see a preview first and confirm, as with other audience changes. A lookalike's
  seed window is at most 90 days, the limit in the AMC console: a longer
  window is refused with the limit, and the skill tells you what a shorter
  window means for your seed.

- **Move a DSP line item from a seed audience to its lookalike.** Once an AMC
  lookalike is ready, the plugin can swap it onto a line item in place of the
  seed audience, keep your exclusions, and set the line item to target exactly
  the audiences you chose, so DSP does not widen the lookalike again. It writes
  down the line item as it was first, so the change can be put back, and each
  step is a preview you confirm. The skills also explain how DSP combines
  included and excluded audiences on a line item.

- **Manage your rank tracking from the plugin.** `mixshift shelf tracking list` lists the keywords your organization tracks, with each set's calls a day and the projected monthly use against your shelf allowance. Owners, admins and managers can create a tracking set, add and remove tracked keywords and ASINs, and pause, resume or delete a set; in chat, say "show my tracked keywords" or "add trail mix to my rank tracking". Every running set uses keywords x zips x views x pages of the monthly shelf allowance each day, and a change that would take the projected use past the allowance is refused with both numbers; reading the rank history stays free. Pausing a set stops its daily cost and keeps its rank history readable. Changes need a person's sign-in; anyone else can still ask MixShift to track a keyword.

- **Rank history now tells "not in the top N" apart from a missed day.** `mixshift shelf rank-history` used to show nothing on a day your product held no position in the stored pages, which looked like a skipped observation even though that day was observed. Each ASIN now shows how many observed days it ranked on, lists the days it was observed but not in the top N (N is how deep that day's results went), and names any day with no snapshot as "no observation".

- **See it before shelf checks run out.** When your organization is running low on its monthly shelf checks, `mixshift shelf usage` and `mixshift shelf tracking list` now print a "Heads-up:" line with how many checks are left, when the month resets, and that rank tracking pauses at the limit. Nothing changes while you have plenty left; reading stored rank history stays free.

- **See which plugin copy is running, and catch a broken `mixshift` link.** A machine keeps each version the plugin host ever installed, so the first `cli.js` a search finds can be an old one. `mixshift cli locate` prints the path of the newest copy and `mixshift cli locate --list` shows every copy with its version. `mixshift doctor` has a new `CLI copies` section that says when this session is running an older copy than the newest installed one, and it names a `mixshift` link on your PATH (for example in `~/.local/bin`) that points at a plugin folder that was moved or removed, with the command to remove it; doctor only reports and never deletes anything. A scheduled task's `mixshift task preflight` now prints a `plugin: vX.Y.Z` line (and a `version` field in `--json`), so a run on an older copy is visible in its output. `mixshift --version` (or `-V`) prints just the running version.

### Changed

- **The privacy page now covers the release newsletter.** We email plugin users a
  weekly note on what shipped. The privacy page now says how your work email gets on
  that list (people using the plugin, never shared team logins), that Mailchimp sends
  it for us, and that unsubscribing is permanent.

- **The Walmart skill now says Walmart Connect.** Walmart Connect is the name Walmart
  uses for its ads business, so the skill, its demo and its help text now use it. Say
  "demo Walmart Connect" to see the demo. Nothing else changes: the phrases you
  already use still work.

### Fixed

- **Credential messages now send you to the page you can use.** When a service
  credential is rejected, when `mixshift task` finds a stale credential, or when a
  setup code fails, the message now points to Machine credentials
  (https://build.mixshift.ai/credentials) first, and to mcp.mixshift.io/admin only
  for organizations that still sign in with one shared team login. People who sign
  in with Google or Microsoft cannot reach `/admin`, so the old pointer left them
  with nowhere to go. On Machine credentials, the person who made a credential can
  rotate its secret without downtime: both secrets work until they confirm. The
  sign-in, scheduled task and FBA inbound skills now say the same, and the inbound
  skill adds that only an owner or admin can grant shipment write access. Report
  Max now says a run counts as usage and is not a charge per run, the same as the
  forecast skill.

- **An AMC audience preview no longer shows settings that would be ignored.**
  Creating or fixing an AMC audience now refuses any setting that kind of
  audience does not take, in the preview too, and lists the settings it does
  take. Before, a lookalike setting added to a rule-based audience appeared in
  the preview as if it counted, and confirming would have built a plain
  rule-based audience. Fixing a failed audience in place now sends the whole
  audience back, as Amazon requires, instead of only the changed settings.

- **Listing edits through `amazon call listings.patch_listings_item` now reach
  the preview, and a change set is checked before it is sent.** Before, the
  change set you passed with `--body` or `--body-file` never arrived, so every
  try, even on one SKU, was refused with "requires a changeSet". Pass the change
  set with `--change-set-file` (a body holding it still works) to get a preview.
  A change set holds 1 to 10 items (split more SKUs into several change sets)
  with at most 20 patches per item, and nothing beside `items`; one outside
  these limits is refused with the reason and nothing is sent. The limits are in
  `amazon call --help`. Where you can write listings, commit that preview with
  `--commit --change-set-id <id> --approved-change-set-hash <hash>`, both taken
  from the preview; a body whose `mode` is `"preview"` is not turned into a
  commit by `--commit`. Search terms (`generic_keyword`) and titles
  (`item_name`) are among the attributes you can change this way.

- **ACoS targets you set per ASIN or per SKU in Brand Context are now used.**
  Bid health, runaway spend, budget balance, the daily health check, search
  term negation and harvest, ASIN target negation and the monthly report now
  judge each product against the target you set for it, and use your brand
  ACoS target for every other product. A campaign or ad group that mixes
  products with different targets is judged on the brand target and marked as
  such, rather than split. A target written with a percent sign is read as
  written, so `"0.5%"` is 0.5% (a bare `0.25` is still read as 25%), and a key
  that is not a 10-character ASIN (for example `B0EXAMPLE1:UK`) is listed as
  "not an ASIN" instead of being kept as a target that never matches. Before,
  every product was judged against the brand target. Brands without product
  targets see no change.

- **`mixshift amazon report get` now returns a finished report without a separate poll.** Before, checking a run only with `report get` could keep answering "not ready" after Amazon had finished, until a `report poll` moved it along. Now `report get` checks the run's status with Amazon while the report is not ready yet and returns it once it is done.

- **Sign-in now records you as the person you signed in as.** If your organization
  uses member sign-in with Google or Microsoft, the plugin now saves the address you
  proved on the sign-in page, not the one you typed as a hint before it, and uses it
  in usage data from the moment you sign in. Usage data now also says whether your
  work email was verified by Google or Microsoft sign-in or typed on a shared team
  login. See the privacy page for what is recorded.

- **A wrong live-lookup operation name now tells the agent the right one.** Agents
  were guessing operation names such as `product_pricing.get_item_offers` or
  `catalog.get_catalog_item`, getting refused, and trying again several times. The
  Amazon Retail skill now lists the exact names for the common lookups (offers,
  catalog item, orders, listings, vendor orders), and a refused name shows the
  nearest valid operations, in the text output and as
  `suggested_operations` in `--json`.

## 0.8.22


### Added

- **Try Report Center 2.0, a beta preview.** Report Center 2.0 is open at
  https://reports.mixshift.ai, alongside the Report Center you use today, which
  does not change. Sign in with your MixShift account, pick a brand, platform and
  marketplace, and open Retail & Sponsored Ads Performance, Retail Performance or
  Sponsored Ads Performance for Seller Central, or Vendor Retail & Sponsored Ads
  Performance or Sponsored Ads Performance for Vendor Central. Filter by a field
  or paste a list, group tables with View by, compare with the prior period or
  the prior year, save views, share view-only links with an optional password,
  and download CSV or save as PDF. It only reads data. Some figures and features
  you are used to are not here yet, such as editable links, the Master Link and
  Sourcing figures for vendors: press Feedback in the top bar to tell us what you
  miss.

- **You can list, pause and re-bid Sponsored Brands theme targets.** The
  "keywords related to your brand" and "keywords related to your landing pages"
  targets on your Sponsored Brands ad groups can now be listed and paused,
  re-enabled or re-bid from the plugin, with the same preview-then-confirm step as
  other ad changes, instead of through a bulk file in the Amazon console. Amazon
  changes theme targets only on multi-ad-group campaigns, and refuses a theme bid
  change while the campaign has an enabled optimization rule.

- **Keyword rank over time, for the keywords MixShift tracks for you (pilot).** In a pilot, MixShift can now track keywords for your organization: once a day it takes the Amazon search results for each tracked keyword at each tracked shopper location, on desktop, mobile or both, and keeps every position on the pages it tracks. `mixshift shelf rank-history "<keyword>" --zip <zip>` reads that history back, free: per day and ASIN the absolute rank, the organic rank and the sponsored rank, with the latest position and the movement per ASIN at the top. Only keywords, locations and views MixShift tracks for you answer; for anything else the Amazon Shelf skill offers to send the tracking request ("track these keywords"). Tracking is a pilot that MixShift sets up on request. The daily observations count against the monthly shelf allowance like any other answer, and tracking pauses when the allowance runs out, until it resets or is raised.

- **The DSP readiness check now catches another order's responsive ad on a line
  item.** The creative chooser in the DSP console lists every order's
  automatically created responsive ad, so it is easy to attach the wrong one when
  you build orders first and creatives later. Each line item is now checked
  against the responsive ad recorded for its own order, a record the plugin keeps
  on this computer: a responsive ad MixShift builds is recorded for the order you
  name, and one built in the console is recorded once you confirm which order it
  belongs to (`mixshift dsp creative-map confirm`). Each computer keeps its own
  record, so on a teammate's computer the same creative shows for them to
  confirm. A creative recorded for another order fails the check with the order,
  line item and creative ids and how to fix it in the console; one nobody
  recorded is shown for you to confirm, never guessed from its name or products.
  The check only reads; it never removes or swaps a creative.

### Changed

- **Setup codes are now created at People & access.** The service setup skill,
  the `mixshift auth service-setup` help and error text, and the auth docs now
  send you, or whoever manages credentials in your organization, to People &
  access (https://build.mixshift.ai/people) to create a service credential and
  get a setup code. People & access works when your organization uses member
  sign-in (Sign in with Google or Sign in with Microsoft). If your organization
  still signs in with one shared team login, use mcp.mixshift.io/admin for now.
  If a setup code comes back unknown, expired, or already used, create a fresh
  one and retry right away.

- **Sign-in steps now name Sign in with Microsoft next to Sign in with Google.**
  The welcome steps, the sign-in guidance and the install docs now say to choose
  Sign in with Google or Sign in with Microsoft, whichever your organization uses
  for member sign-in, so people at an organization on Microsoft 365 know which
  button to choose. Microsoft sign-in is switched on organization by
  organization; if you do not see the button, ask MixShift.

### Fixed

- **Sponsored Brands batches now follow the real per-call limits.** Creating or
  changing Sponsored Brands campaigns, ad groups and ads takes at most 10 items
  per call, and product targets take at most 100. The guidance used to say 200
  for all of them, so a larger batch could be turned down in full with nothing
  created. A batch over the limit is now stopped before anything is sent, with
  the limit named, so you can split it and send it again.

- **The AMC skill no longer calls a paid table unavailable just because the instance lists no subscription label.** An instance with no `PURCHASE_RETAIL_PROGRAM` label queried the retail purchases table fine, so the label check gave a false no. The skill now settles a paid table with the table itself (its schema call, or a dry run) and reads the label for the subscription date only.

- **ASIN target negation review counts each location's lifetime results once.**
  The same product-target search-term results can reach MixShift in two tables,
  and the review used to add both, so a campaign and ad group's lifetime spend,
  sales, orders and clicks could include the same results twice. That could keep
  a losing ASIN target above the lifetime-orders floor and off the
  persistent-loser list. The review now reads lifetime figures from one table, so
  each result Amazon reported is counted once.

- **The forecast skill now says plainly that forecasts are tracked for usage, not billed per run.**
  Before your first forecast, the skill tells you the run is recorded as usage on your account
  and is not a charge per run, instead of calling it a metered cost. The forecast settings
  message and the skill notes use the same wording, so nobody reads a forecast run as a bill.

## 0.8.21


### Added

- **Walmart Marketplace in the plugin (beta): `mx-walmart-retail`, read only.** For sellers connected to your MixShift account, ask what is selling, what you have, what is inbound, how many days it will last and what to reorder, and get one line per SKU with the riskiest first (stock and days of supply need Walmart Fulfillment Services). It also reads orders by date window, items, inventory and inbound shipments, straight from your Walmart seller account. A Seller Center admin connects the seller on the web and can disconnect at any time; connections are opening account by account. It never changes anything on Walmart. The commands are `mixshift walmart marketplace sellers`, `operations` and `call`.

- **Check a DSP order before you switch it on, in one step.** `mixshift dsp readiness` runs the whole pre-launch checklist on an order: media type, goal, tracked products, real targeting on every line item and an approved creative on each, and lists what to confirm in the DSP console (an off-Amazon conversion, the responsive ad Amazon can create automatically). Each line is marked pass, fail, warn or confirm, with the ids it checked and how to fix it, so the common reasons Amazon refuses to start an order are caught before you try. It only reads.

- **"Amazon O&O and Publisher Direct only" in one step.** `mixshift dsp supply-preset` finds the third-party exchange supply Amazon adds to new DSP line items, keeps Amazon-owned inventory and Publisher Direct, and previews removing the third-party exchanges. Nothing changes until you confirm, and every removed target is kept in the change record so it can be added back.

- **Build a responsive ecommerce ad on DSP from the plugin.** The responsive ad Amazon creates automatically can only be
  switched on in the DSP console when an order is created. You can now build a responsive ecommerce ad for
  your products from the plugin instead, preview it, create it paused and attach it to a line item, where
  Amazon reviews it like any creative. A DSP ad cannot be deleted, so the plugin always shows you
  the exact ad first.

- **You are asked once which brand a DSP advertiser belongs to.** When you start work on a DSP advertiser, before the first change, the plugin checks whether a brand already claims it. If none does, it asks which of your brands it belongs to, shows you the exact change, and writes it only after you confirm, so those DSP changes show on the right brand's change log from then on. Nothing is guessed or filled in for you, an advertiser a different brand already claims is never reassigned, and scheduled runs never ask or write; they just list the advertisers still unassigned. Brand setup asks the same question for a brand that runs DSP. New commands for the same job: `mixshift context dsp-advertiser show`, `assign` and `unassign` (the way out of a wrong pick or of two brands claiming one advertiser).

- **You are asked once which brand an AMC instance belongs to.** Before the first audience create, fix or delete on an Amazon Marketing Cloud instance, the plugin checks whether a brand already claims it. If none does, it asks which of your brands it belongs to, shows you the exact change, and writes it only after you confirm, so those audience changes show on the right brand's change log from then on, instead of on whichever seller you had selected. Nothing is guessed or filled in for you, an instance a different brand already claims is never reassigned, and scheduled runs never ask or write; they just list the instances still unassigned. Brand setup asks the same question for a brand that uses AMC. New commands for the same job: `mixshift context amc-instance show`, `assign` and `unassign` (the way out of two brands claiming one instance, and how to correct a wrong pick going forward; changes already recorded on a brand stay on it).

- **`mixshift auth status` and `mixshift doctor` now show who you are signed in as.** One line gives your email and your organization, and when you signed in as yourself with Google it says "verified member" with your role. Anything your organization does not allow you to do is listed. `auth status` is read-only: it uses your saved sign-in as it is, never renews it, and while it is expired says the identity will show after your next MixShift call. `doctor` checks that your sign-in works, so it may renew it, or tell you it ended and to sign in again, as before. If the service is slow or unreachable they give up after a few seconds and say so. When a request is refused for a missing permission, the message now says the permission may be off for you in your organization and to ask your org admin (a service credential has to be granted it when the credential is created), instead of saying signed-in users always hold it; if the service says why, the message names the cause. The device sign-in shows the code as its own step, and the work email you give at sign-in is now a prefill hint for the sign-in page, not your identity.

### Changed

- **DSP builds now cover the settings that decide whether an order delivers, and the plugin checks them before turning an order on.** Building orders, line items, targets and creative links stays available; the guidance now walks the order of operations (media type, goal KPI, tracked products, product category, frequency caps, audiences from Amazon or from AMC, and the default targets Amazon adds), and a read-only readiness checklist runs before an order is set live and stops on any failure. New lookups find product categories and the DSP audiences Amazon offers, and tracked products can be listed, added and removed. "Automatically create responsive ads" and creatives other than a responsive ecommerce ad remain console-only, and the plugin says so up front. Audiences made with the AMC skill appear in the MixShift AMC Workspaces app the next time that advertiser's Audiences page is opened, when the advertiser is set up there.

### Fixed

- **A placeholder ACoS target no longer shows as confirmed.** When MixShift has no
  ACoS target on file for a brand, setup fills in 20% as a starting point. The Brand
  Context page marked that number as confirmed, as if you had set it. It now shows it
  as pre-filled with a note that it is a placeholder to confirm, and setting the target
  (even to the same 20%) confirms it. The reports and checks that judge performance
  against the target now say when it is only the placeholder and ask you to confirm it
  first, instead of flagging against a number nobody chose.

- **A slow brand context save is no longer reported as failed.** When a save took
  more than a couple of seconds to reach your team, the plugin said it could not sync,
  even though it usually went up with the next sync. It now says the save is kept on
  your computer and should reach your team on the next sync, and shows how to check it
  (`mixshift context status`). A save that really fails is still reported as a
  failure, with the command to retry it.

- **Report Max no longer drops a published forecast because of one new note from
  the forecasting app.** When some months of a forecast use sales you corrected
  in the forecasting app that differ from the warehouse, the forecast carries a note
  saying so. Report Max did not recognize that note and left the whole forecast out
  of the report. It now recognizes the note and keeps it in the internal companion
  only. A note added later that this version does not know is handled the same way,
  so the forecast still reaches the report. An unknown forecast figure still keeps
  the forecast out, as before.

- **A passing service problem during Report Max no longer reads as an account with no
  data.** When fetching the report figures failed for a moment, the error could read as
  if the account had no data for the period. Report Max now starts one fresh run, never
  works from a figures file that was not written, and if the fresh run fails too says
  plainly that the figures could not be fetched and why. The MixShift Intelligence
  commands also say that an engine error is usually temporary, and that a "no data for
  this period" answer is worth one fresh run before concluding the account has no data.

## 0.8.20


### Added

- **You can now build an FBA inbound shipment step by step from chat.** The new inbound
  skill walks you from creating the plan through packing, placement, carrier choice, labels
  and tracking, and can cancel a plan. Every fee Amazon would charge (the placement fee, a
  partnered carrier, a cancel after a carrier is booked) is shown to you exactly as Amazon
  lists it and is committed only after you confirm it, and sending the same step twice never
  charges twice. The look-up side works for everyone: plan and shipment status, tracking,
  past boxes reused as case-pack templates, and prep details. Building a shipment needs a
  service credential with shipment write access, which your MixShift admin creates; with a
  normal sign-in the skill explains what to ask for.

- **You can now build DSP campaigns and line items from a launch plan.** Describe the
  campaigns (orders) and line items you want (flights, budgets, inventory, bids, pacing), the
  audiences and other targeting for each line, and the existing creatives to attach,
  and the DSP skill builds them in the account in one pass instead of one line item at a
  time in the console. Everything is created paused, each step is shown to you before it
  is sent, and nothing spends until you turn it on, which the skill can also do once you
  have checked the build. You can also now ask which audiences a line item is targeting.
  Creating new creatives is still done in the Amazon DSP console.

### Changed

- **A catalog note now flags that Full-Funnel spend may be missing from the daily campaign table.** Full-Funnel campaigns, which are sponsored ads bought in Campaign Manager, are reportedly available only through unified reporting in Amazon Ads, so a spend total read from the daily campaign table alone can understate sponsored spend for accounts that run them. The note is hedged and tells the agent to say so when it matters.

- **Walmart ads now tell you how to connect an advertiser yourself.** Walmart approved MixShift's
  Walmart Connect integration for production, so an admin on your Walmart ad account can add MixShift as
  a partner in Ad Center (Access, then Partners, then + Add Partner) and email the advertiser ID to
  support@mixshift.io. When no advertiser is connected yet, the Walmart Ads skill now walks you through
  those steps instead of only saying to contact MixShift.

### Fixed

- **A DSP change no longer shows up on the wrong brand's change log.** DSP campaign,
  line item and targeting changes belong to a DSP advertiser, not to the Amazon seller
  you happen to have selected, but they were being filed on the selected seller's brand.
  The plugin no longer adds its own change-log entry for DSP changes. MixShift files them
  on the brand whose context links that DSP advertiser (`dsp_advertiser_id: "123456789012345678"`
  on the brand's account, written in quotes). Until a brand is linked to its DSP
  advertiser, its DSP changes stay unassigned instead of being filed under another brand.

- **Report Max keeps each brand's report history wherever you run it.** The brand's two report links, last period's commitments, the claims checked
  last time and the open watch items are now saved with your MixShift account instead
  of only on the computer that ran the report. A brief started in a fresh cloud session
  or on a new computer picks up where the last one left off, and adds this period to
  the same link your client already bookmarked. If that history cannot be found, the
  report says so and asks for the existing links before publishing, so it never quietly
  creates a second link.

## 0.8.19


### Added

- **New skill: Amazon Shelf (beta), the shelf as a shopper sees it.** Ask who has
  the Buy Box for an ASIN at a zip and with what delivery promise, list every
  seller on a listing with their prices, see where ASINs rank for a keyword
  (organic and sponsored, desktop and mobile) with badges, coupons and stock
  warnings, read the product page as it renders today, and look up who a
  third-party seller is. Public shelf observations through MixShift's service,
  never your Amazon credentials; every answer is dated and counts one against
  your organization's monthly shelf allowance (`mixshift shelf usage`). Shelf
  data is on for every organization: when the month's allowance is used up, the
  answer says how to ask for more, and the skill offers to send that request to
  MixShift for you. Say "demo Amazon shelf" for a guided walkthrough on your own
  ASIN and keyword, or "what can you do with shelf data" for the catalog.

- **New skill: Featured Offer Check (beta).** Ask "check my featured offer" and
  the plugin reads the answer Amazon gives for your ASINs, per shopper segment with
  its share of views, then looks at the shelf for every ASIN you lose: the Buy
  Box by location with the delivery promise, and the offer list. Each loss comes
  back explained (a faster promise, a lower price, no featured offer, your offer
  missing) on one page you can act on. Reads only; the shelf reads count against
  your organization's monthly shelf allowance. Say "demo featured offer check"
  for a walkthrough on your own account.

- **Amazon Shelf: ask to have keywords tracked.** Say "track these keywords for me"
  with the keywords, locations and cadence and the skill sends the request to
  MixShift; every observation is already kept and dated, so a keyword asked again
  next week is a series you can compare.

- **New skill: Budget Balance.** Ask "run a budget balance" and the plugin sorts your
  Sponsored Products campaigns into three buckets, each with a reason: raise the
  budget of efficient campaigns that keep running out of it, widen the reach of
  efficient campaigns that underspend (bids, not budget), and cut the budget of
  poor performers. No change is larger than your limit (25 percent by default)
  and no raise goes above the budget Amazon suggests. Changes are previewed
  first and applied only after you confirm that exact set; a scheduled run files
  a proposal for a person to approve. Say "demo budget balance" for a
  walkthrough on your own account.

- **Ads changes can now be proposed and approved later.** Add `--propose` to a write such as `mixshift ads call sp.update_campaigns` and the change set is saved as a proposal instead of being applied, with a title, a rationale and optional evidence for whoever approves it. A signed-in person reviews it with `mixshift ads proposals show`, approves it with `mixshift ads proposals approve` (a money change over 25% needs their explicit acknowledgment), and only then does `mixshift ads proposals commit` send it to Amazon. A proposal expires if nobody acts, and is refused rather than applied if the live values changed since it was written. This is the way for a scheduled routine to suggest budget and bid changes without ever making them.

- **DSP campaigns and ad groups can now be edited, with the same preview-first safety as Sponsored Ads.** The DSP skill can change a campaign's state, budget caps and flights (up to 5 campaigns per call) and an ad group's state, budget, dates, bid and pacing (up to 20 per call). It shows you the exact before and after, waits for your confirmation, and reports each item's result separately. Creating creatives, attaching them to ad groups and placement changes are still done in the Amazon DSP console.

- **A forecast can now count DSP spend.** `mixshift forecast settings set --scope <scope_id>
  --include-dsp on` switches an account's DSP spend into the spend its computed forecast stands
  on; the answer then reads `spend_basis: ads_plus_dsp` and names the months whose DSP spend
  joined the fit. `mixshift forecast settings show` reads the settings back, and
  `--missing-ad-spend-as-zero on|off` sets whether a month with sales and no ad rows trains as
  zero spend. The Forecast Max skill asks once about DSP, the way it asks about the budget,
  when the warehouse holds DSP months for the account. A month whose figures come from a
  correction now also counts toward the history a forecast needs.

- **Walmart ads changes now come back with a change id.** Every committed
  Walmart change, and its preview, is recorded in MixShift's change log, and
  the reply carries the record's id (`auditId`), shown in the call output.
  A committed change also returns the entities' values from before the change.
  If Walmart does not confirm a change (no answer, or the answer was cut off),
  the failure now says the outcome is unknown and carries the same id, so you
  can check the entity before trying again.

- **Campaign budget and time-in-budget history is now documented in the data catalog.** `mixshift data describe campaign_tracking_3mo` (last 90 days) and `campaign_tracking` (full history) explain the daily campaign-settings snapshot, which columns carry the budget, state, campaign type and ad format, and how to join it to `campaignmetric` for spend versus budget. `data describe` on a table the catalog does not cover now says the table can still be queried with `data query`.

### Changed

- **Scheduled tasks now cover cloud routines.** The scheduled-task skill used to
  say that cloud sessions were not supported. A routine that fires in a Claude
  Code cloud session works: the sign-in lives in environment variables, the
  plugin is installed fresh on each run, and a read-only credential is the
  default for digests. The skill now walks through that setup instead of
  sending you elsewhere.

- **The service sign-in variables have clearer names.** `mixshift auth
  service-setup` now reads the secret from `MIXSHIFT_SERVICE_CLIENT_SECRET` and
  the client id from `MIXSHIFT_SERVICE_CLIENT_ID`, so it is no longer mistaken
  for an Amazon app secret and a scheduled prompt no longer needs to pass
  `--client-id`. The older `MIXSHIFT_CLIENT_SECRET` keeps working.

- **A Report Max citation that could break on the next wording release is now flagged.** When the service serves an evidence card without its stable id, the extracted figures document used to name it by a slug of its headline with no word that the id would move if that headline were reworded. The document now marks that entry and carries a note, `report extract` prints one warning line for it, and `report validate` and `report render` repeat the warning beside the report that quotes it. Nothing fails: the citation is right today, and the warning says which one to check after an upgrade.

### Fixed

- **A call MixShift refuses before it reaches Amazon now says so, with the fix.**
  When a request has a parameter missing, one it does not take, or an
  operation name that does not exist, MixShift stops it before anything is
  sent to Amazon and says what to change. The plugin labeled these as an
  unexpected failure and the skills told the agent to try again shortly, so
  agents re-sent the identical call several times before reading the message.
  They now arrive as `invalid_request` (exit code 15) with the `fix` and the
  parameter names. Every failure the MixShift service answers on the Amazon
  and Walmart commands also says in `--json` who has to act (`source`) and
  whether retrying can help (`retryable`), and, when Amazon answered, gives
  the status, code and message Amazon gave (`amazon`). The Amazon and Walmart
  skills tell the agent not to resend a refused call unchanged.

- **A product list built from the warehouse no longer picks up ASINs the seller does not sell.** The catalog now says plainly that `seller_ASIN_list` is the Search Query Performance activation list, not a catalog (its `IsActive` means "SQP tracking on"), that `mws_items.IsActive` is empty and `InCatalog` is the listing flag, and that order-only rows can be FBA receiving placeholders for another brand's product. The data, DSP and AMC skills carry the same rule for tracked-product lists and audience ASIN sets.

## 0.8.18


### Added

- **Walmart ads in the plugin: `mx-walmart-ads` (beta).** When MixShift has connected your
  Walmart Connect advertiser to your account, ask Claude about your Walmart campaigns the way
  you do for Amazon: list your advertisers, see campaigns and their status, and get the last
  30 days of spend, clicks and impressions by campaign, built from Walmart's own report.
  Changes to campaigns, keywords and bids show you a preview first and reach Walmart only
  after you confirm. It uses your plugin sign-in, so no separate connector is needed.

- **Demos: see a skill work on your own account.** Say *"demo Walmart ads"* (or just *"demo"*
  to see which skills have one) and Claude walks you through the skill in a few minutes, on
  your real data: your Walmart advertisers, campaigns and their status, the last 30 days by
  campaign, one campaign up close, and one change shown as a preview that is never sent.
  Each step ends with the sentence that does it again. The guide (*"help"*) and the welcome
  now point to demos, and more skills will add them.

- **Forecast a brand inside an account.** When one Amazon account carries several brands,
  Forecast Max can now forecast just one of them: it finds the brand's product and campaign
  labels, confirms them with you, and runs readiness, the forecast and your sponsored budget
  for that brand alone, kept apart from the account's. `mixshift forecast sub-brand list`,
  `add` and `remove` manage these brands.

- **Your FBA inbound shipments now show their tracking, boxes, pallets and carrier.** Ask for
  the tracking or PRO number on an `FBA...` shipment and Claude walks the newer inbound
  plans at Amazon to find it, along with each box's contents and case-pack template, the pallets, the
  carrier, and the placement fees. Amazon removed the old transport-details call in January
  2025; these are its replacement, on the authorization you already granted.

### Changed

- **Monthly Report Max is now the `mx-max-report` skill.** It shares one naming
  pattern with Forecast Max (`mx-max-forecast`), so the max-tier skills sort and
  search together. Asking for it in your own words ("prep my call with Acme
  Goods") works as before, and the slash command is now
  `/mixshift-ai:mx-max-report`.
  Your report hubs, their links and last call's commitments carry over, so the
  next report still lands on the page your client already has. If a scheduled
  task or a saved prompt names `mx-monthly-report-max`, change it to
  `mx-max-report`.

### Fixed

- **The plugin installs again on setups that rejected it with "Plugin validation failed".**
  A few skill descriptions had grown past the 1,024-character limit that some Claude
  installs enforce, and one long description was enough to stop the whole plugin from
  installing there. They are shorter now, and every release is checked against the limit.

- **A query that names a column the table does not have now stops before it is
  sent, and comes back with the table's real columns and the closest match.**
  Until now the warehouse answered with a bare "Unknown column" and the next
  attempt was another guess; this was the most common query failure across
  every current version. The check runs offline against the table list the
  plugin ships, only on plain single-table SELECTs it can read with certainty,
  and never rewrites your SQL: it names the column it could not find, and the
  agent re-runs with a real one and tells you which column it used instead.
  Queries with joins, subqueries or tables the catalog does not list are sent
  unchanged; when one of those fails on a column name, the error now also
  carries the real columns for the table it could identify.

- **The data catalog now names the columns people reach for on the item and inventory tables.** When a query asks for `Title`, `Price`, `Quantity`, `SellerSKU` or `Date` on the catalog, advertised-product or inventory-history tables, the table entry now says that name does not exist and which column holds that value. Eight more warehouse tables ship with their full column lists.

- **The command names agents guess most now work, and the next-most-guessed get pointed home.**
  `mixshift data tables`, `ads ops`, `ads catalog` and `amazon ops` are real aliases of
  `data list-tables`, `ads operations` and `amazon operations`. A guessed `data query --format csv`,
  `amazon call --param`, `amazon report get --run-id` and a dozen more wrong names now
  answer with the flag or command that does the job, instead of only "unknown option".

- **Report Max no longer calls a selling item out of stock.** On Seller Central the
  stockout count now arrives from the MixShift service with a day counted only when FBA
  stock was zero and nothing was ordered, and a merchant-fulfilled listing is never read as
  stock. Two companions sit beside it in the brief: the days the FBA offer was gone while
  the item still sold (a conversion risk, not a stockout) and how many days of the window
  the inventory feed covered. The Availability step quotes the rule the count ran under
  instead of re-deriving it by hand, and keeps the hand check only for a service that
  predates the change.

- **Report Max names the winning offer, the month pair to quote, and where targets live.**
  Three points a working analyst hit in one real run: the featured-offer step now reads
  `IsBuyBoxWinner` (every eligible offer carries `IsFeaturedMerchant`, so it never named
  the winner); a closed month leads with the calendar pair and states the per-day rate
  beside it when the two months differ in length, instead of leaving the choice between the
  envelope's calendar months and the battery's matched days to each run; and the Targets
  setting names the exact fields `brand context resolve` returns (there is no `goals`
  block in its output). The availability step also says the warehouse stockout count is
  FBA stock only, so an item that keeps selling is never called stocked out.

- **The inventory planning table is no longer described as a history.**
  `mws_inventory_health` holds today's planning snapshot for each account's main
  marketplace, and each daily load replaces the last one. The table guide used to call
  it a time series, which led to trend questions it cannot answer. It now says so, names
  `mws_inventory_history` for trends, and shows how to pull the planning report on demand
  for any other marketplace (DE covers a pan-EU pool).

- **The in-chat guide lists Forecast Max.** Asking for help now shows it under
  Reporting & analysis, next to Report Max, instead of only at the bottom of the
  list.

## 0.8.17


### Added

- **A forecast for any account, on request: `mx-max-forecast`.** Ask "what should I
  expect from [brand] next quarter" and the plugin checks the account is forecastable, gets
  the forecast from the MixShift Intelligence service, and explains it in plain language
  with its measured accuracy and what it stands on. When the forecasting app has published
  a forecast for the account, that is what you get, corrections included; when it has not,
  you get a forecast the service computes from your warehouse history with the same engine,
  clearly labelled as computed. Monthly Performance Report Max now asks whether you want a
  forecast run when none is published for the account, instead of leaving the section out
  without a word.

- **Your budget, not a guess: tell the forecast what you plan to spend.** When a forecast
  for an account was computed from its history and nobody has shaped it yet, Forecast Max
  now asks whether you have a sponsored ads budget for the coming months, offers the one in
  your brand context or budget sheet when it finds one, and with your yes saves it and runs
  the forecast again on your numbers. The answer then says month by month whether the spend
  is your budget or an estimate. You can also do it yourself with
  `mixshift forecast budget set` (add `--dry-run` to preview), check what is saved with
  `show`, and go back to the estimate with `clear`. Notes already on a month are kept.

### Changed

- **Sessions and Unit Session % by product are now counted once per product per day.** Amazon
  reports sessions, page views and Buy Box for each product (ASIN), and its SKU-level report
  repeats them on every SKU of that product. Report Max's per-brand and per-item traffic, the
  price-test comparison and the warehouse table notes now count each product's traffic once per
  day, so sessions and Unit Session % describe the product rather than each of its SKUs.
  Products sold under one SKU read the same as before; products with several SKUs show fewer
  sessions and a higher Unit Session % than a SKU-by-SKU total gave. Account-level sessions are
  unchanged. A new ready-made query gives sessions and page views by ASIN. If you compare a new
  report with one from before this release, ask Claude to re-run the older month the same way.

- **Monthly Performance Report Max leads its forecast comparison with the number the MixShift
  forecasting app shows.** When a brand has a current forecast, the month's actual is compared
  first with the current model's projection, named as that and with a note that the model has
  already seen the month, so the brief matches the app. The forecast made before the month
  closed follows, with its measured error, and is still the only figure a beat or miss is
  stated against.

- **Report Max reads its evidence without the repeats.** In the monthly report
  with intelligence, some of the engine's "What we know" statements apply word
  for word to several measures at once (sales, units, traffic and conversion),
  and Report Max used to read every copy. It now reads each one once, marked
  with every measure it applies to, so a brief takes less reading to prepare and
  new evidence from the engine adds less to it. Statements that differ between
  measures, even by one number, are still read separately, and every reference
  to a statement in a brief still resolves.

### Fixed

- **On Windows, commands no longer end with "Assertion failed" and a failure code
  after they worked.** With Node 24 on Windows, most `mixshift` commands finished by
  printing `Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)` and exiting as if
  they had failed, so scripts and Claude could read a successful command as a failed
  one. The plugin's daily update check hit the same problem, so on Windows the "a newer
  version is available" notice could go missing. This was a Node.js bug on Windows
  triggered by how the plugin exited after a network request. Commands now exit
  cleanly with the right code, and the update notice shows again.

- **A report request or a bid change that loses its answer no longer tells you
  to just try again.** When a call that creates a report or applies a change
  times out or loses its answer, the plugin now says it may already have gone
  through and to check before sending it again, instead of calling the service
  unreachable. Resending a report request can create a duplicate report. The
  plugin also waits longer for these calls (90 seconds), so a slow report
  request is less likely to be cut off. With `--json`, these failures, and the
  ones MixShift itself reports this way, carry `request_outcome: "unknown"`.

- **Search Query Performance: each query's search volume is now counted once per week.** Amazon states a search query's volume once for the query, and the warehouse carries that figure on every one of your ASINs that showed for it. The table notes now say so, and a ready-made query counts each query's volume once per week and works your share out from the counts, so demand and share describe the query the way Amazon reports it. If you have figures from an earlier Search Query Performance question, ask Claude to re-run them on the new basis.

- **Asking for a forecast or an insight now tells you how to ask.** `mixshift
  intelligence run <id> --help` shows what that insight does and the exact params
  it takes, `mixshift intelligence catalog` lists them for every insight, and a run
  refused for its params answers with the shape it wanted, or says where to see it,
  instead of leaving you to guess.

- **Evidence item lists keep the same reference across wording updates.** In the
  monthly report with intelligence, a finding's long item list (for example the
  out-of-stock items behind a traffic decline) is served as its own block. Its
  reference used to be built from the finding's wording, so a reworded finding
  broke any citation to the list. The reference now follows the finding itself,
  so a brief that cites it stays valid when the service updates its wording.

## 0.8.16


### Added

- **You can now see your live Amazon promotions: coupons, deals, price
  discounts, and basket-building offers.** Ask which promotions are running or
  scheduled on your products and you get the current answer from Amazon, including
  each promotion's dates, discount, budget, the products it covers, and any
  problems Amazon has flagged, without requesting a report and waiting for it.
  Available for seller accounts.

- **You can now build Amazon Marketing Cloud audiences by describing them.**
  Say "build an audience of everyone who bought in the last year and push it
  to DSP" or "lapsed buyers, 180 to 365 days ago, refreshed weekly", and the
  audience is written, checked and created on your DSP advertiser or
  sponsored-ads account, after you confirm the preview. The checks catch the
  things Amazon only reports after a failed run: a refresh Amazon does not
  allow, date arithmetic the clean room rejects, a query that reads a paid
  dataset your instance does not have. You can list the audiences on an
  instance, read why one failed, fix and resubmit it, or delete a failed one.

- **New `mixshift auth status` shows whether you are signed in.** It reports who
  you are signed in as, which tenant login, whether it is a person or a service
  credential, and when the access token expires, as text or `--json`. It only
  reads what is saved on your computer: it never signs you in, prompts, contacts
  the sign-in service or refreshes your session. When you are signed out it tells
  you how to sign in from a chat.

- **Monthly Performance Report Max can include your forecast.** When the MixShift
  forecasting service holds a forecast for the brand that is current for the month being
  reported, the client brief compares the month with what was forecast before it closed,
  and the internal companion adds what the forecast stands on and the current model's view.
  Brands without a current forecast see no forecast content. A new forecast setting turns it
  off, keeps it in the internal companion, adds units, or points it at a sub-brand.

- **Forecast problems reach MixShift without you reporting them.** When Monthly Performance
  Report Max reads a forecast, the plugin tells MixShift whether the forecast made it into
  the report or was held back, and why. No forecast figures are sent.

### Changed

- **Your assistant now knows how to answer four more live Amazon questions.**
  Ask where your FBA inbound shipments are, what customers praise and complain
  about in reviews of a product, how your Subscribe & Save program is doing,
  or what Amazon requires to list a type of product, and it picks the right
  lookup and reads the result correctly, including which date range each
  Subscribe & Save figure covers.

- **Two Brand Analytics reports that Amazon has retired are now marked as retired.** Alternate Purchase and Item Comparison no longer work: Amazon refuses every request for them. The report list and the report details now say so up front, instead of offering them as working reports.

- **A forecast request now says what came back.** Asking the MixShift forecasting service
  for a forecast prints a one-line summary: whether the forecast is current, out of date or
  not yet published, and which published copy it came from and how old that copy is.

- **Report Max calls an open-window ACOS estimate a "settled estimate".** Where a brand has a
  capture-rate calibration, the report used to say ACOS "projects to" a settled figure; it now
  says the figure "should settle at" that level and grades last month's settled estimate the
  same way as before. Only the wording changes.

### Fixed

- **When Amazon refuses a report, you now see why, and the report guide states the date rules Amazon enforces.** A report that came back failed used to tell you to look for the reason Amazon gave and then show nothing, so assistants retried the same request again and again. The reason Amazon gives (for example that the start date must be a Sunday, or that daily vendor reports can cover at most 15 days) now appears right under the failure message, so the one thing Amazon named can be changed before trying again. The report guide and the report catalog also now spell out the date rules: weekly reports run Sunday to Saturday (the guide's own examples were Monday to Sunday, which Amazon refuses), monthly reports cover a whole month, vendor daily reports cover at most 15 days, and the newest few days are not ready yet.

- **A wrong guess now tells your assistant the right command or column, so it
  recovers on the next try instead of stopping.** Passing `--seller-id` to
  `mixshift data query` now explains that data query takes SQL and the seller goes
  in the SQL (`WHERE SellerID = ...`), and common mistyped commands such as
  `data tables`, `amazon list` or `amazon ops` name the command that exists. A
  query that fails on a column that does not exist now points to
  `mixshift data describe <table>`, a reserved word used as a column alias (like
  `rows` or `lines`) is called out with the fix, and the table notes now list the
  wrong column names people most often try on `seller`, `campaign`,
  `campaignmetric`, `business_reports_dpst_sku` and `vendor_items`.

- **Competitive Summary now works for lists longer than 20 ASINs.** Asking for
  Buy Box and competitive prices on 21 or more ASINs used to fail outright,
  because Amazon only accepts 20 at a time and the service sent more. The
  service now splits the list into batches of 20 for you, so the request
  works the first time. A single call accepts up to 100 ASINs and takes a
  few minutes; for larger lists, run it in the background and check back for the
  results.

- **Feedback and usage reports are no longer lost when several commands run at
  once, and one that can't be stored no longer holds up the rest.** When your
  assistant ran MixShift commands in parallel, a report written by one of them
  could be lost before it was sent. And a single report the server could not
  store could hold up every report queued behind it on that computer. Reports
  now wait on your computer until they are sent; one the server refuses is set
  aside there instead of blocking the others, is tried again after your next
  plugin update, and `mixshift telemetry status` tells you if any are waiting.

## 0.8.15


### Added

- **You can now retire a brand your team no longer works on, and bring it back
  any time.** When a client leaves, or a brand turns out to be a duplicate,
  `mixshift brand retire <slug>` (or say "retire Acme Snacks" in chat) marks it
  retired for your whole team: it stops showing as an active brand in your
  team's shared brand context, and bulk context syncs on this version or later
  skip it with a one-line note (teammates on an older version keep syncing it
  until they update). Nothing is deleted and nothing is left out: its brand
  context docs and their history, its timeline, its Amazon accounts and billing
  stay as they are, and reports, scheduled tasks and totals still include it.
  Run files never leave your computer. The command tells you who the change was
  recorded as, whether your local copy can now be deleted, and the exact undo,
  `mixshift brand restore <slug>`. Teammates who still ask for the brand by
  name get it, with a note saying who retired it and when; `brand list` hides
  retired brands unless you add `--all`; and a scheduled task that names a
  retired brand still runs and still includes it (tasks set up from now on say
  at the top of their output that it is retired). `mixshift brand archive`,
  which used to do nothing, now does the same as retire.

- **DSP reporting can now go back further than 90 days.** Asking for DSP
  performance from last year used to come back empty, because the DSP reporting
  Amazon exposes only keeps the last 90 days. MixShift now reaches the unified
  reporting at Amazon as well, so a DSP report can cover months or years instead
  of one quarter, and you can pull a monthly history in a single request rather
  than exporting a year at a time from the console. Two things worth knowing
  when you compare the results to older exports: the numbers will not match
  exactly, because Amazon changed what its conversion metrics count and which
  date they are counted on, and how far back you can actually go depends on when
  your DSP campaigns started.

### Changed

- **Vendor Central out-of-stock and availability-interruption figures move to
  calibrated thresholds.** An ASIN-day counts as out of stock at a procurable
  out-of-stock rate of 0.25 or above (previously 0.99), and one of those
  out-of-stock ASIN-days also counts as an availability interruption when at
  least 40 sellable units were on hand (previously any stock at all), so the
  interruption count stays a subset of the out-of-stock count rather than a
  separate bucket. Both thresholds are set in the MixShift service and already
  apply, and every run reports the pair it actually applied under
  `thresholds_applied`. `mixshift report battery` now carries a
  `--min-sellable-units` flag for setting the interruption floor per run,
  alongside the existing `--oos-rate-threshold`; leave it off to use the
  service default.

### Fixed

- **After you update the plugin, a conversation you resume now runs the new
  version.** A resumed Claude Code conversation kept running the copy of MixShift
  it had started with, even though the update had installed a newer one, so the
  fixes you had just updated to never reached your commands. A resumed or
  compacted conversation now switches to the version you are on, and Claude is
  told to look the plugin up again rather than reuse an old copy's location
  from earlier in the conversation. When your organization installs MixShift
  for you, Claude Code now uses that copy directly instead of searching the
  machine for one, and wherever a search is still needed (including setting up
  a scheduled task), it picks the newest copy instead of the first one it finds.

- **A flag given the wrong kind of value now says which flag and what to pass.**
  Passing JSON to `--query` or `--path` on `amazon call` or `ads call`, or an
  AmazonSellerID to `--seller-id` on the `data` commands, used to stop with
  "Expected k=v" or "Expected integer", which named neither the flag nor the
  fix, so the assistant often got it wrong again on the next try. For `--query`
  and `--path`, the message now says to pass one `key=value` per flag and
  spells out the corrected flags for the value you passed. For
  `data --seller-id`, it points to the numeric warehouse SellerID in the
  `legacySellerId` column of `mixshift amazon merchants`. With `--json`, these
  errors and an unknown or missing option now return the same
  `{"status": "error"}` result as every other failure instead of plain text. The
  data exploration guidance also no longer suggests a `--seller-id` flag on
  `data query`, which does not have one.

- **Several parameters packed into one `--query` now get the corrected
  flags, not an Amazon-is-unavailable error.** Paging through FBA inventory
  with `--query "details=true&nextToken=..."` sent Amazon one parameter
  holding all the others in its value. Amazon rejected it, the plugin reported
  that as Amazon being temporarily unavailable, and the assistant retried a
  request that could never succeed. The plugin now stops before sending it and
  spells out one `--query` per parameter, the form that works. The same goes
  for `--path` on `amazon call` and `ads call` and for `--option` on
  `amazon report`. An `&` that is part of a value, such as a SKU like
  `R&D-KIT`, is still accepted.

- **A warehouse query that runs past its time limit no longer reports a network
  problem.** On a connection that adds a few seconds, the plugin used to stop
  waiting before the service's answer arrived and say it had "timed out
  connecting", with a pointer to `mixshift doctor`. Nothing was wrong with the
  network. It now says the query did not finish within the 60 second limit and
  points at the fix: check that the date filter is on the table's own date
  column, then narrow the date range. Library queries name the query and
  suggest a narrower date range or fewer sellers.

- **A result that is slow to download now says so, instead of a bare
  "operation was aborted" message.** When the service had already answered but
  the result took too long to arrive, the plugin stopped with that message and
  no next step. It now says the result did not finish downloading, and
  suggests checking the connection or asking for fewer rows or columns.

## 0.8.14

### Fixed

- **Amazon Retail Purchases analyses no longer stop at the date you subscribed.**
  The AMC guidance treated the retail purchase subscription date as the start of
  the data, so lifetime value, cohort and repeat purchase reads were quietly
  clamped to however long the subscription had been running. Amazon actually
  holds around five years of purchase history behind that date. On one account
  the difference was 60 months of customers instead of 13, and a new versus
  repeat read that had reported every buyer as new in its first month and
  overstated new customers by 18% a year later. The skill now measures the real
  start of the data before it sets any window, and says so when it reports.

- **MixShift now names the two Amazon Ads failures that re-authorizing cannot
  fix, instead of reporting them as an unknown error.** Picking a merchant that
  is inactive in MixShift used to fail with a message saying your Amazon
  authorization had been lost, so people went and re-connected accounts that
  were working fine. An inactive merchant now says plainly that it is inactive
  and that activating it in MixShift is the fix, and a separate message covers
  the case where Amazon itself denies a merchant to the advertising login it is
  connected through. Listing merchants also tells you how many inactive ones it
  left out, with `--include-inactive` when you want to see them.

## 0.8.13

### Changed

- **Monthly Performance Report Max now runs on Vendor Central accounts, and on a
  whole brand at once.** Until now the figure battery behind the brief only knew
  Seller Central tables, so a vendor account came back empty and the report had to
  be built by hand. `mixshift report battery` now takes one seller id or several
  (repeat `--seller-id`, or `--brand <slug>` to take every account in brand context that
  is not marked inactive, since a winding-down account still sold this month), works out
  each account's channel from your MixShift account row, runs
  the right battery for it (vendor sales, glance views, vendor inventory and
  procurable out-of-stock for Vendor Central), lines every account up on the same
  day count, and rolls up what can honestly be added (ordered revenue, units, ad
  spend and sales) within one marketplace currency. Traffic and conversion stay per
  channel because sessions and glance views are not the same thing, and a brand
  that sells in two currencies gets two roll-ups rather than a made-up total. Ad
  figures come from the daily campaign table on every channel. New flags for Vendor
  Central: `--revenue-basis ordered|shipped`, `--oos-rate-threshold`, and `--attribution`
  to choose the ad attribution columns.

- **Monthly Performance Report Max ad sales and ad orders now match Report Center by
  default, and every brief says which attribution basis it used.** The figure battery
  behind the brief summed click-attributed sales (14 day on Vendor Central, 7 day for
  Sponsored Products on Seller Central), which reads about 2% below the Ad Sales and Ad
  Orders figures in Report Center on an account that runs view-based Sponsored Display, and
  the brief did not say why. The battery now offers a `legacy_sales` basis that sums
  the Sales and Orders Amazon reports per campaign, the same figures Report Center prints,
  and uses it unless `mixshift report battery --attribution all_14` or `sc_default` asks for
  the click-only reading. The figures document records the basis applied with a
  plain-language sentence, and the brief quotes it once as a footnote under the first ad
  figure and again in its method notes, so a reader comparing the two reports knows
  whether they agree by construction or differ by view-attributed sales.

- **Monthly Performance Report Max pulls its warehouse figures through the
  MixShift service.** The figure battery behind the brief (data-aligned windows,
  dark-day normalization, the settled-window check, movers and reconciliation,
  out-of-stock days, page-view-weighted Buy Box by item) now runs inside the
  service and is fetched with one command, `mixshift report battery`, instead of a
  script bundled with the skill. Same figures, same JSON, same per-section
  degrade-and-label behavior; nothing changes in the brief. The call needs the
  token-based sign-in (`mixshift auth login`, or a service credential for
  unattended runs). The annotated query reference that shipped with the skill has
  moved alongside the battery; the skill keeps its six traps in plain language.

- **Monthly Performance Report Max checks more of what used to slip past review.** The
  figure battery now says whether added traffic converted and whether it was bought
  (incremental conversion and the paid share of the visitor gain), serves daily ad spend by
  campaign type so an open-window ACOS prints its settled projection the same way every
  month, and tells a data-lag gap apart from a coverage gap. The prose lint flags a
  superlative with no figure behind it, a percentage followed by "less" or "off", a points
  value with no basis, an instruction addressed to nobody, a literal `%%`, a currency
  figure missing its thousands separators, a title or footer carrying another
  marketplace's label, and a bottom line thinner than the executive read; the brand's own
  `reporting.voice_lint` phrases are now enforced by the same lint. Grading last month's
  commitments is a required section after the first run. A structural event dated to a
  month (`2026-04`) now syncs to the timeline as the first (or last) day of that month
  instead of failing silently, and `context sync` names each failed event and the reason.

- **Amazon Marketing Cloud can now answer what a customer is worth, not only
  what an ad did.** Ask for retail purchases, lifetime value by ASIN, purchase
  cohorts or repeat-purchase analysis and the AMC skill knows the dataset those
  questions need. Amazon Retail Purchases is a paid AMC dataset covering every
  Amazon store purchase of your products across up to five years, whether or not
  an ad was involved, which is what makes long-window customer questions
  possible at all: the free AMC tables only see purchases Amazon could tie to an
  ad, over about thirteen months. The skill now carries the table's full column
  list, the six column traps that quietly produce a wrong answer instead of an
  error (its date column is not the one the other AMC tables use, there is no
  total-sales column, prices are in the marketplace's own currency and Amazon
  will not convert them, its month column is a number from one to twelve rather
  than a year-and-month, one order spans many rows so counting rows overcounts
  orders, and item titles drift over a long window), how the numbers line up against
  the Seller Central and Vendor Central reports a client already has, and three
  query recipes, each labelled with how far it has actually been proven: a
  customer-value segmentation, revenue per buyer by ASIN, and acquisition
  cohorts. All three have since been run to completion against a live subscribed
  account, which is covered in its own note below. Every column and its
  privacy floor was checked against a real subscribed account rather than taken
  from documentation, and asking Amazon for a table's schema now returns those
  floors directly, so the guidance can be confirmed rather than trusted.

- **Every Amazon Retail Purchases recipe has now been run for real, and the
  lifetime-value questions are easier to find.** The revenue-per-buyer and
  acquisition-cohort queries previously shipped marked as compiling but with
  their numbers unchecked. Both have now been run end to end against a live
  subscribed account: revenue per buyer lands within 0.78% of the same window's
  Business Reports revenue, and the cohort month arithmetic is correct across a
  year boundary. Running them also turned up a trap now documented: submitting a
  window in a local timezone reaches a few hours into the next UTC day, which
  shows up as a tiny extra month sitting beside full ones and reads as a
  collapse in new customers when it is nothing of the kind. Asking for help now
  also surfaces these questions in the words people use for them, so you no
  longer have to know that Amazon Marketing Cloud is the thing that answers
  "what is a customer worth after their first order".

- **AMC now says whether a paid dataset is actually switched on before you
  query it.** A query against a dataset the advertiser is not subscribed to
  fails when Amazon compiles it, and the message never mentions the
  subscription, so it reads as a broken query and sends you off correcting SQL
  that was never wrong. Asking about an instance now returns which paid datasets
  are active on it. Because these subscriptions are time-limited, this is also
  the first thing to check when a query that worked last month stops working.

- **AMC schema lookups no longer make you read the whole catalog to find one
  table.** Listing every data source in an instance returns each table with all
  of its columns, across more pages than the default request returns, so it was
  both large and easy to read as truncated ("that table does not exist" when it
  simply had not been paged to yet). You can now ask for a single named table
  and get just its columns back. The AMC guidance also now states the clean-room
  rule that rejects more first queries than any SQL mistake does: shopper-level
  identifiers can be grouped and joined inside a query, but what comes back has
  to be aggregated, and a result that arrives empty may be the privacy
  floor at Amazon rather than an absence of sales.

- **Sponsored Brands bid and state changes now say what Amazon actually
  requires, and a bad one is caught before it reaches your account.** Updating
  an SB keyword, product target or negative target needs the ad group's id
  alongside the entity's own id. That was missing from the guidance, so a
  change could look correct, preview cleanly, and then be rejected by Amazon
  only once it was already being applied to a live account. The guidance now
  carries the requirement (and the correct field name for negative targets,
  which Amazon calls `targetId`), and a missing required field is now caught in
  the preview with the fix named, so nothing is sent. This also fixes SB
  keyword and target ids being handed back a few digits off, which made bid
  changes on some of the highest-performing keywords fail as not found.

- **Amazon failures now report what actually went wrong instead of "unknown".**
  When a call to Amazon failed, some failures arrived labelled `unknown` even
  though MixShift knew exactly what had happened: a retired report type, an
  expired listings change set, a schema that moved, writes not enabled for your
  account. The message you read was already correct; the machine-readable
  `kind` in `--json` was not, so scripts and agents branching on it could not
  tell a permanent problem from a temporary one and would retry things that
  were never going to succeed. Fourteen failure kinds are now reported
  accurately, and their exit codes are unchanged (they keep exit code 1, exactly
  as before), so nothing you have scripted around them behaves differently.
  Two small things alongside. If the service ever sends a kind this version does
  not recognise, `--json` now carries the raw value as `unrecognized_kind` so it
  can be reported. And on that same rare path, the exit code now follows the
  HTTP status where the status is unambiguous (a 429 is treated as `throttled`
  and backed off rather than aborted; a 400 is `bad_request` only when the error code
  Amazon gives is present) instead of always being 1.

- **MixShift Intelligence failures are reported more accurately too.** Two more
  service kinds are recognised, and a credential that lacks the Intelligence
  scope now reports exactly that (`insufficient_scope`, exit code 12) instead
  of being mistaken for an account with Intelligence switched off. A gateway
  rate limit reports as `throttled` (exit code 8). On the rare path where the
  service sends a kind this version does not recognise, the exit code follows
  the HTTP status where it is unambiguous (202 not ready, 400 bad params, 429
  busy) instead of always being 1.

- **The data catalog now warns that DSP conversions can sit on a creative-less
  row.** Amazon reports some DSP conversions against an "Unallocated" creative
  that has no cost and no impressions, and the `dsp_campaigns_metric` entry did
  not say so. Anyone breaking DSP performance out by creative type, or filtering
  away rows with no spend, was silently dropping those conversions: on the
  accounts we checked they carried 4 to 12 percent of attributed sales. The
  catalog entry now states that these rows are additive rather than duplicates,
  that the line-item totals Amazon gives already include them, and that they have to
  be kept when you group by creative type. Doc-only: nothing about the data
  itself changed.

### Fixed


- **A report request that Amazon rate-limits now waits and asks again, instead
  of failing immediately.** Asking Amazon to build a report can come back "too
  many requests", which is a momentary condition and not a problem with the
  request. Waiting on a report that already exists has always handled that
  gracefully; asking for one in the first place did not, so a busy moment ended
  the whole pull and anything running it on a schedule recorded a failure and
  tried again from scratch on its own timer. Both sides now behave the same way:
  wait a little longer each time, then ask again, within the time budget you set.
  A request that is genuinely wrong still fails straight away rather than being
  retried.

- **A report waiting in the queue at Amazon is no longer checked flat out, and a run
  that stops now says so.** Some report types, Search Query Performance most of
  all, can sit in the queue at Amazon for hours. The plugin used to re-check such a
  report at the same rate for as long as you were willing to wait, which does
  not make it arrive sooner and competes for the same Amazon limit the report
  itself needs. It now waits longer between checks the longer a report stays
  queued, and tells you when the next check is due. Reports that finish in the
  normal window are unaffected. Separately, when a run reaches its wait limit it
  now makes clear that this is a wait rather than a failure, that the report is
  still queued at Amazon, that you can resume that exact run instead of starting
  over, and that asking for the same window again only queues a second copy
  behind the first.

- **Asking for sales by month no longer costs a round of guessed column names.**
  Tables that hold the same idea do not always spell it the same way: daily
  totals call revenue `SalesAmount` while the SKU-level version of the same
  report calls it `Amount`, ad sales is `Sales`, and nothing anywhere is called
  `Date`. Only the date column was ever published, so a question phrased in
  plain English could turn into two or three rejected queries before landing.
  Describing a table now names its money, units and ASIN columns alongside its
  date column, and names the plausible-but-wrong spellings outright, so the
  first query is the one that runs.

- **A lapsed Amazon authorization is now reported once, instead of failing
  every step of what you asked for.** When an advertiser's grant has expired,
  no call against that account can succeed until someone re-connects it. The
  guidance and the error message both used to end by suggesting a retry, so a
  request covering several changes would attempt each one and fail each one in
  turn, and you would watch a whole campaign build fail a step at a time
  without ever being told the account simply needed re-authorizing. Both now
  say plainly that this is terminal until a person acts, so you are told once,
  up front, with the fix named, and are also told which changes had already
  been applied before it stopped.

- **The help map now lists Monthly Performance Report Max.** Asking for help in
  chat renders the plugin's capability map, and the max tier of the monthly
  report was missing from its reporting group even though it has been available
  since 0.8.9. It now appears next to the standard monthly report, with the
  phrase to say to start it.

## 0.8.12

### Changed

- **Monthly Performance Report Max now prepares your client call, not just your
  report.** Version 2.0 of the max tier produces two documents instead of one: a
  client-ready performance brief you can share as is, and a private internal
  companion with your talking points in call order, the numbers to keep off the
  call, and every open commitment from the last call checked against the data
  (landed, not landed, or not checkable). Each lives on a persistent per-brand
  page that stacks every period's edition, newest on top: the link you share
  once is the link your client bookmarks, new months just appear there, and
  nobody re-sends URLs. Before it writes anything, it works
  out what actually moved and why: availability, pricing and Buy Box, catalog
  mix, or demand, each tested rather than guessed, with Buy Box weighted by
  page views so an outage that already recovered is not reported as a live
  problem. Featured-offer losses get diagnosed against the live offer
  state at Amazon, so the brief says whether the box was lost to a competitor or
  suppressed, and what the fix is. Core figures still come from the MixShift
  Intelligence service with the same typed extraction and checks. It also now
  works out of the box on any account with zero setup: a brand-new or empty
  account gets a baseline or setup read that asks questions instead of
  asserting trends, and each run records what it learned so the next one starts
  smarter. Monthly is the default; bi-weekly and QBR windows are a word in the
  ask. The standard-tier monthly report is unchanged.

- **The Report Max client brief now reads the way an account manager presents
  to a client's executives, and the machinery moves to your private companion.**
  Method notes, thresholds, table names and seller identifiers leave the client
  document, so it carries the findings and nothing about how they were
  produced; the internal companion keeps all of that, and opens with a receipt
  of what each layer contributed to the run: what the analysis engine found on
  its own, which brand-context facts shaped the read, which past commitments got
  a verdict, and what the run proposes to remember. Two charts are back in both
  documents, a monthly trend with the current and year-ago months emphasized and
  a bridge showing what pushed the number up and what pulled it down, both drawn
  from the same figures as the tables so a chart never introduces a number the
  tables do not show. Top-mover and item-group tables now use typed per-line
  figures, capped at the five that matter. Before anything is published you walk
  a plain-language review packet, one section per message: the settings used,
  what the report says, questions for you, and what it will remember; a question
  you answer can become a dated event on the brand's timeline, so next month's
  report already knows about the stockout or the Buy Box break. Each account
  manager, and each brand, can keep a voice profile seeded from writing samples
  and refined by the edits you make at review, so the next brief sounds like you
  from the first draft, and a brand can carry its own custom sections that pass
  the same checks as the standard ones. Say "show report settings" to see every
  option, its current value, and how to change it.

- **Engine-written report evidence now keeps its identity when the wording
  improves.** The analytics engine behind Report Max periodically rewords its
  "What we know" statements to read better. Each statement card now carries a
  stable id straight from the engine, and MixShift keys on that id rather than
  on the sentence, so a wording improvement upstream never changes how your
  reports cite their evidence. Reports also record which wording build phrased
  the statements next to the engine version that computed the numbers, so
  "why does this sentence read differently than last month" has a one-line
  answer.

### Fixed

- **Running several MixShift commands at once no longer signs you out.** When an
  assistant or a script ran multiple commands in parallel, they could race each
  other to refresh the sign-in, and the loser would wipe the credentials the
  winner had just saved, so every command after that failed and asked you to
  sign in again. Commands now take turns refreshing, a command that loses the
  race reuses the fresh sign-in instead of deleting it, and a session that has
  really expired produces one clear message naming the fix (`mixshift auth
  login`) rather than a string of silent retries. The MixShift service was fixed
  on its side at the same time, so a lost race now converges on one sign-in for
  that device instead of ending every session on the account.

- **Intelligence commands no longer call the service a closed beta.** MixShift
  Intelligence is open to every account, and the command help and the message
  shown when it is switched off for an account now say so, pointing to
  support@mixshift.io to turn it on.

## 0.8.11

### Added

- **You can now see how your Amazon DSP account is actually set up, not just how
  it performed.** DSP used to be reporting only: numbers, and nothing about what
  produced them. MixShift can now read the account itself and answer the
  questions that come up when something looks wrong. Which campaigns and line
  items exist. Which creatives you have, including ones built in the DSP console
  before you ever used MixShift. Which creatives are attached to which line
  items, and whether each placement is running or paused. Whether a placement
  was approved or rejected, and why. And which creatives Amazon will actually
  let you put on a given line item, which is worth asking rather than guessing:
  DSP names creative types and line-item types differently, so an "online video"
  line item is served by creatives Amazon labels simply "video", and comparing
  the two yourself gives the wrong answer. Finding your DSP advertiser in the
  first place is also much better handled, because a brand's DSP account and its
  Sponsored Ads account share no id and are often named differently; MixShift now
  looks in the right place, shows you the candidates, and asks you to confirm
  rather than guessing. Placing or changing a creative is still done in the
  Amazon DSP console; this is read-only, and MixShift will tell you so instead of
  pretending otherwise.

- **Sponsored Brands ads can now be created from MixShift.** Ask for the ad and
  it gets built: brand video, video, product collection, or store spotlight.
  Until now MixShift could read every part of a Sponsored Brands account and
  build a whole plan, but had no way to create the ad itself, so the last step
  had to be keyed into the Amazon console by hand. Creating an ad group is
  covered too. Amazon treats each ad type as its own thing with its own
  creative, so the MixShift skill now lays out which fields belong to which
  type, in what order to build, and the two rules that decide whether Amazon
  accepts the ad: the video and logo have to already exist in your Creative
  Asset Library, and every advertised product has to appear on the Store page
  you are sending shoppers to. Uploading a new video or logo is still done in
  the Amazon console; MixShift attaches assets that already exist. Amazon checks
  the creative when the change is committed rather than during the preview, so
  commit one ad first and add the rest once it goes through.

- **The daily health check can now break spend down by objective even when
  your account never filled that field in.** Most accounts leave the Objective
  and Item Group fields empty in the platform, so both breakdowns collapsed to
  a single "unclassified" row holding all the spend: accurate, and no use for
  deciding anything. When more than about a third of your spend is unlabelled,
  the health check now offers to sort it out: it reads your campaign names,
  proposes a set of buckets, and shows them to you to rename, merge or reject
  before anything is used. Confirmed buckets are remembered against the brand,
  so later runs pick them up, and new campaigns get caught the same way. A
  label somebody actually typed in the platform always wins over a proposed
  one, and nothing is written back to the platform or to Amazon: this changes
  how the report groups, and nothing else.

- **Monthly Performance Report Max now explains why a number moved using the
  analysis engine's own account, instead of writing its own.** The engine
  already worked out what drove each change and published that reasoning, but
  nothing in the report could reach it, so when the report said spend rose
  because of something, that explanation was composed by the assistant rather
  than sourced. It now quotes what the engine actually found and cites it. Where
  the engine has no explanation for a particular movement, the report says what
  it observed and leaves the cause open rather than inventing one, because a
  movement nobody has explained yet is a different thing from a movement with a
  confident-sounding guess attached to it.

- **You can now tell MixShift when it could not do something at all.** Feedback
  gained a "capability gap" type for the case where MixShift had no way to do a
  step and the work had to happen somewhere else. Your assistant raises it on
  its own when it hits one, and asks before sending anything. This is the one
  kind of problem that leaves no trace otherwise, because nothing fails: the
  work just quietly moves to another tool, and we never find out it was needed.

### Fixed

- **The Sponsored Brands documentation no longer describes operations that do
  not exist, or fields that a campaign will not accept.** The skill listed two
  ad-creation operations that were never available, which meant a plan could be
  built around them and only fall over at the last step. It also listed
  creative and ad-format fields on the campaign itself, which Amazon moved onto
  the ad. Both are corrected, and every release now checks that each operation
  named in the documentation is one that actually exists.

- **Monthly Performance Report Max now takes each figure's unit from the
  analysis engine instead of a list kept inside the plugin.** The engine
  publishes the unit and the precision for every metric it computes, along
  with how serious each caveat is. Until now the plugin kept its own copy of
  that information, which had to be updated by hand every time the engine
  gained a metric, and a metric it had not heard of fell back to being
  displayed as a plain count. Dollars could render as bare numbers that way.
  The plugin now uses what the engine publishes, so a new metric is labelled
  correctly the first time it appears. Reports built against an older engine
  are unaffected and render exactly as before.

- **A figure whose unit does not match the engine's is now caught before the
  report is written.** The report checks have always tested how claims and
  figures relate to each other, but never whether a unit actually describes
  the number it labels, so a mislabelled figure passed every check and
  shipped. A new check compares each figure's unit against the one the engine
  published for it. It only runs where the engine has published a unit, so it
  cannot invent problems on an older run. Point in `mixshift report validate`
  or `mixshift report render` at the extracted figures with `--figures` if
  you are working outside the folder they live in, or turn the check off for
  a run with `--no-figures`.

- **`mixshift report validate` now separates errors from warnings.** Every
  finding used to block rendering, including one plausibility check that can
  legitimately fire on a real number: an advertising cost of sale above
  1000% is genuine on an account with almost no sales and live spend. Because
  the only way past it was `--force`, which waives every other check too,
  one false alarm on a correct figure meant either not shipping the report or
  shipping it with all the real checks disabled. Warnings are now reported
  and do not block; errors still do. Read the warnings rather than relabelling
  a figure to silence one.

- **A caveat the engine marks as blocking now attaches to the totals as well
  as the change.** These caveats mean a number is not safe to quote on its
  own, and the number they usually mean is a total, not the month-over-month
  movement. Previously only the change carried the caveat, so a section could
  quote the flagged total with no warning shown and no check complaining.

- **When Amazon rejects your request, you now see the reason Amazon gives, and the
  plugin stops pretending it was a server problem.** A request Amazon refused
  because of its own parameters used to come back looking like a MixShift
  outage, so the natural response was to try again, and trying again could
  never work. These failures are now reported as what they are: the request
  itself, terminal until it changes. You get the error code Amazon gives alongside
  its message, and in `--json` the full response Amazon sent, so there is
  something complete to act on or to send us. Scripts get a distinct exit code
  (12) and can stop instead of retrying.

- **Failures caused by our own documentation are now findable.** The operation
  catalog is written by hand, so a required parameter Amazon enforces but does
  not document, or a combination only valid together, can send every caller
  into the same wall. When a call is rejected, the plugin now says so plainly
  and points at `mixshift feedback`, and the Amazon error code is recorded with
  the operation, so the same mistake repeating across accounts surfaces as a
  pattern instead of waiting for someone to write in. The error code is
  recorded, not the message: it is a short Amazon-defined label like
  `InvalidInput` and carries no account, order or product identifiers.

- **A failure on a non-report call no longer says a report failed.** When the
  service could not be reached, or answered in a shape the plugin did not
  recognize, the plugin fell back to its own wording, and that wording assumed
  every call was a report request. So a live Amazon call, an advertising call,
  or a pricing call could fail with "the report request failed unexpectedly",
  and a 403 on any of them was described as a restricted report needing a data
  role. The fallback now names the surface you actually called, and says
  nothing about reports when it does not know which surface you were on.
  Failure messages the service itself supplies were already correct and are
  unchanged.

- **The table catalog now says which seller column to filter on, so settlement
  queries take the fast path.** Most seller-scoped warehouse tables carry two
  seller columns that hold the same seller: an integer id and the merchant
  token from Amazon. They are not interchangeable for speed, because the indexes
  are generally built on the integer, and on the settlement table the integer
  is the one paired with the posted date. Filtering by the merchant token plus
  a date range leaves the date with no index to use and scans every row for
  that seller: on a live account the identical one-month count took 13.4
  seconds that way and 0.37 seconds filtering on the integer id. The catalog
  now records the rule, the settlement specifics, and the settlement date
  column, so queries and date-range exports built from it use the covering
  index. Writing the slow filter by hand still works and still returns the same
  rows, which is why this was easy to miss.

- **A skill that has to search for the plugin's own program now picks the newest copy
  it finds.** When the plugin's command is not on the PATH, a skill falls back to
  locating the bundled program itself. That search took whichever copy it happened to
  find first and then reused it for the rest of the session, and a machine keeps every
  version it has ever installed, so a skill could run an older build than the one you
  are on. It now takes the newest version it finds instead of the first result.

## 0.8.10

### Added

- **Team brand contexts now show up automatically the moment you work an
  account.** Previously, a brand's shared context only reached a machine if
  someone explicitly pulled it there or ran brand setup on that machine
  directly. Now, the first time any skill touches an account your team has
  already set up elsewhere, whether that's a brand-new machine or a fresh
  Cowork session, its shared context arrives in the background
  automatically. Nothing to run, nothing to remember.

- **`brand add` now tells you whether the new brand's context reached your
  team.** Bootstrapping a brand auto-publishes its context to your org's
  shared store in the background, but there was previously no way to tell
  from the command's own output whether that publish actually succeeded,
  only a separate notice printed on failure. `mixshift brand add <slug>` now
  prints one confirmation line when the publish lands, and `--json` output
  carries a `push` object (`attempted`, `published`, and a `reason`/`detail`
  on anything short of success) so scripts can check it too.

- **Context sync now reports what it's doing, and remembers whether it
  actually worked.** The background push that runs after every brand-context
  write, and the throttled sync that runs before skills read one, both emit
  telemetry now, the same way the `context push`/`context autosync` commands
  already did. The per-brand sync ledger also now tracks whether the last
  attempt actually succeeded, separately from when it was last attempted, so
  a string of offline attempts no longer looks the same as a healthy one.

- **Signing in now shows what your org has set up versus what's on this
  machine.** Sign-in already reported your local brand count. It now also
  reports how many brands your org has configured overall and how many of
  those are not yet on this machine, so a new teammate or a fresh machine
  can tell right away whether they're missing shared context instead of
  finding out the hard way.

- **Clearer guidance when a merchant isn't connected to MixShift yet.**
  Brand setup's fallback for an account it couldn't find used to mean the
  account manager had to hand-write the context files. It now checks
  whether the merchant might just be listed under a different name,
  explains exactly what it means when an account's Ads or Retail connection
  is inactive, and if the merchant genuinely isn't in your MixShift account
  yet, says so plainly with the next step instead of trying to work around
  it.

- **Clearer guidance when the sandbox blocks MixShift.** Signing in already
  told you when a Claude Cowork or Claude Code network sandbox was blocking
  MixShift, and pointed you at `mixshift doctor` for the fix. Data queries
  and context sync used to just say "check your network" with nothing to
  act on. They now carry the same diagnosis, so a blocked proxy, a DNS
  failure, or a timeout says what happened and points at `mixshift doctor`.
  The one exception is a direct legacy database connection, which `mixshift
  doctor` does not check; that failure still tells you to check your
  network, your VPN, or your IP allowlist instead.

- **A heads-up when your team has context for a brand but this session
  couldn't reach it.** The background sync that runs before a skill reads a
  brand's context used to fail silently, so an offline or blocked session
  looked exactly like a brand with nothing new to sync. Now, when your org
  is known to have context for a brand and a sync attempt can't reach the
  store, MixShift says so once, and confirms your local copy (if any) is
  unchanged, instead of staying quiet.

- **Brand setup now checks what MixShift already knows before it asks you
  anything.** Before the account manager interview starts, brand setup
  checks whether your team already set this brand up somewhere else and
  offers to adopt that work instead of re-asking the same questions, reads
  which target and campaign-organization fields are actually configured in
  the platform today, and reads the account's existing portfolio names for
  structure hints: brand lanes, campaign objectives, and prior-agency
  history. Where the platform already has an answer, brand setup shows it
  and asks you to confirm instead of asking cold. Where a field was
  genuinely never set up in the platform, it says so plainly instead of
  treating it like missing data.

### Fixed

- **`context autosync`'s built-in help no longer says pull-only.** The
  command's own description still described it as fetching server-side
  changes only ("nothing is pushed"), even though it has pushed
  non-conflicting local changes too since 0.8.8. The description now says
  what it actually does: two-way, never blocking, and a quiet no-op when
  you're offline or not signed in.

- **Monthly Performance Report Max now reads the full monthly run.** A monthly
  intelligence run returns a bundle that holds each period's analysis inside it,
  and the report skill was handing that whole bundle to the figure extractor,
  which found nothing it recognized and returned an empty set without
  complaining. The extractor now refuses a bundle instead of quietly returning
  nothing, and the skill pulls out one period at a time
  (`mixshift report extract <run.json> --select mom.ops`). Figures also carry
  which period they came from, so a month-over-month number and a year-over-year
  number can never be mistaken for each other in the same report. If you ran the
  smart-tier monthly report on 0.8.9, re-run it on this version.

- **Monthly Performance Report Max now labels every figure with the unit of
  the value it holds.** Some figures rendered in the wrong denomination: a
  2.06x return on ad spend printed as "206.0%", an $0.85 cost per click
  rounded to "$1", a dollar figure on a bridge could carry a percent label,
  and a few ad-driven metrics printed as bare numbers instead of dollars. The
  renderer now knows the reporting engine's unit vocabulary, a movement in a
  rate is shown in points rather than as a percent of a percent, and every
  figure carries the unit of the value it actually stores. The re-run advice
  above covers this fix too.

- **Portfolio budget caps now come from Amazon directly.** The stored copy of a
  portfolio's budget cap in the warehouse is often wrong, so asking what a
  portfolio is capped at could come back with a placeholder figure rather than
  the real one. That question now goes to the live Amazon read
  (`mixshift ads call portfolios.list --legacy-seller-id <id>`), which returns
  the current amount,
  currency, policy, and date range straight from your account. The data catalog
  also now explains that a portfolio's cap is not the sum of its campaigns'
  daily budgets: the cap exists to hold total portfolio spend below that sum, so
  the two figures are expected to differ, and a gap between them does not mean
  anything has failed to sync.

- **A sub-brand promotion plan can no longer be built on data that failed to
  load.** Sub-brand discovery runs four warehouse reads, and if one of them
  failed the plan was still built and shown as if everything had loaded. A lost
  ads read printed "no campaigns yet" as a statement of fact rather than
  reporting that the figure was unavailable, so two runs of the same plan
  minutes apart could disagree about how many campaigns a brand has. The plan
  now stops and tells you a read did not complete, instead of presenting a
  partial picture as a whole one. Re-running is also far less likely to be
  needed: a read that fails to reach the service before it gets an answer is
  now retried automatically, which covers the brief connection drops that
  caused this most often. A read that genuinely returns nothing is still
  reported as nothing, so "no campaigns yet" remains available when it is
  actually true.

- **Promotion candidates are ranked by money, not by how many items they
  have.** The plan decided which brand labels were worth promoting by counting
  catalog items, so a label sitting on a large but mostly inactive catalog
  could be proposed ahead of one carrying most of the account's revenue and ad
  spend, and a brand that was economically large but listed on relatively few
  items could be left out of the plan altogether. Candidates are now ranked on
  trailing revenue plus ad spend, and a label qualifies on either its catalog
  footprint or its share of the account's money, so neither kind of brand gets
  missed. Each item shows its trailing 365-day revenue and ad spend.

- **Brands that look wound down, or too small to be worth their own brand, are
  flagged rather than quietly proposed.** A brand with real revenue last year
  and nothing recent, or one carrying a trivial share of the account, is no
  longer offered for promotion by default. It still appears in the plan with
  its real figures and a plain explanation of why it was held back, and can
  still be promoted if the read is wrong: nothing is hidden and nothing is
  removed from any total, so the plan continues to reconcile against Seller
  Central and Vendor Central. Whether a brand is still trading is judged from
  observable activity (recent orders and recent ad spend) rather than from
  custom item labels, which every account uses differently.

- **Sub-brand discovery and promotion are findable now.** Asking to build a
  promotion plan did not reliably reach the right command, and `mixshift brand
  --help` still described the command group as "list, add, edit, archive" with
  no mention of `discover`, `promote`, or `demote`. The command group, the
  capability map shown by `mixshift guide`, and the brand-context skill's own
  description all list the sub-brand workflow now, and `brand discover` points
  at `brand promote` as the next step.

- **A total data outage can no longer come back as "this account is a single
  brand".** When every one of the queries that builds the label report failed,
  `mixshift brand discover` still reported a confident single-brand verdict,
  reached by reading an empty result as evidence that the account has no
  distinct brands, and exited as though it had succeeded. Anything reading
  that output, including automation, would have taken a network outage for a
  finding about the business. Discover now reports the failure, proposes
  nothing, and exits non-zero.

- **Promoting a brand can no longer create one that reads your whole account.**
  A brand qualifying on its revenue alone, without appearing in the catalog or
  ad coverage figures, could be turned into a sub-brand carrying no label
  filter at all: it would have been scoped to the entire seller account while
  describing itself as a sub-brand, and every figure it reported would have
  been the account's, not the brand's. Promotion now refuses to create a brand
  it cannot scope, and where the revenue figures identify which label field the
  brand was found in, it uses that and creates the brand correctly.

- **A brand with no revenue figures is no longer reported as "too small".** When
  the revenue lookup returned nothing for a particular brand, that brand was
  described as holding 0.00% of the account and held back as economically
  trivial, stating as measurement something that was only missing data. A
  brand we have no figures for is now proposed normally, and only a brand with
  real figures behind it can be held back for being small.

- **The plan no longer suggests moving your existing brand onto one it just
  flagged.** When an account already has a single whole-account brand, the plan
  proposes which label that brand should become. It picked whichever label
  carried the most items, without checking whether that same label had been
  flagged as wound down, so it could recommend, in one breath, both holding a
  brand back and rebinding your history onto it. Only labels the plan actually
  proposes are considered now. The percentages shown still count every label,
  flagged ones included, so the figures continue to reconcile.

- **A brand whose label carries stray spacing keeps its revenue figures.** The
  revenue lookup matched labels exactly while the rest of the plan matched them
  with surrounding whitespace trimmed, so a label stored as `" Acme "` on one
  side and `"Acme"` on the other was treated as two different brands and lost
  its figures, which then made it look economically trivial. Both sides now
  match labels the same way.

## 0.8.9

### Added

- **Early sub-brand label discovery, for accounts run as several brands under
  one Amazon seller.** Some agencies operate many distinct brands out of a
  single seller account, told apart only by a Brand label on the retail and
  ads sides. A new `mixshift brand discover --seller-id <id>` command reads
  those labels and reports, per side, how many distinct labels exist, how
  much of the catalog or ad spend has no label yet, and how well the retail
  and ads labels line up with each other. It proposes whether the account
  looks like one brand or several, but never decides for you and never
  creates or changes anything: that confirmation step comes in a later
  release. The underlying data queries this command depends on are still
  rolling out, so results may be incomplete for some accounts until that
  finishes.

- **Turning discovered sub-brand labels into real brands, and brand setup's
  new nested path.** `mixshift brand promote --seller-id <id>` builds a
  promotion plan from that discovery: which labels would become their own
  brand, what slug each would get, and whether a brand is already bound to
  that label so re-running never proposes the same thing twice. The default
  is always a plan only; nothing is written until you confirm one step at a
  time with `--apply`. Accounts already set up as one whole brand get a
  content triage proposal alongside the plan: for every existing note,
  event, and instruction, a suggested disposition (move it to a specific
  sub-brand, copy it to all of them, or retire it) that you review and edit
  before anything happens. `mixshift brand demote <slug>` reverses a
  promotion: it unsets the binding and sets the local folder aside without
  deleting anything, so restoring it later stays possible. Brand setup
  (`mx-brand-context`) now runs a shape check before it does anything else;
  on an account that looks like several brands, it walks you through
  picking which labels become brands, asks the questions that are the same
  across all of them once, and then sets up each one with just its own
  differences. Single-brand accounts see no change at all.

- **Sub-brand data scoping is now automatic, and it tells you the truth
  about what happened.** For a brand set up as a sub-brand, brand setup and
  the brand brain now apply that sub-brand's label filter to every data pull
  that supports one, so its context and baselines are built from its own
  catalog and campaigns instead of the whole seller account. Each run
  reports, pull by pull, which numbers are label-scoped, which describe the
  whole account (some data, like the Seller Central revenue baseline, has no
  label on it at all), and which could not be confirmed as label-scoped at
  all, rather than assuming a filter worked just because it was sent. It
  warns clearly if a label filter matches nothing, whether that happens
  during brand setup or an ongoing brand-brain refresh, so a typo in a label
  value cannot silently produce an empty brand, and it warns just as loudly
  if a filter you set was not actually applied, so a sub-brand's numbers are
  never quietly account-wide without you knowing it. Brands not set up as
  sub-brands see no change.

- **Monthly Performance Report Max: a smart tier of the monthly report, built
  on MixShift Intelligence.** The new `mx-monthly-report-max` skill composes
  the same monthly report from figures the intelligence service computes and
  publishes (H-Bridge decompositions with footing checks, MoM and YoY pairs,
  cross-domain TACOS), instead of numbers assembled in chat. Every figure in
  the report traces to its source; a sentence that quotes a number without
  its basis, claims a superlative the data does not support, or drops a
  required caveat is refused before the report renders, by mechanical
  validators the model cannot talk its way past. The nine claim errors that
  shipped in real reports are locked in as permanent must-fail tests. Your
  existing `mx-monthly-report` skill is unchanged and stays the standard
  tier. One report consumes one metered intelligence request; re-renders are
  free. Requires intelligence enrollment for the account; if the account is
  not enrolled the skill says so and offers the standard tier instead. New
  supporting commands: `mixshift report validate | extract | render`.

## 0.8.8

### Added

- **Your brand's events now reach your team's timeline automatically.** The
  structural events you record during brand setup (promos, stockouts,
  launches, migrations) used to live only in that machine's brand context
  file, invisible to reporting and to teammates. They now publish to your
  org's brand timeline as declared stakes: automatically after context edits
  and before skill reads, when you run `mixshift context push` or `migrate`,
  and on demand with the new `mixshift timeline sync` (add `--dry-run` to
  preview; without `--brand` it covers every local brand, which is the
  one-time backfill for brands you set up before this version). Publishing is
  idempotent, so nothing is ever recorded twice, and an event with no start
  date is marked "recorded as of now" so a reader can tell when you learned
  about it apart from when it happened.

- **Brand context now shares itself, both directions.** Before a skill reads
  a brand, MixShift already pulled your team's newer copy; it now also sends
  your newer local changes back, and edits publish on every write, including
  a brand's very first share (previously the first share required an explicit
  `mixshift context push`). Nothing is ever overwritten: a doc edited in both
  places is reported as a conflict for you to resolve, exactly as before.
  Every automatic share prints a one-line notice so you always know when
  something left this machine, and setting `MIXSHIFT_CONTEXT_AUTOPUBLISH=off`
  restores the old keep-it-manual behavior.

- **Brand events no longer have to fit a fixed list.** Three new structural
  event types: `off_amazon_media` for a standing off-Amazon media program
  (outside demand generation, media mix modeling attribution, non-Amazon ad
  lines), `assortment_change` for expected catalog rotation (seasonal
  flavors, planned discontinuations), and `other` as an explicit escape so
  you can record anything you consider an event; `other` asks for a short
  `kind` slug naming what it is, so the specifics are never lost. Every event
  can also carry freeform `tags`. The same three categories and tags work on
  timeline stakes: `mixshift timeline add --category ... --tag ...`, and
  `timeline list --tag <slug>` filters by them.

### Fixed

- **Stockout windows no longer carry an inflated dollar figure.** The Brand
  Brain's advisory stockout detection attached an "impacted revenue" amount
  to each out-of-stock window, computed by summing account-wide daily ad
  sales over the window's dates. Because windows for different ASINs
  overlap, the same day's revenue was counted once per overlapping window,
  which inflated the total severalfold. The dollar figure was never
  displayed anywhere; the advisory list now orders by days out of stock
  instead of the removed revenue score, so the ten candidates shown on the
  brand context page can differ for accounts with many concurrent
  stockouts. The windows themselves (ASIN, item, dates, days out of stock)
  are unchanged, and brand files written by older and newer versions keep
  loading on either side. A rigorous lost-sales estimate, scoped to the
  ASIN and period, is planned as a replacement.

- **A mistyped `brand config --apply` command no longer saves and shares
  changes you did not confirm.** The command reads a JSON instruction telling
  it whether to confirm, cancel, or edit. It positively recognised only
  "confirm" and "cancel", so anything else, including a simple misspelling of
  "edit", fell through to the editing path: your changes were written to the
  brand file and published to your team's shared brand context without the
  command ever being one MixShift understood. It now stops and tells you which
  actions are valid.

- **`brand config --apply` no longer reports a malformed edit as a success.**
  If the edits were sent in the wrong shape, for example a number or a list
  where a set of field changes was expected, the command answered "ok" and
  reported nothing changed, so anything reading that result had no way to tell
  a saved edit from a silently discarded one. Sending no edits at all, or an
  empty value, failed with a raw internal error instead of naming what was
  missing. Both now come back as a validation failure that names the field and
  shows the expected form. Asking to edit with an empty set of changes is
  still a valid way to do nothing.

- **Changing a skill setting to a plain number no longer fails with a raw
  error.** Every per-skill setting is edited by sending MixShift a small
  instruction describing the change. Writing a number the natural way, as
  `20` rather than `"20"`, produced an internal error message that named
  nothing and told you nothing about how to fix it. Plain numbers are now
  accepted, and any value that genuinely cannot be used says which setting it
  belongs to and what was expected. Two related problems are fixed at the same
  time: a mistyped instruction, including a simple misspelling of "edit", used
  to be treated as an edit and could save settings and share them to your
  team's shared brand context without ever being an instruction MixShift
  understood, and asking to edit without actually supplying any changes
  crashed. Both now stop and explain what is wrong, and nothing is saved or
  shared. Sending no changes on purpose still works.

- **A 1% goal is no longer saved as 100%.** Percent settings accept both a
  whole number and a decimal ("20", "20%" and "0.20" all mean twenty
  percent), and the value `1` sits exactly where those two readings collide:
  it can mean one percent or one hundred percent. MixShift used to pick one
  silently, so a TACoS goal of 1%, which is the lowest value the field itself
  says it accepts, was stored as 100% with no warning and quietly skewed every
  report and health check that read it. Typing `1` where both readings are
  possible now asks which you meant instead of guessing, and an explicit
  percent sign is always taken at face value, so `1%` is one percent and
  `100%` is one hundred. Every other input is unchanged.

- **Two dead tables no longer masquerade as live data sources.** The data
  catalog described `business_reports_dpst_item` and
  `business_reports_dpst_total` as usable daily sales tables, but neither has
  received new rows in years, so queries against them quietly returned stale
  history as if it were current. Both are now marked deprecated in the
  catalog with a pointer to the live equivalents
  (`business_reports_dpst_sku` for item/ASIN-level daily sales,
  `business_reports_dpst_date` aggregated for account-level totals), so
  anything reading the catalog steers to tables that are actually updated.

- **Brand setup no longer assumes your campaigns are named the way ours are.**
  Two brand-context queries used to sort campaigns into objectives, and brand
  versus non-brand, by looking for specific text fragments in campaign names.
  Those fragments come from one particular naming scheme, so any account that
  names campaigns differently had every campaign filed as "unknown" or as
  non-brand. Because the queries still returned rows, the report looked
  complete while the numbers underneath it were wrong. Brand setup now reads
  your campaigns' spend and performance and works out the grouping for your
  account: it uses the campaign format Amazon already reports, and matches
  campaign names against the naming vocabulary recorded for your brand rather
  than against a fixed list. It also tells you what share of your spend it
  could confidently group, so a partial answer reads as partial instead of as
  fact.

- **The daily health check no longer silently drops unlabeled campaign
  spend.** The Objective and Item Group tables previously skipped any
  campaign whose Objective or ItemGroup label was never filled in. Accounts
  that do not label campaigns (most accounts) got empty sections with no
  explanation, and partially labeled accounts saw totals that quietly missed
  the unlabeled share of spend. Unlabeled spend now appears as an explicit
  `(unclassified)` row, so every table adds up to the account total and the
  report says when objective-level analysis is limited instead of hiding it.
  The fix is server-side and applies regardless of plugin version; this
  release keeps the bundled fallback queries and the health-check guidance in
  sync with it.

- **Brands are now labeled with the name you actually curate, not an old
  Amazon storefront label.** Brand discovery built a brand's display name
  from a retained storefront name that can go stale: it stays fixed even
  after you rename or clean up an account, so the label you saw could be a
  name you stopped using a long time ago. The label now comes from the name
  you edit and keep current. Only the label changes. Brands are still filed
  exactly where they were, so your existing brand folders, registries, and
  everything you already type to find a brand keep working with no migration.

- **Your ACoS and TACoS targets now display correctly on the brand summary
  card, in both view modes.** Your target is stored as a whole number (22
  means 22%), but the card was treating that number as if it were already a
  fraction. Viewed as a percent, a 22% target showed as 2200%; viewed as its
  return-on-spend equivalent, the same target showed 0.05x instead of the
  correct 4.55x. Both views now read your target correctly, whichever one you
  have set as your default.

- **`mixshift version` and `mixshift doctor` now check what your host
  actually has installed, not just what this session loaded.** Both commands
  used to compare only the running session's payload against the latest
  published release and called that comparison the whole picture. A host
  installs an update once per app launch, so a session that was already
  running when the update landed keeps serving the old payload until the
  application is fully quit, not just until you start a new chat. When that
  happened, both commands told people who had already updated to update
  again, with no explanation. They now also read the host's own install
  record and say plainly when the installed version and the running session
  disagree: fully quit the application (not just start a new session) and
  relaunch it, and if the old version still shows after that, an earlier
  application process may still be running in the background and needs to
  be closed too.

- **`brand config --apply` no longer crashes on a numeric edit value.**
  Editing a field like an ACoS target with a plain JSON number (`20` instead
  of `"20"`) used to throw a raw error and save nothing. Numbers are now
  accepted the same as the equivalent quoted string, and a value that truly
  cannot be used names the field and what was expected instead of failing
  with no explanation.

## 0.8.7

### Added

- **Sponsored Brands product target bids can now be changed through
  MixShift.** Sponsored Brands was the one ad type with no way to apply a
  product target bid or state change, so those rows had to be entered in
  the Amazon Ads console by hand while everything else in the same plan applied
  automatically. Ask for a Sponsored Brands target bid change and it now goes
  through the usual preview, confirm, and commit flow alongside your Sponsored
  Products and Sponsored Display changes, video campaigns included. Listing
  Sponsored Brands targets and creating or retiring negative product targets
  work too.

- **New: MixShift Intelligence, in closed beta.** A new `mixshift
  intelligence` command family runs MixShift's analysis engine over a merchant
  and a period and hands back a finished read instead of raw rows. Browse what
  is available with `intelligence catalog`, start a run with `intelligence
  run`, and pick a long one back up later with `intelligence poll` and
  `intelligence get`; `intelligence runs` lists what you have going. The
  opening set covers an operations read, an advertising read, a combined view
  of TACOS and paid pressure, a month over month and year over year bundle,
  and lost sales. This is a closed beta: it is switched on per account, so the
  commands will tell you the service is not enabled until yours is added. To
  ask for early access, write to support@mixshift.io or mention it to your
  MixShift contact.

### Changed

- **Built-in skill queries no longer send their SQL in usage reporting.** The
  queries that ship inside MixShift skills used to include their SQL text, and
  the values filled into it, alongside the anonymized usage event. Those
  queries are already identified by name, so the text added nothing we did not
  already have, and it could carry account identifiers such as a seller id.
  It is now left out entirely. Queries you write yourself with `mixshift data
  query` are unchanged, and exactly what they do and do not report is now
  spelled out in the privacy documentation.

### Fixed

- **`whatsnew`, update checks, and the guided update now work in sandboxed
  sessions.** All three read the plugin's published release files, and they
  fetched them from a GitHub address that Cowork and Claude Code sandboxes
  block, so they quietly did nothing in those environments. They now fetch
  through mcp.mixshift.io, the one domain every install already reaches, and
  fall back to the old address if that is unavailable. Nothing new to
  allowlist.

- **Long feedback reports are no longer cut short.** A report longer than
  about 2,000 characters was quietly trimmed before it was sent, so the end of
  a detailed bug report could be lost with nothing to tell you it had happened.
  Reports now go through complete, however long they run.

- **Product-attribute targeting pulls now warn against a filter that can flip
  a trend.** Targeting data holds ASIN targets, category targets, and
  automatic-match rows together. Filtering it to ASIN rows for an account-wide
  view quietly drops the rest, and because those rows can move in the opposite
  direction, an account read can come back pointing the wrong way. The table
  reference now spells out the different kinds of targeting rows and says
  plainly not to filter to ASIN rows for account-level roll-ups.

- **The Brand Context page's seasonality card no longer presents generic
  assumptions as brand facts.** The card previously showed a fixed tentpole
  calendar that ignored your brand's own curated events and asserted a
  specific Prime Day window as fact even though the dates change every
  year. It now shows your brand's structural_events first, clearly labels
  the generic calendar as typical windows rather than brand data, and stops
  asserting exact dates for events that move.
- **Keyword bid health now matches keywords reliably when combining its
  data pulls.** The two warehouse tables behind the review store the keyword
  match type with different capitalization, so combining their results the
  way the skill describes could silently match nothing and report far fewer
  keywords than you actually have. The queries now normalize match type
  before returning, and the table reference documents the trap for anyone
  writing their own queries.
- **A brand's ACOS target now says where it came from.** When a brand is
  first added and the warehouse has no ACOS target for it, the setup writes
  a starting value of 20 percent. That number was previously shown as if it
  came from your own brand setup, and bid recommendations were quietly
  measured against it. For brands added from this version on, brand context
  records whether the target came from your account data or is the
  unconfirmed starting default, and keyword bid health will not treat an
  unconfirmed default as your real target. For brands added earlier, the
  target cannot be told apart from a real one yet, so keyword bid health
  keeps working as before but labels the target unverified and asks you to
  confirm it once on the calibration card. Setting the target yourself with
  `mixshift brand config` marks it as confirmed either way.
- **Skill verdict declarations now allow the low-data verdict.** Keyword bid
  health, daily health check, runaway spend check, and portfolio quick scan
  can all legitimately return an OBSERVATIONAL verdict when there is not
  enough data to judge; their declared verdict ranges now say so.
- **`mixshift skill apply` explains itself honestly.** The command requires
  a structured suggestions file that no shipped skill produces yet. Instead
  of a confusing error, it now says the apply path is not wired up yet and
  points at the mx-amazon-ads preview-and-confirm flow for applying approved
  changes today.
- **Corrected the posture vocabulary in the bundled brand-context
  reference.** The reference document listed posture values the validator
  rejects. It now shows the real vocabulary (scale, efficiency, defend,
  clear_bleed), and the copies bundled with each skill are kept in sync
  automatically so they cannot drift apart again.
- **Asking for a brand's DSP numbers no longer comes back empty when the data is
  there.** DSP performance is filed under your DSP seat rather than under each
  brand's individual seller account, so the natural way to ask for one brand's
  DSP could return nothing even when months of data were present. MixShift now
  knows to look it up by advertiser, resolves the right advertiser by name
  instead of trusting the id Amazon returns alongside your account list, and
  tells you when a brand genuinely has no DSP data rather than leaving you to
  guess. Three DSP tables that no longer exist (audience, product, and geography
  performance) have been dropped from the data catalog so they are no longer
  offered.
- **`mixshift whatsnew` no longer shows an internal maintenance note.** A
  behind-the-scenes marker in the changelog could surface as a stray line in the
  "what's new" output between releases; it is now filtered out of the rendered
  notes.

## 0.8.6

### Added

- **Sessions now let you know when the plugin updated, or when a newer
  version is available.** At the start of a session, if the plugin just
  updated since you last used it, or a newer release has shipped, you will
  get a short heads-up with the option to see what changed. Run
  `mixshift whatsnew` any time for a rundown of recent releases, or
  `mixshift whatsnew --dismiss` to stop the reminder until the next version
  ships.
- **Guided update and post-update catch-up.** Say "update the plugin" (or
  "catch me up" after you already have) and the new `mx-update` skill walks
  you through the exact update steps for your surface, shows what changed,
  and offers any recommended follow-up steps for what shipped since you last
  updated, one at a time, with your confirmation before anything runs.
  `mixshift update-actions` is the read-only command behind it.
- **New skill: scheduled task setup (`mx-scheduled-task`).** Say "set up a
  scheduled task" and Claude builds the whole thing so it keeps working with
  nobody at the keyboard: a persistent folder attached to the task, a service
  credential stored inside it, task instructions that re-establish everything
  at the start of every run, and a verified first run. It also repairs
  existing scheduled tasks that report "not signed in" or "No credentials
  found" on every fire.
- **New command: `mixshift task preflight`.** The first thing a scheduled run
  executes. It finds the service credential (even in a brand-new sandbox),
  verifies it against the service for real, fetches brand context for the
  brands the task uses, and either reports READY or tells you exactly what is
  blocking the run and how to fix it, with a distinct exit code per blocker.
  When the credential it finds turns out to be revoked, it automatically tries
  the next one it discovered (newest first) instead of failing on a stale
  leftover, and tells you to clean the stale one up.

### Fixed

- **Skills reliably find the MixShift CLI on Cowork.** Cowork does not run the
  plugin's session hook, so `mixshift` is never on the command path there and
  each skill has to locate the bundled CLI itself. Most skills previously gave
  up when they could not find it, and sometimes reported the plugin as "not
  installed" when it was in fact installed and working. Every skill now locates
  the CLI by scanning for it, so commands run on Cowork the same as anywhere
  else. This most affects the first thing a new Cowork user does (`mx-welcome`
  and signing in), which could previously stall.
- **Service credential setup no longer reports success from a location that
  will not survive.** In a sandboxed session with no persistent folder
  attached, setup used to write the credential somewhere temporary and look
  successful; the next scheduled run then started signed out. Setup now stops
  and walks you through attaching a folder first, and recommends read-only
  scopes unless the scheduled work actually writes.
- **Search-term data pulls return the full window again.** The search-term
  data-pull skill (and the negation, harvest, and relevance reviews built on
  it) had been reading a stale internal table that stopped updating, so recent
  date ranges came back empty. It now reads the live source table, so a pull
  returns the complete window of search-term performance.
- **Clearer message when an AWD call needs a token update.** Amazon Warehousing
  & Distribution (AWD) is a newer permission. If a merchant was connected before
  it was added, AWD lookups returned a vague "restricted" error and could get
  retried in a loop. The plugin now tells you plainly that the merchant needs
  its token updated to add the AWD role, and points you to the exact place to do
  it, so the call is not retried until it can succeed.
- **Feedback and usage reporting now work from sandboxed and scheduled
  runs.** `mixshift feedback` and the plugin's anonymized usage events used
  to post to a separate host that sandboxed environments block, so reports
  queued locally and never arrived. Both now travel through mcp.mixshift.io,
  the one domain every install already requires, so a bug report sent from a
  scheduled task actually reaches the MixShift team. Skill sharing
  (`mixshift share-skill`) rides the same path. No new domains to allowlist,
  and one less embedded credential in the plugin.
- **Large query results no longer flood the screen.** When a `data query`
  returns a lot of rows, the plugin now saves the full result to a CSV and
  gives you a short summary plus a preview of the first rows, instead of
  printing every row. Pass `--inline` if you really want the whole result
  printed, or `--rows N` for a larger inline preview. Writing to a chosen file
  with `--out` works as before.
- **Large Amazon report downloads are more reliable, and never dump a huge
  document on screen.** Fetching a big report to a file (`report get`/`report
  run` with `--out`) used to fail after a fixed timeout with no retry if the
  download was slow or the connection hiccuped, so you had to run it again by
  hand. It now keeps a slow-but-progressing download going, retries a stalled
  or dropped one automatically, and only gives up with a clear "the report is
  still ready, just fetch it again" message if every attempt fails. Fetching a
  large report without `--out` now saves it to a file and shows a preview
  rather than printing the whole document (pass `--inline` to print it all).

## 0.8.5

The ASIN-level Search Query Performance report from Amazon now works, and you can pull
it for any number of ASINs in one command.

### Fixed

- **Search Query Performance reports no longer fail.** The ASIN-level
  Search Query Performance report from Amazon needs a list of ASINs to run. Without one,
  Amazon accepted the request and then failed the report while generating it,
  with an unhelpful error. The plugin now always sends the ASIN list, and tells
  you right away if it is missing, so the report completes.

### Added

- **Pull Search Query Performance for any number of ASINs.** Amazon limits a
  single request to roughly 18 ASINs. `mixshift amazon report run` now
  automatically splits a longer list across as many pulls as it takes and
  merges the results into one file, so you can request your whole catalog at
  once. Large lists take proportionally longer because Amazon rate limits Brand
  Analytics heavily; the run tells you how many pulls it made.

### Practical guidance

- Gather the ASINs first (your key products, or a quick catalog pull), then
  pass them with `--option "asin=B0... B0..."`. A WEEK window must run Sunday to
  Saturday. In a terminal, `report run` handles any size list end to end and
  writes one merged file; in chat, keep a single request to about 18 ASINs.

## 0.8.4

Big query and export results now come back automatically instead of failing
with a size error.

### Changed

- **Large `data query` and `data export` results no longer hit a size limit.**
  Previously a query or export that returned too many rows or too much data
  came back as a size error and you had to narrow it and retry. Now the harness
  pages through the full result set for you, so you get every row. Pass
  `--out <path>` to stream a large result straight to a CSV file. If you run a
  large query without `--out`, the harness writes the result to a temporary CSV
  and tells you the file path instead of trying to render it inline.

### Practical guidance

- For big pulls, add `--out <path>` (or in chat, ask to export to CSV) so the
  result lands in a file you can open directly. This comfortably covers pulls up
  to tens of thousands of rows; for genuinely massive extracts, still narrow by
  date range or add filters.

## 0.8.3

Restores the ability to install the plugin through claude.ai surfaces (desktop
app plugin panel, Cowork, and the admin console).

### Fixed

- **Installs through claude.ai were being rejected.** A new claude.ai plugin
  validation rule disallows plugins that ship a top-level `bin/` directory,
  which blocked zip uploads and marketplace syncs of 0.8.2 and earlier. The
  `mixshift` command now lives at `harness/bin/` and is placed on the session
  PATH by a new SessionStart hook, which is the mechanism the validator
  endorses. No behavior change for existing installs: `mixshift <command>`
  works exactly as before.

### Added

- **Session hook scaffolding.** The plugin now ships a `hooks/` directory with
  a SessionStart hook (currently used for PATH registration; it also exports
  `MIXSHIFT_CLI`, the absolute path to the bundled CLI). Skills carry an
  explicit two-step fallback so every command still runs even on a surface
  where hooks are unavailable: `node "$MIXSHIFT_CLI"`, or resolving the plugin
  root from the skill's own base directory.

### Upgrade note for Cowork scheduled tasks

- Cowork does not run plugin session hooks, so scheduled-task prompts must
  not call bare `mixshift`. If you have a scheduled task created before
  0.8.3, update its stored prompt to resolve the CLI entrypoint at runtime
  (see the mx-auth-service-setup skill's runtime-discovery block) and invoke
  commands as `node "$MIXSHIFT_CLI" <command>`. Interactive skills are
  unaffected; they fall back automatically.

### Upgrade note for direct-CLI users

- If you cloned the repo and symlinked or PATH-exported `bin/mixshift` per the
  old install guide, update your link: the entry point moved to
  `harness/bin/mixshift`. Example:
  `sudo ln -sf <clone>/plugins/mixshift-ai/harness/bin/mixshift /usr/local/bin/mixshift`.

## 0.8.2

A new way for Claude Team and Enterprise admins to roll the plugin out to their
whole organization.

### Added

- **Organization-level install through the Claude admin console.** Admins can
  now deploy `mixshift-ai` from the Claude admin console, either by uploading a
  release zip from our GitHub Releases page or by pointing the console at a
  private mirror that tracks our public stable branch automatically. Every
  tagged release now publishes two install zips (a marketplace-layout zip for
  the console and a single-plugin zip), and there is a new
  "Organization-level install (Claude admin console)" guide in the install docs.

### Fixed

- **Ad group names in query results.** Warehouse queries and exports that
  surface ad-group-level rows now show the ad group name again alongside its
  id, restoring a data point that had briefly gone missing from data
  exploration.

## 0.8.1

Readable names instead of raw numbers in your results.

### Changed

- **Skills now show names, not just IDs.** Where results used to print an
  opaque campaign, ad group, keyword, or target number, they now lead with the
  human-readable name and keep the id alongside it (the id is still there for
  any follow-up change you make). Product rows show the product title next to
  the ASIN. This applies across data exploration, the Amazon Ads views, and the
  ASIN target negation report.

### Added

- **`mixshift data asin-titles`** turns a list of ASINs into their product
  titles and brands. Ask for the titles behind a set of ASINs and the plugin
  resolves them from your catalog (and tells you which ones it could not find
  so they can be looked up live).

## 0.8.0

Event stakes on the brand timeline, and automatic publishing of brand context
edits for brands you have shared with your team.

### Added

- **Event stakes on the brand timeline.** Record the events that move a brand's
  numbers (promotions, stockouts, media spikes, price tests, launches, content
  and strategy changes) as first-class stakes. `mixshift timeline add` now takes
  a typed `--category`, a required `--interpretation` (what the event means for
  the brand), an optional date range (`--ts` and `--end`, backdated or scheduled
  ahead), scope refs (`--affects`), a magnitude (`--intensity`), a `--source`,
  and an initial `--evidence` object.
- **Corroboration.** `mixshift timeline corroborate <event-id>` attaches
  evidence to a stake and moves its status (unverified, corroborated, disputed,
  no effect) as the data comes in. Every corroboration is recorded as its own
  attributed timeline event, so the history of what the data showed is
  preserved alongside what the team declared.
- **Stake-aware timeline browsing.** `mixshift timeline list` gains `--stakes`,
  `--category`, `--status`, `--source`, `--affects`, `--overlap` for interval
  questions like "what was live that week", plus `--until` and
  `--include-future` for scheduled stakes.
- **Reports capture the story.** The monthly report skill now asks "what
  happened here?" when it finds an unexplained swing and, with your
  confirmation, records the answer as a stake it can cite. The daily health
  check can propose a suggested stake for an anomaly, or corroborate an
  existing one when the anomaly matches a known event.
- **Automatic publishing for shared brands.** Once a brand has been published
  to your team's org store, later brand-context edits publish back
  automatically after each write. The publish is quick, best-effort, and never
  overwrites a teammate's divergent copy; a one-line notice confirms each
  share. Brands you have not shared stay local until you run
  `mixshift context push`, and `mixshift context status` now points out
  unshared work.

### Changed

- Brand setup guidance now ends with an explicit first share
  (`mixshift context push`), and the welcome flow and FAQ point earlier
  adopters at the one-time `mixshift context migrate`.
- `brand key` commands respond faster when the org store is slow to reach
  (the mirror step is now bounded at two seconds, matching the other
  background sync paths).

## 0.7.4

Sturdier behavior when something goes wrong: clearer messages, no more crashes on a couple of edge cases, and more accurate run history.

### Fixed

- **A broken brand list no longer crashes a command.** If your local brand
  registry file ends up malformed or in an older format, commands like
  `brand key add` now stop with a clear message telling you to run
  `mixshift brand discover` to rebuild it, instead of failing with a raw error.
- **A bad plugin download now tells you how to fix it.** If the plugin's program
  file gets cut short during a sync (which previously broke every command,
  including help and feedback), the CLI now detects it and prints a short
  re-sync instruction instead of an unreadable crash.
- **More accurate run history.** A skill run that lands on a RED verdict is a
  successful run, and is now recorded that way. Previously some completed runs
  were logged as if the save had failed, and genuine save failures are now
  reported clearly.

## 0.7.3

A clear starting point for people who do not have a MixShift account yet.

### Added

- **New-user registration handoff.** When someone brand new tries to sign in or
  set up the plugin without a MixShift account, the plugin now points them to the
  right first step instead of failing quietly: create an account, connect your
  Amazon accounts, and activate ads and retail data, with a link to the getting
  started guide. It also sets expectations up front that most accounts finish
  populating within 24 to 48 hours of activation (large catalogs can take longer),
  so the data-backed skills become useful once the first pulls land. The sign-in,
  consent, admin, and developer pages carry the same pointer.

## 0.7.2

Internal telemetry accuracy only; no changes to any feature, command, or workflow.

### Fixed

- The plugin now records which Claude surface a session runs in (desktop app,
  Cowork, or terminal) accurately. This affects MixShift's own usage telemetry
  only and is invisible to your workflows.

## 0.7.1

Live Amazon Warehousing & Distribution (AWD) inventory and inbound shipments,
plus a small Amazon Ads documentation correction.

### Added

- **Amazon Warehousing & Distribution (AWD) lookups.** `mx-amazon-retail` can now
  read your AWD inventory and inbound shipments straight from Amazon: current
  stock per SKU in AWD distribution centers, and the inbound shipments flowing
  into them. Available for US sellers enrolled in AWD; just ask for "AWD
  inventory" or "inbound shipments to AWD."

### Fixed

- **Corrected the Sponsored Brands vs Sponsored Display media-type note** in
  `mx-amazon-ads` so the creative media-type guidance reads accurately.

## 0.7.0

Shared brand context across your team, clearer beta telemetry, and steadier
Amazon report pulls.

### Added

- **Shared brand context across your team.** Your brand context now lives in a
  MixShift org store, so everyone who works a brand builds on the same verified
  knowledge instead of a separate private copy. Before a skill reads a brand,
  the plugin quietly pulls any updates a teammate published, so you are always
  working from the current picture. Your local files under `~/.mixshift/` stay
  in place as a fast cache, and nothing about how the skills read context
  changes.
- New `mixshift context` commands (`status`, `pull`, `push`, `sync`,
  `migrate`) show what is in sync, publish your context to the org store, and
  pull teammates' updates. If you set up brand context before this release, run
  `mixshift context migrate` once to publish it so your team can build on it.
- A new brand timeline (`mixshift timeline list` and `add`) records what
  happened to a brand over time: context edits, Amazon Ads changes, and notes
  you add, each attributed to the person or automation that made it, in one
  shared history.
- Marking a brand as "key" now shares that with your org, so teammates can see
  which brands each person focuses on.

### Changed

- **Slow or rate-limited Amazon report pulls are steadier.** When Amazon
  returns a rate-limit response in the middle of a report run, the plugin now
  backs off and retries automatically instead of surfacing it as a failure, so
  a busy-Amazon moment no longer ends the pull.
- **Beta telemetry is clearer, and records more during the beta.** Usage events
  are now attributed to your MixShift account and the specific person or service
  credential that ran them (during the beta this is intentionally not anonymous,
  so we can understand real usage and improve it). The command lines you run are
  captured to see how the plugin is used, with credential-shaped values stripped
  before anything is stored. We still do not collect query results, your tokens,
  your brand context file contents, or your chat with Claude. The full
  disclosure and opt-out are in [`docs/privacy.md`](./docs/privacy.md), and the
  first-run notice now says this plainly.

### Fixed

- A key-brand change in `--json` mode no longer waits on the org-store sync
  before returning its result on a slow or unreachable network. The sync is now
  bounded, so scripted callers get their output promptly either way.

## 0.6.4

Connect more AI clients, clearer waits on slow Amazon pulls, and a tidied-up
TACOS goal field.

### Added

- You can now connect other AI clients to MixShift with the same sign-in. The
  setup guide covers pointing Cursor and Codex at the MixShift server and
  setting up a ChatGPT app, alongside the existing Claude clients.

### Changed

- Slow Amazon pulls now tell you what to expect. Before a report or a brand
  setup data pull that takes a few minutes, the plugin says so up front and
  reports back when it finishes, instead of going quiet. Rate-limit responses
  on Brand Analytics search-terms reports are now called out as normal and
  expected, so a slow pull is not mistaken for a broken one and is never
  canceled just for being slow.
- The account-level TACOS goal is now a single field named "TACoS goal"
  (`tacos_goal_pct`). Brand context files that used the older name
  (`tacos_target_pct`) keep working unchanged; nothing needs to be re-entered.
- Branded sales reporting is more accurate: product titles and brands now come
  from the most recent catalog row per product. The brand setup guide also
  explains common warehouse data quirks (merchant-fulfilled inventory, and
  advertising activity on a product with no current inventory rows) so they are
  read as expected patterns rather than errors.
- The setup docs no longer feature the legacy raw-MySQL sign-in path. Browser
  sign-in and service credentials are the supported ways to connect; the legacy
  command still exists for anyone who was relying on it.

## 0.6.3

First-run fixes learned from the first live onboarding calls, clearer setup
language, and a sign-in attribution fix.

### Added

- Setup now checks for Node.js before running anything else. On a machine
  without Node, plugin commands previously stalled with no error; the welcome
  flow now spots the gap and walks you through installing Node 20 or newer for
  your platform.
- The Claude Code install guide gains a permission-mode step, so your first
  session is not interrupted by a wall of approval prompts.
- Brand discovery results now render as a proper table in chat. The brand list
  stays readable in Cowork instead of collapsing into unaligned text.

### Changed

- Setup and onboarding copy now says "brand setup" and "brand context"
  throughout. (Some earlier screens called this a "cold start".)
- The Cowork install guide is more resilient: clearer marketplace steps, new
  troubleshooting entries for a missing plugin menu and add-marketplace
  failures, and a note that the sign-in approval page may say "return to your
  CLI" (that just means: come back to the chat and say you are done).

### Fixed

- Usage diagnostics now correctly record the work email you provide at
  sign-in. Previously only the shared account login was recorded, so support
  could not tell which teammate hit a problem. (This was always part of the
  disclosed diagnostics; see the privacy doc.)

## 0.6.2

A follow-up to 0.6.1: the sign-in network-block guidance now covers personal Pro and
Max plans, not just Team/Enterprise.

### Fixed

- The sign-in remediation previously described only the Team/Enterprise org-admin path,
  which is a dead end on a personal Pro or Max plan. `mixshift doctor`, the sign-in error
  message, and the personal-Cowork install guide now include the personal-plan fix: add
  the required domains yourself under Settings > Capabilities > "Allow network egress" >
  "Additional allowed domains", then start a new conversation. The guidance also flags the
  known Cowork bug where domains added under "Package managers only" mode aren't enforced
  (set the mode to "All domains").

## 0.6.1

A first-run reliability fix for Cowork and Claude Code. When the host sandbox
blocks the connection to MixShift, sign-in now fails clearly and tells you how
to fix it, instead of dead-ending on a cryptic network error.

### Changed

- Sign-in failures are now actionable. If the plugin cannot reach MixShift
  because the Cowork or Claude Code sandbox has not allowlisted its address, you
  get a plain explanation and the exact next step (allowlist the domain, or run
  `mixshift doctor`) rather than an opaque "network error" with no way forward.
- The welcome flow no longer hands you a sign-in link it cannot complete. If the
  connection is blocked, it stops and points you to the fix instead of leaving
  you waiting on a link that never works.

### Fixed

- Removed sign-in guidance that told you to run `mixshift` in your own terminal.
  The bundled command is not installed system-wide, so that produced a
  "command not found" dead end; sign-in now keeps you on a path that works.

## 0.6.0

The first stable beta release. It bundles the data, brand-context, and branding
work since 0.5.40 into the version the closed beta runs on.

### Added

- Large query results now come back complete. `mixshift data query` automatically
  pages through the service's per-request row and byte limits, so you no longer have
  to split a big pull into smaller queries by hand.
- New "Querying from your own app" section in the auth-setup docs, for connecting
  your own application directly to your MixShift data.

### Changed

- Refreshed MixShift branding: the new monogram logo and updated brand green now
  render across generated reports and the design system.
- Brand-context-driven skills now read your brand brain when deciding whether they
  have enough context to run, so they no longer show a false "blocked by context"
  when a brand brain is already in place.
- Building brand context now draws enrichment from the brand brain directly. The
  separate enrich step is folded into the build, so onboarding a brand takes one
  fewer manual command.

### Removed

- The standalone `brand enrich` command is retired. Its work now happens
  automatically as part of building brand context.

## 0.5.40

A reliability and transparency release: feedback is never dropped, the update
instructions work on every install, and you can read what changed without
leaving the plugin.

### Added

- **`mixshift whatsnew`** shows recent release notes right in the plugin. Run it
  any time to see what changed in the latest releases. It reads the published
  changelog (cached for a day, and it still works from cache when you are
  offline), and the "update available" notice now points you to it.

### Changed

- The "update available" notice now prints an update command that works no
  matter how the plugin was installed: the fully qualified
  `claude plugin update mixshift-ai@mixshift`, plus a note to add `--scope local`
  when you installed it for a single project. The previous notice printed a bare
  command that could fail with "Plugin not found" on project-scoped installs.
- For a brand that spans more than one Amazon seller account, brand context now
  picks the primary account by actual revenue and ad spend, falling back to the
  earlier heuristic only when those are unavailable.

### Fixed

- Sending feedback no longer fails when there is no email saved in your profile.
  `mixshift feedback` now picks up your signed-in identity automatically, and if
  none is available it still sends your message instead of losing it (and
  suggests signing in so we can follow up).

## 0.5.39

A correctness and consistency release. It folds in a full review pass across
the skills, hardens the build, and renames one skill for consistency.

### Changed

- **Renamed the `mx-report-pull` skill to `mx-amazon-report`.** This lines it up
  with the rest of the Amazon API skills (`mx-amazon-ads`, `mx-amazon-retail`,
  `mx-amazon-amc`, `mx-amazon-dsp`). The slash command is now
  `/mixshift-ai:mx-amazon-report`. The underlying `mixshift amazon report ...`
  CLI commands are unchanged, so any scripts that call the CLI keep working.

### Fixed

- Onboarding now points to the correct command for ad-hoc SQL
  (`mixshift data query`).
- Unattended and scheduled sessions locate their service credential reliably at
  run time instead of assuming a fixed path.
- The AMC and DSP skills now discover instances and advertisers correctly when
  the signed-in account manages other accounts, including seats and advertiser
  IDs that sit beneath a managed account.
- Large advertiser and account identifiers are read back without rounding.
- Amazon Ads write actions (for example pausing campaigns or changing bids)
  preview a dry run first and require an explicit, separate confirmation before
  anything is committed.
- Search Query Performance and Brand Analytics tables now show up when listing
  available warehouse tables.
- Live featured-offer pricing reads are attributed to the correct merchant and
  marketplace.

### Removed

- Removed an internal-only skill that was not intended to ship in the public
  plugin.
