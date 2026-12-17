/**
 * Apply a proposal to context.yaml text without disturbing the rest of it.
 *
 * Why splice instead of re-stringify: brand context files are hand-kept, with
 * comments, aligned trailing comments and flow lists. Parsing the whole file
 * and writing it back out (even with the comment-preserving Document API)
 * reformats hundreds of lines of a large brand's file, which buries the one
 * real change in a noisy diff and rewrites what people wrote. So each
 * operation is spliced into the original text at the source ranges the YAML
 * parser reports, and everything outside those ranges stays byte for byte.
 *
 * Why it is still safe: every operation is ALSO applied to the parsed data
 * model (plain objects), and after splicing, the new text is parsed again and
 * must equal that model exactly. If it does not (an odd layout this code does
 * not handle), the plan fails closed and nothing is written. The text edit is
 * the presentation; the model is the truth it is checked against.
 */

import {
  isMap,
  isScalar,
  isSeq,
  parse as parseYaml,
  parseDocument,
  stringify as stringifyYaml,
  visit,
  type Document,
  type Node as YamlNode,
  type Pair,
  type Scalar,
  type YAMLMap,
  type YAMLSeq,
} from 'yaml';
import type { PathSegment, Proposal, ProposalOp } from './proposal.js';

export type OpOutcome = 'changed' | 'noop' | 'error';

export interface OpResult {
  index: number;
  op: ProposalOp['op'];
  path: string;
  outcome: OpOutcome;
  message: string;
}

export type PlanResult =
  | {
      ok: true;
      /** New file text (line endings as in the original). Equal to the input when nothing changed. */
      content: string;
      changed: boolean;
      changed_count: number;
      results: OpResult[];
    }
  | {
      ok: false;
      reason: 'op_failed' | 'unreadable_yaml' | 'splice_mismatch';
      message: string;
      results: OpResult[];
    };

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return false;
  }
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  }
  const ao = a as Record<string, unknown>;
  const bo = b as Record<string, unknown>;
  const ak = Object.keys(ao);
  const bk = Object.keys(bo);
  return ak.length === bk.length && ak.every((k) => Object.prototype.hasOwnProperty.call(bo, k) && deepEqual(ao[k], bo[k]));
}

/** Same item for de-duplication: deep-equal, or the same string ignoring case and surrounding space. */
function sameItem(a: unknown, b: unknown): boolean {
  if (typeof a === 'string' && typeof b === 'string') {
    return a.trim().toLowerCase() === b.trim().toLowerCase();
  }
  return deepEqual(a, b);
}

function isObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function describePath(segs: PathSegment[], upto: number): string {
  return segs
    .slice(0, upto + 1)
    .map((s) => (s.select ? `${s.key}[${s.select.field}=${s.select.value}]` : s.key))
    .join('.');
}

/** Paragraph merge used by append_note on both layers: keep the trailing-newline run of the original. */
export function appendParagraph(old: string, text: string): string {
  const trail = /\n*$/.exec(old)?.[0] ?? '';
  return `${old.slice(0, old.length - trail.length)}\n${text}${trail}`;
}

// ---------------------------------------------------------------------------
// Layer 1: the data model
// ---------------------------------------------------------------------------

type ModelLoc =
  | { found: true; container: Record<string, unknown> | unknown[]; key: string | number; value: unknown }
  | { found: false; parent: unknown; missingAt: number; message?: string };

