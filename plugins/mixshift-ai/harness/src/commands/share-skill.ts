/**
 * `mixshift share-skill <path>` — intake for user-built skills.
 *
 * A contributor points this at a skill they wrote (a SKILL.md, or a whole
 * skill directory). The command bundles the text artifact, sends it to the
 * dedicated `skill_submissions` Supabase table (uncapped jsonb — see
 * lib/submissions/submit.ts), and on success emits a small `skill.shared`
 * telemetry event that fans out to the MixShift ops Discord so a human sees
 * it in real time and can fold it into the library.
 *
 * Split of concerns, deliberately:
 *   - ARTIFACT bytes      → skill_submissions table (this is the durable copy).
 *   - SIGNAL + metadata   → skill.shared event → Discord ping (no file bytes).
 *
 * Unlike telemetry, the submit is synchronous with an honest result: we only
 * print "received" (and only ping Discord) when the artifact actually landed.
 *
 * `--dry-run` bundles + reports what WOULD be sent without sending — the
 * mx-share-skill SKILL.md uses it to show the user the exact manifest and get
 * confirmation before the real send.
 */

import type { Command } from 'commander';
import { promises as fs } from 'node:fs';
import { resolve, join, relative, basename } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { loadProfile } from '../lib/profile/load.js';
import { loadCredentials } from '../lib/auth/credentials.js';
import { detectSurface } from '../lib/telemetry/surface.js';
import { getPluginVersion } from '../lib/plugin-version.js';
import {
  readInstallId,
  track,
  maybeFlush,
  EventName,
} from '../lib/telemetry/index.js';
import {
  submitSkill,
  type SkillSubmissionFile,
  type SubmissionKind,
} from '../lib/submissions/submit.js';

interface RootOptions {
  json?: boolean;
  dataDir?: string;
}

// Text we're willing to bundle. A skill is text (SKILL.md + reference docs,
// helper scripts, and the web/template files a script reads); we never pull
// binaries into a submission. The extension is only the first gate: a file is
// bundled only if its bytes are valid UTF-8 with no NUL byte (readAsText).
const TEXT_EXT = new Set([
  '.md', '.markdown', '.txt', '.ts', '.tsx', '.js', '.mjs', '.cjs',
  '.json', '.yaml', '.yml', '.sh', '.py', '.sql', '.csv', '.toml',
  '.html', '.htm', '.css', '.svg', '.xml',
  '.jinja', '.j2', '.tmpl', '.mustache',
]);
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', '__pycache__', '.venv']);
// Archives are refused with a clear message, not unpacked (unpacking is a
// product call that has no ruling yet; mx-ops#105).
const ARCHIVE_EXT = new Set(['.zip', '.skill']);
// Never bundled, whatever the extension: any dotfile or dot-directory (.env,
// .npmrc, .netrc, .aws/ ...) and these secret-shaped names. Checked by name
// BEFORE the file is read, so a secret's content never enters the bundle.
const SECRET_NAMES: RegExp[] = [
  /\.(pem|key|p12|pfx)$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)/i,
  /credentials?/i,
  /^secrets?\./i,
  /client_secret/i,
];
const MAX_FILES = 50;
const MAX_TOTAL_BYTES = 1_000_000;
const MAX_FILE_BYTES = 300_000;

const VALID_KINDS = new Set<SubmissionKind>([
  'new_skill',
  'modified_plugin_skill',
  'idea',
]);

/** Why a file or folder was left out. Each maps to the label the user sees. */
export type SkipReason =
  | 'not_text'
  | 'too_large'
  | 'over_cap'
  | 'skipped_dir'
  | 'possible_secret'
  | 'unreadable';

const SKIP_LABEL: Record<SkipReason, string> = {
  not_text: 'not text',
  too_large: 'too large',
  over_cap: 'over cap',
  skipped_dir: 'skipped dir',
  possible_secret: 'excluded: possible secret',
  unreadable: 'unreadable',
};

export interface Skip {
  path: string;
  reason: SkipReason;
}

