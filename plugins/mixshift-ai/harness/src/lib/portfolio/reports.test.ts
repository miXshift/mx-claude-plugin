import { describe, expect, it } from 'vitest';
import { advanceReports, parseSellerPerformance, parseSuppressedTsv, reportsComplete, type ReportDeps, type ReportJob } from './reports.js';

describe('parseSuppressedTsv', () => {
  it('finds columns by name, keeps suppressed rows only, and tolerates a BOM and CRLF', () => {
    const tsv = '\uFEFFsku\tasin\tproduct-name\tstatus\treason\r\nNP-01\tb000000001\tOats\tSearch Suppressed\tMissing main image\r\nNP-02\tB000000002\tTea\tActive\t\r\n';
    expect(parseSuppressedTsv(tsv)).toEqual([{ sku: 'NP-01', asin: 'B000000001', reason: 'Missing main image' }]);
  });
  it('reads a report without a status column and with alternate names', () => {
    expect(parseSuppressedTsv('Seller SKU\tASIN\tIssue Description\nX1\tB000000009\tPrice error\n')).toEqual([
      { sku: 'X1', asin: 'B000000009', reason: 'Price error' },
    ]);
  });
  it('returns nothing for an empty report and refuses one without a SKU column', () => {
    expect(parseSuppressedTsv('')).toEqual([]);
    expect(() => parseSuppressedTsv('asin\treason\nB0\tx\n')).toThrow(/SKU column/);
  });
});

describe('parseSellerPerformance', () => {
  const at = '2026-12-17T00:05:00Z';
  it('normalizes the rating and summarizes the rates', () => {
    const doc = JSON.stringify({
      accountStatuses: [{ marketplaceId: 'ATVPDKIKX0DER', status: 'NORMAL' }],
      performanceMetrics: [{ accountHealthRating: { ahrStatus: 'GREAT', ahrScore: 1000 }, orderDefectRate: { afn: { rate: 0.002 } }, lateShipmentRate: { rate: 0.011 } }],
    });
    expect(parseSellerPerformance(doc, at)).toEqual({
      status: 'GOOD',
      standing_issue: null,
      summary: 'Account health rating great (score 1000). Order defect rate 0.2%. Late shipment rate 1.1%.',
      checked_at: at,
    });
  });
  it('flags a standing other than normal and reads an unknown rating as UNKNOWN', () => {
    const r = parseSellerPerformance(JSON.stringify({ accountStatuses: [{ status: 'AT_RISK' }], performanceMetrics: [{}] }), at);
    expect(r.status).toBe('UNKNOWN');
    expect(r.standing_issue).toBe('at risk');
  });
  it('refuses a document that is not a JSON object', () => {
    expect(() => parseSellerPerformance('[]', at)).toThrow(/not a JSON object/);
  });
});

function fakeDeps(script: { start?: (n: number) => unknown; readyAfterPolls?: number; doc?: string }): ReportDeps & { calls: string[] } {
  let t = 1_000_000;
  let starts = 0;
  const polls = new Map<string, number>();
  const calls: string[] = [];
  return {
    calls,
    now: () => t,
    sleep: async (ms) => {
      t += ms;
    },
    startReport: async (i) => {
      calls.push(`start:${i.legacySellerId}:${i.reportType}`);
      t += 100;
      const custom = script.start?.(starts++);
      if (custom) return custom as never;
      return { ok: true, runId: `run-${calls.length}` };
    },
    pollReport: async (id) => {
      t += 100;
      const n = (polls.get(id) ?? 0) + 1;
      polls.set(id, n);
      return { ok: true, ready: n >= (script.readyAfterPolls ?? 1), status: 'IN_PROGRESS' };
    },
    getReportDocument: async () => ({ ok: true, ready: true, document: script.doc ?? 'sku\tasin\tstatus\treason\nA\tB000000001\tSuppressed\tImage\n' }),
  };
}

const jobs = (): ReportJob[] => [
  { seller_id: 1, kind: 'suppressed', status: 'pending' },
  { seller_id: 2, kind: 'suppressed', status: 'pending' },
];

describe('advanceReports', () => {
  it('starts, polls and parses within the budget', async () => {
    const deps = fakeDeps({ readyAfterPolls: 2 });
    const out = await advanceReports(jobs(), deps, { budgetMs: 60_000, deadlineMs: Infinity, pollIntervalMs: 1000 });
    expect(reportsComplete(out)).toBe(true);
    expect(out[0]!.suppressed).toEqual([{ sku: 'A', asin: 'B000000001', reason: 'Image' }]);
  });

  it('stops at the budget and resumes on the next call', async () => {
    const deps = fakeDeps({ readyAfterPolls: 5 });
    const j = jobs();
    await advanceReports(j, deps, { budgetMs: 2_000, deadlineMs: Infinity, pollIntervalMs: 1000 });
    expect(reportsComplete(j)).toBe(false);
    expect(j.every((x) => x.status === 'started')).toBe(true);
    await advanceReports(j, deps, { budgetMs: 60_000, deadlineMs: Infinity, pollIntervalMs: 1000 });
    expect(reportsComplete(j)).toBe(true);
  });

  it('never re-sends a throttled start, and waits out a paced one', async () => {
    const deps = fakeDeps({
      start: (n) =>
        n === 0
          ? { ok: false, kind: 'throttled', friendly: 'Amazon is rate limiting.' }
          : n === 1
            ? { ok: false, kind: 'paced', friendly: 'Wait.', retryAfterMs: 3_000 }
            : null,
    });
    const out = await advanceReports(jobs(), deps, { budgetMs: 60_000, deadlineMs: Infinity, pollIntervalMs: 1000 });
    expect(out[0]).toMatchObject({ status: 'failed', error_kind: 'throttled' });
    expect(out[1]!.status).toBe('done');
    expect(deps.calls.filter((c) => c.startsWith('start:1:'))).toHaveLength(1);
    expect(deps.calls.filter((c) => c.startsWith('start:2:'))).toHaveLength(2);
  });

  it('gives up open jobs at the run deadline', async () => {
    const deps = fakeDeps({ readyAfterPolls: 99 });
    const out = await advanceReports(jobs(), deps, { budgetMs: 60_000, deadlineMs: 1_005_000, pollIntervalMs: 1000 });
    expect(out.map((j) => j.error_kind)).toEqual(['timed_out', 'timed_out']);
  });

  it('caps reports in flight', async () => {
    const deps = fakeDeps({ readyAfterPolls: 99 });
    const many: ReportJob[] = Array.from({ length: 6 }, (_, i) => ({ seller_id: i + 1, kind: 'health', status: 'pending' }));
    await advanceReports(many, deps, { budgetMs: 1_500, deadlineMs: Infinity, maxInFlight: 4, pollIntervalMs: 1000 });
    expect(many.filter((j) => j.status === 'started')).toHaveLength(4);
  });
});
