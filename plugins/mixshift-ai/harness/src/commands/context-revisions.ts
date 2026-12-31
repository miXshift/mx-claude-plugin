/**
 * Brand-context revision history (mx-ops#651), on GET /api/context/revisions.
 * Every accepted save of a shared doc is kept as a revision; these commands
 * read them. None of them changes the shared copy.
 *
 *   mixshift context revisions --brand <slug> [--doc <key>] [--limit n] [--before n]
 *       lists a doc's earlier revisions, newest first (who saved each, when,
 *       through which app).
 *   mixshift context pull --brand <slug> --rev <n> [--doc <key>] [--out <file>] [--force]
 *       prints one revision's content (or writes it to --out). It never
 *       touches the synced local copy unless --out names it (and --force
 *       allows the overwrite), so looking at an old revision cannot publish it.
 *   mixshift context diff --brand <slug> --rev <n> [--doc <key>] [--against head|local|<m>]
 *       shows what changed between revision n and the current revision (or
 *       the local copy, or revision m). Read-only.
 *
 * Restoring is a read then a write: write the old revision over the local
 * copy, then `mixshift context push`, which lands it as a new revision. The
 * history is never rewritten.
 *
 * A service older than the route answers it with 404 kind 'unknown': every
 * command then says revision history is not available yet.
 */

import { access, readFile, writeFile } from 'node:fs/promises';
import { resolve as resolvePath } from 'node:path';
import type { Command } from 'commander';
import { createContextSyncClient, REVISIONS_UNSUPPORTED_MESSAGE } from '../lib/context-sync/client.js';
import type { ContextSyncClient } from '../lib/context-sync/client.js';
import { docFileName, isSafeBrandSlug, isSafeCorpusName, localPathForKey } from '../lib/context-sync/local.js';
import type {
  DocKey,
  DocType,
  FetchRevisionResult,
  ListRevisionsResult,
  RevisionFailure,
  WireRevisionDoc,
  WireRevisionMeta,
} from '../lib/context-sync/types.js';
import { lineDiff, renderDiff } from '../lib/context-propose/diff.js';
import { track, EventName, type EventNameValue } from '../lib/telemetry/index.js';

interface RootOptions {
  json?: boolean;
  dataDir?: string;
}

/** Largest page the service serves (gateway MAX_REVISIONS_PAGE). */
export const MAX_REVISIONS_LIMIT = 200;

export interface DocTarget {
  key: DocKey;
  docType: DocType;
  corpusName?: string;
}

/**
 * Parse `--doc`: context (default), narrative, brain, config, research
 * (brand-intelligence.yaml), or corpus/<file name>. Returns null for anything else, including an unsafe
 * corpus name.
 */
export function parseDocKey(raw: string | undefined): DocTarget | null {
  const key = (raw ?? 'context').trim();
  if (
    key === 'context' ||
    key === 'narrative' ||
    key === 'brain' ||
    key === 'config' ||
    key === 'research'
  ) {
    return { key, docType: key };
  }
  if (key.startsWith('corpus/')) {
    const name = key.slice('corpus/'.length);
    if (!isSafeCorpusName(name)) return null;
    return { key: `corpus/${name}`, docType: 'corpus', corpusName: name };
  }
  return null;
}

/** Said when --doc names no doc. */
export const DOC_KEY_USAGE =
  '--doc must be context, narrative, brain, config, research, or corpus/<file name>';

/** A whole revision number (1 or more, no sign, up to 9 digits), or null. */
export function parseRevisionNumber(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const s = raw.trim();
  return /^[1-9]\d{0,8}$/.test(s) ? Number(s) : null;
}

/** The doc's file name as it sits in the brand folder (context.yaml, corpora/<name>, ...). */
function docLabel(target: DocTarget): string {
  return docFileName(target.key);
}

/** ` --doc <key>` for printed commands, empty for the default doc. */
function docFlag(target: DocTarget): string {
  return target.key === 'context' ? '' : ` --doc ${target.key}`;
}

function writeError(root: RootOptions, kind: string, message: string, extra: Record<string, unknown> = {}): void {
  if (root.json) {
    process.stdout.write(JSON.stringify({ status: 'error', kind, message, ...extra }, null, 2) + '\n');
  } else {
    process.stderr.write(`error: ${message}\n`);
  }
  process.exitCode = 1;
}

