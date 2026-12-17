import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { planProposal, appendParagraph } from './apply.js';
import { parseProposal, type Proposal } from './proposal.js';
import { lineDiff } from './diff.js';

const FIXTURE = `schema_version: 1
brand_slug: demo-brand
brand_name: Demo Brand
last_updated: 2026-12-01
# Hand-kept notes live in comments like this one.
management:
  acos_target_pct: 22  # agreed with the client in March
  primary_metric: ACOS
structural_events:
  - id: plan-next-year
    type: portfolio_decision
    tags:
      - next-year
      - pricing
    interpretation: |
      Plan inputs changed in spring.
        Indented detail line.
      Ad spend: still flat.
  - id: launch-widget
    type: launch
    interpretation: Widgets launch in spring.
pacing:
  order: [bids, placements, budgets]
  flag_threshold_pct: 2  # paces tight
negation:
  competitor_brands:
    - Rival One           # 38 clicks
    - Rival Two           # 20 clicks
item_lifecycle:
  B0TEST0001: {state: planned_replacement, note: "OPEN: packaging change pending"}
  B0TEST0002: {state: seasonal, note: "Seasonal only"}
open_gaps:
  - id: gap-one
    note: |
      First gap.
  - id: gap-two
    note: |
      Second gap.
`;

function proposal(ops: unknown[], extra: Record<string, unknown> = {}): Proposal {
  const r = parseProposal({ summary: 'test change', source: { kind: 'session' }, ops, ...extra });
  if (!r.ok) throw new Error(r.issues.join('; '));
  return r.proposal;
}

function plan(ops: unknown[], src = FIXTURE, stamp?: string) {
  return planProposal(src, proposal(ops), stamp);
}

function changedLines(a: string, b: string): string[] {
  return lineDiff(a, b, 0).hunks.flatMap((h) => h.lines);
}

