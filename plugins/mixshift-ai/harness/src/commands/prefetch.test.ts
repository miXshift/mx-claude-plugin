/**
 * `mixshift prefetch` text render (mx-ops#44): an all-empty pull must never
 * print "Prefetch complete", and empty queries are named.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderResult, ALL_EMPTY_REASON } from './prefetch.js';
import type { PrefetchResult, PrefetchQueryResult } from '../lib/prefetch/runner.js';

function result(queries: PrefetchQueryResult[], extra: Partial<PrefetchResult> = {}): PrefetchResult {
  const ok = queries.filter((q) => q.status === 'ok');
  const empty = ok.filter((q) => (q.rowCount ?? 0) === 0).map((q) => q.id);
  const failed = queries.some((q) => q.status === 'failed');
  return {
    brand_slug: 'foragers-pantry',
    skill_id: 'mx-search-term-harvest',
    run_date: '2026-08-13',
    artifact_paths: {
      run_dir: '/tmp/run',
      data_json_path: '/tmp/run/data.json',
      data_md_path: '/tmp/run/data.md',
    },
    queries,
    total_duration_ms: 42,
    label_lens: null,
    lens_warnings: [],
    partial_failure: failed,
    has_deferred: queries.some((q) => q.status === 'deferred'),
    all_empty: ok.length > 0 && empty.length === ok.length && !failed,
    empty_count: empty.length,
    empty_queries: empty,
    ...extra,
  };
}

let out = '';
beforeEach(() => {
  out = '';
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown): boolean => {
    out += String(chunk);
    return true;
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('prefetch renderResult — all-empty pulls (mx-ops#44)', () => {
  it('all-empty run: no "Prefetch complete" line; NO DATA headline, reason, and every empty query listed', () => {
    renderResult(
      result([
        { id: 'STDP-03', status: 'ok', rowCount: 0, durationMs: 5 },
        { id: 'STH-01', status: 'ok', rowCount: 0, durationMs: 5 },
        { id: 'STDP-04', status: 'deferred', missing_params: ['search_terms'] },
      ]),
      false,
    );

    expect(out).not.toContain('Prefetch complete');
    expect(out).toContain('⚠ Prefetch found NO DATA — mx-search-term-harvest for foragers-pantry (2026-08-13)');
    expect(out).toContain(ALL_EMPTY_REASON);
    expect(out).toContain('Empty queries (0 rows — all of them):');
    expect(out).toContain('∅ STDP-03');
    expect(out).toContain('∅ STH-01');
  });

  it('partly empty run: keeps "Prefetch complete" and lists the empty query under its own heading', () => {
    renderResult(
      result([
        { id: 'STDP-03', status: 'ok', rowCount: 120, durationMs: 5 },
        { id: 'STH-01', status: 'ok', rowCount: 0, durationMs: 5 },
      ]),
      false,
    );

    expect(out).toContain('✓ Prefetch complete');
    expect(out).not.toContain('NO DATA');
    expect(out).toContain('Empty queries (returned 0 rows):');
    expect(out).toContain('∅ STH-01');
    expect(out).not.toContain('∅ STDP-03');
  });

  it('regression: every query has rows -> output exactly as before (no empty section)', () => {
    renderResult(
      result([
        { id: 'STDP-03', status: 'ok', rowCount: 120, durationMs: 5 },
        { id: 'STH-01', status: 'ok', rowCount: 7, durationMs: 5 },
      ]),
      false,
    );

    expect(out).toBe(
      '\n✓ Prefetch complete — mx-search-term-harvest for foragers-pantry (2026-08-13)\n' +
        '  - queries: 2 ok\n' +
        '  - duration: 42 ms\n' +
        '  - data.json: /tmp/run/data.json\n' +
        '  - data.md:   /tmp/run/data.md\n' +
        '\n',
    );
  });

  it('--json carries all_empty, empty_count and empty_queries', () => {
    renderResult(result([{ id: 'STDP-03', status: 'ok', rowCount: 0, durationMs: 5 }]), true);
    const parsed = JSON.parse(out) as PrefetchResult;
    expect(parsed.all_empty).toBe(true);
    expect(parsed.empty_count).toBe(1);
    expect(parsed.empty_queries).toEqual(['STDP-03']);
  });
});
