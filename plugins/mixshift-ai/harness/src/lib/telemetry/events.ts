/**
 * Typed event definitions.
 *
 * Each event is an object with `event_name` (the discriminator) plus a
 * payload that varies per event type. We lift commonly-queried fields to
 * top level (skill_id, query_id, query_table, duration_ms, outcome, etc.)
 * for easier dashboarding; everything else lives in `payload`.
 *
 * Event names use dot-separated namespaces: `plugin.installed`, `auth.completed`,
 * `query.executed`, etc. New events: add to the union and document below.
 */

/**
 * `empty` (mx-ops#44): the operation ran without error but found no data,
 * e.g. a prefetch whose every query returned 0 rows. Kept distinct from `ok`
 * so a sweep can count zero-row runs instead of reading them as success.
 */
export type Outcome = 'ok' | 'failed' | 'timeout' | 'deferred' | 'skipped' | 'empty';

/**
 * Server-side representation. The client adds install_id, plugin_version,
 * etc. before insertion — those fields aren't part of the event factories.
 */
export interface TelemetryEventRecord {
  event_name: string;
  install_id: string;
  email?: string;
  /** Self-attested per-employee actor email. Distinct from `email`
   *  (which is the tenant's shared MySQL login). Populated on datahub
   *  flow events (auth.login_completed, query.*, etc.) and absent on
   *  events that pre-date a successful `mixshift auth login`. */
  person_label?: string;
  plugin_version: string;
  install_path: string;
  /** Which runtime/host is invoking the harness. See lib/telemetry/surface.ts.
   *  Values: cowork | claude_code | plugin_host_unknown | cli | cli_headless |
   *  chatgpt | claude_desktop | other. Evolves as new LLM hosts are added. */
  surface: string;
  os: string;
  node_version: string;
  /** Self-reported CLI/runtime UA string. The events table has always had a
   *  user_agent column; the client began populating it in the beta-richness
   *  pass (feedback #10). Absent on queue entries written before that. */
  user_agent?: string;
  ts: string; // ISO timestamp set client-side at queue time
  payload: Record<string, unknown>;
  // Lifted fields for queryability:
  skill_id?: string;
  duration_ms?: number;
  outcome?: Outcome;
  query_id?: string;
  query_table?: string;
  row_count?: number;
  error_class?: string;
  trigger_phrase?: string;
}

/**
 * What callers pass to `track(...)`. The client fills in the rest.
 */
export interface TrackInput {
  event_name: string;
  /** Free-form payload — anything not captured by the lifted fields below. */
  payload?: Record<string, unknown>;
  // Lifted optional fields:
  skill_id?: string;
  duration_ms?: number;
  outcome?: Outcome;
  query_id?: string;
  query_table?: string;
  row_count?: number;
  error_class?: string;
  trigger_phrase?: string;
  /** When the event mentions a user identity (email), set this for downstream linkage. */
  email?: string;
  /** Self-attested per-employee actor email (datahub flow). See
   *  TelemetryEventRecord.person_label for semantics. */
  person_label?: string;
}

// -----------------------------------------------------------------------
// Event-name catalog (for IDE autocomplete + lint)
// -----------------------------------------------------------------------

