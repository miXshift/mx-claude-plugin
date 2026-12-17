/**
 * `mixshift context propose --brand <slug> --file <proposal.json>` (mx-ops#18).
 *
 * A session or skill that learns a fact about a brand proposes it as a short
 * list of typed edits (see lib/context-propose/proposal.ts). This command:
 *
 *   1. brings the brand's context.yaml up to date with the shared copy first,
 *      and refuses to edit a copy that is behind, diverged or has unpublished
 *      local changes (so the preview is exactly what would be published);
 *   2. applies the edits to the text without disturbing the rest of the file,
 *      proves the result parses to exactly the intended data and still passes
 *      the context schema, and prints a small diff;
 *   3. writes NOTHING unless --commit is given, and with --commit refuses unless
 *      --expect matches the plan hash from the preview the person approved;
 *   4. on commit, publishes only context.yaml (putting the local file back if
 *      publishing fails) and records one timeline comment saying what changed,
 *      why, and where it came from.
 *
 * `--decline` records that a person turned a proposal down (with a reason
 * code) and writes nothing, so the skills that propose can learn what people
 * reject. Telemetry carries counts, op kinds, the source kind and result codes
 * only: never the brand, a path, a value or any text.
 */

import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import type { Command } from 'commander';
import { parse as parseYaml } from 'yaml';
import { computeStatus, pull, push, validateDocContent, type EngineOptions } from '../lib/context-sync/engine.js';
import { isSafeBrandSlug, localPathForKey } from '../lib/context-sync/local.js';
import { loadState } from '../lib/context-sync/state.js';
import { loadCredentials } from '../lib/auth/credentials.js';
import { createTimelineClient } from '../lib/timeline/client.js';
import { MAX_INTERPRETATION_CHARS, preflightEvent, syncStakes } from '../lib/timeline/stake-sync.js';
import { contextSchema, type StructuralEvent } from '../lib/context/schema.js';
import { track, EventName } from '../lib/telemetry/index.js';
import { parseProposal, type Proposal, type ProposalOpKind } from '../lib/context-propose/proposal.js';
import { planProposal, type OpResult } from '../lib/context-propose/apply.js';
import { lineDiff, renderDiff } from '../lib/context-propose/diff.js';

interface RootOptions {
  json?: boolean;
  dataDir?: string;
}

type ResolveBrands = (
  brandOpt: string | undefined,
  root: RootOptions,
) => Promise<{ brands: string[]; engineOptions: EngineOptions } | null>;

export const DECLINE_REASONS = [
  'not_a_fact',
  'not_a_task',
  'too_vague',
  'already_known',
  'wrong',
  'not_worth_keeping',
  'other',
] as const;
export type DeclineReason = (typeof DECLINE_REASONS)[number];

export type ProposeRefusalReason =
  | 'invalid_brand'
  | 'invalid_proposal'
  | 'brand_mismatch'
  | 'unreadable_file'
  | 'expect_without_commit'
  | 'commit_without_expect'
  | 'unattended_credential'
  | 'credentials_unreadable'
  | 'timeline_limit'
  | 'context_not_current'
  | 'context_has_unpublished_changes'
  | 'no_context_file'
  | 'existing_context_invalid'
  | 'op_failed'
  | 'unreadable_yaml'
  | 'splice_mismatch'
  | 'result_invalid'
  | 'plan_changed';

const MAX_PROPOSAL_BYTES = 256 * 1024;

/** Top-level keys the context schema knows: the only ones a proposal may create. */
const KNOWN_TOP_LEVEL: ReadonlySet<string> = new Set(
  Object.keys((contextSchema as unknown as { shape?: Record<string, unknown> }).shape ?? {}),
);

/** Today's date where the person is (the stamp they would write by hand), as YYYY-MM-DD. */
function localDate(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * The plan hash pins everything a commit publishes: the new file text AND what the
 * timeline note will say (summary, source, proposing skill).
 */
function planHashOf(content: string, proposal: Proposal): string {
  return createHash('sha256')
    .update(content)
    .update('\0')
    .update(proposal.summary)
    .update('\0')
    .update(proposal.source.kind)
    .update('\0')
    .update(proposal.source.ref ?? '')
    .update('\0')
    .update(proposal.skill_id ?? '')
    .digest('hex')
    .slice(0, 12);
}

function opCounts(proposal: Proposal | undefined): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const op of proposal?.ops ?? []) counts[op.op] = (counts[op.op] ?? 0) + 1;
  return counts;
}

