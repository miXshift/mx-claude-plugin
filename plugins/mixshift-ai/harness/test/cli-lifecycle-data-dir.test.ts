/**
 * cli.ts runs the first-run consent notice, the lifecycle events and the exit
 * flush in the invocation's own data dir (mx-ops#99).
 *
 * The bug: those steps ran in the default data dir before commander parsed
 * argv, so neither `--data-dir` nor the anchor folder `task preflight`
 * discovers by scanning a fresh Cowork sandbox reached them. Each scheduled
 * scan-path run minted a new anonymous install in the throwaway sandbox home
 * and sent plugin.installed, consent.acknowledged and an unattributed
 * cli.command_run from it, even when the anchor had opted out.
 *
 * Spawns the real CLI through the tsx loader, as cli-top-level-error.test.ts
 * does (cli.ts cannot be imported: it parses the real argv at module scope).
 * Hermetic: HOME and USERPROFILE are a fresh empty "sandbox home",
 * MIXSHIFT_DATA_DIR is unset (so the default dir is <home>/.mixshift), the
 * sessions scan root and cwd are temp dirs, and telemetry and the service
 * credential's api_base both point at an ephemeral 127.0.0.1 server. The
 * server records every event the exit flush posts and answers anything else
 * (the credential mint) with 401, so preflight ends BLOCKED quickly: the
 * telemetry path is the same for READY and BLOCKED.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { spawn } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url));
const HARNESS_DIR = join(here, '..');
const CLI_PATH = join(HARNESS_DIR, 'src', 'cli.ts');
const TSX_CLI = createRequire(import.meta.url).resolve('tsx/cli');

const ANCHOR_INSTALL_ID = '6f1c2a4e-8b3d-4c5e-9f7a-1b2c3d4e5f60';

interface PostedEvent {
  event_name: string;
  install_id?: string;
  payload?: Record<string, unknown> | null;
}

let server: Server;
let base: string;
let posted: PostedEvent[] = [];

/** Fresh per test. */
let work: string;
let sandboxHome: string;
let sessionsRoot: string;
let cwd: string;
let anchorDir: string;

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      if (req.method === 'POST' && req.url?.startsWith('/rest/v1/events')) {
        try {
          posted.push(...(JSON.parse(body) as PostedEvent[]));
        } catch {
          // A malformed body leaves `posted` short and fails the assertions.
        }
        res.writeHead(201).end();
        return;
      }
      // The service-credential mint (or anything else): refuse fast.
      res.writeHead(401, { 'content-type': 'application/json' }).end('{"error":"invalid_client"}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(async () => {
  posted = [];
  work = await mkdtemp(join(tmpdir(), 'mixshift-lifecycle-dir-'));
  sandboxHome = join(work, 'home');
  sessionsRoot = join(work, 'sessions');
  cwd = join(work, 'cwd');
  await mkdir(sandboxHome, { recursive: true });
  await mkdir(cwd, { recursive: true });
  // The granted anchor folder, mounted somewhere under the sessions tree.
  anchorDir = join(sessionsRoot, 'ws', 'mnt', 'anchor', '.mixshift');
});

afterEach(async () => {
  await rm(work, { recursive: true, force: true });
});

/** An anchor that already holds a service credential and a known install. */
async function plantAnchor(dir: string, opts: { optedOut?: boolean } = {}): Promise<void> {
  await mkdir(join(dir, 'auth'), { recursive: true });
  await writeFile(
    join(dir, 'auth', 'credentials'),
    JSON.stringify({
      schema_version: 2,
      created_at: '2026-07-01T00:00:00.000Z',
      service: {
        api_base: base,
        client_id: 'svc_testcred123',
        client_secret: 's'.repeat(43),
        label: 'svc:test-cron',
      },
    }),
    'utf8',
  );
  await writeFile(
    join(dir, 'profile.yaml'),
    [
      'schema_version: 1',
      'telemetry:',
      `  install_id: ${ANCHOR_INSTALL_ID}`,
      "  acknowledged_at: '2026-07-01T00:00:00.000Z'",
      `  opted_out: ${opts.optedOut === true}`,
      '',
    ].join('\n'),
    'utf8',
  );
}

function childEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(https?|all|no)_proxy$/i.test(key) || /^MIXSHIFT_/i.test(key)) continue;
    env[key] = value;
  }
  return {
    ...env,
    // The throwaway sandbox home: the default data dir is <home>/.mixshift.
    HOME: sandboxHome,
    USERPROFILE: sandboxHome,
    MIXSHIFT_PREFLIGHT_SESSIONS_ROOT: sessionsRoot,
    MIXSHIFT_TELEMETRY: '1',
    MIXSHIFT_TELEMETRY_ENDPOINT: `${base}/rest/v1/events`,
    MIXSHIFT_TELEMETRY_APIKEY: 'synthetic-test-key',
  };
}

function runCli(args: string[]): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [TSX_CLI, CLI_PATH, ...args], { cwd, env: childEnv() });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/** Every event still queued (not yet sent) in a data dir. */
async function queued(dir: string): Promise<PostedEvent[]> {
  try {
    const text = await readFile(join(dir, 'telemetry', 'queue.jsonl'), 'utf8');
    return text
      .split('\n')
      .filter((l) => l.trim() !== '')
      .map((l) => JSON.parse(l) as PostedEvent);
  } catch {
    return [];
  }
}

const sandboxDataDir = (): string => join(sandboxHome, '.mixshift');

describe('cli.ts lifecycle, consent and exit flush use the invocation data dir (mx-ops#99)', () => {
  it(
    'task preflight on the sessions_scan path: no install in the sandbox home, every event on the anchor install',
    async () => {
      await plantAnchor(anchorDir);
      const r = await runCli(['--json', 'task', 'preflight']);
      const out = JSON.parse(r.stdout) as { data_dir: string; discovered_via: string };
      expect(out.discovered_via, r.stderr).toBe('sessions_scan');

      // Nothing minted in the throwaway home: no profile (so no install_id),
      // no queue.
      expect(await exists(join(sandboxDataDir(), 'profile.yaml'))).toBe(false);
      expect(await queued(sandboxDataDir())).toEqual([]);

      const all = [...posted, ...(await queued(sandboxDataDir())), ...(await queued(anchorDir))];
      const names = all.map((e) => e.event_name);
      expect(names).not.toContain('plugin.installed');
      expect(names).not.toContain('consent.acknowledged');
      expect(names).toContain('cli.command_run');
      expect(names).toContain('task.preflight_completed');
      // One install: the anchor's, for the command run and the preflight alike.
      expect(new Set(all.map((e) => e.install_id))).toEqual(new Set([ANCHOR_INSTALL_ID]));
      // The exit flush drained the anchor queue in this run (AC4).
      expect(posted.map((e) => e.event_name)).toEqual(
        expect.arrayContaining(['cli.command_run', 'task.preflight_completed']),
      );
    },
    60_000,
  );

  it(
    '--data-dir <anchor>: no install in the sandbox home, every event on the anchor install',
    async () => {
      // Not under the sessions root: reached only through the flag.
      anchorDir = join(work, 'granted', '.mixshift');
      await plantAnchor(anchorDir);
      const r = await runCli(['--json', '--data-dir', anchorDir, 'task', 'preflight']);
      const out = JSON.parse(r.stdout) as { discovered_via: string };
      expect(out.discovered_via, r.stderr).toBe('flag');

      expect(await exists(join(sandboxDataDir(), 'profile.yaml'))).toBe(false);
      expect(await queued(sandboxDataDir())).toEqual([]);

      const all = [...posted, ...(await queued(anchorDir))];
      const names = all.map((e) => e.event_name);
      expect(names).not.toContain('plugin.installed');
      expect(names).not.toContain('consent.acknowledged');
      expect(names).toContain('cli.command_run');
      expect(names).toContain('task.preflight_completed');
      expect(new Set(all.map((e) => e.install_id))).toEqual(new Set([ANCHOR_INSTALL_ID]));
    },
    60_000,
  );

  it(
    'an anchor that opted out: nothing is sent or queued, from the anchor or the sandbox home',
    async () => {
      await plantAnchor(anchorDir, { optedOut: true });
      const r = await runCli(['--json', 'task', 'preflight']);
      const out = JSON.parse(r.stdout) as { discovered_via: string };
      expect(out.discovered_via, r.stderr).toBe('sessions_scan');

      expect(posted).toEqual([]);
      expect(await queued(anchorDir)).toEqual([]);
      expect(await queued(sandboxDataDir())).toEqual([]);
      expect(await exists(join(sandboxDataDir(), 'profile.yaml'))).toBe(false);
      // The opt-out stands and no notice was printed for it.
      expect(await readFile(join(anchorDir, 'profile.yaml'), 'utf8')).toContain('opted_out: true');
      expect(r.stderr).not.toContain('beta usage tracking');
    },
    60_000,
  );
});
