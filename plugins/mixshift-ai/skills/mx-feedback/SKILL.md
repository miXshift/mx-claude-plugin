---
name: mx-feedback
description: >
  Use this when the user wants to send feedback to MixShift, or when they express
  a complaint, frustration, or dissatisfaction about the plugin even without using
  the word "feedback". Examples: "this is broken", "this is way too slow", "it
  feels broken", "this isn't working", "this is confusing", "I wish this could do
  X". Covers bug reports, feature requests, and comments. Fire on the complaint
  and route it here; the skill always confirms with the user before sending
  anything. ALSO fire with no complaint at all when YOU hit a capability gap: no
  MixShift operation could do a step of the user's task, so the work had to finish
  elsewhere. (Users rarely report these, since from their side the job got done.)
  Works mid-session alongside any other skill. For "how do I fix X" where the user
  wants to solve a setup problem, that is mx-help; this skill is for reporting and
  venting, not troubleshooting.
metadata:
  version: "0.3.0"
  author: "MixShift"
trigger_phrases:
  - send feedback
  - send feedback to mixshift
  - submit feedback
  - i have feedback
  - report a bug
  - report bug
  - file a bug
  - bug report
  - feature request
  - i have a feature request
  - i wish this could
  - this is broken
  - this isnt working
  - this is too slow
  - it feels broken
  - this is frustrating
  - this is confusing
  - tell mixshift
  - let mixshift know
  - mixshift feedback
  - rate this plugin
  - flag an issue
---

# Send Feedback to MixShift

> Invocation note: run `mixshift` commands via the Bash tool. The command is normally on PATH, registered by the plugin session hook. If `mixshift` is not found, run the same arguments through `node "$MIXSHIFT_CLI"`. If that variable is also unset (normal in Cowork, which does not run the session hook), scan for the bundled CLI with `find / -maxdepth 9 -type f -path '*/harness/dist/cli.js' 2>/dev/null`. **If that returns more than one path, take the highest version, not the first line.** A machine keeps every version it has ever installed. Skip any path under a `.trash` folder, and read each remaining copy's version from `.claude-plugin/plugin.json` in its plugin folder (the path minus `/harness/dist/cli.js`), not from the path text and not by running it: many paths carry no version, and text order is not version order (as text, `0.8.10` sorts before both `0.8.9` and `0.9.0`). Set `MIXSHIFT_CLI` to the path you picked, then run every command as `node "$MIXSHIFT_CLI" <args>`. If both `mixshift` and `$MIXSHIFT_CLI` come back empty that does NOT mean the plugin is missing. Its CLI ships inside the plugin directory (an ID-named folder that a PATH or npm check will not reveal), which the scan locates. Say the CLI could not be found only after the scan has run to the end and printed no path; a scan that timed out or was stopped has not finished, so run it again before concluding anything. A `not_authenticated` error, or "No credentials found", means the CLI ran and the user is not signed in (normal in every fresh Cowork sandbox): that is a sign-in, so use the `mx-auth-login` skill (Path A, device-init), and never report the plugin, its CLI or the connector as not installed. **In a resumed conversation, resolve the CLI again this way; never reuse an absolute `cli.js` path from earlier turns.** The plugin may have updated since, and an old path keeps running the old version.


Use this whenever the user wants to tell MixShift something — a bug, a feature request, a "this is broken", a "wish this did X", or just a comment. The goal is to make feedback as low-friction as possible so we hear from customers in real time as they hit pain.

## When to use this

Trigger when:
- User says any of the trigger phrases listed in the frontmatter
- User explicitly invokes `/mx-feedback` (slash command in Claude Code / Cowork)
- User describes a problem with the plugin (skill not working, query slow, output confusing, etc.) — proactively offer to send feedback
- A skill explicitly invites feedback at the end of a session (e.g. mx-data-explore wraps with "anything you want me to send back to the MixShift team?")

### Detect implicit feedback (CRITICAL during beta)

In addition to the trigger phrases, watch for **implicit feedback patterns** in normal conversation. These are the friction signals we most need to capture during beta — and they almost never use the word "feedback" explicitly. When you see any of these patterns, offer to file feedback **in the same turn** as you address the immediate request:

