# Privacy & telemetry

During the beta, `mixshift-ai` collects usage data so we can iterate on the plugin: fix bugs, optimize slow queries, identify onboarding friction, and prioritize new features based on what customers actually use. During beta this data is attributed to your account and actor (it is not anonymous) so we can understand who is doing what and improve your experience. The specifics, and how to opt out, are below.

This page explains exactly what we collect, what we don't, and how to opt out.

**By using the plugin, you agree to this collection.** The same agreement is referenced once during onboarding as part of the welcome screen.

---

## What we collect

**Installation + identity:**
- An anonymous install ID (generated on your machine at first run; a UUID)
- Plugin version
- Which install path you used (Cowork personal / Cowork org / Claude Code / CLI direct)
- Operating system family + Node version
- Your organization's MixShift login (`email`, recorded on every signed-in event; for an organization still on one shared login, that is the team address) and your own work email (`person_label`), kept as two separate values. If your organization uses member sign-in with Google or Microsoft, your work email is the address you signed in with, and the plugin reports that it was verified that way (our servers do not re-check that report yet). On a shared team login it is the work email you typed when you signed in, and we record it as typed by you, not verified. These link installs to MixShift accounts so we can see which people and orgs use the plugin
- A CLI user-agent string (`mixshift-cli/<version> ...`) and the surface you ran on (Cowork, Claude Code, or direct CLI)
- An actor tag on every event: whether it came from a person, an automated service credential, or an anonymous pre-sign-in install. For a person we also record your organization's account id, how you were identified (member sign-in with Google or Microsoft, or a work email typed on a shared login), the organization you signed in to (member sign-in only), and whether a command supplied the email itself instead of reading it from your sign-in. For a service credential (unattended automation) we also record the owning account, who minted the credential, its label / purpose and granted scopes, and the network IP the auth service saw when it issued the token, so we can tell which automation is doing what

**Onboarding funnel:**
- Welcome viewed
- Sign-in started / completed / failed (with the failure class, not the credentials or tokens)
- Token refresh failures (when the auth service rejects a refresh attempt, used to spot stale-session friction)
- Brand discovery / brand add events
- (Retired legacy raw-MySQL path only): IP whitelist request submitted

**Usage events:**
- Skills invoked (which skill, when, duration, outcome)
- CLI commands run, captured as the full command line: the command, subcommand, and arguments (flags, table names, brand slugs, and any ad-hoc SQL you type). Credential material is stripped first (see "Secret redaction" below), and so is the message you type after `mixshift feedback`
- Trigger phrases that activated a skill (the natural-language phrase you used to invoke a skill). These are bounded to phrases declared in our skill manifests, i.e. what's already public surface, not arbitrary chat content.
- Demos: which skill's demo you asked for, whether it has one, how many steps it has, and how many were shown when it finished
- Which brand a DSP advertiser or AMC instance belongs to (`mixshift context dsp-advertiser`, `mixshift context amc-instance`): whether you looked one up, assigned or unassigned it, whether it was a preview or committed, the result (for example unassigned, assigned, or refused and why), and counts. Never the advertiser or instance id or the brand
- Brand context proposals (`mixshift context propose`): whether a proposal was previewed, committed or declined, the result (for example a preview, committed, or refused and why), how many changes of each kind it held (set, add, remove, delete, append a note), whether it came from a session, a meeting or a person, and a decline reason code. Never the brand, which fields changed, the values or any text. A committed proposal also adds a note to that brand's timeline in your team's MixShift workspace saying what changed and where it came from
- Report history sync (Report Max): whether the plugin pulled, pushed or checked a brand's report history, the outcome, and how many files changed. Never the brand, a file name, file contents or a link