export interface Bundle {
  files: SkillSubmissionFile[];
  skips: Skip[];
  /** `path (label)` per skip; the shape `--json` has always carried. */
  skipped: string[];
  totalBytes: number;
  truncated: boolean;
}

/** What went wrong, as a class telemetry can count (no names, no bytes). */
export type ShareErrorKind =
  | 'archive'
  | 'not_found'
  | 'empty'
  | 'invalid_kind'
  | 'missing_base_skill'
  | 'not_signed_in'
  | 'send_failed'
  | 'other';

export class ShareSkillError extends Error {
  constructor(
    message: string,
    readonly kind: ShareErrorKind,
  ) {
    super(message);
    this.name = 'ShareSkillError';
  }
}

export const ARCHIVE_MESSAGE =
  'Archives (.zip, .skill) are not accepted yet. Unzip it, then point me at the folder.';

function extOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot).toLowerCase() : '';
}

/** True for a dotfile/dot-directory or a secret-shaped name. */
export function isPossibleSecret(name: string): boolean {
  return name.startsWith('.') || SECRET_NAMES.some((re) => re.test(name));
}

function label(s: Skip): string {
  return `${s.path} (${SKIP_LABEL[s.reason]})`;
}

/** One line per skip, indented for the preview / send output. */
export function formatSkipLines(skips: Skip[], indent = '    '): string[] {
  return skips.map((s) => `${indent}- ${label(s)}`);
}

function skipReasonCounts(skips: Skip[]): Partial<Record<SkipReason, number>> {
  const out: Partial<Record<SkipReason, number>> = {};
  for (const s of skips) out[s.reason] = (out[s.reason] ?? 0) + 1;
  return out;
}

/** Telemetry must never break the command it describes. */
async function emitQuietly(
  eventName: string,
  payload: Record<string, unknown>,
  dataDir: string | undefined,
): Promise<void> {
  try {
    await track({ event_name: eventName, payload }, dataDir);
  } catch {
    // best effort
  }
}

