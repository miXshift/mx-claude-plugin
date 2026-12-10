import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Command } from 'commander';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// mx-ops#105: share-skill dropped .html/.css as "not text", described every
// skip as "binary, too large, or in node_modules/.git", and refused a .zip or
// .skill path with a bare "Nothing to share".

vi.mock('../lib/telemetry/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/telemetry/index.js')>();
  return {
    ...actual,
    track: vi.fn(async () => {}),
    maybeFlush: vi.fn(async () => ({ status: 'sent', events_sent: 1 })),
    readInstallId: vi.fn(async () => 'install-test'),
  };
});

vi.mock('../lib/profile/load.js', () => ({
  loadProfile: vi.fn(async () => ({ profile: { user: { email: 'author@example.com' } } })),
}));

vi.mock('../lib/auth/credentials.js', () => ({
  loadCredentials: vi.fn(async () => ({ credentials: null })),
}));

vi.mock('../lib/submissions/submit.js', () => ({
  submitSkill: vi.fn(async () => ({ status: 'sent', file_count: 3, total_bytes: 100 })),
}));

import {
  ARCHIVE_MESSAGE,
  collectBundle,
  registerShareSkillCommand,
} from './share-skill.js';
import { track, EventName } from '../lib/telemetry/index.js';
import { submitSkill } from '../lib/submissions/submit.js';

const SECRET_VALUE = 'API_TOKEN=do-not-send-this-value';

function buildProgram(): Command {
  const program = new Command();
  program.exitOverride();
  program.configureOutput({ writeOut: () => {}, writeErr: () => {} });
  program
    .option('--json', 'emit machine-readable JSON to stdout', false)
    .option('--data-dir <path>', 'override MIXSHIFT_DATA_DIR');
  registerShareSkillCommand(program);
  return program;
}

let dir: string;
let skillDir: string;
let stdout: string;
let stderr: string;

async function run(...args: string[]): Promise<void> {
  await buildProgram().parseAsync(['node', 'mixshift', 'share-skill', ...args]);
}

beforeEach(async () => {
  vi.clearAllMocks();
  process.exitCode = undefined;
  stdout = '';
  stderr = '';
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
    stdout += String(chunk);
    return true;
  });
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
    stderr += String(chunk);
    return true;
  });

  dir = await fs.mkdtemp(join(tmpdir(), 'share-skill-test-'));
  skillDir = join(dir, 'my-skill');
  await fs.mkdir(skillDir);
  await fs.writeFile(
    join(skillDir, 'SKILL.md'),
    '---\nname: my-skill\ndescription: A test skill\n---\n\n# My skill\n',
  );
  await fs.writeFile(join(skillDir, 'x.html'), '<!doctype html><p>Report — ü</p>\n');
  await fs.writeFile(join(skillDir, 'y.css'), 'p { color: #333; }\n');
  // PNG signature + IHDR start: binary, with NUL bytes.
  await fs.writeFile(
    join(skillDir, 'z.png'),
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]),
  );
  await fs.writeFile(join(skillDir, '.env'), `${SECRET_VALUE}\n`);
  await fs.writeFile(join(skillDir, 'bundle.zip'), Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0]));
});

afterEach(async () => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
  await fs.rm(dir, { recursive: true, force: true });
});