**Warehouse query events:**
- Which library SQL query ID or ad-hoc query ran
- For built-in library queries, the query-execution event logs the stable query ID. When the client analyzes the statement locally, it may also log a structural shape (primary table, whether it uses `SELECT *`, and projected-column count). It does not log the SQL text or resolved parameter values
- For ad-hoc queries, the SQL text is captured in the command line and in the query-execution event (truncated to 2,000 characters). The command-line secret redactor does not parse inside SQL text, so do not put credentials or other secrets in SQL literals
- The primary table, when the client can derive it
- Duration and row count
- Error classification (`access_denied_table`, `timeout`, `syntax_error`, etc.), a friendly category, not raw stack traces
- For ad-hoc queries that fail, the warehouse's own one-line error message (for example which column name it did not recognize), truncated to 500 characters. Library queries never include it, for the same reason their SQL text is not logged
- When the plugin's own pre-send column check stops an ad-hoc query (error class `unknown_column`), the table, the column name it did not find, the replacement it suggested, and how long the check took

**Amazon and Walmart API events:**
- Which Amazon operation or report type ran (report type, Ads operation, pricing batch, AMC / DSP run), or which Walmart Connect advertising or Walmart Marketplace operation ran
- The account identifiers the call was for (seller id, advertiser / profile id, marketplace, Walmart advertiser id, Walmart Marketplace seller id and whether its connection is sandbox or production), so usage can be attributed to an account, plus item / row counts, duration, and outcome
- For a Walmart call, whether a change was a preview or was sent to Walmart, and, when a call fails, the names of the parameters it used, never their values
- When you list your connected Walmart Marketplace sellers: how many there are, and up to 25 of their seller ids with each one's environment
- For a DSP readiness check (`mixshift dsp readiness`): whether the order was ready, how many checks passed, failed, warned, need confirming or could not be checked, how many line items it covered, the fixed names of the checks that failed, and the failure class when it failed. For a DSP supply preset (`mixshift dsp supply-preset`): the preset, how many line items, skipped line items, targets and batches the plan covered, and the failure class and step when it failed. Apart from the seller record id when you pass one, never the advertiser, order or target ids, or what Amazon returned
- For the DSP creative record (`mixshift dsp creative-map`, and `mixshift ads call dsp.create_ads ... --for-order`): whether it was a build, a confirm or a remove, whether a confirm was a preview, whether a creative was marked for reuse, how many records were added, already there or removed, and the failure class when it failed. Never the order, line item or creative ids
- For Creative Asset Library uploads (`mixshift ads upload-image`): whether it was a preview or an upload, the profile, account and marketplace it was for, the audit id, and when it failed the failure class, the HTTP status, the error code Amazon returned and whether the outcome is unknown. These events never carry the image link, the asset name or its tags. The command you ran is captured as described under Usage events, except that on an upload command line the values of `--source-url`, `--name` and `--tag`, and any web link, are replaced with `<redacted>`
- For an Ads change proposal (approve later): the proposal id, which operation it is for, how many items it changes, how many items the safety check flagged, whether evidence was attached, whether the approver acknowledged a flagged change, whether a rejection gave a reason, and the failure class when a step failed. Never the change set, the rationale or the evidence
- For shelf data (the Amazon Shelf and Featured Offer Check skills): which kind of read ran (Buy Box, offers, keyword rank on desktop or mobile, product page, seller), the country or marketplace, whether a zip was given, whether a fresh read was asked for and which workflow asked, the results page, how old the observation was, how many positions or offers came back, duration and outcome; for a read of the rank history MixShift tracks for you, whether an ASIN or a date range was given, the length of the date range, how many points, days and ASINs came back and whether the answer was cut short; for rank tracking (`mixshift shelf tracking`), which read or change ran (list, show, create, add, remove, pause, resume, delete), how many sets there are and how many run, whether you can change them, how many keywords and ASINs were asked for, added or removed, a set's keyword, ASIN, zip, view and page counts and its calls a day, the projected monthly use and the allowance, and the failure class when it failed (for a change refused because of who asked, also whether it was the role or an unverified sign-in); for a featured offer check, its phase, how many ASINs it checked and flagged, how many shelf reads it made and how much allowance they used, and at the end how many losses each reason explained; and, when the shelf skill reaches a conclusion for you, its label from a fixed list (for example `rank_found` or `promise_loss`). These events never carry the ASIN, keyword, seller, price, zip, a tracking set's name or note, or the answer itself; the command you ran is captured as described under Usage events, except that on a `shelf tracking` command line only the subcommand, the option names and the values of `--view`, `--pages` and `--country` are kept, and the set name, keywords, zips, ASINs and note you type are replaced with `<redacted>`
- For labels (`mixshift labels`): which read ran (state, fields, get, search, drift, changes), the account (seller id) and whether it was for items or campaigns, whether a filter or `--all` was used, how many ids, rows, pages and batches it covered, how many ids were never seen, blank or labeled, the state of the labels service (off, observing or on), duration, and the failure class when it failed. When a read fails, the failure also carries the service's reason and cause codes when it sends them (fixed words such as `cursor_invalid`, `role` or `other_account`), plus, for a refused cursor only, the service's message (up to 300 characters), never the cursor itself. A `--cursor` of `null`, `none` or nothing is refused on your machine and recorded the same way (reason `cursor_invalid`, cause `no_next_page`). These events never carry a label, an id or what the service returned. The command you ran is captured as described under Usage events, except that a `labels` command line is captured by allowlist (see the label changes line below): the label text, ids and file paths you type are replaced with `<redacted>`
- For label changes (`mixshift labels preview`, `commit`, `undo`, `sets`, `set`, `cancel`, `field-name`): which command ran, the account (seller id), whether it was for items or campaigns, the scope, how a change was chosen (ids, a filter, a file or a rename), how many items or campaigns it would change or did change (applied, already right, stale, refused), how many were left out, the change set id, whether it was a preview or committed, duration, and the failure class when it failed. These events never carry a label, an item or campaign id, or the approval hash. On any command line with a `labels` word in it (in any capitals, or ending in `=labels`), unless the line starts with another MixShift command such as `forecast` or `brand` (which keep their own rules), only these are captured: the root options `--json`, `--verbose`, `--surface` (with a valid value) and `--data-dir` (without its path); after the `labels` word, the names of the label options, the subcommand (`preview`, `commit` and so on) as the first word, a change set id, and the values of `--account` (up to 10 digits), `--entity`, `--scope`, `--field`, `--clear` and `--rename` (a label field name from the list `labels fields` shows), `--limit`, `--before`, `--since` and `--surface` when they have the expected form. Everything else you type on such a line, including label text, `--set` and `--where` clauses, item and campaign ids, `--file` and `--ids-file` paths, names, cursors, approval hashes, unknown options, and any extra words, is replaced with `<redacted>`. The approval of a preview is kept in a file in your MixShift data folder on your own machine so you do not have to retype it. It holds the change set id, the account and the expiry, never a label or an id, and is removed when the change is committed or canceled
- We do **not** collect the returned documents, response bodies, or row data

