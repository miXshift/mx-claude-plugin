/**
 * mixshift — internal CLI for the mixshift-ai plugin.
 *
 * Not user-facing. Claude invokes this via the Bash tool during skill
 * execution. End users interact through slash commands and natural language.
 *
 * ──────────────────────────────────────────────────────────────────────
 * Exit / telemetry-flush contract (read before adding a new command!)
 * ──────────────────────────────────────────────────────────────────────
 *
 *   Command action handlers MUST NOT call `process.exit(N)` directly.
 *
 *   To signal a non-zero exit, set `process.exitCode = N` and `return`.
 *   To signal success, just `return` (exitCode defaults to 0).
 *
 *   This file owns the exit. It wraps `parseAsync` in a try/catch/finally
 *   so that:
 *     1. The `finally` block awaits `maybeFlush()` — draining any
 *        telemetry events queued during the command's execution.
 *     2. After the flush, the process ends by letting the event loop drain
 *        with `process.exitCode` set, NOT by calling `process.exit()`
 *        straight away. On Windows with Node 24, `process.exit()` right
 *        after a `fetch` (the flush is one) aborts the process on a libuv
 *        assertion (`!(handle->flags & UV_HANDLE_CLOSING)`, src/win/async.c)
 *        and the shell sees exit 127 / 0xC0000409 on a command that worked.
 *        An unref'd backstop timer still calls `process.exit()` if something
 *        left open would keep the process alive. The abort only happens in the
 *        ~50 ms after a fetch completes (measured 2026-10-09), so the backstop
 *        is safe unless work abandoned on a deadline happens to finish a fetch
 *        just before it fires: rare, and no fixed delay avoids it. See
 *        EXIT_BACKSTOP_MS.
 *
 *   Why this matters: every `track()` call only appends to a local
 *   JSONL queue. The HTTP POST to Supabase happens in `maybeFlush()`.
 *   For a one-shot user (e.g. `mixshift welcome` invoked once from the
 *   Cowork first-run flow and never again), there's no "next CLI
 *   invocation" to drain the queue — so we MUST flush before exit, or
 *   the events are lost. A command that calls `process.exit(N)` directly
 *   bypasses this drain.
 *
 *   Helpers that previously called `process.exit()` (`emitError` in
 *   data.ts/profile.ts, `notYetImplemented` in lib/stub.ts) now set
 *   `process.exitCode` and return `void`. Callers naturally fall through
 *   to the end of the action handler.
 */

// Load `.env.local` FIRST — before any module reads process.env (mainly
// loadPluginDefaults which checks for MIXSHIFT_TELEMETRY_ENDPOINT and
// MIXSHIFT_TELEMETRY_APIKEY overrides).
// Best-effort: missing or unreadable file is a silent no-op, the CLI
// continues with whatever the shell already set.
import { loadDotenvIfPresent } from './lib/env/load-dotenv.js';
await loadDotenvIfPresent();

// Honor the sandbox egress proxy (Cowork / Claude Code set
// https_proxy=http://localhost:3128). Node's global fetch ignores those by
// default, so without this every fetch in a sandbox attempts a direct
// connection and fails with a murky "fetch failed". No-op outside a
// proxied environment. Must run before any fetch CALL — command actions
// (where fetch happens) run later, during parseAsync. See lib/net/proxy.ts.
import { installProxyDispatcherIfConfigured } from './lib/net/proxy.js';
installProxyDispatcherIfConfigured();