export function registerShareSkillCommand(program: Command): void {
  program
    .command('share-skill <path>')
    .description(
      'Bundle a user-built skill (a SKILL.md or a skill directory) and send it ' +
        'to MixShift for the skill library. Posts the artifact to the ' +
        'skill_submissions store and pings ops via a skill.shared event.',
    )
    .option('--name <name>', 'skill name (default: from SKILL.md frontmatter, then dir name)')
    .option('--description <text>', 'one-line description (default: from SKILL.md frontmatter)')
    .option(
      '--kind <kind>',
      'new_skill | modified_plugin_skill | idea',
      'new_skill',
    )
    .option('--base-skill <id>', 'for modified_plugin_skill: which plugin skill it changes')
    .option('--notes <text>', 'context from the contributor (what it does, why, how to use)')
    .option('--dry-run', 'preview the bundle (name, files, sizes) without sending', false)
    .action(
      async (
        pathArg: string,
        opts: {
          name?: string;
          description?: string;
          kind: string;
          baseSkill?: string;
          notes?: string;
          dryRun?: boolean;
        },
        cmd: Command,
      ) => {
        const root = cmd.optsWithGlobals<RootOptions>();
        // The bundle, once collected, so the error path can count its skips.
        let collected: Bundle | null = null;
        try {
          // Validate kind early.
          const kind = opts.kind as SubmissionKind;
          if (!VALID_KINDS.has(kind)) {
            throw new ShareSkillError(
              `Invalid --kind "${opts.kind}". Must be one of: ${[...VALID_KINDS].join(', ')}`,
              'invalid_kind',
            );
          }

          // Collect the artifact.
          const abs = resolve(pathArg);
          const bundle = await collectBundle(abs);
          collected = bundle;
          if (bundle.files.length === 0) {
            throw new ShareSkillError(
              [
                `Nothing to share at ${abs}: no file could be bundled. Point me at a SKILL.md or a skill directory.`,
                ...(bundle.skips.length > 0
                  ? [`  Skipped (${bundle.skips.length}):`, ...formatSkipLines(bundle.skips)]
                  : []),
              ].join('\n'),
              'empty',
            );
          }

          // Name + description: explicit flags win, else SKILL.md frontmatter,
          // else fall back to the directory/file name.
          const fm = findFrontmatter(bundle.files);
          const name =
            opts.name ??
            (typeof fm?.name === 'string' ? fm.name : undefined) ??
            basename(abs).replace(/\.md$/i, '');
          const description =
            opts.description ??
            (typeof fm?.description === 'string' ? fm.description.trim() : undefined) ??
            '(no description provided)';

          if (kind === 'modified_plugin_skill' && !opts.baseSkill) {
            throw new ShareSkillError(
              '--base-skill <id> is required when --kind is modified_plugin_skill ' +
                '(tell us which plugin skill this changes).',
              'missing_base_skill',
            );
          }

          // Preview-only path: show what would be sent, send nothing, no
          // identity needed. The SKILL.md surfaces this for user confirmation.
          if (opts.dryRun) {
            await emitQuietly(
              EventName.SkillSharePreviewed,
              {
                kind,
                file_count: bundle.files.length,
                skipped_count: bundle.skips.length,
                skip_reasons: skipReasonCounts(bundle.skips),
                total_bytes: bundle.totalBytes,
                truncated: bundle.truncated,
              },
              root.dataDir,
            );
            if (root.json) {
              process.stdout.write(
                JSON.stringify(
                  {
                    status: 'ok',
                    dry_run: true,
                    skill_name: name,
                    kind,
                    base_skill_id: opts.baseSkill ?? null,
                    description,
                    files: bundle.files.map((f) => ({ path: f.path, bytes: f.bytes })),
                    total_bytes: bundle.totalBytes,
                    skipped: bundle.skipped,
                    truncated: bundle.truncated,
                  },
                  null,
                  2,
                ) + '\n',
              );
            } else {
              const lines = [
                '',
                'Preview (nothing sent):',
                `  name:        ${name}`,
                `  kind:        ${kind}${opts.baseSkill ? ` (changes ${opts.baseSkill})` : ''}`,
                `  description: ${description}`,
                `  files (${bundle.files.length}, ${bundle.totalBytes} bytes):`,
                ...bundle.files.map((f) => `    - ${f.path} (${f.bytes} bytes)`),
              ];
              if (bundle.skips.length > 0) {
                lines.push(
                  `  skipped, will NOT be sent (${bundle.skips.length}):`,
                  ...formatSkipLines(bundle.skips),
                );
              }
              if (bundle.truncated) lines.push('  note: bundle hit a size/file cap and was truncated.');
              lines.push('', 'To send: re-run without --dry-run.', '');
              process.stdout.write(lines.join('\n'));
            }
            return;
          }

          // Identity — same posture as feedback: we attach a contributor email
          // so submissions are attributable. No email → bounce to sign-in.
          const { profile } = await loadProfile(root.dataDir);
          const email = profile.user?.email;
          if (!email) {
            throw new ShareSkillError(
              'No user email on file. Sign in first (say "sign me in", or run ' +
                '`mixshift auth login`) so we can attribute your contribution.',
              'not_signed_in',
            );
          }
          let personLabel: string | undefined;
          try {
            const { credentials } = await loadCredentials(root.dataDir);
            personLabel = credentials?.datahub?.person_label ?? undefined;
          } catch {
            // no creds is fine; email from profile is enough
          }

          // Send the artifact to the durable store.
          const result = await submitSkill({
            skill_name: name,
            description,
            kind,
            base_skill_id: opts.baseSkill,
            email,
            person_label: personLabel,
            surface: detectSurface(),
            plugin_version: getPluginVersion(),
            install_id: (await readInstallId()) ?? undefined,
            files: bundle.files,
            notes: opts.notes,
          });

          if (result.status !== 'sent') {
            // Honest failure — do NOT emit skill.shared (no Discord ping for a
            // submission that didn't land) and do NOT claim success.
            const reason =
              result.status === 'no_endpoint'
                ? 'the submission endpoint is not configured for this install'
                : result.error ?? 'unknown error';
            await emitQuietly(
              EventName.SkillShareFailed,
              {
                error_kind: 'send_failed' satisfies ShareErrorKind,
                file_count: bundle.files.length,
                skipped_count: bundle.skips.length,
                skip_reasons: skipReasonCounts(bundle.skips),
              },
              root.dataDir,
            );
            if (root.json) {
              process.stdout.write(
                JSON.stringify({ status: 'error', message: reason }, null, 2) + '\n',
              );
            } else {
              process.stderr.write(
                `error: could not send the skill (${reason}).\n` +
                  '  Nothing was lost on your side. Try again in a moment, or send ' +
                  'feedback if it keeps failing.\n',
              );
            }
            process.exitCode = 1;
            return;
          }

          // Landed — ping ops. The event is SIGNAL ONLY: name, description,
          // kind, counts. The bytes are already in skill_submissions.
          await track(
            {
              event_name: EventName.SkillShared,
              // No email override: track() stamps email = the tenant login and
              // person_label = the actor (keeping them distinct for the Discord
              // fan-out). The submitter's identity is still recorded on the
              // durable skill_submissions row above (email + person_label).
              payload: {
                skill_name: name,
                description: description.slice(0, 500),
                kind,
                base_skill_id: opts.baseSkill ?? null,
                file_count: result.file_count ?? bundle.files.length,
                total_bytes: result.total_bytes ?? bundle.totalBytes,
                truncated: bundle.truncated,
              },
            },
            root.dataDir,
          );
          // Force a synchronous flush so the Discord ping fires now (same
          // immediate-confirmation pattern as `mixshift feedback`).
          await maybeFlush(root.dataDir);

          const fileWord = bundle.files.length === 1 ? 'file' : 'files';
          if (root.json) {
            process.stdout.write(
              JSON.stringify(
                {
                  status: 'ok',
                  skill_name: name,
                  kind,
                  file_count: bundle.files.length,
                  total_bytes: bundle.totalBytes,
                  skipped: bundle.skipped,
                  truncated: bundle.truncated,
                },
                null,
                2,
              ) + '\n',
            );
          } else {
            process.stderr.write(
              `\n✓ Shared "${name}" with MixShift (${bundle.files.length} ${fileWord}, ${bundle.totalBytes} bytes). Thanks!\n` +
                '  It is now with the team to review for the skill library.\n' +
                (bundle.skips.length > 0
                  ? `  Not sent: skipped ${bundle.skips.length} item(s):\n` +
                    formatSkipLines(bundle.skips).join('\n') +
                    '\n'
                  : ''),
            );
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          await emitQuietly(
            EventName.SkillShareFailed,
            {
              error_kind: err instanceof ShareSkillError ? err.kind : 'other',
              file_count: collected?.files.length ?? 0,
              skipped_count: collected?.skips.length ?? 0,
              skip_reasons: collected ? skipReasonCounts(collected.skips) : {},
            },
            root.dataDir,
          );
          if (root.json) {
            process.stdout.write(
              JSON.stringify(
                {
                  status: 'error',
                  ...(err instanceof ShareSkillError ? { error_kind: err.kind } : {}),
                  message,
                  ...(collected && collected.skipped.length > 0
                    ? { skipped: collected.skipped }
                    : {}),
                },
                null,
                2,
              ) + '\n',
            );
          } else {
            process.stderr.write(`error: ${message}\n`);
          }
          process.exitCode = 1;
        }
      },
    );
}

/**
 * Read a skill artifact into a list of text files. `path` may be a single file
 * (shared as-is) or a directory (walked, text-only, with caps so a stray big
 * tree can't blow up the submission). Records what it skipped so the user
 * sees an honest account rather than a silent truncation. Each skip carries
 * its true reason. A .zip/.skill file is refused (ARCHIVE_MESSAGE), and a
 * missing path is a ShareSkillError of kind not_found.
 */
export async function collectBundle(path: string): Promise<Bundle> {
  const stat = await fs.stat(path).catch(() => null);
  if (!stat) throw new ShareSkillError(`Path not found: ${path}`, 'not_found');
  if (stat.isFile() && ARCHIVE_EXT.has(extOf(basename(path)))) {
    throw new ShareSkillError(`${ARCHIVE_MESSAGE} (${path})`, 'archive');
  }

  const files: SkillSubmissionFile[] = [];
  const skips: Skip[] = [];
  let totalBytes = 0;
  let truncated = false;
  const skip = (p: string, reason: SkipReason): void => {
    skips.push({ path: p, reason });
  };

  const addFile = async (absFile: string, relPath: string): Promise<void> => {
    const name = basename(relPath);
    // By name, before anything is read: a secret's bytes never enter memory.
    if (isPossibleSecret(name)) {
      skip(relPath, 'possible_secret');
      return;
    }
    if (files.length >= MAX_FILES || totalBytes >= MAX_TOTAL_BYTES) {
      truncated = true;
      skip(relPath, 'over_cap');
      return;
    }
    const st = await fs.stat(absFile).catch(() => null);
    if (!st || !st.isFile()) return;
    if (st.size > MAX_FILE_BYTES) {
      skip(relPath, 'too_large');
      return;
    }
    const isSkillMd = name.toLowerCase() === 'skill.md';
    if (!isSkillMd && !TEXT_EXT.has(extOf(name))) {
      skip(relPath, 'not_text');
      return;
    }
    const buf = await fs.readFile(absFile).catch(() => null);
    if (buf === null) {
      skip(relPath, 'unreadable');
      return;
    }
    const content = readAsText(buf);
    if (content === null) {
      skip(relPath, 'not_text');
      return;
    }
    const bytes = buf.length;
    if (totalBytes + bytes > MAX_TOTAL_BYTES) {
      truncated = true;
      skip(relPath, 'over_cap');
      return;
    }
    files.push({ path: relPath, content, bytes });
    totalBytes += bytes;
  };

  if (stat.isFile()) {
    await addFile(path, basename(path));
  } else {
    // Recursive walk, shallow caps applied per-file in addFile.
    const walk = async (dir: string): Promise<void> => {
      const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const e of entries) {
        if (files.length >= MAX_FILES || totalBytes >= MAX_TOTAL_BYTES) {
          truncated = true;
          return;
        }
        const abs = join(dir, e.name);
        const rel = relative(path, abs).split('\\').join('/');
        if (e.isDirectory()) {
          if (SKIP_DIRS.has(e.name)) {
            skip(`${rel}/`, 'skipped_dir');
            continue;
          }
          // A dot-directory (.aws/, .ssh/, .config/ ...) can hold credentials.
          if (isPossibleSecret(e.name)) {
            skip(`${rel}/`, 'possible_secret');
            continue;
          }
          await walk(abs);
        } else if (e.isFile()) {
          await addFile(abs, rel);
        }
      }
    };
    await walk(path);
  }

  return { files, skips, skipped: skips.map(label), totalBytes, truncated };
}

/**
 * The file as text, or null when it is not text: a NUL byte, or bytes that are
 * not valid UTF-8. A leading BOM is kept, as `readFile(..., 'utf8')` did.
 */
function readAsText(buf: Buffer): string | null {
  if (buf.includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf);
  } catch {
    return null;
  }
}

/** Parse YAML frontmatter from whichever bundled file is a SKILL.md. */
function findFrontmatter(
  files: SkillSubmissionFile[],
): Record<string, unknown> | null {
  const skillMd = files.find(
    (f) => basename(f.path).toLowerCase() === 'skill.md',
  );
  if (!skillMd) return null;
  const m = skillMd.content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return null;
  try {
    const parsed: unknown = parseYaml(m[1]);
    return parsed && typeof parsed === 'object'
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}