function resolveModel(root: unknown, segs: PathSegment[]): ModelLoc {
  let cur: unknown = root;
  let container: Record<string, unknown> | unknown[] | null = null;
  let key: string | number = '';
  for (let i = 0; i < segs.length; i += 1) {
    const seg = segs[i]!;
    if (!isObj(cur)) {
      return { found: false, parent: cur, missingAt: i, message: `${describePath(segs, i - 1)} is not a map` };
    }
    if (!Object.prototype.hasOwnProperty.call(cur, seg.key)) {
      if (seg.select) {
        return { found: false, parent: cur, missingAt: i, message: `${describePath(segs, i)}: there is no list at ${seg.key}` };
      }
      return { found: false, parent: cur, missingAt: i };
    }
    container = cur;
    key = seg.key;
    cur = cur[seg.key];
    if (seg.select) {
      if (!Array.isArray(cur)) {
        return { found: false, parent: cur, missingAt: i, message: `${describePath(segs, i)}: ${seg.key} is not a list` };
      }
      const sel = seg.select;
      const matches = cur
        .map((item, idx) => ({ item, idx }))
        .filter(({ item }) => isObj(item) && item[sel.field] !== undefined && String(item[sel.field]) === sel.value);
      if (matches.length === 0) {
        return {
          found: false,
          parent: cur,
          missingAt: i,
          message: `${describePath(segs, i)}: no item in ${seg.key} has ${sel.field} = ${sel.value}`,
        };
      }
      if (matches.length > 1) {
        return {
          found: false,
          parent: cur,
          missingAt: i,
          message: `${describePath(segs, i)}: ${matches.length} items in ${seg.key} have ${sel.field} = ${sel.value}; it must pick one`,
        };
      }
      container = cur;
      key = matches[0]!.idx;
      cur = matches[0]!.item;
    }
  }
  return { found: true, container: container!, key, value: cur };
}

function applyModelOp(root: Record<string, unknown>, op: ProposalOp): { outcome: OpOutcome; message: string } {
  const loc = resolveModel(root, op.segments);
  if (!loc.found && loc.message) return { outcome: 'error', message: loc.message };

  const setMissing = (value: unknown): { outcome: OpOutcome; message: string } => {
    if (loc.found) throw new Error('unreachable');
    if (!isObj(loc.parent)) return { outcome: 'error', message: `${describePath(op.segments, loc.missingAt - 1)} is not a map` };
    const rest = op.segments.slice(loc.missingAt);
    const dotted = rest.map((s) => s.key).join('.');
    if (rest.length > 1 && Object.prototype.hasOwnProperty.call(loc.parent, dotted)) {
      return { outcome: 'error', message: `${op.path}: the file has a key named "${dotted}" (with dots), which a dotted path cannot address` };
    }
    if (rest.some((s) => s.select)) {
      return { outcome: 'error', message: `${op.path}: cannot create a list item by selector; add it to the list instead` };
    }
    let target = loc.parent;
    for (const s of rest.slice(0, -1)) {
      const next: Record<string, unknown> = {};
      target[s.key] = next;
      target = next;
    }
    target[rest[rest.length - 1]!.key] = value;
    return { outcome: 'changed', message: 'added' };
  };

  switch (op.op) {
    case 'set': {
      if (!loc.found) return setMissing(structuredClone(op.value));
      if (deepEqual(loc.value, op.value)) return { outcome: 'noop', message: 'already has this value' };
      if (loc.value !== null && typeof loc.value === 'object') {
        return { outcome: 'error', message: `${op.path} is a list or map; set replaces single values (use add, remove or delete)` };
      }
      if (op.value !== null && typeof op.value === 'object') {
        return { outcome: 'error', message: `${op.path} holds a single value; set cannot turn it into a list or map` };
      }
      (loc.container as Record<string, unknown>)[loc.key as string] = op.value;
      return { outcome: 'changed', message: 'updated' };
    }
    case 'add': {
      if (!loc.found) return setMissing([structuredClone(op.value)]);
      if (!Array.isArray(loc.value)) return { outcome: 'error', message: `${op.path} is not a list` };
      if (loc.value.some((x) => sameItem(x, op.value))) return { outcome: 'noop', message: 'already in the list' };
      loc.value.push(structuredClone(op.value));
      return { outcome: 'changed', message: 'added to the list' };
    }
    case 'remove': {
      if (!loc.found) return { outcome: 'noop', message: 'the list does not exist' };
      if (!Array.isArray(loc.value)) return { outcome: 'error', message: `${op.path} is not a list` };
      const idx = loc.value.findIndex((x) => sameItem(x, op.value));
      if (idx === -1) return { outcome: 'noop', message: 'not in the list' };
      if (loc.value.length === 1) {
        return { outcome: 'error', message: `${op.path}: cannot remove the last item of a list` };
      }
      loc.value.splice(idx, 1);
      return { outcome: 'changed', message: 'removed from the list' };
    }
    case 'delete': {
      if (!loc.found) return { outcome: 'noop', message: 'already absent' };
      if (Array.isArray(loc.container)) {
        if (loc.container.length === 1) {
          return { outcome: 'error', message: `${op.path}: cannot delete the last item of a list` };
        }
        loc.container.splice(loc.key as number, 1);
      } else {
        if (Object.keys(loc.container).length === 1) {
          return { outcome: 'error', message: `${op.path}: cannot delete the only field of a map` };
        }
        delete loc.container[loc.key as string];
      }
      return { outcome: 'changed', message: 'deleted' };
    }
    case 'append_note': {
      const text = op.text!;
      if (!loc.found) return setMissing(text);
      if (typeof loc.value !== 'string') return { outcome: 'error', message: `${op.path} is not text` };
      if (`\n${loc.value}\n`.includes(`\n${text}\n`)) return { outcome: 'noop', message: 'the note is already there' };
      (loc.container as Record<string, unknown>)[loc.key as string] = appendParagraph(loc.value, text);
      return { outcome: 'changed', message: 'note appended' };
    }
  }
}

