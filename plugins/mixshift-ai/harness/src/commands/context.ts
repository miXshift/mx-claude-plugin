/**
 * `mixshift context <status|pull|push|sync|migrate|dsp-advertiser|amc-instance|propose|revisions|diff>` — org-shared brand
 * context sync. The server (/api/context on mx-legacy-auth) is the source
 * of truth; the local files under ~/.mixshift/clients/<brand>/ are the
 * cache the skills read. All logic lives in lib/context-sync/; this file
 * only parses options and formats the structured results.
 */

import type { Command } from 'commander';
import { createContextSyncClient } from '../lib/context-sync/client.js';
import {
  computeStatus,
  migrate,
  pull,
  push,
  sync,
  type BrandActionResult,
  type EngineOptions,
} from '../lib/context-sync/engine.js';
import {
  maybeAutoSync,
  AUTOSYNC_ENV,
  AUTOSYNC_THROTTLE_MS,
} from '../lib/context-sync/autosync.js';
import { registerDspAdvertiserCommands } from './context-dsp-advertiser.js';
import { registerAmcInstanceCommands } from './context-amc-instance.js';
import { registerProposeCommand } from './context-propose.js';
import {
  DOC_KEY_USAGE,
  parseDocKey,
  registerRevisionsCommands,
  runRevisionPull,
} from './context-revisions.js';
import { brandDirExists, docFileName, listLocalBrands } from '../lib/context-sync/local.js';
import {
  loadRegisteredBrands,
  partitionRegistered,
  unregisteredSkipWarning,
  unregisteredSlugError,
  type RegisteredBrands,
} from '../lib/context-sync/registered-slug.js';
import { BrandArgumentError } from '../lib/errors.js';
import { resolveBrandArgument } from './brand-context.js';
import type { DocActionReport, DocKey, DocStatusReport, WireManifestBrand } from '../lib/context-sync/types.js';
import { syncStakes, type StakeSyncResult } from '../lib/timeline/stake-sync.js';
import { track, EventName, type EventNameValue } from '../lib/telemetry/index.js';
import {
  brandCountsLine,
  emitRetiredNotice,
  findManifestBrand,
  partitionRetired,
  retiredLifecycleOf,
  retiredSkipSummaryLine,
  serverOnlyBrands,
  serverOnlyLine,
  type RetiredBrandRef,
  type ServerOnlyBrandRef,
} from '../lib/context-sync/lifecycle.js';

interface RootOptions {
  json?: boolean;
  dataDir?: string;
}

