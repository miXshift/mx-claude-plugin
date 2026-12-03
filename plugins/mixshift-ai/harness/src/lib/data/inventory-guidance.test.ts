import { describe, it, expect, beforeEach } from 'vitest';
import { readFile, readdir } from 'node:fs/promises';

import { describeTable } from './tables-catalog.js';
import { getQueryEntry, resetCatalogCache } from '../prefetch/sql-library.js';
import { pluginPath } from '../prefetch/plugin-root.js';

// Seller Central inventory guidance: mws_inventory_history has one row per SKU
// per day, and SKUs that share one FNSKU pool (commingled or stickerless) each
// carry the pool's full quantities. A stock total takes one value per pool per
// day (MAX per SellerID, day, ASIN, FNSKU, InventoryCondition), leaves out
// merchant-fulfilled rows, then sums the pools.

const code = (sql: string): string =>
  sql
    .split(/\r?\n/)
    .filter((l) => !l.trim().startsWith('--'))
    .join('\n');

async function librarySql(file: string): Promise<string> {
  return readFile(pluginPath('shared', 'sql-library', file), 'utf8');
}

describe('mws_inventory_history table guidance', () => {
  it('warns against summing rows and points to LIB-INVENTORY-01', async () => {
    const t = await describeTable('mws_inventory_history');
    expect(t).not.toBeNull();
    expect(t!.description).toMatch(/FNSKU pool/);
    expect(t!.description).toMatch(/never SUM quantity columns across rows/);
    expect(t!.description).toContain('LIB-INVENTORY-01');
    const gotchas = t!.gotchas!.join(' ');
    expect(gotchas).toMatch(/MAX per \(SellerID, DATE\(DateTime\), ASIN, FNSKU, InventoryCondition\)/);
    expect(gotchas).toMatch(/'DEFAULT'/);
  });

  it('is in the column schema notes too', async () => {
    const text = (await readFile(pluginPath('shared', 'tables.yaml'), 'utf8')).replace(/\r\n/g, '\n');
    const start = text.indexOf('\n  mws_inventory_history:\n');
    const entry = text.slice(start, text.indexOf('\n  targetexpressionsmetric:\n', start));
    expect(entry).toMatch(/notes: \|/);
    expect(entry).toContain('LIB-INVENTORY-01');
  });

  it('mx-max-report sends hand-written Seller Central stock reads to the library query', async () => {
    const skill = await readFile(pluginPath('skills', 'mx-max-report', 'SKILL.md'), 'utf8');
    expect(skill).toMatch(/Never sum\s+`mws_inventory_history` rows/);
    expect(skill).toContain('shared/sql-library/LIB-INVENTORY-01.sql');
    // The battery's numbered trap list stays at six.
    expect(skill).toContain('The six traps the battery');
    expect(skill).not.toMatch(/^7\. \*\*/m);
  });
});

describe('LIB-INVENTORY-01', () => {
  beforeEach(() => resetCatalogCache());

  it('is registered and its file exists', async () => {
    const entry = await getQueryEntry('LIB-INVENTORY-01');
    expect(entry.file).toBe('LIB-INVENTORY-01.sql');
    expect(await librarySql(entry.file!)).toContain('-- ID: LIB-INVENTORY-01');
  });

  it('takes one value per pool per day, leaves out merchant-fulfilled rows, then sums the pools', async () => {
    const sql = code(await librarySql('LIB-INVENTORY-01.sql'));
    expect(sql).toMatch(/GROUP BY h\.SellerID, DATE\(h\.DateTime\), h\.ASIN, h\.FNSKU, h\.InventoryCondition/);
    for (const c of [
      'FulfillableQuantity',
      'InboundWorkingQuantity',
      'InboundShippedQuantity',
      'InboundReceivingQuantity',
      'TotalReservedQuantity',
      'TotalUnfulfillableQuantity',
    ]) {
      expect(sql, c).toContain(`MAX(h.${c})`);
      expect(sql, c).toContain(`SUM(p.${c})`);
    }
    expect(sql).not.toMatch(/SUM\(h\./); // never a sum over raw rows
    expect(sql).toMatch(/h\.FulfillmentChannel IS NULL\s+OR h\.FulfillmentChannel NOT IN \('DEFAULT', 'Merchant', 'MFN', 'FBM'\)/);
    expect(sql).toContain(':asin IS NULL OR h.ASIN = :asin');
    expect(sql).toMatch(/GROUP BY p\.snapshot_date, p\.ASIN/);
    expect(sql).toMatch(/ORDER BY snapshot_date, asin/); // deterministic paging
  });
});

describe('every library query that reads mws_inventory_history quantities', () => {
  it('sums raw rows only as a zero-stock test', async () => {
    const dir = pluginPath('shared', 'sql-library');
    const files = (await readdir(dir)).filter((f) => f.endsWith('.sql'));
    const readers: string[] = [];
    for (const f of files) {
      const sql = code(await readFile(`${dir}/${f}`, 'utf8'));
      if (!/\bmws_inventory_history\b/i.test(sql)) continue;
      readers.push(f);
      const alias = sql.match(/\bmws_inventory_history\s+(?:AS\s+)?(?!WHERE\b|JOIN\b|GROUP\b)(\w+)/i)?.[1];
      // Sums over the raw rows: on the table's alias, or unqualified.
      const raw = alias ? `(?:${alias}\\.)?` : '';
      const rawSums = sql.match(new RegExp(`SUM\\(${raw}\\w*Quantity\\)`, 'gi')) ?? [];
      for (const s of rawSums) {
        // A row sum is 0 exactly when every pool is 0, so `HAVING SUM(...) = 0` is safe.
        expect(sql, `${f}: ${s}`).toContain(`HAVING ${s} = 0`);
      }
    }
    // Every reader obeys the rule above; new safe readers are fine, the two known ones must be there.
    expect(readers).toEqual(expect.arrayContaining(['CS-29.sql', 'LIB-INVENTORY-01.sql']));
  });
});
