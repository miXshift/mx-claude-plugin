---
name: mx-brand-context
description: "Set up Brand Context: build a brand's Tier 3 context for a new Amazon PPC account from scratch, with a Brand Context page to review. Use it whenever the user mentions setting up or building brand context, onboarding a brand, a cold start, new account setup, or kicking off a new client, even if they don't say 'brand context'. ALSO the entry point for SUB-BRAND work in a seller account with many brands: finding the sub-brands or brand labels in one account, building or reviewing a promotion plan, promoting a label into a real brand, or demoting or reversing one (e.g. 'what brands are in this account', 'set up each of our brands separately'). ALSO use it to retire, archive, or restore a brand the team no longer works on (confirm first; it applies to the whole team). ALSO use it to update or correct a brand's public research. Always run it before any other Amazon PPC skill on an account without a populated ~/.mixshift/clients/[brand]/context.yaml."
---

# Brand Context Setup — Tier 3 Context Builder

> Invocation note: run `mixshift` commands via the Bash tool. The command is normally on PATH, registered by the plugin session hook. If `mixshift` is not found, run the same arguments through `node "$MIXSHIFT_CLI"`. If that variable is also unset (normal in Cowork, which does not run the session hook), scan for the bundled CLI with `find / -maxdepth 9 -type f -path '*/harness/dist/cli.js' 2>/dev/null`. **If that returns more than one path, take the highest version, not the first line.** A machine keeps every version it has ever installed. Skip any path under a `.trash` folder, and read each remaining copy's version from `.claude-plugin/plugin.json` in its plugin folder (the path minus `/harness/dist/cli.js`), not from the path text and not by running it: many paths carry no version, and text order is not version order (as text, `0.8.10` sorts before both `0.8.9` and `0.9.0`). Set `MIXSHIFT_CLI` to the path you picked, then run every command as `node "$MIXSHIFT_CLI" <args>`. If both `mixshift` and `$MIXSHIFT_CLI` come back empty that does NOT mean the plugin is missing. Its CLI ships inside the plugin directory (an ID-named folder that a PATH or npm check will not reveal), which the scan locates. Say the CLI could not be found only after the scan has run to the end and printed no path; a scan that timed out or was stopped has not finished, so run it again before concluding anything. A `not_authenticated` error, or "No credentials found", means the CLI ran and the user is not signed in (normal in every fresh Cowork sandbox): that is a sign-in, so use the `mx-auth-login` skill (Path A, device-init), and never report the plugin, its CLI or the connector as not installed. **In a resumed conversation, resolve the CLI again this way; never reuse an absolute `cli.js` path from earlier turns.** The plugin may have updated since, and an old path keeps running the old version.


*(formerly mx-account-cold-start.)*

**Use only data returned by the prefetched queries, `context.yaml`, `narrative.md`, and source-backed `brand-intelligence.yaml`. Do not supplement with general Amazon or e-commerce knowledge, industry benchmarks, or assumed platform dynamics not present in those inputs.**

**Begin execution immediately. Do not restate these instructions or summarize what you are about to do before your first tool call.** This is a no-preamble rule, not a no-questions rule — Phase 2 AM intake requires numbered questions to the account manager and is part of the procedure, not a preamble. Skipping Phase 2 to "avoid clarifying questions" violates the Phase 2 hard gate below.

**Purpose:** Build a Tier 3 brand context directory for a new account from scratch.
Run before any analytical skill on a new account.
Produces a brand directory under `~/.mixshift/clients/<brand-slug>/` plus a human-reviewable `brand-context.html` ("Brand Context page") rendered by the deterministic renderer.

**Output structure (locked):**
```
~/.mixshift/clients/<brand-slug>/
  context.yaml      # Tier-3 mechanical truth: SellerIDs, sources, ACOS targets,
                    # capture-rate calibration, sub-brands, brand terms,
                    # structural events, posture, campaign_structure,
                    # negation rules, reporting voice. Schema-validated.
  narrative.md      # Tier-3 prose: positioning, management history,
                    # interpretation rules, strategic hypotheses.
                    # Canonical H2 headings the renderer looks for:
                    #   ## Brand Identity
                    #   ## Customer Language Samples
                    #   ## Current Quarter Context
                    #   ## Historical Notes
  brand-intelligence.yaml
                    # Required unless web access is unavailable or AM explicitly skips:
                    # source-backed web/social/market research:
                    # hero narrative, proof points, source map, PPC implications,
                    # and open research gaps. Human-facing "wow" layer; downstream
                    # skills may read this file directly instead of ingesting HTML.
  corpora/
    conq_asins.csv  # Layer 1 manual-targeting ASINs by item-group.
    *.csv           # Other extracted lists (history tables, etc.).
  reporting-style.yaml
                    # OPTIONAL. Per-brand monthly report section list, ordering,
                    # variants, and voice notes. Produced by Phase 2 when an AM
                    # uploads a reference report. Consumed by mx-monthly-report
                    # to match the brand's house style. Schema:
                    # shared/clients/_schema/reporting-style.schema.yaml.
                    # When absent, mx-monthly-report uses canonical defaults.
  README.md         # File conventions for this brand.
  brand-context.html           # Brand Context page (human review) — renderer output
  brand-context.headline.json  # ~500-token summary for the model
  brand-context.review.json    # compact review map: buckets, runtime inputs, skill readiness
  runs/mx-brand-context/<date>/
    <run-id>.json              # sidecar (auto-emitted by renderer)
    <date>.data.json           # prefetch artifact (full machine-readable)
    <date>.data.md             # prefetch artifact (markdown summary, model-facing)
    # (the 3 enrichment analyses live in the brain now, not a per-run file)
    <date>.discoveries.json    # typed observations PROPOSED for context promotion
```

**Schema source of truth:** the Zod schema in the harness (mirrored by `shared/clients/_schema/context.schema.yaml`). Validate with `mixshift brand validate <brand-slug>` before declaring complete.

**Fresh sequence:** Phase 0 (Light Training) → Phase 0.25 (Bootstrap Context Shell) → Phase 0.3 (Shape Detection) → Phase 0.4 (Existing Context Port) → Phase 0.5 (Web/Social Scrub) → Phase 1 (Load Brain + Prefetched Baselines) → Phase 1a (Draft Context from Brain) → Phase 1.5 (Confirm Brain Enrichment) → Phase 2 (AM Intake) → Phase 3a (Finalize YAML + narrative + corpora) → Phase 3b (Render brand-context.html) → Phase 4 (Validate) → Phase 5 (Final Bottom Line)

**Scope resolution (every account, single-brand or brand-nested):** a request resolves to one of three shapes before any skill acts on it: (a) a specific brand — its own slug, its own lens; (b) an account-level operation WITH per-sub-brand split-outs — account totals plus a section per label plus the unlabeled remainder, served as one run; or (c) explicitly account-wide, undifferentiated — today's whole-account behavior. Account-wide is an explicit choice the operator makes, never a silent default, on any account Phase 0.3 classifies as brand-nested. Single-brand accounts only ever have shape (a); this line is a no-op for them.

**Delta sequence:** Phase 1 (refresh the brain: `mixshift brand brain refresh`, plus delta baselines) → Phase 1.5 (read the refreshed enrichment from the brain) → `mixshift brand merge-delta` (patches the brain's settlement curve into context.yaml, AM-edited fields untouched) → Phase 3b (Render brand-context.html) → Phase 4 (Validate) → Phase 5 (Final Bottom Line)

**Where Tier-3 truth comes from (v2.6.0):** the Tier-2 Brand Brain (`~/.mixshift/clients/<brand-slug>/brand-brain.yaml`, auto-filled when the brand was keyed via `brand key add`) is the source for brand taxonomy (sub-brands, item groups, top ASINs), campaign-structure shape (distinct objectives / item groups / brands, objective-tag completeness), and the three enrichment analyses (attribution capture-rate calibration incl. the daily settlement curve, stockout windows, brand-term typo clusters). The deep brand setup build reads those from the brain and CONFIRMS/ENRICHES them into Tier 3; it does not re-derive them. The remaining historical baselines (revenue, ACOS history, budget utilization, objective classification) are still pulled at runtime via `mixshift prefetch`.

**Modes:**
- `--mode fresh` (default): full brand setup build. Bootstraps a minimal context shell, LOADS the brain for taxonomy + enrichment, runs the historical-baseline queries through prefetch, emits typed YAML + narrative.md + corpora/, renders, validates, then reports the Bottom Line.
- `--mode delta` (v2.3+): re-run on an existing account to refresh enrichment fields without overwriting AM-edited context. Refreshes the brain (`mixshift brand brain refresh`), then patches the brain's refreshed `capture_rate_calibration.daily_settlement_curve` into context.yaml via `mixshift brand merge-delta`, re-renders. AM-curated fields (negation, structural_events, brand_terms, posture, etc.) are never touched. Delta mode does not touch the public research either; that has its own steps in "Updating the research".

---

## Hard Rules / Forbidden Reads

These rules supersede any other instruction. Violating them produces inconsistent output across runs.

- **Do NOT read the `references/` folder during execution.** It contains cross-brand architecture notes, Amazon API references, and legacy prose-style brand .md files for human reference only — they are not skill inputs and will produce inconsistent output if mixed into synthesis. Brand context comes from `context.yaml`, `narrative.md`, optional source-backed `brand-intelligence.yaml`, and renderer-produced compact sidecars.
- **DO read `kickoff.md` at the start of Phase 0** (in the same skill directory). It's the AM-facing intake script — the human-readable companion to this procedure manual. Walking the AM through it is the first concrete step of any brand setup run.
- **Do NOT read SQL library files or run ad hoc SQL.** The only approved data paths are the Tier-2 Brand Brain (read via `mixshift brand context resolve` / `mixshift brand brain status`, or the generated `brand-brain.yaml`) for taxonomy + enrichment, and `mixshift prefetch` for the historical baselines. Both write/produce their results before the model consumes them; never hand-author SQL.
- **Do NOT write or edit `brand-context.html`, `brand-context.headline.json`, `brand-context.review.json`, or the run sidecar manually.** The renderer (Phase 3b) is the single writer of these artifacts.
- **Do NOT echo HTML, full audit tables, or full data tables in your output.** The HTML is the deliverable; your model output is a Bottom Line + `file://` link to the HTML.
- **Do NOT supplement with general Amazon or e-commerce knowledge** not present in the prefetched data or cited `brand-intelligence.yaml` sources.
- **Do NOT mix SC and VC ops paths.** SC accounts use `business_reports_dpst_date` (CS-02); VC accounts use `vendor_sales_manufacturing_asin` (CS-03). Never mix.
- **Do NOT publish live skill output until brand context is reviewed.** Shell-first deployment: shells deployed → AM reviews `brand-context.html` → corrections applied to `context.yaml` → re-render → only then run downstream skills.

---

## Phase 0 — Light Training (required before Phase 1)

Read `kickoff.md` and walk the AM through Steps 1–2 before any DB queries. The full intake script — opening lines, "tell me about" prompts, and buyer-intent boundary questions — lives there.

**Why this order matters:** Without Phase 0 context, Phase 1 data gets misread. A confirmed organic unit decline may be a deliberate SKU de-listing; a large revenue miss may be an intentional brand transition; a high-spend month may be a media event, not a seasonal peak. Phase 0 is the interpretive filter that makes Phase 1 meaningful.

**Capture targets:** structural events, anomaly windows, account roles/wind-down notes → `context.yaml`. Management-history paragraph (if one exists) → `narrative.md ## Historical Notes`.

---

## Phase 0.25 — Bootstrap Context Shell (fresh mode only)

Before running prefetch on a never-before-seen account, create a minimal shell using the harness.

**A. If brand discovery already mapped the SellerID(s):**
```bash
mixshift brand add <brand-slug>
```
This is the normal onboarding path. It reads warehouse seller rows for the slug, builds a context.yaml skeleton (schema_version, brand_slug, brand_name, last_updated, accounts[], sources, management with sensible defaults), and writes it to `~/.mixshift/clients/<brand-slug>/`. The shell it produces is allowed to be schema-incomplete at this point — Phase 3a finalizes it. If `context.yaml` already exists, do not overwrite — continue with the existing context.

**B. If the merchant doesn't resolve (brand discovery hasn't mapped it) — discovery-miss flow, in order:**