/** User-facing text for a failed revisions read. */
export function revisionFailureMessage(
  failure: RevisionFailure,
  brand: string,
  target: DocTarget,
  revision?: number,
): string {
  switch (failure.kind) {
    case 'unsupported':
      return REVISIONS_UNSUPPORTED_MESSAGE;
    case 'not_found':
      return (
        `Your team has no shared ${docLabel(target)} for brand "${brand}". Check the slug and the doc ` +
        '(`mixshift context status --brand <slug>` lists what is shared).'
      );
    case 'revision_not_found':
      return failure.head_revision !== undefined
        ? `${brand}'s ${docLabel(target)} has no revision ${revision ?? ''}. Its current revision is ` +
            `${failure.head_revision}; \`mixshift context revisions --brand ${brand}${docFlag(target)}\` lists them.`
        : failure.friendly;
    default:
      return failure.friendly;
  }
}

function notSupported(): RevisionFailure {
  return {
    ok: false,
    kind: 'unsupported',
    message: REVISIONS_UNSUPPORTED_MESSAGE,
    friendly: REVISIONS_UNSUPPORTED_MESSAGE,
  };
}

async function listRevisions(
  client: ContextSyncClient,
  brand: string,
  target: DocTarget,
  page: { limit?: number; before?: number },
): Promise<ListRevisionsResult> {
  if (!client.listRevisions) return notSupported();
  return client.listRevisions(brand, target.docType, target.corpusName, page);
}

async function fetchRevision(
  client: ContextSyncClient,
  brand: string,
  target: DocTarget,
  revision: number,
): Promise<FetchRevisionResult> {
  if (!client.fetchRevision) return notSupported();
  return client.fetchRevision(brand, target.docType, target.corpusName, revision);
}

async function emitEvent(
  root: RootOptions,
  event: EventNameValue,
  t0: number,
  outcome: 'ok' | 'failed',
  payload: Record<string, unknown>,
): Promise<void> {
  await track({ event_name: event, outcome, duration_ms: Date.now() - t0, payload }, root.dataDir);
}

/**
 * Shared argument checks: a safe brand slug and a known doc. Writes the error
 * and returns null when they do not hold.
 */
function checkTarget(
  root: RootOptions,
  brand: string | undefined,
  doc: string | undefined,
  command: string,
): { brand: string; target: DocTarget } | null {
  if (!brand) {
    writeError(root, 'bad_params', `${command} needs --brand <slug>: revision history is kept per brand.`);
    return null;
  }
  if (!isSafeBrandSlug(brand)) {
    writeError(root, 'bad_params', `"${brand}" is not a valid brand slug.`);
    return null;
  }
  const target = parseDocKey(doc);
  if (!target) {
    writeError(
      root,
      'bad_params',
      `${DOC_KEY_USAGE} (default: context).`,
    );
    return null;
  }
  return { brand, target };
}

function metaJson(m: WireRevisionMeta): Record<string, unknown> {
  return {
    revision: m.revision,
    op: m.op,
    base_revision: m.base_revision,
    content_hash: m.content_hash,
    actor: m.actor,
    client_id: m.client_id,
    ...(m.source_ref !== undefined ? { source_ref: m.source_ref } : {}),
    created_at: m.created_at,
  };
}

function savedLine(m: WireRevisionMeta): string {
  return `saved ${m.created_at} by ${m.actor || 'unknown'}${m.client_id ? ` through ${m.client_id}` : ''}`;
}

// ---------------------------------------------------------------------------
// context revisions
// ---------------------------------------------------------------------------

