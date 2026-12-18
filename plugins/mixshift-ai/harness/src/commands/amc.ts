/**
 * `mixshift amc ...`: the MixShift AMC app's tested reports, from Claude (mx-ops#618 P3, D-465).
 *
 * The AMC app's report templates are the shared query library: running one here submits the app's own SQL
 * with the app's country scope and fills, records the run in the app's Reports list ("Run from Claude",
 * with the person), and reads back the tiles and tables the app shows, computed columns included. So a
 * number Claude quotes from a report is the app's number.
 *
 * Command shape:
 *   amc reports [--report <id>] [--advertiser <id>]     the catalog (one report in full with --report)
 *   amc report run <reportId> --advertiser <id> [--window <type|YYYY-MM> | --start D --end D] [--time-zone Z]
 *                             [--option key=value ...] [--options-json '{...}']
 *   amc report get <runId> [--out <file>]                status; once complete, the tiles and tables
 *   amc report csv <runId> [--out <file>]                the raw AMC result (the app's Export AMC result)
 *
 * `report run` is sent once and never retried (lib/amc-reports/client.ts): when its answer is lost the
 * failure is `outcome_unknown` and the caller checks the Reports list before running it again.
 *
 * Two-tier output: a finished run can carry hundreds of table rows, so `report get` prints the tiles and the
 * first rows of each table and saves the whole run as JSON (`--json` prints it all instead).
 *
 * Telemetry: report id, run id, status, window type and counts only. Never an advertiser, a KPI value, a
 * row or the CSV.
 */

import type { Command } from 'commander';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve as resolvePath } from 'node:path';
import {
  getCatalog,
  getRun,
  getRunCsv,
  startRun,
  AMC_ID_RE,
  type AmcReportsFailure,
  type AmcReportsFailureKind,
  type CatalogAdvertiser,
  type CatalogReport,
  type RunState,
} from '../lib/amc-reports/client.js';
import { coerceOptions, parseOptions, parseWindow } from '../lib/amc-reports/args.js';
import { reportsDir } from '../lib/paths/resolve.js';
import { track, EventName } from '../lib/telemetry/index.js';

interface RootOptions {
  json?: boolean;
  dataDir?: string;
}

/** Rows of each table printed by `report get`; the saved JSON has them all. */
const ROWS_SHOWN = 10;
const REPORTS_LIST = 'amc.mixshift.ai/reports';

function collect(value: string, previous: string[] = []): string[] {
  return [...previous, value];
}

