import { describe, it, expect } from 'vitest';
import { coerceOptions, monthWindow, normalizeDateTime, parseOptions, parseWindow } from './args.js';

describe('parseWindow', () => {
  it('no window: the app default with the app zone', () => {
    expect(parseWindow({})).toEqual({ ok: true, value: { type: 'MOST_RECENT_WEEK', timeZone: 'America/New_York' } });
  });

  it('a month is the 1st to the 1st of the next, end exclusive', () => {
    expect(parseWindow({ window: '2026-11' })).toEqual({
      ok: true,
      value: { type: 'EXPLICIT', start: '2026-11-01T00:00:00', end: '2026-12-01T00:00:00', timeZone: 'America/New_York' },
    });
    expect(monthWindow('2026-12')).toEqual({ start: '2026-12-01T00:00:00', end: '2027-01-01T00:00:00' });
    expect(parseWindow({ window: '2026-13' }).ok).toBe(false);
  });

  it('aliases and the app names', () => {
    expect(parseWindow({ window: 'day' })).toMatchObject({ ok: true, value: { type: 'MOST_RECENT_DAY' } });
    expect(parseWindow({ window: 'previous-month' })).toMatchObject({ ok: true, value: { type: 'PREVIOUS_MONTH' } });
    expect(parseWindow({ window: 'CURRENT_MONTH' })).toMatchObject({ ok: true, value: { type: 'CURRENT_MONTH' } });
    expect(parseWindow({ window: 'fortnight' }).ok).toBe(false);
  });

  it('start and end: explicit, normalized, end after start', () => {
    expect(parseWindow({ start: '2026-11-01', end: '2026-11-15', timeZone: 'UTC' })).toEqual({
      ok: true,
      value: { type: 'EXPLICIT', start: '2026-11-01T00:00:00', end: '2026-11-15T00:00:00', timeZone: 'UTC' },
    });
    expect(parseWindow({ start: '2026-11-01' }).ok).toBe(false);
    expect(parseWindow({ start: '2026-11-15', end: '2026-11-01' }).ok).toBe(false);
    expect(parseWindow({ window: 'week', start: '2026-11-01', end: '2026-11-15' }).ok).toBe(false);
    expect(parseWindow({ window: '2026-11', start: '2026-11-01', end: '2026-11-15' }).ok).toBe(false);
    expect(parseWindow({ window: 'explicit' }).ok).toBe(false);
  });

  it('normalizeDateTime refuses dates that do not exist', () => {
    expect(normalizeDateTime('2026-02-30')).toBeNull();
    expect(normalizeDateTime('2026-11-01T05:30')).toBe('2026-11-01T05:30:00');
    expect(normalizeDateTime('11/01/2026')).toBeNull();
  });
});

describe('parseOptions', () => {
  it('keeps --option values as text', () => {
    expect(parseOptions(['lookback_days=30', 'conversion_event=purchase', 'start_date=2026-11-01'])).toEqual({
      ok: true,
      value: { lookback_days: '30', conversion_event: 'purchase', start_date: '2026-11-01' },
    });
  });

  it('options-json merges first and keeps its types, --option wins', () => {
    expect(parseOptions(['a=2'], '{"a":1,"b":"x","n":7}')).toEqual({ ok: true, value: { a: '2', b: 'x', n: 7 } });
    expect(parseOptions([], '{"__proto__":{"x":1}}').ok).toBe(false);
  });

  it('coerceOptions: a number only where the catalog says int; a digit choice stays text', () => {
    const opts = [
      { key: 'lookback_days', type: 'int' },
      { key: 'bucket', type: 'choice' },
    ];
    expect(coerceOptions({ lookback_days: '30', bucket: '30' }, opts)).toEqual({ ok: true, value: { lookback_days: 30, bucket: '30' } });
    expect(coerceOptions({ lookback_days: 'thirty' }, opts).ok).toBe(false);
    expect(coerceOptions({ lookback_days: 30 }, opts)).toEqual({ ok: true, value: { lookback_days: 30 } });
  });

  it('refuses malformed input', () => {
    expect(parseOptions(['novalue']).ok).toBe(false);
    expect(parseOptions(['bad key=1']).ok).toBe(false);
    expect(parseOptions([], '[1]').ok).toBe(false);
    expect(parseOptions([], '{').ok).toBe(false);
  });
});