export function registerRevisionsCommands(context: Command): void {
  context
    .command('revisions')
    .description(
      "List a shared brand-context doc's earlier revisions, newest first: who saved each, when, " +
        'and through which app. Read-only. Pull one with `context pull --rev <n>`, compare one ' +
        'with `context diff --rev <n>`.',
    )
    .option('--brand <slug>', 'the brand (required)')
    .option('--doc <key>', 'context (default), narrative, brain, config, research, or corpus/<file name>')
    .option('--limit <n>', `how many revisions to list, 1 to ${MAX_REVISIONS_LIMIT} (default 50)`)
    .option('--before <rev>', 'list revisions older than this one (the next page)')
    .action(
      async (
        opts: { brand?: string; doc?: string; limit?: string; before?: string },
        cmd: Command,
      ) => {
        const root = cmd.optsWithGlobals<RootOptions>();
        const t0 = Date.now();
        const checked = checkTarget(root, opts.brand, opts.doc, 'context revisions');
        if (!checked) return;
        const { brand, target } = checked;
        let limit: number | undefined;
        if (opts.limit !== undefined) {
          const n = parseRevisionNumber(opts.limit);
          if (n === null || n > MAX_REVISIONS_LIMIT) {
            writeError(root, 'bad_params', `--limit must be a number from 1 to ${MAX_REVISIONS_LIMIT}.`);
            return;
          }
          limit = n;
        }
        let before: number | undefined;
        if (opts.before !== undefined) {
          before = parseRevisionNumber(opts.before) ?? undefined;
          if (before === undefined) {
            writeError(root, 'bad_params', '--before must be a revision number (1 or more).');
            return;
          }
        }
        try {
          const client = createContextSyncClient({ dataDirOverride: root.dataDir });
          const r = await listRevisions(client, brand, target, {
            ...(limit !== undefined ? { limit } : {}),
            ...(before !== undefined ? { before } : {}),
          });
          if (!r.ok) {
            await emitEvent(root, EventName.ContextRevisionsListed, t0, 'failed', {
              doc_type: target.docType,
              failure_kind: r.kind,
            });
            writeError(root, r.kind, revisionFailureMessage(r, brand, target));
            return;
          }
          await emitEvent(root, EventName.ContextRevisionsListed, t0, 'ok', {
            doc_type: target.docType,
            listed: r.revisions.length,
            has_more: r.has_more,
            paged: before !== undefined,
          });
          const last = r.revisions[r.revisions.length - 1];
          const nextBefore = r.has_more && last ? last.revision : undefined;
          if (root.json) {
            process.stdout.write(
              JSON.stringify(
                {
                  status: 'ok',
                  brand,
                  doc: target.key,
                  head_revision: r.head_revision,
                  has_more: r.has_more,
                  ...(nextBefore !== undefined ? { next_before: nextBefore } : {}),
                  revisions: r.revisions.map(metaJson),
                },
                null,
                2,
              ) + '\n',
            );
            return;
          }
          process.stdout.write(formatRevisionList(brand, target, r.head_revision, r.revisions, nextBefore));
        } catch (err) {
          writeError(root, 'unknown', err instanceof Error ? err.message : String(err));
        }
      },
    );

  context
    .command('diff')
    .description(
      'Show what changed between an earlier revision of a shared brand-context doc and its ' +
        'current revision (or your local copy with --against local, or another revision). ' +
        'Read-only: nothing is written locally or shared.',
    )
    .option('--brand <slug>', 'the brand (required)')
    .option('--rev <n>', 'the earlier revision to compare from (required)')
    .option('--doc <key>', 'context (default), narrative, brain, config, research, or corpus/<file name>')
    .option('--against <target>', 'head (default: the current shared revision), local, or a revision number')
    .action(
      async (
        opts: { brand?: string; rev?: string; doc?: string; against?: string },
        cmd: Command,
      ) => runDiff(opts, cmd.optsWithGlobals<RootOptions>()),
    );
}