export function registerContextCommands(program: Command): void {
  const context = program
    .command('context')
    .description(
      'Org-shared brand context sync. The MixShift service is the source of ' +
        'truth; the local files under ~/.mixshift/clients/ are the cache the ' +
        'skills read.',
    );

  context
    .command('status')
    .description(
      'Compare local brand context docs against the org store: per doc, ' +
        'whether it is in sync, locally edited, moved server-side, or diverged.',
    )
    .option('--brand <slug>', 'limit to one brand (default: all local brands)')
    .action(async (opts: { brand?: string }, cmd: Command) => {
      const root = cmd.optsWithGlobals<RootOptions>();
      try {
        const setup = await resolveBrandsAndManifest(opts.brand, root);
        if (!setup) return;
        const { brands, engineOptions, retiredSkipped, serverOnly, counts } = setup;

        const results: Array<{ ok: true; brand: string; docs: DocStatusReport[] }> = [];
        for (const brand of brands) {
          const r = await computeStatus(brand, engineOptions);
          if (!r.ok) {
            emitError(r.message, root);
            return;
          }
          results.push(r);
        }

        const conflicts = results.reduce(
          (n, r) => n + r.docs.filter((d) => d.verdict === 'diverged').length,
          0,
        );
        const serverDeleted = results.reduce(
          (n, r) => n + r.docs.filter((d) => d.verdict === 'server-deleted').length,
          0,
        );
        // 'local-only' = a doc that exists here but was never seen on the
        // server: local work not yet accruing to the team. Distinct from
        // 'local-ahead' (already shared, just edited since) — that one IS in
        // the org store and pushes on the next sync, so it is not "unshared".
        const unshared = results.reduce(
          (n, r) => n + r.docs.filter((d) => d.verdict === 'local-only').length,
          0,
        );

        if (root.json) {
          process.stdout.write(
            JSON.stringify(
              {
                status: 'ok',
                brands: results.map((r) => ({ brand: r.brand, docs: r.docs })),
                conflicts,
                unshared,
                ...(retiredSkipped.length > 0
                  ? { retired_skipped: retiredSkippedJson(retiredSkipped) }
                  : {}),
                // mx-ops#273: a bulk status always says what the org store
                // holds beyond the local folders, and how many of each.
                ...(counts
                  ? {
                      server_only: serverOnlyJson(serverOnly),
                      brand_counts: counts,
                      ...(counts.local === 0 ? { message: 'no local brands' } : {}),
                    }
                  : {}),
              },
              null,
              2,
            ) + '\n',
          );
          return;
        }

        const lines: string[] = [];
        if (counts && counts.local === 0) {
          lines.push('No local brands found under ~/.mixshift/clients/.');
        }
        for (const r of results) {
          for (const d of r.docs) {
            lines.push(
              [
                r.brand.padEnd(20),
                d.key.padEnd(24),
                d.verdict.padEnd(14),
                (d.locallyModified ? 'modified' : '-').padEnd(9),
                `rev ${d.serverRevision ?? '-'} (synced ${d.syncedRevision ?? '-'})`,
              ].join('  '),
            );
          }
          if (r.docs.length === 0) {
            lines.push(`${r.brand.padEnd(20)}  (no syncable docs locally or on the server)`);
          }
        }
        lines.push('');
        if (conflicts > 0) {
          // One command pair per doc: --force without --doc acts on every
          // diverged doc of the brand.
          lines.push(`${conflicts} conflict(s). Your copy and the server's copy differ:`);
          for (const { brand, key } of docsWith(results, (d) => d.verdict === 'diverged')) {
            lines.push(
              `  ${brand} ${docFileName(key)}: take the server version with ` +
                `\`mixshift context pull --brand ${brand} --doc ${key} --force\`, or overwrite it with ` +
                `\`mixshift context push --brand ${brand} --doc ${key} --force\`.`,
            );
          }
          lines.push('');
        }
        if (serverDeleted > 0) {
          lines.push(
            `${serverDeleted} doc(s) deleted from the org store: delete the local file to accept ` +
              'the deletion, or recreate it:',
          );
          for (const { brand, key } of docsWith(results, (d) => d.verdict === 'server-deleted')) {
            lines.push(`  \`mixshift context push --brand ${brand} --doc ${key} --force\``);
          }
          lines.push('');
        }
        // A file that does not validate is refused by every push until it is
        // fixed, and one the service does not support yet cannot be pushed at
        // all (mx-ops#903): say which and why, instead of "run push".
        const refused = docsWith(results, (d) => d.problem !== undefined);
        for (const { brand, key, doc } of refused) {
          lines.push(
            `${brand} ${docFileName(key)} cannot be shared as it is: ${doc.problem}. Fix the file, then run ` +
              `\`mixshift context push --brand ${brand} --doc ${key}\`.`,
          );
        }
        if (refused.length > 0) lines.push('');
        const unsupported = docsWith(results, (d) => d.unsupported === true && d.problem === undefined);
        for (const { brand, key } of unsupported) {
          lines.push(
            `${brand} ${docFileName(key)} stays on this computer: the MixShift service does not support ` +
              'this file yet. There is nothing to run; the first sync after the service is updated shares it.',
          );
        }
        if (unsupported.length > 0) lines.push('');
        // Unshared work gets a per-brand CTA (the push command is brand-scoped,
        // so name the slug) so "am I accruing to the team?" is answerable at a
        // glance and the commit path is always in reach.
        for (const r of results) {
          const localOnly = r.docs.filter(
            (d) => d.verdict === 'local-only' && d.problem === undefined && !d.unsupported,
          ).length;
          if (localOnly > 0) {
            lines.push(
              `${localOnly} doc(s) not yet shared with your team: run ` +
                `\`mixshift context push --brand ${r.brand}\` to commit them.`,
            );
            lines.push('');
          }
        }
        if (retiredSkipped.length > 0) {
          lines.push(retiredSkipSummaryLine(retiredSkipped));
          lines.push('');
        }
        if (serverOnly.length > 0) {
          for (const ref of serverOnly) lines.push(serverOnlyLine(ref));
          lines.push('');
        }
        if (counts) {
          lines.push(brandCountsLine(counts.local, counts.server));
          lines.push('');
        }
        process.stdout.write(lines.join('\n') + '\n');
        return;
      } catch (err) {
        emitError(err instanceof Error ? err.message : String(err), root);
        return;
      }
    });

  registerActionSubcommand(context, {
    name: 'pull',
    description:
      'Fetch server-side changes into the local cache. Only touches docs the ' +
        'server moved; local edits are skipped (push them instead). --force ' +
        'overwrites diverged docs with the server version; add --doc <key> to act ' +
        'on one doc and leave the rest of the brand alone. With --rev <n> (and ' +
        '--brand), prints that earlier revision of one doc instead (--doc picks ' +
        'the doc, default context; --out writes it to a file, --force lets it ' +
        'overwrite one); it changes nothing else. `context revisions` lists them.',
    hasForce: true,
    hasDoc: true,
    hasRev: true,
    run: (brand, opts) => pull(brand, opts),
    eventName: EventName.ContextPullCompleted,
  });

  registerActionSubcommand(context, {
    name: 'push',
    description:
      'Upload local changes to the org store. Only touches docs edited ' +
        'locally; server-side moves are skipped (pull them instead). --force ' +
        'overwrites diverged docs with the local version; add --doc <key> to act ' +
        'on one doc and leave the rest of the brand alone. Also publishes the ' +
        "brand's structural_events to the timeline as declared stakes " +
        '(idempotent). Pushes only to brands your team has registered ' +
        '(`mixshift brand list`): --brand takes a registered slug or an exact ' +
        'display name, and an unregistered slug is refused with the closest ' +
        'registered slugs unless --force (which then creates it). Without ' +
        '--brand, unregistered local folders are skipped and named in one warning.',
    hasForce: true,
    hasDoc: true,
    run: (brand, opts) => push(brand, opts),
    eventName: EventName.ContextPushCompleted,
    syncStakesAfter: true,
    guardUnregistered: true,
  });

  registerActionSubcommand(context, {
    name: 'sync',
    description:
      'Two-way non-destructive sync: pull every non-conflicting server ' +
        'change, push every non-conflicting local change, and list diverged ' +
        'docs as conflicts. Never merges content. --quiet is the ' +
        'machine-friendly post-run form for skill flows (the preflight ' +
        'auto-sync is pull-only; pushing local changes stays an explicit ' +
        'opt-in via this command): silent unless something was pulled, ' +
        'pushed, created, conflicted, or errored, or a structural event was ' +
        'recorded on the timeline or failed to reach it. Conflicts still ' +
        "exit 0 (only per-doc errors are non-zero). Also publishes the brand's " +
        'structural_events to the timeline as declared stakes (idempotent).',
    hasForce: false,
    hasQuiet: true,
    run: (brand, opts) => sync(brand, opts),
    eventName: EventName.ContextSyncCompleted,
    syncStakesAfter: true,
  });

  registerAutosyncSubcommand(context);

  registerDspAdvertiserCommands(context, { resolveBrandsAndManifest });
  registerAmcInstanceCommands(context, { resolveBrandsAndManifest });
  registerProposeCommand(context, { resolveBrandsAndManifest });
  registerRevisionsCommands(context);

  context
    .command('migrate')
    .description(
      'First-push flow: seed the org store from the local brand dirs. ' +
        'Validates context.yaml, uploads every doc (identical server content ' +
        'dedupes as noop; differing content surfaces as a conflict), and ' +
        'writes the sync state so status/pull/push/sync take over.',
    )
    .option('--brand <slug>', 'limit to one brand (default: all local brands)')
    .action(async (opts: { brand?: string }, cmd: Command) => {
      const root = cmd.optsWithGlobals<RootOptions>();
      const t0 = Date.now();
      try {
        // Migrate seeds the org store FROM local brand dirs, so an explicit
        // --brand must exist locally — a typo is an error, not a no-op.
        if (opts.brand && !(await brandDirExists(opts.brand, root.dataDir))) {
          emitError(
            `brand '${opts.brand}' has no local directory under ` +
              '~/.mixshift/clients/ — migrate seeds the org store from local brand dirs',
            root,
          );
          return;
        }
        const brands = opts.brand
          ? [opts.brand]
          : await listLocalBrands(root.dataDir);
        if (brands.length === 0) {
          emitNoBrands(root);
          return;
        }

        const result = await migrate({
          brands,
          dataDirOverride: root.dataDir,
          client: createContextSyncClient({ dataDirOverride: root.dataDir }),
        });
        if (!result.ok) {
          emitError(result.message, root);
          return;
        }

        // Migrate is the FIRST-publish flow, so it is exactly where a brand's
        // curated structural_events first reach the timeline (#37499).
        const stakeRuns: Array<{ brand: string; result: StakeSyncResult }> = [];
        for (const b of result.brands) {
          stakeRuns.push({
            brand: b.brand,
            result: await syncStakes(b.brand, { dataDirOverride: root.dataDir }),
          });
        }

        const allReports = result.brands.flatMap((b) => b.reports);
        const counts = countActions(allReports);
        await track(
          {
            event_name: EventName.ContextMigrateCompleted,
            outcome: counts.error > 0 ? 'failed' : 'ok',
            duration_ms: Date.now() - t0,
            payload: {
              brands: result.brands.length,
              ...counts,
              stake_created: stakeRuns.reduce((n, s) => n + s.result.created, 0),
              stake_duplicates: stakeRuns.reduce((n, s) => n + s.result.duplicates, 0),
              stake_failed: stakeRuns.reduce((n, s) => n + s.result.failed, 0),
            },
          },
          root.dataDir,
        );

        if (root.json) {
          process.stdout.write(
            JSON.stringify(
              {
                status: 'ok',
                brands: result.brands,
                counts,
                stake_events: stakeRuns.map((s) => s.result),
              },
              null,
              2,
            ) + '\n',
          );
        } else {
          const lines: string[] = [];
          for (const b of result.brands) {
            if (b.reports.length === 0) {
              lines.push(`${b.brand.padEnd(20)}  (no syncable docs)`);
              continue;
            }
            for (const r of b.reports) {
              lines.push(formatReportLine(b.brand, r));
            }
          }
          for (const line of stakeLines(stakeRuns)) lines.push(line);
          lines.push('');
          lines.push(summaryLine(counts));
          process.stdout.write(lines.join('\n') + '\n');
        }
        process.exitCode = counts.error > 0 ? 1 : 0;
        return;
      } catch (err) {
        emitError(err instanceof Error ? err.message : String(err), root);
        return;
      }
    });
}