describe('planProposal: splices without disturbing the rest of the file', () => {
  it('appends a sourced note to a | block and keeps every other byte', () => {
    const r = plan([
      { op: 'append_note', path: 'structural_events[id=plan-next-year].interpretation', text: 'MEETING NOTE (source x): supplier confirmed.' },
    ]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(changedLines(FIXTURE, r.content)).toEqual(['+       MEETING NOTE (source x): supplier confirmed.']);
    const doc = parseYaml(r.content);
    expect(doc.structural_events[0].interpretation).toBe(
      'Plan inputs changed in spring.\n  Indented detail line.\nAd spend: still flat.\nMEETING NOTE (source x): supplier confirmed.\n',
    );
    expect(r.content).toContain('acos_target_pct: 22  # agreed with the client in March');
  });

  it('turns a single-line note into a | block when appending', () => {
    const r = plan([{ op: 'append_note', path: 'structural_events[id=launch-widget].interpretation', text: 'The date could move.' }]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(parseYaml(r.content).structural_events[1].interpretation).toBe('Widgets launch in spring.\nThe date could move.');
  });

  it('adds to a block list, keeping aligned trailing comments', () => {
    const r = plan([{ op: 'add', path: 'negation.competitor_brands', value: 'Rival Three' }]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(changedLines(FIXTURE, r.content)).toEqual(['+     - Rival Three']);
    expect(r.content).toContain('    - Rival One           # 38 clicks');
  });

  it('treats a same-string add (any case) as a no-op', () => {
    const r = plan([{ op: 'add', path: 'negation.competitor_brands', value: 'rival one' }]);
    expect(r.ok && !r.changed).toBe(true);
    if (r.ok) expect(r.results[0]!.outcome).toBe('noop');
  });

  it('adds to a flow list on one line', () => {
    const r = plan([{ op: 'add', path: 'pacing.order', value: 'dayparting' }]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(changedLines(FIXTURE, r.content)).toEqual(['-   order: [bids, placements, budgets]', '+   order: [bids, placements, budgets, dayparting]']);
  });

  it('sets a value inside a { } map', () => {
    const r = plan([{ op: 'set', path: 'item_lifecycle.B0TEST0001.note', value: 'Packaging change confirmed.' }]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(parseYaml(r.content).item_lifecycle.B0TEST0001).toEqual({
      state: 'planned_replacement',
      note: 'Packaging change confirmed.',
    });
    expect(r.content).toContain('B0TEST0002: {state: seasonal, note: "Seasonal only"}');
  });

  it('sets a scalar and keeps its trailing comment', () => {
    const r = plan([{ op: 'set', path: 'pacing.flag_threshold_pct', value: 3 }]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(changedLines(FIXTURE, r.content)).toEqual(['-   flag_threshold_pct: 2  # paces tight', '+   flag_threshold_pct: 3  # paces tight']);
  });

  it('adds a new map item to a list of maps (a new open gap)', () => {
    const r = plan([
      { op: 'add', path: 'open_gaps', value: { id: 'widget-stock', note: 'How long does the current widget stay in stock?' } },
    ]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const doc = parseYaml(r.content);
    expect(doc.open_gaps).toHaveLength(3);
    expect(doc.open_gaps[2]).toEqual({ id: 'widget-stock', note: 'How long does the current widget stay in stock?' });
  });

  it('deletes a list item by selector (closing a gap)', () => {
    const r = plan([{ op: 'delete', path: 'open_gaps[id=gap-one]' }]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const doc = parseYaml(r.content);
    expect(doc.open_gaps.map((g: { id: string }) => g.id)).toEqual(['gap-two']);
  });

  it('creates a missing key, with nesting, at the end of its map', () => {
    const r = plan([{ op: 'set', path: 'management.channel_mix.amazon_share_pct', value: 50 }]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(parseYaml(r.content).management.channel_mix).toEqual({ amazon_share_pct: 50 });
  });

  it('adds to a list that does not exist yet', () => {
    const r = plan([{ op: 'add', path: 'negation.protected_terms', value: 'acme' }]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(parseYaml(r.content).negation.protected_terms).toEqual(['acme']);
  });

  it('removes a list item', () => {
    const r = plan([{ op: 'remove', path: 'structural_events[id=plan-next-year].tags', value: 'pricing' }]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(parseYaml(r.content).structural_events[0].tags).toEqual(['next-year']);
  });

  it('stamps an existing last_updated when something changed, and not otherwise', () => {
    const changed = plan([{ op: 'add', path: 'negation.competitor_brands', value: 'Rival Four' }], FIXTURE, '2026-12-15');
    expect(changed.ok && changed.content.includes('last_updated: 2026-12-15')).toBe(true);
    const noop = plan([{ op: 'add', path: 'negation.competitor_brands', value: 'Rival Two' }], FIXTURE, '2026-12-15');
    expect(noop.ok && noop.content === FIXTURE).toBe(true);
  });

  it('keeps CRLF line endings', () => {
    const crlf = FIXTURE.replace(/\n/g, '\r\n');
    const r = plan([{ op: 'add', path: 'negation.competitor_brands', value: 'Rival Three' }], crlf);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.content.includes('\r\n')).toBe(true);
    expect(/[^\r]\n/.test(r.content)).toBe(false);
  });

  it('applies several changes in order', () => {
    const r = plan([
      { op: 'add', path: 'negation.competitor_brands', value: 'Rival Three' },
      { op: 'add', path: 'negation.competitor_brands', value: 'Rival Four' },
      { op: 'set', path: 'item_lifecycle.B0TEST0002.note', value: 'Seasonal, returning' },
      { op: 'append_note', path: 'open_gaps[id=gap-two].note', text: 'Asked again later.' },
    ]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.changed_count).toBe(4);
    const doc = parseYaml(r.content);
    expect(doc.negation.competitor_brands).toEqual(['Rival One', 'Rival Two', 'Rival Three', 'Rival Four']);
    expect(doc.open_gaps[1].note).toBe('Second gap.\nAsked again later.\n');
  });
});

describe('planProposal: fails closed', () => {
  it('refuses set on a list', () => {
    const r = plan([{ op: 'set', path: 'negation.competitor_brands', value: 'x' }]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe('op_failed');
  });

  it('refuses a selector that matches nothing', () => {
    const r = plan([{ op: 'append_note', path: 'structural_events[id=nope].interpretation', text: 'x' }]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.results[0]!.message).toMatch(/no item/);
  });

  it('refuses deleting the first field of a list item', () => {
    const r = plan([{ op: 'delete', path: 'open_gaps[id=gap-one].id' }]);
    expect(r.ok).toBe(false);
  });

  it('marks later changes as not tried after a failure, and writes nothing', () => {
    const r = plan([
      { op: 'set', path: 'negation.competitor_brands', value: 'x' },
      { op: 'add', path: 'negation.competitor_brands', value: 'Rival Three' },
    ]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.results[1]!.message).toMatch(/not tried/);
  });

  it('refuses an unreadable file', () => {
    const r = planProposal('a: [unclosed', proposal([{ op: 'set', path: 'a', value: 1 }]));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe('unreadable_yaml');
  });

  it('appends a note to a folded (>-) block as a new paragraph', () => {
    const src = 'a: 1\nnotes: >-\n  folded text\n  here\nb: 2\n';
    const r = planProposal(src, proposal([{ op: 'append_note', path: 'notes', text: 'Dec 16: more.' }]));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.content).toBe('a: 1\nnotes: >-\n  folded text\n  here\n\n  Dec 16: more.\nb: 2\n');
    expect((parseYaml(r.content) as { notes: string }).notes).toBe('folded text here\nDec 16: more.');
  });

  it('appends to a folded (>) block in a list item, keeping the clip newline', () => {
    const src = 'items:\n  - id: x\n    note: >\n      old line one\n      old line two\n  - id: y\n';
    const r = planProposal(src, proposal([{ op: 'append_note', path: 'items[id=x].note', text: 'new one\nnew two' }]));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const items = (parseYaml(r.content) as { items: { id: string; note?: string }[] }).items;
    expect(items[0]!.note).toBe('old line one old line two\nnew one\nnew two\n');
    expect(items[1]!.id).toBe('y');
  });

  it('keeps a blank line inside a multi-line note on a folded block', () => {
    const src = 'notes: >\n  a\nk: 1\n';
    const r = planProposal(src, proposal([{ op: 'append_note', path: 'notes', text: 'p1\n\np2' }]));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect((parseYaml(r.content) as { notes: string }).notes).toBe('a\np1\n\np2\n');
  });

  it('treats a digit in a block header comment as a comment, not an indent', () => {
    const src = 'notes: > # 2026\n  a\n';
    const r = planProposal(src, proposal([{ op: 'append_note', path: 'notes', text: 'b' }]));
    expect(r.ok).toBe(true);
    const explicit = planProposal('notes: >2\n  a\n', proposal([{ op: 'append_note', path: 'notes', text: 'b' }]));
    expect(explicit.ok).toBe(false);
  });

  it('refuses a folded-block note line that starts with a space', () => {
    const src = 'notes: >\n  folded text\n';
    const r = planProposal(src, proposal([{ op: 'append_note', path: 'notes', text: '  indented' }]));
    expect(r.ok).toBe(false);
  });
});

describe('parseProposal', () => {
  it('rejects protected fields, unknown fields and bad paths', () => {
    const r = parseProposal({
      summary: 'x',
      source: { kind: 'meeting', ref: 'https://example.com/m/1' },
      surprise: true,
      ops: [
        { op: 'set', path: 'brand_slug', value: 'other' },
        { op: 'set', path: 'a..b', value: 1 },
        { op: 'add', path: 'negation.competitor_brands' },
        { op: 'append_note', path: 'x', text: '' },
      ],
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.issues.join('\n')).toMatch(/unknown top-level field "surprise"/);
      expect(r.issues.join('\n')).toMatch(/brand_slug" cannot be changed/);
      expect(r.issues.join('\n')).toMatch(/not a valid path segment/);
      expect(r.issues.join('\n')).toMatch(/add needs a value/);
      expect(r.issues.join('\n')).toMatch(/append_note needs text/);
    }
  });

  it('accepts selector values that contain dots', () => {
    const r = parseProposal({ summary: 'x', source: { kind: 'user' }, ops: [{ op: 'delete', path: 'open_gaps[id=plan.v3]' }] });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.proposal.ops[0]!.segments).toEqual([{ key: 'open_gaps', select: { field: 'id', value: 'plan.v3' } }]);
  });

  it('rejects a multi-line summary and a bad source kind', () => {
    const r = parseProposal({ summary: 'a\nb', source: { kind: 'email' }, ops: [{ op: 'delete', path: 'x' }] });
    expect(r.ok).toBe(false);
  });
});

describe('appendParagraph', () => {
  it('keeps the trailing newline run', () => {
    expect(appendParagraph('a\n', 'b')).toBe('a\nb\n');
    expect(appendParagraph('a', 'b')).toBe('a\nb');
    expect(appendParagraph('a\n\n', 'b')).toBe('a\nb\n\n');
  });
});

describe('lineDiff', () => {
  it('reports small hunks with context', () => {
    const d = lineDiff('a\nb\nc\nd\ne\nf\n', 'a\nb\nX\nd\ne\nf\n', 1);
    expect(d.removed).toBe(1);
    expect(d.added).toBe(1);
    expect(d.hunks).toHaveLength(1);
    expect(d.hunks[0]!.lines).toEqual(['  b', '- c', '+ X', '  d']);
  });

  it('keeps distant changes in separate hunks', () => {
    const a = Array.from({ length: 30 }, (_, i) => `l${i}`).join('\n');
    const b = a.replace('l2', 'L2').replace('l25', 'L25');
    expect(lineDiff(a, b, 2).hunks).toHaveLength(2);
  });
});

describe('review fixes', () => {
  it('rejects control and direction-override characters, reserved keys, and binding', () => {
    const bad = parseProposal({
      summary: 'x',
      source: { kind: 'session' },
      ops: [
        { op: 'append_note', path: 'a', text: 'bell\u0007here' },
        { op: 'set', path: 'b', value: 'esc\u001b[31mred' },
        { op: 'set', path: 'c', value: 'rtl\u202Eoverride' },
        { op: 'add', path: 'd', value: { __proto__x: 1 } },
        { op: 'set', path: '__proto__.polluted', value: 1 },
        { op: 'set', path: 'binding.amazon_seller_id', value: 'A2' },
      ],
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      const all = bad.issues.join('\n');
      expect(all).toMatch(/ops\[0\]\.text contains/);
      expect(all).toMatch(/ops\[1\]\.value must be plain data/);
      expect(all).toMatch(/ops\[2\]\.value must be plain data/);
      expect(all).toMatch(/reserved name/);
      expect(all).toMatch(/"binding" cannot be changed/);
    }
    const proto = parseProposal({ summary: 'x', source: { kind: 'session' }, ops: [{ op: 'add', path: 'd', value: JSON.parse('{"__proto__": {"x": 1}}') }] });
    expect(proto.ok).toBe(false);
  });

  it('refuses to create an unknown top-level field but edits an existing one', () => {
    const known = new Set(['negation', 'open_gaps']);
    const created = planProposal(FIXTURE, proposal([{ op: 'set', path: 'made_up_field.x', value: 1 }]), undefined, { knownTopLevel: known });
    expect(created.ok).toBe(false);
    if (!created.ok) expect(created.results[0]!.message).toMatch(/not a brand context field/);
    const existing = planProposal(FIXTURE, proposal([{ op: 'add', path: 'pacing.order', value: 'dayparting' }]), undefined, { knownTopLevel: known });
    expect(existing.ok).toBe(true);
  });

  it('refuses to edit an anchored node', () => {
    const src = 'base: &b\n  - one\nother: *b\n';
    const r = planProposal(src, proposal([{ op: 'add', path: 'base', value: 'two' }]));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.results[0]!.message).toMatch(/anchor/);
  });

  it('refuses an edit inside an anchored map that an alias reuses', () => {
    const src = 'base: &b\n  tone: calm\nvoice: *b\n';
    for (const op of [
      { op: 'set', path: 'base.tone', value: 'bold' },
      { op: 'set', path: 'base.newkey', value: 'x' },
    ] as const) {
      const r = planProposal(src, proposal([op]));
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.results[0]!.message).toMatch(/anchors and aliases/);
    }
  });

  it('refuses a dotted path that collides with a key containing dots', () => {
    const src = 'm:\n  a.b: 1\n  c: 2\n';
    const r = planProposal(src, proposal([{ op: 'set', path: 'm.a.b', value: 3 }]));
    expect(r.ok).toBe(false);
  });

  it('appends a note that only appears inside a longer line', () => {
    const r = plan([{ op: 'append_note', path: 'structural_events[id=plan-next-year].interpretation', text: 'Ad spend' }]);
    expect(r.ok && r.changed).toBe(true);
  });
});

describe('lineDiff on long files', () => {
  it('keeps a top stamp and a bottom edit as two small hunks', () => {
    const a = Array.from({ length: 5000 }, (_, i) => `k${i}: ${i}`);
    const b = [...a];
    b[1] = 'k1: changed';
    b.splice(4990, 0, 'new: item');
    const d = lineDiff(a.join('\n'), b.join('\n'), 2);
    expect(d.hunks).toHaveLength(2);
    expect(d.removed).toBe(1);
    expect(d.added).toBe(2);
    expect(d.hunks.reduce((n, h) => n + h.lines.length, 0)).toBeLessThan(15);
  });
});
