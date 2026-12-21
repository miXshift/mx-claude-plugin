import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Command } from 'commander';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';

vi.mock('../lib/auth/actor-email.js', () => ({
  resolveActorEmail: vi.fn(async () => undefined),
}));

vi.mock('../lib/telemetry/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/telemetry/index.js')>();
  return {
    ...actual,
    track: vi.fn(async () => {}),
    maybeFlush: vi.fn(async () => ({ status: 'sent', events_sent: 1 })),
  };
});

import { registerFeedbackCommand, NOT_SIGNED_IN } from './feedback.js';
import { track, maybeFlush, EventName } from '../lib/telemetry/index.js';
import { saveCredentials } from '../lib/auth/credentials.js';
import { credentialsPath } from '../lib/paths/resolve.js';
import type { Credentials, DatahubCreds, ServiceCreds } from '../lib/auth/schema.js';

function datahub(): DatahubCreds {
  return {
    api_base: 'https://mcp.mixshift.io',
    access_token: 'a'.repeat(24),
    refresh_token: 'r'.repeat(24),
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    refresh_expires_at: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    user_id: 'user-123',
    email: 'ops@acmeco.com',
    person_label: 'taylor.rivera@example.com',
    device_label: 'test-host',
    client_id: 'mx-claude-plugin',
  };
}

function service(): ServiceCreds {
  return {
    api_base: 'https://mcp.mixshift.io',
    client_id: 'svc_abcdefgh1234',
    client_secret: 's'.repeat(24),
    label: 'ppc_placement_mod_key',
  };
}

async function writeCreds(dataDir: string, blocks: Partial<Credentials>): Promise<void> {
  await saveCredentials(
    { schema_version: 2, created_at: new Date().toISOString(), ...blocks },
    dataDir,
  );
}

function buildProgram(): Command {
  const program = new Command();
  program.exitOverride();
  program.configureOutput({ writeOut: () => {}, writeErr: () => {} });
  program
    .option('--json', 'emit machine-readable JSON to stdout', false)
    .option('--data-dir <path>', 'override MIXSHIFT_DATA_DIR');
  registerFeedbackCommand(program);
  return program;
}

let dataDir: string;
let stderr: string[];
let stdout: string[];
let prevExitCode: typeof process.exitCode;

/** Run `mixshift --data-dir <tmp> [extra globals] feedback ...args`. */
async function run(args: string[], globals: string[] = []): Promise<void> {
  await buildProgram().parseAsync([
    'node',
    'mixshift',
    '--data-dir',
    dataDir,
    ...globals,
    'feedback',
    ...args,
  ]);
}

beforeEach(async () => {
  vi.clearAllMocks();
  dataDir = await mkdtemp(join(tmpdir(), 'mxs-feedback-test-'));
  stderr = [];
  stdout = [];
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    stderr.push(String(chunk));
    return true;
  });
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    stdout.push(String(chunk));
    return true;
  });
  prevExitCode = process.exitCode;
  process.exitCode = undefined;
});

afterEach(async () => {
  vi.restoreAllMocks();
  process.exitCode = prevExitCode;
  await rm(dataDir, { recursive: true, force: true });
});