// ---------------------------------------------------------------------------
// Shared pull/push/sync wiring
// ---------------------------------------------------------------------------

interface ActionSpec {
  name: 'pull' | 'push' | 'sync';
  description: string;
  hasForce: boolean;
  /** pull/push only (mx-ops#903): --doc <key> limits the run to one doc. */
  hasDoc?: boolean;
  /** sync only: --quiet suppresses human output when nothing happened. */
  hasQuiet?: boolean;
  run: (
    brand: string,
    opts: EngineOptions & { force?: boolean; onlyKeys?: readonly DocKey[] },
  ) => Promise<BrandActionResult>;
  eventName: EventNameValue;
  /** push/sync only (#37499): after the doc run, publish each brand's
   *  structural_events to the timeline as declared stakes. Idempotent and
   *  advisory — stake failures are reported but never change the exit code
   *  (the doc contract stays exactly what it was). */
  syncStakesAfter?: boolean;
  /** push only (mx-ops#119): refuse an unregistered --brand slug unless
   *  --force, resolve an exact display name to its slug, and skip (and name)
   *  unregistered local folders on a bulk run. */
  guardUnregistered?: boolean;
  /** pull only (mx-ops#651): --rev <n> [--doc <key>] [--out <file>] reads one
   *  earlier revision instead of syncing (context-revisions.ts). */
  hasRev?: boolean;
}

