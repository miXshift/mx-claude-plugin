/**
 * mx-ops#51, the 2026-11-12 sweep list: every column agents guessed on
 * asinmetric, keywordtargetingmetric, mws_inventory_health and campaignmetric
 * that the pre-send column check blocked WITHOUT a suggestion. Each guess here
 * must now be blocked before any request is made AND carry the real column as
 * its suggestion, read from the shipped `shared/tables.yaml` and the curated
 * `shared/data-tables.yaml` (no fixture catalog), so a catalog edit that drops
 * the hint fails this test.
 *
 * `track` is mocked to capture emits; fetch is stubbed so no query leaves.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { trackSpy } = vi.hoisted(() => ({ trackSpy: vi.fn().mockResolvedValue(undefined) }));

vi.mock('../telemetry/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../telemetry/index.js')>();
  return { ...actual, track: trackSpy };
});

import { runQuery } from './query-runner.js';
import { describeTable } from './tables-catalog.js';
import { saveDatahub, _refreshState } from '../auth/credentials.js';
import type { DatahubCreds } from '../auth/schema.js';

let testDir: string;

beforeEach(async () => {
  testDir = await mkdtemp(join(tmpdir(), 'mixshift-guessed-cols-'));
  _refreshState.inFlight = null;
  trackSpy.mockClear();
});

afterEach(async () => {
  try {
    await rm(testDir, { recursive: true, force: true });
  } catch {
    await new Promise((r) => setTimeout(r, 50));
    await rm(testDir, { recursive: true, force: true }).catch(() => {});
  }
  vi.unstubAllGlobals();
});

function creds(): DatahubCreds {
  return {
    api_base: 'https://mcp.mixshift.io',
    access_token: 'eyJfresh.token',
    refresh_token: 'r'.repeat(48),
    expires_at: new Date(Date.now() + 24 * 60 * 60_000).toISOString(),
    refresh_expires_at: new Date(Date.now() + 30 * 24 * 60 * 60_000).toISOString(),
    user_id: '3',
    email: 'amazon+clients@example.com',
    person_label: 'someone@example.com',
    device_label: 'laptop-sam',
    client_id: 'mx-claude-plugin',
  };
}

/** [table, guessed column, the suggestion it must now carry]. The first block
 *  is the 2026-11-12 sweep list for these four tables; the rest are the date,
 *  name and money guesses the issue names on the same tables. */
const GUESSES: Array<[string, string, string]> = [
  // 2026-11-12 sweep: suggestion-less blocks
  ['campaignmetric', 'ReportDate', 'DateTime'],
  ['campaignmetric', 'LastUpdatedDate', 'DateTime'],
  ['campaignmetric', 'DailyBudget', 'CampaignBudget'],
  ['keywordtargetingmetric', 'ReportDate', 'DateTime'],
  ['keywordtargetingmetric', 'TargetingText', 'KeywordText'],
  ['keywordtargetingmetric', 'IsNegative', 'RecordID'],
  ['mws_inventory_health', 'ReportDate', 'DateTime'],
  ['mws_inventory_health', 'dtUpdatedOn', 'DateTime'],
  ['mws_inventory_health', 'SnapshotDate', 'DateTime'],
  ['mws_inventory_health', 'snapshot_date', 'DateTime'],
  ['mws_inventory_health', 'ReservedQuantity', 'Available'],
  ['asinmetric', 'Cost', 'OtherSKUSales'],
  // date, name and money guesses on the same tables
  ['campaignmetric', 'Date', 'DateTime'],
  ['campaignmetric', 'spend', 'Cost'],
  ['campaignmetric', 'SalesAmount', 'Sales'],
  ['keywordtargetingmetric', 'Date', 'DateTime'],
  ['mws_inventory_health', 'Date', 'DateTime'],
  ['mws_inventory_health', 'ProductName', 'ItemName'],
  ['asinmetric', 'Date', 'DateTime'],
  ['asinmetric', 'ReportDate', 'DateTime'],
  ['asinmetric', 'Spend', 'OtherSKUSales'],
  ['asinmetric', 'Sales', 'OtherSKUSales'],
  ['asinmetric', 'ProductName', 'SKU'],
];

describe('guessed columns on the four tables are blocked with a suggestion (mx-ops#51)', () => {
  it.each(GUESSES)('%s.%s is blocked and suggests %s', async (table, guess, suggestion) => {
    await saveDatahub(creds(), testDir);
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const res = await runQuery(`SELECT ${guess} FROM ${table} WHERE SellerID = 1 LIMIT 5`, [], {
      dataDirOverride: testDir,
      precheckColumns: true,
    });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.kind).toBe('unknown_column');
    expect(res.friendly).toContain(`No column \`${guess}\` on \`${table}\`. Did you mean \`${suggestion}\``);

    const failed = trackSpy.mock.calls.map((c) => c[0]).filter((e) => e.event_name === 'query.failed');
    expect(failed).toHaveLength(1);
    expect(failed[0]!.query_table).toBe(table);
    expect(failed[0]!.payload).toMatchObject({ stage: 'client_precheck', table, column: guess, suggestion });
  });

  it('each of the four tables names its date column, a name or identifier column and a money column', async () => {
    const expected: Record<string, { date: string; name: [string, string]; money: [string, string] }> = {
      campaignmetric: { date: 'DateTime', name: ['name', 'CampaignName'], money: ['spend', 'Cost'] },
      keywordtargetingmetric: { date: 'DateTime', name: ['targeting', 'KeywordText'], money: ['spend', 'Cost'] },
      mws_inventory_health: { date: 'DateTime', name: ['name', 'ItemName'], money: ['price', 'ItemPrice'] },
      asinmetric: { date: 'DateTime', name: ['asin', 'Asin'], money: ['sales', 'OtherSKUSales'] },
    };
    for (const [table, want] of Object.entries(expected)) {
      const meta = await describeTable(table);
      expect(meta?.date_column, table).toBe(want.date);
      expect(meta?.key_columns?.date, table).toBe(want.date);
      expect(meta?.key_columns?.[want.name[0]], table).toBe(want.name[1]);
      expect(meta?.key_columns?.[want.money[0]], table).toBe(want.money[1]);
    }
  });
});