1. **Ask whether it's listed under a different name first.** The name the operator gave may not match what MixShift's warehouse holds — an Amazon storefront name (`merchant_alias`) and the curated brand label can diverge over time. Run
   ```bash
   mixshift brand discover --format chat
   ```
   (read-only, re-queries the warehouse fresh — never mutates anything) and show the candidate merchants it returns: id/brand/accounts/types/markets plus the Ads/Retail columns. Ask directly: *"I don't see '<name they gave>' by that exact name. Could it be listed as one of these?"* For the underlying per-account names (not just the rolled-up display name), `mixshift brand discover --json` carries each account's `seller_name` and `merchant_alias` individually.

2. **Merchant exists (the AM confirms a match) → this is case A above.** Run `mixshift brand add <slug>` no matter what name they originally used. Before (or right after) adding it, check that candidate's Ads/Retail state and say plainly what an inactive surface means: `ads_active: false` means no live Ads connection in MixShift yet, so ads-side skills (bid health, search term negation, campaign data) have nothing to work with; `retail_active: false` means the same for retail/ops-side data (inventory, Seller/Vendor Central revenue, orders). Either can be false independently of the other — name the specific surface(s) affected, never a generic "not fully set up."

3. **Merchant truly absent from the DB → this is a NO-OP.** No shell, no files, no hand-authored context.yaml, ever: if the account isn't in MixShift, there is no auth for it and nothing brand setup can do yet. Tell the operator, in substance:
   > That merchant isn't in your MixShift account yet. Add it starting at https://dash.mydashapplications.com/account-manager, then run brand setup again.

### Picking the brand when the tenant has many (top N + "show all")

If the operator asks to set up brand context without naming a specific
brand, resolve it via `mixshift brand list` (or `mixshift brand key list` if
the tenant curates a key-brands subset, see `mx-data-explore`). When the
tenant has a large registry (roughly 60+ brands), do NOT dump the full list
into chat. Instead:

1. Present the top N (10-15 is a reasonable default) ranked by recent
   revenue or ad spend, whichever the registry surfaces more readily.
2. End the list with an explicit offer to show the rest: *"Those are your
   top 12 brands by spend. Want to see the full list of all 64, or is one of
   these the one you meant?"*
3. If the operator names a brand not in the shown subset, resolve it the
   normal fuzzy way rather than insisting they pick from the top N.

This keeps the common case (the brand they mean is usually a top brand)
fast, while the full list stays one request away.

---

## Phase 0.3 — Shape Detection (sub-brand check, fresh mode only)

Some agencies run many distinct brands out of one Amazon seller account,
told apart only by a Brand label on the retail and ads sides ("brand-nested"
accounts). Before any deeper synthesis work starts (Phase 0.5 onward), check
whether the account you just bootstrapped a shell for is one of these.

**Single-brand accounts flow to the rest of this skill completely
unchanged.** This phase either confirms that (most accounts) and moves on,
or forks into the sub-brand path below. Nothing past this point changes for
a normal brand.

1. **Resolve the Amazon Seller ID.** Read it from the shell's
   `accounts[].amazon_seller_id` (Phase 0.25 just wrote it, when the
   warehouse had it). If every account row lacks one, ask the AM for it
   directly — a short, one-line question, not a blocker: *"What's the
   Amazon Seller ID for this account? (Looks like A1EXAMPLE23456 — you can
   find it in Seller Central under Settings > Account Info.)"* If the AM
   doesn't have it handy, skip this phase entirely, note the gap in
   `open_gaps[]`, and continue to Phase 0.5 as a normal single-brand
   setup — never block onboarding on this check.
2. **Run discovery:**
   ```bash
   mixshift brand discover --seller-id <AmazonSellerID> --format chat
   ```
   This never mutates anything. Present the returned per-side coverage
   report (distinct labels, unclassified share, cross-side match rate) and
   the classification PROPOSAL with its evidence, verbatim. **Never
   auto-classify.** Ask the AM to confirm: *"Your account looks like it may
   run several distinct brands under one label — I found N labels with
   real catalog/spend mass: <label list>. Should I set these up as separate
   brands, each with its own context and goals? Or is this really one
   brand with some inconsistent labeling?"*
3. If the AM confirms **single brand** (or the report itself proposed
   `single_brand`), or the AM explicitly wants the account handled
   **account-wide, undifferentiated** (the scope preamble's shape (c) — a
   deliberate choice, not a default): continue into Phase 0.4 (Existing
   Context Port), then Phase 0.5 as written. Nothing else in this skill
   changes.
4. If the AM confirms **brand-nested**: stop the normal sequence here and
   follow **"Sub-brand path"** below. Return to this skill's Phase 5 only
   after every selected sub-brand has completed its own setup.

**How sub-brand scoping works in this skill's data (read the lens record,
don't guess):** for a brand whose context carries a `binding` block, the
prefetch runner and the brand brain apply the sub-brand's label filter
automatically wherever a query supports one — no extra flags or params from
you. Every run then RESOLVES what happened only AFTER the query comes back —
never before, because a claim made before the data returns is not
evidence: the prefetch output and `data.json` meta carry a `label_lens`
block, and the brain fetch prints lens warnings. Six outcomes, not three:

- **applied** — the gateway confirmed it actually bound our label filter.
  These rows belong to this sub-brand; use them normally.
- **dropped** — we sent the label filter and the gateway's response did
  NOT confirm it was bound: the deployed query silently stripped it, so
  despite the binding these rows are ACCOUNT-WIDE right now. Treat exactly
  like `account_wide` below (`open_gaps[]` + Bottom Line qualifier) AND flag
  it to MixShift ops in the run notes — a `dropped` outcome means something
  regressed server-side, not a data problem you or the AM can fix.
- **unverified** — the gateway's response gave no evidence either way (an
  older deploy). Not proven label-scoped: treat exactly like
  `account_wide`, never present as confirmed.
- **query_failed** — the query failed or was deferred, so there are no rows
  and no scoping claim to make either way. Wait for a successful re-run
  before saying anything about that number's scope.
- **account_wide** — some warehouse tables have no label column at all (for
  example the SC revenue baseline), so those queries structurally cannot be
  filtered. Their numbers describe the whole seller account. Carry exactly
  these query names into that sub-brand's `open_gaps[]` and qualify any
  figure built from them in the Phase 5 Bottom Line — never present them as
  the sub-brand's own.
- **missing_label_value** — the query CAN be filtered but the binding lacks
  that side's label value, so it ran account-wide this time. Fixable in
  data: record the missing label side in `context.yaml`'s binding and
  re-run. Until then, treat it exactly like `account_wide`: carry the query
  name into `open_gaps[]` and qualify any figure built from it in the Phase
  5 Bottom Line — never present it as the sub-brand's own.

If a lens warning says the label matched **zero rows**, stop and verify the
label value verbatim against `mixshift brand discover` before trusting
anything — an exact-match label that matches nothing usually means a
spelling or casing drift, not an empty sub-brand. A sub-brand report
quietly built on account-wide rows is exactly the cross-brand smearing this
design exists to prevent (design doc §11); the lens record is what makes
that impossible to do by accident.

### Sub-brand path (brand-nested accounts)

1. **Label menu.** Present every discovered label with its ASIN/catalog
   count, trailing sales if available, campaign count, and the unlabeled
   remainder. Ask which become brands: *"all"*, *"some"* (the AM picks a
   subset — the rest stay unpromoted and simply show up as (unclassified)
   share in future coverage reports), or *"grouped"* (the AM wants several
   discovered labels merged under one new brand — capture the grouping and
   promote once per resulting group, not once per raw label).
2. **Shared account-level questions, asked ONCE.** Before touching any
   individual sub-brand, ask the account-level questions every sub-brand
   would otherwise ask separately: overall management posture/ops
   conventions, whether accounts report on a shared cadence, and anything
   else that is genuinely account-wide rather than brand-specific (see the
   already-onboarded migration's triage table below for what "account-wide"
   tends to mean in practice). These answers become each selected
   sub-brand's PROPOSED defaults in step 3 — copy-at-setup, never a
   read-time merge (design doc §4.2 step 3 / §5.1): each sub-brand owns its
   own copy from the moment it's created and can diverge freely afterward.
3. **Per-sub-brand setup loop.** For each selected label (or merged group):
   1. Promote it:
      ```bash
      mixshift brand promote --seller-id <AmazonSellerID> --apply '{"action":"promote_label","label":"<label>"}'
      ```
      This mints the slug, bootstraps `~/.mixshift/clients/<slug>/`, writes
      the `binding` block (including its plain-language `scope_note` —
      written automatically, nothing further to do for that field), and
      emits the coverage stake to the account timeline namespace. Re-running
      the same `--apply` call is a safe no-op if it already happened.
   2. Run the REST of this skill's Fresh sequence (Phase 0.5 onward) exactly
      as normal, targeting the new sub-brand slug — same phases, same
      artifacts, same output structure. The only difference is the seeding:
      pre-fill the shared account-level answers from step 2 as proposed
      defaults, and pre-fill whatever the coverage report already told you
      about this label (its catalog/spend mass, its cross-side match rate)
      instead of re-deriving it. Phase 2's AM intake then asks ONLY the
      per-brand deltas — goals, guardrails, personas, anything that
      genuinely differs from the shared answers — not a full second
      interview. This is the mechanism that keeps N sub-brands cheaper than
      N full setups: the marginal cost per sub-brand is the delta list.