/** The report actions --quiet considers "something happened": content moved
 *  or needs attention. up-to-date/noop/skipped are standing conditions. */
const QUIET_NOISY_ACTIONS: ReadonlySet<DocActionReport['action']> = new Set([
  'pushed',
  'pulled',
  'created',
  'conflict',
  'error',
]);

function registerActionSubcommand(context: Command, spec: ActionSpec): void {
  const sub = context
    .command(spec.name)
    .description(spec.description)
    .option('--brand <slug>', 'limit to one brand (default: all local brands)');
  if (spec.hasForce) {
    sub.option('--force', 'resolve diverged docs in this direction', false);
  }
  if (spec.hasQuiet) {
    sub.option(
      '--quiet',
      'machine-friendly: print nothing unless a doc was pulled/pushed/' +
        'created, conflicted, or errored, or a structural event was recorded ' +
        'or failed (--json output is unaffected)',
      false,
    );
  }
  if (spec.hasDoc) {
    sub.option(
      '--doc <key>',
      `only this doc (needs --brand): context, narrative, brain, config, research, or corpus/<file name>${
        spec.hasRev ? '; with --rev the default is context' : ''
      }`,
    );
  }
  if (spec.hasRev) {
    sub
      .option('--rev <n>', 'read this earlier revision of one doc instead of syncing (needs --brand)')
      .option('--out <file>', 'with --rev: write the revision to this file instead of printing it');
  }
  sub.action(async (
    opts: {
      brand?: string;
      force?: boolean;
      quiet?: boolean;
      rev?: string;
      doc?: string;
      out?: string;
    },
    cmd: Command,
  ) => {
    const root = cmd.optsWithGlobals<RootOptions>();
    const t0 = Date.now();
    if (spec.hasRev && opts.rev !== undefined) {
      await runRevisionPull(opts, root);
      return;
    }
    if (spec.hasRev && opts.out !== undefined) {
      emitError('--out only applies with --rev <n> (an earlier revision).', root);
      return;
    }
    let onlyDoc: DocKey | undefined;
    if (spec.hasDoc && opts.doc !== undefined) {
      if (!opts.brand) {
        emitError('--doc requires --brand <slug>: it names one doc of one brand.', root);
        return;
      }
      const target = parseDocKey(opts.doc);
      if (!target) {
        emitError(`${DOC_KEY_USAGE}.`, root);
        return;
      }
      onlyDoc = target.key;
    }
    // Structural events live in context.yaml: a run limited to another doc
    // must not publish them.
    const runStakes = Boolean(spec.syncStakesAfter) && (onlyDoc === undefined || onlyDoc === 'context');
    try {
      // --force overwrites diverged docs wholesale; unscoped it would sweep
      // EVERY local brand in one command. Require an explicit blast radius.
      if (spec.hasForce && opts.force && !opts.brand) {
        emitError(
          `--force requires --brand <slug>: forced ${spec.name} resolution is ` +
            'scoped to one brand at a time.',
          root,
        );
        return;
      }
      // mx-ops#119: an exact display name resolves to its slug (as `brand
      // context resolve` does, mx-ops#214) before the registration check.
      const brandOpt =
        spec.guardUnregistered && opts.brand
          ? await resolveBrandArgument(opts.brand, root.dataDir, `context ${spec.name} --brand`)
          : opts.brand;
      const setup = await resolveBrandsAndManifest(
        brandOpt,
        root,
        spec.guardUnregistered ? { force: opts.force ?? false } : undefined,
      );
      if (!setup) return;
      const {
        brands,
        engineOptions,
        retiredSkipped,
        unregisteredSkipped,
        serverOnly,
        counts: brandCounts,
      } = setup;
      // One warning for every unregistered folder a bulk push skipped, on
      // stderr so a --json stdout stays one document.
      if (unregisteredSkipped.length > 0) {
        process.stderr.write(unregisteredSkipWarning(unregisteredSkipped) + '\n');
      }

      const results: Array<{ brand: string; reports: DocActionReport[] }> = [];
      for (const brand of brands) {
        const r = await spec.run(brand, {
          ...engineOptions,
          ...(spec.hasForce ? { force: opts.force ?? false } : {}),
          ...(onlyDoc !== undefined ? { onlyKeys: [onlyDoc] } : {}),
        });
        if (!r.ok) {
          emitError(r.message, root);
          return;
        }
        if (onlyDoc !== undefined && r.reports.length === 0) {
          emitError(
            `${brand} has no ${docFileName(onlyDoc)}, on this computer or in the org store.`,
            root,
          );
          return;
        }
        results.push({ brand: r.brand, reports: r.reports });
      }

      // Stake sync (#37499): after the doc run, publish each brand's
      // structural_events as declared stakes. Runs before track/output so
      // both can carry the counts. Idempotent server-side, so re-running the
      // command is always safe.
      const stakeRuns: Array<{ brand: string; result: StakeSyncResult }> = [];
      if (runStakes) {
        for (const r of results) {
          stakeRuns.push({
            brand: r.brand,
            result: await syncStakes(r.brand, { dataDirOverride: root.dataDir }),
          });
        }
      }
      const stakeCounts = {
        stake_created: stakeRuns.reduce((n, s) => n + s.result.created, 0),
        stake_duplicates: stakeRuns.reduce((n, s) => n + s.result.duplicates, 0),
        stake_failed: stakeRuns.reduce((n, s) => n + s.result.failed, 0),
      };

      const allReports = results.flatMap((r) => r.reports);
      const counts = countActions(allReports);
      await track(
        {
          event_name: spec.eventName,
          outcome: counts.error > 0 ? 'failed' : 'ok',
          duration_ms: Date.now() - t0,
          payload: {
            brands: results.length,
            force: opts.force ?? false,
            ...counts,
            ...(runStakes ? stakeCounts : {}),
            ...(retiredSkipped.length > 0 ? { retired_skipped: retiredSkipped.length } : {}),
            ...(unregisteredSkipped.length > 0
              ? { unregistered_skipped: unregisteredSkipped.length }
              : {}),
          },
        },
        root.dataDir,
      );

      if (root.json) {
        process.stdout.write(
          JSON.stringify(
            {
              status: 'ok',
              action: spec.name,
              ...(unregisteredSkipped.length > 0
                ? { unregistered_skipped: unregisteredSkipped }
                : {}),
              force: opts.force ?? false,
              ...(onlyDoc !== undefined ? { doc: onlyDoc } : {}),
              brands: results,
              counts,
              ...(runStakes
                ? { stake_events: stakeRuns.map((s) => s.result) }
                : {}),
              ...(retiredSkipped.length > 0
                ? { retired_skipped: retiredSkippedJson(retiredSkipped) }
                : {}),
              ...(serverOnly.length > 0
                ? { server_only: serverOnlyJson(serverOnly), brand_counts: brandCounts }
                : {}),
            },
            null,
            2,
          ) + '\n',
        );
      } else if (
        !(
          spec.hasQuiet &&
          opts.quiet &&
          !allReports.some((r) => QUIET_NOISY_ACTIONS.has(r.action)) &&
          stakeCounts.stake_created === 0 &&
          stakeCounts.stake_failed === 0
        )
      ) {
        const lines: string[] = [];
        for (const r of results) {
          if (r.reports.length === 0) {
            lines.push(`${r.brand.padEnd(20)}  (no syncable docs locally or on the server)`);
            continue;
          }
          for (const report of r.reports) {
            lines.push(formatReportLine(r.brand, report));
          }
        }
        for (const line of stakeLines(stakeRuns)) lines.push(line);
        lines.push('');
        lines.push(summaryLine(counts));
        // Brand retire: one line naming the retired brands this bulk run
        // skipped (who, when, how to undo). A standing condition, so
        // `sync --quiet` stays silent about it when nothing else happened.
        if (retiredSkipped.length > 0) lines.push(retiredSkipSummaryLine(retiredSkipped));
        // mx-ops#273: a bulk run works on local folders only; name the
        // org-store brands it did not touch, the same way status does. Also a
        // standing condition, so `sync --quiet` stays silent about it.
        if (serverOnly.length > 0) {
          for (const ref of serverOnly) lines.push(serverOnlyLine(ref));
          if (brandCounts) lines.push(brandCountsLine(brandCounts.local, brandCounts.server));
        }
        process.stdout.write(lines.join('\n') + '\n');
      }
      // Per-doc errors are a non-zero exit; conflicts are a report, not an
      // error (a push that only hits conflicts still exits 0).
      process.exitCode = counts.error > 0 ? 1 : 0;
      return;
    } catch (err) {
      // A brand argument usage error (mx-ops#119, #214) goes to the top-level
      // handler, which prints it and classifies it as usage_error.
      if (err instanceof BrandArgumentError) throw err;
      emitError(err instanceof Error ? err.message : String(err), root);
      return;
    }
  });
}