import { Command } from 'commander';
import { getPluginVersion } from './lib/plugin-version.js';
import { registerProfileCommands } from './commands/profile.js';
import { registerBrandCommands } from './commands/brand.js';
import { registerAuthCommands } from './commands/auth.js';
import { registerValidateCommand } from './commands/validate.js';
import { registerPrefetchCommand } from './commands/prefetch.js';
import { registerRenderCommand } from './commands/render.js';
import { registerSidecarCommands } from './commands/sidecar.js';
import { registerUiCommand } from './commands/ui.js';
import { registerDataCommands } from './commands/data.js';
import { registerFeedbackCommand } from './commands/feedback.js';
import { registerWelcomeCommand } from './commands/welcome.js';
import { registerVersionCommand } from './commands/version.js';
import { registerCliLocateCommand } from './commands/cli-locate.js';
import { registerCliRemoveOlderCommand } from './commands/cli-remove-older.js';
import { registerWhatsnewCommand } from './commands/whatsnew.js';
import { registerUpdateActionsCommand } from './commands/update-actions.js';
import { registerTelemetryCommands } from './commands/telemetry.js';
import { registerSkillCommands } from './commands/skill.js';
import { registerAmazonCommands } from './commands/amazon.js';
import { registerAdsCommands } from './commands/ads.js';
import { registerDspCommands } from './commands/dsp.js';
import { registerWalmartCommands } from './commands/walmart.js';
import { registerShelfCommands } from './commands/shelf.js';
import { registerLabelsCommands } from './commands/labels.js';
import { registerLabelsWriteCommands } from './commands/labels-write.js';
import { registerIntelligenceCommands } from './commands/intelligence.js';
import { registerForecastCommands } from './commands/forecast.js';
import { registerAmcCommands } from './commands/amc.js';
import { registerReportCommands } from './commands/report.js';
import { registerDoctorCommand } from './commands/doctor.js';
import { registerHelpCommand } from './commands/help.js';
import { registerDemoCommand } from './commands/demo.js';
import { registerShareSkillCommand } from './commands/share-skill.js';
import { registerContextCommands } from './commands/context.js';
import { registerTimelineCommands } from './commands/timeline.js';
import { registerPortfolioCommands } from './commands/portfolio.js';
import { registerTaskCommands } from './commands/task.js';
import { applyExitOverride, handleTopLevelError } from './lib/cli/top-level-error.js';
// The invocation's own data dir (mx-ops#99): see lib/telemetry/effective-data-dir.ts.
import {
  dataDirFromArgv,
  getEffectiveDataDir,
  resolvesOwnDataDir,
} from './lib/telemetry/effective-data-dir.js';
import {
  hasAcknowledgedConsent,
  markConsentAcknowledged,
  maybeFlush,
  track,
  readInstallId,
  EventName,
} from './lib/telemetry/index.js';
import { loadProfile } from './lib/profile/load.js';
import { saveProfile } from './lib/profile/save.js';
import { redactArgs } from './lib/telemetry/redact.js';
import { decidePluginUpdated } from './lib/telemetry/plugin-updated.js';
import { commandNames } from './lib/telemetry/command-names.js';

const program = new Command();

program
  .name('mixshift')
  .description(
    'Internal harness for the mixshift-ai plugin.\n' +
      'Invoked by Claude during skill execution. Not user-facing.',
  )
  .version(getPluginVersion())
  .option('--json', 'emit machine-readable JSON to stdout', false)
  .option('--verbose', 'verbose logging to stderr', false)
  .option(
    '--data-dir <path>',
    'override MIXSHIFT_DATA_DIR (default: ~/.mixshift)',
  )
  .option(
    '--surface <surface>',
    'force surface detection: claude_code | cowork | cli | cli_headless',
  );

// Register all command groups. Each module is responsible for its own
// subcommands and option parsing — cli.ts stays a registry.
registerProfileCommands(program);
registerAuthCommands(program);
registerBrandCommands(program);
registerValidateCommand(program);
registerPrefetchCommand(program);
registerRenderCommand(program);
registerSidecarCommands(program);
registerUiCommand(program);
registerDataCommands(program);
registerFeedbackCommand(program);
registerWelcomeCommand(program);
registerVersionCommand(program);
registerCliLocateCommand(program);
registerCliRemoveOlderCommand(program);
registerWhatsnewCommand(program);
registerUpdateActionsCommand(program);
registerTelemetryCommands(program);
registerSkillCommands(program);
registerAmazonCommands(program);
registerAdsCommands(program);
registerDspCommands(program);
registerWalmartCommands(program);
registerShelfCommands(program);
registerLabelsCommands(program);
registerLabelsWriteCommands(program);
registerIntelligenceCommands(program);
registerForecastCommands(program);
registerAmcCommands(program);
registerReportCommands(program);
registerDoctorCommand(program);
registerHelpCommand(program);
registerDemoCommand(program);
registerShareSkillCommand(program);
registerContextCommands(program);
registerTimelineCommands(program);
registerPortfolioCommands(program);
registerTaskCommands(program);