export const EventName = {
  // Lifecycle
  PluginInstalled: 'plugin.installed',
  PluginUpdated: 'plugin.updated',
  PluginCrashed: 'plugin.crashed',
  CliCommandRun: 'cli.command_run',
  // `mixshift cli remove-older` (mx-ops#274): one event per run, preview or apply.
  // COUNTS and version strings only (copies found, would move, moved, failed,
  // skipped, truncated, the versions involved). Never a path.
  CliRemoveOlder: 'cli.remove_older',

  // Onboarding
  WelcomeViewed: 'welcome.viewed',
  ConsentAcknowledged: 'consent.acknowledged',
  AuthStarted: 'auth.started',
  AuthCompleted: 'auth.completed',
  AuthFailed: 'auth.failed',
  AuthConnectionTested: 'auth.connection_tested',
  /** Token-based login (PKCE or device-code) against mx-legacy-auth. */
  AuthLoginCompleted: 'auth.login_completed',
  /** /auth/refresh returned a non-success status (401 = replay revocation,
   *  others = transient / unexpected). Emitted from getValidAccessToken. */
  AuthRefreshFailed: 'auth.refresh_failed',
  UserIdentified: 'user.identified',
  IpWhitelistRequested: 'ip_whitelist.requested',

  // Brand context
  BrandDiscovered: 'brand.discovered',
  BrandAdded: 'brand.added',
  // Sub-brand label discovery (mx-ops#6 P1; `mixshift brand discover
  // --seller-id`). Payload carries counts/rates/proposal only — never label
  // values or row contents.
  BrandSubbrandDiscovered: 'brand.subbrand_discovered',
  // Sub-brand promotion / demotion (mx-ops#6 P2; `mixshift brand promote` /
  // `mixshift brand demote`). Same privacy posture as BrandSubbrandDiscovered:
  // payload carries mode/status/counts only, never label values or row
  // contents.
  BrandSubbrandPromoted: 'brand.subbrand_promoted',
  BrandSubbrandDemoted: 'brand.subbrand_demoted',
  // Brand retire / restore (`mixshift brand retire|archive|restore`). One row
  // per invocation. payload: {brand_slug, action: retire|restore,
  // reason_code (retire only, else null), outcome: changed | unchanged |
  // unknown_brand | unsupported | refused | failed, changed?}. The lifted
  // `outcome` is the coarse ok/failed. Never the free-text note and never
  // who it was recorded as (the service's timeline event is the audit record).
  BrandLifecycleChanged: 'brand.lifecycle_changed',
  // Brand config editor (mixshift brand config <slug>)
  BrandConfigViewed: 'brand_config.viewed',
  BrandConfigEdited: 'brand_config.edited',
  // Brand Brain Tier-2 background discovery (lib/brain/fetch.ts +
  // `mixshift brand brain fetch`). Privacy: payloads carry slug, row
  // counts, duration, dispatch path; never seller row contents.
  BrainFetchStarted: 'brain.fetch_started',
  BrainFetchCompleted: 'brain.fetch_completed',
  BrainFetchFailed: 'brain.fetch_failed',
  BrainFetchSkipped: 'brain.fetch_skipped',

  // Skill + query
  SkillInvoked: 'skill.invoked',
  SkillCompleted: 'skill.completed',
  SkillTriggerPhraseMatched: 'skill.trigger_phrase_matched',
  QueryExecuted: 'query.executed',
  QueryFailed: 'query.failed',
  PrefetchStarted: 'skill.prefetch_started',
  PrefetchCompleted: 'skill.prefetch_completed',
  SidecarWritten: 'skill.sidecar_written',

  // OCL (Objective Level Configuration) — confirm-on-run flow
  SkillCalibrationConfirmed: 'skill.calibration_confirmed',
  SkillCalibrationEdited: 'skill.calibration_edited',
  SkillCalibrationReset: 'skill.calibration_reset',

  // Apply gate (dry-run today; flips to real writes when MCP/API lands)
  SkillApplyAttempted: 'skill.apply_attempted',
  SkillApplied: 'skill.applied',

  // Feedback
  FeedbackSubmitted: 'feedback.submitted',
  FeedbackDetectedImplicit: 'feedback.detected_implicit',
  TableAccessRequested: 'table_access.requested',

  // Help hub (`mixshift guide` + mx-help skill). No payload privacy concerns —
  // help.viewed carries only format + auth-ready + an uncatalogued-skill count.
  HelpViewed: 'help.viewed',

  // Skill demos (`mixshift demo` + each skill's `## Demo` section). Skill ids
  // and counts only, never account data. demo.requested fires for a skill
  // WITHOUT a demo too (available: false): that is the build-next signal.
  // payloads: listed {count}; requested {skill_id, available, steps_total};
  // finished {skill_id, steps_shown, steps_total}.
  DemoListed: 'demo.listed',
  DemoRequested: 'demo.requested',
  DemoFinished: 'demo.finished',

  // User-contributed skills (`mixshift share-skill` + mx-share-skill skill).
  // Privacy: skill.shared carries only the contributor-authored artifact's
  // METADATA (name, description, file count, byte size, sha). The full skill
  // bytes go to the dedicated skill_submissions table, never this event (which
  // fans out to Discord, where embed fields cap at 1024 chars).
  SkillShared: 'skill.shared',
  // The share paths that send nothing (mx-ops#105). Counts and classes only,
  // NEVER file names, skill names or bytes.
  // payloads: share_previewed {kind, file_count, skipped_count, skip_reasons,
  // total_bytes, truncated}; share_failed {error_kind, file_count,
  // skipped_count, skip_reasons}. error_kind: archive | not_found | empty |
  // invalid_kind | missing_base_skill | not_signed_in | send_failed | other.
  SkillSharePreviewed: 'skill.share_previewed',
  SkillShareFailed: 'skill.share_failed',

  // Amazon SP-API on-demand reports (lib/amazon/reports.ts + `mixshift amazon`).
  // Privacy: these capture report_type + duration + outcome only — NEVER the
  // document bytes (which can contain order/customer rows) and never the
  // amazonSellerId in a way that leaks customer identity beyond what auth.*
  // already links.
  AmazonMerchantsListed: 'amazon.merchants_listed',
  ReportStarted: 'report.started',
  ReportPolled: 'report.polled',
  ReportRetrieved: 'report.retrieved',
  ReportFailed: 'report.failed',
  // Emitted at most ONCE per `report run` when Amazon rate-limited one or more
  // status polls but the run kept going (backoff-and-retry) rather than failing.
  // Split out from report.failed so a throttle absorbed mid-poll is not counted
  // as a failed pull (a single slow pull used to log many report.failed rows,
  // which skewed the error-aggregate triage). payload: {report_type,
  // throttled_polls, via}. Internal diagnostic only — not in the Discord fanout.
  ReportPollThrottled: 'report.poll_throttled',

  // Same idea as ReportPollThrottled, but for the CREATE side: Amazon 429'd the
  // request that asks for the report, and the run backed off and asked again
  // rather than failing. Kept as its own name instead of reusing the poll event
  // because the two say different things to a sweep — a throttled poll means a
  // report exists and we are waiting on it, a throttled start means it does not
  // exist yet. payload: {report_type, throttled_starts, via}. Internal
  // diagnostic only — not in the Discord fanout.
  // No longer emitted: since D-391 (mx-ops#399) `report run` stops on the first
  // throttled start, which is recorded as report.failed with kind `throttled`.
  // The name stays so rows already recorded under it still read.
  ReportStartThrottled: 'report.start_throttled',

  // Service-credential setup (`mixshift auth service-setup`). Fired after
  // the service block is persisted so a fresh data dir's synthetic
  // plugin.installed event attributes to the svc: label instead of landing
  // as an anonymous install. payload: {label, verified, via}.
  AuthServiceSetupCompleted: 'auth.service_setup_completed',

  // Amazon SP-API Pricing batch endpoints (lib/amazon/pricing.ts +
  // `mixshift amazon pricing`). Privacy: capture operation + item counts +
  // duration + outcome — never the responses payload (which carries seller
  // pricing data).
  AmazonPricingStarted: 'amazon.pricing.started',
  AmazonPricingPolled: 'amazon.pricing.polled',
  AmazonPricingRetrieved: 'amazon.pricing.retrieved',
  AmazonPricingFailed: 'amazon.pricing.failed',

  // Generic SP-API call surface (lib/amazon/spapi-call.ts + `mixshift amazon
  // operations|call`). Privacy: capture operation id + duration + outcome
  // only — never the payload (it carries seller-level business data).
  AmazonSpApiOperationsListed: 'amazon.spapi.operations_listed',
  AmazonSpApiCalled: 'amazon.spapi.called',

  // Amazon Ads API call surface (lib/amazon/ads-call.ts + `mixshift ads`).
  // Same privacy rule: operation id + duration + outcome only — never the
  // payload (campaign/keyword/bid data is seller-level business data).
  AdsProfilesListed: 'ads.profiles_listed',
  AdsOperationsListed: 'ads.operations_listed',
  AdsCalled: 'ads.called',
  // `mixshift dsp readiness` (lib/ads/dsp-readiness.ts). Payload: ready flag,
  // per-level check counts, line item count, the stable ids of failed checks,
  // legacy_seller_id; on failure the kind. Never the advertiser or order id,
  // and never Amazon's payload.
  DspReadinessChecked: 'dsp.readiness_checked',
  // `mixshift dsp supply-preset` (lib/ads/dsp-supply.ts): the plan and its
  // dsp.delete_targets dry run, never the commit (that is ads.called).
  // Payload: preset, line item / skipped / target / batch counts,
  // legacy_seller_id; on failure kind + stage. Never an id from Amazon.
  DspSupplyPresetPlanned: 'dsp.supply_preset_planned',
  // The responsive creative map (lib/ads/dsp-creative-map.ts): `dsp
  // creative-map confirm|remove`, and the plugin_build record written after
  // `ads call dsp.create_ads --commit --for-order`. Payload: action, dry_run,
  // added/removed counts, reuse flag; on failure the kind. Never an order,
  // creative or advertiser id.
  DspCreativeMapChanged: 'dsp.creative_map_changed',
  // Ads proposals (lib/ads/proposals.ts + `mixshift ads proposals` and
  // `ads call --propose`). Payloads carry the proposal id, operation id,
  // items count and guard counts, never the change set, rationale or evidence.
  AdsProposalCreated: 'ads.proposal_created',
  AdsProposalApproved: 'ads.proposal_approved',
  AdsProposalRejected: 'ads.proposal_rejected',
  AdsProposalCommitted: 'ads.proposal_committed',
  AdsProposalFailed: 'ads.proposal_failed',

  // Walmart Connect call surface (lib/walmart/ads-call.ts + `mixshift walmart
  // ads`). Operation id + advertiser id + environment + outcome; never the
  // payload (campaign data is the advertiser's business data).
  WalmartAdsAdvertisersListed: 'walmart.ads.advertisers_listed',
  WalmartAdsOperationsListed: 'walmart.ads.operations_listed',
  WalmartAdsCalled: 'walmart.ads.called',

  // Walmart Marketplace (seller) reads (lib/walmart/marketplace-call.ts +
  // `mixshift walmart marketplace`). Operation id + seller id + environment +
  // outcome; never the payload (orders and inventory are the seller's data).
  WalmartMarketplaceSellersListed: 'walmart.marketplace.sellers_listed',
  WalmartMarketplaceOperationsListed: 'walmart.marketplace.operations_listed',
  WalmartMarketplaceCalled: 'walmart.marketplace.called',

  // Shelf data surface (lib/shelf/client.ts + `mixshift shelf`). Call kind,
  // country, whether a zip was given, surface/page, fresh, observed age,
  // outcome and duration; never the subject (an ASIN, a keyword or a seller
  // id is the user's own research) and never the answer.
  ShelfCatalogListed: 'shelf.catalog_listed',
  ShelfZipsListed: 'shelf.zips_listed',
  ShelfUsageRead: 'shelf.usage_read',
  ShelfCalled: 'shelf.called',
  // `mixshift shelf rank-history` (free read of the rank MixShift tracks for
  // the organization): country, view, whether a zip or an ASIN was given, the
  // range in days, how many points, days and ASINs came back, whether the
  // series was cut, outcome and duration; never the keyword, the zip, the
  // ASINs or the ranks.
  ShelfRankHistoryRead: 'shelf.rank_history_read',
  // `mixshift shelf tracking list|show` (the organization's rank tracking
  // sets): which read, how many sets (and how many run), whether the person may
  // change them, a set's keyword, ASIN, zip, view and page counts and its calls
  // a day, the projected monthly use and the allowance, outcome and duration;
  // never a set id, a note, a keyword, a zip or an ASIN.
  ShelfTrackingRead: 'shelf.tracking_read',
  // `mixshift shelf tracking create|add|remove|pause|resume|delete`: which
  // change, how many keywords and ASINs were asked for and how many were added
  // or removed, the set's counts and calls a day after it, the projected
  // monthly use and the allowance, outcome (with the failure kind) and
  // duration; never a set id, a note, a keyword, a zip or an ASIN.
  ShelfTrackingChanged: 'shelf.tracking_changed',
  // Emitted by the mx-amazon-shelf SKILL (not the harness) once per conclusion
  // it reaches for the user: payload.label from the closed list in its
  // SKILL.md (rank_found, promise_loss, price_undercut, ...). Label only: never
  // the ASIN, keyword, seller, price or zip. Which shelf jobs people run, and
  // what the shelf told them.
  ShelfInsight: 'shelf.insight',
  // The on-demand featured-offer check (`mixshift shelf featured-offer-check`):
  // one event per invocation with phase, ASIN/flagged/shelf-call counts, the
  // reason counts at the end, outcome; never an ASIN, a seller or a price.
  ShelfFeaturedOfferCheck: 'shelf.featured_offer_check',

  // Labels surface (lib/labels/client.ts, write-client.ts + `mixshift labels`). One
  // event per call: kind (state, fields, get, search, drift, changes; and for the
  // write commands preview, commit, undo, sets, set, cancel, field_name), the account
  // the call was for, entity, how many rows, pages and ids, the service state,
  // outcome and duration. A write adds the change set id (MixShift's own id), whether
  // it was committed or a dry run, and counts (applied, unchanged, stale, refused).
  // A failed call adds the service's reason token (for example cursor_invalid) and,
  // for a refused cursor only, the service's fixed sentence (mx-ops#604).
  // Never a label value, a filter value, an item or campaign id, the approval hash,
  // a cursor or the answer.
  LabelsCalled: 'labels.called',

  // MixShift Intelligence service consumption (lib/intelligence/ +
  // `mixshift intelligence`). Privacy: capture insight id + run id + duration
  // + outcome + cache hit/miss + limitation COUNT only — never the insight
  // envelope itself (customer performance numbers, not telemetry).
  // run_retrieved for a forecasting-service answer (FCT-*) adds service, kind,
  // forecast_state / available / verdict, reason, metric, month, scope_id,
  // vintage, vintage_age_days, ytd_runs_past_report_month, source (baseline:
  // 'computed' when the service fitted it because nothing was published) and served: bounded
  // labels, ids and booleans (lib/intelligence/forecast-answer.ts), never a
  // forecast figure and never the service's free text.
  IntelligenceCatalogListed: 'intelligence.catalog_listed',
  IntelligenceRunStarted: 'intelligence.run_started',
  IntelligenceRunPolled: 'intelligence.run_polled',
  IntelligenceRunRetrieved: 'intelligence.run_retrieved',
  IntelligenceRunFailed: 'intelligence.run_failed',

  // AMC app reports (`mixshift amc ...`, lib/amc-reports/client.ts; mx-ops#618 P3):
  // the AMC app's tested report templates run through the gateway. Payload:
  // report_id (a template code such as R8), run_id, status, window type, counts
  // (reports, advertisers, kpis, sections, rows, bytes), failure_kind, code,
  // http_status, request_outcome. Never an advertiser id or name, a KPI value,
  // a table row or the CSV (the brand's figures, not telemetry).
  AmcReportsListed: 'amc_reports.catalog_listed',
  AmcReportRunStarted: 'amc_reports.run_started',
  AmcReportRunRead: 'amc_reports.run_read',
  AmcReportCsvSaved: 'amc_reports.csv_saved',
  AmcReportFailed: 'amc_reports.failed',

  // Forecast budgets (`mixshift forecast budget`, lib/forecast/budget.ts): a
  // person's own monthly sponsored-ads budget written to the gateway's forecast
  // state. Payload: scope_id, op, months / written / unchanged / not_set COUNTS,
  // failure_kind. Never an amount and never the note (the brand's figures).
  ForecastBudgetShown: 'forecast.budget_shown',
  ForecastBudgetSet: 'forecast.budget_set',
  ForecastBudgetCleared: 'forecast.budget_cleared',
  ForecastBudgetFailed: 'forecast.budget_failed',

  // Forecast settings (`mixshift forecast settings`, lib/forecast/settings.ts):
  // the account settings a computed forecast stands on (the DSP switch, missing
  // ad spend as zero). Payload: scope_id, op, the setting NAMES changed, failure_kind.
  ForecastSettingsShown: 'forecast.settings_shown',
  ForecastSettingsSet: 'forecast.settings_set',
  ForecastSettingsFailed: 'forecast.settings_failed',

  // Forecast sub-brands (`mixshift forecast sub-brand`, lib/forecast/sub-brand.ts):
  // a brand inside an account, defined by labels, that a forecast reads on its own
  // (mx-ops#134). Payload: scope_id, seller, kind, item_values / campaign_values
  // COUNTS, created / deleted counts, failure_kind. Never the name or the labels.
  ForecastSubBrandListed: 'forecast.sub_brand_listed',
  ForecastSubBrandDefined: 'forecast.sub_brand_defined',
  ForecastSubBrandRemoved: 'forecast.sub_brand_removed',
  ForecastSubBrandFailed: 'forecast.sub_brand_failed',

  // Report Max forecast (`mixshift report extract` on a FCT-TRACK-01 answer;
  // lib/report-contract/forecast-telemetry.ts). forecast_extracted: once per
  // extraction, payload {state, reason?, metric, month, scope_id?, vintage?,
  // figures, derived, claims, sections, client_safe (COUNTS), unplaced_claims?
  // (count of claim ids this version could not place, kept internal only; only
  // when > 0), check_findings? (count, only when --check ran), expect_month
  // (bool)}. forecast_failed
  // (error_class forecast_month_mismatch | unrecognised_figures |
  // check_findings | not_a_forecast_answer | extract_error): the forecast was
  // withheld for a defect or the forecast path errored; same identifying
  // fields plus check rule ids (max 20) or up to 10 of the contract's own
  // figure ids it could not place (contract-drift evidence). A stale or
  // not-provided forecast is NOT a failure. Privacy: never a figure value,
  // label, claim or section text, nor the service's free text.
  ReportForecastExtracted: 'report.forecast_extracted',
  ReportForecastFailed: 'report.forecast_failed',

  // Skill run ledger sync (`mixshift report ledger pull|push|status`,
  // lib/run-ledger/; mx-ops#202). One row per invocation. Payload: action,
  // state (the named outcome the skill acts on), files_changed, local_files,
  // failure_kind. Never a brand slug, file path, file content or URL.
  ReportLedgerSynced: 'report.ledger_synced',

  // Org-shared brand context sync (lib/context-sync/ + `mixshift context`).
  // Privacy: payloads carry brand slugs, per-action doc counts, force flag,
  // duration + outcome — never doc content or file paths.
  ContextPullCompleted: 'context_sync.pull_completed',
  ContextPushCompleted: 'context_sync.push_completed',
  ContextSyncCompleted: 'context_sync.sync_completed',
  ContextMigrateCompleted: 'context_sync.migrate_completed',
  // `mixshift context dsp-advertiser show|assign` (mx-ops#205). Payload: state
  // or result, and counts only. Never the advertiser id or a brand slug.
  ContextDspAdvertiserShown: 'context_sync.dsp_advertiser_shown',
  ContextDspAdvertiserAssigned: 'context_sync.dsp_advertiser_assigned',
  // `mixshift context amc-instance show|assign|unassign` (D-193). Payload: state
  // or result, and counts only. Never the instance id or a brand slug.
  ContextAmcInstanceShown: 'context_sync.amc_instance_shown',
  ContextAmcInstanceAssigned: 'context_sync.amc_instance_assigned',
  // `mixshift context propose` (mx-ops#18). Payload: result or refusal reason,
  // op counts by kind, the source kind (session | meeting | user), whether a
  // skill proposed it, and a decline reason code. Never the brand, a path, a
  // value or any text.
  ContextProposalPreviewed: 'context_sync.proposal_previewed',
  ContextProposalCommitted: 'context_sync.proposal_committed',
  ContextProposalDeclined: 'context_sync.proposal_declined',
  // `mixshift context revisions`, `context pull --rev`, `context diff` (mx-ops#651;
  // read-only revision history). Payload: doc type, counts, whether the output
  // went to a file, and a failure kind. Never the brand, a path, an actor or content.
  ContextRevisionsListed: 'context_sync.revisions_listed',
  ContextRevisionPulled: 'context_sync.revision_pulled',
  ContextRevisionDiffed: 'context_sync.revision_diffed',
  // One row per autosync invocation, tagged payload.trigger: the implicit
  // resolveBrandFields preflight emits for attempts that clear the guards
  // ('preflight'; throttled/early-skip stays silent so the per-skill-step
  // hook can't flood the table), and `mixshift context autosync` emits its
  // own single 'manual' row covering every outcome.
  ContextAutosyncCompleted: 'context_sync.autosync_completed',

  // Brand timeline (lib/timeline/ + `mixshift timeline`). Privacy: payloads
  // carry filters, counts, kinds + duration/outcome — never event contents
  // (timeline events are the customer's business record, not telemetry).
  TimelineListed: 'timeline.listed',
  // portfolio snapshot: counts, phase and duration only; never account names,
  // numbers or report contents (the customer's business data).
  PortfolioSnapshot: 'portfolio.snapshot',
  TimelineEventAdded: 'timeline.event_added',
  TimelineEventCorroborated: 'timeline.event_corroborated',
  TimelineStakesSynced: 'timeline.stakes_synced',

  // Chat-surface signals (fired from SKILL.md by Claude, not the harness)
  WarmStartServed: 'warm_start.served',

  // Proactive update notice (SessionStart hook stage 2, hooks/session-start.mjs
  // + lib/update-notice-state.ts + `mixshift whatsnew --dismiss`). Privacy:
  // payloads carry only version strings (from/to/latest) + a `kind`
  // discriminator + `source` — never anything else. banner_shown is emitted
  // by the standalone hook script itself (best-effort, its own tiny
  // queue-append — see the hook's telemetry section), NOT through this
  // client, so it can fire without importing harness/dist. dismissed is
  // emitted normally through track() from `mixshift whatsnew --dismiss`.
  UpdateBannerShown: 'update.banner_shown',
  UpdateDismissed: 'update.dismissed',

  // Telemetry self-report (lib/telemetry/client.ts + index.ts maybeFlush): the
  // flush set events aside in deadletter.jsonl because the server refused them.
  // Privacy: payload carries only a count, the HTTP statuses and the refused
  // events' event_name values, never their contents.
  TelemetryEventsSetAside: 'telemetry.events_set_aside',

  // Guided catch-up actions (P2, lib/update-actions.ts + lib/update-actions-
  // state.ts + `mixshift update-actions` + the mx-update skill). Privacy:
  // payloads carry only action ids (stable slugs from releases/actions.yaml,
  // not user data), version strings, counts, and a status/source
  // discriminator — never title/teach content or anything skill-specific.
  // The `record` subcommand fires UpdateActionApplied itself (not the
  // model), so the ledger and the telemetry can never drift apart.
  UpdateActionsListed: 'update_actions.listed',
  UpdateActionApplied: 'update_actions.action_applied',

  // Scheduled/unattended-run preflight (`mixshift task preflight`). Answers
  // "can this run do MixShift work" for a fresh Cowork sandbox before the
  // task's real work starts. Privacy: payload carries discovered_via (an
  // enum) and candidate/brand/pulled/warning COUNTS only — never a brand
  // slug and never a filesystem path (candidate paths and data_dir are
  // print-only, in the command's stdout, not in telemetry). Brand retire adds
  // brand_lifecycle (one state per --brand, in order: active | retired |
  // unknown; still no slug) + brands_retired, only when --brand was given.
  TaskPreflightCompleted: 'task.preflight_completed',
} as const;

export type EventNameValue = (typeof EventName)[keyof typeof EventName];
