/**
 * `mixshift portfolio snapshot`: the data behind the portfolio dashboard
 * (skill mx-portfolio-dashboard). Resumable: run it again until it prints
 * `"status":"complete"`. Output follows the return-channel convention: one
 * compact JSON object as the LAST line of stdout under --json; notes go to
 * stderr. See lib/portfolio/snapshot.ts.
 */

import type { Command } from 'commander';
import { runSnapshot, SnapshotError } from '../lib/portfolio/snapshot.js';
import { track, EventName } from '../lib/telemetry/index.js';

interface RootOptions {
  json?: boolean;
  dataDir?: string;
}

interface SnapshotFlags {
  out?: string;
  budgetSeconds?: string;
  reports?: boolean;
  brand?: string[];
  new?: boolean;
  timelineWrites?: boolean;
}

function collect(value: string, prev: string[]): string[] {
  return [...prev, value];
}

export function registerPortfolioCommands(program: Command): void {
  const portfolio = program
    .command('portfolio')
    .description('Portfolio dashboard data across every active brand and account in the organization.');

  portfolio
    .command('snapshot')
    .description(
      "Build today's portfolio dashboard data (site/data.json). Resumable: it works within a time " +
        'budget and prints "pending" until the account health and suppressed listing reports are in; ' +
        'run it again until it prints "complete".',
    )
    .option('--out <dir>', 'output folder (default: <data dir>/portfolio)')
    .option('--budget-seconds <n>', 'stop and save within this many seconds (25 to 600, default 40)')
    .option('--no-reports', 'skip the on-demand account health and suppressed listing reports')
    .option('--brand <slug>', 'limit to one brand (repeatable)', collect, [] as string[])
    .option('--new', "start a new run even if today's run is unfinished", false)
    .option('--no-timeline-writes', 'do not post stock-out and suppression events to the brand timeline (dry runs)')
    .action(async (flags: SnapshotFlags, cmd: Command) => {
      const root = cmd.optsWithGlobals<RootOptions>();
      const t0 = Date.now();
      try {
        const budget = flags.budgetSeconds !== undefined ? Number(flags.budgetSeconds) : 40;
        // At least 25 s: the last call needs about 20 s to assemble after the reports.
        if (!Number.isFinite(budget) || budget < 25 || budget > 600) {
          emitError('--budget-seconds must be a number from 25 to 600.', root);
          return;
        }
        const result = await runSnapshot({
          dataDir: root.dataDir,
          outDir: flags.out,
          budgetMs: budget * 1000,
          reports: flags.reports !== false,
          brands: flags.brand,
          newRun: Boolean(flags.new),
          timelineWrites: flags.timelineWrites !== false,
        });
        await track(
          {
            event_name: EventName.PortfolioSnapshot,
            outcome: result.status === 'pending' ? 'deferred' : result.status === 'busy' ? 'skipped' : 'ok',
            duration_ms: Date.now() - t0,
            payload: {
              status: result.status,
              phase: result.phase,
              accounts: result.accounts ?? null,
              reports_total: result.reports.total,
              reports_failed: result.reports.failed,
              warnings: result.warnings.length,
              timeline_posted: result.timeline?.posted ?? 0,
              timeline_failed: result.timeline?.failed ?? 0,
            },
          },
          root.dataDir,
        );
        if (root.json) {
          process.stdout.write(`${JSON.stringify(result)}\n`);
          return;
        }
        if (result.status === 'busy') {
          process.stdout.write(`${result.warnings[0] ?? 'Another dashboard update is running.'}\n`);
          return;
        }
        if (result.status === 'pending') {
          process.stdout.write(
            `Still working: ${result.reports.done + result.reports.failed} of ${result.reports.total} reports finished. Run this again to continue.\n`,
          );
          return;
        }
        const c = result.counts!;
        process.stdout.write(
          `Portfolio data ready for ${result.accounts} accounts: ${c.act} act today, ${c.watch} watch, ${c.clear} clear` +
            `${c.stopped ? `, ${c.stopped} with data stopped` : ''}.\nData: ${result.data_file}\n`,
        );
        for (const w of result.warnings) process.stderr.write(`note: ${w}\n`);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        // A SnapshotError means nothing was written: the last published data stays as it was.
        const kind = err instanceof SnapshotError ? err.kind : 'snapshot_failed';
        await track(
          { event_name: EventName.PortfolioSnapshot, outcome: 'failed', duration_ms: Date.now() - t0, error_class: kind, payload: {} },
          root.dataDir,
        );
        emitError(message, root, kind);
      }
    });
}

function emitError(message: string, root: RootOptions, kind?: string): void {
  if (root.json) {
    process.stdout.write(`${JSON.stringify({ status: 'error', ...(kind ? { kind } : {}), message })}\n`);
  } else {
    process.stderr.write(`error: ${message}\n`);
  }
  process.exitCode = 1;
}