// ---------------------------------------------------------------------------
// autosync — manual/testing entry to the preflight hook
// ---------------------------------------------------------------------------

function registerAutosyncSubcommand(context: Command): void {
  context
    .command('autosync <brand>')
    .description(
      'Run the throttled preflight auto-sync for one brand (the same code ' +
        'path skills trigger implicitly when they read brand context). ' +
        'Two-way and conservative: pulls conflict-free server-side changes ' +
        'AND pushes conflict-free local changes within a ~2s budget, at ' +
        `most once per brand per ${AUTOSYNC_THROTTLE_MS / 60_000} minutes ` +
        `(--force bypasses the throttle). Serves brands that already exist ` +
        'locally, AND seeds one that does not exist here yet as long as ' +
        "your org's shared store already lists it (creating the local " +
        'directory and pulling its docs); a slug your org store does not ' +
        'know about stays a no-op. Diverged docs are never touched either ' +
        'direction. Never blocks meaningfully and never fails loud: ' +
        'offline, missing credentials, or any error is a quiet no-op and ' +
        `the read this hook guards proceeds unchanged. Disable the ` +
        `implicit hook entirely with ${AUTOSYNC_ENV}=off.`,
    )
    .option('--force', 'bypass the per-brand throttle window', false)
    .action(async (brand: string, opts: { force?: boolean }, cmd: Command) => {
      const root = cmd.optsWithGlobals<RootOptions>();
      const t0 = Date.now();
      try {
        // trigger:'manual' suppresses maybeAutoSync's internal preflight
        // emit — this wrapper's track() below is the single authoritative
        // row for a manual run (it also covers early-skip outcomes the
        // internal tail never sees), so one invocation = one event.
        const result = await maybeAutoSync(brand, {
          dataDirOverride: root.dataDir,
          force: opts.force ?? false,
          trigger: 'manual',
          // The brand is named on the command line: an explicit action, so a
          // retired brand may still be fetched here (brand retire only skips
          // implicit seeding).
          seedRetired: true,
        });

        await track(
          {
            event_name: EventName.ContextAutosyncCompleted,
            outcome: result.ran
              ? result.errors > 0
                ? 'failed'
                : 'ok'
              : result.reason === 'failed'
                ? 'failed'
                : 'skipped',
            duration_ms: Date.now() - t0,
            payload: {
              trigger: 'manual',
              brand,
              force: opts.force ?? false,
              ran: result.ran,
              ...(result.ran
                ? {
                    pulled: result.pulled,
                    pushed: result.pushed,
                    created: result.created,
                    conflicts: result.conflicts,
                    errors: result.errors,
                    skipped: result.skipped,
                    // FIX H: surface the seed outcome on manual runs too —
                    // previously only the internal preflight hook's own
                    // (trigger-suppressed, for manual) emit carried this.
                    ...(result.seeded ? { seeded: true } : {}),
                  }
                : { reason: result.reason }),
            },
          },
          root.dataDir,
        );

        if (root.json) {
          process.stdout.write(
            JSON.stringify(
              result.ran
                ? {
                    status: 'ok',
                    ran: true,
                    pulled: result.pulled,
                    conflicts: result.conflicts,
                    errors: result.errors,
                    skipped: result.skipped,
                    reports: result.reports,
                    // FIX H: additive — present only when this run seeded
                    // (created) the brand's local directory.
                    ...(result.seeded ? { seeded: true } : {}),
                  }
                : {
                    status: 'ok',
                    ran: false,
                    reason: result.reason,
                    ...(result.reason === 'failed' || result.reason === 'skipped'
                      ? { detail: result.detail }
                      : {}),
                  },
              null,
              2,
            ) + '\n',
          );
          return;
        }

        if (!result.ran) {
          let detail: string;
          if (result.reason === 'failed' || result.reason === 'skipped') {
            detail = result.detail;
          } else if (result.reason === 'throttled') {
            detail = `attempted within the last ${AUTOSYNC_THROTTLE_MS / 60_000} minutes; re-run with --force`;
          } else {
            detail = `disabled via ${AUTOSYNC_ENV}`;
          }
          process.stdout.write(`autosync skipped (${result.reason}): ${detail}\n`);
          return;
        }
        const lines = result.reports.map((r) => formatReportLine(brand, r));
        lines.push('');
        lines.push(
          `Autosync: ${result.pulled} pulled, ${result.conflicts} conflict(s) left ` +
            `untouched, ${result.errors} error(s).`,
        );
        process.stdout.write(lines.join('\n') + '\n');
        return;
      } catch (err) {
        emitError(err instanceof Error ? err.message : String(err), root);
        return;
      }
    });
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Resolve the brand list (explicit --brand, else all local brands) and
 * pre-fetch the manifest ONCE so a multi-brand loop doesn't refetch it per
 * brand. A bulk run also returns the org-store brands with no local folder
 * and the local/server counts, so callers can name them (mx-ops#273).
 * Returns null after emitting output when there's nothing to do (no local
 * folders and an empty or unreadable org store) or the manifest fetch failed.
 */
async function resolveBrandsAndManifest(
  brandOpt: string | undefined,
  root: RootOptions,
  /**
   * mx-ops#119, `context push` only: a --brand slug the team has not
   * registered throws (no upload) unless `force`; a bulk run skips the
   * unregistered local folders and returns them in unregisteredSkipped.
   */
  writeGuard?: { force: boolean },
): Promise<{
  brands: string[];
  engineOptions: EngineOptions;
  /** Brand retire: local brands the bulk (no --brand) run skipped. */
  retiredSkipped: RetiredBrandRef[];
  /** mx-ops#119: local folders a bulk push skipped as unregistered ([] otherwise). */
  unregisteredSkipped: string[];
  /** mx-ops#273: org-store brands with no local folder (bulk run only; [] with --brand). */
  serverOnly: ServerOnlyBrandRef[];
  /** Bulk run only: local brand folders and org-store brands, for the counts line. */
  counts: { local: number; server: number } | null;
} | null> {
  const localBrands = brandOpt ? [] : await listLocalBrands(root.dataDir);
  const localOrExplicit = brandOpt ? [brandOpt] : localBrands;

  const client = createContextSyncClient({ dataDirOverride: root.dataDir });
  // lifecycle=all: retired brands come back WITH their lifecycle field (and
  // their docs), so they are skipped by name below instead of looking like
  // brands whose docs were all deleted server-side.
  const manifest = await client.fetchManifest({ lifecycle: 'all' });
  if (!manifest.ok) {
    // No local folders and no way to read the org store (signed out,
    // offline): the same "no local brands" answer as before mx-ops#273.
    if (localOrExplicit.length === 0) {
      emitNoBrands(root);
      return null;
    }
    emitError(manifest.friendly, root);
    return null;
  }
  // mx-ops#273: a bulk run with no local folders still names what the org
  // store holds; only a store that is empty too is "nothing here".
  if (localOrExplicit.length === 0 && manifest.brands.length === 0) {
    emitNoBrands(root);
    return null;
  }

  // mx-ops#119: a write lands on a registered slug or not at all. Checked
  // before anything is uploaded; the not-found check below stays for reads.
  let registeredBrands: RegisteredBrands | null = null;
  if (writeGuard) {
    registeredBrands = await loadRegisteredBrands(manifest.brands, root.dataDir);
    if (brandOpt && !writeGuard.force && !registeredBrands.slugs.has(brandOpt)) {
      throw unregisteredSlugError(brandOpt, registeredBrands, 'context push did not upload anything');
    }
  }

  // Brand retire: only the IMPLICIT bulk path (no --brand) skips retired
  // brands, and it says so in one summary line. An explicitly named brand
  // proceeds with a one-line stderr notice (who retired it, when, and how to
  // undo). Absent lifecycle (older service) = active, so nothing changes.
  let brands = localOrExplicit;
  let retiredSkipped: RetiredBrandRef[] = [];
  if (brandOpt) {
    const lc = retiredLifecycleOf(findManifestBrand(manifest.brands, brandOpt));
    if (lc) emitRetiredNotice(brandOpt, lc);
  } else {
    const split = partitionRetired(localOrExplicit, manifest.brands);
    brands = split.active;
    retiredSkipped = split.retired;
  }
  let unregisteredSkipped: string[] = [];
  if (registeredBrands && !brandOpt) {
    const split = partitionRegistered(brands, registeredBrands);
    brands = split.registered;
    unregisteredSkipped = split.unregistered;
  }

  // A --brand slug that exists neither locally nor in the manifest is a
  // typo, not an empty brand — error out instead of printing "(no syncable
  // docs)" and exiting 0.
  if (brandOpt) {
    const knownLocally = await brandDirExists(brandOpt, root.dataDir);
    const knownOnServer = manifest.brands.some((b) => b.brand_slug === brandOpt);
    if (!knownLocally && !knownOnServer) {
      emitError(
        `brand '${brandOpt}' not found locally or in the org store — check the ` +
          'slug (run `mixshift context status` for the known brands)',
        root,
      );
      return null;
    }
  }

  const engineOptions: EngineOptions = {
    client,
    manifest: manifest.brands satisfies WireManifestBrand[],
    ...(root.dataDir !== undefined ? { dataDirOverride: root.dataDir } : {}),
  };
  return {
    brands,
    engineOptions,
    retiredSkipped,
    unregisteredSkipped,
    serverOnly: brandOpt ? [] : serverOnlyBrands(localBrands, manifest.brands),
    counts: brandOpt
      ? null
      : {
          local: localBrands.length,
          server: new Set(manifest.brands.map((b) => b.brand_slug)).size,
        },
  };
}

/** Every doc across the brands that matches, with its brand. */
function docsWith(
  results: ReadonlyArray<{ brand: string; docs: DocStatusReport[] }>,
  match: (doc: DocStatusReport) => boolean,
): Array<{ brand: string; key: DocKey; doc: DocStatusReport }> {
  return results.flatMap((r) =>
    r.docs.filter(match).map((doc) => ({ brand: r.brand, key: doc.key, doc })),
  );
}

/** JSON shape of the org-store brands with no local folder (mx-ops#273, additive). */
function serverOnlyJson(refs: readonly ServerOnlyBrandRef[]): Array<{
  slug: string;
  lifecycle: 'active' | 'retired';
  changed_by?: string | null;
  changed_at?: string | null;
  reason_code?: string | null;
}> {
  return refs.map((r) => ({
    slug: r.slug,
    lifecycle: r.state,
    ...(r.retired
      ? {
          changed_by: r.retired.changed_by ?? null,
          changed_at: r.retired.changed_at ?? null,
          reason_code: r.retired.reason_code ?? null,
        }
      : {}),
  }));
}

/** JSON shape of the retired brands a bulk run skipped (additive field). */
function retiredSkippedJson(
  retired: readonly RetiredBrandRef[],
): Array<{
  brand_slug: string;
  changed_by: string | null;
  changed_at: string | null;
  reason_code: string | null;
}> {
  return retired.map((r) => ({
    brand_slug: r.slug,
    changed_by: r.lifecycle.changed_by ?? null,
    changed_at: r.lifecycle.changed_at ?? null,
    reason_code: r.lifecycle.reason_code ?? null,
  }));
}

interface ActionCounts {
  pushed: number;
  pulled: number;
  created: number;
  noop: number;
  'up-to-date': number;
  conflict: number;
  skipped: number;
  error: number;
}

function countActions(reports: DocActionReport[]): ActionCounts {
  const counts: ActionCounts = {
    pushed: 0,
    pulled: 0,
    created: 0,
    noop: 0,
    'up-to-date': 0,
    conflict: 0,
    skipped: 0,
    error: 0,
  };
  for (const r of reports) counts[r.action] += 1;
  return counts;
}

function summaryLine(counts: ActionCounts): string {
  const parts = (Object.entries(counts) as Array<[keyof ActionCounts, number]>)
    .filter(([, n]) => n > 0)
    .map(([k, n]) => `${n} ${k}`);
  return parts.length > 0 ? `Summary: ${parts.join(', ')}.` : 'Summary: nothing to do.';
}

function formatReportLine(brand: string, r: DocActionReport): string {
  return [
    brand.padEnd(20),
    r.key.padEnd(24),
    r.action.padEnd(11),
    r.detail ?? '',
  ]
    .join('  ')
    .trimEnd();
}

/** Human lines for the post-run stake sync (#37499). One line per brand that
 *  HAS structural events; a whole-run error (unreadable context) reports as
 *  such, and an all-duplicates run says so rather than staying silent (the
 *  user asked for a push; "already on the timeline" is the answer). */
function stakeLines(runs: Array<{ brand: string; result: StakeSyncResult }>): string[] {
  const lines: string[] = [];
  for (const { brand, result } of runs) {
    if (result.error !== undefined) {
      lines.push(`${brand.padEnd(20)}  structural events          error  ${result.error}`);
      continue;
    }
    if (result.total === 0) continue;
    const bits: string[] = [];
    if (result.created > 0) bits.push(`${result.created} recorded on the timeline`);
    if (result.duplicates > 0) bits.push(`${result.duplicates} already on the timeline`);
    if (result.failed > 0) bits.push(`${result.failed} FAILED`);
    lines.push(`${brand.padEnd(20)}  structural events  ${bits.join(', ')}`);
    // A failure with no id and no reason was undiagnosable for months (the
    // detail lived only under --json). Name each one on its own line.
    for (const r of result.reports) {
      if (r.outcome !== 'failed') continue;
      const why = (r.detail ?? 'no detail from the server').replace(/\s+/g, ' ').slice(0, 220);
      lines.push(`${''.padEnd(20)}    FAILED ${r.id}: ${why}${r.permanent ? ' (fix context.yaml; will not retry)' : ''}`);
    }
  }
  return lines;
}

function emitNoBrands(root: RootOptions): void {
  if (root.json) {
    process.stdout.write(
      JSON.stringify({ status: 'ok', brands: [], message: 'no local brands' }, null, 2) + '\n',
    );
  } else {
    process.stdout.write(
      'No local brands found under ~/.mixshift/clients/. ' +
        'Use --brand <slug> to target a server-side brand, or run ' +
        '`mixshift brand discover` first.\n',
    );
  }
}

function emitError(message: string, root: RootOptions): void {
  if (root.json) {
    process.stdout.write(JSON.stringify({ status: 'error', message }, null, 2) + '\n');
  } else {
    process.stderr.write(`error: ${message}\n`);
  }
  process.exitCode = 1;
}
