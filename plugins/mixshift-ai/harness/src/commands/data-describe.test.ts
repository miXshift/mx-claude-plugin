/**
 * `mixshift data describe spapi_settlement` warns about the unindexed date
 * look-alikes (mx-ops#85).
 *
 * `spapi_settlement` has three date columns and only `Posted-date-time` is
 * indexed (with the integer SellerID). `Posted-date` and `Deposit-date` are
 * legal to filter on, so nothing errors: the query scans the whole table and a
 * large tenant hits the 60s timeout. These tests run the real `data describe`
 * command against the shipped catalog and check both outputs an agent reads:
 * the text (stderr) and `--json` (stdout).
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { Command } from 'commander';

import { registerDataCommands } from './data.js';

function buildProgram(): Command {
  const program = new Command();
  program.exitOverride();
  program.configureOutput({ writeOut: () => {}, writeErr: () => {} });
  program.option('--json', 'emit machine-readable JSON to stdout', false);
  registerDataCommands(program);
  return program;
}

async function run(...args: string[]): Promise<{ stdout: string; stderr: string }> {
  let stdout = '';
  let stderr = '';
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    stdout += String(chunk);
    return true;
  });
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
    stderr += String(chunk);
    return true;
  });
  await buildProgram().parseAsync(['node', 'mixshift', ...args]);
  return { stdout, stderr };
}

/** What every form of the guidance must say, per the item's acceptance criteria. */
function expectSettlementGuidance(text: string): void {
  // Names both look-alikes as unindexed, and that filtering on them scans the table.
  expect(text).toContain('`Posted-date`');
  expect(text).toContain('`Deposit-date`');
  expect(text).toMatch(/not indexed/);
  expect(text).toMatch(/scans the whole table/);
  // Names the indexed filter: Posted-date-time with the integer SellerID, in month chunks.
  expect(text).toContain('`Posted-date-time`');
  expect(text).toMatch(/integer `SellerID` plus a range on `Posted-date-time`/);
  expect(text).toMatch(/one month at a time/);
  // States the attribution difference without picking a winner.
  expect(text).toMatch(/same day as `Posted-date-time` or one day later/);
  expect(text).toMatch(/Neither column is the authoritative one/);
  // Names the calendar each date column is on and that no time of day is kept (mx-ops#658).
  expect(text).toMatch(/No date column here carries a time of day/);
  expect(text).toMatch(/UTC calendar date/);
  expect(text).toMatch(/agency's own time zone/);
  expect(text).toContain('finances.list_transactions');
}

describe('data describe spapi_settlement (mx-ops#85)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('text output names the key columns and the unindexed look-alikes', async () => {
    const { stdout, stderr } = await run('data', 'describe', 'spapi_settlement');
    expect(stdout).toBe('');
    expect(stderr).toContain('- **date column**: `Posted-date-time`');
    expect(stderr).toContain('- **seller column**: `SellerID`');
    expect(stderr).toContain('**Before you name a column:**');
    expectSettlementGuidance(stderr);
    // The gotchas come after the scoping lines, as the last thing read.
    expect(stderr.indexOf('**Before you name a column:**')).toBeGreaterThan(
      stderr.indexOf('- **seller column**'),
    );
  });

  it('--json output carries key_columns and the same gotchas', async () => {
    const { stdout } = await run('--json', 'data', 'describe', 'spapi_settlement');
    const out = JSON.parse(stdout) as {
      status: string;
      table: { name: string; date_column?: string; key_columns?: Record<string, string>; gotchas?: string[] };
    };
    expect(out.status).toBe('ok');
    expect(out.table.name).toBe('spapi_settlement');
    expect(out.table.date_column).toBe('Posted-date-time');
    expect(out.table.key_columns).toEqual({ date: 'Posted-date-time', seller: 'SellerID' });
    expect(out.table.gotchas?.length).toBe(4);
    expectSettlementGuidance(out.table.gotchas!.join('\n'));
  });
});