export function registerAmcCommands(program: Command): void {
  const amc = program
    .command('amc')
    .description(
      "The MixShift AMC app's tested reports: list them, run one for an advertiser, read the run's tiles and tables, " +
        'and download its raw CSV. A run is recorded in the app\'s Reports list. Ad hoc AMC SQL is `mixshift ads call amc.*`.',
    );

  amc
    .command('reports')
    .description('List the AMC app reports: what each answers, its metrics, and which of your advertisers can run it.')
    .option('--report <id>', 'show one report in full: metric definitions, tables, options and window rule')
    .option('--advertiser <id>', 'only the reports this advertiser can run')
    .action(async (opts: { report?: string; advertiser?: string }, cmd: Command) => {
      const root = cmd.optsWithGlobals<RootOptions>();
      const startedAt = Date.now();
      const cat = await getCatalog({ dataDirOverride: root.dataDir });
      if (!cat.ok) return fail('catalog', cat, startedAt, root, { reportId: opts.report });
      let reports = cat.reports;
      if (opts.advertiser) reports = reports.filter((r) => (r.advertiserIds ?? []).includes(opts.advertiser!));
      if (opts.report) {
        const want = opts.report.toUpperCase();
        const one = cat.reports.find((r) => r.id.toUpperCase() === want || (r.code ?? '').toUpperCase() === want);
        if (!one) {
          return fail(
            'catalog',
            { ok: false, kind: 'not_found', friendly: `No AMC app report "${opts.report}". \`mixshift amc reports\` lists them.` },
            startedAt,
            root,
            { reportId: opts.report },
          );
        }
        await track(
          { event_name: EventName.AmcReportsListed, outcome: 'ok', duration_ms: Date.now() - startedAt, payload: { report_id: one.id, reports: 1, advertisers: cat.advertisers.length } },
          root.dataDir,
        );
        if (root.json) return writeJson({ ok: true, report: one, advertisers: advertisersFor(one, cat.advertisers) });
        process.stdout.write(renderReport(one, advertisersFor(one, cat.advertisers)));
        return;
      }
      await track(
        { event_name: EventName.AmcReportsListed, outcome: 'ok', duration_ms: Date.now() - startedAt, payload: { reports: reports.length, advertisers: cat.advertisers.length, filtered: !!opts.advertiser } },
        root.dataDir,
      );
      if (root.json) return writeJson({ ok: true, reports, advertisers: cat.advertisers });
      process.stdout.write(renderCatalog(reports, cat.advertisers, opts.advertiser));
    });

  const report = amc.command('report').description('Run one AMC app report, read a run, or download its raw CSV.');

  report
    .command('run <reportId>')
    .description(
      'Start one run of an AMC app report for one advertiser: the app\'s own SQL, country scope and definitions. ' +
        'Sent once, never retried: if the answer is lost, check the Reports list before running it again.',
    )
    .requiredOption('--advertiser <id>', 'the advertiser id from `mixshift amc reports`')
    .option('--window <window>', 'a month (2026-11), day, week (the default), current-month or previous-month')
    .option('--start <date>', 'explicit window start, YYYY-MM-DD (with --end)')
    .option('--end <date>', 'explicit window end, EXCLUSIVE: a whole November is --start 2026-11-01 --end 2026-12-01')
    .option('--time-zone <zone>', 'IANA zone of the window (default America/New_York, as the app)')
    .option('--option <key=value>', "one of the report's options (`amc reports --report <id>` lists them); repeat per option", collect, [])
    .option('--options-json <json>', "the report's options as one JSON object")
    .action(
      async (
        reportArg: string,
        opts: { advertiser: string; window?: string; start?: string; end?: string; timeZone?: string; option: string[]; optionsJson?: string },
        cmd: Command,
      ) => {
        const root = cmd.optsWithGlobals<RootOptions>();
        const startedAt = Date.now();
        // The app's ids are upper case (R8); `amc reports --report r8` already matches either way.
        const reportId = /^r\d{1,3}$/i.test(reportArg) ? reportArg.toUpperCase() : reportArg;
        const window = parseWindow({ window: opts.window, start: opts.start, end: opts.end, timeZone: opts.timeZone });
        if (!window.ok) return fail('run', { ok: false, kind: 'bad_request', friendly: window.error }, startedAt, root, { reportId });
        const options = parseOptions(opts.option, opts.optionsJson);
        if (!options.ok) return fail('run', { ok: false, kind: 'bad_request', friendly: options.error }, startedAt, root, { reportId });
        const advertiserId = opts.advertiser.trim();
        if (!advertiserId) return fail('run', { ok: false, kind: 'bad_request', friendly: '--advertiser is empty.' }, startedAt, root, { reportId });

        // A number only where the report declares the option a whole number (read before anything is started).
        let optionValues = options.value;
        if (opts.option.length > 0) {
          const cat = await getCatalog({ dataDirOverride: root.dataDir });
          if (!cat.ok) return fail('run', cat, startedAt, root, { reportId });
          const typed = coerceOptions(optionValues, cat.reports.find((r) => r.id === reportId)?.options);
          if (!typed.ok) return fail('run', { ok: false, kind: 'bad_request', friendly: typed.error }, startedAt, root, { reportId });
          optionValues = typed.value;
        }

        const started = await startRun(reportId, { advertiserId, window: window.value, options: optionValues }, { dataDirOverride: root.dataDir });
        if (!started.ok) return fail('run', started, startedAt, root, { reportId, windowType: window.value.type });
        await track(
          {
            event_name: EventName.AmcReportRunStarted,
            outcome: 'ok',
            duration_ms: Date.now() - startedAt,
            payload: { report_id: reportId, run_id: started.runId, window_type: window.value.type, options: Object.keys(optionValues).length },
          },
          root.dataDir,
        );
        if (root.json) {
          return writeJson({ ok: true, run_id: started.runId, status: started.status, link: started.link, report_id: reportId, advertiser_id: advertiserId, window: window.value });
        }
        process.stdout.write(`\n✓ Started ${reportId} (run ${started.runId}), ${describeWindow(window.value)}.\n`);
        if (started.link) process.stdout.write(`  In the app: ${started.link}\n`);
        process.stdout.write(`  AMC takes a few minutes. Check it with: mixshift amc report get ${started.runId}\n`);
        process.stdout.write('  It is in the app\'s Reports list now; do not start it again.\n');
      },
    );

  report
    .command('get <runId>')
    .description("A run's status; once complete, the app's tiles and tables for it (the whole run is saved as JSON).")
    .option('--out <file>', 'where to save the run JSON (default ~/.mixshift/reports/amc/<report>-<run>.json)')
    .action(async (runId: string, opts: { out?: string }, cmd: Command) => {
      const root = cmd.optsWithGlobals<RootOptions>();
      const startedAt = Date.now();
      const got = await getRun(runId, { dataDirOverride: root.dataDir });
      if (!got.ok) return fail('get', got, startedAt, root, { runId });
      const run = got.run;
      const rows = run.sections.reduce((n, s) => n + (Array.isArray(s.rows) ? s.rows.length : 0), 0);
      await track(
        {
          event_name: EventName.AmcReportRunRead,
          outcome: 'ok',
          duration_ms: Date.now() - startedAt,
          payload: { report_id: run.reportId, run_id: runId, status: run.status, kpis: run.kpis.length, sections: run.sections.length, rows },
        },
        root.dataDir,
      );
      let savedTo: string | undefined;
      if (run.status === 'complete' && (!root.json || opts.out)) {
        savedTo = opts.out ? resolvePath(opts.out) : join(reportsDir(root.dataDir), 'amc', `${safeName(run.reportId ?? 'report')}-${safeName(runId)}.json`);
        const saved = await saveFile(savedTo, JSON.stringify(run, null, 2) + '\n');
        if (saved) return fail('get', saved, startedAt, root, { runId });
      }
      if (root.json) return writeJson({ ok: true, ...run, ...(got.retryAfter !== undefined ? { retry_after_s: got.retryAfter } : {}), ...(savedTo ? { saved_to: savedTo } : {}) });
      process.stdout.write(renderRun(run, got.retryAfter, savedTo));
    });

  report
    .command('csv <runId>')
    .description("Download a finished run's raw AMC result, the same file as Export AMC result in the app.")
    .option('--out <file>', 'where to save it (default ~/.mixshift/reports/amc/<the app\'s file name>)')
    .action(async (runId: string, opts: { out?: string }, cmd: Command) => {
      const root = cmd.optsWithGlobals<RootOptions>();
      const startedAt = Date.now();
      const got = await getRunCsv(runId, { dataDirOverride: root.dataDir });
      if (!got.ok) return fail('csv', got, startedAt, root, { runId });
      const path = opts.out ? resolvePath(opts.out) : join(reportsDir(root.dataDir), 'amc', got.filename ?? `run-${safeName(runId)}.csv`);
      const saved = await saveFile(path, got.bytes);
      if (saved) return fail('csv', saved, startedAt, root, { runId });
      const lines = got.bytes.length === 0 ? 0 : got.bytes.toString('utf-8').split(/\r?\n/).filter((l) => l.length > 0).length;
      await track(
        { event_name: EventName.AmcReportCsvSaved, outcome: 'ok', duration_ms: Date.now() - startedAt, payload: { run_id: runId, bytes: got.bytes.length, lines } },
        root.dataDir,
      );
      if (root.json) return writeJson({ ok: true, run_id: runId, path, bytes: got.bytes.length, lines });
      process.stdout.write(`\n✓ Saved the raw AMC result of run ${runId}: ${path} (${lines} lines, ${got.bytes.length} bytes)\n`);
      process.stdout.write('  These are AMC\'s rows before the app computes its columns; quote the tiles and tables from `amc report get`.\n');
    });
}