// ---------------------------------------------------------------------------
// Layer 2: the text splice
// ---------------------------------------------------------------------------

type NodeLoc =
  | {
      found: true;
      node: YamlNode;
      /** The map pair holding the node (when reached by key), else undefined. */
      pair?: Pair<YamlNode, YamlNode>;
      /** The collection holding the node. */
      parent: YAMLMap | YAMLSeq;
      /** Index in a seq parent. */
      index?: number;
      inFlow: boolean;
    }
  | { found: false; missingAt: number; parent: YamlNode | null; inFlow: boolean };

function keyText(pair: Pair): string | undefined {
  const k = pair.key as unknown;
  if (isScalar(k)) return String((k as Scalar).value);
  return undefined;
}

function resolveNode(doc: Document, segs: PathSegment[]): NodeLoc {
  let cur: YamlNode | null = doc.contents as YamlNode | null;
  let inFlow = false;
  let last: Omit<Extract<NodeLoc, { found: true }>, 'found'> | null = null;
  for (let i = 0; i < segs.length; i += 1) {
    const seg = segs[i]!;
    if (!isMap(cur)) return { found: false, missingAt: i, parent: cur, inFlow };
    const map = cur as YAMLMap;
    inFlow = inFlow || Boolean(map.flow);
    const pair = map.items.find((p) => keyText(p as Pair) === seg.key) as Pair<YamlNode, YamlNode> | undefined;
    if (!pair || pair.value === null || pair.value === undefined) {
      return { found: false, missingAt: i, parent: map, inFlow };
    }
    cur = pair.value;
    last = { node: cur, pair, parent: map, inFlow };
    if (seg.select) {
      if (!isSeq(cur)) return { found: false, missingAt: i, parent: cur, inFlow };
      const seq = cur as YAMLSeq;
      inFlow = inFlow || Boolean(seq.flow);
      const sel = seg.select;
      const idx = seq.items.findIndex((it) => {
        if (!isMap(it)) return false;
        const v = (it as YAMLMap).get(sel.field, true) as unknown;
        return isScalar(v) && String((v as Scalar).value) === sel.value;
      });
      if (idx === -1) return { found: false, missingAt: i, parent: seq, inFlow };
      cur = seq.items[idx] as YamlNode;
      last = { node: cur, parent: seq, index: idx, inFlow };
    }
  }
  if (!last) return { found: false, missingAt: 0, parent: cur, inFlow };
  return { found: true, ...last };
}

