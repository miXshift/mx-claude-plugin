/**
 * A small line diff for the proposal preview. Proposals touch a few places in
 * a long file, so the common prefix and suffix are trimmed first and only the
 * middle runs through an LCS table; that keeps a 2,000-line brand file cheap.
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

const MAX_MIDDLE_CELLS = 4_000_000;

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

  if (am.length * bm.length > MAX_MIDDLE_CELLS) {
    // Too big to align line by line: show it as one replaced block.
    am.forEach((t, i) => edits.push({ kind: '-', text: t, oldLine: pre + i + 1, newLine: pre + 1 }));
    bm.forEach((t, i) => edits.push({ kind: '+', text: t, oldLine: pre + am.length + 1, newLine: pre + i + 1 }));
  } else {
    const n = am.length;
    const m = bm.length;
    const lcs: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i -= 1) {
      for (let j = m - 1; j >= 0; j -= 1) {
        lcs[i]![j] = am[i] === bm[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && am[i] === bm[j]) {
        edits.push({ kind: ' ', text: am[i]!, oldLine: pre + i + 1, newLine: pre + j + 1 });
        i += 1;
        j += 1;
      } else if (i < n && (j >= m || lcs[i + 1]![j]! >= lcs[i]![j + 1]!)) {
        // Removals print before additions at the same spot.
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