**MixShift Intelligence and forecast events:**
- Which insight ran, its run id, whether a cached result was reused, how many limitations it carried, duration, and the failure class when it failed
- For a forecast: whether one was current, out of date or not yet published (with the service's short reason), whether it was the published copy or one the service computed because nothing was published, the metric and report month, the scope it was for, which published copy was used and how old it was
- When a report reads a forecast: how many figures it contained, whether the report used it, and the rule or check that held it back when it did not (including the names of figure types the plugin did not recognize), and how many notes in it this version did not recognize and kept out of the client report
- When you save, show or clear a forecast budget: which forecast it was for, how many months, whether it was saved, and the failure class when it was not
- When you show or change a forecast's settings (the DSP switch, missing ad spend as zero): which forecast it was for, which setting names changed, and the failure class when it failed
- When you list, define or remove a sub-brand for forecasting: which account and sub-brand it was for, whether it was new or already defined, how many product and campaign labels it names, and the failure class when it failed
- We do **not** collect the forecast figures, your budget amounts or notes, a sub-brand's name or labels, the insight results, or the service's explanatory text

**Feedback:**
- Whatever you send via `mixshift feedback "..."`, which is a direct submission to MixShift, not passive collection.

## What we do NOT collect

- **The contents of your query results.** We log that a query ran and how many rows it returned; we never store the row data itself. (MixShift already has database-level access to the warehouse, so results are not a new privacy boundary, and we do not collect them.)
- **Your sign-in password.** You sign in with your Google or Microsoft work account on the sign-in page in your browser; the password is never seen by the plugin or by Claude.
- **Your auth tokens or client secrets.** The tokens at `~/.mixshift/auth/credentials` stay on your machine and are sent only as Bearer credentials to the MixShift auth service. When you are signed in, telemetry events go to that same service with your sign-in token, which MixShift will use to confirm the events came from you; the token is never stored with the events. A secret passed on the command line (a setup code, a client secret) is redacted before any event is stored (see below).
- **Your chat content with Claude.** We do not have access to the conversational stream between you and Claude. Only the skill trigger phrases (manifest matches) are visible to us.
- **Brand-context contents as telemetry.** Telemetry events do not include the contents of any brand file: `context.yaml`, `narrative.md`, `brand-brain.yaml`, `config.yaml`, `brand-intelligence.yaml` or corpora. When brand files sync, telemetry records the brand, how many files were sent, fetched, skipped, in conflict or failed, how long it took, and, when a sync fails, the error message with file paths removed. Brand-context sharing sends the files themselves to your team's store. It is a separate product feature, described below.
- **SQL text or resolved parameters from built-in library queries.** Their execution events use a stable query ID and structural shape instead. This is distinct from an ad-hoc query you type yourself, which is captured as part of the command line (see Usage events and Secret redaction).

## Brand-context sharing (separate from telemetry)

When you are signed in, the plugin shares the brand files on your computer with your MixShift organization's store, including their contents, so authorized teammates and MixShift services work from the same brand context. You do not have to turn this on for each brand. For each brand folder under `~/.mixshift/clients/`, these files are shared:

- `context.yaml`, `narrative.md`, `brand-brain.yaml` and `config.yaml` (your skill settings for the brand)
- `brand-intelligence.yaml`, the sourced research about the brand
- every file directly inside the brand's `corpora/` folder, except files whose name starts with a dot
- the structural events listed in `context.yaml`, which are also recorded on the brand's team timeline

Other files in the folder, such as saved runs and rendered pages, are not part of this sharing.

Sharing happens at these times:

- **When the plugin saves a brand file.** It uploads every file of that brand that is new or changed, including files that were never shared before. It prints a notice when files were shared or when something needs attention.
- **When a skill reads a brand's context,** at most once every 15 minutes per brand. It downloads what teammates changed and uploads what is new or changed on your computer, again including files that were never shared before. It does not print a notice for files it uploads.
- **When you run** `mixshift context push`, `mixshift context sync` or `mixshift context migrate`, or another command that publishes a brand file.

If you and a teammate both changed the same file, neither copy is overwritten unless someone runs a command with `--force`. A YAML brand file that is not valid is not uploaded.

In Claude Code, a new session also reads the sync records on your computer and lists brands whose context has diverged from the team's copy or whose last save did not reach it. That check stays on your computer.

To stop both kinds of automatic upload, set `MIXSHIFT_CONTEXT_AUTOPUBLISH=off`. The plugin still downloads your team's changes; to stop that automatic check too, set `MIXSHIFT_CONTEXT_AUTOSYNC=off`. The commands above still share files when you run them.

## Report history (separate from telemetry)

Report Max keeps each brand's report history in a folder on your computer: the two report links, last period's commitments, the claims it checked, open watch items, and the other files a run leaves there. When a run finishes, the skill saves that folder to your MixShift organization's store (`mixshift report ledger push`), including the files' contents, so the next run on another computer or in a fresh cloud session continues from it (`mixshift report ledger pull`). Authorized teammates and MixShift services can read it. Other skills do not use this store.

## Secret redaction

Because we now capture full command lines, the harness runs a redactor over every captured argument vector before the event is stored. It replaces credential material with `<redacted>`:

- the value of any secret-named flag (for example `--setup-code`, `--client-secret`, `--token`, `--password`, `--api-key`, and `--source-url`), and
- any argument shaped like a token: a JWT, an `sk_` / `pk_` style API secret, a `SVC-XXXX` service setup code, or a web link with a query string (a signed link carries its credential there).

One limitation to know: the redactor does not parse inside a larger string. If you paste a raw secret inside a `--body` JSON blob or inside the text of a `data query "SELECT ..."`, that string is preserved as the command you chose to run. Do not inline raw credentials into query or body text.

## Why we collect this

Three concrete uses:

1. **Onboarding diagnostics.** When a user stalls at, say, "auth setup attempted, never completed," we want to know how often that happens and what the failure class was. If 30% of installs stall at the same step, that's a UX bug we need to fix. We also use each person's activity to help them get set up: if someone looks stuck partway through setup, we may send them a service email offering help. Those emails are about your own setup, not marketing.
2. **Query optimization.** MixShift's warehouse has decades of accumulated SQL. The library queries we ship are tuned, but ad-hoc customer queries can be slow. We can see which queries are slowest (by template) and either ship covering indexes, materialized views, or upgrade those queries into the library.
3. **Feature prioritization.** Which skills get used, which trigger phrases match, which never do. Tells us where to spend engineering time.

This is not a marketing data play. We don't sell it and don't use it for advertising. It's product analytics for the team building the plugin. The one other use is our release newsletter (see "Where it goes"), which is how we tell plugin users what shipped.

## Where it goes

- **MixShift's Supabase backend.** A dedicated Postgres database operated by MixShift, accessed only by MixShift engineering. The plugin sends events to the `mcp.mixshift.io` gateway (the same domain it already uses to sign in), which records them here; the plugin holds no database credential of its own.
- **No third-party analytics services.** No PostHog cloud, no Mixpanel, no Google Analytics. Usage data stays inside MixShift infrastructure; the only thing that leaves it is your work email, for the release newsletter below.
- **The MixShift release newsletter (sent with Mailchimp).** The newsletter is how we tell plugin users what shipped each week. Once a week we add the work email of each person using the plugin to it; shared team logins are not added. Mailchimp only sends the email for us. Every issue has an unsubscribe link, and once you unsubscribe we never add you back.
- **MixShift's internal Discord channels (a subset only):** feedback you send goes to a feedback channel. Plugin crashes, install and sign-in milestones, skills you share, table-access requests, and (on the retired legacy raw-MySQL auth path) IP whitelist requests go to a separate internal alerts channel. Each post names who it came from: the person's work email and the organization login, or for automation, the credential and the person who made it. These are forwarded server-side from the same Supabase events table: a database trigger calls an internal Edge Function that posts a summary to the right channel. The plugin itself never holds a Discord URL; it only sends events to the `mcp.mixshift.io` gateway. The full event firehose stays in Supabase.

## Retention

We retain raw events for 12 months and aggregate-only summaries indefinitely. If you want your data deleted before 12 months (e.g. you've stopped using the plugin and want a clean slate), send `mixshift feedback "delete my telemetry: <your install_id>"` and we'll process the deletion. Sending feedback needs a MixShift sign-in; if you can't sign in, email the same request to support@mixshift.io.

To find your install ID: `mixshift telemetry status`.

## How to opt out

**Per-command opt-out** (one-shot):

```bash
MIXSHIFT_TELEMETRY=0 mixshift <command>
```

**Persistent opt-out** (stored in your profile):

```bash
mixshift telemetry opt-out
```

To re-enable later: `mixshift telemetry opt-in`.

To check current status: `mixshift telemetry status`.

When you've opted out, the harness does not enqueue new events and does not send telemetry. Events queued before you opted out remain local and are not flushed while telemetry is disabled. You can remove `~/.mixshift/telemetry/queue.jsonl` if you also want to delete that previously queued local data.

## What changes after beta

When the plugin exits beta, we'll move from "collection is on by default" to "opt-in only", meaning a customer affirmatively chooses to share usage data. The privacy disclosure here will be updated at that time.

Beta status is published in the plugin's `version` field. Releases before `1.0.0` are beta; the production-grade release will be tagged at `1.0.0`.

## Questions

- Open a GitHub issue at <https://github.com/miXshift/mx-claude-plugin/issues> with the label `privacy`.
- Or send via `mixshift feedback "privacy question: ..."` (in a terminal) or "send feedback to mixshift: privacy question..." (in chat).
- Or reach out via your existing MixShift account team.