class SpliceError extends Error {}

function rangeOf(node: YamlNode): [number, number, number] {
  const r = (node as { range?: [number, number, number] | null }).range;
  if (!r) throw new SpliceError('this part of the file has no source position');
  return r;
}

function lineStart(src: string, pos: number): number {
  return src.lastIndexOf('\n', pos - 1) + 1;
}

/** Position just after the line that holds pos-1 (i.e. where the next line starts). */
function afterLine(src: string, end: number): number {
  if (end > 0 && src[end - 1] === '\n') return end;
  const nl = src.indexOf('\n', end);
  return nl === -1 ? src.length : nl + 1;
}

function indentLines(text: string, col: number): string {
  const pad = ' '.repeat(col);
  return text
    .split('\n')
    .map((l) => (l.length === 0 ? l : pad + l))
    .join('\n');
}

function ensureTrailingNewline(text: string): string {
  return text.endsWith('\n') ? text : `${text}\n`;
}

function insertAt(src: string, pos: number, text: string): string {
  const needsNl = pos === src.length && src.length > 0 && !src.endsWith('\n');
  return src.slice(0, pos) + (needsNl ? '\n' : '') + text + src.slice(pos);
}

const PLAIN_SAFE = /^[A-Za-z_][A-Za-z0-9 _.\-/]*$/;
const PLAIN_RESERVED = /^(true|false|yes|no|on|off|null|y|n|~)$/i;

/** One scalar rendered for use inside a flow collection or a single-line value. */
function renderInlineScalar(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (typeof value === 'string') {
    if (/[\n\r]/.test(value)) throw new SpliceError('a multi-line value cannot be written on one line');
    // An unquoted ISO date reads back as text under the YAML 1.2 core schema, and it is how these files write dates.
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
    if (PLAIN_SAFE.test(value) && !PLAIN_RESERVED.test(value) && !/\s$/.test(value) && !/ #/.test(value)) {
      return value;
    }
    return JSON.stringify(value);
  }
  throw new SpliceError('a list or map cannot be written inside a [ ] or { } collection here');
}

function renderBlock(value: unknown): string {
  return ensureTrailingNewline(stringifyYaml(value, { lineWidth: 0 }));
}

function renderLiteralBlockBody(text: string, col: number): string {
  return text
    .split('\n')
    .map((l) => (l.length === 0 ? '' : ' '.repeat(col) + l))
    .join('\n');
}

/** True when a block header (`|2-`, `>-1`, ...) sets an explicit indent; a digit in a trailing comment does not count. */
function hasExplicitIndent(header: string): boolean {
  return /[|>][+-]?\d/.test(header.split('#')[0] ?? '');
}

/** Column of a node's first character within its line. */
function columnOf(src: string, pos: number): number {
  return pos - lineStart(src, pos);
}

/** True when the pair's key sits right after a `- ` on its line (the first key of a list-item map). */
function isFirstKeyOfSeqItem(src: string, keyPos: number): boolean {
  const ls = lineStart(src, keyPos);
  return /^\s*-\s/.test(src.slice(ls, keyPos));
}