describe('feedback command', () => {
  beforeEach(async () => {
    await writeCreds(dataDir, { datahub: datahub() });
  });

  it('preserves a report beyond the former 2,000-character client cap', async () => {
    const report = `capture-integrity:${'x'.repeat(2_001)}`;

    await run([report]);

    expect(track).toHaveBeenCalledOnce();
    expect(vi.mocked(track).mock.calls[0][0]).toMatchObject({
      payload: { message: report },
    });
  });

  it('carries capability_gap through to the event payload', async () => {
    // The category the AGENT files, not the user: a step of the user's task had
    // no MixShift operation, so the work left MixShift. It is the only record
    // of that class of miss -- an uncataloged operation id is refused before
    // any request is issued, so a gap the agent routes around emits nothing at
    // all. If this stops reaching the payload, the gap goes back to invisible.
    await run([
      'No SB ad-creation operation; placed 12 video creatives by hand in the console.',
      '--category',
      'capability_gap',
      '--skill',
      'mx-amazon-ads',
    ]);

    expect(track).toHaveBeenCalledOnce();
    expect(vi.mocked(track).mock.calls[0][0]).toMatchObject({
      // skill_id rides INSIDE payload, alongside category, not at the top
      // level of the event.
      payload: { category: 'capability_gap', skill_id: 'mx-amazon-ads' },
    });
  });

  it('still defaults to comment when no category is given', async () => {
    await run(['just a note']);

    expect(vi.mocked(track).mock.calls[0][0]).toMatchObject({
      payload: { category: 'comment' },
    });
  });

  it.each([
    ['capabilty_gap', 'a typo'],
    ['capability-gap', 'the hyphenated spelling'],
    ['CAPABILITY_GAP', 'the wrong case'],
    ['', 'an empty value'],
  ])('rejects %s (%s) instead of filing it under a category nobody queries', async (bad) => {
    // Without this, commander accepts any string and the TS union is erased at
    // runtime, so a near-miss lands in the payload and the report is filed,
    // looks fine, and is invisible to every query that groups by category.
    // These cases are also what keeps the two tests above honest: they pass on
    // an unmodified main, so THIS is the one that fails if validation is
    // dropped.
    await run(['a real report', '--category', bad]);

    expect(track).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });

  it('names the full valid set when it rejects, so the caller can self-correct', async () => {
    await run(['x', '--category', 'nope']);

    const out = stderr.join('');
    for (const valid of ['bug', 'feature_request', 'comment', 'capability_gap', 'other']) {
      expect(out).toContain(valid);
    }
    expect(out).toContain("got 'nope'");
  });
});

describe('feedback requires a stored credential (mx-ops#736)', () => {
  it('refuses with exit 1 and sends no feedback.submitted event when nothing is stored', async () => {
    await run(['the export is slow', '--category', 'bug']);

    expect(process.exitCode).toBe(1);
    expect(track).not.toHaveBeenCalled();
    expect(maybeFlush).not.toHaveBeenCalled();
    const err = stderr.join('');
    expect(err).toContain(NOT_SIGNED_IN);
    expect(err).toContain('mixshift auth login');
    expect(err).not.toMatch(/Feedback sent|queued locally/);
  });

  it('refuses in --json with status error and code not_authenticated', async () => {
    await run(['the export is slow'], ['--json']);

    expect(process.exitCode).toBe(1);
    expect(track).not.toHaveBeenCalled();
    expect(JSON.parse(stdout.join(''))).toEqual({
      status: 'error',
      code: 'not_authenticated',
      message: NOT_SIGNED_IN,
    });
  });

  it('refuses when the credentials file is unreadable', async () => {
    const path = credentialsPath(dataDir);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, '{ not json', 'utf-8');

    await run(['the export is slow']);

    expect(process.exitCode).toBe(1);
    expect(track).not.toHaveBeenCalled();
  });

  it('sends when a human sign-in (datahub) is stored', async () => {
    await writeCreds(dataDir, { datahub: datahub() });

    await run(['the export is slow', '--category', 'bug']);

    expect(process.exitCode).toBeUndefined();
    expect(track).toHaveBeenCalledOnce();
    expect(vi.mocked(track).mock.calls[0][0]).toMatchObject({
      event_name: EventName.FeedbackSubmitted,
      payload: { category: 'bug', message: 'the export is slow' },
    });
    expect(stderr.join('')).toContain('Feedback sent to MixShift ops');
  });

  it('sends when only a service credential is stored', async () => {
    await writeCreds(dataDir, { service: service() });

    await run(['nightly run hit a gap', '--category', 'capability_gap']);

    expect(process.exitCode).toBeUndefined();
    expect(track).toHaveBeenCalledOnce();
    expect(vi.mocked(track).mock.calls[0][0]).toMatchObject({
      event_name: EventName.FeedbackSubmitted,
      payload: { category: 'capability_gap' },
    });
  });
});