// Without an override, commander's own usage errors (unknown option, missing
// required option) and its help/version output call process.exit() directly,
// skipping the catch below: no telemetry, no --json envelope, no flush. With
// it they throw a CommanderError into that catch like any other failure.
// Applied after registration so every subcommand gets it.
applyExitOverride(program);

// First-run cross-cutting telemetry chore: show the consent notice once
// per install. Idempotent on subsequent runs. Skipped silently when
// telemetry is configured-off or the user has opted out, and skipped for
// the `telemetry` subcommand itself (so `mixshift telemetry status`
// doesn't print the notice while you're trying to inspect state).
//
// We no longer drain the queue here — the `finally` block at the bottom
// of this file flushes whatever's in the queue (including events emitted
// during this very invocation) before the process exits. One round trip
// instead of two, and it covers retries from prior failed flushes too.
//
// All three steps (the notice, the lifecycle events, the exit flush) use the
// invocation's own data dir, not the default one (mx-ops#99): the root
// `--data-dir` read from argv here, because commander has not parsed it yet.
// A command that finds its dir itself (`task preflight`, which scans a fresh
// Cowork sandbox for the granted anchor folder) gets the notice and the
// lifecycle events AFTER it runs, in the dir it hands back. Run first, they
// would mint a new anonymous install, with its plugin.installed, in the
// throwaway sandbox home on every scheduled run, and send events from there
// even when the anchor has opted out.
const isTelemetryCommand = process.argv[2] === 'telemetry';
const argvDataDir = dataDirFromArgv(process.argv);
const lifecycleAfterCommand = resolvesOwnDataDir(process.argv);
if (!isTelemetryCommand && !lifecycleAfterCommand) {
  await showFirstRunNoticeIfNeeded(argvDataDir);
  await trackLifecycleEvents(argvDataDir);
}

/** The data dir this invocation's telemetry belongs to, once the command has run. */
function invocationDataDir(): string | undefined {
  return getEffectiveDataDir() ?? argvDataDir;
}

/**
 * Fire harness-side lifecycle events: plugin.installed (first run on this
 * machine), plugin.updated (version differs from last observation),
 * cli.command_run (every invocation). Best-effort — wrapped in a single
 * try/catch and silenced on failure, so a busted telemetry path can't
 * break the CLI.
 *
 * Skipped for the `telemetry` subcommand itself (consistent with the
 * consent-notice gating above — `mixshift telemetry status` shouldn't
 * pollute its own diagnostic output).
 *
 * `dataDir` is the invocation's data dir (mx-ops#99); undefined means the
 * default (MIXSHIFT_DATA_DIR, else ~/.mixshift).
 */