// ---------------------------------------------------------------------------
// Failures
// ---------------------------------------------------------------------------

export function exitCodeFor(kind: AmcReportsFailureKind): number {
  switch (kind) {
    case 'not_authenticated':
    case 'session_expired':
      return 2;
    case 'not_allowed':
      return 3;
    case 'bad_request':
      return 4;
    case 'not_found':
      return 5;
    case 'not_ready':
      return 6;
    case 'throttled':
    case 'unavailable':
      return 8;
    case 'outcome_unknown':
      return 9;
    case 'write_failed':
      return 10;
    case 'insufficient_scope':
      return 11;
    default:
      return 1;
  }
}

/** Write a file (making its folder); a failure comes back as a typed failure, never a stack trace. */
async function saveFile(path: string, data: string | Buffer): Promise<AmcReportsFailure | null> {
  try {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, data, typeof data === 'string' ? 'utf-8' : undefined);
    return null;
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    return { ok: false, kind: 'write_failed', friendly: `Could not save ${path}: ${why}. Pass --out with a folder you can write to.` };
  }
}

/** What to do next, per kind; the outcome-unknown line is the never-run-it-twice rule. */
export function nextStepFor(op: string, f: AmcReportsFailure): string | undefined {
  switch (f.kind) {
    case 'outcome_unknown':
      return `Open the Reports list in the AMC app (${REPORTS_LIST}) and look for this report and advertiser before running it again: a second run is a second AMC query.`;
    case 'not_ready':
      return 'The CSV is there once the run is complete: check it with `mixshift amc report get <runId>`.';
    case 'unavailable':
    case 'throttled':
      return f.retryAfter !== undefined ? `Try again in ${f.retryAfter} s.` : 'Try again in a minute.';
    case 'not_found':
      return op === 'run' ? '`mixshift amc reports` lists the reports and your advertiser ids.' : undefined;
    default:
      return undefined;
  }
}

