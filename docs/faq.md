# FAQ

Common questions about `mixshift-ai` across all install paths. If something isn't covered, open a GitHub issue or send `mixshift feedback "your question"` and we'll add it.

---

## Install + access

### Which install path should I use?

| Your situation | Use |
|---|---|
| Solo MixShift user on Cowork | [Cowork — Personal install](./install/cowork-personal.md) |
| Team admin deploying to your org's Cowork | [Cowork — Organization install](./install/cowork-organization.md) |
| Claude Team/Enterprise admin deploying via the Claude admin console | [Organization-level install (Claude admin console)](./install/org-admin-console.md) |
| Claude Code (terminal CLI) | [Claude Code](./install/claude-code.md) |
| Scripting / CI / no plugin host | [CLI direct](./install/cli-direct.md) |

You can mix and match — there's no conflict between, e.g., installing on Cowork personally and also building the CLI from source for ad-hoc shell scripts. They share the same `~/.mixshift/` state.

### Do I need a Claude / Anthropic enterprise account?

No. A regular Cowork or Claude Code account works. You need a MixShift customer account for the warehouse credentials, but Claude-side it's just a standard install.

### Does this work on Windows? Mac? Linux?

Yes to all three. The harness is Node 20+, the bundled CLI is platform-portable. Some shell-command syntax in the docs assumes a Unix-y terminal (bash/zsh); on Windows use Git Bash, WSL, or translate paths and quoting as needed.

### Is `mixshift-ai` available in Anthropic's official plugin marketplace?

Not yet. Today you install from the public GitHub repo (`miXshift/mx-claude-plugin`). Submission to Anthropic's "Anthropic & Partners" curated directory is a future move; until then, install from GitHub via the docs above.

### The app says "Marketplace sync failed" (or "Failed to add marketplace") when I add the plugin. What do I do?

This is almost always a temporary failure on the Claude side, not something you did wrong, and a retry fixes most cases: remove the failed marketplace entry if one appeared (three-dot menu → **Remove**), then add it again. On Windows, if it keeps failing, fully quit Claude and delete any `temp_github_*` folders under `%USERPROFILE%\.claude\plugins` before retrying (antivirus scanning can interrupt the first install, and the leftovers block later attempts). The most reliable fallback is the terminal path: `claude plugin marketplace add https://github.com/miXshift/mx-claude-plugin.git#stable`, then `claude plugin install mixshift-ai@mixshift`. The full step-by-step playbook is in the [install troubleshooting](./install/cowork-personal.md#troubleshooting). If installs fail persistently for days no matter what, contact MixShift and we will escalate; a repo can get a stale index on Anthropic's side that only they can reset.

### How do I get back to the Cowork Directory modal after installing?

The Directory modal is the surface where you add marketplaces, install plugins, check for updates, toggle Sync automatically, and remove plugins. It's only obvious during first install. To reopen it:

- **Cowork desktop:** click **Customize** in the left sidebar → click the **+** next to **Personal plugins** (or **Organization plugins** for org-managed installs). The Directory opens with your already-added marketplaces.
- From the Directory, click your marketplace name (`mx-claude-plugin`) → the three-dot menu next to it has **Sync automatically** (toggle), **Check for updates**, and **Remove**.

If you can't find the **+** button at all, your Cowork build may not expose user-level marketplace controls (older builds didn't). The Organization install path is the fallback for those builds.

### What does "Sync automatically" do?

Found in the Directory modal → three-dot menu next to a marketplace. When on, Cowork periodically pulls the latest commit from your marketplace's GitHub source so you get newly-shipped plugin code without manually checking for updates.

**Important caveat (known bug, tracked with Anthropic):** Sync automatically pulls the latest commit and refreshes file contents (descriptions, skills, code) on disk, **but it does not currently refresh the displayed version field** in the plugin detail page. So you may see version `0.3.0` in the UI even after a newer version has been synced and the actual files on disk are at `0.4.1`. The plugin behavior reflects the latest synced files; only the version label is stale.