/** Insert `key: value` (or a nested chain of keys) at the end of an existing block or flow map. */
function insertIntoMap(src: string, map: YAMLMap, keys: string[], value: unknown): string {
  let nested: unknown = value;
  for (let i = keys.length - 1; i >= 1; i -= 1) nested = { [keys[i]!]: nested };
  const key = keys[0]!;
  if (map.flow) {
    const r = rangeOf(map as unknown as YamlNode);
    const close = r[1] - 1;
    if (src[close] !== '}') throw new SpliceError('could not find the end of a { } map');
    const inner = `${renderInlineScalar(key)}: ${renderInlineScalar(nested)}`;
    const sep = map.items.length > 0 ? ', ' : '';
    return src.slice(0, close) + sep + inner + src.slice(close);
  }
  if (map.items.length === 0) throw new SpliceError('cannot add to an empty map here');
  const firstKey = (map.items[0] as Pair).key as YamlNode;
  const col = columnOf(src, rangeOf(firstKey)[0]);
  const lastPair = map.items[map.items.length - 1] as Pair<YamlNode, YamlNode>;
  const lastNode = (lastPair.value ?? lastPair.key) as YamlNode;
  const pos = afterLine(src, rangeOf(lastNode)[2]);
  let body: string;
  if (typeof nested === 'string' && nested.includes('\n')) {
    body = `${key}: |-\n${renderLiteralBlockBody(nested, 2)}\n`;
  } else {
    body = renderBlock({ [key]: nested });
  }
  return insertAt(src, pos, indentLines(body, col));
}