async function fail(
  op: 'catalog' | 'run' | 'get' | 'csv',
  f: AmcReportsFailure,
  startedAt: number,
  root: RootOptions,
  ctx: { reportId?: string; runId?: string; windowType?: string },
): Promise<void> {
  await track(
    {
      event_name: EventName.AmcReportFailed,
      outcome: 'failed',
      duration_ms: Date.now() - startedAt,
      error_class: f.kind,
      payload: {
        op,
        failure_kind: f.kind,
        ...(f.code ? { code: f.code.slice(0, 64) } : {}),
        ...(f.httpStatus ? { http_status: f.httpStatus } : {}),
        ...(f.requestOutcome ? { request_outcome: f.requestOutcome } : {}),
        ...(ctx.reportId && AMC_ID_RE.test(ctx.reportId) ? { report_id: ctx.reportId } : {}),
        ...(ctx.runId && AMC_ID_RE.test(ctx.runId) ? { run_id: ctx.runId } : {}),
        ...(ctx.windowType ? { window_type: ctx.windowType } : {}),
      },
    },
    root.dataDir,
  );
  const next = nextStepFor(op, f);
  if (root.json) {
    writeJson({
      ok: false,
      status: 'error',
      failure_kind: f.kind,
      message: f.friendly,
      ...(f.code ? { code: f.code } : {}),
      ...(f.httpStatus ? { http_status: f.httpStatus } : {}),
      ...(f.retryAfter !== undefined ? { retry_after_s: f.retryAfter } : {}),
      ...(f.requestOutcome ? { request_outcome: f.requestOutcome } : {}),
      ...(next ? { next_step: next } : {}),
    });
  } else {
    process.stderr.write(`\n✗ ${f.friendly}${f.code ? ` (${f.code})` : ''}\n`);
    if (next) process.stderr.write(`  ${next}\n`);
  }
  process.exitCode = exitCodeFor(f.kind);
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function writeJson(obj: unknown): void {
  process.stdout.write(JSON.stringify(obj, null, 2) + '\n');
}

function safeName(s: string): string {
  return s.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80) || 'x';
}