async function trackLifecycleEvents(dataDir: string | undefined): Promise<void> {
  try {
    // plugin.installed firing is now handled inside track() itself —
    // any first track() call where install_id was just created
    // enqueues a synthetic plugin.installed alongside the triggering
    // event. That decouples plugin.installed from "which command ran
    // first" (previously a SKILL.md emit would create install_id and
    // suppress this event for the subsequent `welcome` invocation).
    //
    // We just need plugin.updated + cli.command_run from this fn.
    const existingId = await readInstallId(dataDir);
    const isFirstRun = !existingId;
    const currentVersion = getPluginVersion();

    // plugin.updated — fires only when the running version is strictly
    // newer than the last version we recorded for this machine, and the
    // marker only ever moves forward (mx-ops#186: co-installed copies
    // used to flip the marker and emit on every alternation). Skipped on
    // first run (the synthetic plugin.installed covers that). For installs
    // that pre-date the last_plugin_version field, we capture the version
    // silently on first observation. See lib/telemetry/plugin-updated.ts.
    if (!isFirstRun) {
      const { profile, source } = await loadProfile(dataDir);
      const lastVersion = profile.telemetry?.last_plugin_version;
      const decision = decidePluginUpdated(lastVersion, currentVersion);

      if (decision.emit && lastVersion) {
        await track({
          event_name: EventName.PluginUpdated,
          payload: { from: lastVersion, to: currentVersion },
        }, dataDir);
      }

      if (decision.nextMarker !== null) {
        const next = source === 'file' ? { ...profile } : profile;
        next.telemetry = {
          ...(next.telemetry ?? { opted_out: false }),
          last_plugin_version: decision.nextMarker,
        };
        await saveProfile(next, dataDir);
      }
    }

    // cli.command_run — every invocation. During beta we capture the FULL
    // argument vector (feedback #10) so reviews can see WHAT users actually
    // run, not just the command name. argv can contain secrets (a
    // `auth service-setup` code, a --client-secret, a token), so it is passed
    // through redactArgs() first: business args (SQL, ids, table names, brand
    // slugs) are preserved; credential material becomes <redacted>. The beta
    // disclosure in docs/privacy.md is updated to match this breadth.
    //
    // This is the FIRST track() call in any harness invocation that
    // matters for plugin.installed semantics — if install_id was
    // freshly created (i.e. this IS the first run), the synthetic
    // plugin.installed will be enqueued just before this cli.command_run.
    await track({
      event_name: EventName.CliCommandRun,
      payload: {
        // Names only (lib/telemetry/command-names.ts): these two skip the
        // redactor, so a token that is not a registered command, subcommand,
        // alias or bare flag (a path, a set id, a keyword) is '(other)'. An
        // alias (`data tables`) counts under the command it runs
        // (`list-tables`), so usage sweeps see one bucket. Leading root
        // options (`--json`, `--verbose`, `--data-dir <path>`,
        // `--surface <surface>`) are skipped first, so `--json data query`
        // records `data` / `query`, not `--json` (mx-ops#25).
        ...commandNames(program, process.argv.slice(2)),
        args: redactArgs(process.argv.slice(2)),
      },
    }, dataDir);
  } catch {
    // Telemetry can never break the CLI.
  }
}

/** `dataDir`: the invocation's data dir, as for trackLifecycleEvents. */
async function showFirstRunNoticeIfNeeded(dataDir: string | undefined): Promise<void> {
  try {
    const acknowledged = await hasAcknowledgedConsent(dataDir);
    if (acknowledged) return;

    const { isTelemetryEnabled } = await import('./lib/telemetry/consent.js');
    if (!(await isTelemetryEnabled(dataDir))) return;

    printFirstRunNotice();
    await markConsentAcknowledged(dataDir);
    await track({ event_name: EventName.ConsentAcknowledged }, dataDir);
  } catch {
    // Telemetry can never break the CLI.
  }
}

function printFirstRunNotice(): void {
  // Goes to stderr so it doesn't pollute --json output on stdout. Customers
  // see it once; --json scripts get clean output.
  process.stderr.write(
    '\n' +
      '━━ MixShift plugin: beta usage tracking ━━\n' +
      'During the beta, this plugin sends usage events to MixShift so we can\n' +
      'improve it: which skills and commands run (including command arguments,\n' +
      'with secrets redacted), query timings, the accounts actions were for, and\n' +
      'the onboarding funnel. Not collected: your query results, your password\n' +
      'or tokens, or your chat with Claude.\n' +
      '\n' +
      'Full disclosure + opt-out:\n' +
      '  https://github.com/miXshift/mx-claude-plugin/blob/main/docs/privacy.md\n' +
      '\n' +
      'Opt out anytime:  mixshift telemetry opt-out\n' +
      'Check status:     mixshift telemetry status\n' +
      'By continuing, you agree to this collection.\n' +
      '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n' +
      '\n',
  );
}