function spliceOp(src: string, op: ProposalOp): string {
  const doc = parseDocument(src, { keepSourceTokens: false });
  if (doc.errors.length > 0) throw new SpliceError(`the file does not parse: ${doc.errors[0]!.message}`);
  // An alias (*name) shares one value with its anchor (&name), so an edit anywhere inside an anchored value also
  // changes every alias, and the model check cannot see it (the parsed model shares the object too). Refuse the
  // whole file rather than reason about which paths are safe.
  let usesAlias = false;
  visit(doc, { Alias: () => { usesAlias = true; return visit.BREAK; } });
  if (usesAlias) {
    throw new SpliceError('the file reuses values with YAML anchors and aliases (& and *); an edit could change more than one place, so edit it by hand');
  }
  const loc = resolveNode(doc, op.segments);
  if (loc.found && (loc.node as { anchor?: string }).anchor) {
    throw new SpliceError(`${op.path} carries a YAML anchor (&) that other places reuse; edit it by hand so every use is visible`);
  }

  const insertMissing = (value: unknown): string => {
    if (loc.found) throw new Error('unreachable');
    if (!isMap(loc.parent)) throw new SpliceError(`${describePath(op.segments, loc.missingAt - 1)} is not a map in the file`);
    const keys = op.segments.slice(loc.missingAt).map((s) => s.key);
    return insertIntoMap(src, loc.parent as YAMLMap, keys, value);
  };

  switch (op.op) {
    case 'set': {
      if (!loc.found) return insertMissing(op.value);
      if (!isScalar(loc.node)) throw new SpliceError(`${op.path} is not a single value in the file`);
      const sc = loc.node as Scalar;
      const [start, valueEnd] = rangeOf(loc.node);
      if (sc.type === 'BLOCK_LITERAL' || sc.type === 'BLOCK_FOLDED') {
        if (typeof op.value !== 'string') throw new SpliceError(`${op.path} is a text block; set it to text`);
        // Replace the body, keep a literal header.
        const header = src.slice(start, afterLine(src, start));
        if (hasExplicitIndent(header)) throw new SpliceError(`${op.path} uses an explicit block indent this command does not edit`);
        const bodyStart = afterLine(src, start);
        const bodyCol = blockBodyColumn(src, bodyStart, valueEnd, loc.pair ? columnOf(src, rangeOf(loc.pair.key as YamlNode)[0]) + 2 : 2);
        const newBody = `${renderLiteralBlockBody(op.value, bodyCol)}\n`;
        return `${src.slice(0, start)}|-\n${newBody}${src.slice(valueEnd)}`;
      }
      let rendered = renderInlineScalar(op.value);
      // Keep the quoting style the file already used for this value.
      if (typeof op.value === 'string' && !/[\n\r]/.test(op.value)) {
        if (sc.type === 'QUOTE_SINGLE') rendered = `'${op.value.replace(/'/g, "''")}'`;
        else if (sc.type === 'QUOTE_DOUBLE') rendered = JSON.stringify(op.value);
      }
      return src.slice(0, start) + rendered + src.slice(valueEnd);
    }
    case 'add': {
      if (!loc.found) return insertMissing([op.value]);
      if (!isSeq(loc.node)) throw new SpliceError(`${op.path} is not a list in the file`);
      const seq = loc.node as YAMLSeq;
      const r = rangeOf(loc.node);
      if (seq.flow || seq.items.length === 0) {
        const parts = seq.items.map((it) => src.slice(rangeOf(it as YamlNode)[0], rangeOf(it as YamlNode)[1]));
        parts.push(renderInlineScalar(op.value));
        return `${src.slice(0, r[0])}[${parts.join(', ')}]${src.slice(r[1])}`;
      }
      const first = seq.items[0] as YamlNode;
      const dashCol = seqDashColumn(src, rangeOf(first)[0]);
      const last = seq.items[seq.items.length - 1] as YamlNode;
      const pos = afterLine(src, rangeOf(last)[2]);
      return insertAt(src, pos, indentLines(renderBlock([op.value]), dashCol));
    }
    case 'remove':
    case 'delete': {
      let target: { seq?: YAMLSeq; index?: number; pair?: Pair<YamlNode, YamlNode>; map?: YAMLMap };
      if (op.op === 'remove') {
        if (!loc.found) return src;
        if (!isSeq(loc.node)) throw new SpliceError(`${op.path} is not a list in the file`);
        const seq = loc.node as YAMLSeq;
        const idx = seq.items.findIndex((it) => sameItem((it as YamlNode).toJSON(), op.value));
        if (idx === -1) return src;
        target = { seq, index: idx };
      } else {
        if (!loc.found) return src;
        if (loc.index !== undefined) target = { seq: loc.parent as YAMLSeq, index: loc.index };
        else target = { pair: loc.pair, map: loc.parent as YAMLMap };
      }
      if (target.seq) {
        const seq = target.seq;
        const idx = target.index!;
        if (seq.flow) {
          const r = rangeOf(seq as unknown as YamlNode);
          const parts = seq.items
            .filter((_, i) => i !== idx)
            .map((it) => src.slice(rangeOf(it as YamlNode)[0], rangeOf(it as YamlNode)[1]));
          return `${src.slice(0, r[0])}[${parts.join(', ')}]${src.slice(r[1])}`;
        }
        const item = seq.items[idx] as YamlNode;
        const ir = rangeOf(item);
        const start = lineStart(src, ir[0]);
        if (!/^\s*-/.test(src.slice(start, ir[0]))) throw new SpliceError(`${op.path}: unexpected list layout`);
        const end = afterLine(src, ir[2]);
        return src.slice(0, start) + src.slice(end);
      }
      const map = target.map!;
      const pair = target.pair!;
      if (map.flow) throw new SpliceError(`${op.path} is inside a { } map; deleting a field there is not supported`);
      const kr = rangeOf(pair.key as YamlNode);
      if (isFirstKeyOfSeqItem(src, kr[0])) {
        throw new SpliceError(`${op.path} is the first field of a list item; delete the whole item instead`);
      }
      const start = lineStart(src, kr[0]);
      const end = afterLine(src, rangeOf((pair.value ?? pair.key) as YamlNode)[2]);
      return src.slice(0, start) + src.slice(end);
    }
    case 'append_note': {
      const text = op.text!;
      if (!loc.found) return insertMissing(text);
      if (!isScalar(loc.node)) throw new SpliceError(`${op.path} is not text in the file`);
      const sc = loc.node as Scalar;
      const [start, valueEnd] = rangeOf(loc.node);
      if (sc.type === 'BLOCK_FOLDED') {
        // A folded block joins single line breaks into spaces, so the note goes in as its own
        // paragraph: a blank line, then each note line separated by a blank line (which folding
        // turns back into one line break). That parses to appendParagraph(old, text); the
        // round-trip check in planProposal refuses anything that does not.
        const header = src.slice(start, afterLine(src, start));
        if (hasExplicitIndent(header)) throw new SpliceError(`${op.path} uses an explicit block indent this command does not edit`);
        if (text.split('\n').some((l) => /^\s/.test(l))) {
          throw new SpliceError(`${op.path} is a folded (>) block; a note line that starts with a space cannot be added to it, use set`);
        }
        const bodyStart = afterLine(src, start);
        const body = src.slice(bodyStart, valueEnd);
        const lastContent = body.search(/\S\s*$/);
        if (lastContent === -1) throw new SpliceError(`${op.path} is an empty block`);
        const keyCol = loc.pair ? columnOf(src, rangeOf(loc.pair.key as YamlNode)[0]) : 0;
        const col = blockBodyColumn(src, bodyStart, valueEnd, keyCol + 2);
        const pos = afterLine(src, bodyStart + lastContent + 1);
        // Folding turns a run of k+1 line breaks into k, so each run of k breaks in the
        // note is written as k+1.
        const folded = text
          .split('\n')
          .map((l) => (l.length === 0 ? '' : ' '.repeat(col) + l))
          .join('\n')
          .replace(/\n+/g, (run) => `${run}\n`);
        return insertAt(src, pos, `\n${folded}\n`);
      }
      if (sc.type === 'BLOCK_LITERAL') {
        const header = src.slice(start, afterLine(src, start));
        if (hasExplicitIndent(header)) throw new SpliceError(`${op.path} uses an explicit block indent this command does not edit`);
        const bodyStart = afterLine(src, start);
        const body = src.slice(bodyStart, valueEnd);
        const lastContent = body.search(/\S\s*$/);
        if (lastContent === -1) throw new SpliceError(`${op.path} is an empty block`);
        const keyCol = loc.pair ? columnOf(src, rangeOf(loc.pair.key as YamlNode)[0]) : 0;
        const col = blockBodyColumn(src, bodyStart, valueEnd, keyCol + 2);
        const pos = afterLine(src, bodyStart + lastContent + 1);
        return insertAt(src, pos, `${renderLiteralBlockBody(text, col)}\n`);
      }
      // Single-line text: turn it into a | block holding the old line, then the note.
      if (loc.inFlow) throw new SpliceError(`${op.path} is inside a { } or [ ] collection; use set to replace it`);
      if (!loc.pair) throw new SpliceError(`${op.path}: unexpected layout`);
      const restOfLine = src.slice(valueEnd, afterLine(src, valueEnd)).trim();
      if (restOfLine !== '') throw new SpliceError(`${op.path} has a comment on its line; edit it by hand or use set`);
      const keyCol = columnOf(src, rangeOf(loc.pair.key as YamlNode)[0]);
      const merged = `${String(sc.value)}\n${text}`;
      return `${src.slice(0, start)}|-\n${renderLiteralBlockBody(merged, keyCol + 2)}${src.slice(valueEnd)}`;
    }
  }
}

