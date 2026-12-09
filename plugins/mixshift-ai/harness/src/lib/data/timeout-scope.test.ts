import { describe, it, expect } from 'vitest';
import { deriveTimeoutScope } from './query-runner.js';

describe('deriveTimeoutScope (mx-ops#183)', () => {
  it('a 90-day, 3-seller query on campaignmetric gives 90 and 3', () => {
    const sql =
      "SELECT SUM(Cost) FROM campaignmetric WHERE SellerID IN (574, 575, 576) " +
      "AND DateTime >= '2026-07-01' AND DateTime < '2026-09-29'";
    expect(deriveTimeoutScope(sql)).toEqual({ lookback_days: 90, seller_count: 3 });
  });

  it('gives nulls when there is no date literal and no seller filter', () => {
    expect(deriveTimeoutScope('SELECT COUNT(*) FROM campaignmetric')).toEqual({
      lookback_days: null,
      seller_count: null,
    });
  });

  it('one date literal is not a window', () => {
    expect(
      deriveTimeoutScope("SELECT 1 FROM campaignmetric WHERE DateTime >= '2026-07-01'").lookback_days,
    ).toBe(null);
  });

  it('reads timestamps and ignores the time part', () => {
    const sql =
      "SELECT 1 FROM t WHERE DateTime BETWEEN '2026-01-01 00:00:00' AND '2026-01-31 23:59:59'";
    expect(deriveTimeoutScope(sql).lookback_days).toBe(30);
  });

  it('skips impossible dates', () => {
    const sql = "SELECT 1 FROM t WHERE d IN ('2026-02-31', '2026-02-01', '2026-02-11')";
    expect(deriveTimeoutScope(sql).lookback_days).toBe(10);
  });

  it('reads a YYYYMMDD DateKey range only when the SQL names DateKey', () => {
    expect(
      deriveTimeoutScope('SELECT 1 FROM campaignmetric WHERE DateKey BETWEEN 20260101 AND 20260301')
        .lookback_days,
    ).toBe(59);
    expect(
      deriveTimeoutScope('SELECT 1 FROM campaign WHERE CampaignID IN (20260101, 20260301)').lookback_days,
    ).toBe(null);
  });

  it('counts distinct sellers across = and IN, aliases, backticks and quotes', () => {
    const sql =
      "SELECT 1 FROM campaignmetric c WHERE (c.SellerID = 1 OR `SellerID` IN ('1', 2, \"3\")) " +
      'OR seller_id = 4';
    expect(deriveTimeoutScope(sql).seller_count).toBe(4);
  });

  it('a join on SellerID is not a seller filter', () => {
    const sql =
      'SELECT 1 FROM campaignmetric c JOIN seller s ON s.ID = c.SellerID AND c.SellerID = s.ID ' +
      'WHERE c.SellerID = 9';
    expect(deriveTimeoutScope(sql).seller_count).toBe(1);
  });

  it('placeholders and subqueries make the count unknown', () => {
    expect(deriveTimeoutScope('SELECT 1 FROM t WHERE SellerID = ?').seller_count).toBe(null);
    expect(deriveTimeoutScope('SELECT 1 FROM t WHERE SellerID IN (?, ?)').seller_count).toBe(null);
    expect(
      deriveTimeoutScope('SELECT 1 FROM t WHERE SellerID IN (SELECT ID FROM seller)').seller_count,
    ).toBe(null);
  });

  it('does not take a longer column name for SellerID', () => {
    expect(deriveTimeoutScope('SELECT 1 FROM t WHERE amazon_seller_id = 5').seller_count).toBe(null);
  });

  it('ignores literals inside comments', () => {
    const sql =
      "SELECT 1 FROM t -- SellerID = 7 '2025-01-01'\nWHERE SellerID = 8 " +
      "AND d BETWEEN '2026-01-01' AND '2026-01-08'";
    expect(deriveTimeoutScope(sql)).toEqual({ lookback_days: 7, seller_count: 1 });
  });
});
