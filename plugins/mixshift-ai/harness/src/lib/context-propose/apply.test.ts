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
  - id: plan-2027
    type: portfolio_decision
    tags:
      - 2027-plan
      - pricing
    interpretation: |
      Plan inputs changed on Dec 9.
        Indented detail line.
      Ad spend: still flat.
  - id: launch-gel
    type: launch
    interpretation: Gels launch on Amazon in May.
pacing:
  order: [bids, placements, budgets]
  flag_threshold_pct: 2  # paces tight
negation:
  competitor_brands:
    - LMNT                # 138 clicks
    - Nuun                # 90 clicks
item_lifecycle:
  B0TEST0001: {state: planned_replacement, note: "OPEN: new UPC may force a new ASIN"}
  B0TEST0002: {state: seasonal, note: "Fall only"}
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
      { op: 'append_note', path: 'structural_events[id=plan-2027].interpretation', text: 'DEC 10 CALL (Fireflies x): new ASIN confirmed.' },
    ]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(changedLines(FIXTURE, r.content)).toEqual(['+       DEC 10 CALL (Fireflies x): new ASIN confirmed.']);
    const doc = parseYaml(r.content);
    expect(doc.structural_events[0].interpretation).toBe(
      'Plan inputs changed on Dec 9.\n  Indented detail line.\nAd spend: still flat.\nDEC 10 CALL (Fireflies x): new ASIN confirmed.\n',
    );
    expect(r.content).toContain('acos_target_pct: 22  # agreed with the client in March');
  });

  it('turns a single-line note into a | block when appending', () => {
    const r = plan([{ op: 'append_note', path: 'structural_events[id=launch-gel].interpretation', text: 'May 1 could move.' }]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(parseYaml(r.content).structural_events[1].interpretation).toBe('Gels launch on Amazon in May.\nMay 1 could move.');
  });

  it('adds to a block list, keeping aligned trailing comments', () => {
    const r = plan([{ op: 'add', path: 'negation.competitor_brands', value: 'DripDrop' }]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(changedLines(FIXTURE, r.content)).toEqual(['+     - DripDrop']);
    expect(r.content).toContain('    - LMNT                # 138 clicks');
  });

  it('treats a same-string add (any case) as a no-op', () => {
    const r = plan([{ op: 'add', path: 'negation.competitor_brands', value: 'lmnt' }]);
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
    const r = plan([{ op: 'set', path: 'item_lifecycle.B0TEST0001.note', value: 'New ASIN and new UPC (confirmed Dec 10).' }]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(parseYaml(r.content).item_lifecycle.B0TEST0001).toEqual({
      state: 'planned_replacement',
      note: 'New ASIN and new UPC (confirmed Dec 10).',
    });
    expect(r.content).toContain('B0TEST0002: {state: seasonal, note: "Fall only"}');
  });

  it('sets a scalar and keeps its trailing comment', () => {
    const r = plan([{ op: 'set', path: 'pacing.flag_threshold_pct', value: 3 }]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(changedLines(FIXTURE, r.content)).toEqual(['-   flag_threshold_pct: 2  # paces tight', '+   flag_threshold_pct: 3  # paces tight']);
  });

  it('adds a new map item to a list of maps (a new open gap)', () => {
    const r = plan([
      { op: 'add', path: 'open_gaps', value: { id: 'lemon-lime-stock', note: 'How long does the current Lemon Lime stay in stock?' } },
    ]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const doc = parseYaml(r.content);
    expect(doc.open_gaps).toHaveLength(3);
    expect(doc.open_gaps[2]).toEqual({ id: 'lemon-lime-stock', note: 'How long does the current Lemon Lime stay in stock?' });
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
    const r = plan([{ op: 'add', path: 'negation.protected_terms', value: 'skratch' }]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(parseYaml(r.content).negation.protected_terms).toEqual(['skratch']);
  });

  it('removes a list item', () => {
    const r = plan([{ op: 'remove', path: 'structural_events[id=plan-2027].tags', value: 'pricing' }]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(parseYaml(r.content).structural_events[0].tags).toEqual(['2027-plan']);
  });

  it('stamps an existing last_updated when something changed, and not otherwise', () => {
    const changed = plan([{ op: 'add', path: 'negation.competitor_brands', value: 'Nectar' }], FIXTURE, '2026-12-15');
    expect(changed.ok && changed.content.includes('last_updated: 2026-12-15')).toBe(true);
    const noop = plan([{ op: 'add', path: 'negation.competitor_brands', value: 'Nuun' }], FIXTURE, '2026-12-15');
    expect(noop.ok && noop.content === FIXTURE).toBe(true);
  });

  it('keeps CRLF line endings', () => {
    const crlf = FIXTURE.replace(/\n/g, '\r\n');
    const r = plan([{ op: 'add', path: 'negation.competitor_brands', value: 'DripDrop' }], crlf);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.content.includes('\r\n')).toBe(true);
    expect(/[^\r]\n/.test(r.content)).toBe(false);
  });

  it('applies several changes in order', () => {
    const r = plan([
      { op: 'add', path: 'negation.competitor_brands', value: 'DripDrop' },
      { op: 'add', path: 'negation.competitor_brands', value: 'Nectar' },
      { op: 'set', path: 'item_lifecycle.B0TEST0002.note', value: 'Fall seasonal, returning' },
      { op: 'append_note', path: 'open_gaps[id=gap-two].note', text: 'Asked again Dec 10.' },
    ]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.changed_count).toBe(4);
    const doc = parseYaml(r.content);
    expect(doc.negation.competitor_brands).toEqual(['LMNT', 'Nuun', 'DripDrop', 'Nectar']);
    expect(doc.open_gaps[1].note).toBe('Second gap.\nAsked again Dec 10.\n');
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
      { op: 'add', path: 'negation.competitor_brands', value: 'DripDrop' },
    ]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.results[1]!.message).toMatch(/not tried/);
  });

  it('refuses an unreadable file', () => {
    const r = planProposal('a: [unclosed', proposal([{ op: 'set', path: 'a', value: 1 }]));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe('unreadable_yaml');
  });

  it('refuses append_note on a folded block', () => {
    const src = 'notes: >\n  folded text\n  here\n';
    const r = planProposal(src, proposal([{ op: 'append_note', path: 'notes', text: 'more' }]));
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