function seqDashColumn(src: string, itemStart: number): number {
  const ls = lineStart(src, itemStart);
  const dash = src.lastIndexOf('-', itemStart - 1);
  if (dash < ls) throw new SpliceError('unexpected list layout');
  return dash - ls;
}

function blockBodyColumn(src: string, bodyStart: number, valueEnd: number, fallback: number): number {
  const body = src.slice(bodyStart, valueEnd);
  for (const line of body.split('\n')) {
    if (line.trim() !== '') return line.length - line.trimStart().length;
  }
  return fallback;
}

// ---------------------------------------------------------------------------
// Plan
// ---------------------------------------------------------------------------

/**
 * Apply every op (in order) to the model and to the text, then prove the new
 * text parses to the new model. `stampDate` (YYYY-MM-DD) updates an existing
 * top-level `last_updated` when anything changed.
 */
export interface PlanOptions {
  /**
   * Top-level keys a proposal may CREATE. A key the file already has can always be edited;
   * a new one must be a key the context schema knows, because the schema drops unknown
   * top-level keys when it reads the file (so a made-up key would be written and ignored).
   */
  knownTopLevel?: ReadonlySet<string>;
}

export function planProposal(
  original: string,
  proposal: Proposal,
  stampDate?: string,
  options: PlanOptions = {},
): PlanResult {
  const crlf = original.includes('\r\n');
  let src = crlf ? original.replace(/\r\n/g, '\n') : original;

  let model: unknown;
  try {
    model = parseYaml(src);
  } catch (err) {
    return { ok: false, reason: 'unreadable_yaml', message: `context.yaml does not parse: ${(err as Error).message}`, results: [] };
  }
  if (!isObj(model)) {
    return { ok: false, reason: 'unreadable_yaml', message: 'context.yaml is not a map at the top level', results: [] };
  }

  const results: OpResult[] = [];
  let failed = false;
  proposal.ops.forEach((op, index) => {
    if (failed) {
      results.push({ index, op: op.op, path: op.path, outcome: 'error', message: 'not tried: an earlier change failed' });
      return;
    }
    const top = op.segments[0]!.key;
    if (
      options.knownTopLevel &&
      !Object.prototype.hasOwnProperty.call(model, top) &&
      !options.knownTopLevel.has(top) &&
      (op.op === 'set' || op.op === 'add' || op.op === 'append_note')
    ) {
      failed = true;
      results.push({
        index,
        op: op.op,
        path: op.path,
        outcome: 'error',
        message: `"${top}" is not a brand context field this version knows, so it would be ignored; put the fact under an existing field`,
      });
      return;
    }
    const m = applyModelOp(model as Record<string, unknown>, op);
    if (m.outcome === 'error') {
      failed = true;
      results.push({ index, op: op.op, path: op.path, outcome: 'error', message: m.message });
      return;
    }
    if (m.outcome === 'changed') {
      try {
        src = spliceOp(src, op);
      } catch (err) {
        failed = true;
        const message = err instanceof SpliceError ? err.message : `could not edit the file: ${(err as Error).message}`;
        results.push({ index, op: op.op, path: op.path, outcome: 'error', message });
        return;
      }
    }
    results.push({ index, op: op.op, path: op.path, outcome: m.outcome, message: m.message });
  });

  if (failed) {
    return { ok: false, reason: 'op_failed', message: 'One or more changes could not be applied; nothing was written.', results };
  }

  const changedCount = results.filter((r) => r.outcome === 'changed').length;
  if (changedCount > 0 && stampDate && Object.prototype.hasOwnProperty.call(model, 'last_updated')) {
    const stamp: ProposalOp = {
      op: 'set',
      path: 'last_updated',
      segments: [{ key: 'last_updated' }],
      value: stampDate,
    };
    const current = (model as Record<string, unknown>).last_updated;
    if (current !== stampDate) {
      // The parser may read an unquoted date as text; keep whatever type the file used.
      (model as Record<string, unknown>).last_updated = stampDate;
      try {
        src = spliceOp(src, stamp);
      } catch {
        // A last_updated the splicer cannot edit is not worth failing the proposal over.
        (model as Record<string, unknown>).last_updated = current;
      }
    }
  }

  let reparsed: unknown;
  try {
    reparsed = parseYaml(src);
  } catch (err) {
    return {
      ok: false,
      reason: 'splice_mismatch',
      message: `The edited file would not parse (${(err as Error).message}); nothing was written.`,
      results,
    };
  }
  if (!deepEqual(reparsed, model)) {
    return {
      ok: false,
      reason: 'splice_mismatch',
      message:
        'The edit could not be made without changing other parts of the file (an unusual layout here). ' +
        'Nothing was written. Make this change by hand or simplify the path.',
      results,
    };
  }

  const content = crlf ? src.replace(/\n/g, '\r\n') : src;
  return { ok: true, content, changed: content !== original, changed_count: changedCount, results };
}
