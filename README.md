<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="plugins/mixshift-ai/harness/assets/design-system/mixshift-logo-white.svg">
    <img alt="MixShift" src="plugins/mixshift-ai/harness/assets/design-system/mixshift-logo-dark.svg" width="300">
  </picture>
</p>

# mx-claude-plugin

A Claude plugin for MixShift customers — Amazon advertising + retail data exploration and analytical workflows, built by [MixShift](https://mixshift.ai).

**Status:** Beta. Everything that needs only sign-in is usable today: warehouse query and export (`mx-data-explore`), on-demand Amazon SP-API reports, live retail lookups, AMC and DSP analytics, and Amazon Ads management (including audited writes). The analytical PPC tier (daily health checks, bid management, search-term workflows) needs a one-time brand-context build per brand and is rolling out in waves as each skill is validated.

---

## What this is

`mixshift-ai` is a Claude plugin that lets you work with your Amazon advertising and retail data from inside Claude. Sample and export your MixShift warehouse, run ad-hoc SQL, pull reports and live lookups straight from Amazon, and make audited changes to your Amazon Ads campaigns and, through a preview you approve, your product listings. Everything routes through a bundled CLI that signs in with your MixShift account. Warehouse access is read-only; any change to Amazon previews first and is sent only after you confirm it.

## What the plugin can do

Everything runs through the bundled `mixshift` CLI, which signs in once with your MixShift account and routes every call through MixShift's auth service at `mcp.mixshift.io` over a single Bearer token. There are no raw database passwords on disk and no per-user IP whitelist; the service holds the one static egress IP server-side.

- **Authenticate to MixShift.** Browser-based sign-in for people, or an admin-issued service credential for unattended runs (scheduled Cowork tasks, CI, cron). Tokens are short-lived and stored locally at `~/.mixshift/auth/credentials`. `mixshift auth status` shows who you are signed in as and whether your session is still good, without signing you in or changing anything.
- **Explore your historical warehouse data.** Query, sample, and CSV-export the MixShift warehouse: Sponsored Ads (SP/SB/SD), DSP, Seller and Vendor Central revenue and orders, inventory, and catalog. Read-only. Large query and export results come back in full: the harness pages through big result sets automatically and streams them to a CSV file (pass `--out` to pick the path) instead of failing with a size error.
- **Pull fresh data straight from Amazon.** On-demand SP-API reports (Sales and Traffic, Brand Analytics, FBA, orders, returns, vendor), live retail lookups (catalog, inventory, finances, pricing, promotions), AMC clean-room SQL, DSP reports, and SP-API pricing batches. For data the warehouse does not already hold, or a specific ad-hoc window.
- **Make changes to your Amazon Ads account.** Pause and enable campaigns, edit bids and budgets, and create or delete keywords, ASIN targets, and negatives across Sponsored Products, Brands, and Display. Group campaigns into a portfolio with a monthly or date-range budget cap (new). Every write previews as a dry run first and is sent to Amazon only after you confirm the exact change set; each committed change is logged with an audit id.
- **Edit your product listings.** Titles, bullets, descriptions, backend keywords, the Item Highlight, images, and product facts such as ingredients, diet tags, nutrition, item weight, counts and size. Claude shows the before and after and any issues Amazon reports, and commits only after you approve it in a later message. Variations, condition, price and offer data stay in Seller Central.
- **Work your Walmart Connect campaigns (beta).** For Walmart advertisers MixShift has connected to your account: list campaigns and their status, pull Walmart's performance reports (spend, clicks, impressions, for example the last 30 days by campaign), and make previewed changes to campaigns, keywords and bids. Uses the same plugin sign-in; no separate connector.
- **Read your Walmart Marketplace seller account (beta).** For sellers connected to your MixShift account: one line per SKU of what is selling, what you have, what is inbound, how many days it will last and what to reorder, plus orders, items, inventory and inbound shipments. Read only: it never changes anything on Walmart. Stock and days of supply need Walmart Fulfillment Services, and connections are opening account by account.
- **See a skill in action first.** Say *"demo"* and pick one, or name it (*"demo Walmart Connect"*): Claude walks you through what the skill does on your own account, reading first, with any change shown only as a preview. Skills add demos over time; *"help"* lists the ones available.
- **Run analytical PPC workflows.** Daily health checks, runaway-spend detection, bid reviews, monthly reports, portfolio triage, and the search-term suite. These read a one-time brand-context build per brand (see [Available skills](#available-skills)) and are rolling out in waves.
- **Share brand context across your team.** Brand context lives in a MixShift org store, so everyone working a brand builds on the same verified knowledge instead of a separate private copy. Before a skill reads a brand, the plugin quietly pulls any updates a teammate published, and once you have shared a brand, your later edits publish back automatically. `mixshift context` (`status`, `pull`, `push`, `sync`, `migrate`) syncs it; a brand timeline (`mixshift timeline`) records context edits, Amazon Ads changes, and notes you add, each attributed to the person or automation that made it. Your local files stay as a fast cache the skills read.
- **Record event stakes on the brand timeline.** Capture the events that move a brand's numbers (promotions, stockouts, media spikes, price tests, launches, content and strategy changes) as typed, dated stakes with `mixshift timeline add`, then attach evidence and a verdict with `mixshift timeline corroborate` as the data comes in. Reporting skills use stakes as evidence when they explain performance, and can capture new ones as you review a report.

## Which install path is right for me

Pick the row that matches your situation:

| Your situation | Use | Doc |
|---|---|---|
| You're a MixShift customer, want to install on your own Cowork seat | **Cowork — Personal install** | [`docs/install/cowork-personal.md`](./docs/install/cowork-personal.md) |
| You're a Cowork org admin, want to deploy to your whole team | **Cowork — Organization install** | [`docs/install/cowork-organization.md`](./docs/install/cowork-organization.md) |
| You're a Claude Team/Enterprise admin, want to deploy via the admin console | **Organization-level install (Claude admin console)** | [`docs/install/org-admin-console.md`](./docs/install/org-admin-console.md) |
| You use Claude Code (terminal-based) | **Claude Code** | [`docs/install/claude-code.md`](./docs/install/claude-code.md) |
| You want the harness CLI directly (without a plugin host) | **CLI direct** | [`docs/install/cli-direct.md`](./docs/install/cli-direct.md) |

All these paths land at the same place: a working `mixshift` CLI on your machine, plus the plugin's skills available to Claude. After install, every path goes through the same browser-based sign-in flow — kicked off automatically by the `welcome` skill on first chat.

Using a non-Claude AI client? You can also point Cursor or Codex at the MixShift server, or set up a ChatGPT app, with the same sign-in. See [Connecting other AI clients](./docs/auth-setup.md#connecting-other-ai-clients-cursor-codex) in the auth setup guide.

## Quickstart (Cowork — Personal install)

The most common path:

1. In Cowork desktop: **Customize** → **+** → **"Add marketplace from GitHub"** → paste `miXshift/mx-claude-plugin`.
2. Open the Directory → install `mixshift-ai`.
3. In a Cowork chat, say: **"welcome"** or **"how do I get started"**. Claude walks you through sign-in inline: it gives you a sign-in link for your MixShift account, then verifies the connection. Takes about 30 seconds.
4. From there you can:
   - **"explore my data"** — sample tables, export CSVs, run ad-hoc queries
   - **"what brands do I have access to"** — discovery
   - **"export this brand's campaign data to CSV"** — bulk extraction

Full step-by-step in the install docs.

## Available skills

The plugin ships **38 skills**. Each is invoked naturally in chat: say what you want and Claude picks the right one. Two tiers, based on whether the skill needs a brand-context build first:

### Available right after sign-in (no brand setup needed)

| Skill | What it does |
|---|---|
| `mx-welcome` | First-run orientation: your current state and suggested next steps. |
| `mx-help` | Navigation and discovery hub: what the plugin can do, how to fix something, where the docs are. Say "help" or "what can this do". |
| `mx-update` | Guides updating the plugin for your surface (terminal, Claude Code, or Cowork), shows what changed, and walks any recommended post-update catch-up actions. Say "update the plugin" or "catch me up". |
| `mx-auth-login` | Sign in via browser, switch accounts, refresh expired sessions. |
| `mx-auth-service-setup` | Set up an admin-issued service credential for unattended runs: scheduled Cowork tasks, CI, cron. |
| `mx-scheduled-task` | Build or repair a scheduled MixShift task end to end: durable anchor folder, service credential, task instructions that preflight every run, verified first run. Say "set up a scheduled task" or "fix my scheduled task". |
| `mx-data-explore` | Query, sample, and CSV-export your MixShift warehouse: Sponsored Ads (SP/SB/SD), DSP, Seller / Vendor Central operational revenue, inventory, catalog. Read-only. |
| `mx-amazon-report` | Pull Amazon SP-API reports on demand, straight from Amazon, for any merchant and window: Sales and Traffic, Brand Analytics, FBA inventory, orders, returns, vendor reports. Read-only. |
| `mx-amazon-retail` | Live SP-API retail lookups: catalog, inventory, orders, finances, listings, offer pricing, promotions (deals, coupons, price discounts), FBA inbound shipments, Subscribe & Save, and customer review topics. The title / brand source for ASINs missing from the warehouse. Reads, plus guarded listing edits (preview first, sent only after you confirm). |
| `mx-amazon-inbound` | Walk an FBA inbound shipment step by step: create the plan, packing, placement, carrier, labels and tracking, or cancel. Every fee is shown first and committed only after you confirm it. The look-up side (plan and shipment status, tracking, past boxes as case-pack templates, prep details) works for everyone; building a shipment needs a service credential with shipment write access from your MixShift admin. |
| `mx-amazon-amc` | Answer AMC questions with the MixShift AMC app's tested reports (the app's own query, definitions and country, with a link to the run), or run your own Amazon Marketing Cloud (AMC) clean-room SQL: submit a query, poll it, fetch the result CSV. Build AMC audiences, including lookalike audiences from a seed, from a plain description and activate them on DSP or sponsored ads (previewed first, applied only on your confirmation). |
| `mx-amazon-dsp` | Read your Amazon DSP account setup (campaigns, line items, creatives, approval status), pull DSP reports on demand, read the delivery forecast Amazon makes for an order and its alerts, look up deals, frequency groups, inventory and studies (read only), and build campaigns and line items from a launch plan. It checks that an order is ready before you switch it on, can keep a line item to Amazon-owned and Publisher Direct supply, and can build a responsive ecommerce ad. Everything it builds is created paused, and every change previews first and is sent only after you confirm it. |
| `mx-amazon-shelf` | The Amazon shelf as a shopper at a zip sees it: who has the Buy Box and with what delivery promise, every seller on a listing with prices, where ASINs rank for a keyword (organic and sponsored, desktop and mobile) with badges and coupons, how that rank moved day by day for the keywords your organization tracks (owners, admins, managers and builders add, remove and pause them from the plugin), the product page as it renders, and who a seller is. Public shelf observations through MixShift's service, dated, metered against a monthly allowance. Say "demo Amazon shelf". Beta: ask MixShift to enable it. |
| `mx-featured-offer-check` | Check which of your ASINs hold the Amazon featured offer (the Buy Box) and which do not: the answer Amazon gives per shopper segment, with its share of views, then the shelf for each ASIN you lose, so the loss is explained (promise, price, no featured offer, offer missing) by location on one page. Reads only; resumable. Say "demo featured offer check". Beta. |
| `mx-amazon-ads` | Read and change a live Amazon Ads account: campaign / ad group / keyword / target lists, live bids and budgets, recommendations, plus pause / enable, bid and budget edits, portfolios with a budget cap (new: read back after each change), and keyword / target / negative create and delete across SP / SB / SD, Sponsored Products Review Requests (US beta) and Full-Funnel campaigns (new: built small and read back first), Sponsored Display creatives, and finding Creative Asset Library images by name or adding a new one from a link. Writes preview first and need your explicit confirmation. |
| `mx-labels` | The labels your team puts on ASINs and Amazon campaigns (Item Group, Brand, Nickname, Parent ASIN, Item Label 1 and 2, Tags 1 to 4, and for campaigns Manager and Objective): which fields your account has and what each is named, which values are in use, the labels on specific items or campaigns, what changed and who changed it. Changes preview first, apply only after you confirm the exact change set, and can be undone. Not sub-brands (that is `mx-brand-context`). Labels are turned on account by account. |
| `mx-walmart-ads` | Walmart Connect for the Walmart advertisers connected to your MixShift account: campaigns and ad groups with status and budgets, items, keywords and bids, and performance reports such as the last 30 days by campaign. Changes preview first and need your explicit confirmation. Beta: when no advertiser is connected yet, the skill walks an admin on your Walmart ad account through adding MixShift as a partner in Ad Center. |
| `mx-walmart-retail` | Beta. Your Walmart Marketplace seller account, read only: one view per SKU of what is selling, what you have, what is inbound, how many days it will last and what to reorder, plus orders, items, inventory and inbound shipments. For sellers connected to your MixShift account; a Seller Center admin connects one on the web. It never changes anything on Walmart. |
| `mx-feedback` | Send feedback, bug reports, or feature requests to MixShift directly from chat. |
| `mx-share-skill` | Share a skill you built with the plugin so MixShift can add it to the library. Say "I built a skill". |
| `mx-brand-context` | One-time per brand: build the brand-context layer that unlocks every analytical skill below. Walks you through SellerID confirmation, campaign-structure detection, brand-term collection, and posture / target capture. (Formerly `mx-account-cold-start`.) |
| `mx-max-forecast` | The max tier of forecasting: a revenue forecast for one account, or for one brand inside an account, explained with its measured accuracy. Serves the forecast the MixShift forecasting app published, or one the service computes from your warehouse history with the same engine, labelled as computed; asks for your sponsored ads budget and runs the forecast on it. |

### Require brand context (run `mx-brand-context <brand>` first)

| Skill | What it does |
|---|---|
| `mx-meeting-intake` | Turn recorded meetings (Fireflies first) into follow-ups and brand context you approve: sets up by interview, connects and tests your task tool (or uses the brand timeline), offers only clear tasks, and learns from your edits. Say "process my meetings" or "turn this call into tasks". |
| `mx-daily-health-check` | Comprehensive daily exception-based account review — spend / ACoS anomalies via percentile-based confidence intervals, broken into campaign-type / objective / item-group cuts. |
| `mx-runaway-spend-check` | Acute daily keyword-level overspend detection — flags T-1 spikes + zero-conversion runaways. |
| `mx-keyword-bid-health` | Weekly keyword-level bid review — scale-up candidates with proven conversions, pullback candidates on high-ACoS. |
| `mx-budget-balance` | Weekly Sponsored Products budget-mix pass: budget-capped efficient campaigns to raise, efficient underspenders to widen (bids, advisory), poor performers to cap, each with a reason. Changes stay within a per-change limit, preview first, applied only after you confirm; scheduled runs file a proposal a person approves. Say "demo budget balance". |
| `mx-monthly-report` | MoM / YoY performance report in MixShift's analytical voice, H-Bridge efficiency, item-group highlights, forecast beat/miss, Looking Ahead. |
| `mx-max-report` | The max tier of MixShift reporting: a client-ready brief plus a private internal companion (talking points, numbers to keep off the call, last call's commitments checked against the data), on any cadence. Intelligence-served core figures, page-view-weighted Buy Box, live featured-offer diagnosis; works out of the box on brand-new or empty accounts. |
| `mx-dsp-plan` | Plan a month or quarter of Amazon DSP with Amazon Marketing Cloud: checks the AMC datasets it needs, audits past DSP (including where it actually served), sets the bar from your margins, profiles customer pools and the persona traits that set buyers apart, writes a bottom-line-up-front plan page, and builds the AMC audiences behind each line plus one holdout that shows what DSP added. Audiences preview first and are created only on your confirmation. |
| `mx-portfolio-quick-scan` | Multi-brand daily triage. One status card per brand: do I need to log in today? GREEN / YELLOW / RED verdicts. |
| `mx-portfolio-dashboard` | A shared dashboard, refreshed on a schedule you set, of every brand and account: what needs attention today (data stopped, sales and spend outside the normal range, ACoS/TACoS, stock and cover, Buy Box, slow movers, suppressed listings, account health), team activity, and alert rules per brand you change by asking. Beta; Vendor Central accounts show ads only for now. |
| `mx-search-term-negation` | Search-term irrelevance analysis + surgical negative keywords. |
| `mx-search-term-harvest` | Promote high-performing auto / broad search terms to explicit keyword targeting. |
| `mx-search-term-data-pull` | Pure data-extraction layer for search-term analysis (consumed by negation + harvest). |
| `mx-phrase-negative-discovery` | Phrase-negative candidates from n-gram decomposition of the search-term corpus. |
| `mx-asin-target-negation` | Phase 2 negation review for ASIN targets matched through auto / category / PAT paths. |
| `mx-ppc-relevance-check` | Semantic relevance classification for search terms and ASIN targets — separate from threshold logic. |

## Requirements

- A Claude account (Cowork or Claude Code)
- An active MixShift customer account: each person signs in as themselves with their own Google or Microsoft work account to authenticate the plugin (through a browser-based sign-in, never pasted in chat)

No MixShift account yet? Create one at `https://www.mydashapplications.com/auth/registration`, then connect your Amazon accounts and activate ads + retail data per the [getting started guide](https://know.mixshift.io/en/articles/9584082-getting-started-with-mixshift). Most accounts are fully populated within 24-48 hours of activation; large catalogs can take longer.

That's it. The plugin holds a short-lived token after sign-in (24h access / 30d refresh), stored at `~/.mixshift/auth/credentials` on your machine. No raw database passwords on disk, no IP whitelist setup — MixShift's auth service holds the single egress IP server-side.

Everything else — brand context, run history, output destinations — lives at `~/.mixshift/` on your local machine. The plugin manages it.

## Architecture in one paragraph

A deterministic harness (the `mixshift` CLI, bundled in this repo) handles authentication, pre-fetch, validation, and audit. Claude (the model) analyzes pre-fetched data and writes recommendations; it never reads SQL files directly and never executes queries itself. Warehouse access is read-only. Writes to Amazon (Ads changes, listing edits, FBA inbound shipments) go through the harness's audited path: the service validates the change, snapshots current state, and returns a preview, and nothing reaches Amazon until you confirm it with an explicit commit. The harness writes all state to `~/.mixshift/` on your machine; the plugin install itself ships no customer data.

## Security & privacy

- **The warehouse is read-only.** Every warehouse user issued by MixShift has SELECT permissions only, so no plugin command can modify warehouse data. Changes to your live Amazon Ads account are a separate, audited path: they preview first and reach Amazon only after your explicit confirmation (see `mx-amazon-ads`). Listing edits follow the same rule: Claude shows the before and after, and the change is sent only after you approve it (see `mx-amazon-retail`). FBA inbound shipment changes follow the same rule: every fee is shown first and committed only after you confirm it, and they need a service credential with shipment write access (see `mx-amazon-inbound`).
- Your **session tokens** (Bearer + refresh, issued by MixShift's auth service on sign-in) live at `~/.mixshift/auth/credentials` on your local machine, mode 0600. They never leave your device. You sign in on the MixShift sign-in page in your browser with your own Google or Microsoft work account; neither the plugin nor Claude ever sees those credentials.
- Tokens are short-lived: 24h access, 30d refresh. Expired access tokens auto-refresh; if the refresh token expires or is revoked, you re-run `welcome` / `auth login` to sign in again. No per-user IP whitelist coordination — MixShift's auth service holds the single static egress IP that talks to the warehouse.
- **Beta telemetry:** during the beta, the plugin sends usage events (which skills run, query timings, onboarding funnel transitions, and the command lines you run) to MixShift's Supabase so we can iterate. During the beta these are attributed to your MixShift account and the person or service credential that ran them (intentionally not anonymous, so we can understand real usage and improve it); command lines have credential-shaped values stripped before anything is stored. We do **not** collect query result contents, your tokens, your brand context file contents, or your chat with Claude. Full details + opt-out instructions in [`docs/privacy.md`](./docs/privacy.md). The welcome screen shows a short notice on first run.

## License

Source-available under PolyForm Perimeter License 1.0.0. See [`LICENSE`](./LICENSE).

In plain English: MixShift customers and individual users may install, run, modify, and fork the plugin for their own internal use. Commercial use that competes with MixShift's products requires a separate license. Full terms in `LICENSE`; the author's prose summary is at <https://polyformproject.org/licenses/perimeter/1.0.0/>.

## Productization status

This is a hard fork of MixShift's internal agent system, reorganized for distribution to MixShift customers. Fork point and attribution: [`UPSTREAM.md`](./UPSTREAM.md). The patent-pending MixShift bridge math (App. No. 19/070,768) anchors causal attribution claims; deterministic functional relationships only, not probabilistic statistical inference.

## Contributing

See [`CONTRIBUTING.md`](./CONTRIBUTING.md). Contributions require a contributor license agreement that assigns rights to MixShift, given the patent surface of the underlying domain.

## Contact

- Issues + discussions: open a GitHub issue on this repo.
- Customer support + beta access: through your existing MixShift account team.
- In-plugin: `mixshift feedback "your message"` from a terminal, or **"send feedback to mixshift: ..."** in chat.

## FAQ

Common questions (auth, data visibility, team usage, troubleshooting) in [`docs/faq.md`](./docs/faq.md).
