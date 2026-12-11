/**
 * Command-level tests for `mixshift amazon report start|run`, focused on the
 * SQP (GET_BRAND_ANALYTICS_SEARCH_QUERY_PERFORMANCE_REPORT) reportOptions.asin
 * requirement and the `report run` auto-batch/merge path.
 *
 * Amazon REQUIRES reportOptions.asin for SQP; omitting it lets Amazon accept
 * the createReport call and then FATAL it during processing, with no useful
 * error (confirmed live against a beta user's account). These tests pin:
 *   (a) `report run` splits a long ASIN list into multiple startReport calls
 *       (one per <=200-char chunk) and merges the resulting documents;
 *   (b) `report run` fails fast (before any network call) when asin is
 *       missing;
 *   (c) `report start` fails fast on BOTH a missing asin and an oversize
 *       asin (it cannot split a request across multiple report pulls);
 *   (d) a non-SQP `report run` (and an SQP run whose asin already fits in
 *       one chunk) is completely unaffected — still exactly one
 *       startReport + one streamReportDocumentToFile call;
 *   (e) a terminal failure partway through the auto-batch loop reports which
 *       chunk failed and which run_ids already completed, and writes no
 *       output file.
 *
 * The SP-API client functions are mocked (no network, no credentials); the
 * pure helpers (chunkAsinList, mergeSqpDocuments, isReportFailure,
 * exitCodeForKind, throttleBackoffMs, the SQP_* constants) stay real via
 * importOriginal, so the chunking/merge math under test is the real
 * implementation, not a stub.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Command } from 'commander';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { registerAmazonCommands, reportRunIdArgument } from './amazon.js';
import { InvalidOptionValueError } from '../lib/errors.js';
import { handleTopLevelError } from '../lib/cli/top-level-error.js';
import {
  startReport,
  pollReport,
  getReportDocument,
  getReportDocumentMeta,
  streamReportDocumentToFile,
  chunkAsinList,
  type StartReportInput,
} from '../lib/amazon/reports.js';
import { track } from '../lib/telemetry/index.js';
import { EventName } from '../lib/telemetry/events.js';

/** Pull the payload of the report.started track() call (the last one, so the
 *  SQP chunked path returns the most recent chunk's). */
function reportStartedPayloads(): any[] {
  return vi
    .mocked(track)
    .mock.calls.filter((c) => (c[0] as any)?.event_name === EventName.ReportStarted)
    .map((c) => (c[0] as any).payload);
}

/** Pull the payloads of any report.failed track() calls. */
function reportFailedPayloads(): any[] {
  return vi
    .mocked(track)
    .mock.calls.filter((c) => (c[0] as any)?.event_name === EventName.ReportFailed)
    .map((c) => (c[0] as any).payload);
}

const SQP_TYPE = 'GET_BRAND_ANALYTICS_SEARCH_QUERY_PERFORMANCE_REPORT';

/** A run id in the gateway's shape (a UUID): `report poll|get` refuse anything else. */
const RUN_UUID = '0b6f4c1e-7d2a-4f3b-9c8e-5a1d2e3f4a5b';

vi.mock('../lib/amazon/reports.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/amazon/reports.js')>();
  return {
    ...actual, // keep chunkAsinList / mergeSqpDocuments / isReportFailure / exitCodeForKind / throttleBackoffMs / SQP_* real
    listMerchants: vi.fn(),
    startReport: vi.fn(),
    pollReport: vi.fn(),
    getReportDocument: vi.fn(),
    getReportDocumentMeta: vi.fn(),
    streamReportDocumentToFile: vi.fn(),
  };
});

vi.mock('../lib/telemetry/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/telemetry/index.js')>();
  return {
    ...actual, // keep EventName real
    track: vi.fn(async () => {}),
  };
});

/** Mirror the cli.ts wiring `amazon` hangs off in production. */
function buildProgram(): Command {
  const program = new Command();
  program.exitOverride(); // throw CommanderError instead of process.exit
  program.configureOutput({ writeOut: () => {}, writeErr: () => {} });
  program
    .option('--json', 'emit machine-readable JSON to stdout', false)
    .option('--data-dir <path>', 'override MIXSHIFT_DATA_DIR');
  registerAmazonCommands(program);
  return program;
}

async function runCli(...args: string[]): Promise<void> {
  await buildProgram().parseAsync(['node', 'mixshift', ...args]);
}

function makeAsins(n: number): string[] {
  return Array.from({ length: n }, (_, i) => `B0${String(i).padStart(8, '0')}`);
}

let tmpDir: string;
let stdoutChunks: string[];
let stderrChunks: string[];
let exitCodeBefore: typeof process.exitCode;

beforeEach(async () => {
  vi.clearAllMocks();
  exitCodeBefore = process.exitCode;
  process.exitCode = undefined;
  stdoutChunks = [];
  stderrChunks = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown): boolean => {
    stdoutChunks.push(String(chunk));
    return true;
  });
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown): boolean => {
    stderrChunks.push(String(chunk));
    return true;
  });
  tmpDir = await mkdtemp(join(tmpdir(), 'mx-amazon-cmd-'));
});

afterEach(async () => {
  vi.restoreAllMocks();
  process.exitCode = exitCodeBefore;
  await rm(tmpDir, { recursive: true, force: true });
});

const stdoutText = (): string => stdoutChunks.join('');
const lastJson = (): any => JSON.parse(stdoutText());

// ---------------------------------------------------------------------------
// report start — SQP preflight
// ---------------------------------------------------------------------------

describe('report start — SQP asin preflight', () => {
  it('fails fast when reportOptions.asin is missing, before any network call', async () => {
    await runCli('amazon', 'report', 'start', '--type', SQP_TYPE, '--json');

    expect(startReport).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
    const result = lastJson();
    expect(result.status).toBe('error');
    expect(result.message).toMatch(/reportOptions\.asin/);
  });

  it('fails fast when reportOptions.asin exceeds the 200-char cap', async () => {
    const asins = makeAsins(25); // 25*10 + 24 separators = 274 chars, over the cap
    await runCli(
      'amazon',
      'report',
      'start',
      '--type',
      SQP_TYPE,
      '--option',
      `asin=${asins.join(' ')}`,
      '--json',
    );

    expect(startReport).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
    const result = lastJson();
    expect(result.status).toBe('error');
    expect(result.message).toMatch(/200 characters/);
    expect(result.message).toMatch(/report run/);
  });

  it('does not gate non-SQP report types on asin at all', async () => {
    vi.mocked(startReport).mockResolvedValue({ ok: true, runId: 'run-1', status: 'IN_QUEUE' });
    await runCli('amazon', 'report', 'start', '--type', 'GET_SALES_AND_TRAFFIC_REPORT', '--json');

    expect(startReport).toHaveBeenCalledTimes(1);
    expect(process.exitCode).toBe(exitCodeBefore);
  });
});

