/**
 * `mixshift prefetch --brand <slug> --skill <id> [--date <yyyy-mm-dd>]`
 *
 * Runs the SQL batches declared in `skills/<id>/skill.manifest.yaml`
 * against the warehouse and writes the data artifacts under
 * `~/.mixshift/clients/<brand>/runs/<skill>/<date>/`.
 *
 * Outputs (chat-friendly text by default, JSON when `--json` is set):
 *   - The artifact directory path
 *   - Per-query status (ok / failed / missing_params)
 *   - Queries that returned 0 rows; an all-empty run replaces the
 *     "Prefetch complete" line with a NO DATA line (mx-ops#44)
 *   - Total duration
 */

import type { Command } from 'commander';
import { runPrefetch, type PrefetchResult } from '../lib/prefetch/runner.js';

interface RootOptions {
  json?: boolean;
  dataDir?: string;
}

interface PrefetchCommandOptions {
  brand: string;
  skill: string;
  date: string;
  param?: string[];
}

export function registerPrefetchCommand(program: Command): void {
  program
    .command('prefetch')
    .description(
      'Run a skill\'s SQL batches against the warehouse and write data artifacts.',
    )
    .requiredOption('--brand <slug>', 'brand slug (must be onboarded)')
    .requiredOption('--skill <skill-id>', 'skill ID (subdirectory under skills/)')
    .option('--date <yyyy-mm-dd>', 'run date (default: today)', todayISO())
    .option(
      '--param <name=value>',
      'override a standard param (repeatable). Values are JSON-parsed if ' +
        'possible — pass `--param lookback_days=7` for an int.',
      collectParam,
      [] as string[],
    )
    .action(async (opts: PrefetchCommandOptions, cmd: Command) => {
      const root = cmd.optsWithGlobals<RootOptions>();
      try {
        const paramOverrides = parseParamOverrides(opts.param ?? []);
        const result = await runPrefetch({
          brand: opts.brand,
          skill: opts.skill,
          runDate: opts.date,
          dataDirOverride: root.dataDir,
          paramOverrides,
        });
        renderResult(result, !!root.json);
        process.exitCode = exitCodeFor(result);
        return;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (root.json) {
          process.stdout.write(
            JSON.stringify({ status: 'error', message }, null, 2) + '\n',
          );
        } else {
          process.stderr.write(`error: ${message}\n`);
        }
        process.exitCode = 1;
        return;
      }
    });
}

function todayISO(): string {
  return new Date().toISOString().slice(0, 10);
}

function collectParam(value: string, prev: string[]): string[] {
  return prev.concat([value]);
}

function parseParamOverrides(pairs: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const pair of pairs) {
    const eq = pair.indexOf('=');
    if (eq <= 0) {
      throw new Error(
        `--param expects name=value, got "${pair}". Example: --param lookback_days=7`,
      );
    }
    const name = pair.slice(0, eq);
    const rawVal = pair.slice(eq + 1);
    // Try JSON first so `--param lookback_days=7` becomes int 7, then
    // `--param seller_id_list=[1,2,3]` becomes a number array. Fall back
    // to raw string.
    try {
      out[name] = JSON.parse(rawVal);
    } catch {
      out[name] = rawVal;
    }
  }
  return out;
}

/**
 * One actionable reason for an all-empty prefetch (mx-ops#44). The harness
 * cannot tell client-side WHICH of these applies, so it names them in the
 * order a user can check them, and tells the agent to stop and report.
 */
export const ALL_EMPTY_REASON =
  'Nothing to analyze: stop and tell the user this pull found no data before any analysis. ' +
  'Check, in order: the brand and account are right; the date window covers days with activity ' +
  '(try a wider --param lookback_days); the data source is activated and has been pulled for this ' +
  'account; the account type carries this data (e.g. Seller vs Vendor). If all hold, the account ' +
  'genuinely has no rows for this window.';

