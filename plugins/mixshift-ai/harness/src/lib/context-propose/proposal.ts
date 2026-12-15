/**
 * A brand-context proposal: a short list of typed edits to one brand's
 * context.yaml, with where they came from (mx-ops#18).
 *
 * Sessions and the meeting-intake skill learn facts about a brand one at a
 * time. Before this, the only write paths were whole-document (`context
 * push`) or the six-field `brand config` editor, so a single learned fact had
 * nowhere to go. A proposal names each change as an operation on a path, so
 * it can be previewed as a small diff, approved by a person, and published
 * without rewriting the rest of the file.
 *
 * This module only parses and validates the proposal shape. Applying it to a
 * file lives in apply.ts; the command (dry run, commit, publish) lives in
 * commands/context-propose.ts.
 */

export type ProposalOpKind = 'set' | 'add' | 'remove' | 'delete' | 'append_note';

export const PROPOSAL_OP_KINDS: readonly ProposalOpKind[] = [
  'set',
  'add',
  'remove',
  'delete',
  'append_note',
];

export type ProposalSourceKind = 'session' | 'meeting' | 'user';

export const PROPOSAL_SOURCE_KINDS: readonly ProposalSourceKind[] = ['session', 'meeting', 'user'];

/** One path segment: a map key, optionally followed by a list-item selector. */
export interface PathSegment {
  key: string;
  /** `key[field=value]`: inside the list at `key`, the map item whose `field` equals `value`. */
  select?: { field: string; value: string };
}

export interface ProposalOp {
  op: ProposalOpKind;
  /** The path as written, e.g. `structural_events[id=plan-2027].interpretation`. */
  path: string;
  segments: PathSegment[];
  /** set / add / remove: the value. */
  value?: unknown;
  /** append_note: the paragraph to append. */
  text?: string;
  /** Why this change is true: a quote, a link, a note. Shown in the preview. */
  evidence?: string;
}

export interface Proposal {
  /** One line: what this proposal changes and why. Lands in the timeline note. */
  summary: string;
  source: { kind: ProposalSourceKind; ref?: string };
  /** The skill that proposed it, when one did (e.g. `mx-meeting-intake`). */
  skill_id?: string;
  ops: ProposalOp[];
}

export const MAX_OPS = 50;
export const MAX_SUMMARY_CHARS = 300;
export const MAX_TEXT_CHARS = 4_000;
export const MAX_EVIDENCE_CHARS = 1_000;
export const MAX_REF_CHARS = 500;
/** Rendered size cap for one op's value (JSON), so a proposal stays reviewable. */
export const MAX_VALUE_JSON_CHARS = 4_000;

/**
 * Top-level fields a proposal may not touch. Identity and schema fields have
 * their own guarded commands (brand setup, `context amc-instance`,
 * `context dsp-advertiser`, `brand retire`), and `last_updated` is stamped by
 * the command itself on every committed change.
 */
export const PROTECTED_TOP_LEVEL = new Set([
  'schema_version',
  'brand_slug',
  'brand_name',
  'accounts',
  'lifecycle',
  'last_updated',
  'binding',
]);

/** Keys that are never accepted anywhere in a path or a value (prototype-pollution shapes). */
export const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * C0/C1 control characters (except newline) and Unicode bidi controls. YAML forbids most
 * control characters, and an escape sequence from a transcript must never reach the
 * reviewer's terminal or the shared file.
 */
// eslint-disable-next-line no-control-regex
const UNSAFE_CHARS = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069]/;

export function hasUnsafeChars(text: string): boolean {
  return UNSAFE_CHARS.test(text);
}

const KEY_RE = /^[A-Za-z0-9_][A-Za-z0-9_\-]*$/;
const SEGMENT_RE = /^([A-Za-z0-9_][A-Za-z0-9_\-]*)(?:\[([A-Za-z_][A-Za-z0-9_]*)=([^\]]+)\])?$/;

export type ParsePathResult = { ok: true; segments: PathSegment[] } | { ok: false; message: string };

/**
 * Parse a dotted path. Grammar: segments joined by `.`; a segment is a key
 * (letters, digits, `_`, `-`) optionally followed by `[field=value]`. The value
 * inside the brackets may contain dots (an id like `plan-2027.v3` is fine);
 * splitting respects brackets.
 */