// ---------------------------------------------------------------------------
// report start|run — an all-digit --seller-id is a warehouse id (mx-ops#88)
// ---------------------------------------------------------------------------

describe('report start|run — all-digit --seller-id', () => {
  it('report start with --seller-id 692 sends nothing and names the --legacy-seller-id rerun', async () => {
    await expect(
      runCli('amazon', 'report', 'start', '--type', 'GET_SALES_AND_TRAFFIC_REPORT', '--seller-id', '692', '--json'),
    ).rejects.toThrow('Rerun the same command with --legacy-seller-id 692 in place of --seller-id 692.');
    expect(startReport).not.toHaveBeenCalled();
  });

  it('report run with --seller-id 692 sends nothing', async () => {
    await expect(
      runCli('amazon', 'report', 'run', '--type', 'GET_SALES_AND_TRAFFIC_REPORT', '--seller-id', '692', '--out', join(tmpDir, 'x.json'), '--json'),
    ).rejects.toMatchObject({ errorClass: 'invalid_argument', valueShape: 'warehouse_id' });
    expect(startReport).not.toHaveBeenCalled();
  });

  it('report start with an AmazonSellerID still sends it as amazonSellerId', async () => {
    vi.mocked(startReport).mockResolvedValue({ ok: true, runId: 'run-1', status: 'IN_QUEUE' });
    await runCli('amazon', 'report', 'start', '--type', 'GET_SALES_AND_TRAFFIC_REPORT', '--seller-id', 'A2EUQ1WTGCTBG2', '--json');
    expect(startReport).toHaveBeenCalledTimes(1);
    expect(vi.mocked(startReport).mock.calls[0]![0].amazonSellerId).toBe('A2EUQ1WTGCTBG2');
  });

  it('report start with --legacy-seller-id 692 sends it as legacySellerId', async () => {
    vi.mocked(startReport).mockResolvedValue({ ok: true, runId: 'run-1', status: 'IN_QUEUE' });
    await runCli('amazon', 'report', 'start', '--type', 'GET_SALES_AND_TRAFFIC_REPORT', '--legacy-seller-id', '692', '--json');
    expect(startReport).toHaveBeenCalledTimes(1);
    const input = vi.mocked(startReport).mock.calls[0]![0];
    expect(input.amazonSellerId).toBeUndefined();
    expect(String(input.legacySellerId)).toBe('692');
  });
});

// ---------------------------------------------------------------------------
// report run — SQP missing asin (fail fast, before any network call)
// ---------------------------------------------------------------------------

describe('report run — SQP asin preflight', () => {
  it('fails fast when reportOptions.asin is missing, before any network call', async () => {
    await runCli(
      'amazon',
      'report',
      'run',
      '--type',
      SQP_TYPE,
      '--out',
      join(tmpDir, 'x.json'),
      '--json',
    );

    expect(startReport).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
    const result = lastJson();
    expect(result.status).toBe('error');
    expect(result.message).toMatch(/reportOptions\.asin/);
  });
});

// ---------------------------------------------------------------------------
// report run — SQP auto-batch: a long ASIN list splits into multiple pulls
// and the resulting documents are merged into one file.
// ---------------------------------------------------------------------------

