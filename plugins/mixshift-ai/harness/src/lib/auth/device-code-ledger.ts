/**
 * Which device code this machine is waiting on, and which earlier ones it
 * replaced.
 *
 * The sign-in service keeps every device code it issues independently for
 * 10 minutes (in memory: a restart of the service also drops them) and
 * answers one generic `device_code_unknown_or_expired` for any code it no
 * longer has. It never invalidates an earlier code when a new one is issued.
 * The replacement happens HERE: each `auth device-init` hands the agent a new
 * code to show and poll, so the earlier code is abandoned, and before this
 * ledger nothing said so; polling the earlier code later read as a plain
 * expiry.
 *
 * So the plugin records it: `auth device-init` notes the code it issued, and
 * when one is still pending it moves that one to `superseded` and says so.
 * `auth device-poll` on a superseded code answers `superseded` instead of
 * `expired`. The ledger only changes what is reported, never the outcome: a
 * code the service says is approved is still collected.
 *
 * Stores a SHA-256 of each code, not the code (it is a short-lived bearer for
 * collecting the sign-in), plus its first group as a hint for messages.
 * Best-effort throughout: an unreadable or unwritable ledger never blocks a
 * sign-in; it only loses the superseded wording.
 */

import { createHash } from 'node:crypto';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { authDir } from '../paths/resolve.js';

/** How long after its own expiry a superseded code is still reported as superseded. */
const SUPERSEDED_KEEP_MS = 60 * 60 * 1000;
const MAX_SUPERSEDED = 10;

interface IssuedCode {
  code_sha256: string;
  /** First group of the code (e.g. "ABCD"), for messages. */
  hint: string;
  issued_at: string;
  expires_at: string;
}

interface SupersededCode extends IssuedCode {
  superseded_at: string;
}

interface Ledger {
  current?: IssuedCode;
  superseded: SupersededCode[];
}

export function deviceCodeLedgerPath(dataDirOverride?: string): string {
  return join(authDir(dataDirOverride), 'device-codes.json');
}

function hashCode(code: string): string {
  return createHash('sha256').update(code.trim().toUpperCase()).digest('hex');
}

function hintOf(code: string): string {
  return code.trim().toUpperCase().split('-')[0]!.slice(0, 4);
}

async function readLedger(dataDirOverride?: string): Promise<Ledger> {
  try {
    const parsed = JSON.parse(await readFile(deviceCodeLedgerPath(dataDirOverride), 'utf-8')) as Partial<Ledger>;
    return {
      current: parsed.current && typeof parsed.current.code_sha256 === 'string' ? parsed.current : undefined,
      superseded: Array.isArray(parsed.superseded)
        ? parsed.superseded.filter((s) => s && typeof s.code_sha256 === 'string')
        : [],
    };
  } catch {
    return { superseded: [] }; // missing or corrupt = nothing recorded
  }
}

async function writeLedger(ledger: Ledger, dataDirOverride?: string): Promise<void> {
  const path = deviceCodeLedgerPath(dataDirOverride);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const tmpPath = `${path}.tmp.${process.pid}.${Date.now()}`;
  await writeFile(tmpPath, JSON.stringify(ledger, null, 2) + '\n', { encoding: 'utf-8', mode: 0o600 });
  await chmod(tmpPath, 0o600);
  await rename(tmpPath, path);
}

function prune(superseded: SupersededCode[], now: number): SupersededCode[] {
  return superseded
    .filter((s) => Date.parse(s.expires_at) + SUPERSEDED_KEEP_MS > now)
    .slice(-MAX_SUPERSEDED);
}

export interface ReplacedCode {
  /** First group of the earlier code, e.g. "ABCD". */
  hint: string;
  issued_at: string;
}

/**
 * Record a newly issued code as the one this machine is waiting on. Returns
 * the earlier code it replaces when that one was still pending (issued here
 * and not yet expired), else null. Never throws.
 */
export async function recordIssuedDeviceCode(
  code: string,
  expiresAt: string,
  dataDirOverride?: string,
  now: number = Date.now(),
): Promise<ReplacedCode | null> {
  try {
    const ledger = await readLedger(dataDirOverride);
    const superseded = prune(ledger.superseded, now);
    const earlier = ledger.current;
    let replaced: ReplacedCode | null = null;
    if (earlier && earlier.code_sha256 !== hashCode(code) && Date.parse(earlier.expires_at) > now) {
      superseded.push({ ...earlier, superseded_at: new Date(now).toISOString() });
      replaced = { hint: earlier.hint, issued_at: earlier.issued_at };
    }
    await writeLedger(
      {
        current: {
          code_sha256: hashCode(code),
          hint: hintOf(code),
          issued_at: new Date(now).toISOString(),
          expires_at: expiresAt,
        },
        superseded: prune(superseded, now),
      },
      dataDirOverride,
    );
    return replaced;
  } catch {
    return null;
  }
}

export interface SupersededInfo {
  hint: string;
  superseded_at: string;
}

/** The record for a code a later device-init replaced, or null. Never throws. */
export async function findSupersededDeviceCode(
  code: string,
  dataDirOverride?: string,
  now: number = Date.now(),
): Promise<SupersededInfo | null> {
  const ledger = await readLedger(dataDirOverride);
  const hash = hashCode(code);
  const hit = prune(ledger.superseded, now).find((s) => s.code_sha256 === hash);
  return hit ? { hint: hit.hint, superseded_at: hit.superseded_at } : null;
}

/**
 * After a sign-in completes: nothing is waiting any more. Clears the current
 * code and drops the collected code from the superseded list. Never throws.
 */
export async function forgetDeviceCodes(code: string, dataDirOverride?: string): Promise<void> {
  try {
    const ledger = await readLedger(dataDirOverride);
    const hash = hashCode(code);
    await writeLedger(
      { superseded: ledger.superseded.filter((s) => s.code_sha256 !== hash) },
      dataDirOverride,
    );
  } catch {
    // best-effort
  }
}

/** What device-init says when it replaced a still-pending code. */
export function replacedCodeNotice(replaced: ReplacedCode): string {
  return (
    `The earlier sign-in link and code from this machine (the code starting ${replaced.hint}) ` +
    'no longer work. Use this new link and code instead.'
  );
}

/** What device-poll says for a code a later device-init replaced. */
export function supersededCodeMessage(info: SupersededInfo): string {
  return (
    `This sign-in code (starting ${info.hint}) was replaced by a newer one when device-init ran again ` +
    `at ${info.superseded_at}, so it no longer works. Poll the newest code from device-init; if you no ` +
    'longer have it, run device-init again and give the person the new link and code.'
  );
}

/** What device-poll says for a code the service no longer has. */
export const EXPIRED_CODE_MESSAGE =
  'This sign-in code has expired (codes last 10 minutes) or the sign-in service no longer has it. ' +
  'Run device-init again and give the person the new link and code.';