export function parsePath(path: string): ParsePathResult {
  if (typeof path !== 'string' || path.trim() === '') {
    return { ok: false, message: 'path is empty' };
  }
  if (path.length > 300) return { ok: false, message: 'path is longer than 300 characters' };
  const parts: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of path) {
    if (ch === '[') depth += 1;
    if (ch === ']') depth -= 1;
    if (depth < 0 || depth > 1) return { ok: false, message: `unbalanced brackets in "${path}"` };
    if (ch === '.' && depth === 0) {
      parts.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (depth !== 0) return { ok: false, message: `unbalanced brackets in "${path}"` };
  parts.push(cur);
  const segments: PathSegment[] = [];
  for (const part of parts) {
    const m = SEGMENT_RE.exec(part);
    if (!m) {
      return {
        ok: false,
        message:
          `"${part}" is not a valid path segment in "${path}". Use keys of letters, digits, _ and -, ` +
          'and [field=value] to pick a list item (e.g. open_gaps[id=my-gap]).',
      };
    }
    if (FORBIDDEN_KEYS.has(m[1]!) || (m[2] !== undefined && FORBIDDEN_KEYS.has(m[2]))) {
      return { ok: false, message: `"${part}" uses a reserved name; it cannot appear in a path` };
    }
    if (m[3] !== undefined && hasUnsafeChars(m[3])) {
      return { ok: false, message: `"${path}" contains control or direction-override characters` };
    }
    const seg: PathSegment = { key: m[1]! };
    if (m[2] !== undefined) seg.select = { field: m[2], value: m[3]!.trim() };
    segments.push(seg);
  }
  return { ok: true, segments };
}

export type ParseProposalResult =
  | { ok: true; proposal: Proposal }
  | { ok: false; issues: string[] };

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function jsonSize(v: unknown): number {
  try {
    return JSON.stringify(v)?.length ?? 0;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

/** True for values YAML can hold that we are willing to write: JSON-shaped data. */
function isJsonValue(v: unknown, depth = 0): boolean {
  if (depth > 8) return false;
  if (v === null) return true;
  const t = typeof v;
  if (t === 'string') return !hasUnsafeChars(v as string);
  if (t === 'boolean') return true;
  if (t === 'number') return Number.isFinite(v as number);
  if (Array.isArray(v)) return v.every((x) => isJsonValue(x, depth + 1));
  if (isPlainObject(v)) {
    return Object.entries(v).every(
      ([k, x]) => KEY_RE.test(k) && !FORBIDDEN_KEYS.has(k) && isJsonValue(x, depth + 1),
    );
  }
  return false;
}

/**
 * Validate an untrusted proposal (parsed JSON from a file or stdin). Fails
 * closed: every problem is listed, and nothing partial is returned.
 */
export function parseProposal(raw: unknown): ParseProposalResult {
  const issues: string[] = [];
  if (!isPlainObject(raw)) {
    return { ok: false, issues: ['the proposal must be a JSON object with summary, source and ops'] };
  }
  const allowedTop = new Set(['summary', 'source', 'skill_id', 'ops', 'brand']);
  for (const k of Object.keys(raw)) {
    if (!allowedTop.has(k)) issues.push(`unknown top-level field "${k}"`);
  }

  const summary = raw.summary;
  if (typeof summary !== 'string' || summary.trim() === '') {
    issues.push('summary is required: one line saying what changes and why');
  } else if (summary.length > MAX_SUMMARY_CHARS) {
    issues.push(`summary is ${summary.length} characters; the cap is ${MAX_SUMMARY_CHARS}`);
  } else if (/[\r\n]/.test(summary)) {
    issues.push('summary must be one line');
  } else if (hasUnsafeChars(summary)) {
    issues.push('summary contains control or direction-override characters');
  }

  let source: Proposal['source'] | undefined;
  if (!isPlainObject(raw.source)) {
    issues.push(`source is required: {"kind": one of ${PROPOSAL_SOURCE_KINDS.join(', ')}, "ref": optional link}`);
  } else {
    const kind = raw.source.kind;
    if (typeof kind !== 'string' || !PROPOSAL_SOURCE_KINDS.includes(kind as ProposalSourceKind)) {
      issues.push(`source.kind must be one of ${PROPOSAL_SOURCE_KINDS.join(', ')}`);
    }
    const ref = raw.source.ref;
    if (ref !== undefined && (typeof ref !== 'string' || ref.length > MAX_REF_CHARS || /[\r\n]/.test(ref) || hasUnsafeChars(ref))) {
      issues.push(`source.ref must be a one-line string of at most ${MAX_REF_CHARS} characters`);
    }
    if (typeof kind === 'string' && PROPOSAL_SOURCE_KINDS.includes(kind as ProposalSourceKind)) {
      source = { kind: kind as ProposalSourceKind, ...(typeof ref === 'string' ? { ref } : {}) };
    }
  }

  let skillId: string | undefined;
  if (raw.skill_id !== undefined) {
    if (typeof raw.skill_id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(raw.skill_id)) {
      issues.push('skill_id must be a lowercase skill name like mx-meeting-intake');
    } else {
      skillId = raw.skill_id;
    }
  }

  const ops: ProposalOp[] = [];
  if (!Array.isArray(raw.ops) || raw.ops.length === 0) {
    issues.push('ops must be a non-empty list of changes');
  } else if (raw.ops.length > MAX_OPS) {
    issues.push(`ops has ${raw.ops.length} changes; the cap is ${MAX_OPS}. Split it into smaller proposals.`);
  } else {
    raw.ops.forEach((rawOp: unknown, i: number) => {
      const where = `ops[${i}]`;
      if (!isPlainObject(rawOp)) {
        issues.push(`${where} must be an object`);
        return;
      }
      for (const k of Object.keys(rawOp)) {
        if (!['op', 'path', 'value', 'text', 'evidence'].includes(k)) issues.push(`${where}: unknown field "${k}"`);
      }
      const kind = rawOp.op;
      if (typeof kind !== 'string' || !PROPOSAL_OP_KINDS.includes(kind as ProposalOpKind)) {
        issues.push(`${where}.op must be one of ${PROPOSAL_OP_KINDS.join(', ')}`);
        return;
      }
      const path = rawOp.path;
      if (typeof path !== 'string') {
        issues.push(`${where}.path is required`);
        return;
      }
      const parsed = parsePath(path);
      if (!parsed.ok) {
        issues.push(`${where}: ${parsed.message}`);
        return;
      }
      const top = parsed.segments[0]!.key;
      if (PROTECTED_TOP_LEVEL.has(top)) {
        issues.push(
          `${where}: "${top}" cannot be changed by a proposal (identity and schema fields have their own ` +
            'guarded commands; last_updated is stamped automatically)',
        );
        return;
      }
      const op: ProposalOp = { op: kind as ProposalOpKind, path, segments: parsed.segments };
      const needsValue = kind === 'set' || kind === 'add' || kind === 'remove';
      if (needsValue) {
        if (!('value' in rawOp)) {
          issues.push(`${where}: ${kind} needs a value`);
          return;
        }
        if (!isJsonValue(rawOp.value)) {
          issues.push(`${where}.value must be plain data (strings, numbers, booleans, null, lists, maps) with no reserved keys or control characters`);
          return;
        }
        if (jsonSize(rawOp.value) > MAX_VALUE_JSON_CHARS) {
          issues.push(`${where}.value is too large (cap ${MAX_VALUE_JSON_CHARS} characters as JSON)`);
          return;
        }
        op.value = rawOp.value;
      } else if ('value' in rawOp) {
        issues.push(`${where}: ${kind} takes no value`);
        return;
      }
      if (kind === 'append_note') {
        const text = rawOp.text;
        if (typeof text !== 'string' || text.trim() === '') {
          issues.push(`${where}: append_note needs text`);
          return;
        }
        if (text.length > MAX_TEXT_CHARS) {
          issues.push(`${where}.text is ${text.length} characters; the cap is ${MAX_TEXT_CHARS}`);
          return;
        }
        if (hasUnsafeChars(text)) {
          issues.push(`${where}.text contains tabs, control characters or direction-override characters`);
          return;
        }
        op.text = text.replace(/\r\n/g, '\n').replace(/\s+$/, '');
      } else if ('text' in rawOp) {
        issues.push(`${where}: only append_note takes text`);
        return;
      }
      if (rawOp.evidence !== undefined) {
        if (typeof rawOp.evidence !== 'string' || rawOp.evidence.length > MAX_EVIDENCE_CHARS || hasUnsafeChars(rawOp.evidence)) {
          issues.push(`${where}.evidence must be a string of at most ${MAX_EVIDENCE_CHARS} characters with no control characters`);
          return;
        }
        op.evidence = rawOp.evidence;
      }
      ops.push(op);
    });
  }

  if (issues.length > 0 || source === undefined || typeof summary !== 'string') {
    return { ok: false, issues: issues.length > 0 ? issues : ['the proposal is not valid'] };
  }
  return {
    ok: true,
    proposal: {
      summary: summary.trim(),
      source,
      ...(skillId !== undefined ? { skill_id: skillId } : {}),
      ops,
    },
  };
}