async function readProposalInput(file: string): Promise<{ ok: true; raw: unknown } | { ok: false; message: string }> {
  let text: string;
  try {
    if (file === '-') {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of process.stdin) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
        size += buf.length;
        if (size > MAX_PROPOSAL_BYTES) return { ok: false, message: `the proposal is larger than ${MAX_PROPOSAL_BYTES} bytes` };
        chunks.push(buf);
      }
      text = Buffer.concat(chunks).toString('utf8');
    } else {
      text = await readFile(file, 'utf8');
      if (Buffer.byteLength(text) > MAX_PROPOSAL_BYTES) {
        return { ok: false, message: `the proposal is larger than ${MAX_PROPOSAL_BYTES} bytes` };
      }
    }
  } catch (err) {
    return { ok: false, message: `could not read the proposal: ${err instanceof Error ? err.message : String(err)}` };
  }
  try {
    return { ok: true, raw: JSON.parse(text.replace(/^﻿/, '')) };
  } catch (err) {
    return { ok: false, message: `the proposal is not valid JSON: ${err instanceof Error ? err.message : String(err)}` };
  }
}

function structuralEventsOf(text: string): StructuralEvent[] {
  try {
    const parsed = contextSchema.safeParse(parseYaml(text));
    return parsed.success ? (parsed.data.structural_events ?? []) : [];
  } catch {
    return [];
  }
}

/**
 * Structural events this change would newly make impossible to post to the timeline (the same check `context push`
 * runs before posting a stake: a duplicate id, too many or too long `affects` entries). The context schema accepts
 * such an event, but its stake would fail on every sync, so the change is refused up front. Long text is not a
 * problem: the timeline gets a shortened copy (see `timelineShortened`). Events already failing are left alone.
 */
function newTimelineProblems(before: string, after: string): Array<{ id: string; detail: string }> {
  const problems = (text: string): Map<string, string> => {
    const out = new Map<string, string>();
    const seen = new Set<string>();
    for (const event of structuralEventsOf(text)) {
      const reason = preflightEvent(event, seen);
      seen.add(event.id);
      if (reason) out.set(event.id, reason);
    }
    return out;
  };
  const was = problems(before);
  return [...problems(after)].filter(([id]) => !was.has(id)).map(([id, detail]) => ({ id, detail }));
}

/** Changed or new structural events whose text is over the timeline's cap: the timeline will show a shortened copy. */
function timelineShortened(before: string, after: string): Array<{ id: string; chars: number }> {
  const old = new Map(structuralEventsOf(before).map((e) => [e.id, e.interpretation]));
  return structuralEventsOf(after)
    .filter((e) => e.interpretation.length > MAX_INTERPRETATION_CHARS && old.get(e.id) !== e.interpretation)
    .map((e) => ({ id: e.id, chars: e.interpretation.length }));
}

/**
 * A service credential is for unattended runs: it may preview, never commit. Fails closed: if the credentials cannot
 * be read, the commit is refused (the push would fail without them anyway).
 */
async function commitCredentialBlock(dataDir: string | undefined): Promise<'service' | 'unreadable' | null> {
  try {
    const { credentials } = await loadCredentials(dataDir);
    return !credentials?.datahub && credentials?.service ? 'service' : null;
  } catch {
    return 'unreadable';
  }
}

function describeResults(results: OpResult[]): string[] {
  return results.map((r) => `  ${r.outcome === 'changed' ? '+' : r.outcome === 'noop' ? '=' : '!'} ${r.op} ${r.path}: ${r.message}`);
}

function timelineNote(proposal: Proposal, revision: number | undefined, results: OpResult[]): string {
  const changed = results.filter((r) => r.outcome === 'changed');
  const paths = changed.map((r) => `${r.op} ${r.path}`);
  const shown = paths.slice(0, 12).join('; ') + (paths.length > 12 ? `; and ${paths.length - 12} more` : '');
  const rev = revision !== undefined ? `Brand context rev ${revision}` : 'Brand context';
  const src = proposal.source.ref ? ` Source: ${proposal.source.ref}.` : '';
  const summary = proposal.summary.replace(/[.\s]+$/, '');
  return `${rev} (approved, ${proposal.source.kind}): ${summary}. Changes: ${shown}.${src}`.slice(0, 4_000);
}

