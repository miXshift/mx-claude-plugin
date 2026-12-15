/**
 * A small line diff for the proposal preview. Proposals touch a few places in
 * a long file: the common prefix and suffix are trimmed, and the middle runs
 * through a Myers diff, whose cost follows the number of changed lines.
 */

export interface DiffHunk {
  /** 1-based first line of the hunk in the old text. */
  old_start: number;
  /** 1-based first line of the hunk in the new text. */
  new_start: number;
  lines: string[];
}

export interface LineDiff {
  hunks: DiffHunk[];
  removed: number;
  added: number;
}

type Edit = { kind: ' ' | '-' | '+'; text: string; oldLine: number; newLine: number };

/** Edit-distance budget for the Myers diff. Proposals change a handful of lines; past this, show one block. */
const MAX_EDIT_DISTANCE = 4_000;

/**
 * Myers O(ND) diff: returns the edit script (' ' keep, '-' remove, '+' add), removals before
 * additions at the same spot, or null when the edit distance exceeds the budget. Cost grows
 * with the number of changed lines, not the file length, so a stamp near the top and an edit
 * near the bottom of a long file stay cheap and readable.
 */
function myers(a: string[], b: string[]): Array<' ' | '-' | '+'> | null {
  const n = a.length;
  const m = b.length;
  const max = Math.min(n + m, MAX_EDIT_DISTANCE);
  const offset = max + 1;
  let v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  for (let d = 0; d <= max; d += 1) {
    trace.push(v.slice());
    const next = v.slice();
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      // Prefer a removal (move right in a) when both paths reach the same diagonal.
      if (k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!)) x = v[offset + k + 1]!;
      else x = v[offset + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x += 1;
        y += 1;
      }
      next[offset + k] = x;
      if (x >= n && y >= m) {
        trace.push(next);
        return backtrack(trace, a.length, b.length, offset);
      }
    }
    v = next;
  }
  return null;
}

function backtrack(trace: Int32Array[], n: number, m: number, offset: number): Array<' ' | '-' | '+'> {
  const script: Array<' ' | '-' | '+'> = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 2; d >= 0; d -= 1) {
    const v = trace[d]!;
    const k = x - y;
    let prevK: number;
    if (k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!)) prevK = k + 1;
    else prevK = k - 1;
    const prevX = d === 0 ? 0 : v[offset + prevK]!;
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      script.push(' ');
      x -= 1;
      y -= 1;
    }
    if (d > 0) {
      if (x === prevX) {
        script.push('+');
        y -= 1;
      } else {
        script.push('-');
        x -= 1;
      }
    }
  }
  while (x > 0 && y > 0) {
    script.push(' ');
    x -= 1;
    y -= 1;
  }
  return script.reverse();
}

export function lineDiff(oldText: string, newText: string, context = 2): LineDiff {
  const a = oldText.replace(/\r\n/g, '\n').split('\n');
  const b = newText.replace(/\r\n/g, '\n').split('\n');
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre += 1;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf += 1;
  const am = a.slice(pre, a.length - suf);
  const bm = b.slice(pre, b.length - suf);

  const edits: Edit[] = [];
  for (let i = 0; i < pre; i += 1) edits.push({ kind: ' ', text: a[i]!, oldLine: i + 1, newLine: i + 1 });

  const script = myers(am, bm);
  if (script === null) {
    // Too different to align within the edit budget: show it as one replaced block.
    am.forEach((t, i) => edits.push({ kind: '-', text: t, oldLine: pre + i + 1, newLine: pre + 1 }));
    bm.forEach((t, i) => edits.push({ kind: '+', text: t, oldLine: pre + am.length + 1, newLine: pre + i + 1 }));
  } else {
    let i = 0;
    let j = 0;
    for (const k of script) {
      if (k === ' ') {
        edits.push({ kind: ' ', text: am[i]!, oldLine: pre + i + 1, newLine: pre + j + 1 });
        i += 1;
        j += 1;
      } else if (k === '-') {
        edits.push({ kind: '-', text: am[i]!, oldLine: pre + i + 1, newLine: pre + j + 1 });
        i += 1;
      } else {
        edits.push({ kind: '+', text: bm[j]!, oldLine: pre + i + 1, newLine: pre + j + 1 });
        j += 1;
      }
    }
  }
  const oldTail = a.length - suf;
  const newTail = b.length - suf;
  for (let k = 0; k < suf; k += 1) {
    edits.push({ kind: ' ', text: a[oldTail + k]!, oldLine: oldTail + k + 1, newLine: newTail + k + 1 });
  }

  const hunks: DiffHunk[] = [];
  let removed = 0;
  let added = 0;
  let k = 0;
  while (k < edits.length) {
    if (edits[k]!.kind === ' ') {
      k += 1;
      continue;
    }
    const start = Math.max(0, k - context);
    let end = k;
    // Extend while the next change is within 2*context unchanged lines.
    for (;;) {
      while (end < edits.length && edits[end]!.kind !== ' ') end += 1;
      let gap = end;
      while (gap < edits.length && edits[gap]!.kind === ' ' && gap - end < context * 2 + 1) gap += 1;
      if (gap < edits.length && edits[gap]!.kind !== ' ') {
        end = gap;
        continue;
      }
      break;
    }
    const stop = Math.min(edits.length, end + context);
    const slice = edits.slice(start, stop);
    hunks.push({
      old_start: slice[0]!.oldLine,
      new_start: slice[0]!.newLine,
      lines: slice.map((e) => `${e.kind} ${e.text}`),
    });
    for (const e of slice) {
      if (e.kind === '-') removed += 1;
      if (e.kind === '+') added += 1;
    }
    k = stop;
  }
  return { hunks, removed, added };
}

/** Render hunks for a terminal or chat preview. */
export function renderDiff(diff: LineDiff): string[] {
  const out: string[] = [];
  for (const h of diff.hunks) {
    out.push(`@@ line ${h.old_start} @@`);
    out.push(...h.lines);
  }
  return out;
}