export function formatRevisionList(
  brand: string,
  target: DocTarget,
  head: number,
  revisions: readonly WireRevisionMeta[],
  nextBefore: number | undefined,
): string {
  const lines: string[] = [];
  lines.push(`${brand}  ${docLabel(target)}  current revision ${head}`);
  if (revisions.length === 0) {
    lines.push('(no revisions in this range)');
  } else {
    const actorWidth = Math.min(32, Math.max(2, ...revisions.map((r) => (r.actor || 'unknown').length)));
    lines.push(
      ['rev'.padStart(5), 'saved (UTC)'.padEnd(24), 'by'.padEnd(actorWidth), 'through'].join('  '),
    );
    for (const r of revisions) {
      lines.push(
        [
          String(r.revision).padStart(5),
          r.created_at.padEnd(24),
          (r.actor || 'unknown').padEnd(actorWidth),
          `${r.client_id || '-'}${r.revision === head ? '  (current)' : ''}`,
        ].join('  '),
      );
    }
  }
  lines.push('');
  if (nextBefore !== undefined) {
    lines.push(
      `Older revisions: mixshift context revisions --brand ${brand}${docFlag(target)} --before ${nextBefore}`,
    );
  }
  lines.push(
    `See one: mixshift context pull --brand ${brand}${docFlag(target)} --rev <n> ` +
      `(add --out <file> to save it). Compare: mixshift context diff --brand ${brand}${docFlag(target)} --rev <n>.`,
  );
  return lines.join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// context pull --rev
// ---------------------------------------------------------------------------

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * `mixshift context pull --brand <slug> --rev <n>`: print one revision, or
 * write it to --out. Never writes the synced local copy unless --out names it.
 */
export async function runRevisionPull(
  opts: { brand?: string; rev?: string; doc?: string; out?: string; force?: boolean },
  root: RootOptions,
): Promise<void> {
  const t0 = Date.now();
  const checked = checkTarget(root, opts.brand, opts.doc, 'context pull --rev');
  if (!checked) return;
  const { brand, target } = checked;
  const rev = parseRevisionNumber(opts.rev);
  if (rev === null) {
    writeError(root, 'bad_params', '--rev must be a revision number (1 or more).');
    return;
  }
  if (opts.out !== undefined && opts.out.trim() === '') {
    writeError(root, 'bad_params', '--out needs a file path.');
    return;
  }
  const outPath = opts.out !== undefined ? resolvePath(opts.out) : undefined;
  if (outPath !== undefined && !opts.force && (await fileExists(outPath))) {
    writeError(
      root,
      'file_exists',
      `${outPath} already exists. Nothing was written. Add --force to overwrite it, or pick another --out path.`,
    );
    return;
  }

  try {
    const client = createContextSyncClient({ dataDirOverride: root.dataDir });
    const r = await fetchRevision(client, brand, target, rev);
    if (!r.ok) {
      await emitEvent(root, EventName.ContextRevisionPulled, t0, 'failed', {
        doc_type: target.docType,
        failure_kind: r.kind,
      });
      writeError(
        root,
        r.kind,
        revisionFailureMessage(r, brand, target, rev),
        r.head_revision !== undefined ? { head_revision: r.head_revision } : {},
      );
      return;
    }
    const doc = r.doc;
    const isHead = doc.revision === doc.head_revision;
    if (outPath !== undefined) await writeFile(outPath, doc.content, 'utf8');
    await emitEvent(root, EventName.ContextRevisionPulled, t0, 'ok', {
      doc_type: target.docType,
      to_file: outPath !== undefined,
      is_head: isHead,
      revisions_back: doc.head_revision - doc.revision,
    });

    const cachePath = localPathForKey(brand, target.key, root.dataDir);
    const restore =
      isHead
        ? []
        : [
            `To restore it for your team: bring your copy up to date (mixshift context pull --brand ${brand}), ` +
              `write this revision over it (mixshift context pull --brand ${brand}${docFlag(target)} --rev ${rev} ` +
              `--out "${cachePath}" --force), review it, then publish it (mixshift context push --brand ${brand}). ` +
              `It lands as revision ${doc.head_revision + 1}; earlier revisions are kept.`,
          ];

    if (root.json) {
      process.stdout.write(
        JSON.stringify(
          {
            status: 'ok',
            brand,
            doc: target.key,
            ...metaJson(doc),
            head_revision: doc.head_revision,
            is_head: isHead,
            ...(outPath !== undefined ? { written_to: outPath } : { content: doc.content }),
            local_copy_path: cachePath,
          },
          null,
          2,
        ) + '\n',
      );
      return;
    }

    const about =
      `Revision ${doc.revision} of ${brand}'s ${docLabel(target)} (${savedLine(doc)}). ` +
      (isHead ? 'It is the current revision.' : `The current revision is ${doc.head_revision}.`);
    if (outPath !== undefined) {
      const lines = [`Wrote ${about.charAt(0).toLowerCase()}${about.slice(1)}`, `File: ${outPath}`];
      if (outPath === resolvePath(cachePath)) {
        lines.push(
          'That is your local copy of the shared doc: it is now locally edited and is published the next ' +
            `time it syncs (mixshift context push --brand ${brand} publishes it now; ` +
            `mixshift context pull --brand ${brand} --doc ${target.key} --force takes the shared copy back).`,
        );
      } else {
        lines.push('Nothing else changed: your local copy and the shared copy are as they were.');
        lines.push(...restore);
      }
      process.stdout.write(lines.join('\n') + '\n');
      return;
    }
    // The content goes to stdout as it is, so it can be read or redirected;
    // the note about it goes to stderr.
    process.stdout.write(doc.content);
    if (!doc.content.endsWith('\n')) process.stdout.write('\n');
    process.stderr.write(
      [about, 'Nothing was written: your local copy and the shared copy are as they were.', ...restore].join('\n') +
        '\n',
    );
  } catch (err) {
    writeError(root, 'unknown', err instanceof Error ? err.message : String(err));
  }
}

// ---------------------------------------------------------------------------
// context diff
// ---------------------------------------------------------------------------

interface DiffSide {
  label: string;
  /** A revision number, or 'local'. */
  ref: number | 'local';
  content: string;
  meta?: WireRevisionMeta;
}

async function runDiff(
  opts: { brand?: string; rev?: string; doc?: string; against?: string },
  root: RootOptions,
): Promise<void> {
  const t0 = Date.now();
  const checked = checkTarget(root, opts.brand, opts.doc, 'context diff');
  if (!checked) return;
  const { brand, target } = checked;
  const rev = parseRevisionNumber(opts.rev);
  if (rev === null) {
    writeError(root, 'bad_params', 'context diff needs --rev <n>: the earlier revision to compare from.');
    return;
  }
  const againstRaw = (opts.against ?? 'head').trim().toLowerCase();
  const againstRev = againstRaw === 'head' || againstRaw === 'local' ? null : parseRevisionNumber(againstRaw);
  if (againstRaw !== 'head' && againstRaw !== 'local' && againstRev === null) {
    writeError(root, 'bad_params', '--against must be head, local, or a revision number.');
    return;
  }
  const againstKind = againstRaw === 'local' ? 'local' : againstRaw === 'head' ? 'head' : 'revision';

  const fail = async (failure: RevisionFailure, failedRev: number): Promise<void> => {
    await emitEvent(root, EventName.ContextRevisionDiffed, t0, 'failed', {
      doc_type: target.docType,
      against: againstKind,
      failure_kind: failure.kind,
    });
    writeError(
      root,
      failure.kind,
      revisionFailureMessage(failure, brand, target, failedRev),
      failure.head_revision !== undefined ? { head_revision: failure.head_revision } : {},
    );
  };

  try {
    const client = createContextSyncClient({ dataDirOverride: root.dataDir });
    const fromRes = await fetchRevision(client, brand, target, rev);
    if (!fromRes.ok) {
      await fail(fromRes, rev);
      return;
    }
    const from: WireRevisionDoc = fromRes.doc;
    const head = from.head_revision;

    let to: DiffSide;
    if (againstKind === 'local') {
      const path = localPathForKey(brand, target.key, root.dataDir);
      let content: string;
      try {
        content = await readFile(path, 'utf8');
      } catch {
        writeError(
          root,
          'no_local_copy',
          `There is no local copy of ${brand}'s ${docLabel(target)} on this computer (${path}). ` +
            `Compare against the shared copy instead (leave out --against), or fetch it first ` +
            `(mixshift context pull --brand ${brand}).`,
        );
        return;
      }
      to = { label: 'your local copy', ref: 'local', content };
    } else {
      const toRev = againstKind === 'head' ? head : (againstRev as number);
      if (toRev === from.revision) {
        to = { label: `revision ${toRev}`, ref: toRev, content: from.content, meta: from };
      } else {
        const toRes = await fetchRevision(client, brand, target, toRev);
        if (!toRes.ok) {
          await fail(toRes, toRev);
          return;
        }
        to = {
          label: `revision ${toRev}${toRev === toRes.doc.head_revision ? ' (current)' : ''}`,
          ref: toRev,
          content: toRes.doc.content,
          meta: toRes.doc,
        };
      }
    }

    const identical = from.content === to.content;
    const diff = lineDiff(from.content, to.content, 3);
    await emitEvent(root, EventName.ContextRevisionDiffed, t0, 'ok', {
      doc_type: target.docType,
      against: againstKind,
      identical,
      removed: diff.removed,
      added: diff.added,
    });

    if (root.json) {
      process.stdout.write(
        JSON.stringify(
          {
            status: 'ok',
            brand,
            doc: target.key,
            head_revision: head,
            from: metaJson(from),
            to: to.ref === 'local' ? { local: true } : metaJson(to.meta as WireRevisionMeta),
            identical,
            removed: diff.removed,
            added: diff.added,
            hunks: diff.hunks,
          },
          null,
          2,
        ) + '\n',
      );
      return;
    }

    const lines: string[] = [];
    lines.push(`--- revision ${from.revision} of ${brand}'s ${docLabel(target)} (${savedLine(from)})`);
    lines.push(`+++ ${to.label}${to.meta ? ` (${savedLine(to.meta)})` : ''}`);
    if (identical) {
      lines.push(`No difference: revision ${from.revision} and ${to.label} have the same content.`);
    } else {
      lines.push(...renderDiff(diff));
      lines.push('');
      lines.push(
        `${diff.removed} line(s) only in revision ${from.revision}, ${diff.added} line(s) only in ${to.label}. ` +
          'Read-only: nothing was written.',
      );
    }
    process.stdout.write(lines.join('\n') + '\n');
  } catch (err) {
    writeError(root, 'unknown', err instanceof Error ? err.message : String(err));
  }
}
