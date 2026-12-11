import { describe, it, expect } from 'vitest';
import { toReportFailure } from './reports';

// mx-ops#621: the gateway's reason token on a cancelled report reaches the
// failure, and anything that is not a short lowercase token is dropped.
describe('toReportFailure keeps the report reason token (mx-ops#621)', () => {
  it('report_fatal CANCELLED carries status and reason', () => {
    const f = toReportFailure(
      { kind: 'report_fatal', friendly: 'Amazon cancelled this report without saying why.', status: 'CANCELLED', reason: 'report_cancelled', reportId: 'R1' },
      502,
    );
    expect(f.kind).toBe('report_fatal');
    expect(f.status).toBe('CANCELLED');
    expect(f.reason).toBe('report_cancelled');
  });

  it('a reason that is not a short lowercase token is dropped, never squashed into one', () => {
    for (const reason of ['no data here', 'REPORT_CANCELLED', 'x'.repeat(40), 42]) {
      const f = toReportFailure({ kind: 'report_fatal', friendly: 'x', status: 'CANCELLED', reason }, 502);
      expect(f.reason).toBeUndefined();
    }
  });

  it('no reason on a FATAL report', () => {
    const f = toReportFailure({ kind: 'report_fatal', friendly: 'x', status: 'FATAL' }, 502);
    expect(f.reason).toBeUndefined();
  });
});