Workaround until Anthropic fixes this: remove + re-add the plugin (see below) when MixShift ships a notable release. We'll update this FAQ once the upstream fix lands.

### My plugin shows an old version even after "Check for updates" — what do I do?

This is the version-field bug above. Quickest reliable workaround:

1. Cowork → Customize → **+** next to Personal plugins → Directory modal opens.
2. Click the three-dot menu next to `mx-claude-plugin` → **Remove**. (Confirms removal of the marketplace, which also uninstalls plugins from it.)
3. Same modal → re-add the marketplace via "Add marketplace from GitHub", using the **same URL form you originally installed with** (beta testers: `https://github.com/miXshift/mx-claude-plugin/tree/stable`, so you stay on the stable channel).
4. Open the newly-listed marketplace → install `mixshift-ai`.

Cowork preserves its internal `marketplace_*` and `plugin_*` IDs across this — safe, no data loss. Your local auth credentials (`~/.mixshift/auth/credentials`) are independent of Cowork's plugin state and also carry over.

---

## Auth + credentials

### How do I sign in?

Say "welcome" or "sign in to mixshift" in chat (Cowork or Claude Code). The plugin walks you through inline: asks for your work email, opens a browser tab at the MixShift sign-in page, you sign in with your MixShift account, and we're done in about 30 seconds.

From a terminal: `mixshift auth login --person-label you@yourcompany.com`.

### I don't have a MixShift account. How do I get one?