describe('report run — SQP auto-batch', () => {
  it('splits a 30-ASIN list into multiple startReport calls, all other fields passed through, and merges the JSON', async () => {
    const asins = makeAsins(30);
    const fullAsinList = asins.join(' ');
    const { chunks: expectedChunks } = chunkAsinList(fullAsinList);
    expect(expectedChunks.length).toBeGreaterThanOrEqual(2); // 30 ASINs can't fit in one 200-char chunk

    const startedInputs: StartReportInput[] = [];
    const asinsByRunId = new Map<string, string>();
    let startCounter = 0;
    vi.mocked(startReport).mockImplementation(async (input) => {
      startCounter += 1;
      const runId = `run-${startCounter}`;
      startedInputs.push(input);
      asinsByRunId.set(runId, (input.reportOptions?.asin as string | undefined) ?? '');
      return { ok: true, runId, status: 'IN_QUEUE' };
    });
    vi.mocked(pollReport).mockResolvedValue({ ok: true, ready: true, status: 'DONE' });
    vi.mocked(getReportDocument).mockImplementation(async (runId: string) => {
      const asinStr = asinsByRunId.get(runId) ?? '';
      const rows = asinStr
        .split(' ')
        .filter(Boolean)
        .map((asin) => ({ asin, searchQueryData: {} }));
      const text = JSON.stringify({
        reportSpecification: {
          reportType: SQP_TYPE,
          reportOptions: { reportPeriod: 'WEEK', asin: asinStr },
        },
        dataByAsin: rows,
      });
      return {
        ok: true,
        ready: true,
        status: 'DONE',
        document: text,
        bytes: Buffer.byteLength(text, 'utf8'),
      };
    });

    const outPath = join(tmpDir, 'sqp-merged.json');
    await runCli(
      'amazon',
      'report',
      'run',
      '--seller-id',
      'A1SELLER',
      '--legacy-seller-id',
      '42',
      '--type',
      SQP_TYPE,
      '--option',
      'reportPeriod=WEEK',
      '--option',
      `asin=${fullAsinList}`,
      '--start',
      '2026-07-05',
      '--end',
      '2026-07-11',
      '--out',
      outPath,
      '--json',
    );

    // One startReport call per chunk, each carrying the expected chunk asin
    // string and every other field passed through unchanged.
    expect(startedInputs).toHaveLength(expectedChunks.length);
    startedInputs.forEach((input, i) => {
      expect(input.reportOptions?.asin).toBe(expectedChunks[i]);
      expect(input.reportOptions?.reportPeriod).toBe('WEEK');
      expect(input.amazonSellerId).toBe('A1SELLER');
      expect(input.legacySellerId).toBe('42');
      expect(input.start).toBe('2026-07-05');
      expect(input.end).toBe('2026-07-11');
      expect(input.reportType).toBe(SQP_TYPE);
    });

    // The merged file on disk: every chunk's dataByAsin concatenated, and the
    // full ASIN list rewritten into reportSpecification.
    const written = JSON.parse(await readFile(outPath, 'utf8'));
    expect(written.dataByAsin).toHaveLength(30);
    expect(written.reportSpecification.reportOptions.asin).toBe(fullAsinList);

    // Final --json envelope: run_ids/chunks/asin_count/bytes.
    const result = lastJson();
    expect(result.status).toBe('ok');
    expect(result.ready).toBe(true);
    expect(result.run_id).toBe('run-1');
    expect(result.run_ids).toEqual(startedInputs.map((_, i) => `run-${i + 1}`));
    expect(result.chunks).toBe(expectedChunks.length);
    expect(result.asin_count).toBe(30);
    expect(result.out_path).toBe(outPath);
    expect(typeof result.bytes).toBe('number');
    expect(result.bytes).toBeGreaterThan(0);
  });

  it('a terminal failure partway through reports chunk context, run_ids so far, and writes no output file', async () => {
    const asins = makeAsins(30);
    let startCounter = 0;
    vi.mocked(startReport).mockImplementation(async () => {
      startCounter += 1;
      if (startCounter === 2) {
        return {
          ok: false,
          kind: 'report_fatal',
          friendly: 'Amazon could not generate this report.',
        };
      }
      return { ok: true, runId: `run-${startCounter}`, status: 'IN_QUEUE' };
    });
    vi.mocked(pollReport).mockResolvedValue({ ok: true, ready: true, status: 'DONE' });
    vi.mocked(getReportDocument).mockResolvedValue({
      ok: true,
      ready: true,
      status: 'DONE',
      document: JSON.stringify({ reportSpecification: {}, dataByAsin: [] }),
      bytes: 2,
    });

    const outPath = join(tmpDir, 'sqp-fail.json');
    await runCli(
      'amazon',
      'report',
      'run',
      '--type',
      SQP_TYPE,
      '--option',
      `asin=${asins.join(' ')}`,
      '--out',
      outPath,
      '--json',
    );

    const result = lastJson();
    expect(result.status).toBe('error');
    expect(result.chunk).toBe(2);
    expect(result.chunks).toBeGreaterThanOrEqual(2);
    expect(result.run_ids).toEqual(['run-1']); // chunk 1 completed before chunk 2 failed
    expect(existsSync(outPath)).toBe(false);
  });

  it('when the final merge fails AFTER all chunks pulled, surfaces every completed run_id and writes no file', async () => {
    const asins = makeAsins(30);
    let startCounter = 0;
    vi.mocked(startReport).mockImplementation(async () => {
      startCounter += 1;
      return { ok: true, runId: `run-${startCounter}`, status: 'IN_QUEUE' };
    });
    vi.mocked(pollReport).mockResolvedValue({ ok: true, ready: true, status: 'DONE' });
    // Every chunk pulls fine, but the SECOND chunk's document is malformed
    // (no dataByAsin), so mergeSqpDocuments throws only after all chunks are
    // done — exercising the post-loop merge/write failure path.
    let docCounter = 0;
    vi.mocked(getReportDocument).mockImplementation(async () => {
      docCounter += 1;
      const body =
        docCounter === 2
          ? JSON.stringify({ reportSpecification: {}, notDataByAsin: true })
          : JSON.stringify({ reportSpecification: {}, dataByAsin: [] });
      return { ok: true, ready: true, status: 'DONE', document: body, bytes: 2 };
    });

    const outPath = join(tmpDir, 'sqp-merge-fail.json');
    await runCli(
      'amazon',
      'report',
      'run',
      '--type',
      SQP_TYPE,
      '--option',
      `asin=${asins.join(' ')}`,
      '--out',
      outPath,
      '--json',
    );

    expect(process.exitCode).toBe(1);
    const result = lastJson();
    expect(result.status).toBe('error');
    expect(result.failure_kind).toBe('merge_failed');
    // All chunks pulled, so every run_id must be recoverable by the user.
    expect(result.run_ids).toEqual(
      Array.from({ length: startCounter }, (_, i) => `run-${i + 1}`),
    );
    expect(result.run_ids.length).toBeGreaterThanOrEqual(2);
    expect(existsSync(outPath)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// report run — non-SQP (and SQP-fits-in-one-chunk) is entirely unaffected
// ---------------------------------------------------------------------------

describe('report run — single-report path unaffected', () => {
  it('a non-SQP report type still takes the single streaming path (one startReport, one stream call)', async () => {
    vi.mocked(startReport).mockResolvedValue({ ok: true, runId: 'run-1', status: 'IN_QUEUE' });
    vi.mocked(pollReport).mockResolvedValue({ ok: true, ready: true, status: 'DONE' });
    vi.mocked(getReportDocumentMeta).mockResolvedValue({
      ok: true,
      ready: true,
      status: 'DONE',
      document: { url: 'https://example.test/doc', compressionAlgorithm: null },
    });
    vi.mocked(streamReportDocumentToFile).mockResolvedValue({ ok: true, bytes: 1234 });

    const outPath = join(tmpDir, 'sales.json');
    await runCli(
      'amazon',
      'report',
      'run',
      '--type',
      'GET_SALES_AND_TRAFFIC_REPORT',
      '--start',
      '2026-07-01',
      '--end',
      '2026-07-07',
      '--out',
      outPath,
      '--json',
    );

    expect(startReport).toHaveBeenCalledTimes(1);
    expect(streamReportDocumentToFile).toHaveBeenCalledTimes(1);
    expect(getReportDocument).not.toHaveBeenCalled();
    const result = lastJson();
    expect(result.status).toBe('ok');
    expect(result.run_id).toBe('run-1');
    expect(result.bytes).toBe(1234);
    expect(result.chunks).toBeUndefined();
  });

  it('an SQP asin that already fits in one chunk (<=200 chars) also takes the single streaming path unchanged', async () => {
    const asins = makeAsins(10); // 10*10 + 9 = 109 chars, well under the cap
    vi.mocked(startReport).mockResolvedValue({ ok: true, runId: 'run-1', status: 'IN_QUEUE' });
    vi.mocked(pollReport).mockResolvedValue({ ok: true, ready: true, status: 'DONE' });
    vi.mocked(getReportDocumentMeta).mockResolvedValue({
      ok: true,
      ready: true,
      status: 'DONE',
      document: { url: 'https://example.test/doc', compressionAlgorithm: null },
    });
    vi.mocked(streamReportDocumentToFile).mockResolvedValue({ ok: true, bytes: 999 });

    const outPath = join(tmpDir, 'sqp-small.json');
    await runCli(
      'amazon',
      'report',
      'run',
      '--type',
      SQP_TYPE,
      '--option',
      `asin=${asins.join(' ')}`,
      '--out',
      outPath,
      '--json',
    );

    expect(startReport).toHaveBeenCalledTimes(1);
    expect(vi.mocked(startReport).mock.calls[0]![0].reportOptions?.asin).toBe(asins.join(' '));
    expect(streamReportDocumentToFile).toHaveBeenCalledTimes(1);
    expect(getReportDocument).not.toHaveBeenCalled();
    const result = lastJson();
    expect(result.status).toBe('ok');
    expect(result.bytes).toBe(999);
    expect(result.chunks).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// report.started telemetry enrichment (FF-1): the event now carries the
// window (start/end) and reportOptions so a later FATAL is diagnosable.
// ---------------------------------------------------------------------------

describe('report.started telemetry captures window + reportOptions', () => {
  it('report start (SQP) stamps report_options, start, end, and run_id', async () => {
    vi.mocked(startReport).mockResolvedValue({ ok: true, runId: 'run-1', status: 'IN_QUEUE' });

    await runCli(
      'amazon',
      'report',
      'start',
      '--seller-id',
      'A1SELLER',
      '--type',
      SQP_TYPE,
      '--option',
      'reportPeriod=WEEK',
      '--option',
      'asin=B0AAAA1111 B0BBBB2222',
      '--start',
      '2026-07-05',
      '--end',
      '2026-07-11',
      '--json',
    );

    const payloads = reportStartedPayloads();
    expect(payloads).toHaveLength(1);
    expect(payloads[0]).toMatchObject({
      report_type: SQP_TYPE,
      run_id: 'run-1',
      amazon_seller_id: 'A1SELLER',
      start: '2026-07-05',
      end: '2026-07-11',
      report_options: { reportPeriod: 'WEEK', asin: 'B0AAAA1111 B0BBBB2222' },
    });
  });

  it('report run (non-SQP) stamps via:run, start, end, run_id on report.started', async () => {
    vi.mocked(startReport).mockResolvedValue({ ok: true, runId: 'run-1', status: 'IN_QUEUE' });
    vi.mocked(pollReport).mockResolvedValue({ ok: true, ready: true, status: 'DONE' });
    vi.mocked(getReportDocumentMeta).mockResolvedValue({
      ok: true,
      ready: true,
      status: 'DONE',
      document: { url: 'https://example.test/doc', compressionAlgorithm: null },
    });
    vi.mocked(streamReportDocumentToFile).mockResolvedValue({ ok: true, bytes: 10 });

    await runCli(
      'amazon',
      'report',
      'run',
      '--type',
      'GET_SALES_AND_TRAFFIC_REPORT',
      '--start',
      '2026-07-01',
      '--end',
      '2026-07-07',
      '--out',
      join(tmpDir, 'st.json'),
      '--json',
    );

    const payloads = reportStartedPayloads();
    expect(payloads).toHaveLength(1);
    expect(payloads[0]).toMatchObject({
      report_type: 'GET_SALES_AND_TRAFFIC_REPORT',
      via: 'run',
      run_id: 'run-1',
      start: '2026-07-01',
      end: '2026-07-07',
    });
  });

  it('report run (SQP auto-batch) emits one report.started per chunk, each with that chunk’s own asin', async () => {
    const asins = makeAsins(30);
    const { chunks: expectedChunks } = chunkAsinList(asins.join(' '));
    let startCounter = 0;
    const asinByRun = new Map<string, string>();
    vi.mocked(startReport).mockImplementation(async (input) => {
      startCounter += 1;
      const runId = `run-${startCounter}`;
      asinByRun.set(runId, (input.reportOptions?.asin as string) ?? '');
      return { ok: true, runId, status: 'IN_QUEUE' };
    });
    vi.mocked(pollReport).mockResolvedValue({ ok: true, ready: true, status: 'DONE' });
    vi.mocked(getReportDocument).mockImplementation(async (runId: string) => {
      const asinStr = asinByRun.get(runId) ?? '';
      const rows = asinStr.split(' ').filter(Boolean).map((asin) => ({ asin }));
      const text = JSON.stringify({ reportSpecification: {}, dataByAsin: rows });
      return { ok: true, ready: true, status: 'DONE', document: text, bytes: text.length };
    });

    await runCli(
      'amazon',
      'report',
      'run',
      '--type',
      SQP_TYPE,
      '--option',
      'reportPeriod=WEEK',
      '--option',
      `asin=${asins.join(' ')}`,
      '--out',
      join(tmpDir, 'sqp.json'),
      '--json',
    );

    const payloads = reportStartedPayloads();
    expect(payloads).toHaveLength(expectedChunks.length);
    payloads.forEach((p, i) => {
      expect(p.via).toBe('run');
      expect(p.report_options.asin).toBe(expectedChunks[i]);
      expect(p.report_options.reportPeriod).toBe('WEEK');
      expect(p.run_id).toBe(`run-${i + 1}`);
    });
  });
});

// ---------------------------------------------------------------------------
// report.failed carries run_id so a failure correlates to its report.started
// (gemini review follow-up: without it, a first-poll failure leaves the
// started + failed events with no common id).
// ---------------------------------------------------------------------------

describe('report.failed carries run_id for started<->failed correlation', () => {
  it('report run: a non-throttled poll failure emits report.failed with the started run_id', async () => {
    vi.mocked(startReport).mockResolvedValue({ ok: true, runId: 'run-1', status: 'IN_QUEUE' });
    // First poll fails terminally (non-throttled) -> no report.polled ever
    // carries the id, so run_id on report.failed is the only correlator.
    vi.mocked(pollReport).mockResolvedValue({
      ok: false,
      kind: 'report_fatal',
      friendly: 'Amazon could not generate this report.',
    });

    await runCli(
      'amazon',
      'report',
      'run',
      '--type',
      'GET_SALES_AND_TRAFFIC_REPORT',
      '--start',
      '2026-07-01',
      '--end',
      '2026-07-07',
      '--out',
      join(tmpDir, 'x.json'),
      '--json',
    );

    const failed = reportFailedPayloads();
    expect(failed).toHaveLength(1);
    expect(failed[0].run_id).toBe('run-1');
    // Same id as the started event -> the pair is now correlatable.
    expect(reportStartedPayloads()[0].run_id).toBe('run-1');
  });

  it('report poll: a failure carries the polled run_id', async () => {
    vi.mocked(pollReport).mockResolvedValue({
      ok: false,
      kind: 'report_fatal',
      friendly: 'Amazon could not generate this report.',
    });

    await runCli('amazon', 'report', 'poll', RUN_UUID, '--json');

    const failed = reportFailedPayloads();
    expect(failed).toHaveLength(1);
    expect(failed[0].run_id).toBe(RUN_UUID);
    // No report_type on the poll/get path (not in scope there).
    expect(failed[0].report_type).toBeUndefined();
  });
});

describe('report_fatal shows which way the report ended (mx-ops#621)', () => {
  const cancelled = {
    ok: false as const,
    kind: 'report_fatal' as const,
    friendly: 'Amazon cancelled this report. Amazon does that when it has no data for this request and date range.',
    message: 'Report R1 ended in status CANCELLED.',
    reportId: 'R1',
    status: 'CANCELLED',
    reason: 'cancelled_no_data',
  };

  it('--json carries report_status and reason', async () => {
    vi.mocked(pollReport).mockResolvedValue(cancelled);
    await runCli('amazon', 'report', 'poll', RUN_UUID, '--json');
    const out = lastJson();
    expect(out.failure_kind).toBe('report_fatal');
    expect(out.report_status).toBe('CANCELLED');
    expect(out.reason).toBe('cancelled_no_data');
  });

  it('text mode prints a status line under the headline', async () => {
    vi.mocked(pollReport).mockResolvedValue(cancelled);
    await runCli('amazon', 'report', 'poll', RUN_UUID);
    expect(stderrChunks.join('')).toContain('  status: CANCELLED (cancelled_no_data)\n');
  });

  it('a FATAL report says FATAL, with no no-data reason', async () => {
    vi.mocked(pollReport).mockResolvedValue({ ...cancelled, status: 'FATAL', reason: undefined, friendly: 'Amazon could not generate this report (FATAL).' });
    await runCli('amazon', 'report', 'poll', RUN_UUID, '--json');
    const out = lastJson();
    expect(out.report_status).toBe('FATAL');
    expect(out.reason).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// report poll|get refuse a run id that is not a UUID, before any gateway call
// (mx-ops#184, #238). The ids below are the ones telemetry caught agents
// polling after a failed `report start`.
// ---------------------------------------------------------------------------

describe('report poll|get refuse a non-UUID run id (mx-ops#184)', () => {
  const NOT_RUN_IDS = ['None', 'IN_QUEUE', 'failure_kind":', '"QuotaExceeded",'];
  const VARIANTS: Array<[string, string[]]> = [
    ['poll', []],
    ['get', []],
    ['get --out', ['--out', 'x.json']],
  ];

  async function refusal(args: string[]): Promise<InvalidOptionValueError> {
    const err = await runCli(...args).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(InvalidOptionValueError);
    return err as InvalidOptionValueError;
  }

  for (const bad of NOT_RUN_IDS) {
    for (const [name, extra] of VARIANTS) {
      it(`${name} ${JSON.stringify(bad)}: refused before any call, with the hint`, async () => {
        const sub = name.split(' ')[0]!;
        const err = await refusal(['amazon', 'report', sub, bad, ...extra, '--json']);
        expect(err.errorClass).toBe('invalid_argument');
        expect(err.flag).toBe('<runId>');
        expect(err.valueShape).toBe('not_uuid');
        expect(err.message).toContain(`"${bad}" is not a report run id`);
        expect(err.message).toContain('`mixshift amazon report start --json`');
        expect(err.message).toContain('If report start returned no run_id, it failed: read its error');
        expect(err.message).toContain('Never retry this id');
        // The value never reaches telemetry.
        expect(err.telemetryMessage).toBe('invalid value for <runId> (not_uuid)');
        expect(err.telemetryMessage).not.toContain(bad);
        // Nothing went to the gateway and no report event was recorded.
        expect(vi.mocked(pollReport)).not.toHaveBeenCalled();
        expect(vi.mocked(getReportDocument)).not.toHaveBeenCalled();
        expect(vi.mocked(getReportDocumentMeta)).not.toHaveBeenCalled();
        expect(vi.mocked(track)).not.toHaveBeenCalled();
      });
    }
  }

  it('the top-level catch files it as a user-facing usage error (D-077)', async () => {
    const err = await refusal(['amazon', 'report', 'poll', 'None', '--json']);
    const out: string[] = [];
    const tracked: any[] = [];
    const code = await handleTopLevelError(
      err,
      { json: true, argv: ['amazon', 'report', 'poll', 'None', '--json'] },
      {
        stdout: (t) => void out.push(t),
        stderr: () => {},
        track: (async (e: unknown) => void tracked.push(e)) as any,
      },
    );
    expect(code).toBe(1);
    const envelope = JSON.parse(out.join(''));
    expect(envelope.status).toBe('error');
    expect(envelope.error_class).toBe('invalid_argument');
    expect(envelope.message).toContain('Never retry this id');
    expect(tracked).toHaveLength(1);
    expect(tracked[0].event_name).toBe(EventName.PluginCrashed);
    expect(tracked[0].error_class).toBe('invalid_argument');
    expect(tracked[0].payload).toMatchObject({
      user_facing: true,
      flag: '<runId>',
      value_shape: 'not_uuid',
      message: 'invalid value for <runId> (not_uuid)',
    });
  });

  it('poll: a valid UUID reaches the gateway unchanged', async () => {
    vi.mocked(pollReport).mockResolvedValue({ ok: true, ready: false, status: 'IN_QUEUE' });
    await runCli('amazon', 'report', 'poll', RUN_UUID, '--json');
    expect(vi.mocked(pollReport)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(pollReport).mock.calls[0]![0]).toBe(RUN_UUID);
    expect(lastJson()).toMatchObject({ status: 'ok', ready: false, report_status: 'IN_QUEUE' });
  });

  it('get: a valid UUID (any case, stray whitespace trimmed) reaches the gateway', async () => {
    vi.mocked(getReportDocument).mockResolvedValue({ ok: true, ready: false, status: 'IN_PROGRESS' });
    await runCli('amazon', 'report', 'get', ` ${RUN_UUID.toUpperCase()} `, '--json');
    expect(vi.mocked(getReportDocument)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(getReportDocument).mock.calls[0]![0]).toBe(RUN_UUID.toUpperCase());
  });

  it('reportRunIdArgument accepts a UUID and refuses a near miss', () => {
    expect(reportRunIdArgument(RUN_UUID)).toBe(RUN_UUID);
    expect(() => reportRunIdArgument(RUN_UUID.slice(0, -1))).toThrow(InvalidOptionValueError);
    expect(() => reportRunIdArgument(RUN_UUID.replace(/-/g, ''))).toThrow(InvalidOptionValueError);
    expect(() => reportRunIdArgument('')).toThrow(InvalidOptionValueError);
  });
});

// ---------------------------------------------------------------------------
// report FATAL carries Amazon's own reason (`amazon_error`) to the caller.
// Fixture = the shape the gateway's SpApiError.reportFatal() produces, with
// SYNTHETIC reason text. The gateway only says "See amazon_error" in the
// friendly line when a reason exists, so the two cases below mirror both.
// ---------------------------------------------------------------------------

describe('report FATAL surfaces amazon_error (mx-ops#93)', () => {
  const REASON = 'SYNTH reason: dataStartTime must be a Sunday when reportPeriod=WEEK';
  const FRIENDLY_WITH =
    'Amazon could not generate this report (FATAL). See amazon_error for the reason Amazon gave.';
  const FRIENDLY_WITHOUT =
    'Amazon could not generate this report (FATAL). Check the report type and date range.';

  // Producer-shaped envelope, run through the REAL toReportFailure via
  // pollReport's wire handling is covered in reports.test.ts; here the command
  // layer receives the already-mapped ReportFailure.
  const withReason = {
    ok: false as const,
    kind: 'report_fatal' as const,
    friendly: FRIENDLY_WITH,
    message: 'Report SYNTH-REPORT-1 ended in status FATAL.',
    reportId: 'SYNTH-REPORT-1',
    status: 'FATAL',
    amazonError: REASON,
  };
  const withoutReason = {
    ok: false as const,
    kind: 'report_fatal' as const,
    friendly: FRIENDLY_WITHOUT,
    message: 'Report SYNTH-REPORT-1 ended in status FATAL.',
    reportId: 'SYNTH-REPORT-1',
    status: 'FATAL',
  };

  it('--json carries amazon_error and keeps the existing fields', async () => {
    vi.mocked(pollReport).mockResolvedValue(withReason);
    await runCli('amazon', 'report', 'poll', RUN_UUID, '--json');
    const out = lastJson();
    expect(out.status).toBe('error');
    expect(out.failure_kind).toBe('report_fatal');
    expect(out.message).toBe(FRIENDLY_WITH);
    expect(out.detail).toBe('Report SYNTH-REPORT-1 ended in status FATAL.');
    expect(out.amazon_error).toBe(REASON);
    expect(process.exitCode).toBe(9);
  });

  it('--json without a reason has no amazon_error key (shape unchanged)', async () => {
    vi.mocked(pollReport).mockResolvedValue(withoutReason);
    await runCli('amazon', 'report', 'poll', RUN_UUID, '--json');
    const out = lastJson();
    expect(out.failure_kind).toBe('report_fatal');
    expect('amazon_error' in out).toBe(false);
  });

  it('text mode prints the reason under the friendly line', async () => {
    vi.mocked(pollReport).mockResolvedValue(withReason);
    await runCli('amazon', 'report', 'poll', RUN_UUID);
    const err = stderrChunks.join('');
    expect(err).toContain(FRIENDLY_WITH);
    expect(err).toContain(`Amazon's reason: ${REASON}`);
    expect(err.indexOf(FRIENDLY_WITH)).toBeLessThan(err.indexOf("Amazon's reason:"));
    // A specific reason gets no "generic text" hint.
    expect(err).not.toMatch(/generic text/);
  });

  it('text mode without a reason prints no reason line', async () => {
    vi.mocked(pollReport).mockResolvedValue(withoutReason);
    await runCli('amazon', 'report', 'poll', RUN_UUID);
    const err = stderrChunks.join('');
    expect(err).toContain(FRIENDLY_WITHOUT);
    expect(err).not.toContain("Amazon's reason");
  });

  it("text mode flags Amazon's generic text as naming no parameter", async () => {
    vi.mocked(pollReport).mockResolvedValue({
      ...withReason,
      amazonError: 'A client error occurred. Please double check that your parameters are valid.',
    });
    await runCli('amazon', 'report', 'poll', RUN_UUID);
    const err = stderrChunks.join('');
    expect(err).toMatch(/generic text and names no parameter/);
    expect(err).toContain('describe-report');
  });

  it('text mode for a merchant-type refusal says so instead of "names no parameter"', async () => {
    vi.mocked(pollReport).mockResolvedValue({
      ...withReason,
      amazonError:
        'A client error occurred. This API is not available to vendors. Please double check that your parameters are valid.',
    });
    await runCli('amazon', 'report', 'poll', RUN_UUID);
    const err = stderrChunks.join('');
    expect(err).toMatch(/not available for this type of account/);
    expect(err).not.toMatch(/names no parameter/);
  });

  it('report get surfaces the reason too (all FATAL paths share the emitter)', async () => {
    vi.mocked(getReportDocumentMeta).mockResolvedValue(withReason);
    vi.mocked(getReportDocument).mockResolvedValue(withReason);
    await runCli('amazon', 'report', 'get', RUN_UUID, '--json');
    expect(lastJson().amazon_error).toBe(REASON);
  });

  it('SQP chunk path: --json carries amazon_error with chunk context', async () => {
    let startCounter = 0;
    vi.mocked(startReport).mockImplementation(async () => {
      startCounter += 1;
      if (startCounter === 2) return withReason;
      return { ok: true, runId: `run-${startCounter}`, status: 'IN_QUEUE' };
    });
    vi.mocked(pollReport).mockResolvedValue({ ok: true, ready: true, status: 'DONE' });
    vi.mocked(getReportDocument).mockResolvedValue({
      ok: true,
      ready: true,
      status: 'DONE',
      document: JSON.stringify({ reportSpecification: {}, dataByAsin: [] }),
      bytes: 2,
    });
    await runCli(
      'amazon', 'report', 'run', '--type', SQP_TYPE,
      '--option', `asin=${makeAsins(30).join(' ')}`,
      '--out', join(tmpDir, 'sqp-fatal.json'), '--json',
    );
    const out = lastJson();
    expect(out.chunk).toBe(2);
    expect(out.amazon_error).toBe(REASON);
    expect(out.run_ids).toEqual(['run-1']);
  });

  it('SQP chunk path: text mode prints the reason under the chunk line', async () => {
    let startCounter = 0;
    vi.mocked(startReport).mockImplementation(async () => {
      startCounter += 1;
      if (startCounter === 2) return withReason;
      return { ok: true, runId: `run-${startCounter}`, status: 'IN_QUEUE' };
    });
    vi.mocked(pollReport).mockResolvedValue({ ok: true, ready: true, status: 'DONE' });
    vi.mocked(getReportDocument).mockResolvedValue({
      ok: true,
      ready: true,
      status: 'DONE',
      document: JSON.stringify({ reportSpecification: {}, dataByAsin: [] }),
      bytes: 2,
    });
    await runCli(
      'amazon', 'report', 'run', '--type', SQP_TYPE,
      '--option', `asin=${makeAsins(30).join(' ')}`,
      '--out', join(tmpDir, 'sqp-fatal2.json'),
    );
    const err = stderrChunks.join('');
    expect(err).toMatch(/SQP chunk 2\//);
    expect(err).toContain(`Amazon's reason: ${REASON}`);
  });

  it('report.failed telemetry carries a reason_class, never the reason text', async () => {
    vi.mocked(pollReport).mockResolvedValue(withReason);
    await runCli('amazon', 'report', 'poll', RUN_UUID, '--json');
    const failed = reportFailedPayloads();
    expect(failed).toHaveLength(1);
    expect(failed[0].reason_class).toBe('period_alignment');
    expect(JSON.stringify(failed[0])).not.toContain('Sunday');
    expect(JSON.stringify(failed[0])).not.toContain(REASON);
  });

  it('report.failed telemetry has no reason_class when Amazon gave no reason', async () => {
    vi.mocked(pollReport).mockResolvedValue(withoutReason);
    await runCli('amazon', 'report', 'poll', RUN_UUID, '--json');
    expect('reason_class' in reportFailedPayloads()[0]).toBe(false);
  });
});

describe('deprecated Brand Analytics reports are surfaced as deprecated', () => {
  const DEPRECATED = [
    'GET_BRAND_ANALYTICS_ALTERNATE_PURCHASE_REPORT',
    'GET_BRAND_ANALYTICS_ITEM_COMPARISON_REPORT',
  ];

  it('describe-report (text) leads with the Amazon deprecation', async () => {
    for (const t of DEPRECATED) {
      stdoutChunks.length = 0;
      await runCli('amazon', 'describe-report', t);
      expect(stdoutText()).toContain('DEPRECATED BY AMAZON: do not request this report.');
    }
  });

  it('describe-report --json carries the deprecated field', async () => {
    await runCli('amazon', 'describe-report', DEPRECATED[0], '--json');
    expect(lastJson().report.deprecated).toMatch(/now deprecated/);
  });

  it('list-reports marks only those entries as deprecated', async () => {
    await runCli('amazon', 'list-reports', '--group', 'Brand Analytics');
    const lines = stdoutText().split('\n').filter((l) => l.startsWith('- `'));
    const flagged = lines.filter((l) => l.includes('DEPRECATED BY AMAZON'));
    expect(flagged).toHaveLength(2);
    for (const t of DEPRECATED) expect(flagged.some((l) => l.includes(t))).toBe(true);
    expect(lines.length).toBeGreaterThan(2);
  });
});

// ---------------------------------------------------------------------------
// report get (no --out): inline context ceiling. A large decoded document is
// spilled to a file and returned as a handle + preview instead of dumping the
// whole doc into an LLM's context; a small doc still prints inline.
// ---------------------------------------------------------------------------

describe('report get — inline context ceiling', () => {
  /** A TSV-ish document of `lines` rows, each ~`width` bytes wide. */
  function bigDoc(lines: number, width: number): string {
    return (
      Array.from({ length: lines }, (_, i) => `${i}\t${'x'.repeat(width)}`).join('\n') + '\n'
    );
  }

  it('spills a large document to a file and returns a handle + preview (no full dump)', async () => {
    const doc = bigDoc(200, 4 * 1024); // ~800KB, well over the 256KB ceiling
    const bytes = Buffer.byteLength(doc, 'utf-8');
    vi.mocked(getReportDocument).mockResolvedValue({
      ok: true,
      ready: true,
      status: 'DONE',
      document: doc,
      bytes,
    });

    await runCli('amazon', 'report', 'get', RUN_UUID, '--json', '--data-dir', tmpDir);

    const result = lastJson();
    expect(result.status).toBe('ok');
    expect(result.spilled_to_file).toBe(true);
    expect(result.out_path).toBeTruthy();
    expect(result.preview_truncated).toBe(true);
    expect(result.total_lines).toBe(200);
    // The compact envelope must NOT carry the full document.
    expect(result.document).toBeUndefined();
    // The preview is a small slice, not the whole thing.
    expect(result.preview.split('\n').length).toBeLessThanOrEqual(40);
    // The full document really landed on disk.
    expect(await readFile(result.out_path, 'utf-8')).toBe(doc);
  });

  it('renders a small document inline (unchanged behavior)', async () => {
    const doc = 'order-id\tdate\n123\t2026-05-01\n';
    vi.mocked(getReportDocument).mockResolvedValue({
      ok: true,
      ready: true,
      status: 'DONE',
      document: doc,
      bytes: Buffer.byteLength(doc, 'utf-8'),
    });

    await runCli('amazon', 'report', 'get', RUN_UUID, '--json', '--data-dir', tmpDir);

    const result = lastJson();
    expect(result.status).toBe('ok');
    expect(result.document).toBe(doc);
    expect(result.spilled_to_file).toBeUndefined();
    expect(result.out_path).toBeUndefined();
  });

  it('--inline forces a full inline dump even for a large document', async () => {
    const doc = bigDoc(200, 4 * 1024);
    vi.mocked(getReportDocument).mockResolvedValue({
      ok: true,
      ready: true,
      status: 'DONE',
      document: doc,
      bytes: Buffer.byteLength(doc, 'utf-8'),
    });

    await runCli('amazon', 'report', 'get', RUN_UUID, '--inline', '--json', '--data-dir', tmpDir);

    const result = lastJson();
    expect(result.status).toBe('ok');
    expect(result.document).toBe(doc);
    expect(result.spilled_to_file).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// report run — stops on the FIRST throttled start (D-391, mx-ops#399)
//
// A 429 on the request that CREATES the report means Amazon is limiting report
// creates for the account. Sending the start again within the run's deadline
// is only refused again and keeps the account at its limit (mx-ops#366), so
// `report run` makes exactly one start and returns the throttle to the caller.
// This replaces the back-off-and-resend of mx-ops#52. Throttled POLLS are
// still ridden out (a poll reads a report that already exists); that is
// pinned by the poll-throttle tests, not here.
// ---------------------------------------------------------------------------

describe('report run — throttled start', () => {
  const asins = makeAsins(3); // one chunk, so this is the simple single-report path

  it('stops on the first 429 on report creation: one start, no poll, exit 8', async () => {
    let starts = 0;
    vi.mocked(startReport).mockImplementation(async () => {
      starts += 1;
      // Amazon would accept a second try; the run must not make one.
      if (starts === 1) {
        return {
          ok: false,
          kind: 'throttled',
          friendly: 'Amazon is limiting report requests for this account.',
          retryAfterMs: 1,
          httpStatus: 429,
        } as any;
      }
      return { ok: true, runId: 'run-ok', status: 'IN_QUEUE' } as any;
    });
    vi.mocked(pollReport).mockResolvedValue({ ok: true, ready: true, status: 'DONE' } as any);

    await runCli(
      'amazon', 'report', 'run',
      '--type', SQP_TYPE,
      '--option', `asin=${asins.join(' ')}`,
      '--out', join(tmpDir, 'sqp-throttle-stop.json'),
      '--interval-ms', '1',
      // A long budget: the old code would have spent it resending the start.
      '--max-wait-ms', '60000',
      '--json',
    );

    expect(starts).toBe(1);
    expect(vi.mocked(pollReport)).not.toHaveBeenCalled();
    const out = lastJson();
    expect(out.status).toBe('error');
    expect(out.failure_kind).toBe('throttled');
    expect(out.message).toBe('Amazon is limiting report requests for this account.');
    expect(out.retry_after_ms).toBe(1);
    expect(process.exitCode).toBe(8);

    // Recorded as one failed pull, and no "throttle absorbed" event.
    const failed = reportFailedPayloads();
    expect(failed).toHaveLength(1);
    expect(failed[0].kind).toBe('throttled');
    const startThrottled = vi
      .mocked(track)
      .mock.calls.filter((c) => (c[0] as any)?.event_name === EventName.ReportStartThrottled);
    expect(startThrottled).toHaveLength(0);
    expect(reportStartedPayloads()).toHaveLength(0);
  });

  it('text mode: prints the throttle once and no back-off line', async () => {
    let starts = 0;
    vi.mocked(startReport).mockImplementation(async () => {
      starts += 1;
      return { ok: false, kind: 'throttled', friendly: 'rate limited', httpStatus: 429 } as any;
    });

    await runCli(
      'amazon', 'report', 'run',
      '--type', SQP_TYPE,
      '--option', `asin=${asins.join(' ')}`,
      '--out', join(tmpDir, 'sqp-throttle-text.json'),
      '--interval-ms', '1',
      '--max-wait-ms', '60000',
    );

    expect(starts).toBe(1);
    const err = stderrChunks.join('');
    expect(err).toContain('✗ rate limited');
    expect(err).not.toMatch(/backing off/);
    expect(process.exitCode).toBe(8);
  });

  it('SQP auto-batch: a throttled chunk start stops the batch; later chunks are not started', async () => {
    const many = makeAsins(40); // over the 200-char cap: three chunks
    let starts = 0;
    vi.mocked(startReport).mockImplementation(async () => {
      starts += 1;
      if (starts === 1) return { ok: true, runId: 'run-chunk-1', status: 'IN_QUEUE' } as any;
      return { ok: false, kind: 'throttled', friendly: 'rate limited', httpStatus: 429 } as any;
    });
    vi.mocked(pollReport).mockResolvedValue({ ok: true, ready: true, status: 'DONE' } as any);
    vi.mocked(getReportDocument).mockResolvedValue({
      ok: true,
      ready: true,
      status: 'DONE',
      document: JSON.stringify({ reportSpecification: {}, dataByAsin: [] }),
      bytes: 2,
    } as any);

    await runCli(
      'amazon', 'report', 'run',
      '--type', SQP_TYPE,
      '--option', `asin=${many.join(' ')}`,
      '--out', join(tmpDir, 'sqp-throttle-chunks.json'),
      '--interval-ms', '1',
      '--max-wait-ms', '60000',
      '--json',
    );

    // Chunk 1 started and finished, chunk 2's one start was throttled, chunk 3
    // was never asked for.
    expect(starts).toBe(2);
    const out = lastJson();
    expect(out.status).toBe('error');
    expect(out.failure_kind).toBe('throttled');
    expect(out.chunk).toBe(2);
    expect(out.chunks).toBeGreaterThanOrEqual(3);
    expect(out.run_ids).toEqual(['run-chunk-1']);
    expect(process.exitCode).toBe(8);
  });

  it('still fails terminally on a NON-throttled start failure, with no retry', async () => {
    let starts = 0;
    vi.mocked(startReport).mockImplementation(async () => {
      starts += 1;
      return { ok: false, kind: 'bad_request', friendly: 'bad params' } as any;
    });

    await runCli(
      'amazon', 'report', 'run',
      '--type', SQP_TYPE,
      '--option', `asin=${asins.join(' ')}`,
      '--out', join(tmpDir, 'sqp-bad.json'),
      '--interval-ms', '1',
      '--json',
    );

    expect(starts).toBe(1);
    expect(lastJson().status).toBe('error');
  });

  it('a throttled POLL after a good start is still ridden out (only the start stops)', async () => {
    let starts = 0;
    vi.mocked(startReport).mockImplementation(async () => {
      starts += 1;
      return { ok: true, runId: 'run-poll-throttle', status: 'IN_QUEUE' } as any;
    });
    let polls = 0;
    vi.mocked(pollReport).mockImplementation(async () => {
      polls += 1;
      if (polls === 1) return { ok: false, kind: 'throttled', friendly: 'rate limited', retryAfterMs: 1 } as any;
      return { ok: true, ready: true, status: 'DONE' } as any;
    });
    vi.mocked(getReportDocumentMeta).mockResolvedValue({
      ok: true,
      ready: true,
      status: 'DONE',
      document: { url: 'https://example.invalid/x', compressionAlgorithm: null },
    } as any);
    vi.mocked(streamReportDocumentToFile).mockResolvedValue({ ok: true, bytes: 2 } as any);

    await runCli(
      'amazon', 'report', 'run',
      '--type', SQP_TYPE,
      '--option', `asin=${asins.join(' ')}`,
      '--out', join(tmpDir, 'sqp-poll-throttle.json'),
      '--interval-ms', '1',
      '--max-wait-ms', '60000',
      '--json',
    );

    expect(starts).toBe(1);
    expect(polls).toBe(2);
    expect(lastJson().status).toBe('ok');
  });
});

// ---------------------------------------------------------------------------
// mx-ops#144 P5: a MixShift refusal on the report surface. The route-level
// schema miss carries no fix, only `issues`, which the client folds into
// `message` + `invalidParams`; this pins what the command does with them.
// ---------------------------------------------------------------------------

describe('report: a MixShift refusal reaches the agent as one (mx-ops#144 P5)', () => {
  const REFUSED = {
    ok: false as const,
    kind: 'invalid_request' as const,
    friendly: 'Invalid report request.',
    message: 'reportType: Required',
    httpStatus: 400,
    source: 'request',
    retryable: false,
    invalidParams: ['reportType'],
  };

  it('report start --json carries source, retryable and invalid_params; exit 15; telemetry has no text', async () => {
    vi.mocked(startReport).mockResolvedValue(REFUSED);
    await runCli('amazon', 'report', 'start', '--type', 'GET_SALES_AND_TRAFFIC_REPORT', '--json');
    expect(lastJson()).toMatchObject({
      status: 'error',
      failure_kind: 'invalid_request',
      source: 'request',
      retryable: false,
      invalid_params: ['reportType'],
    });
    expect(process.exitCode).toBe(15);
    const failed = reportFailedPayloads();
    expect(failed[0]).toMatchObject({ kind: 'invalid_request', source: 'request', retryable: false });
    expect(JSON.stringify(failed[0])).not.toContain('Required');
  });

  it('report start in text mode prints what to change, not just that something must', async () => {
    vi.mocked(startReport).mockResolvedValue(REFUSED);
    await runCli('amazon', 'report', 'start', '--type', 'GET_SALES_AND_TRAFFIC_REPORT');
    const err = stderrChunks.join('');
    expect(err).toContain('Invalid report request.');
    expect(err).toContain('reportType: Required');
    expect(err).toContain('Not retryable as sent');
  });

  it('an SQP chunk refused mid-run carries the contract fields too', async () => {
    const asins = makeAsins(30);
    let n = 0;
    vi.mocked(startReport).mockImplementation(async () => {
      n += 1;
      return n === 1 ? { ok: true, runId: 'run-1', status: 'IN_QUEUE' } : REFUSED;
    });
    vi.mocked(pollReport).mockResolvedValue({ ok: true, ready: true, status: 'DONE' });
    vi.mocked(getReportDocument).mockResolvedValue({
      ok: true, ready: true, status: 'DONE', document: '{"dataByAsin":[]}', bytes: 17,
    });
    await runCli(
      'amazon', 'report', 'run', '--seller-id', 'A1SELLER', '--legacy-seller-id', '42',
      '--type', SQP_TYPE, '--option', 'reportPeriod=WEEK', '--option', `asin=${asins.join(' ')}`,
      '--start', '2026-07-05', '--end', '2026-07-11', '--out', join(tmpDir, 'sqp.json'), '--json',
    );
    // The chunk failure is the last JSON document written to stdout.
    const text = stdoutText();
    const out = JSON.parse(text.slice(text.lastIndexOf('{\n  "status"')));
    expect(out).toMatchObject({ failure_kind: 'invalid_request', source: 'request', retryable: false, chunk: 2 });
    expect(process.exitCode).toBe(15);
  });
});
