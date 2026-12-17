/**
 * runSnapshot end to end with its I/O mocked: never publish a board built
 * without ads or retail data, keep --brand runs out of site/, the run lock,
 * resuming across UTC midnight, and the inline page. The clock is pinned
 * through the `now` option; nothing here reads the real clock.
 */
import { mkdtemp, readFile, writeFile, mkdir, stat, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const INDEX = {
  discovered_at: '2026-12-17T00:00:00Z',
  brands: [
    { slug: 'alpha', display_name: 'Alpha', ads_active: true, retail_active: true, is_dormant: false, cold_started: false,
      accounts: [{ seller_id: 1, seller_name: 'Alpha US', merchant_alias: '', account_type: 'SC', marketplace: 'US', region: 'NA', is_active: true, is_mws_user: true, ads_active: true, retail_active: true }] },
    { slug: 'beta', display_name: 'Beta', ads_active: true, retail_active: true, is_dormant: false, cold_started: false,
      accounts: [{ seller_id: 2, seller_name: 'Beta US', merchant_alias: '', account_type: 'SC', marketplace: 'US', region: 'NA', is_active: true, is_mws_user: true, ads_active: true, retail_active: true }] },
  ],
};

vi.mock('../clients/index.js', () => ({
  readIndex: vi.fn(async () => ({ index: INDEX, source: 'file', path: 'x' })),
  isStale: () => false,
  filterIndex: (i: typeof INDEX) => i.brands,
  runDiscoveryAndPersist: vi.fn(),
}));
vi.mock('../timeline/client.js', () => ({ createTimelineClient: () => ({}), listAllEvents: async () => ({ ok: true, events: [] }) }));
vi.mock('../auth/credentials.js', () => ({ loadCredentials: async () => ({ credentials: null }), getValidAccessToken: async () => 'token' }));
vi.mock('../calibration/confirm-flow.js', () => ({
  prepareConfirmation: async () => {
    throw new Error('no config in tests');
  },
  applyConfirmation: async () => ({ effective_config: {} }),
}));
const fetchWarehouse = vi.fn();
vi.mock('./queries.js', async (orig) => ({ ...(await orig<typeof import('./queries.js')>()), fetchWarehouse: (...a: unknown[]) => fetchWarehouse(...a) }));

const { runSnapshot, SnapshotError, inlinePage, groupActivities } = await import('./snapshot.js');

const T = Date.parse('2026-12-17T00:10:00Z');

function warehouse(errors: Array<{ family: string; message: string }> = []) {
  const day = (d: string) => new Map([[d, { spend: 10, ad_sales: 40 }]]);
  const retail = (d: string) => new Map([[d, { sales: 100, units: 5 }]]);
  return {
    ads: errors.some((e) => e.family === 'ads') ? new Map() : new Map([[1, day('2026-12-15')], [2, day('2026-12-15')]]),
    retail: errors.some((e) => e.family === 'retail') ? new Map() : new Map([[1, retail('2026-12-15')], [2, retail('2026-12-15')]]),
    limits: new Map(), inventory: new Map(), skus: new Map(), skuEnd: new Map(), errors,
  };
}

const exists = async (p: string): Promise<boolean> => stat(p).then(() => true, () => false);

let out: string;
beforeEach(async () => {
  out = await mkdtemp(join(tmpdir(), 'portfolio-'));
  fetchWarehouse.mockReset();
});

describe('runSnapshot', () => {
  it('writes the board when ads and retail read', async () => {
    fetchWarehouse.mockResolvedValue(warehouse());
    const r = await runSnapshot({ outDir: out, reports: false, now: () => T, dataDir: out });
    expect(r).toMatchObject({ status: 'complete', partial: false, accounts: 2 });
    const data = JSON.parse(await readFile(join(out, 'site', 'data.json'), 'utf-8'));
    expect(data.meta).toMatchObject({ partial: false, accounts_total: 2 });
    expect(await exists(join(out, 'site', 'inline.html'))).toBe(true);
    expect(r.page_sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('never publishes a board built without ads or retail, and names a sign-in problem', async () => {
    fetchWarehouse.mockResolvedValue(warehouse([{ family: 'ads', message: 'No credentials configured. Sign in first.' }]));
    await expect(runSnapshot({ outDir: out, reports: false, now: () => T, dataDir: out })).rejects.toMatchObject({ kind: 'not_authenticated' });
    expect(await exists(join(out, 'site', 'data.json'))).toBe(false);

    fetchWarehouse.mockResolvedValue(warehouse([{ family: 'retail', message: 'query timed out' }]));
    const err = await runSnapshot({ outDir: out, reports: false, now: () => T, dataDir: out }).catch((e) => e);
    expect(err).toBeInstanceOf(SnapshotError);
    expect(err.kind).toBe('warehouse_unavailable');
  });

  it('keeps a --brand run out of site/, and a full run afterwards covers every brand', async () => {
    fetchWarehouse.mockResolvedValue(warehouse());
    const part = await runSnapshot({ outDir: out, reports: false, brands: ['alpha'], now: () => T, dataDir: out });
    expect(part).toMatchObject({ status: 'complete', partial: true, accounts: 1 });
    expect(part.data_file).toContain(join(out, 'partial'));
    expect(await exists(join(out, 'site', 'data.json'))).toBe(false);
    const full = await runSnapshot({ outDir: out, reports: false, now: () => T + 60_000, dataDir: out });
    expect(full).toMatchObject({ partial: false, accounts: 2 });
  });

  it('refuses while a live run holds the lock and takes over a dead one', async () => {
    fetchWarehouse.mockResolvedValue(warehouse());
    await mkdir(out, { recursive: true });
    await writeFile(join(out, 'run.lock'), JSON.stringify({ pid: process.pid, at: T, expires_at: T + 60_000 }));
    expect((await runSnapshot({ outDir: out, reports: false, now: () => T, dataDir: out })).status).toBe('busy');
    await writeFile(join(out, 'run.lock'), JSON.stringify({ pid: 999_999_999, at: T, expires_at: T + 60_000 }));
    expect((await runSnapshot({ outDir: out, reports: false, now: () => T, dataDir: out })).status).toBe('complete');
    expect(await exists(join(out, 'run.lock'))).toBe(false);
  });

  it('resumes an unfinished run across UTC midnight instead of starting over', async () => {
    fetchWarehouse.mockResolvedValue(warehouse());
    await writeFile(
      join(out, 'state.json'),
      JSON.stringify({ run_id: '2026-12-16-abc123', today: '2026-12-16', started_at: '2026-12-16T23:55:00Z', phase: 'assemble', jobs: [], sellers: [1, 2], filter_key: '|reports' }),
    );
    const r = await runSnapshot({ outDir: out, now: () => T, dataDir: out });
    expect(r.run_id).toBe('2026-12-16-abc123');
  });
});

describe('runSnapshot, third review', () => {
  it('never publishes an empty board: no sign-in in a fresh sandbox reads as not_authenticated', async () => {
    const idx = await import('../clients/index.js');
    vi.mocked(idx.readIndex).mockResolvedValueOnce({ index: { discovered_at: '2026-12-17T00:00:00Z', brands: [] }, source: 'empty', path: 'x' } as never);
    vi.mocked(idx.runDiscoveryAndPersist).mockRejectedValueOnce(new Error('No credentials configured. Run mixshift auth login.'));
    const err = await runSnapshot({ outDir: out, reports: false, now: () => T, dataDir: out }).catch((e) => e);
    expect(err).toBeInstanceOf(SnapshotError);
    expect(err.kind).toBe('not_authenticated');
    expect(await exists(join(out, 'site', 'data.json'))).toBe(false);
  });

  it('reuses report readings from the last 12 hours instead of pulling again', async () => {
    fetchWarehouse.mockResolvedValue(warehouse());
    const recent = new Date(T - 60 * 60_000).toISOString();
    const reading = { health: { status: 'GOOD', standing_issue: null, summary: 's', checked_at: recent }, suppressed: { rows: [], checked_at: recent } };
    await writeFile(join(out, 'history.json'), JSON.stringify({ alerts_open: {}, last_reports: { '1': reading, '2': reading } }));
    const r = await runSnapshot({ outDir: out, now: () => T, dataDir: out });
    expect(r).toMatchObject({ status: 'complete', reports: { total: 0 } });
  });

  it('keeps a partial run in its own state file', async () => {
    fetchWarehouse.mockResolvedValue(warehouse());
    await runSnapshot({ outDir: out, reports: false, brands: ['alpha'], now: () => T, dataDir: out });
    expect(await exists(join(out, 'state.json'))).toBe(false);
  });
});

describe('runSnapshot, follow-ups', () => {
  it('never pulls reports in a --brand look, even with reports on', async () => {
    fetchWarehouse.mockResolvedValue(warehouse());
    const r = await runSnapshot({ outDir: out, brands: ['alpha'], now: () => T, dataDir: out });
    expect(r).toMatchObject({ status: 'complete', partial: true, reports: { total: 0 } });
  });

  it('honors another machine\'s lock until the hard cap, and a half-written lock', async () => {
    fetchWarehouse.mockResolvedValue(warehouse());
    await mkdir(out, { recursive: true });
    await writeFile(join(out, 'run.lock'), JSON.stringify({ pid: 999_999_999, host: 'some-other-machine', at: T - 60_000, token: 'x' }));
    expect((await runSnapshot({ outDir: out, reports: false, now: () => T, dataDir: out })).status).toBe('busy');
    expect((await runSnapshot({ outDir: out, reports: false, now: () => T + 16 * 60_000, dataDir: out })).status).toBe('complete');
    // A half-written lock is held only briefly; one left behind by a killed process is cleared.
    await writeFile(join(out, 'run.lock'), '');
    await utimes(join(out, 'run.lock'), (T - 10_000) / 1000, (T - 10_000) / 1000);
    expect((await runSnapshot({ outDir: out, reports: false, now: () => T, dataDir: out })).status).toBe('busy');
    await utimes(join(out, 'run.lock'), (T - 5 * 60_000) / 1000, (T - 5 * 60_000) / 1000);
    expect((await runSnapshot({ outDir: out, reports: false, now: () => T, dataDir: out })).status).toBe('complete');
  });

  it('starts a fresh run when the saved run\'s accounts are no longer on the board', async () => {
    fetchWarehouse.mockResolvedValue(warehouse());
    await writeFile(
      join(out, 'state.json'),
      JSON.stringify({ run_id: 'old', today: '2026-12-17', started_at: '2026-12-17T00:05:00Z', phase: 'assemble', jobs: [], sellers: [99], filter_key: '|reports' }),
    );
    // Recent readings: no report is due, so the fresh run makes no Amazon calls.
    const recent = new Date(T - 60 * 60_000).toISOString();
    const reading = { health: { status: 'GOOD', standing_issue: null, summary: 's', checked_at: recent }, suppressed: { rows: [], checked_at: recent } };
    await writeFile(join(out, 'history.json'), JSON.stringify({ alerts_open: {}, last_reports: { '1': reading, '2': reading } }));
    const r = await runSnapshot({ outDir: out, now: () => T, dataDir: out });
    expect(r).toMatchObject({ status: 'complete', accounts: 2, reports: { total: 0 } });
    expect(r.run_id).not.toBe('old');
  });

  it('groups same-day changes by one person into one activity row', () => {
    const e = (ts: string, actor = 'maria@x.com') => ({ ts, actor, surface: 'plugin', summary: 'bid change', kind: 'action.ads_change_committed' });
    const rows = groupActivities([e('2026-12-16T15:00:00Z'), e('2026-12-16T14:00:00Z'), e('2026-12-16T13:00:00Z'), e('2026-12-16T12:00:00Z', 'jo@x.com'), e('2026-12-15T12:00:00Z', 'jo@x.com')]);
    expect(rows.map((r) => [r.actor, r.summary])).toEqual([
      ['maria@x.com', '3 ads changes'],
      ['jo@x.com', 'bid change'],
      ['jo@x.com', 'bid change'],
    ]);
  });
});

describe('inlinePage', () => {
  it('inserts the data before the last </body> and escapes every <', () => {
    const page = '<html><body><p>a</p><!-- </body> --><script>x</script></body></html>';
    const out = inlinePage(page, { meta: { note: '</script><b>' } });
    expect(out.indexOf('id="portfolio-data"')).toBeGreaterThan(out.indexOf('<script>x</script>'));
    expect(out).toContain('\\u003c/script>\\u003cb>');
    expect(out.match(/<\/script>/g)).toHaveLength(2);
  });
});