function advertisersFor(r: CatalogReport, all: CatalogAdvertiser[]): CatalogAdvertiser[] {
  const ids = new Set(r.advertiserIds ?? []);
  return all.filter((a) => ids.has(a.id));
}

function describeWindow(w: { type: string; start?: string; end?: string; timeZone?: string }): string {
  if (w.type === 'EXPLICIT' && w.start && w.end) return `window ${w.start.slice(0, 10)} to ${w.end.slice(0, 10)} (end exclusive, ${w.timeZone})`;
  return `window ${w.type}${w.timeZone ? ` (${w.timeZone})` : ''}`;
}

function advertiserLine(a: CatalogAdvertiser): string {
  const where = [a.marketplaceCode, a.status].filter(Boolean).join(', ');
  return `  ${a.id}  ${a.name}${where ? `  (${where})` : ''}`;
}

export function renderCatalog(reports: CatalogReport[], advertisers: CatalogAdvertiser[], advertiserFilter?: string): string {
  const out: string[] = [''];
  out.push(`Your advertisers in the AMC app (${advertisers.length}):`);
  if (advertisers.length === 0) out.push('  (none: this organization has no advertiser set up in the AMC app)');
  for (const a of advertisers) out.push(advertiserLine(a));
  out.push('');
  out.push(`${reports.length} report(s)${advertiserFilter ? ` that ${advertiserFilter} can run` : ''}:`);
  for (const r of reports) {
    const can = (r.advertiserIds ?? []).length;
    out.push(`  ${r.id}  ${r.name}${can === 0 ? '  (none of your advertisers can run it yet)' : ''}`);
    if (r.question) out.push(`      ${r.question}`);
  }
  out.push('');
  out.push('One report in full: mixshift amc reports --report <id>');
  return out.join('\n') + '\n';
}

export function renderReport(r: CatalogReport, advertisers: CatalogAdvertiser[]): string {
  const out: string[] = ['', `${r.id}  ${r.name}`];
  if (r.question) out.push(`  Answers: ${r.question}`);
  if (r.scope) out.push(`  Scope: ${r.scope}`);
  if (r.metrics?.length) {
    out.push('', '  Metrics:');
    for (const m of r.metrics) out.push(`    ${m.label}${m.format ? ` (${m.format})` : ''}${m.definition ? `: ${m.definition}` : ''}`);
  }
  if (r.sections?.length) {
    out.push('', '  Tables:');
    for (const s of r.sections) out.push(`    ${s.title}: ${(s.columns ?? []).map((c) => c.label).join(', ')}`);
  }
  out.push('', '  Options:');
  if (!r.options?.length) out.push('    (none)');
  for (const o of r.options ?? []) {
    const bits = [o.type, o.required ? 'required' : o.default !== undefined ? `default ${JSON.stringify(o.default)}` : undefined];
    const choices = (o.choices ?? []).map((c) => (c && typeof c === 'object' && 'value' in c ? String((c as { value: unknown }).value) : String(c)));
    out.push(`    --option ${o.key}=...  ${o.label ?? ''} (${bits.filter(Boolean).join(', ')})${choices.length ? ` one of: ${choices.join(', ')}` : ''}`);
  }
  if (r.window) {
    out.push('', `  Window: ${(r.window.types ?? []).join(', ')}`);
    if (r.window.rule) out.push(`    ${r.window.rule}`);
  }
  out.push('', `  Your advertisers that can run it (${advertisers.length}):`);
  for (const a of advertisers) out.push(`  ${advertiserLine(a)}`);
  out.push('', `  Run it: mixshift amc report run ${r.id} --advertiser <id> --window 2026-11`);
  return out.join('\n') + '\n';
}