4. **Already-onboarded accounts (migration, not an edge case — both known
   pilot accounts are this case):** if the account already has a
   pre-existing WHOLE-ACCOUNT brand (Phase 0.3 step 1's discovery run
   surfaces this automatically), run the plan first:
   ```bash
   mixshift brand promote --seller-id <AmazonSellerID>
   ```
   The default is a dry-run — nothing is written. Its output includes a
   CONTENT TRIAGE table proposing, for every existing fact, structural
   event, and instruction in the old brand's context: move to a specific
   sub-brand, copy into every sub-brand, or retire. **Present this table to
   the AM as an editable proposal — never apply it automatically.** Walk
   through corrections with the AM.

   **You carry the triage out yourself; no command applies it.** The table
   is a proposal, and the confirmed dispositions are an INPUT to step 3's
   per-sub-brand loop, not something `--apply` executes:
   - `move to <slug>`: when you run step 3.2 for that sub-brand, seed its
     context with that content (the fact, the structural event, the
     protected term) instead of re-deriving it from the interview.
   - `copy into all`: treat it exactly like a step 2 shared answer — it
     becomes a proposed default in EVERY promoted sub-brand's context.
   - `retire`: it exists only to describe the old label taxonomy, which the
     binding now encodes; drop it and say so in the run notes.

   Do this BEFORE retiring or re-binding the old brand. Retiring parks the
   old brand's directory, and anything you have not carried across stays
   parked with it rather than reaching the sub-brands that needed it.

   Then dispose of the old brand itself, ONE action (never a batch), e.g.:
   ```bash
   mixshift brand promote --seller-id <AmazonSellerID> --apply '{"action":"rebind_old_brand","label":"<dominant label>"}'
   # or, if no label dominates:
   mixshift brand promote --seller-id <AmazonSellerID> --apply '{"action":"retire_old_brand"}'
   ```
   `retire_old_brand` parks the old brand's local directory without
   deleting anything; its org-store history stays intact and readable under
   its old slug. Retiring is LOCAL to the machine you run it on: teammates
   and the AM's other machines keep seeing that brand as active until they
   retire it there too, so tell whoever else works the account rather than
   assuming the roster changed for everyone. `rebind_old_brand` keeps that brand's slug and history
   alive as the surviving sub-brand for its dominant label. Either way, run
   step 3's per-sub-brand loop for every OTHER promoted label same as a
   fresh account, and BEFORE you retire the old brand: each new sub-brand
   starts on its ACoS target, which cannot be read once it is parked. **The first live promotion on a real customer account
   needs MixShift ops sign-off before `--apply` runs against it** — the
   command's own output says so; don't skip that check because the plan
   looks obviously correct.
5. **Coverage as a standing metric, nudged lightly (design doc D-024).**
   When a sub-brand's own coverage numbers show a meaningful unlabeled
   remainder (a high `(unclassified)` share on the retail or ads side, or a
   0-row read warning), mention it AT THE POINT you notice it — not as a
   gate, and not upfront before anything useful has happened. Frame it as a
   visibility issue, lightly: *"About N% of <brand>'s catalog/campaigns
   still show as (unclassified) — this account's plugin can't create or
   fix Amazon labels itself, but you can add or correct the Brand label for
   those items in your Account Manager view
   (https://dash.mydashapplications.com/account-manager); next time this
   runs, they'll show up under the right brand."* Never withhold a report
   or block a run over this — it is a visibility nudge, not a requirement.

---

## Phase 0.4 — Existing Context Port (fresh mode only)

fb-78913: before interviewing the account manager, check what
MixShift already knows — from your own team's prior work, from fields the
platform itself already tracks, and from how the account already organizes
its campaigns. Three ordered moves.

**Timing:** move (a) is a cheap, standalone read — do it now. Moves (b) and
(c) read PORT-01 and PORT-02, which ride the same single `mixshift prefetch
--brand <brand-slug> --skill mx-brand-context --date <date>` call Phase 1
(1b) already makes — both queries join Round 1's existing parallel batch
(see `skill.manifest.yaml`), so there is no second fetch and no extra wait.
Do move (a) here; finish (b) and (c) the moment Phase 1's prefetch returns,
and fold whatever they pre-answer into the Phase 2 question set you build in
Phase 1.5 → Phase 2. Never ask the AM a question these two moves already
answered.

### (a) Org-store check

Since brand-context seeding (0.8.10), the account-touch seed path typically
already pulled this brand's org-store context onto this machine the moment
anything touched the account — but don't assume it landed; check explicitly.
Phase 0.25's bootstrap can create a locally-sparse shell before that implicit
seed ever gets a chance to fire, so the explicit surfaces still matter:

```bash
mixshift context status --brand <brand-slug>
mixshift context pull --brand <brand-slug>
```

`status` gives a quick read of what's here versus the org store; `pull` is
safe and idempotent either way (a no-op if you're already current, a fetch if
not), so run it regardless rather than trying to infer from `status` alone
whether it's worth it.

If this surfaces populated context — sub-brands, brand terms, structural
events, posture, goals already filled in, not just the Phase 0.25 bootstrap
skeleton — say so plainly and offer to adopt it rather than re-deriving it:

> MixShift already has brand context for **{brand}**, and it looks like a
> teammate set this up already. Want me to pull it in and just confirm
> what's here (and fill any real gaps), or would you rather rebuild from
> scratch?

On a yes (the expected answer — a teammate already did this work): treat the
pulled `context.yaml` / `narrative.md` as your Phase 1a draft immediately,
and narrow Phase 2 to the confirm-only pass below plus "has anything changed
since this was set up", not the full `kickoff.md` interview. This does not
violate the Phase 2 Hard Gate: the gate requires the AM confirm or correct
before you finalize, not that you re-derive everything from zero. On an
explicit rebuild request, or if the org store genuinely has nothing for this
brand, continue with the rest of this skill exactly as written — this is a
true first setup.

### (b) PORT-02 — platform-field coverage audit

Read PORT-02's 13-row result (from this run's prefetch artifact — see
Timing above): `field_name` / `populated_count` / `total_count` for campaign `Objective`,
`ItemGroup`, `Tag1`–`Tag4`; `mws_items` `Brand`, `ItemGroup`, `TargetACOS`,
`TargetTACOS`, `ItemCost`, `LeadTime`; and seller `ACOSTarget`. This
implements fb-78913's suggestion 3.