/** Exported for tests (mx-ops#44 render checks). */
export function renderResult(result: PrefetchResult, json: boolean): void {
  if (json) {
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    return;
  }

  const okCount = result.queries.filter((q) => q.status === 'ok').length;
  const failedCount = result.queries.filter((q) => q.status === 'failed').length;
  const deferredCount = result.queries.filter((q) => q.status === 'deferred').length;

  const countsLine =
    `${okCount} ok` +
    (failedCount > 0 ? `, ${failedCount} failed` : '') +
    (deferredCount > 0 ? `, ${deferredCount} deferred` : '');

  // mx-ops#44: an all-empty run must never read as "complete". The headline
  // says no data was found, and the reason line tells the agent to stop.
  const headline = result.all_empty
    ? `\n⚠ Prefetch found NO DATA — ${result.skill_id} for ${result.brand_slug} (${result.run_date}): ` +
      `every query that ran returned 0 rows\n` +
      `  - ${ALL_EMPTY_REASON}\n`
    : `\n✓ Prefetch complete — ${result.skill_id} for ${result.brand_slug} (${result.run_date})\n`;

  process.stdout.write(
    headline +
      `  - queries: ${countsLine}\n` +
      `  - duration: ${result.total_duration_ms} ms\n` +
      `  - data.json: ${result.artifact_paths.data_json_path}\n` +
      `  - data.md:   ${result.artifact_paths.data_md_path}\n`,
  );

  // Sub-brand label lens: say loudly which numbers are label-scoped and which
  // are not (design §11 — never silently attribute account-wide, dropped, or
  // unproven rows to a sub-brand). Only present for bound brands. Every
  // outcome here is EVIDENCE-based (resolved from what the query actually
  // returned), never a pre-query claim — see lib/binding/lens.ts.
  if (result.label_lens) {
    const lens = result.label_lens;
    process.stdout.write(
      `\n  Sub-brand label lens:\n` +
        (lens.applied.length > 0
          ? `    ✓ label-scoped (confirmed applied): ${lens.applied.join(', ')}\n`
          : ''),
    );
    if (lens.dropped.length > 0) {
      process.stdout.write(
        `    ⚠ DROPPED (the gateway did not honor this label filter; these rows are ` +
          `ACCOUNT-WIDE despite "${result.brand_slug}"'s binding; flag to MixShift ops): ` +
          `${lens.dropped.join(', ')}\n`,
      );
    }
    if (lens.unverified.length > 0) {
      process.stdout.write(
        `    ⚠ UNVERIFIED (the gateway did not confirm the filter applied; treat as NOT ` +
          `proven label-scoped): ${lens.unverified.join(', ')}\n`,
      );
    }
    if (lens.query_failed.length > 0) {
      process.stdout.write(
        `    ⊘ no scoping claim (query failed or was deferred): ${lens.query_failed.join(', ')}\n`,
      );
    }
    if (lens.account_wide.length > 0) {
      process.stdout.write(
        `    ⚠ ACCOUNT-WIDE (no label filter exists for these — do not attribute ` +
          `their numbers to "${result.brand_slug}"): ${lens.account_wide.join(', ')}\n`,
      );
    }
    if (lens.missing_label_value.length > 0) {
      process.stdout.write(
        `    ⚠ ACCOUNT-WIDE (binding lacks that side's label value — add it to ` +
          `context.yaml to scope these): ${lens.missing_label_value.join(', ')}\n`,
      );
    }
  }
  if (result.lens_warnings.length > 0) {
    process.stdout.write('\n  Lens warnings:\n');
    for (const w of result.lens_warnings) process.stdout.write(`    ⚠ ${w}\n`);
  }

  // List queries that returned 0 rows (mx-ops#44). On a normal run where
  // every query has rows this prints nothing, so that output is unchanged.
  if (result.empty_queries.length > 0) {
    process.stdout.write(
      result.all_empty
        ? '\n  Empty queries (0 rows — all of them):\n'
        : '\n  Empty queries (returned 0 rows):\n',
    );
    for (const id of result.empty_queries) process.stdout.write(`    ∅ ${id}\n`);
  }

  // List failed queries explicitly — skill needs to know what's broken
  // before composing the report.
  const failures = result.queries.filter((q) => q.status === 'failed');
  if (failures.length > 0) {
    process.stdout.write('\n  Failed queries:\n');
    for (const f of failures) {
      process.stdout.write(`    ✗ ${f.id}: ${f.error ?? 'unknown'}\n`);
    }
  }

  // List deferred queries — these aren't broken, they need the skill model
  // to supply cross-query / conditional params on a follow-up call.
  const deferrals = result.queries.filter((q) => q.status === 'deferred');
  if (deferrals.length > 0) {
    process.stdout.write('\n  Deferred queries (skill provides params on follow-up):\n');
    for (const d of deferrals) {
      const missing = d.missing_params?.join(', ') ?? '(unknown)';
      process.stdout.write(`    ⊘ ${d.id}: needs ${missing}\n`);
    }
  }
  process.stdout.write('\n');
}

function exitCodeFor(result: PrefetchResult): number {
  // 0 = all queries succeeded (deferred queries are not failures)
  // 2 = at least one real query failed (artifacts still written for inspection)
  // Deferred-only runs exit 0 since the skill knows how to handle them.
  // All-empty runs also exit 0 (the query layer worked); the NO DATA
  // headline and `all_empty` in --json are the signal (mx-ops#44).
  return result.partial_failure ? 2 : 0;
}
