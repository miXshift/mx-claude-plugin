---
name: mx-portfolio-dashboard
description: >
  A shared dashboard of every active brand and account in your organization,
  published as a Claude artifact your team opens in a browser and refreshed
  every day. It shows what needs attention today: data that stopped, sales or
  ad spend outside the normal range, ACoS or TACoS over target, top sellers
  out of stock or low on cover, Buy Box share, slow movers, suppressed
  listings and account health, plus each brand's recent team activity from
  the timeline. Set it up once, share it with your organization, schedule the
  daily refresh, and change any brand's alert rules by asking. Reads only; it
  never changes your Amazon accounts. Beta.
metadata:
  version: "0.1.0"
  author: "MixShift"
trigger_phrases:
  - set up the portfolio dashboard
  - portfolio dashboard
  - bird's eye view of all brands
  - dashboard for all my brands
  - refresh my dashboard
  - update the portfolio dashboard
  - change a dashboard alert
  - change the dashboard rules
---

# Portfolio Dashboard (every brand, what needs attention today)

> Invocation note: run `mixshift` commands via the Bash tool. The command is normally on PATH, registered by the plugin session hook. If `mixshift` is not found, run the same arguments through `node "$MIXSHIFT_CLI"`. If that variable is also unset (normal in Cowork, which does not run the session hook), scan for the bundled CLI with `find / -maxdepth 9 -type f -path '*/harness/dist/cli.js' 2>/dev/null`. **If that returns more than one path, take the highest version, not the first line.** A machine keeps every version it has ever installed. Skip any path under a `.trash` folder, and read each remaining copy's version from `.claude-plugin/plugin.json` in its plugin folder (the path minus `/harness/dist/cli.js`), not from the path text and not by running it: many paths carry no version, and text order is not version order (as text, `0.8.10` sorts before both `0.8.9` and `0.9.0`). Set `MIXSHIFT_CLI` to the path you picked, then run every command as `node "$MIXSHIFT_CLI" <args>`. If both `mixshift` and `$MIXSHIFT_CLI` come back empty that does NOT mean the plugin is missing. Its CLI ships inside the plugin directory (an ID-named folder that a PATH or npm check will not reveal), which the scan locates. Say the CLI could not be found only after the scan has run to the end and printed no path; a scan that timed out or was stopped has not finished, so run it again before concluding anything. A `not_authenticated` error, or "No credentials found", means the CLI ran and the user is not signed in (normal in every fresh Cowork sandbox): that is a sign-in, so use the `mx-auth-login` skill (Path A, device-init), and never report the plugin, its CLI or the connector as not installed. **In a resumed conversation, resolve the CLI again this way; never reuse an absolute `cli.js` path from earlier turns.** The plugin may have updated since, and an old path keeps running the old version.

One page for the whole portfolio: an operations manager sees which accounts need the team today, an
account manager filters to their own brands, and an inventory manager sees stock-outs and low cover on
the best sellers. The page is a Claude artifact the user owns and shares with their organization. The
data comes from the bundled CLI and lands in a `data.json` file beside the page; the page never holds
numbers of its own, and you never write or edit numbers by hand.

## Route elsewhere when

- One brand in depth, today: `mx-daily-health-check`.
- A quick text triage in chat, no page: `mx-portfolio-quick-scan`.
- Changing bids, budgets or listings: `mx-amazon-ads` or `mx-amazon-retail`. This skill only reads.

## How the data is built

`mixshift portfolio snapshot --json --out <folder>` builds today's data. It is resumable: each call
works for at most about 40 seconds, saves its progress, and prints one JSON line. Run it again until
that line says `"status":"complete"`. The first run of a day usually needs several calls because it
pulls two Amazon reports per seller account (suppressed listings and account health).

- `<folder>` is where the dashboard keeps its files between runs (`site/`, `artifact.json`, the run
  state and history). Use the same folder every time. For a scheduled task, use the durable folder
  `mx-scheduled-task` sets up (its anchor folder, plus `/portfolio`); a fresh sandbox loses anything else.
- `"status":"busy"` means another update is running in that folder. Wait about a minute and run it
  again, up to 3 times; if it is still busy, report that and stop. Never start a second update.