describe('collectBundle', () => {
  it('bundles .html and .css, skips the .png as not text and .env as a possible secret', async () => {
    const b = await collectBundle(skillDir);
    const paths = b.files.map((f) => f.path).sort();
    expect(paths).toEqual(['SKILL.md', 'x.html', 'y.css']);
    expect(b.skipped).toContain('z.png (not text)');
    expect(b.skipped).toContain('.env (excluded: possible secret)');
    expect(b.skipped).toContain('bundle.zip (not text)');
    // The secret's content never enters the bundle.
    for (const f of b.files) expect(f.content).not.toContain('do-not-send-this-value');
    // "binary" is never a reason given.
    expect(b.skipped.join('\n')).not.toMatch(/binary/i);
  });

  it('skips a text extension whose bytes are not text (NUL or invalid UTF-8)', async () => {
    await fs.writeFile(join(skillDir, 'nul.txt'), Buffer.from('abc\0def'));
    await fs.writeFile(join(skillDir, 'latin1.css'), Buffer.from([0x70, 0x7b, 0xe9, 0x7d]));
    const b = await collectBundle(skillDir);
    expect(b.skipped).toContain('nul.txt (not text)');
    expect(b.skipped).toContain('latin1.css (not text)');
  });

  it('excludes secret-shaped names and dot-directories without reading them', async () => {
    await fs.writeFile(join(skillDir, 'server.pem'), SECRET_VALUE);
    await fs.writeFile(join(skillDir, 'id_rsa'), SECRET_VALUE);
    await fs.writeFile(join(skillDir, 'aws-credentials.json'), SECRET_VALUE);
    await fs.writeFile(join(skillDir, '.npmrc'), SECRET_VALUE);
    await fs.mkdir(join(skillDir, '.aws'));
    await fs.writeFile(join(skillDir, '.aws', 'config.yaml'), SECRET_VALUE);
    await fs.mkdir(join(skillDir, 'node_modules'));
    const b = await collectBundle(skillDir);
    for (const p of ['server.pem', 'id_rsa', 'aws-credentials.json', '.npmrc', '.aws/']) {
      expect(b.skipped).toContain(`${p} (excluded: possible secret)`);
    }
    expect(b.skipped).toContain('node_modules/ (skipped dir)');
    expect(JSON.stringify(b.files)).not.toContain('do-not-send-this-value');
  });

  it('refuses a .zip and a .skill path with the unzip message', async () => {
    const skillArchive = join(dir, 'my-skill.skill');
    await fs.writeFile(skillArchive, Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    await expect(collectBundle(join(skillDir, 'bundle.zip'))).rejects.toMatchObject({
      kind: 'archive',
    });
    await expect(collectBundle(skillArchive)).rejects.toThrow(ARCHIVE_MESSAGE);
  });
});

describe('share-skill command', () => {
  it('lists every skip on its own line after the success line, with a count', async () => {
    await run(skillDir);

    expect(submitSkill).toHaveBeenCalledOnce();
    const sent = vi.mocked(submitSkill).mock.calls[0][0];
    expect(sent.files.map((f) => f.path).sort()).toEqual(['SKILL.md', 'x.html', 'y.css']);
    expect(JSON.stringify(sent)).not.toContain('do-not-send-this-value');

    const lines = stderr.split('\n');
    const ok = lines.findIndex((l) => l.includes('✓ Shared "my-skill"'));
    const note = lines.findIndex((l) => l.includes('Not sent: skipped 3 item(s):'));
    expect(ok).toBeGreaterThanOrEqual(0);
    expect(note).toBeGreaterThan(ok);
    const skipLines = lines.slice(note + 1).filter((l) => l.trim().startsWith('- '));
    expect(skipLines.map((l) => l.trim()).sort()).toEqual([
      '- .env (excluded: possible secret)',
      '- bundle.zip (not text)',
      '- z.png (not text)',
    ]);
    expect(stderr).not.toMatch(/binary/i);
  });

  it('--json keeps skipped on the send path', async () => {
    await run(skillDir, '--json');
    const out = JSON.parse(stdout);
    expect(out.status).toBe('ok');
    expect(out.skipped).toEqual(
      expect.arrayContaining(['z.png (not text)', '.env (excluded: possible secret)']),
    );
  });

  it('dry run lists each skip and emits counts, never names', async () => {
    await run(skillDir, '--dry-run');

    expect(submitSkill).not.toHaveBeenCalled();
    expect(stdout).toContain('skipped, will NOT be sent (3):');
    expect(stdout).toContain('    - z.png (not text)');
    expect(stdout).toContain('    - .env (excluded: possible secret)');

    expect(track).toHaveBeenCalledOnce();
    const ev = vi.mocked(track).mock.calls[0][0];
    expect(ev.event_name).toBe(EventName.SkillSharePreviewed);
    expect(ev.payload).toEqual({
      kind: 'new_skill',
      file_count: 3,
      skipped_count: 3,
      skip_reasons: { not_text: 2, possible_secret: 1 },
      total_bytes: expect.any(Number),
      truncated: false,
    });
    const payload = JSON.stringify(ev.payload);
    for (const name of ['my-skill', 'x.html', 'z.png', '.env', 'bundle.zip']) {
      expect(payload).not.toContain(name);
    }
  });

  it.each(['bundle.zip', 'my-skill.skill'])(
    'a %s path gets the archive message, not "Nothing to share"',
    async (file) => {
      const p = join(dir, file);
      await fs.writeFile(p, Buffer.from([0x50, 0x4b, 0x03, 0x04]));
      await run(p);

      expect(process.exitCode).toBe(1);
      expect(stderr).toContain('Archives (.zip, .skill) are not accepted yet');
      expect(stderr).toContain('Unzip it, then point me at the folder.');
      expect(stderr).not.toContain('Nothing to share');
      expect(submitSkill).not.toHaveBeenCalled();

      const ev = vi.mocked(track).mock.calls[0][0];
      expect(ev.event_name).toBe(EventName.SkillShareFailed);
      expect(ev.payload).toEqual({
        error_kind: 'archive',
        file_count: 0,
        skipped_count: 0,
        skip_reasons: {},
      });
    },
  );

  it('a missing path and a folder with nothing bundleable emit not_found and empty', async () => {
    await run(join(dir, 'nope'));
    expect(vi.mocked(track).mock.calls[0][0].payload).toMatchObject({ error_kind: 'not_found' });

    const empty = join(dir, 'only-secret');
    await fs.mkdir(empty);
    await fs.writeFile(join(empty, '.env'), SECRET_VALUE);
    await run(empty);
    const ev = vi.mocked(track).mock.calls[1][0];
    expect(ev.payload).toEqual({
      error_kind: 'empty',
      file_count: 0,
      skipped_count: 1,
      skip_reasons: { possible_secret: 1 },
    });
    expect(stderr).toContain('.env (excluded: possible secret)');
    expect(JSON.stringify(ev.payload)).not.toContain('.env');
  });
});
