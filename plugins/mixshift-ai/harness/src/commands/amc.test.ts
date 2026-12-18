import { describe, it, expect } from 'vitest';
import { exitCodeFor, formatValue, nextStepFor, renderCatalog, renderRun } from './amc.js';
import type { RunState } from '../lib/amc-reports/client.js';

describe('formatValue: the app units', () => {
  it('formats each unit as the app shows it, null as n/a', () => {
    expect(formatValue(1234.5, 'money')).toBe('$1,234.50');
    expect(formatValue(12.5, 'pct')).toBe('12.5%');
    expect(formatValue(1.256, 'ratio')).toBe('1.26x');
    expect(formatValue(3, 'days')).toBe('3 days');
    expect(formatValue(1200, 'count')).toBe('1,200');
    expect(formatValue('Sponsored Products', 'text')).toBe('Sponsored Products');
    expect(formatValue(null, 'money')).toBe('n/a');
  });
});

describe('outcome unknown', () => {
  it('names the Reports list and a distinct exit code', () => {
    const next = nextStepFor('run', { ok: false, kind: 'outcome_unknown', friendly: 'x', requestOutcome: 'unknown' });
    expect(next).toMatch(/Reports list/);
    expect(next).toMatch(/before running it again/);
    expect(exitCodeFor('outcome_unknown')).toBe(9);
    expect(exitCodeFor('not_authenticated')).toBe(2);
    expect(exitCodeFor('insufficient_scope')).toBe(11);
  });
});

describe('renderRun', () => {
  const base: RunState = {
    runId: 'run_A',
    status: 'complete',
    reportId: 'R8',
    reportName: 'Campaign Performance',
    advertiser: { id: 'adv_1', name: 'Brand US' },
    window: { type: 'EXPLICIT', label: 'Nov 2026', timeZone: 'America/New_York' },
    country: 'US',
    amcWorkflowExecutionId: 'wf-1',
    link: 'https://amc.test/r/run_A',
    kpis: [{ key: 'ntb', label: 'New-to-brand customers', value: 120, display: '120', format: 'count' }],
    sections: [
      {
        id: 'campaigns',
        title: 'Campaigns',
        columns: [
          { key: 'campaign', label: 'Campaign', format: 'text' },
          { key: 'cac', label: 'CAC', format: 'money' },
        ],
        rows: Array.from({ length: 12 }, (_, i) => ({ campaign: `C${i}`, cac: i === 0 ? null : 10 + i })),
      },
    ],
  };

  it('prints tiles, the first rows with app units, and where the whole run is', () => {
    const text = renderRun(base, undefined, '/tmp/R8-run_A.json');
    expect(text).toMatch(/✓ Campaign Performance for Brand US/);
    expect(text).toMatch(/country US/);
    expect(text).toMatch(/New-to-brand customers: 120/);
    expect(text).toMatch(/Campaigns \(12 rows, first 10 shown\)/);
    expect(text).toMatch(/\| C0 \| n\/a \|/);
    expect(text).toMatch(/\| C1 \| \$11\.00 \|/);
    expect(text).not.toMatch(/\| C10 \|/);
    expect(text).toMatch(/\/tmp\/R8-run_A\.json/);
  });

  it('prints each notice of a finished run, so what the rows leave out is not hidden', () => {
    const notice = 'Not in any exposure group: $120.50 of spend and 4,000 impressions, from ads AMC could not tie to a shopper.';
    const text = renderRun({ ...base, notices: [notice, 'A second line.'] }, undefined, undefined);
    expect(text).toContain('Notes:');
    expect(text).toContain(`    ${notice}`);
    expect(text).toContain('    A second line.');
    expect(renderRun(base, undefined, undefined)).not.toContain('Notes:');
    expect(renderRun({ ...base, notices: [] }, undefined, undefined)).not.toContain('Notes:');
  });

  it('a running run says when to check again', () => {
    const text = renderRun({ ...base, status: 'running', kpis: [], sections: [] }, 5, undefined);
    expect(text).toMatch(/is running/);
    expect(text).toMatch(/in 5 s: mixshift amc report get run_A/);
  });

  it('a failed run shows the error', () => {
    const text = renderRun({ ...base, status: 'failed', error: 'AMC: aggregation threshold', kpis: [], sections: [] }, undefined, undefined);
    expect(text).toMatch(/failed/);
    expect(text).toMatch(/aggregation threshold/);
  });
});

describe('renderCatalog', () => {
  it('lists advertisers and reports, and flags a report no advertiser can run', () => {
    const text = renderCatalog(
      [
        { id: 'R8', name: 'Campaign Performance', question: 'Which campaigns bring new customers?', advertiserIds: ['adv_1'] },
        { id: 'R9', name: 'Lifetime Value', advertiserIds: [] },
      ],
      [{ id: 'adv_1', name: 'Brand US', marketplaceCode: 'US', status: 'active' }],
    );
    expect(text).toMatch(/adv_1 {2}Brand US {2}\(US, active\)/);
    expect(text).toMatch(/R8 {2}Campaign Performance/);
    expect(text).toMatch(/Which campaigns bring new customers\?/);
    expect(text).toMatch(/R9 {2}Lifetime Value {2}\(none of your advertisers can run it yet\)/);
  });
});