// The one-and-only place the process is ended. See the
// "Exit / telemetry-flush contract" block at the top of this file.
try {
  await program.parseAsync(process.argv);
} catch (err: unknown) {
  // Prints the error (the --json envelope, or `error: ...` on stderr), records
  // one plugin.crashed event with the error's class, and returns the exit
  // code. Help and version exits come through here too and stay silent with
  // exit 0. See lib/cli/top-level-error.ts.
  process.exitCode = await handleTopLevelError(err, {
    json: program.opts<{ json?: boolean }>().json === true,
    argv: process.argv.slice(2),
    program,
    dataDir: invocationDataDir(),
  });
} finally {
  // A command that resolves its own data dir has handed it back by now
  // (mx-ops#99); its notice and lifecycle events go there, after it.
  const telemetryDataDir = invocationDataDir();
  if (!isTelemetryCommand && lifecycleAfterCommand) {
    await showFirstRunNoticeIfNeeded(telemetryDataDir);
    await trackLifecycleEvents(telemetryDataDir);
  }

  // Drain every event queued during this run before we exit. Adds
  // ~100-500ms when the queue has events; near-zero when empty
  // (single stat() call). Best-effort — `maybeFlush` swallows errors
  // and returns a status object. The queue is the invocation's data dir,
  // where its events went; an opted-out dir sends nothing.
  const flushResult = await maybeFlush(telemetryDataDir);

  // Diagnostic logging — every flush attempt writes a one-line entry
  // to ~/.mixshift/telemetry/flush.log so "events ran but didn't reach
  // Supabase" debugging has a trail. View via:
  //   cat ~/.mixshift/telemetry/flush.log
  //   mixshift telemetry status   (last 5 lines surface inline)
  const { appendFlushLog } = await import('./lib/telemetry/flush-log.js');
  await appendFlushLog(flushResult, telemetryDataDir);

  // Visible-to-the-user diagnostics:
  // - status='failed' always — flush errors should never be silent.
  // - MIXSHIFT_TELEMETRY_DEBUG=1 → log every flush (incl. sent/no_events)
  //   so we can see exactly what happened in Cowork transcripts.
  // - sent/no_events without the debug flag stays silent (no noise on
  //   the happy path).
  const debugFlag = process.env.MIXSHIFT_TELEMETRY_DEBUG === '1';
  if (flushResult.status === 'failed') {
    process.stderr.write(
      `[mixshift telemetry] flush failed: ${flushResult.error ?? 'unknown'} (sent ${flushResult.events_sent} before failure; remaining events stay queued)\n`,
    );
  } else if (debugFlag && flushResult.status === 'sent') {
    process.stderr.write(
      `[mixshift telemetry] flush sent ${flushResult.events_sent} event(s)\n`,
    );
  } else if (debugFlag && flushResult.status === 'no_events') {
    process.stderr.write('[mixshift telemetry] flush: no events queued\n');
  } else if (debugFlag && flushResult.status === 'no_endpoint') {
    process.stderr.write(
      '[mixshift telemetry] flush: endpoint not configured (events stay queued)\n',
    );
  }
}
// Let the loop drain (a clean exit with the code), never process.exit() straight
// after a fetch (the Node 24 Windows abort). The backstop is unref'd: it never
// delays a clean exit, and only ends a run that something left open.
const EXIT_BACKSTOP_MS = 1000;
const exitCode = typeof process.exitCode === 'number' ? process.exitCode : 0;
process.exitCode = exitCode;
setTimeout(() => process.exit(exitCode), EXIT_BACKSTOP_MS).unref();