- The complete line carries `data_file` (`<folder>/site/data.json`), `page_file`
  (`<folder>/site/index.html`, the page template), `inline_file` (the page with today's data inside),
  `page_sha256`, `partial`, `counts` (act, watch, clear, stopped), `accounts` and `warnings`. Say the
  counts and any warnings in plain words.
- `"partial": true` (a `--brand` run) writes to `<folder>/partial/`, never to `site/`. Show it to the
  user if they asked for it, but NEVER publish a partial result to the shared dashboard.
- `"status":"error"` means nothing was updated and the shared page keeps yesterday's data:
  - `"kind":"not_authenticated"`: in a chat with the user, sign them in with `mx-auth-login` and run it
    again. In a scheduled run, stop and report that the task lost its sign-in and that
    `mx-scheduled-task` fixes it. This overrides the sign-in note at the top: a scheduled run NEVER
    starts an interactive sign-in.
  - `"kind":"warehouse_unavailable"`: the brand list or the ads or retail data could not be read. Report
    it and stop; the next refresh tries again.
  - `"kind":"no_accounts"`: no active brand has ads or retail data switched on yet. Say so and stop.

Useful flags: `--brand <slug>` (repeatable) limits the board to those brands, for a look in chat only (it pulls no reports);
`--no-reports` skips the two Amazon reports (faster; health and suppressed listings keep their last
reading); `--new` starts a fresh run; `--no-timeline-writes` skips the timeline events (test runs).

## Flow A: set up (first time, with the user)

1. If `<folder>/artifact.json` already exists, the dashboard is already set up: give the user its link
   and run Flow B instead. Create a second artifact only when the user asks for a new page, and say the
   old link stops updating.
   Otherwise, ask whether someone on the team already set one up. One dashboard serves the whole
   organization: the person who set it up keeps it updated, and everyone else opens that person's link. A
   second one pulls the same Amazon reports again and writes a second set of stock-out notes to the
   timeline. If a teammate has one and the user only wants to see it, tell them to open that person's
   link (and to add their own brands, step 9), and stop. If they are not sure, or still want their own
   (for example the teammate's page stopped updating), go ahead. Then say what will happen: about 2 to 10
   minutes for the first build, then a link to share.
2. Pick the folder. If the user will schedule the refresh (most will), set up the scheduled task's
   anchor folder with `mx-scheduled-task` first and use `<anchor>/portfolio`; otherwise use the
   default (leave out `--out`).
3. Run the snapshot until complete. Summarize the counts.
4. Read `site/index.html` and `site/data.json` (your publishing tools require reading files you did not
   write; never change their contents). Create a NEW artifact from the two files: `index.html` served as
   `index.html` and `data.json` served as `data.json`, with the title "Portfolio dashboard" (or the
   user's own name for it). Use the tool that publishes from files on disk. If your only publishing tool
   takes one HTML document, use the inline fallback below.
5. Save `<folder>/artifact.json` as `{"slug": "...", "url": "...", "version": "<version from the
   publish result>", "page_sha256": "<page_sha256 from the snapshot>", "published_at": "<ISO time>",
   "mode": "files"}` (or `"mode": "inline"`). Refreshes republish to this artifact and never create a
   new one.
6. Give the user the link. Tell them to share it with their organization from the page's Share menu on
   claude.ai (you cannot change who can see it). Each teammate opens it signed in to their own Claude
   account in the organization. Teammates only open the link: it shows everyone the latest data after
   each refresh, and only the person who set it up refreshes it.
7. Offer the daily refresh, and set it up with `mx-scheduled-task` using the Flow B steps (with the same
   `--out` folder) as the task instructions. Suggest one run early in the team's working morning. A
   desktop scheduled task runs only while the computer is on and the Claude app is open.
8. Before you finish, run the scheduled task once ("run now") and check that the page updates with no
   question waiting for an answer. If the run stops at a permission prompt, tell the user which one and
   how to allow it; until then the daily refresh is one "refresh my dashboard" in chat.
9. Account manager filter: each person adds their own brands with "make <brand> one of my key brands"
   (`mixshift brand key add <brand>`); the page lists the brands under their name.

## Flow B: daily refresh (scheduled, or "refresh my dashboard")

1. In a scheduled run, first run the task's MixShift preflight (Step 0 that `mx-scheduled-task` puts at
   the top of every task) and export the `MIXSHIFT_DATA_DIR` it prints, so the CLI uses the anchor
   folder's sign-in and brand list.
2. Read `<folder>/artifact.json` before building anything. `<folder>` is the `--out` folder from the
   task instructions; in a chat without one it is the default the snapshot uses: `portfolio` inside
   `$MIXSHIFT_DATA_DIR`, or `~/.mixshift/portfolio` when that variable is unset. If the file is missing,
   do not run the snapshot (it pulls two Amazon reports for every account) and never create an artifact.
   In a chat, ask whether the user set the dashboard up themselves. If they did, ask where (a scheduled
   task's folder, such as `<anchor>/portfolio`) and look there. If not, say the dashboard is kept up to
   date by the person who set it up, so they only open that person's link; to set up a dashboard of their
   own, they say "set up the portfolio dashboard". In a scheduled run, stop and say this task's folder is
   not the one used at setup.
3. Run `mixshift portfolio snapshot --json --out <folder>` until `"status":"complete"` (at most 40
   calls). On `"busy"`, wait and retry as above. On `"status":"error"`, stop and report (see above).
4. Get the artifact's current state (its live version and who it is shared with) from your artifact
   tools. Republishing must name the live version as the base, and must state the sharing mode when the
   page is shared with the organization.
5. Read `site/data.json` (and `site/index.html` when it will be sent), then republish to that artifact:
   `data.json` only, plus `index.html` when the snapshot's `page_sha256` differs from the one in
   `artifact.json`. With `"mode": "inline"`, rebuild and republish the single page as in the inline
   fallback.
6. On success, write the new version and the `page_sha256` you published back to `artifact.json`.
7. Report in one line: the counts, the link, and any warning. If publishing failed, say so and why;
   the data is saved in the folder and the next refresh publishes it.

## Flow C: change a dashboard rule

Rules are set per brand and shared with the whole organization (they sync like brand context). Find the
brand's slug with `mixshift brand list`, show the current values, then apply the change:

```bash
mixshift skill config mx-portfolio-dashboard --brand <slug> --json
mixshift skill config mx-portfolio-dashboard --brand <slug> --apply '{"action":"edit","edits":{"cover_watch_days":30},"save":true}'
mixshift timeline add --brand <slug> --kind comment --note "Dashboard rule: low inventory alert set to 30 days of cover"
```

| Setting | id | Value | Default |
|---|---|---|---|
| ACoS target | `acos_target` | whole percent (32 = 32%) | the brand's ACoS target from brand context |
| TACoS goal | `tacos_goal` | whole percent | the brand's TACoS goal, else off |
| Low inventory | `cover_watch_days` | days of FBA cover | 21 |
| Act today below | `cover_act_days` | days of FBA cover | 7 (out of stock is always Act today) |
| Top sellers watched | `top_skus` | count, by last 28 days of sales | 10 |
| Buy Box floor | `buybox_floor` | whole percent | 90 |
| Slow mover drop | `slow_mover_drop` | whole percent below the 3 weeks before | 40 |
| Alerts turned off | `rules_off` | comma list of alert ids | none |
| Ignored ASINs | `ignored_asins` | comma list of ASINs (discontinued items) | none |

Alert ids: `data_stopped`, `sales_drop`, `spend_spike`, `acos`, `tacos`, `low_cover`, `buybox`,
`slow_mover`, `suppressed`, `account_health`. "For all brands" means one apply per brand: list the
brands first and confirm. Changes show on the next refresh; offer to refresh now.

## What each alert means

| Alert | Watch | Act today |
|---|---|---|
| Data stopped | inventory data late; retail data not switched on | no new ads or retail data on time |
| Sales drop | one day below the normal range | two of the last three days below it |
| Ad spend spike | one day above the normal range | two of the last three days above it |
| ACoS over target | last 7 days over target (always Watch for a placeholder target) | more than 10 points over |
| TACoS over goal | last 7 days over goal | more than 5 points over |
| Low inventory | a top seller under the cover setting | out of stock, or under the Act today setting |
| Buy Box share | a top seller under the floor (counts days with sales, so it can read high) | |
| Slow mover | a top seller well below its earlier rate | |
| Suppressed listing | a top seller suppressed | one of the two best sellers suppressed |
| Account health | rated fair | at risk, critical, or standing not normal |

The normal range comes from each account's anomaly settings over the 30 days before. An active event on
the brand's timeline (a promotion, a planned stockout) lowers a performance alert from Act today to
Watch and is named on it; the numbers are never changed. Each alert carries a ready prompt the team can
paste into Claude to dig in.

## What it writes to the brand timeline

A full refresh records when a top seller goes out of stock in FBA, or gets suppressed, as one event on
that brand's timeline (source: system), and adds the end date once it has been back for two readings. The health check, the
monthly report and forecasting then see "out of stock Dec 12 to 15" without anyone logging it. Only top
sellers, only from fresh data, one event per stock-out (a fixed key, so it is never posted twice). Data
outages and account health stay off the timeline. A `--brand` look writes nothing; add
`--no-timeline-writes` for a test run that must not write either.

## Not in this version

No client view, no assigning or snoozing alerts in the page, no email, Slack or ClickUp delivery, no
keyword rank tracking. When someone asks for one, offer to send it as a request with `mx-feedback`.

Vendor Central accounts show ads only for now: their retail sales and inventory are not read yet, so
retail alerts never fire for them (they read as not checked, never as stopped). Account health and
suppressed listings are Seller Central reports. A reading older than 3 days is shown with its date but
no longer raises an alert.

## Inline fallback (only when publishing from files is not available)

Every complete run also writes `site/inline.html`: the page with today's data already inside it (the
page reads it from a `<script type="application/json" id="portfolio-data">` element). Read it and
publish it as the single document, then republish it whole on every refresh. Never build or edit it by
hand. This costs far more than publishing from files, so use it only when you must, and say so to the
user.

## Telemetry (required)

At the START of every invocation, run:

```bash
mixshift telemetry emit skill.invoked --skill mx-portfolio-dashboard
# If a natural-language trigger matched (NOT a /slash command), also run:
mixshift telemetry emit skill.trigger_phrase_matched --skill mx-portfolio-dashboard --trigger-phrase "<the user's exact phrase>"
```

At the END (when the session winds down or the user pivots), run:

```bash
mixshift telemetry emit skill.completed --skill mx-portfolio-dashboard --outcome <ok|failed|deferred|skipped>
```