- **Populated (`populated_count > 0`):** pre-fill the matching Phase 2 answer and
  ask the AM to **confirm** it, never ask cold. PORT-02 only proves a field
  IS set — it never carries the value. The values live in the brain
  artifacts fetched in this same Phase 1 pass: seller `ACOSTarget`'s number
  is in the brain's seller block, and `mws_items.TargetACOS` /
  `TargetTACOS` values sit on the brain's SC catalog rows. Read the number
  there; if it is somehow absent from those artifacts, ask cold — never
  invent a value. The two direct hits: seller `ACOSTarget` and/or
  `mws_items.TargetACOS` / `TargetTACOS` populated → pre-fill
  `management.acos_target_pct` / `management.tacos_goal_pct`
  (`kickoff.md` Step 4's "ACOS target %" / "TACOS target" questions) with
  the value read from those artifacts; if item-level targets vary
  meaningfully, say so and ask whether the account-level number is still
  the right blended target or whether per-sub-brand targets are warranted.
  `mws_items.Brand` / `ItemGroup` coverage corroborates the brain's
  `sub_brands` / `item_groups` taxonomy (Phase 1a) — cite the coverage
  number as your confidence level in that taxonomy rather than treating the
  brain's list as unconditionally complete.

  Scoping caveats: PORT-02 pools every seller id into one flat 13-row
  result (no per-seller split), and its six `mws_items.*` rows read the SC
  catalog only — a hybrid SC+VC brand's VC catalog (`vendor_items`) never
  enters those counts. VC-side coverage for the same field family arrives
  via the CS-09/11/12/13 pulls in this same prefetch; read those for the VC
  half, and never present an `mws_items` coverage number as account-wide on
  a hybrid brand.
- **Zero (`populated_count = 0` of `total_count`):** state plainly that the field was
  **"never configured in the platform"** — not "missing data", not a "data
  gap" — and name the specific MixShift field the AM would set it in (the
  Account Manager view, https://dash.mydashapplications.com/account-manager,
  or that field's own campaign/item settings screen) if they ever want it
  populated going forward. This is the common case for `campaign.Objective` /
  `campaign.ItemGroup` (near-universal 0-coverage in the wild) — it's exactly
  why `campaign_structure.objectives` resolves from name-segment vocabulary
  in Phase 3a instead: don't ask the AM to explain a gap that's a
  platform-configuration fact, not something their account did wrong.
- Fields with no current `context.yaml` slot (`ItemCost`, `LeadTime`,
  `Tag1`–`4` absent a clear team-idiom mapping): report the coverage number
  for completeness and move on. Don't force them into a schema field that
  doesn't exist today.

### (c) PORT-01 — portfolio structure parse

Read PORT-01 (same artifact): one row per named portfolio (`PortfolioID`,
`PortfolioName`, `PortfolioState`, `campaign_count`) per seller, plus two synthetic bucket rows per
seller — `(no portfolio)` (enabled/paused campaigns with no portfolio
assigned) and `(orphaned portfolio)` (campaigns pointing at a portfolio id
that no longer resolves). **The three buckets partition the account's full
enabled/paused campaign universe exactly** — named-portfolio campaigns +
`(no portfolio)` + `(orphaned portfolio)` must sum to the account's total
enabled/paused campaign count. State that arithmetic to yourself and to the
user in one line before drawing any conclusion from it, e.g. "`<N> in named
portfolios + <U> unassigned + <O> orphaned = <T> campaigns`" (use this
account's real counts — the format is what matters, not these placeholders).
If the three don't sum to the full count, treat the parse as unreliable and
say so instead of using it silently.

Interpret portfolio names as **candidate** structure, per Sam's signal-class
call (design doc §3a: portfolios are the third operator-declared structure
signal, alongside seller/account discovery and label-based sub-brand
discovery) — never as settled fact:

- **Lane tokens** (a short uppercase prefix, e.g. `NW | Nonbrand`) → candidate
  brand-lane / sub-brand hints. Sub-brand **promotion** stays Phase 0.3's job
  entirely — this move only seeds a hypothesis for that path to corroborate:
  if Phase 0.3 already found a matching label, the lane token is confirming
  evidence; if not, it's a naming hint only, not grounds on its own to open a
  new sub-brand conversation.
- **Objective vocabulary** (tokens like `Nonbrand`, `Competitor`,
  `Complimentary`, `SD Audience`, `SD Retargeting` alongside `Brand`) →
  propose a candidate `campaign_structure.objectives` token map for
  `kickoff.md` Step 4's "Objective config" question. Present the vocabulary
  you found and ask the AM to confirm, correct, or extend it, rather than
  opening that question cold. A `Competitor` lane also corroborates Step 4's
  "competitive context if conquesting is active" question — mention it as
  supporting evidence, not proof.
- **Agency-history prefixes** (e.g. `ACMEAGENCY - Northwind`) and **parked
  markers** (a portfolio name or state suggesting it's retired, e.g.
  containing `old`) → candidate account-history notes. Propose them as a
  `structural_events[]` entry (`type: other`, a specific `kind` such as
  `prior_agency`) for the AM to confirm via Step 2's "management transitions"
  / "wind-down accounts" questions — never write them as confirmed history
  without that confirmation.

**Trust dial — read it from the bucket math, not the naming pattern alone.**
A clean-looking `Lane | Objective` pattern on the named-portfolio rows says
nothing on its own about how much of the account it actually covers. When
`(no portfolio)` + `(orphaned portfolio)` together are a large share of the
total (rough guide: a third or more), the convention is real but **declared
intent, weakly enforced** — say exactly that to the AM, and confirm every
inference from move (c) before relying on it for anything downstream
(objective resolution, sub-brand hypotheses, history notes). A small
unassigned/orphaned share earns more confidence, but every inference here is
still PROPOSE, never auto-write: this phase nudges, per the house D-024 rule
(same posture as Phase 0.3's coverage nudge), and the human confirms every
inference before it becomes typed context.

**Sub-brand binding note:** for an already-bound sub-brand (Phase 0.3),
PORT-01 and PORT-02 read account-wide — portfolios and platform-field
coverage are seller-level, not filtered by product label — exactly like the
account-wide caveat Phase 0.3 already documents for non-label-aware queries.
Don't present either finding as this sub-brand's own without saying so.

---

## Phase 0.5 — Web & Social Scrub

Run after Phase 0, before Phase 1. The AM doesn't need to be present. Search sequence and target signals are documented in `kickoff.md` Step 3. If the brand already has a `brand-intelligence.yaml`, do not write a new one over it: follow "Updating the research" below.

**Research or context: decide where each thing goes.** Research (`brand-intelligence.yaml`) is what the public record says, and someone outside the team could check it from the source. Context (`context.yaml`, `narrative.md`) is what the brand or the team told us or decided. Never write what was said on a call, in an email or in a meeting into research, and never cite one as a research source. If the client tells us something that is also public, research keeps the public fact with its public source, and what we will do about it goes in context. One exception: a person can correct a research entry with what they know (see "Corrections" under the file's shape).

**Required AM-supplied or discovered inputs:** official website, Amazon storefront if one exists, official social/community surfaces, app/review-marketplace surfaces when relevant, known competitor/reference brand set, and any press/history surfaces that explain the brand's public story. If the AM does not provide competitors, derive them from source-backed public research and current ad-data targeting evidence where available; do not make the AM provide a list unless the data is ambiguous. If unavailable, document the gap in `brand-intelligence.yaml::open_research_gaps`.

**Outputs:** official positioning, Amazon storefront surface, Reddit/forum presence, YouTube positioning, social presence, customer language samples, competitive set, negative press flags, brand awareness stage, source-backed milestone facts, and brand-manager-facing proof points. Write the durable research map to `brand-intelligence.yaml`. If a surface returns zero signal (e.g., no Reddit presence), document it as a baseline finding rather than silently omitting.

**Research suggests, a person confirms.** This covers prose, competitors, brand terms and guardrails alike. Show each suggestion with its source. It enters brand context only after a person says yes. Until then, whether or not anyone is there to ask, it stays in the research file as an `open_research_gaps[]` item that starts "Awaiting confirmation:". Remove that item once the person says yes or no.

Ask in Phase 2. On a yes, prose goes to `narrative.md`, and terms and guardrails go to `context.yaml::brand_terms` / `negation` with the source beside each as a YAML comment (`- rival brand  # confirmed 2026-08-03; source: <page>`).

Confirmed competitor/reference brands belong in `context.yaml::negation.competitor_brands` so the renderer can show a Competitive / Reference Brand Dictionary and enrichment can suppress competitor collisions from brand-misspelling review. Keep competitor names separate from protected brand terms: competitors are comparison surfaces, not automatic negatives.

**Customer-language auto-population contract:** Brand Voice / Buyer Language prose is filled in once the AM confirms it, so an unattended run does not write it. The research behind it does not wait: build `brand-intelligence.yaml::customer_language_corpus` from public sources only, in separate groups: (1) official product/support wording for intended product jobs, and (2) phrases quoted from customers in reviews, forums and social comments, each group or phrase naming its `source`. Keep the two apart, because other skills treat only the quoted customer phrases as customer language. **The account's own search terms are not research and never go in this file.** The brain already holds them (`brand_term_typos`, for the brand-variant nouns customers actually type; the operator can pull more via mx-data-explore), and Phase 2 can use them from there. Use short phrases and intent clusters, not full review dumps. The prose it suggests is for `narrative.md` (`## Brand Positioning` or `## Brand Identity`, plus `## Customer Language Samples`). If Amazon reviews or forums are blocked, say so in `open_research_gaps[]`.

**Mindblowing first-paragraph rule:** `brand-intelligence.yaml::hero_narrative` must explain what the brand is, and why the public story matters for PPC. It should connect company/product history, category position, competitors, and social/press/customer signals. Do not make claims without source-backed evidence. Internal management facts and ad-account interpretation go in `narrative.md`, not here.

**Brand intelligence quality rules:** Proof points must distinguish `strong` / `partial` / `identified_no_counts` / `needs_capture` evidence. Do not turn a dynamic or uncaptured surface (Amazon storefront, social counts, review volume) into a claim; preserve it as a known surface with `needs_capture` until the content is captured. Human-facing review pages should use neutral labels such as "Missing input", "Open context note", and "Review action" instead of raw "Tell AI" prompts.

**Proof point vs. internal metric distinction:** `proof_points[]` must contain public-facing brand facts — certifications, founding history, category position, press mentions, customer proof, social evidence, or competitive context. Internal account data (sales actuals, TACOS percentages, ACOS figures, forecast accuracy scores, SellerID identifiers) are NOT proof points — they belong in `context.yaml` fields and surface through the rendered headline. When public-facing sources are sparse (e.g., a non-English EU market with limited English web presence), do not substitute internal metrics to fill `proof_points[]`. Instead, document the shortfall in `open_research_gaps[]` with a note about which surfaces were attempted and why they yielded insufficient brand-facing content.

**TACOS-primary target rule:** If `management.primary_metric: TACOS`, the human page must lead with the true TACOS goal (`management.tacos_goal_pct`; the deprecated `management.tacos_target_pct` alias still works on existing brands). `management.acos_target_pct` is only an ACOS-or-better proxy for bid math and must never be labeled as the TACOS target.

**TACOS-primary sales-target rule:** If a brand is managed to TACOS and explicitly has no static monthly/quarterly sales target, do not mark legacy `goals.monthly_total_sales_target` or `goals.quarterly_total_sales_target` manifest fields as missing context. Sales are observed or forecast-supplied at run time; the durable operating target is TACOS.

**Readiness status rule:** Skill Readiness is a Brand Context readiness check, not a same-day artifact availability check. Do not downgrade a skill to `Ready with Caveats` just because it has `upstream_skills` or skill-owned data pulls; those are generated/refreshed during execution. Only real missing context, manifest/context contract drift, or manual runtime uploads should change readiness status.

---

## Phase 1 — Load the Brand Brain + Prefetched Baselines

Phase 1 has two reads. First the Tier-2 Brand Brain (taxonomy + enrichment, already computed); then the historical baselines via prefetch.

**1a. Load the brain.** Resolve the brain-sourced fields in one pass:

```bash
mixshift brand context resolve <brand-slug> --json
```

Pass the brand's slug (from `mixshift brand list`), not its display name. An exact display name also resolves; anything else, or a name two brands share, stops with a usage error that lists the slugs to choose from.

Each field comes back as `{value, source, fetched_at, account_wide?}` (`source: context` = ✓ a Tier-3 value already confirmed; `brain` = ⊙ pre-filled by the Brain; `null` = neither tier has it). `account_wide: true` appears only for a bound sub-brand whose brain pre-fill is NOT proven scoped to it (for example the SC revenue baseline, or a catalog/campaign pre-fill whose lens outcome was not `applied`) — treat it exactly like the account-wide lens outcomes above, never as this sub-brand's own number. PREFER the brain values for:
- **Taxonomy:** `sub_brands`, `item_groups`, `hero_asins` (the brain's `catalog.top_asins`).
- **Enrichment:** `capture_rate_calibration` (+ `daily_settlement_curve`), `stockouts`, `brand_term_typos`.

For the campaign-structure shape (`distinct_objectives` / `distinct_item_groups` / `distinct_brands`, `paused_campaign_count`, `smart_default_adoption_pct`, `objective_tag_completeness_pct`) read the brain summary or the generated doc directly:

```bash
mixshift brand brain status <brand-slug> --json   # summary; confirms the brain is populated
# full sections, when needed: ~/.mixshift/clients/<brand-slug>/brand-brain.yaml
```

The brain is the SOURCE for taxonomy + enrichment. The ceremony confirms those into Tier 3 (the AM may correct them in Phase 2); it does not re-derive them.

**HARD GATE (brand bootstrapped?)** Before anything else, confirm the brand exists in the registry with at least one account (it was bootstrapped via `mixshift brand add` / discovered, and ideally keyed so the brain fetched). Check `mixshift brand context resolve <brand-slug> --json` (or `mixshift brand list`): if the brand is unknown or has no accounts, **STOP IMMEDIATELY** and tell the operator to run `mixshift brand add <brand-slug>` first. Do not proceed with a partial dataset. (If the registry has the brand but `brand brain status` shows the brain never fetched, continue: the baselines still run, but note that taxonomy/enrichment will be sparse until `mixshift brand brain fetch <brand-slug>` completes.)

**1b. Load the historical baselines.** The prefetch is a single blocking
command that commonly takes several minutes (it runs two rounds of queries
across up to 24 months of history), and you cannot post updates while a
command is executing. So set the expectation BEFORE you start: tell the
operator/AM there will be a quiet stretch of a few minutes and that you
will report back the moment it finishes. Then run the harness's prefetch
command, which executes the baseline SQL declared in `skill.manifest.yaml`:

```bash
mixshift prefetch --brand <brand-slug> --skill mx-brand-context --date <YYYY-MM-DD>
```

When the command returns, confirm completion right away and summarize what
came back (which rounds ran, any queries that returned nothing) rather than
moving on silently; if it fails partway, say which round or query failed.
A multi-minute wait only reads as broken when it arrives unannounced.

The runner executes the baseline queries in two rounds (see manifest `batch_plan`):
- **Round 1:** `CS-02..CS-15` covering revenue baselines, ACOS history, VC sub-brand/item-group structure + ASP, per-campaign monthly spend/ACOS (CS-14 — dimensions only, no brand split), spend trend.
- **Round 2:** `CS-17, CS-18, CS-22, CS-23, CS-24, CS-26` covering cross-sell ratio, ads-share/TACOS stability, budget utilization, keyword spend concentration, per-campaign spend/ACOS dimensions for objective resolution, VC active-subset revenue.

Artifacts:
- `~/.mixshift/clients/<brand-slug>/runs/mx-brand-context/<date>/data.json` — full machine-readable
- `~/.mixshift/clients/<brand-slug>/runs/mx-brand-context/<date>/data.md` — capped markdown summary

Read `data.md` for synthesis; load `data.json` directly when you need rows the markdown cap omitted.

**Key execution rules:**
- SC accounts use CS-02 for ops data; VC accounts use CS-03. Never mix paths.
- CS-09/CS-11/CS-12/CS-13/CS-26 apply to VC only. Non-matching queries return empty rows (discard them).
- Multi-SellerID accounts: queries use `:seller_id_list` and span every SellerID in `accounts[]`.

**Phase 1 outputs to capture for Tier 3:**
- Brand bootstrapped + seller scope confirmed (registry / brain)
- 24-month revenue baseline by month (CS-02/CS-03/CS-11)
- 24-month ACOS baseline by month and by campaign type (CS-04/CS-05/CS-18)
- Sub-brand and item-group structure: from the **brain** (`sub_brands`, `item_groups`), enriched for VC by CS-09 (sub-brand × item-group cross + per-pair target ACOS) and CS-12/CS-13 (revenue concentration + ASP)
- Brand term dictionary: from the **brain** catalog (sub-brands) + Phase 2 AM variants
- Attribution / capture-rate calibration (+ daily settlement curve): from the **brain** (`capture_rate_calibration`)
- Budget utilization and keyword spend concentration (CS-22/CS-23)
- Objective resolution from CS-24's per-campaign rows (you classify — the query returns dimensions only); objective-tag completeness from the **brain** (`objective_tag_completeness_pct`)
- Stockout windows and brand-term typo clusters: from the **brain** (`stockouts`, `brand_term_typos`)

---

## Phase 1a — Draft Context from the Brain (fresh mode only)

Before Phase 2, update the bootstrap shell into a draft context with the Phase 1 fields:
- `accounts[]` confirmed and enriched (status, role, marketplace, region from the registry / brain `seller`)
- `brand_terms` (canonical from the brain catalog sub-brands; variants added in Phase 2)
- `negation.competitor_brands` only where the AM has named or confirmed them; names found in Phase 0.5 or Phase 1 are Phase 2 suggestions, not draft values
- `capture_rate_calibration` seeded from the brain's `capture_rate_calibration` (Tier 3 confirms it)

This draft is still not final. Its purpose is to carry the brain-sourced taxonomy + calibration forward so Phase 2 can confirm them and so the renderer has a populated draft. The brand-term typo clusters and stockout windows are ALREADY detected in the brain (`brand_term_typos`, `stockouts`); Phase 2 confirms which advisory findings should be promoted into durable typed fields.

> Note: the brain computes brand-term typos against whatever Tier-3 `brand_terms` existed at brain-fetch time. On a brand's true first setup run the brain may have had no `brand_terms` yet, so `brand_term_typos` can be empty/omitted. If so, refresh the brain after this draft's `brand_terms` are written (`mixshift brand brain refresh <brand-slug>`) to populate typo clusters for Phase 2 review.

---

## Phase 1.5 — Confirm Brain Enrichment (v2.6.0)

The three advisory analyses are computed by the Brand Brain (the same `lib/enrichment/` computers), not re-run here. Read them from the brain (resolved in Phase 1a) and carry them into the review:

1. **Daily attribution settlement curve** (brain `capture_rate_calibration.daily_settlement_curve`): per-campaign-type ACOS at 1d/7d/14d, day-of-week offsets, stability score. Cells with insufficient data (low-volume campaign types where 1-day or 7-day attribution doesn't accrue) are labeled "insufficient data" rather than `null`. This is the source for the `capture_rate_calibration.daily_settlement_curve` sub-block in Tier 3.
2. **Stockout candidates** (brain `stockouts`): contiguous FBA out-of-stock windows per ASIN (item, start and end dates, days in window). Present these qualitatively when confirming with the account manager; do not attach a dollar impact to a window (no reliable per-ASIN revenue attribution exists yet). **Limitation:** ASIN suppression-for-profitability events (Amazon de-ranks an ASIN despite inventory) are not detectable from inventory history; those still require AM input as `structural_events[]`.
3. **Brand-name typo clusters** (brain `brand_term_typos`): converting search terms within Levenshtein 1-2 of any canonical brand term, not already in variants, **clustered** by `(canonical_match, root_token)` so the AM gets one decision per cluster. Plural-only matches and competitor-brand collisions are filtered out before clustering (competitor prefixes come from `negation.competitor_brands`).

These are ADVISORY: surface them for AM confirmation in Phase 2; they are **not** auto-promoted to typed `structural_events[]` or `brand_terms.variants[]`. If the brain shows them empty/omitted on a first setup run (no `brand_terms` existed when the brain last fetched), refresh the brain after Phase 1a writes the draft `brand_terms` (`mixshift brand brain refresh <brand-slug>`).

**Delta mode:** refresh the brain, then patch the settlement curve into `context.yaml` (preserving comments + AM-edited fields):

```bash
mixshift brand brain refresh <brand-slug>
mixshift brand merge-delta <brand-slug>
```

`merge-delta` reads the brain's `capture_rate_calibration.daily_settlement_curve` (+ `stability_score`, `last_calibrated`) and patches ONLY that sub-block into context.yaml; AM-curated fields are never touched. Detected stockout/typo advisories surface through the brain and the renderer's "Detected Anomalies (Advisory)" section; AM confirmation is required before any promotion to typed fields. (The old `mixshift brand enrich` command was retired in v2.6.0 — the brain computes enrichment now.)

---

## Phase 2 — AM Intake (collect from account manager)

Walk the AM through `kickoff.md` Step 4. The full question list and rationale live there.

**Hard gate:** Phase 2 is not optional in fresh mode. After Phase 1 and the web/social scrub, synthesize the smallest sufficient numbered question set from unresolved AM decisions, data anomalies needing business context, and review gaps. Ask those questions immediately and wait for answers before finalizing Phase 3a.

**Draft exception:** If the operator explicitly asks for a preview before answering Phase 2, you may render a draft brand-context.md. Label it as draft / observational, include the file link, then continue directly into the numbered Phase 2 questions. Do not stop as if the brand setup is complete.

**Question construction rules:**
- Ask numbered questions, not passive "Tell AI" prompts.
- Include the data-derived hypothesis when useful, then ask the operator to confirm, correct, or mark unknown / not applicable.
- Prioritize required operating decisions first, then high-impact anomalies, then optional context that would improve downstream skill quality.
- Keep runtime-only uploads separate. Forecast, H-Bridge, monthly-report screenshots are runtime inputs, not Brand Context gaps unless the operator says they do not exist.
- If a question can be answered by the automated data review, answer it yourself and cite the finding in context rather than asking the operator.
- Before asking about stockouts, check the brain's `stockouts` (detected FBA OOS windows) + revenue + session patterns. If data shows an inventory trough but no detected OOS window, record an advisory note instead of asking the operator to confirm a stockout.
- Before asking whether a promo caused a spike, check revenue, units, ASP/price proxy, spend, conversion. If ASP held while units spiked, treat as deal placement or demand surge rather than discount unless price history proves markdown.
- Before asking the ACOS/TACOS target questions (`kickoff.md` Step 4), check
  Phase 0.4(b)'s PORT-02 read of seller `ACOSTarget` / `mws_items.TargetACOS`
  / `TargetTACOS`. If populated, read the actual value from the brain's
  seller block / SC catalog rows (PORT-02 only proves it is set) and present
  it for confirm-or-correct rather than asking cold.
- Before asking the objective-config question (`kickoff.md` Step 4), check
  Phase 0.4(c)'s PORT-01 portfolio-name parse. If it proposed an objective
  vocabulary, present it and ask the AM to confirm, correct, or extend it
  rather than asking cold.
- Before asking about agency changes or wind-down accounts (`kickoff.md`
  Step 2), check Phase 0.4(c)'s agency-prefix / parked-marker findings and
  lead with that hypothesis instead of an open question.

**DSP question:** ask "does this brand run Amazon DSP, and what is its advertiser id (or ids)?" along with the other Phase 2 questions. Never guess an id, never seed one from another brand, and never write one the user did not give you. Just note the answer for now: the declaration is written after Phase 3a and Phase 4 validation (see the `accounts[]` row in Phase 3a), so a half-built draft is never published. "Not sure" or "skip" means write nothing; the mx-amazon-dsp skill asks again the first time that advertiser's DSP work comes up.

**AMC question:** ask "does this brand use Amazon Marketing Cloud, and what is its AMC instance id (or ids)?" in the same breath as the DSP question. The same rules apply: never guess an id, never seed one from another brand, never write one the user did not give you, and just note the answer for now (it is written after validation, in Phase 4 Step 5). An instance id looks like `amcabc123xyz`; the user can find it with the mx-amazon-amc skill's discovery chain. "Not sure" or "skip" means write nothing; the mx-amazon-amc skill asks again before the first audience write (create, update or delete) on that instance; running a query needs no brand check.

**Critical execution rules** (model behavior, not AM-facing prose):
- If TACOS is primary metric, derive ACOS thresholds from posture and the historical SC vs. ad-attributed ratio.
- Combine catalog-derived brand terms (Phase 1) with AM-supplied variants (Phase 2) into a single `context.yaml::brand_terms` map. Don't keep two lists.
- If the AM doesn't supply a quarterly revenue target and `goals.report_quarterly_pacing` is false, set `goals.quarterly_revenue_target: null` and do not treat it as missing. If quarterly pacing is true, add a missing-context bucket item.
- If forecast/H-Bridge/dimension bridge artifacts exist outside the DB, record them as runtime inputs required, not static context gaps.
- Capture promotions and launches as `structural_events[]` entries with appropriate types — not as free prose.

### Phase 2 voice discipline (user-facing — apply when building intake)

The schema enums above are MECHANICAL STORAGE. User-facing prompts must be
plain English plus a one-line "why this matters" so the AM can answer
without learning the schema.

**Hard rules for elicitation forms:**
- **Translate enum values to plain English options.** `posture.stance:
  efficiency` → "What do you primarily optimize this brand for right now?"
  with options like "Grow as fast as possible / Hit a profit target /
  Hold position / Cut wasted spend" + an "Other (describe)" text field.
  Map the answer back to the enum server-side; never show the enum keys.
- **Always include a one-sentence "why this matters."** Without it, the
  AM doesn't know whether to answer carefully or skip. Example: "Anything
  happening structurally I should know about? *(Promos, launches,
  stockouts, migrations, viral moments — these explain unusual patterns
  in the data so I don't misread them.)*"
- **Never surface jargon from internal docs.** "Runtime artifacts at
  report time" is a legacy schema term. The AM-facing prompt is: "Do
  you currently provide reports (forecast, H-Bridge, monthly bridges) you'd
  like the monthly report to match? Or should I use a default template?"
- **Don't ask anything answerable from data.** If the brain enumerated the
  catalog item-groups, don't ask the AM to type them — show what was
  discovered and ask them to confirm/correct.
- **Prefer 2-3 small progressive screens over one giant form.** A 12-field
  modal feels like an interview. Group into: (1) primary metric +
  targets, (2) what's happening structurally, (3) buyer intent +
  competitive context.
- **Never use "slug" in user prose.** Use "brand", "brand ID", or the
  brand name itself.

**Specific phrasings — use the right column, never the left:**

| Schema field | DON'T ask (jargon) | DO ask (plain) |
|---|---|---|
| `management.primary_metric` | "Primary metric: ACOS / TACOS" | "Which metric do you manage this brand to? (ACoS = ad spend ÷ ad sales; TACoS = ad spend ÷ TOTAL sales — including organic)" |
| `management.acos_target_pct` | "ACOS target %" | "What ACoS target are you running toward?" |
| `posture.stance` | "Spend posture: scale / efficiency / defend / clear_bleed" | "What do you primarily optimize this brand for right now?" + plain-language options |
| `goals.report_quarterly_pacing` | "Quarterly pacing enabled?" | "Do you track quarterly revenue goals for this brand?" |
| Runtime inputs | "Runtime artifacts at report time" | "Do you currently provide reports (forecast, H-Bridge, monthly bridges) you'd like me to match?" |
| `structural_events[]` | "Structural events" | "Anything happening right now I should know about? Promos, stockouts, launches, brand migrations, viral moments, off-Amazon media programs, assortment rotations" |
| `negation.competitor_brands` | "Competitor brand list" | "Which brands are you most often compared to or compete with on Amazon?" When research or targeting data suggests names, list them with the source and ask which to keep. |
| Brand prose for `narrative.md` | "What public research says about the brand" | Show the suggested positioning and customer-language prose with its sources and ask: "Is this right, and may I keep it as your brand's description?" |
| `negation.protected_terms` | "Protected terms array" | "Are there words my negation skills should NEVER negate? (e.g. generic product nouns that are core to your category)" |

### Phase 2 sub-step — Reporting Style Intake (optional, high-leverage)

Ask the AM **once** during Phase 2:

> "Do you have an existing monthly performance report you've been delivering for this brand? If yes, share the most recent one (HTML, PDF, Word, or paste). I'll model future reports on its structure — section list, table styles, voice cadence, what you lead with, what you omit. If no, I'll use the canonical defaults; you can refine later."

**When a reference report is provided:**

1. Extract structural signals from the reference:
   - **`sections`** — ordered list of section identifiers (mapping the reference's sections to types in `shared/clients/_schema/reporting-style.schema.yaml::section_types`)
   - **`variants`** — which render variant the brand uses (e.g., `metrics_table: split` vs. `unified`; `forecast_presentation: anchor_cards_plus_table` vs. `inline_metric_row` vs. `forward_projection_table` vs. `none`; `item_group: table_only` vs. `table_plus_deep_dives`)
   - **`voice_notes`** — free-form steering signals captured from the reference's tone, hedging patterns, audience cues
   - **`emphasis`** — `primary_metric` (ACOS or TACOS), `feature_sub_brands[]` (sub-brands that always get a callout), `forecast_lead` tone, `brand_specific_framings[]`
   - **`omit`** — section types the reference explicitly does not include

2. Write `~/.mixshift/clients/<brand-slug>/reporting-style.yaml`. Schema: `shared/clients/_schema/reporting-style.schema.yaml`. Set `source.type: cold_start_inference`, `source.reference_artifact:` to the relative path of the uploaded reference (if you stored it under `~/.mixshift/clients/<brand-slug>/`).

3. Surface a short summary in the brand setup Bottom Line: "Reporting style captured from reference report: N sections, MoM/YoY style = <split|unified>, forecast presentation = <variant>, voice notes recorded." The AM can refine later by editing the file.

**When no reference is provided:**

1. Do NOT write `reporting-style.yaml`. The absence of the file is the signal — mx-monthly-report uses canonical defaults.
2. Note in the brand setup Bottom Line: "No reference report provided; monthly reports will use canonical defaults. To customize later, add `~/.mixshift/clients/<brand-slug>/reporting-style.yaml`."

**Why this is high-leverage:** For brands with established reporting conventions, this single intake step is what makes the first monthly run look like the AM's prior reports rather than a generic template. Without it, the AM has to manually point the skill at the prior report every month (the pre-2.5 pattern) or accept canonical defaults.

---

## Phase 3a — Finalize context.yaml + narrative.md + corpora/

Finalize `~/.mixshift/clients/<brand-slug>/`. **Mechanical truth goes in `context.yaml`; prose goes in `narrative.md`; lists go in `corpora/*.csv`. Never put SellerIDs, ACOS targets, or thresholds into prose** — they belong in YAML.

### context.yaml (mechanical Tier-3, schema-validated)

Populate every required and applicable optional section per the Zod schema (run `mixshift brand validate <brand-slug>` to see the schema-required fields). Mapping from Phase 0/1/2 collection to YAML sections:

| YAML section | Source phase | Notes |
|---|---|---|
| `accounts[]` | Phase 0 | One entry per SellerID. `account_type ∈ {SC, VC}`. `status ∈ {active, wind_down, inactive, retired}` (`retired`: a client the team no longer manages; when every account is retired, the `management` targets may be removed). `role ∈ {primary, legacy, secondary}`. |
| `accounts[].dsp_advertiser_id` / `dsp_advertiser_ids` | Phase 2 answer, written in Phase 4 Step 5 | Written ONLY by `mixshift context dsp-advertiser assign <advertiser_id> --brand <brand-slug> --json`, as in Phase 4 Step 5: a dry run, shown to the user, then `--commit --expect <plan_hash>` on their yes, one advertiser at a time. Always a quoted string of digits. Never edit these by hand and never drop them when finalizing; the command picks the account itself and refuses when another brand already declares the id (relay that, let the user decide). |
| `accounts[].amc_instance_id` / `amc_instance_ids` | Phase 2 answer, written in Phase 4 Step 5 | Written ONLY by `mixshift context amc-instance assign <instance_id> --brand <brand-slug> --json`, as in Phase 4 Step 5: a dry run, shown to the user, then `--commit --expect <plan_hash>` on their yes, one instance at a time. Always a quoted string of letters and digits. Never edit these by hand and never drop them when finalizing; the command picks the account itself and refuses when another brand already declares the instance (relay that, let the user decide). |
| `sources` | Phase 0 + Phase 1 verification | `ad_metrics` is always `campaignmetric`. `ops_revenue` is `vendor_sales_manufacturing_asin` (VC) or `business_reports_dpst_date` (SC). |
| `management` | Phase 2 | `primary_metric ∈ {ACOS, TACOS}`. `acos_target_pct` numeric (required unless every account has `status: retired`). `attribution_window_days` integer. |
| `thresholds.acos_target_by_asin` / `thresholds.acos_target_by_sku` | Phase 2, only when the user sets targets per product | Maps of ASIN (or SKU) to ACoS target, whole percents like `acos_target_pct` (`B0EXAMPLE1: 25`). The target-dependent skills judge each product against its own target here and every other product against `acos_target_pct`; `mixshift brand context resolve <brand-slug> --json` returns the map as `product_acos_targets`. Use these two key names. |
| `capture_rate_calibration` | Brain (`capture_rate_calibration`) confirmed Phase 2 | Required if `attribution_window_days > 1`. The `daily_settlement_curve` sub-block comes from the brain (the brain computes it from CS-06/07/08 + CS-28); Tier 3 confirms it. |
| `sub_brands[]` | Brain (`sub_brands` / `item_groups`) + Phase 2; VC cross from CS-09 | One entry per CustomBrand. List `item_groups`. The brain gives the flat distinct sets; CS-09 supplies the VC sub-brand × item-group cross + per-pair target ACOS. |
| `brand_terms` | Brain catalog (sub-brands) + Phase 2 variants | Per sub-brand: `canonical[]` and `variants[]`. |
| `bid_health` | Phase 2 | `scale_threshold_pct`, `pullback_threshold_pct`. |
| `posture` | Phase 2 | `stance ∈ {scale, efficiency, defend, clear_bleed}`. `multiplier ∈ [0.0, 1.0]`. |
| `goals` | Phase 2 | Use explicit `null` for absent targets — never omit the key. |
| `structural_events[]` | Phase 0 (+ brain `stockouts` advisories, AM-confirmed) | Type from the 12-value enum (see `_schema/context.schema.yaml`), incl. `off_amazon_media` (standing off-Amazon media condition, MMM attribution), `assortment_change` (expected catalog rotation), and `other` as the explicit escape. NEVER force a wrong type on what the user told you: use `other` plus a specific `kind` (lowercase snake_case slug; required with `other`). Optional `tags[]` for team idiom. Always include `interpretation`. Events publish to the org brand timeline automatically after context writes; an event with no `start` date syncs with an event_date_known:false marker. |
| `objective_calibration` | Phase 1 (CS-24, objectives you resolved) | Per-objective expected ACOS — used by health-check skills. Only fill it for objectives you actually resolved; record `coverage_spend_pct` alongside so a consumer can tell a thin calibration from a complete one. |
| `campaign_structure` | Phase 1 (CS-24 names) + brain shape | `naming_pattern` with `{Token}` placeholders. `objectives` token map — the vocabulary you match name **segments** against, not positions. Distinct objectives/groups/brands + `objective_tag_completeness_pct` come from the brain. |
| `paused_campaigns[]` | Brain (`paused_campaign_count`) + Phase 2 | The brain gives the paused count; capture specific campaign names from AM input when the names matter. |
| `negation` | Phase 2 (Phase 0.5 only suggests) | `protected_terms[]`, `lane_rules{}`, `asin_negation.pre_check_lifetime_orders_threshold`. |
| `reporting` | Phase 2 | `audience ∈ {executive, account_manager, analyst}`. `voice_lint[]` regexes. |
| `delivery` | Phase 2 + Phase 3 setup | Local reports dir, archive path. |
| `open_gaps[]` | Whatever you couldn't populate | Explicit list — do not silently omit. |

**Standardized gap text for label_completeness (CS-24):** CS-24 returns per-campaign dimensions (`CampaignName`, `CampaignType`, spend, sales, ACOS) and does **not** assign an objective — you do, per brand.

Resolve each campaign's objective from **membership of a delimited name segment** in this brand's declared objective vocabulary (`campaign_structure.objectives`). Match on segment membership, never on segment position — accounts routinely carry the same token at different positions across their own campaigns. A campaign whose segments match nothing in the vocabulary is **unresolved**, and that is a valid, reportable outcome.

**Do not substitute `CampaignType` for an objective.** Campaign type is the ad product (Sponsored Products / Brands / Display), which is a different axis from why the campaign exists, and it already has its own dimension elsewhere in the product. An SB campaign can be brand defense or conquest; the format does not say which. Filling an objective from it would count every SB and SD campaign as "resolved" and inflate `coverage_spend_pct`, turning the one number meant to keep this honest into a confident-looking wrong answer. The retired hardcoded classifier made exactly this mistake: its `awareness_sb` and `awareness_sd` buckets meant "format known, intent unknown."

**Not available to this skill today:** the account's own per-campaign `campaign.Objective` label. Prefetch carries no per-campaign objective map, and the brain supplies only aggregates (`distinct_objectives`, `objective_tag_completeness_pct`). Do **not** run ad hoc SQL to obtain it — that violates the Hard Rule above. Where an account does tag its campaigns, those values reach you as vocabulary via `campaign_structure.objectives`, so segment matching already benefits from them; `coverage_spend_pct` will simply understate true coverage on a well-tagged account, which is the safe direction.

Then compute `coverage_spend_pct` = share of T-30 spend you could assign, and write the gap whenever it falls below the floor. Do **not** substitute the brain's `objective_tag_completeness_pct` for it: that number is **count**-weighted, and this gap must be spend-weighted. Compute it from CS-24's own `t30_spend`.

`campaign_structure.label_completeness: objective resolved for <P>% of trailing-30-day spend (<N> of <M> active campaigns); <brand> naming convention not yet established — objective-level analysis limited until resolved`

Report the percentage by **spend**, not by campaign count: archived and paused campaigns inflate a count-based number while carrying no spend. Never invent an objective for an unresolved campaign, and never apply per-objective thresholds to one.

Use "objective-level analysis" (not "objective-level reporting") — the word "reporting" in gap text causes the renderer's bucket classifier to route this gap to `reporting_setup` instead of `operating_rules`, where it belongs.

Do not publish placeholder Phase 2 values as final context. If you use provisional, data-derived targets or event interpretations to frame questions, keep them clearly marked as unconfirmed in `open_gaps[]` until the operator confirms or corrects them.

### Brand Context page source contract

Every visible page section must map to a compact, targeted source so downstream skills do not ingest the full HTML. The renderer emits this map in `review.json::brand_context_source_map`.

| Brand Context page section | Primary source | Missing/runtime behavior |
|---|---|---|
| What I Know About This Brand | `brand-intelligence.yaml::hero_narrative` first, then `narrative.md ## Brand Identity` fallback | Missing hero becomes Brand Voice / Buyer Language gap. |
| Proof cards | `brand-intelligence.yaml::proof_points[]` + `sources{}` | Dynamic surfaces use `needs_capture`. |
| Research date, corrections, open research questions | `brand-intelligence.yaml::researched_at`, `correction` / `disagreement` on entries, `open_research_gaps[]` | No `researched_at` shows as "date not recorded". |
| Runtime Inputs Required | `goals.forecast_tracking`, known Monthly Report bridge contract, and runtime-tagged `open_gaps[]` | Forecast/bridge artifacts are manual runtime uploads, not incomplete Brand Brain. |
| Skill Readiness | Downstream `skill.manifest.yaml` files + `context.yaml` | Contract drift becomes manifest cleanup warning when safe defaults exist. |
| Account Snapshot / targets | `context.yaml::accounts`, `management`, `posture` | TACOS-primary pages lead with TACOS goal; ACOS target is proxy only. |
| Sub-brand / item groups / brand terms | `context.yaml::sub_brands`, `brand_terms`, `negation.competitor_brands`, `corpora/` | Ambiguous taxonomy becomes Product & ASIN Coverage gap; competitor/reference brands render separately from protected terms and misspellings. |
| Active Conditions / structural events | `context.yaml::active_watch`, `structural_events`, `narrative.md ## Current Quarter Context` | Unconfirmed events stay advisory/missing-context, not facts. |
| Attribution Backfill Calibration | `context.yaml::capture_rate_calibration` and `attribution_rule` | SC pages must distinguish SP 7d from SB/SD 14d when populated. |
| Missing Context Buckets | `open_gaps[]`, schema audit, brand intelligence gaps | Raw prompts stay in `review.json`; main page shows buckets. |

### narrative.md (prose-only Tier-3)

For interpretation that doesn't fit a typed field. Use these canonical H2 headings — the renderer (Phase 3b) injects each into a specific spot in `brand-context.html`:

- `## Brand Identity` or `## Brand Positioning` — who this brand is, positioning, customer language. **Drives the Brand Identity section** of the audit page.
- `## Customer Language Samples` or `## Buyer Language` — concise customer/review/forum/search-term phrases by lane and product job. Written once the AM confirms it. Required for a GREEN Brand Voice / Buyer Language bucket unless web/review/search evidence is genuinely unavailable.
- `## Current Quarter Context` — what's happening right now that AI should know. Drives the Active Conditions lead-in.
- `## Historical Notes` — management transitions, strategic pivots, brand migrations. Drives a footer-adjacent block.
- Other H2 headings render as a generic appendix.

**Forbidden in narrative.md:** SellerIDs, ACOS targets, thresholds, SQL, ASIN lists. Those belong in `context.yaml` or `corpora/`.

### corpora/*.csv

- `conq_asins.csv`: columns `asin, item_group, sub_brand, layer, sub_label`. Layer 1 = manually-targeted; Layer 2 = lifetime-converting auto.
- Other extracted lists (5-year history tables, monthly-actuals snapshots) go here, one CSV per logical list.

### brand-intelligence.yaml (source-backed wow layer)

Create this file for every fresh brand setup unless web access is unavailable or the AM explicitly skips public research. Required shape:
- `sources{}` with official site, Amazon storefront if present, review/app/social/press/competitor sources as applicable.
- `hero_narrative` for the human-facing "What I Know About This Brand" lead paragraph.
- `proof_points[]` with `title`, `status` (`strong|partial|identified_no_counts|needs_capture`), `summary`, `evidence[]`.
- `customer_language_corpus{}` with compact phrase clusters from public sources, official wording and quoted customer phrases in separate groups that name their `source`, or a clear `needs_capture` explanation. Never the account's own search terms.
- `ppc_implications[]` explaining how each brand fact changes PPC interpretation.
- `open_research_gaps[]` for dynamic or uncaptured surfaces.

Do not put SellerIDs, targets, thresholds, or SQL in this file. It holds public, source-backed research. The account's own reports, search terms and performance are not research. If an older file holds such entries, do not cite them as public research or customer language; offer to remove them the next time you update the file.

**Dates and corrections (all optional; a file without them stays valid):**

```yaml
researched_at: 2026-08-03          # last full pass over the public sources
hero_narrative: "..."
hero_checked_at: 2026-11-10        # hero_correction and hero_disagreement take the fields shown below
proof_points:
  - title: "Assembled in Ohio"
    status: strong                 # how well the public sources support the original claim
    summary: "Bottles are assembled in Ohio."
    evidence: ["Official site, About page"]
    checked_at: 2026-10-02         # the public source was looked at again after the full pass
    correction:                    # a person said the entry was wrong
      claim: "Bottles are assembled in Ohio."
      title: "Assembled in Ohio"   # only when the title was wrong too
      by: "Jordan, account manager"
      confirmed_by_brand: true     # only when the brand itself said so
      date: 2026-11-10
      why: "Production moved in the spring; the site is out of date."
      prior_claim: "Bottles are made in Oregon."
      prior_title: "Made in Oregon"
    disagreement:                  # a later check found something else
      found: "The site still says Oregon."
      source: "Official site, About page"
      date: 2026-12-01
      decision:                    # added when a person settles it
        outcome: "Keep the correction; the site is out of date."
        by: "Jordan, account manager"
        date: 2026-12-03
```

An item in `ppc_implications`, `customer_language_corpus` or `open_research_gaps` can be a plain string or a map with `text` plus the same optional fields.

**Corrections:** when a person says a research entry is wrong:

1. **Find every place the claim appears.** Search the whole research file (`hero_narrative`, titles, summaries, `ppc_implications`, `customer_language_corpus`, open gaps) and `narrative.md` for the same claim, by meaning and not only by wording. Show the person every hit with its proposed new text, and correct them together on their yes. If a value in `context.yaml` rests on the old claim, point it out and ask.
2. In the research file, each corrected entry gets its own `correction` block: who, when, why and the prior claim. `claim` is always required. When only the title was wrong, repeat the summary as `claim` and give `title` and `prior_title` but no `prior_claim`; the entry then keeps its status and its evidence. Set the entry's own text (`summary`, `title`, `text` or `hero_narrative`) to the corrected wording as well. In `narrative.md`, change the text itself.
3. `hero_correction.claim` is the whole corrected paragraph, not just the changed sentence, because the page prints it in place of `hero_narrative`.
4. Do not change `checked_at`: it records when a public source was looked at, and a correction is not that.
5. Use a name or role in `by`, never an email address. If the entry is corrected again, `prior_claim` keeps the claim research originally made.

Wherever an entry has a `correction`, its `claim` (and `title`, when given) is the wording to use.


**Competitive set:** summarize source-backed competitor/reference brand names in `brand-intelligence.yaml::proof_points[]`, with their sources. Copy a name into `context.yaml::negation.competitor_brands` only after the AM confirms it. If current ASIN targets provide the stronger competitive evidence, write the ASIN rows to `corpora/conq_asins.csv` and name that corpus as the source when you suggest the competitor in Phase 2. It is account data, so it does not go in the research file; if nobody has confirmed the name yet, list it in `context.yaml::open_gaps[]`.

---

## Phase 3b — Render brand-context.html (deterministic)

Run the renderer. It reads `context.yaml` + `narrative.md` + `brand-intelligence.yaml` + `corpora/*.csv` + the schema and audit-labels map, and writes the Brand Context HTML, a compact `headline.json`, the `review.json`, and the run sidecar — all in one call.

```bash
mixshift brand render-context <brand-slug> --date <YYYY-MM-DD>
```

**Outputs (renderer is the only writer):**
- `~/.mixshift/clients/<brand-slug>/brand-context.html` — human-reviewable Brand Context page
- `~/.mixshift/clients/<brand-slug>/brand-context.headline.json` — ~500-token model summary
- `~/.mixshift/clients/<brand-slug>/brand-context.review.json` — compact machine map of missing-context buckets, runtime inputs, and skill readiness
- `~/.mixshift/clients/<brand-slug>/runs/mx-brand-context/<date>/<run-id>.json` — sidecar
- Optional copy to `context.delivery.reports_local_dir` (warning-only if path unavailable)

**Verdict logic** (computed by renderer):
- `RED` — any required schema field missing OR validator fails
- `YELLOW` — required fields populated, but `open_gaps` non-empty or `last_updated > 30d`
- `GREEN` — all required + recommended fields populated, no open gaps, fresh
- `OBSERVATIONAL` — Phase 1 only (Phase 2 deferred)

After running the renderer, do not report to the user yet. Continue to Phase 4 validation first. The final response happens in Phase 5 unless unresolved Phase 2 questions require an AM handoff.

**Do NOT write or edit context.yaml mid-render.** The Phase 3a finalization is complete before Phase 3b begins. If you discover a missing field while composing the page, log it in `open_gaps[]`, finish the render, and surface it in Phase 5.

---

## Phase 4 — Validate before declaring complete

Validate the finalized context.yaml against the Zod schema:

```bash
mixshift brand validate <brand-slug> --json
```

If validation fails:
1. Read the JSON error output.
2. Fix the offending field(s) in `context.yaml`.
3. Re-run validation.
4. Re-render `brand-context.html` so the artifacts reflect the corrected state.

Do not hand off to downstream skills with a failing validator.

The manifest's `sql_ids` list is the SQL inventory contract. New SQL must be added to `shared/sql-library/catalog.yaml` and the relevant skill manifest before consumption; review changes by comparing that inventory with the prior committed manifest.

### Step 5 — publish, then declare the DSP advertiser and AMC instance (once validation passes)

1. Publish the finished context: `mixshift context push --brand <brand-slug>` (the same publish setup does anyway). The automatic publish after a write is throttled and may not have run yet, and `assign` refuses while `context.yaml` has unpublished changes, so do this first.
2. For each advertiser id the user gave in Phase 2 (none, if they said no or skip): run `mixshift context dsp-advertiser assign <advertiser_id> --brand <brand-slug> --json` (a dry run), show the user the lines it would change, and only on their yes run it again with `--commit --expect <plan_hash>` (the hash from the dry run you showed). One advertiser at a time. If it refuses, relay why and let the user decide.
3. For each AMC instance id the user gave in Phase 2 (none, if they said no or skip): the same, with `mixshift context amc-instance assign <instance_id> --brand <brand-slug> --json` (a dry run), the lines shown to the user, and `--commit --expect <plan_hash>` only on their yes. One instance at a time. If it refuses, relay why and let the user decide.

---

## Phase 5 — Final Bottom Line

After validation passes, read **only** `brand-context.headline.json` and `brand-context.review.json` (do not read the HTML).

If the run still has unresolved Phase 2 decisions, true context issues that require AM input, or a YELLOW/OBSERVATIONAL verdict caused by open gaps:
1. Emit a Draft Bottom Line: audit summary (`required_present`/`required_total`, `recommended_present`/`recommended_total`, stale count), true missing-context bucket count, runtime input count, and verdict.
2. Append a `file://` link to the draft `brand-context.html` for the operator's review.
3. Ask the numbered Phase 2 questions immediately in the same response.
4. Stop only to wait for the operator's answers. Do not present the brand setup as complete.

If the verdict is GREEN, or the only remaining items are runtime-only uploads / explicitly accepted nice-to-have gaps:
1. Read **only** `brand-context.headline.json` (do not read the HTML).
2. Emit a Bottom Line: audit summary (`required_present`/`required_total`, `recommended_present`/`recommended_total`, stale count), true missing-context bucket count, runtime input count, and verdict.
3. Append a `file://` link to `brand-context.html` for the operator's review.
4. Stop.

The sidecar is auto-emitted by the renderer in Phase 3b; no manual `sidecar write` invocation needed. Sidecar lands at `~/.mixshift/clients/<brand-slug>/runs/mx-brand-context/<data-date>/<run-id>.json`.

---

## Key Interpretation Rules (apply throughout)

- **Cross-reference everything against Phase 0.** An unusual Phase 1 pattern is either explained by Phase 0 context or is a genuine question for Phase 2. Never assume anomalies are random.
- **Airtime threshold for item groups:** <$5K/month → track in file, omit from reports. Surface only if materially changed.
- **ASIN-level TACOS is unreliable.** Account-level ACOS is the only clean management metric.
- **VC ops data path:** Always `vendor_sales_manufacturing_asin` (CS-03). Never use SC path for VC.
- **Management history matters.** If the account changed management or strategy mid-period, treat trend signals as unreliable until sufficient post-transition data accumulates.
- **Settlement application (VC accounts):** Use weighted formula for MTD ACOS; do not apply full improvement_pts uniformly. The weighting comes from the brain's `capture_rate_calibration` (settlement curve + improvement points).
- **FBM/FBA fulfillment-channel artifact (explain, don't alarm):** in the
  warehouse inventory tables, `FulfillmentChannel` values are the SP-API
  region (`AMAZON_NA` / `AMAZON_EU` / `AMAZON_FE`, plus an occasional
  `Amazon` or blank bucket that carries real FBA quantity) PLUS a `DEFAULT`
  bucket that means merchant-fulfilled (FBM/MFN): FBA quantity is empty for
  those rows by design, and MFN quantity lives in `mws_items` instead. The
  literal value `'AFN'` matches no rows; it is dead from the old MWS schema
  and will silently return an empty result if anything filters on it. If a
  query or a user's own filter comes back empty because it looked for
  `'AFN'`, or FBA quantity looks blank on `DEFAULT` rows, this is a known
  warehouse artifact, not missing or corrupted data. Explain it in those
  terms rather than flagging it as a data-quality gap.
- **Activations without inventory (explain, don't alarm):** a brand can show
  live advertising activity (impressions, clicks, spend) on an ASIN with no
  matching inventory rows for the same window. This is not data corruption
  or a broken join. Common causes include FBM listings (inventory tracked
  outside the FBA inventory tables), a stockout that hasn't rolled through
  the inventory snapshot yet, or a variant/child ASIN whose inventory rolls
  up under a different parent record. Treat a spend-without-inventory finding
  as a normal pattern to note (and cross-reference against Phase 0 stockout
  context per the interpretation rule above), not as evidence something is
  broken.

---

## Brand Setup Patterns (apply during synthesis)

- SC column naming conventions and validation
- Item group extraction from campaign names (approximate — validate manually)
- Multiple rows per day per keyword in granular tables (always aggregate to daily totals)
- Stockout interpretation rules
- High SP other-SKU rates as structurally expected
- Coined brand terms in auto search-term data
- TACOS-to-ACOS derivation from trailing 3-month ratios
- Ads % of Sales stability rules
- Campaign label vs product line code mismatches
- Phase 2 AMA as formal follow-up, not informal exploration

---

## Next Steps After Brand Setup

1. The operator reviews `brand-context.html` (link from the Bottom Line). Missing-context buckets show what still needs brand input; runtime-input cards show artifacts supplied manually when downstream skills run.
2. Sharing with your team happens automatically: the brand context publishes to your MixShift org store on every write (including this first setup), so teammates work from the same brand setup instead of rebuilding it, and the brand's structural events are recorded on the org brand timeline as declared stakes at the same time. A one-line notice confirms each share. `mixshift context push --brand <brand-slug>` remains available to publish on demand, and `mixshift timeline sync --brand <brand-slug> --dry-run` previews what will be recorded on the timeline.
3. After approval, downstream skills can run: Daily Health Check → Runaway Spend Check → Keyword Bid Health → Monthly Performance Report → others.

---

## Updating the research

Research has no schedule. Update it when one of these happens, and check only what the reason calls for:

- **First setup:** the full pass in Phase 0.5.
- **A person asks:** a full pass, or only the part they name.
- **A person corrects something:** record the correction on that entry. No new search is needed.
- **An open gap can be filled:** a page or source that was blocked or missing is now available.
- **A big change comes up in conversation** (a rebrand, an acquisition, a new product line): offer to check the entries it touches, and do it on a yes.

How to update:

1. Bring the shared copy up to date first (`mixshift context pull --brand <brand-slug>`), then read the existing file. Never start from a blank one.
2. Change only the entries you checked again, and set `checked_at` on each. Leave every other entry exactly as it is. Change `researched_at` only after a full pass.
3. **Never undo a person's correction.** Leave the corrected text and the `correction` block in place. If the public record says something else, record that in `disagreement` and show both sides; the person decides. **Their decision closes the disagreement:** record it in `disagreement.decision` (outcome, who, when), and do not raise the same finding again. If they side with the public record, put that wording in the `correction` too, in every place the claim appears. Only a different finding opens a new disagreement. If the public record now agrees with the correction, remove the `disagreement` and keep the correction.
4. Do not remove a claim quietly. Before you save, show the person what you changed or would remove: the old claim, the new one, and the source. Remove a claim only when they agree.
5. **Research suggests, a person confirms.** This covers prose, competitors, brand terms and guardrails alike. Show each suggestion with its source. It enters brand context only after a person says yes. Until then, whether or not anyone is there to ask, it stays in the research file as an `open_research_gaps[]` item that starts "Awaiting confirmation:". Remove that item once the person says yes or no.
6. If research and context disagree, context stays as it is. Mention the conflict and ask.
7. Render the page again (Phase 3b).
8. **Say whether the change reached the team.** Run `mixshift context push --brand <brand-slug>` and read its result for `research`. `pushed`, `created` (its first upload), `noop` (the team already had the same content) and `up-to-date` mean the team has it. With anything else, including an error, no permission to write, or no `research` line at all, tell the person that the change is on this computer only, and why. If it is a `conflict`, a teammate shared a different version: show both and ask which to keep. Then settle only that file: `mixshift context pull --brand <brand-slug> --doc research --force` takes the team's version, `mixshift context push --brand <brand-slug> --doc research --force` shares this one. Never use `--force` without `--doc` here: it would act on every file of the brand.

---

## Retiring or restoring a brand (on request only)

When the user asks to retire, archive, or stop showing a brand their team no longer works on (a client left, a duplicate, a brand replaced by another), or to bring one back, **confirm with the user first, because it applies to their whole team**: *"Retiring Acme Snacks marks it retired for your whole team: it stops showing as active in your team's shared brand context, and bulk syncs skip it for teammates on the current MixShift plugin. Nothing is deleted, reports still include it, and it can be restored any time. Go ahead?"* Only after a yes, run `mixshift brand retire <brand-slug>` (add `--reason client_left|duplicate|superseded|other` and `--note "<short note>"` when the user gave one) or `mixshift brand restore <brand-slug>`, then relay the command's output as it is: it says what changed and what did not, who the change was recorded as, whether the local copy can be deleted, and the exact undo. The printed output is what counts: if it says the brand was retired or restored, the change is recorded, even if the command then exits with an error code (a known Windows issue after the output is printed), so do not run it again. Never retire a brand on your own initiative (a dormant or deactivated brand is still the user's call), never from a scheduled run, and never delete local files for the user. When a command mentions a brand is retired, relay who retired it and when, never call it deleted, and offer `mixshift brand restore <brand-slug>` if the user still works on it.

---

## Earlier versions of the shared context (on request only)

Every publish of a brand's shared context keeps the version before it. When the user asks what changed, who changed it, or to get back values a push overwrote, read the history; these three commands change nothing:

- `mixshift context revisions --brand <brand-slug>` lists the versions newest first: revision number, when, who saved it and through which app. Add `--doc narrative` (or `brain`, `config`, `research`, `corpus/<file name>`) for a doc other than context.yaml, and `--before <n>` for older pages.
- `mixshift context diff --brand <brand-slug> --rev <n>` shows what changed from revision n to the current one (`--against local` compares with this computer's copy, `--against <m>` with another revision).
- `mixshift context pull --brand <brand-slug> --rev <n>` prints revision n; `--out <file>` saves it to a file instead. `diff` and `pull` take the same `--doc`.

These commands act on context.yaml unless you name another doc, so for any other doc add the same `--doc <key>` to every command below; without it an old context.yaml would be written over that file. To put an earlier version back, **confirm with the user first, because it changes the copy their whole team works from**. Then bring the local copy up to date (`mixshift context pull --brand <brand-slug>`), write the old revision over it (`mixshift context pull --brand <brand-slug> --rev <n> --out <path of the local copy> --force`; the command prints that path), show the user what publishing it would change (`mixshift context diff --brand <brand-slug> --rev <current revision> --against local`), and on a yes publish it with `mixshift context push --brand <brand-slug>`. It lands as a new revision; no revision is removed. To restore only some values, edit those values in the local copy by hand instead of writing the whole old file over it. If a command says revision history is not available on the MixShift service yet, say so and stop: nothing was changed.

---

## Emit Discoveries (`<date>.discoveries.json`)

After the primary deliverable is written, emit typed observations this run surfaced that may warrant context.yaml updates. Discoveries are PROPOSALS, not auto-applied edits. A separate review step promotes them into context.yaml.

Write to:
```
~/.mixshift/clients/<brand-slug>/runs/mx-brand-context/<data-date>/<date>.discoveries.json
```

Schema source of truth: `shared/clients/_schema/discoveries.schema.yaml`.

**Categories this skill emits when applicable** (omit a category entirely if no items; do not emit empty arrays):

- `campaign_label_anomalies`
- `stockout_candidates` (mirrored from the brain's `stockouts` for context-promotion review)
- `brand_term_typo_candidates` (mirrored from the brain's `brand_term_typos`)

If no discoveries surface this run, write a minimal file with `"discoveries": {}`. The presence of the file is itself the signal that the skill considered discoveries and emitted nothing.

---

*Version history: see [CHANGELOG.md](CHANGELOG.md). Skill version: 2.11.0*

## Telemetry (required)

At the START of this skill, run:

```bash
mixshift telemetry emit skill.invoked --skill mx-brand-context
# If natural-language trigger matched (NOT a /slash command), also run:
mixshift telemetry emit skill.trigger_phrase_matched --skill mx-brand-context --trigger-phrase "<the user's exact phrase>"
```

At the END of this skill, run:

```bash
mixshift telemetry emit skill.completed --skill mx-brand-context --outcome <ok|failed|deferred|skipped>
```

Outcomes: `ok` (skill ran cleanly), `failed` (CLI errored or prereq missing), `deferred` (paused waiting for user input that didn't come back), `skipped` (user opted out or prereq guard fired).