The plugin needs an existing MixShift customer account; registration happens on the web platform, not in the plugin. Create your account at `https://www.mydashapplications.com/auth/registration`, then connect your Amazon accounts and activate ads + retail data in the Account Manager ([getting started guide](https://know.mixshift.io/en/articles/9584082-getting-started-with-mixshift)).

After activation, most accounts are fully populated within 24-48 hours; large catalogs can take longer ([data timing details](https://know.mixshift.io/en/articles/9584153-how-long-will-it-take-for-my-data-to-populate-in-mixshift)). MixShift emails you when your data is ready to work with. Once that email lands, come back and say "welcome" in chat.

Full details: [`docs/auth-setup.md`](./auth-setup.md).

### What credentials do I use to sign in?

Your team login as before, or, if your organization uses member sign-in, "Sign in with Google" or "Sign in with Microsoft" (whichever it uses), or "Continue as <you>" when already signed in on the web. Your credentials stay on the sign-in page in your browser; the plugin never sees them. After sign-in, the plugin only holds a short-lived token (24h access / 30d refresh).

### Where are my brands listed? I expected to see all my Amazon accounts.

After you sign in, the harness automatically discovers every brand you have warehouse access to and writes them to `~/.mixshift/clients/index.yaml`. To see them in chat: *"show my brands"* or *"what brands do I have"*. From a terminal: `mixshift brand list`.

By default the listing hides **dormant** brands — those with no active ads access AND no active SP-API (retail) access. Dormants are still in the registry; they just don't surface unless you ask. Common ways to see them:

- *"show all my brands"* / `mixshift brand list --all` — everything including dormants
- *"what brands are dormant?"* / *"who do I need to activate?"* / `mixshift brand list --only-inactive`
- *"why don't I see brand X?"* — Claude looks up X in the registry, shows you whether ads + SP-API are flagged active and what to do if not

The default listing also hides brands someone on your team **retired** (for example after a client left). The footer says who retired each one and when, `mixshift brand list --all` shows them tagged `[retired]`, and `mixshift brand restore <slug>` brings one back for the whole team. Retiring never deletes anything, and reports still include the brand.

If you expected a brand to appear and it's not even in the dormant list, it likely hasn't been activated in MixShift yet. Head to the Account Manager view to begin: `https://dash.mydashapplications.com/account-manager`. Onboarding help doc: `https://know.mixshift.io/en/articles/9584082-getting-started-with-mixshift`.

Just activated? Give it time: most accounts are fully populated within 24-48 hours of activation, large catalogs can take longer ([data timing details](https://know.mixshift.io/en/articles/9584153-how-long-will-it-take-for-my-data-to-populate-in-mixshift)). MixShift emails you when your data is ready.

The registry refreshes automatically every 24 hours when you run a chat command, or on demand via `mixshift brand discover` / `mixshift brand list --refresh`.

### I manage 200+ accounts but only care about 5. Do I have to scan all of them?

No. Mark the brands you actually focus on as **key brands**. Portfolio-level skills (e.g. portfolio quick scan) default to running against your key brands; only fall back to all-active when you haven't set any. The full list stays available in the registry — you can always opt into the full set with `--all` flags.

In chat, the natural pattern is to just describe what you manage:

> *"I manage Summit, Ridgeline Cell, AOP, and Hearth IQ"*

Claude resolves each name against your registry (Summit → Summit Labs, AOP → Aspen Outdoor Provisions, etc.) and adds them all to your key list. Ambiguous names ("Ridge" matches both Ridgepak and Ridgeline Cell) get a clarifying question.

Other phrasings that work the same way:
- *"mark Ridgepak as key"* — single brand
- *"add Glacier Bottle to my key brands"*
- *"set my key brands to Ridgepak, Summit Labs, and Glacier Bottle"*

To inspect / change later:
- *"show my key brands"* / `mixshift brand key list`
- *"remove Kiwa from key brands"* / `mixshift brand key remove kiwa`
- *"clear my key brands"* / `mixshift brand key clear`

Key brands live in `~/.mixshift/profile.yaml::brands.key` as a local cache. As of 0.7.0, marking a brand as key also mirrors to your MixShift org store, so teammates can see which brands each person focuses on. Each person keeps their own key list (it is per-person, not one shared org-wide list).

### Does my teammate see the same data as me?

**Today, yes.** MixShift's legacy backing system uses **a single MySQL login per customer organization** — there are no row-level permissions, no per-user data scoping. Every user at your MixShift org sees the same merchants once they sign in.

**Future:** MixShift 2.0 will introduce per-user logins with role-based data scoping. Until then, treat the warehouse view as shared org-wide.

### Do my teammates and I sign in with the same account?

Each person signs in with their **own** MixShift account (their own login, or their own Google or Microsoft sign-in if your organization uses member sign-in). The auth service maps each user to your tenant's shared data view, but with their own session and their own `person_label` for attribution. So admin tooling can see WHO at your org ran what.

Each teammate runs sign-in once on their own machine; tokens land at their own `~/.mixshift/auth/credentials`. Cowork doesn't share local filesystem state across users.

### My IP needs to be whitelisted, right?

**No** (on the recommended token-based path). The MixShift auth service runs from a single static egress IP that's pre-whitelisted on the warehouse. Your IP is irrelevant — you can sign in from any network: office, home, coffee shop, mobile hotspot, anywhere.

(The old raw-MySQL path that required per-user IP whitelisting has been retired. No whitelisting is needed on any current path.)

### What if my session expires?

Access tokens refresh automatically (~60s before expiry). If the refresh token expires (>30d since last sign-in) or is revoked, you'll see "Your session expired. Run `mixshift auth login`." in chat or terminal. Just re-run sign-in — same flow, ~30 seconds.

### What if I rotate my MixShift password?

Nothing happens to your existing token until it expires. New sign-ins use the new password. If you want to invalidate the existing session immediately, you can re-run sign-in (which overwrites the local token pair).

### Are my credentials sent anywhere?

Your **MixShift password** is entered on the sign-in page in your browser. It never touches the plugin, Claude, your shell history, or any harness command.

Your **tokens** (access + refresh) live on your local machine at `~/.mixshift/auth/credentials` with `0600` permissions. They're sent only as Bearer credentials to `https://mcp.mixshift.io/api/query` and the auth-refresh endpoints when needed — nowhere else.

`mixshift feedback` sends whatever message you ask it to send. The telemetry firehose (during beta) sends usage events attributed to your account and the actor that ran them (not anonymous), with secret-shaped values stripped from captured command lines ([details](./privacy.md)).

---

## Data + analytical scope

### What data does the plugin have access to?

Whatever your MixShift account has access to in the legacy `dashamazon` warehouse:

- **Sponsored Ads** (Sponsored Products, Sponsored Brands, Sponsored Display)
- **Amazon DSP** (display campaigns)
- **Seller Central** operational revenue (sales, orders, units, sessions, page views, buy box, returns, settlements)
- **Vendor Central** operational revenue (ordered/shipped revenue, units, COGS, glance views)
- **Inventory** (FBA + vendor)
- **Catalog metadata** (Brand, ItemGroup, Tags, TargetACOS, CustomBrand)

The full curated list is in `mixshift data list-tables`. There are ~38 surfaced tables; some legacy tables exist but aren't surfaced because they're empty stubs or deprecated.

Beyond the warehouse, the plugin can also pull **live, on-demand data straight from Amazon** for any merchant you're authorized for: SP-API reports (Sales and Traffic, Brand Analytics, FBA, orders, returns, vendor), point-in-time retail lookups (catalog, inventory, finances, pricing), AMC clean-room SQL, and DSP reports. See `mx-amazon-report`, `mx-amazon-retail`, `mx-amazon-amc`, and `mx-amazon-dsp`.

### Can I get data MixShift doesn't have?

Two answers, depending on the source. **From the warehouse:** no, the warehouse holds whatever MixShift's ingestion pipeline pulls for you, so if a source isn't ingested, `mx-data-explore` can't see it. Open a feature request via `mixshift feedback "need data source: X"` and we'll route it to MixShift's data team. **Straight from Amazon:** often yes, the `mx-amazon-*` skills call the Amazon APIs live for any merchant you're authorized for, so you can pull reports, catalog, inventory, pricing, AMC, and DSP data the warehouse doesn't hold.

### What's the data freshness?

Depends on the source. Ad metrics typically update daily (T-1 freshness). Seller Central ops data has a 1-day settlement lag; Vendor Central has 2 days. The `mx-data-explore` skill doesn't enforce freshness — it returns whatever's in the warehouse. The analytical skills (when enabled) check freshness and surface warnings or hard-gate based on the recency of the source.

### Are the analytical skills (mx-daily-health-check, mx-runaway-spend-check, etc.) available?

The boundary is whether a skill needs a brand-context build. **Everything that needs only sign-in is available today:**

- `mx-welcome`, `mx-auth-login`, `mx-auth-service-setup`, `mx-help`, `mx-feedback`, `mx-share-skill` for onboarding and support
- `mx-data-explore` for ad-hoc warehouse query, sample, and export
- `mx-amazon-report`, `mx-amazon-retail`, `mx-amazon-amc`, `mx-amazon-dsp` for live reads straight from Amazon
- `mx-amazon-ads` for live Amazon Ads reads plus audited writes (preview, confirm, commit)
- `mx-dayparting` for when in the day your ads earn less or more: a read-only diagnosis of the hours and weekdays worth a bid change (scheduling arrives later; needs hourly data turned on for the account)
- `mx-labels` for the labels on your items and campaigns: read them, and change them after a preview you confirm (labels are turned on account by account)
- `mx-walmart-ads` for Walmart Connect: campaigns, reports and previewed changes, for Walmart advertisers connected to your MixShift account (beta)
- `mx-walmart-retail` for your Walmart Marketplace seller account, read only: per-SKU sales, stock, inbound and days of supply, plus orders, items and inventory, for sellers connected to your MixShift account (beta)
- `mx-amazon-shelf` for the Amazon shelf as a shopper at a zip sees it: Buy Box, every seller on a listing, keyword rank and its history for tracked keywords (owners, admins, managers and builders manage the tracking from the plugin), the product page, who a seller is (beta; say "demo Amazon shelf")
- `mx-featured-offer-check` for who holds your Buy Box per shopper segment and why you lose it, from the answer Amazon gives plus the shelf, on one page (beta; say "demo featured offer check")

The **analytical PPC tier** (`mx-daily-health-check`, `mx-runaway-spend-check`, `mx-keyword-bid-health`, `mx-budget-balance`, `mx-monthly-report`, `mx-portfolio-quick-scan`, and the search-term suite) reads a one-time brand-context build per brand. These are being vetted end-to-end on real brand contexts and roll out in waves. Watch the changelog / release notes.

### Can I pause campaigns, edit bids, or create negatives from the plugin?

Yes. `mx-amazon-ads` reads a live Amazon Ads account (campaigns, ad groups, keywords, targets, bids, budgets) and makes **audited changes** to it: pause and enable campaigns, edit bids and budgets, and create or delete keywords, ASIN targets, and negatives across Sponsored Products, Brands, and Display. It works right after sign-in, with no brand-context build required.

### Does the plugin work with Walmart?

For Walmart Connect, yes, in beta. `mx-walmart-ads` works with the Walmart Connect API, for the Walmart advertisers MixShift has connected to your account: campaigns and their status, keywords and bids, Walmart's performance reports (for example the last 30 days of spend, clicks and impressions by campaign), and changes that preview first and are sent only after you confirm. It uses your normal plugin sign-in, with no separate connector. To connect an advertiser, an admin on your Walmart ad account adds MixShift as a partner in Ad Center (Access, then Partners, then + Add Partner) and emails the advertiser ID to support@mixshift.io; the skill walks you through it. For your Walmart Marketplace seller account, also in beta, `mx-walmart-retail` reads it, read only: one view per SKU of what is selling, what you have, what is inbound, how many days it will last and what to reorder, plus orders, items and inventory. A Seller Center admin connects the seller at https://mcp.mixshift.io/walmart/marketplace/connect by signing in with their MixShift account and approving MixShift on Walmart's screen, and can disconnect at any time. It never changes a price, inventory count or order on Walmart. Connections are opening account by account; if yours is not open yet, contact support@mixshift.io.

### How do I see what a skill does before I use it?

Ask for a demo. Say *"demo"* (or *"give me a demo"*, *"show me around"*) and Claude lists the skills that have one; name a skill (*"demo Walmart Connect"*, *"walk me through Walmart Connect"*) to start it directly. A demo takes a few minutes, runs on your own account, reads first, and shows any change only as a preview, so nothing on your account changes. Each step ends with the sentence that does it again, so you leave knowing what to ask. Say *"skip"* or *"stop"* any time. Not every skill has a demo yet; asking for one that doesn't tells us which to build next.

### How do Amazon Ads writes work?

Every write is preview-gated. The harness sends the change to MixShift's service as a **dry run** first: the service validates it, snapshots the current state, logs an audit row, and returns a preview of the exact change set without touching Amazon. Claude shows you that preview and waits. Only when you explicitly confirm does it re-issue the call with `--commit`, the only thing that mutates your account. A declined preview sends nothing. Each committed change carries an audit id so it can be traced and reversed.

### What's brand setup and why do I need it?

**Brand setup teaches the plugin about your brand.** It's a one-time setup (~3-5 minutes per brand) that runs structured queries against your warehouse and walks you through a short intake: your catalog, marketplaces, target ACOS, recent launches and structural events. After it's done, every analytical skill (mx-daily-health-check, runaway-spend, monthly report, etc.) already knows your brand and doesn't need re-explaining when you run it. The result is the brand's **brand context**, the artifact those skills read.

**Without brand setup**, the analytical skills are locked. You can still use `mx-data-explore` to query and export anything, but skills like *"run daily health check on Ridgepak"* won't have the context to be useful: they need to know what "normal" looks like for your brand.

**To run it:** in chat, say *"set up Ridgepak"* (or any key brand). Claude orchestrates the harness's data-fetch step, then asks the intake questions inline. Output lives in `~/.mixshift/clients/<slug>/`, preserved across plugin updates and across transient access lapses (if a marketplace temporarily goes inactive, the setup state stays). If you learned this process under its old internal name, "cold start", that phrase still works in chat.

**You don't have to set up every brand.** Most users start with their top 1-2 brands, see the analytical skill output, then decide whether to set up more. The `mixshift brand list` output shows ✓ next to brands that are set up so you can see at a glance what's ready.

### Can I run a custom SQL query?

Yes. `mixshift data query --sql "<your SQL>"` runs arbitrary read-only SQL. The warehouse user has SELECT permissions only — destructive operations (INSERT/UPDATE/DELETE/DDL) fail at the database level. Statement-level timeout is 60s; narrow your query if it takes longer.

Large results no longer fail with a size error. The harness pages through big result sets automatically, so a query that returns more than the old inline limit still comes back with every row. Pass `--out <path>` to stream the full result straight to a CSV file. Without `--out`, a small result renders inline and a large one is written to a temporary CSV instead, with the file path reported so you can open it. In practice this comfortably covers pulls up to tens of thousands of rows; genuinely massive extracts are still best narrowed by date range or filters.

In chat: "run this query: SELECT ..." → Claude routes through `data query`.

### How do I export to CSV?

```bash
mixshift data export --table <name> --seller-id <N> \
  --start 2026-05-01 --end 2026-05-17 \
  --out ~/my-export.csv
```

Or in chat: "export <brand>'s campaign data for May to CSV". Default output location is `~/.mixshift/output/`.

CSVs are unbounded — useful for >100K row exports that wouldn't fit inline in chat.

### What's a "SellerID" and how do I find mine?

A `SellerID` is MixShift's internal numeric ID for an Amazon merchant account. Each row in the warehouse is keyed by SellerID. You can have multiple SellerIDs if you manage multiple Amazon accounts (different marketplaces, separate SC/VC entities, etc.).

To list yours: say "what brands do I have access to" in chat, or run:

```bash
mixshift brand discover --json
```

Each brand shows its SellerIDs, account types (SC/VC), and marketplaces.

---

## Multi-user + team scenarios

### My team has 5 people at the same MixShift org. How should we set up?

A few options, all end at the same place (each person signs in with their own MixShift account):

**Option A — Cowork organization install.**
You (admin) publish the plugin once to your Cowork org marketplace, optionally marking it as required so it auto-installs for every seat. Each user signs in with their own MixShift account when they first use the plugin (~30 seconds in chat). No credential distribution. Best UX for Cowork teams. See [Cowork organization install](./install/cowork-organization.md).

**Option B: Organization-level install through the Claude admin console.**
If your team is on Claude Team or Enterprise (Claude Code and the Claude apps, not Cowork), an admin deploys `mixshift-ai` to every member from the admin console, either by uploading a release zip or by pointing the console at a private mirror that auto-syncs. See [Organization-level install (Claude admin console)](./install/org-admin-console.md).

**Option C — Each user installs individually.**
Each teammate installs via [Cowork personal install](./install/cowork-personal.md) (or [Claude Code install](./install/claude-code.md)) and signs in with their own MixShift account. Same end state as the admin-managed options; just no admin involvement.

### Can two users on the same machine both use the plugin?

Yes. The plugin state lives at `~/.mixshift/` which is per-OS-user. If two users share a Mac (rare but possible), each one's `~/.mixshift/` is independent — they auth separately and have independent brand-onboarding state.

### What if I work for an agency with multiple MixShift customers?

The MixShift account-tenant binding is per-customer-org, so each customer has its own tenant. Today, you'd swap sessions when switching customers — sign in with the other tenant's MixShift account (re-run `mixshift auth login --person-label ...` with the MixShift account that belongs to that customer's tenant). Not ideal — we're tracking this as a feature request for a future release.

Workaround: use `--data-dir` to maintain separate workspaces:

```bash
mixshift --data-dir ~/.mixshift-customer-a auth login --person-label you@example.com
mixshift --data-dir ~/.mixshift-customer-b auth login --person-label you@example.com
# Then for queries:
mixshift --data-dir ~/.mixshift-customer-a data list-tables
```

In chat, this doesn't help (Claude doesn't know which workspace to pick) — for chat-based workflows, swap sessions when you switch customers.

### I set up brands before Org Brain. How do I share that context with my team?

Publish your existing local brand context to the shared org store once with `mixshift context migrate`. It seeds the org store from the brand directories already on your machine (`~/.mixshift/clients/<slug>/`), so teammates work from the same brand setup instead of each rebuilding it. You only run it for brands that predate Org Brain; it is a one-time seed.

---

## Troubleshooting

### "command not found: mixshift"

As of 0.8.3 the `mixshift` command is added to the session PATH by the plugin's SessionStart hook (the older auto-registered `bin/` directory is gone). Notes per surface:

- Claude Code (terminal or desktop app): the hook runs at session start. If `mixshift` is not found, start a new session after installing or updating, or invoke via the hook-exported variable: `node "$MIXSHIFT_CLI" <command>`.
- Cowork: plugin session hooks do not run there, so `mixshift` is never on PATH. This is expected; the skills locate the harness automatically and run `node "<plugin root>/harness/dist/cli.js" <command>` for you.

### Claude says MixShift (the plugin, its CLI or the connector) is not installed in Cowork, but it is

This is a misreading, not a broken install. Two things look like "not installed" in Cowork and are not:

- **`mixshift` is not on PATH.** Cowork does not run plugin session hooks, so the short `mixshift` command is never registered there. The plugin's CLI is still inside the plugin folder, and the skills find it with a file scan. The scan can take a while on a large disk; if it was stopped early, Claude has not looked everywhere yet.
- **You are not signed in.** Every new Cowork conversation starts in a fresh sandbox with no saved sign-in, so the first MixShift command answers "No credentials found" (`not_authenticated`). That means the plugin ran and needs you to sign in.

What to do: say **"sign in to MixShift"** in the same conversation. Claude finds the plugin's CLI, sends you a sign-in link and code, and continues. If it still says MixShift is missing after that, say "run welcome", which runs the same scan and shows what it found. You do not need to add the remote MCP connector in Cowork; that is for claude.ai web, where there is no shell. Claude Code works the same way if you would rather use it.

### Browser didn't open during sign-in

PKCE tries to open your default browser via the OS-native handler. If that fails (rare — headless environment, container, SSH session), the harness auto-falls-back to a device-code flow and prints a URL Claude surfaces in chat or that you see in the terminal. Open that URL on any device with a browser. To force device-code up front: `mixshift auth login --mode device --person-label you@yourcompany.com`.

### "Your session expired" or "no datahub credentials"

Your refresh token expired (>30d since last sign-in) or was revoked. Just re-run sign-in: say "sign in to mixshift" in chat, or `mixshift auth login --person-label you@yourcompany.com` in a terminal. Same flow, ~30 seconds.

### Query returns 0 rows but I know the data is there

Two common causes:
1. **Wrong SellerID.** Confirm with `mixshift brand discover` — you may be querying a SellerID that isn't in your warehouse view.
2. **Date range filter excludes everything.** Sample queries default to a recent window; if your data is older, widen the range.

If neither, surface it via `mixshift feedback "no data for seller X table Y date range Z"` and we'll investigate.

### "access_denied_table" on a specific table

Your MySQL user doesn't have SELECT on that table. The plugin can request access on your behalf:

In chat: "request access to table `<name>`" — Claude runs `mixshift feedback ... --category feature_request` with the table name + your SellerID context. MixShift ops grants the additional grant manually.

### How do I send feedback / report a bug / request a feature?

Three equally-good ways, depending on where you are:

| Path | Use |
|---|---|
| **In chat** (Cowork / Claude Code) | `/mx-feedback` slash command — Claude walks you through it. Or just say things like "send feedback to mixshift: the export is slow", "report a bug: X is broken", "feature request: I wish this could Y". |
| **Mid-skill** | If you're using `mx-data-explore` (or any skill) and hit a pain, just say "this is frustrating because..." or "I wish this did..." — Claude will offer to file feedback without making you leave the session. |
| **Terminal** | `mixshift feedback "your message" --category bug` (or `feature_request`, `comment`). |

Feedback routes to two places: a real-time post to MixShift's Discord feedback channel, a channel used only for feedback, so a person on the team sees it quickly; and the telemetry events table, so engineering can analyze patterns across customers. Both happen automatically, so you don't pick. Crash reports and other automatic alerts go to a separate internal channel, never the feedback one.

We read every piece during beta. Bugs typically get a response within a couple business days; feature requests get triaged into the roadmap.

### Plugin update available — how do I install it?

- **Cowork personal install:** Customize → **+** next to Personal plugins → Directory modal → three-dot menu next to `mx-claude-plugin` → **Check for updates**. (See "How do I get back to the Directory modal" above if you can't find this surface.)
- **Cowork organization install:** org admin re-publishes from Organization settings → Plugins.
- **Organization-level install (Claude admin console):** re-upload the new release zip (upload path), or nothing to do (private-mirror auto-sync path picks it up on its schedule, or trigger the mirror workflow by hand for an immediate update). See [Organization-level install](./install/org-admin-console.md).
- **Claude Code:** in your terminal, run `claude plugin marketplace update mixshift` to refresh the catalog first, then `claude plugin update mixshift-ai`. (Refreshing first matters: an update without it can reinstall the same version when your local catalog is stale.)
- **CLI direct:** `git pull && npm install && npm run build`.

**Then load the new version: start a new session.** A running session keeps the plugin version it started with, so an update never takes effect until you open a fresh one. In Claude Code, fully quit the `claude` process and relaunch; a new chat in the same process is not enough. In Cowork, fully quit and reopen the app.

Auth credentials carry over across updates.

**If Cowork shows a stale version after "Check for updates"** (known bug — see "What does 'Sync automatically' do?" above), do a remove + re-add of the marketplace via the Directory modal. The `marketplace_*` and `plugin_*` IDs are preserved across this, so it's safe.

### My data.json / data.md / report file is huge

The harness caps `data.md` at 48 KB for chat-friendly summaries. The full `data.json` is unbounded. Both live under `~/.mixshift/clients/<brand>/runs/<skill>/<date>/`.

For CSV exports: large results don't get capped — `mixshift data export` writes the full row set to disk. If you're hitting memory issues during export (>1M rows), narrow the date range or filter by additional dimensions.

---

## License + contribution

### Can I fork this?

Yes, under the PolyForm Perimeter 1.0.0 license. MixShift customers and individual users may install, run, modify, and fork for their own internal use. Commercial use that competes with MixShift's products requires a separate license. Full terms in [`LICENSE`](../LICENSE).

### Can I contribute back?

Yes — see [`CONTRIBUTING.md`](../CONTRIBUTING.md). Contributions require a contributor license agreement (CLA) that assigns rights to MixShift, given the patent surface of the underlying domain.

### Can I use the plugin without being a MixShift customer?

You can install the plugin code, but you won't have warehouse credentials and so can't actually run anything against data. The plugin is built for MixShift customers; if you're interested in becoming one, contact MixShift sales.

---

## Anything else?

If your question isn't here, send it via `mixshift feedback "your question"` (in a terminal) or "send feedback to mixshift: ..." (in chat) and we'll add it. Or open a GitHub issue on the public repo.