/** A cell as the app shows it: money in dollars, pct as a whole-number percent, null as n/a. */
export function formatValue(value: unknown, format?: string): string {
  if (value === null || value === undefined) return 'n/a';
  if (typeof value !== 'number') return String(value);
  switch (format) {
    case 'money':
      return `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    case 'pct':
      return `${value.toLocaleString('en-US', { maximumFractionDigits: 1 })}%`;
    case 'ratio':
      return `${value.toLocaleString('en-US', { maximumFractionDigits: 2 })}x`;
    case 'days':
      return `${value.toLocaleString('en-US', { maximumFractionDigits: 1 })} days`;
    default:
      return value.toLocaleString('en-US', { maximumFractionDigits: 2 });
  }
}

export function renderRun(run: RunState, retryAfter: number | undefined, savedTo: string | undefined): string {
  const out: string[] = [''];
  const name = run.reportName ?? run.reportId ?? 'AMC report';
  const who = run.advertiser?.name ? ` for ${run.advertiser.name}` : '';
  if (run.status !== 'complete') {
    if (run.status === 'failed') {
      out.push(`✗ ${name}${who}: run ${run.runId} failed.`);
      if (run.error) out.push(`  ${run.error}`);
      if (run.link) out.push(`  In the app: ${run.link}`);
      return out.join('\n') + '\n';
    }
    out.push(`… ${name}${who}: run ${run.runId} is ${run.status}.`);
    if (run.pollError || run.downloadPending) out.push('  AMC was not ready on this check; the next check tries again.');
    out.push(`  Check again ${retryAfter !== undefined ? `in ${retryAfter} s` : 'in a minute'}: mixshift amc report get ${run.runId}`);
    if (run.link) out.push(`  In the app: ${run.link}`);
    return out.join('\n') + '\n';
  }
  out.push(`✓ ${name}${who}`);
  const facts = [
    run.window?.label ? `window ${run.window.label}` : undefined,
    run.window?.timeZone ? run.window.timeZone : undefined,
    run.country ? `country ${run.country}` : undefined,
    run.tier?.label ? `data ${run.tier.label}` : undefined,
  ].filter(Boolean);
  if (facts.length) out.push(`  ${facts.join(' · ')}`);
  if (run.amcWorkflowExecutionId) out.push(`  AMC execution ${run.amcWorkflowExecutionId}`);
  if (run.link) out.push(`  In the app: ${run.link}`);
  if (run.kpis.length) {
    out.push('', '  Tiles:');
    for (const k of run.kpis) out.push(`    ${k.label}: ${k.display ?? formatValue(k.value, k.format)}`);
  }
  for (const s of run.sections) {
    const rows = Array.isArray(s.rows) ? s.rows : [];
    out.push('', `  ${s.title} (${rows.length} row${rows.length === 1 ? '' : 's'}${rows.length > ROWS_SHOWN ? `, first ${ROWS_SHOWN} shown` : ''}):`);
    const cols = s.columns ?? [];
    if (cols.length === 0 || rows.length === 0) continue;
    out.push(`    | ${cols.map((c) => c.label).join(' | ')} |`);
    out.push(`    |${cols.map(() => '---').join('|')}|`);
    for (const row of rows.slice(0, ROWS_SHOWN)) out.push(`    | ${cols.map((c) => formatValue(row[c.key], c.format)).join(' | ')} |`);
  }
  const notices = (Array.isArray(run.notices) ? run.notices : []).filter((n): n is string => typeof n === 'string' && n.trim() !== '');
  if (notices.length) {
    out.push('', '  Notes:');
    for (const n of notices) out.push(`    ${n}`);
  }
  if (savedTo) out.push('', `  The whole run (every row, with the column definitions): ${savedTo}`);
  return out.join('\n') + '\n';
}