| Pattern | Examples |
|---|---|
| Soft feature request | "it'd be nice if…", "I wish this could…", "would be great if…", "I'd love to be able to…" |
| Expectation violation | "I expected this to…", "I thought it would…", "shouldn't this just…" |
| Friction expression | "why do I have to…", "why doesn't this just…", "it feels like I'm…" |
| Vague dissatisfaction | "this is a lot of clicks", "I'm having to guess", "I don't know where to start", "it's not clear how to…" |
| Comparison to other tools | "in [other tool] this would just…", "I'm used to [other tool] doing X" |
| Workflow gripe | "I have to keep typing…", "every time I have to…" |

**Pattern to follow:** address the immediate ask first (don't make the user wait), then in the same response say something like:

> "Worth flagging to the MixShift team — want me to send 'it'd be nice if the welcome flow loaded some starter views' as a feature request? Takes 2 seconds."

If they say yes, classify as `feature_request` and run `mixshift feedback`. If they say no or don't reply, drop it — don't pester. The signal isn't worth being annoying about.

**Fire the detection event regardless of user response.** Before you ask the user whether they want to file feedback, run:

```bash
mixshift telemetry emit feedback.detected_implicit \
  --skill <current-skill-id> \
  --trigger-phrase "<the user's exact phrase>" \
  --payload-json '{"pattern": "<one of: soft_feature_request | expectation_violation | friction_expression | vague_dissatisfaction | tool_comparison | workflow_gripe>"}'
```

This captures the friction *signal* even when the user declines (or ignores) the offer to file. The detection event is in the Discord fan-out allowlist — ops sees implicit signals in real time alongside explicit `feedback.submitted` events. If the user then accepts the offer and `mixshift feedback` is called, that's a SECOND event (`feedback.submitted`) which is fine — the detected and submitted events both have value.

**Why this matters now:** during beta, every friction signal is a roadmap data point. A user complaining about something they had to do twice is more valuable than a polished bug report after they've given up. We'd rather over-collect with explicit user opt-in than miss the signal entirely.

You can also invoke this skill **mid-session** if the user expresses frustration or asks for something the plugin doesn't currently do. Don't make the user wait until the end of the session to file feedback.

### Detect capability gaps (the signal nobody else can send)

This one does not come from the user. It comes from **you noticing what you could not do.**

A capability gap is when the user had a concrete goal, a step of it had no MixShift
operation behind it, and you had to send them to the Amazon console or another tool to
finish. The user usually will not report it, because from where they sit the job got done.
They may not even realize a piece of it happened outside MixShift.

**Why this needs you.** If you *attempt* an operation id that does not exist, the service
refuses it and that failure IS recorded. What is not recorded is the far more common path:
you check the operation list first, correctly find nothing, and route around it. There is
no call, so there is nothing to fail and nothing to record. The better you handle it, the
more invisible the gap. Twice in August 2026 the only reason MixShift learned about a
missing Sponsored Brands operation was a person choosing, unprompted, to type it out.

**File one when all five are true:**

1. The user had a real goal in this session (not a hypothetical or an aside).
2. The missing step is something MixShift could plausibly do: an Amazon API operation, a
   warehouse query, a report. Not "write my ad copy", "email my client", "build me a
   dashboard". If it would not be an operation, it is not a capability gap.
3. You actually checked and no cataloged operation covers it. Use `mixshift ads operations`
   or `mixshift amazon operations`, rather than assuming.
4. Finishing required leaving MixShift, or the step was abandoned.
5. The blocker is a MISSING capability, not a failure of an existing one.

**Do NOT file one when:**

- An operation exists but errored, was throttled, or was rejected by Amazon. That is a `bug`.
- The user lacks permission, a connected account, or a credential. That is a setup problem;
  route to mx-help.
- You already filed the same gap earlier in this session. Once per gap per session.

#### The consent rules for this category are different. Read them.

**Unlike the implicit-feedback section above, emit NOTHING before the user agrees.** No
`telemetry emit`, no pre-emptive event. That section fires a detection event first and asks
second, because the payload there is the user's own words. Here the payload is *yours*, so
consent has to come first.

**Show the exact message and get the yes on THAT.** Every other category passes through the
user's own wording, so there is nothing to review. This one you compose, which means the
user cannot consent to it without seeing it. Address the task first, then:

> "MixShift has no operation for creating Sponsored Brands video ads, which is why I sent
> you to the console for that step. Want me to report it? Here is exactly what I would
> send: *'Needed to add video ads to existing SB video ad groups; no SB ad-creation
> operation exists, so the creatives were hand-keyed into the console.'*"

**Describe the missing capability and the SHAPE of the work. Never the account's specifics.**
No ASINs, brand names, dollar figures, competitor names, launch dates, or strategy. The
report is useful because of what MixShift could not do, not because of whose account it
happened in. "Needed to attach existing video assets to live SB ad groups in bulk" is
actionable; the same sentence with a budget and a product launch in it is the customer's
business in a chat channel.

**This is the one carve-out to the "don't editorialize" hard rule below.** That rule exists
because the user's wording is the evidence. Here there is no user wording to preserve: you
are the reporter. The rule still binds every other category.

**No interactive user, no send.** In a scheduled task, CI, or any unattended run there is
nobody to show the message to and nobody to consent. Do not file. Note it in the run output
and move on.

Then, with the user's go-ahead:

```bash
mixshift feedback "<what the user was trying to do, in shape terms, and the specific
capability that was missing>"   --category capability_gap   --skill <current-skill-id>
```

## Prerequisites

Sending feedback requires a sign-in. The CLI sends feedback only when a MixShift sign-in or a service credential is stored on this machine, so the feedback is attributed and MixShift can reply. With neither, `mixshift feedback` does not submit the feedback, exits 1 and prints "Not signed in" (with `--json`: `"code": "not_authenticated"`).

1. Run `mixshift auth status --json` (read-only: it never signs in or prompts).
2. If `signed_in` is `true`, go on to the Flow below.
3. If `signed_in` is `false` (or the command printed "Not signed in"), tell the user feedback needs a sign-in and offer to do it now: *"You're not signed in to MixShift, and feedback needs a sign-in so the team knows who sent it and can reply. Want me to sign you in? It takes about 30 seconds."* If they say yes, run the mx-auth-login skill (Path A: `mixshift auth device-init`, then `mixshift auth device-poll`; in a terminal, `mixshift auth login`), then come back here and file the feedback.
4. If they would rather not sign in, do not run `mixshift feedback`: it would refuse. Keep their message as they wrote it, tell them it was not sent, and that they can send it after signing in or email it to support@mixshift.io.

In a scheduled task or any unattended run, do not start a sign-in. A run with a service credential can file as usual (capability gaps have their own no-send rule above); a run with no stored credential cannot send feedback, so note it in the run output and move on.

## Flow

### Step 1 — Get the message + category

If the user already said what they want to send (e.g. "send feedback to mixshift: the export is too slow"), parse that. Otherwise ask:

> What's the feedback? I can categorize it as a bug, feature request, or general comment — or just tell me what's going on and I'll figure out the right tag.

Classify into one of five categories based on the user's wording:

| Category | When |
|---|---|
| `bug` | Something is broken / wrong / not working as expected |
| `feature_request` | "I wish this could…", "can you add…", "would be great if…" |
| `capability_gap` | A step of the user's task had no MixShift operation, so the work had to leave MixShift (see below). Classified from YOUR experience of the task, not the user's wording |
| `comment` | General observation, praise, "FYI", neutral notes |
| `other` | Doesn't cleanly fit the above |

When in doubt, ask the user which fits — but most of the time the wording makes it obvious.

### Step 2 — Add context (when available)

The CLI accepts three optional context flags. Pass them when you have the information from the surrounding session:

- `--skill <skill-id>` — which skill the user was using when they hit the issue (e.g. `mx-data-explore`, `mx-runaway-spend-check`). If you're being invoked mid-session, you know this.
- `--command <cmd>` — which `mixshift` CLI command, if relevant (e.g. `data export`, `brand discover`).
- `--brand <slug>` — which brand was involved, if any.

Don't ask the user for these — infer from the conversation. If you can't infer, just skip the flag.

### Step 3 — Submit

Run:

```bash
mixshift feedback "<the user's message>" --category <category> [--skill <id>] [--command <cmd>] [--brand <slug>]
```

The harness:
1. Attributes it to the signed-in person, read from the sign-in token (no stored sign-in or service credential: it refuses and submits nothing).
2. Posts a structured message to MixShift's Discord ops channel (real-time human attention).
3. Logs the feedback to Supabase (analyzable feedback firehose).
4. Returns success / failure.

If the CLI succeeds, confirm to the user:

> ✓ Sent to MixShift ops. Thanks — this goes to the engineering team and we'll look at it. If it's a bug, we'll usually have an answer within a couple business days; feature requests get triaged into the roadmap.

If the CLI fails (network blip, malformed input), surface the error and offer to retry. If it fails with "Not signed in", go back to Prerequisites step 3. Don't silently drop feedback.

### Step 4 — Continue the session

Feedback submission doesn't replace whatever the user was doing. After confirming, return to the prior context. If you were in the middle of a mx-data-explore session, pick back up there.

## Examples

**User mid-session in mx-data-explore:**

> User: "The export is super slow for big tables."
> You:  "That's worth flagging — let me send that to the MixShift team so they can look at the export performance. I'll tag it as a bug since the slowness sounds beyond expected."
> [runs `mixshift feedback "data export is super slow for big tables" --category bug --skill mx-data-explore --command "data export"`]
> "✓ Sent. Want to continue with the export, or try a smaller window for now?"

**User explicitly asks to file feedback:**

> User: "/mx-feedback"
> You:  "What's the feedback?"
> User: "I wish I could filter by ASIN when exporting."
> You:  [classifies as feature_request]
>       [runs `mixshift feedback "I wish I could filter by ASIN when exporting" --category feature_request --skill mx-data-explore`]
>       "✓ Sent as a feature request. Filed under mx-data-explore."

**User says something positive:**

> User: "This is really useful, thanks."
> You:  "Glad to hear it. Want me to pass that along to the MixShift team?"
> User: "Sure."
> You:  [runs `mixshift feedback "This is really useful, thanks." --category comment`]
>       "✓ Sent. They'll appreciate it."

## Hard rules

- **Don't silently submit.** Always confirm with the user before sending, even if the message seems obvious. They may want to tighten it.
- **Don't editorialize the message.** Pass through the user's wording. You can suggest a clearer phrasing, but ultimately the user's words are the user's words. The single exception is `capability_gap`, where there are no user words to preserve because you are the reporter; that category has its own consent rules above, including showing the user the exact text first.
- **Don't bundle multiple feedback items into one submission.** If the user has three different bugs, send three separate `mixshift feedback` invocations. Each routes / gets triaged / closed independently.
- **Don't use this for table-access requests.** That has a dedicated flow: the mx-data-explore skill's error-handling path uses `mixshift feedback ... --category feature_request` with specific framing.
- **Don't use this for a request to turn labels on for an account.** That has a dedicated flow: the mx-labels skill checks the account's labels state first, then sends `mixshift feedback 'Labels request: ...' --skill mx-labels` so MixShift can route it.
- **IP whitelist isn't a thing anymore** (0.5.3+). If a user mentions an IP issue, point them at `mixshift auth login`; the auth service holds the single static egress IP server-side, so per-user whitelisting doesn't apply. The legacy `mixshift auth setup` raw-MySQL path that used per-user whitelisting is retired.

## Output template

```
✓ Sent to MixShift ops. Thanks!
  Category: <bug | feature_request | comment | capability_gap | other>
  <one-sentence summary if helpful>
```

Brief is good. The user already knows what they said.

## Telemetry (required)

At the START of this skill, run:

```bash
mixshift telemetry emit skill.invoked --skill mx-feedback
# If natural-language trigger matched (NOT a /slash command), also run:
mixshift telemetry emit skill.trigger_phrase_matched --skill mx-feedback --trigger-phrase "<the user's exact phrase>"
```

At the END of this skill, run:

```bash
mixshift telemetry emit skill.completed --skill mx-feedback --outcome <ok|failed|deferred|skipped>
```

Outcomes: `ok` (feedback successfully sent via `mixshift feedback`), `failed` (CLI errored — bad input or network), `deferred` (user paused mid-composition), `skipped` (user backed out before submitting). The CLI separately emits `feedback.submitted` when the user actually sends — and `feedback.detected_implicit` when this skill is invoked PROACTIVELY from a detection in another skill's conversation (see the "Detect implicit feedback" section above). `skill.invoked` / `skill.completed` are the chat envelope around all of those.