export function registerProposeCommand(context: Command, deps: { resolveBrandsAndManifest: ResolveBrands }): void {
  context
    .command('propose')
    .description(
      "Propose small edits to one brand's context.yaml (set a value, add to or remove from a list, " +
        'delete an item, append a sourced note) from a JSON file. Preview by default: brings the brand ' +
        'up to date, shows the diff and a plan hash, writes nothing. --commit --expect <hash> publishes ' +
        'exactly the previewed change and records a timeline note. --decline records a rejection.',
    )
    .requiredOption('--brand <slug>', 'the brand to change')
    .option('--file <path>', "the proposal JSON (use '-' for stdin)")
    .option('--commit', 'apply and publish (requires --expect from the preview)', false)
    .option('--expect <plan_hash>', 'with --commit: refuse unless the plan still hashes to this')
    .option('--decline', 'record that the person rejected this proposal; writes nothing', false)
    .option('--reason <code>', `with --decline: one of ${DECLINE_REASONS.join(', ')}`)
    .action(
      async (
        opts: { brand: string; file?: string; commit?: boolean; expect?: string; decline?: boolean; reason?: string },
        cmd: Command,
      ) => runPropose(opts, cmd, deps),
    );
}

async function runPropose(
  opts: { brand: string; file?: string; commit?: boolean; expect?: string; decline?: boolean; reason?: string },
  cmd: Command,
  deps: { resolveBrandsAndManifest: ResolveBrands },
): Promise<void> {
  const root = cmd.optsWithGlobals<RootOptions>();
  const t0 = Date.now();
  const brand = opts.brand;
  const commit = opts.commit === true;
  let proposal: Proposal | undefined;

  const emit = (obj: Record<string, unknown>, human: string[]): void => {
    if (root.json) process.stdout.write(JSON.stringify(obj) + '\n');
    else process.stdout.write(human.join('\n') + '\n');
  };
  const finish = async (event: 'previewed' | 'committed' | 'declined', result: string, outcome: 'ok' | 'failed', extra: Record<string, unknown> = {}): Promise<void> => {
    const name =
      event === 'declined'
        ? EventName.ContextProposalDeclined
        : event === 'committed'
          ? EventName.ContextProposalCommitted
          : EventName.ContextProposalPreviewed;
    await track(
      {
        event_name: name,
        outcome,
        duration_ms: Date.now() - t0,
        payload: {
          result,
          commit,
          source_kind: proposal?.source.kind ?? null,
          has_skill_id: proposal?.skill_id !== undefined,
          op_counts: opCounts(proposal),
          ...extra,
        },
      },
      root.dataDir,
    );
  };
  const refuse = async (reason: ProposeRefusalReason, message: string, extra: Record<string, unknown> = {}): Promise<void> => {
    await finish(commit ? 'committed' : 'previewed', 'refused', 'failed', { reason });
    if (root.json) {
      process.stdout.write(JSON.stringify({ status: 'refused', reason, brand, commit, message, ...extra }) + '\n');
    } else {
      process.stderr.write(`refused: ${message}\n`);
      const results = extra.results as OpResult[] | undefined;
      if (results) process.stderr.write(describeResults(results).join('\n') + '\n');
    }
    process.exitCode = 1;
  };

  try {
    if (!isSafeBrandSlug(brand)) {
      await refuse('invalid_brand', `"${brand}" is not a valid brand slug.`);
      return;
    }
    if (!opts.file) {
      await refuse('invalid_proposal', 'Pass the proposal with --file <path> (or --file - for stdin).');
      return;
    }
    const input = await readProposalInput(opts.file);
    if (!input.ok) {
      await refuse('invalid_proposal', input.message);
      return;
    }
    const parsed = parseProposal(input.raw);
    if (!parsed.ok) {
      await refuse('invalid_proposal', `The proposal is not valid: ${parsed.issues.join('; ')}`, { issues: parsed.issues });
      return;
    }
    proposal = parsed.proposal;
    const declaredBrand = (input.raw as { brand?: unknown }).brand;
    if (declaredBrand !== undefined && declaredBrand !== brand) {
      await refuse('brand_mismatch', `The proposal names brand "${String(declaredBrand)}" but --brand is "${brand}". Nothing was written.`);
      return;
    }

    if (opts.reason !== undefined && !opts.decline) {
      await refuse('invalid_proposal', '--reason only applies together with --decline.');
      return;
    }
    if (opts.decline && (commit || opts.expect !== undefined)) {
      await refuse('invalid_proposal', '--decline records a rejection; it cannot be combined with --commit or --expect.');
      return;
    }
    // --decline: record the decision, touch nothing else.
    if (opts.decline) {
      const reason = (opts.reason ?? 'other') as DeclineReason;
      if (!DECLINE_REASONS.includes(reason)) {
        await refuse('invalid_proposal', `--reason must be one of ${DECLINE_REASONS.join(', ')}.`);
        return;
      }
      await finish('declined', 'declined', 'ok', { decline_reason: reason });
      emit(
        { status: 'ok', result: 'declined', brand, reason, message: 'Recorded as declined. Nothing was written.' },
        [`Declined (${reason}). Nothing was written.`],
      );
      return;
    }

    if (opts.expect !== undefined && !commit) {
      await refuse('expect_without_commit', '--expect only applies together with --commit (it pins the change to the preview the person saw).');
      return;
    }
    if (commit && opts.expect === undefined) {
      await refuse(
        'commit_without_expect',
        '--commit needs --expect <plan_hash> from the preview, so what is published is exactly what the person approved. Run the preview first.',
      );
      return;
    }
    const credentialBlock = commit ? await commitCredentialBlock(root.dataDir) : null;
    if (credentialBlock === 'service') {
      await refuse(
        'unattended_credential',
        'This session is signed in with a service credential (for unattended runs), which may preview a proposal but never ' +
          'publish one: a person approves brand context changes. Sign in as a person (`mixshift auth login`) to commit.',
      );
      return;
    }
    if (credentialBlock === 'unreadable') {
      await refuse(
        'credentials_unreadable',
        'The saved sign-in could not be read, so nothing was published. Run `mixshift auth status`, sign in again if needed, ' +
          'then preview and commit again.',
      );
      return;
    }

    // 1. Up to date with the shared copy, or refuse.
    const setup = await deps.resolveBrandsAndManifest(brand, root);
    if (!setup) {
      await finish(commit ? 'committed' : 'previewed', 'refused', 'failed', { reason: 'brand_check_failed' });
      return;
    }
    const pulled = await pull(brand, setup.engineOptions);
    if (!pulled.ok) {
      await refuse('context_not_current', `Could not bring ${brand}'s context up to date: ${pulled.message}. Nothing was written.`);
      return;
    }
    const bad = pulled.reports.find((r) => r.key === 'context' && (r.action === 'conflict' || r.action === 'error'));
    if (bad) {
      await refuse(
        'context_not_current',
        `${brand}'s context.yaml is not in step with the shared copy (${bad.action}${bad.detail ? `: ${bad.detail}` : ''}). ` +
          'Resolve that first (`mixshift context status`); nothing was written.',
      );
      return;
    }
    const engineOptions: EngineOptions = { ...setup.engineOptions };
    delete engineOptions.manifest;
    const status = await computeStatus(brand, engineOptions);
    if (!status.ok) {
      await refuse('context_not_current', `Could not compare ${brand}'s context with the shared copy: ${status.message}`);
      return;
    }
    const verdict = status.docs.find((d) => d.key === 'context')?.verdict;
    if (verdict === 'local-ahead' || verdict === 'local-only') {
      await refuse(
        'context_has_unpublished_changes',
        `${brand}'s context.yaml has changes on this computer that are not published yet. Review and publish them ` +
          `(\`mixshift context push --brand ${brand}\`) or discard them first, so this proposal publishes only what it shows. Nothing was written.`,
      );
      return;
    }
    if (verdict !== undefined && verdict !== 'in-sync') {
      await refuse(
        'context_not_current',
        `${brand}'s context.yaml is not in step with the shared copy (${verdict}). Run \`mixshift context status\` and resolve it first; nothing was written.`,
      );
      return;
    }

    const path = localPathForKey(brand, 'context', root.dataDir);
    let content: string;
    try {
      content = await readFile(path, 'utf8');
    } catch {
      await refuse('no_context_file', `${brand} has no context.yaml. Set the brand up first (the mx-brand-context skill).`);
      return;
    }
    const before = validateDocContent('context', content);
    if (!before.ok) {
      await refuse(
        'existing_context_invalid',
        `${brand}'s context.yaml does not pass the context schema as it stands (${before.detail}). Fix that first; nothing was written.`,
      );
      return;
    }

    // 2. Plan and prove.
    const plan = planProposal(content, proposal, localDate(), { knownTopLevel: KNOWN_TOP_LEVEL });
    if (!plan.ok) {
      await refuse(plan.reason, plan.message, { results: plan.results });
      return;
    }
    const after = validateDocContent('context', plan.content);
    if (!after.ok) {
      await refuse('result_invalid', `The change would break the context schema (${after.detail}). Nothing was written.`, {
        results: plan.results,
      });
      return;
    }
    const timelineProblems = newTimelineProblems(content, plan.content);
    if (timelineProblems.length > 0) {
      await refuse(
        'timeline_limit',
        `The change would break the brand timeline's checks for ${timelineProblems.map((p) => `${p.id} (${p.detail})`).join('; ')}, ` +
          'so its timeline entry could not be posted. Nothing was written. Fix the event and preview again.',
        { results: plan.results, timeline_problems: timelineProblems },
      );
      return;
    }
    const shortened = timelineShortened(content, plan.content);
    const shortenedNotes = shortened.map(
      (s) => `${s.id} is ${s.chars} characters; the timeline will show its first ${MAX_INTERPRETATION_CHARS} with a pointer to the full text here.`,
    );
    const planHash = planHashOf(plan.content, proposal);
    const notePreview = timelineNote(proposal, undefined, plan.results);
    const diff = lineDiff(content, plan.content, 2);
    const diffLines = renderDiff(diff);

    if (!commit) {
      await finish('previewed', plan.changed ? 'dry_run' : 'no_change', 'ok', { changed_count: plan.changed_count });
      emit(
        {
          status: 'ok',
          result: plan.changed ? 'dry_run' : 'no_change',
          brand,
          commit: false,
          summary: proposal.summary,
          source: proposal.source,
          changed_count: plan.changed_count,
          results: plan.results,
          evidence: proposal.ops.map((o, i) => ({ index: i, evidence: o.evidence ?? null })),
          diff: diff.hunks,
          timeline_note: notePreview,
          ...(shortenedNotes.length ? { timeline_shortened: shortened } : {}),
          plan_hash: planHash,
          message: plan.changed
            ? 'Preview only: brought the brand up to date and wrote nothing else. Show this diff to the person; on their yes, re-run with --commit --expect ' +
              planHash +
              '.'
            : 'Nothing would change: every edit is already in place.',
        },
        [
          `Preview for ${brand}: ${proposal.summary}`,
          ...describeResults(plan.results),
          ...(plan.changed
            ? [
                '',
                ...diffLines,
                '',
                `Timeline note on commit: ${notePreview}`,
                ...shortenedNotes,
                `plan hash: ${planHash}`,
                `Nothing was written. On approval: --commit --expect ${planHash}`,
              ]
            : ['Nothing would change.']),
        ],
      );
      return;
    }

    if (opts.expect !== planHash) {
      await refuse(
        'plan_changed',
        'The planned change is no longer the one the person saw (the file or the shared copy changed since the preview). ' +
          'Nothing was written. Preview again, show it, and confirm again.',
        { plan_hash: planHash },
      );
      return;
    }
    if (!plan.changed) {
      await finish('committed', 'no_change', 'ok');
      emit({ status: 'ok', result: 'no_change', brand, commit: true, message: 'Nothing to change: every edit is already in place.' }, [
        'Nothing to change: every edit is already in place.',
      ]);
      return;
    }

    // 3. Write, publish only context.yaml, put the file back if publishing fails.
    await writeFile(path, plan.content, 'utf8');
    const pushed = await push(brand, { ...engineOptions, onlyKeys: ['context'] });
    const ctxReport = pushed.ok ? pushed.reports.find((r) => r.key === 'context') : undefined;
    const okActions = new Set(['pushed', 'created']);
    const pushProblem = !pushed.ok
      ? pushed.message
      : !ctxReport
        ? 'context.yaml was not published'
        : okActions.has(ctxReport.action)
          ? ''
          : `${ctxReport.action}${ctxReport.detail ? ` (${ctxReport.detail})` : ''}`;
    if (pushProblem) {
      let rolledBack = false;
      try {
        if ((await readFile(path, 'utf8')) === plan.content) {
          await writeFile(path, content, 'utf8');
          rolledBack = true;
        }
      } catch {
        // leave the file; the message says so
      }
      await finish('committed', 'push_failed', 'failed', { rolled_back: rolledBack });
      const message =
        `The change may not have been published: ${pushProblem}. Check with \`mixshift context status\`. ` +
        (rolledBack
          ? 'The local file was put back as it was. Preview again: it re-pulls and re-checks first.'
          : 'The local file still holds the edit; run `mixshift context status` to see where it stands.');
      if (root.json) {
        process.stdout.write(JSON.stringify({ status: 'error', kind: 'push_failed', result: 'push_failed', brand, commit: true, rolled_back: rolledBack, message }) + '\n');
      } else {
        process.stderr.write(`error: ${message}\n`);
      }
      process.exitCode = 1;
      return;
    }

    // 4. Structural events reach the timeline the same way `context push` sends them
    //    (idempotent, per event); a failure here never undoes the published change.
    let stakes:
      | { synced: boolean; created?: number; failed?: number; failures?: Array<{ id: string; detail: string }>; message?: string }
      | undefined;
    if (proposal.ops.some((o) => o.segments[0]!.key === 'structural_events')) {
      try {
        const r = await syncStakes(brand, { dataDirOverride: root.dataDir });
        const failures = r.reports
          .filter((x) => x.outcome === 'failed')
          .map((x) => ({ id: x.id, detail: x.detail ?? 'unknown' }));
        stakes = { synced: r.ok, created: r.created, failed: r.failed, ...(failures.length ? { failures } : {}) };
      } catch (err) {
        stakes = { synced: false, message: err instanceof Error ? err.message : String(err) };
      }
    }

    // 5. Record the why on the timeline (the server already logs the bare revision).
    let revision: number | undefined;
    try {
      revision = (await loadState(brand, root.dataDir)).docs.context?.server_revision;
    } catch {
      revision = undefined;
    }
    let timeline: { recorded: boolean; id?: string; message?: string };
    try {
      const posted = await createTimelineClient({ dataDirOverride: root.dataDir }).postEvent({
        brand_slug: brand,
        family: 'comment',
        kind: 'comment',
        payload: { note: timelineNote(proposal, revision, plan.results) },
        ...(proposal.source.ref ? { source_ref: proposal.source.ref } : {}),
        ...(proposal.skill_id ? { skill_id: proposal.skill_id } : {}),
        sensitivity: 'internal',
      });
      timeline = posted.ok ? { recorded: true, id: posted.id } : { recorded: false, message: posted.friendly };
    } catch (err) {
      timeline = { recorded: false, message: err instanceof Error ? err.message : String(err) };
    }

    await finish('committed', 'committed', 'ok', {
      changed_count: plan.changed_count,
      timeline_recorded: timeline.recorded,
      ...(stakes ? { stakes_synced: stakes.synced } : {}),
    });
    emit(
      {
        status: 'ok',
        result: 'committed',
        brand,
        commit: true,
        revision: revision ?? null,
        changed_count: plan.changed_count,
        results: plan.results,
        plan_hash: planHash,
        timeline,
        ...(stakes ? { stakes } : {}),
        message:
          `Published ${brand}'s context${revision !== undefined ? ` as rev ${revision}` : ''}. ` +
          (timeline.recorded ? 'A timeline note records what changed and why.' : `The timeline note was not recorded (${timeline.message ?? 'unknown'}).`),
      },
      [
        `Published ${brand}'s context${revision !== undefined ? ` as rev ${revision}` : ''}: ${plan.changed_count} change(s).`,
        timeline.recorded ? 'Timeline note recorded.' : `Timeline note NOT recorded: ${timeline.message ?? 'unknown'}`,
        ...(stakes && !stakes.synced
          ? [
              stakes.failures?.length
                ? `Not on the timeline: ${stakes.failures.map((f) => `${f.id} (${f.detail})`).join('; ')}.`
                : `Structural events did not all reach the timeline${stakes.message ? ` (${stakes.message})` : ''}.`,
            ]
          : []),
      ],
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await finish(commit ? 'committed' : 'previewed', 'error', 'failed').catch(() => undefined);
    if (root.json) process.stdout.write(JSON.stringify({ status: 'error', kind: 'unknown', message }) + '\n');
    else process.stderr.write(`error: ${message}\n`);
    process.exitCode = 1;
  }
}

export type { ProposalOpKind };
