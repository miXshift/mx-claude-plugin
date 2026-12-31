/**
 * Brand Context renderer — confidence-marker + scale-aware-sub-brand suite
 * (Phase 7 of the Brand Context pivot).
 *
 * Runs fully OFFLINE against the committed golden fixtures (no warehouse, no
 * auth, no network — everything routes through `dataDirOverride`). Asserts:
 *
 *   1. The composed page still renders EVERY section (no regression).
 *   2. Each registered brand field carries a confidence marker sourced from
 *      `resolveBrandFields` (✓ context / ⊙ brain / ◯ gap), and the page-level
 *      framing + legend are present.
 *   3. The provenance is correct per fixture (ACOS-primary vs TACOS-primary
 *      flips the tacos-target gap; brain-only fields render pre-filled).
 *   4. review.json carries a machine-readable `confidence` block matching the
 *      glyphs.
 *   5. Sub-brands render scale-aware: 1 inline, 2-4 list, 5+ roll-up.
 *   6. Gaps surface a paste-ready set hint.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { readFile, mkdtemp, mkdir, writeFile, rm, cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stringify as stringifyYaml } from 'yaml';
import { composeBrandContextReport } from './brand-context-composer.js';
import {
  sectionBrandSummary,
  sectionSeasonality,
  sectionSubBrands,
  PLACEHOLDER_NOTE,
  type ReportState,
  type ResolvedFieldMap,
} from './brand-context-sections.js';
import { BRAND_FIELD_KEYS } from '../brain/read.js';
import { assembleBrain } from '../brain/assemble.js';
import { saveBrain } from '../brain/read.js';

const here = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = join(here, '..', '..', '..', 'testdata');
const DS_DIR = join(here, '..', '..', '..', 'assets', 'design-system');

// The renderer walks up for assets; in unit-test runs from src/ that walk
// can land outside the harness. Pin it so renderPage finds the CSS + logos.
beforeAll(() => {
  process.env.MIXSHIFT_DESIGN_SYSTEM_DIR = DS_DIR;
});

interface Composed {
  html: string;
  review: Record<string, any>;
  verdict: string;
}

async function compose(slug: string, brandName: string): Promise<Composed> {
  const res = await composeBrandContextReport({
    brandSlug: slug,
    brandName,
    runDate: '2026-06-18',
    theme: 'light',
    dataDirOverride: DATA_DIR,
  });
  const [html, reviewRaw] = await Promise.all([
    readFile(res.html_path, 'utf-8'),
    readFile(res.review_path, 'utf-8'),
  ]);
  return { html, review: JSON.parse(reviewRaw), verdict: res.verdict };
}

const FIXTURES: Array<{ slug: string; name: string }> = [
  { slug: 'goldenbrand-sc-acos', name: 'Tidewell Hydration' },
  { slug: 'goldenbrand-vc-tacos', name: 'Northgrove Coffee Roasters' },
];

// Every section's stable heading / sentinel — the page must keep rendering all
// of them after the confidence reframe (no section dropped).
const SECTION_SENTINELS = [
  'What we know, and how sure we are', // new confidence summary
  'What I know about this brand', // brand summary
  'Required fields', // review at a glance scorecard
  'Runtime inputs required',
  'Skill readiness',
  'What I&#39;m watching right now', // active conditions (apostrophe escaped)
  'Account snapshot',
  'Sub-brand structure',
  'Item groups by sub-brand',
  'Brand term dictionary',
  'ASIN negation corpora',
  'Seasonality &amp; tentpole calendar', // escaped ampersand
  'Attribution backfill calibration',
  'Detected anomalies (advisory)',
  'Brand identity (prose context)',
  'Missing context buckets', // open gaps
  'Schema coverage audit',
];

describe('brand-context render — no section dropped', () => {
  for (const { slug, name } of FIXTURES) {
    it(`${slug}: renders every section`, async () => {
      const { html } = await compose(slug, name);
      const missing = SECTION_SENTINELS.filter((s) => !html.includes(s));
      expect(missing).toEqual([]);
    });
  }
});

describe('brand-context render — confidence framing + legend', () => {
  for (const { slug, name } of FIXTURES) {
    it(`${slug}: page leads with the confidence framing + key`, async () => {
      const { html } = await compose(slug, name);
      expect(html).toContain('What we know about this brand, and how sure we are');
      expect(html).toContain('rc-conf-legend');
      // All three glyphs appear (legend + at least one field each).
      expect(html).toContain('✓');
      expect(html).toContain('⊙');
      expect(html).toContain('◯');
    });
  }
});

describe('brand-context render — provenance correctness', () => {
  it('sc-acos: context fields confirmed, brain-only fields pre-filled, tacos gap', async () => {
    const { review } = await compose('goldenbrand-sc-acos', 'Tidewell Hydration');
    const f = review.confidence.fields;
    // Tier-3 context fields → confirmed.
    expect(f.acos_target_pct.level).toBe('confirmed');
    expect(f.primary_metric.level).toBe('confirmed');
    expect(f.sub_brands.level).toBe('confirmed');
    expect(f.protected_terms.level).toBe('confirmed');
    // Tier-2 brain-only fields → pre-filled, with a fetched_at stamp.
    expect(f.recent_spend_30d.level).toBe('prefilled');
    expect(f.hero_asins.level).toBe('prefilled');
    expect(typeof f.recent_spend_30d.fetched_at).toBe('string');
    // The monthly budget is context-only (mx-ops#656): this fixture's brain
    // still carries a legacy seller.monthly_budget, but the context has no
    // goals.monthly_budget, so it is a gap ("not set yet"), not pre-filled.
    expect(f.monthly_budget.level).toBe('gap');
    // ACOS-primary fixture has no tacos goal → gap.
    expect(f.tacos_goal_pct.level).toBe('gap');
    // Counts are internally consistent.
    const { confirmed, prefilled, gap } = review.confidence;
    expect(confirmed + prefilled + gap).toBe(BRAND_FIELD_KEYS.length);
    expect(prefilled).toBe(4); // the 4 brain-only registry fields
  });

  it('vc-tacos: tacos goal is confirmed (TACOS-primary, via the legacy tacos_target_pct alias)', async () => {
    const { review } = await compose('goldenbrand-vc-tacos', 'Northgrove Coffee Roasters');
    const f = review.confidence.fields;
    // This fixture's context.yaml still sets management.tacos_target_pct
    // (the deprecated alias) — proves the loader's normalization makes it
    // resolve as confirmed under the canonical tacos_goal_pct key.
    expect(f.tacos_goal_pct.level).toBe('confirmed');
    expect(f.primary_metric.level).toBe('confirmed');
    expect(f.monthly_budget.level).toBe('gap');
  });
});

// ---------------------------------------------------------------------------
// Monthly budget (mx-ops#656, #449 slice S1): read from goals.monthly_budget
// in brand context only. The brain's legacy seller.monthly_budget is frozen
// and never shown, not even as a pre-fill.
// ---------------------------------------------------------------------------

/** Compose the sc-acos fixture with its goals block patched. `budget` null
 *  leaves goals.monthly_budget unset. */
async function composeWithBudget(budget: number | null): Promise<Composed> {
  const slug = 'goldenbrand-sc-acos';
  const dir = await mkdtemp(join(tmpdir(), 'mx-budget-'));
  try {
    const dest = join(dir, 'clients', slug);
    await cp(join(DATA_DIR, 'clients', slug), dest, { recursive: true });
    if (budget !== null) {
      const ctxPath = join(dest, 'context.yaml');
      const raw = await readFile(ctxPath, 'utf-8');
      const patched = raw.replace(
        /monthly_total_sales_target: 480000/,
        `monthly_total_sales_target: 480000\n  monthly_budget: ${budget}`,
      );
      expect(patched).not.toBe(raw); // the fixture anchor must still match
      await writeFile(ctxPath, patched, 'utf-8');
    }
    const res = await composeBrandContextReport({
      brandSlug: slug,
      brandName: 'Tidewell Hydration',
      runDate: '2026-06-18',
      theme: 'light',
      dataDirOverride: dir,
    });
    const [html, reviewRaw] = await Promise.all([
      readFile(res.html_path, 'utf-8'),
      readFile(res.review_path, 'utf-8'),
    ]);
    return { html, review: JSON.parse(reviewRaw), verdict: res.verdict };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The confidence-list row for the "Monthly budget" label. */
function budgetRow(html: string): string {
  const rows = html
    .split('<li class="is-')
    .slice(1)
    .map((r) => 'is-' + r.slice(0, r.indexOf('</li>')))
    .filter((r) => r.includes('<span class="rc-conf-field">Monthly budget</span>'));
  expect(rows).toHaveLength(1);
  return rows[0];
}

describe('brand-context render — monthly budget comes from brand context only', () => {
  it('goals.monthly_budget in context is confirmed and shown as money', async () => {
    const { html, review } = await composeWithBudget(36500);
    expect(review.confidence.fields.monthly_budget).toEqual({ level: 'confirmed', source: 'context' });
    const row = budgetRow(html);
    expect(row).toContain('is-confirmed');
    expect(row).toContain('$36,500');
  });

  it('no goals.monthly_budget: "not set yet", never the legacy brain value', async () => {
    const brainYaml = await readFile(
      join(DATA_DIR, 'clients', 'goldenbrand-sc-acos', 'brand-brain.yaml'),
      'utf-8',
    );
    // The fixture brain really does carry a legacy budget, so this test
    // proves it is ignored rather than absent.
    const legacy = brainYaml.match(/monthly_budget:\s*([\d.]+)/);
    expect(legacy).not.toBeNull();
    const { html, review } = await composeWithBudget(null);
    expect(review.confidence.fields.monthly_budget.level).toBe('gap');
    const row = budgetRow(html);
    expect(row).toContain('is-gap');
    expect(row).toContain('not set yet');
    expect(row).toContain('set monthly_budget for goldenbrand-sc-acos');
    const legacyMoney = `$${Math.round(Number(legacy![1])).toLocaleString('en-US')}`;
    expect(row).not.toContain(legacyMoney);
  });
});

// ---------------------------------------------------------------------------
// A bootstrap placeholder ACoS target (management.acos_target_source:
// default, written when the warehouse had no target) lives in context.yaml
// but nobody confirmed it. It must never render as ✓ confirmed.
// ---------------------------------------------------------------------------

async function composeWithAcosSource(
  source: 'default' | 'user',
): Promise<Composed & { headline: Record<string, any> }> {
  const slug = 'goldenbrand-sc-acos';
  const dir = await mkdtemp(join(tmpdir(), 'mx-acos-source-'));
  try {
    const dest = join(dir, 'clients', slug);
    await cp(join(DATA_DIR, 'clients', slug), dest, { recursive: true });
    const ctxPath = join(dest, 'context.yaml');
    const raw = await readFile(ctxPath, 'utf-8');
    const patched = raw.replace(
      /acos_target_pct: 22\.0/,
      `acos_target_pct: 20\n  acos_target_source: ${source}`,
    );
    expect(patched).not.toBe(raw); // the fixture anchor must still match
    await writeFile(ctxPath, patched, 'utf-8');
    const res = await composeBrandContextReport({
      brandSlug: slug,
      brandName: 'Tidewell Hydration',
      runDate: '2026-06-18',
      theme: 'light',
      dataDirOverride: dir,
    });
    const [html, reviewRaw, headlineRaw] = await Promise.all([
      readFile(res.html_path, 'utf-8'),
      readFile(res.review_path, 'utf-8'),
      readFile(res.headline_path, 'utf-8'),
    ]);
    return {
      html,
      review: JSON.parse(reviewRaw),
      headline: JSON.parse(headlineRaw),
      verdict: res.verdict,
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe('brand-context render — placeholder ACoS target is never confirmed', () => {
  it('a default-sourced target renders pre-filled with a placeholder note and a confirm hint', async () => {
    const { html, review, headline } = await composeWithAcosSource('default');
    const f = review.confidence.fields;
    expect(f.acos_target_pct).toEqual({ level: 'prefilled', source: 'context', placeholder: true });
    expect(f.acos_target_source).toEqual({ level: 'prefilled', source: 'context', placeholder: true });
    // Other context fields are unaffected.
    expect(f.primary_metric.level).toBe('confirmed');
    const { confirmed, prefilled, gap } = review.confidence;
    expect(confirmed + prefilled + gap).toBe(BRAND_FIELD_KEYS.length);
    expect(prefilled).toBe(6); // the 4 brain-only fields + the 2 placeholder rows
    // The page says it is a placeholder and how to confirm it.
    expect(html).toContain(PLACEHOLDER_NOTE);
    expect(html).toContain('set acos_target_pct for goldenbrand-sc-acos');
    // The model-facing headline carries the source next to the number.
    expect(headline.context_snapshot.acos_target_pct).toBe(20);
    expect(headline.context_snapshot.acos_target_source).toBe('default');
    // The required-field audit row warns instead of reading ok, and skill
    // readiness never says "all required context confirmed".
    const row = review.audit_rows.find((r: any) => r.path === 'management.acos_target_pct');
    expect(row.status).toBe('warn');
    expect(row.value).toContain(PLACEHOLDER_NOTE);
    expect(html).not.toContain('All required context confirmed.');
    for (const r of review.skill_readiness) {
      expect(r.notes).not.toContain('All required context confirmed.');
    }
  });

  it('a user-confirmed target stays confirmed, with no placeholder note', async () => {
    const { html, review, headline } = await composeWithAcosSource('user');
    const f = review.confidence.fields;
    expect(f.acos_target_pct).toEqual({ level: 'confirmed', source: 'context' });
    expect(html).not.toContain(PLACEHOLDER_NOTE);
    expect(headline.context_snapshot.acos_target_source).toBe('user');
    const row = review.audit_rows.find((r: any) => r.path === 'management.acos_target_pct');
    expect(row.status).toBe('ok');
  });
});

// ---------------------------------------------------------------------------
// Brain-only early state (FIX 2): a brand keyed via `brand key add` has its
// Tier-2 brain auto-fetched but NO context.yaml. It must render a non-RED
// "auto-discovered" early state — not the RED "fix context.yaml" schema-fail —
// while the ⊙ brain confidence rendering stays intact.
// ---------------------------------------------------------------------------

const BRAIN_ONLY_SLUG = 'goldenbrand-brain-only';

/** Compose a brand that has a brain but no context.yaml, in an isolated temp
 *  data dir. Mirrors the post-`brand key add`, pre-cold-start state. */
async function composeBrainOnly(): Promise<Composed & { verdictReason: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'mx-brain-only-'));
  try {
    // Build + persist a Tier-2 brain (seller scalars present), no context.yaml.
    const brain = assembleBrain({
      brandSlug: BRAIN_ONLY_SLUG,
      sellerRows: [
        {
          ID: 900303,
          ACOSTarget: '23.0',
          MerchantAlias: 'Brookhaven Provisions US',
          Name: 'Brookhaven Provisions',
          MonthlyBudget: 28000,
          MarketPlaceName: 'US',
          DefaultCurrencyCode: 'USD',
        },
      ],
      sellerSproc: 'sp_brain_seller_fetch',
      primarySellerId: 900303,
      generator: 'plugin@test',
      now: new Date('2026-06-16T13:40:00.000Z'),
    });
    await saveBrain(brain, dir);

    const res = await composeBrandContextReport({
      brandSlug: BRAIN_ONLY_SLUG,
      brandName: 'Brookhaven Provisions',
      runDate: '2026-06-18',
      theme: 'light',
      dataDirOverride: dir,
    });
    const [html, reviewRaw] = await Promise.all([
      readFile(res.html_path, 'utf-8'),
      readFile(res.review_path, 'utf-8'),
    ]);
    return {
      html,
      review: JSON.parse(reviewRaw),
      verdict: res.verdict,
      verdictReason: res.verdict_reason,
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe('brand-context render — brain-only early state (FIX 2)', () => {
  it('does NOT render the RED schema-fail verdict for a brain-only brand', async () => {
    const { verdict, verdictReason, html } = await composeBrainOnly();
    expect(verdict).not.toBe('RED');
    // The old jarring message must be gone.
    expect(verdictReason).not.toContain('Schema validator failed');
    expect(html).not.toContain('Schema validator failed');
  });

  it('marks downstream skills Ready (brain unblocks), not Blocked by context', async () => {
    const { review } = await composeBrainOnly();
    const readiness =
      (review as { skill_readiness?: Array<{ skill: string; status: string; notes: string }> })
        .skill_readiness ?? [];
    // The unravel's contract: a brain-only brand runs every analytical skill
    // from the brain + defaults; nothing reads "Blocked by context".
    const analytical = readiness.filter((r) => r.skill !== 'mx-monthly-report');
    expect(analytical.length).toBe(3);
    for (const r of analytical) {
      expect(r.status).toBe('Ready');
      expect(r.notes.toLowerCase()).toContain('brain');
    }
    expect(readiness.find((r) => r.skill === 'mx-monthly-report')?.status).toContain('Ready');
    expect(readiness.every((r) => !r.status.toLowerCase().includes('blocked'))).toBe(true);
  });

  it('renders the ⊙ auto-discovered early-state framing (non-RED verdict + reframed reason)', async () => {
    const { verdict, verdictReason, html } = await composeBrainOnly();
    // OBSERVATIONAL is the non-RED early-state verdict (blue "runtime" tone).
    expect(verdict).toBe('OBSERVATIONAL');
    expect(verdictReason.toLowerCase()).toContain('auto-discovered');
    expect(verdictReason).toContain('confirm and enrich');
    // The ⊙ brain confidence rendering (Phase 7) must still work: brain-sourced
    // seller scalars resolve as pre-filled, and the glyph renders.
    expect(html).toContain('⊙');
    expect(html).toContain('What we know, and how sure we are');
  });

  it('resolves brain-sourced fields as pre-filled, with context fields as gaps', async () => {
    const { review } = await composeBrainOnly();
    const f = review.confidence.fields;
    // Brain supplies these (seller row) → pre-filled.
    expect(f.acos_target_pct.level).toBe('prefilled');
    expect(f.marketplace.level).toBe('prefilled');
    // The seller row's MonthlyBudget (28000) is legacy: with no context the
    // budget is a gap, not a pre-fill (mx-ops#656).
    expect(f.monthly_budget.level).toBe('gap');
    // Tier-3-only fields with no context → gaps (not errors).
    expect(f.primary_metric.level).toBe('gap');
    expect(f.protected_terms.level).toBe('gap');
    // At least one field resolved from the brain (the early-state trigger).
    expect(review.confidence.prefilled).toBeGreaterThan(0);
  });

  it('still renders every section in the early state (no section dropped)', async () => {
    const { html } = await composeBrainOnly();
    const missing = SECTION_SENTINELS.filter((s) => !html.includes(s));
    expect(missing).toEqual([]);
  });
});

describe('brand-context render — malformed context stays RED (FIX 2 guard)', () => {
  it('a PRESENT but schema-invalid context.yaml still renders RED', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mx-bad-ctx-'));
    try {
      // context.yaml present but schema-invalid (missing required structure) →
      // genuinely broken, must stay RED with the schema-fail message. No brain.
      const brandDir = join(dir, 'clients', 'goldenbrand-bad-context');
      await mkdir(brandDir, { recursive: true });
      await writeFile(
        join(brandDir, 'context.yaml'),
        stringifyYaml({ schema_version: 1, totally: 'not a valid context' }),
        'utf-8',
      );
      const res = await composeBrandContextReport({
        brandSlug: 'goldenbrand-bad-context',
        brandName: 'Broken Brand',
        runDate: '2026-06-18',
        theme: 'light',
        dataDirOverride: dir,
      });
      expect(res.verdict).toBe('RED');
      expect(res.verdict_reason).toContain('Schema validator failed');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('brand-context render — set hints on gaps', () => {
  it('sc-acos: a gap field exposes a paste-ready set snippet', async () => {
    const { html } = await compose('goldenbrand-sc-acos', 'Tidewell Hydration');
    expect(html).toContain('rc-set-hint');
    // The tacos gap snippet is keyed to the field + brand (canonical field
    // name — the hint always points at tacos_goal_pct, never the deprecated
    // tacos_target_pct alias).
    expect(html).toContain('set tacos_goal_pct for goldenbrand-sc-acos');
  });
});

// ---------------------------------------------------------------------------
// Scale-aware sub-brand rendering (unit — minimal ReportState).
// ---------------------------------------------------------------------------

function stateWithSubBrands(
  subs: Array<{ slug: string; name: string; item_groups?: string[] }>,
): ReportState {
  const resolved = Object.fromEntries(
    BRAND_FIELD_KEYS.map((k) => [k, null]),
  ) as ResolvedFieldMap;
  // Mark sub_brands as confirmed so the marker path is exercised.
  resolved.sub_brands =
    subs.length > 0 ? { value: subs, source: 'context' } : null;
  return {
    brand_slug: 'b',
    brand_name: 'B',
    run_date: '2026-06-18',
    sources: {
      context: { sub_brands: subs },
      context_path: '',
      narrative_md: null,
      narrative_path: '',
      brand_intelligence: null,
      brand_intelligence_path: '',
      corpora_summary: [],
      corpora_path: '',
      enrichment: null,
      last_updated: null,
    },
    narrative_sections: {},
    coverage: {
      rows: [],
      required_present: 0,
      required_total: 0,
      recommended_present: 0,
      recommended_total: 0,
      stale_count: 0,
      open_gaps_count: 0,
    },
    verdict: 'GREEN',
    verdict_reason: '',
    buckets: [],
    skill_readiness: [],
    resolved_fields: resolved,
  };
}

describe('brand-context render — public research', () => {
  const summary = (intel: Record<string, unknown> | null): string => {
    const s = stateWithSubBrands([]);
    s.sources.brand_intelligence = intel;
    return sectionBrandSummary(s);
  };
  const point = {
    title: 'Where it is made',
    status: 'strong',
    summary: 'Made in Oregon.',
    evidence: ['Official site'],
  };
  const correction = {
    claim: 'Assembled in Ohio.',
    by: 'Jordan <AM>',
    date: '2026-05-02',
    why: 'Production moved.',
    prior_claim: 'Made in Oregon.',
  };

  it('shows the research date and the open gaps', () => {
    const html = summary({
      researched_at: '2026-03-01',
      proof_points: [point],
      open_research_gaps: ['Storefront <blocked>', { text: 'Review volume', checked_at: '2026-04-01' }],
    });
    expect(html).toContain('last full check 2026-03-01');
    expect(html).toContain('Storefront &lt;blocked&gt;');
    expect(html).toContain('Review volume');
    expect(html).toContain('Public source checked 2026-04-01');
  });

  it('a file with none of the optional fields still renders, with the date marked unknown', () => {
    const html = summary({ hero_narrative: 'A brand.', proof_points: [point] });
    expect(html).toContain('date not recorded');
    expect(html).toContain('Made in Oregon.');
    expect(html).not.toContain('Corrected');
    expect(html).not.toContain('Still open in the research');
  });

  it('no research file: no research line', () => {
    expect(summary(null)).not.toContain('Public research');
  });

  it("shows the person's correction and never the claim it replaced, even if a rerun rewrote the text", () => {
    // point.summary still holds the old claim, as a careless rerun would leave it.
    const html = summary({ proof_points: [{ ...point, correction }] });
    expect(html).toContain('Assembled in Ohio.');
    expect(html).not.toContain('Made in Oregon.');
    expect(html).toContain('by Jordan &lt;AM&gt; on 2026-05-02: Production moved.');
  });

  it('corrects the lead paragraph too', () => {
    const html = summary({ hero_narrative: 'Made in Oregon.', hero_correction: correction });
    expect(html).toContain('Assembled in Ohio.');
    expect(html).not.toContain('Made in Oregon.');
  });

  it('shows a later disagreement beside the correction', () => {
    const html = summary({
      proof_points: [
        {
          ...point,
          correction,
          disagreement: { found: 'The site names another state.', source: 'About page', date: '2026-06-01' },
        },
      ],
    });
    expect(html).toContain('Assembled in Ohio.');
    expect(html).toContain('A later check disagrees</b>: The site names another state. (About page, 2026-06-01)');
  });

  it('lists corrections made in the parts the page does not print', () => {
    const html = summary({
      ppc_implications: ['plain', { text: 'Made in Oregon.', correction }],
      customer_language_corpus: { praise: ['cold all day'] },
    });
    expect(html).toContain('Other corrections and disagreements in the research');
    expect(html).toContain('Assembled in Ohio.');
    expect(html).not.toContain('Made in Oregon.');
  });

  it('corrects the title, and drops the Strong pill and the sources of the replaced claim', () => {
    const html = summary({
      proof_points: [
        {
          ...point,
          title: 'Oregon made',
          correction: { ...correction, title: 'Ohio assembled', prior_title: 'Oregon made' },
        },
      ],
    });
    expect(html).toContain('Ohio assembled');
    expect(html).not.toContain('Oregon');
    expect(html).not.toContain('Strong');
    expect(html).not.toContain('Official site');
  });

  it.each([
    ['the claim repeats the summary', { claim: point.summary }],
    ['the claim is missing', {}],
  ])('a title-only correction keeps the rating and the sources: %s', (_name, claim) => {
    const html = summary({
      proof_points: [
        {
          ...point,
          title: 'Old heading',
          correction: { ...claim, title: 'New heading', prior_title: 'Old heading', by: 'Jordan' },
        },
      ],
    });
    expect(html).toContain('New heading');
    expect(html).not.toContain('Old heading');
    expect(html).toContain('Strong');
    expect(html).toContain('Official site');
    expect(html).toContain('<b>Corrected</b> by Jordan');
  });

  it('a claim corrected together with its title loses the rating, even when the summary was updated', () => {
    const html = summary({
      proof_points: [
        { ...point, summary: correction.claim, correction: { ...correction, title: 'New heading' } },
      ],
    });
    expect(html).not.toContain('Strong');
    expect(html).not.toContain('Official site');
  });

  it('an uncorrected point keeps its rating and its sources', () => {
    const html = summary({ proof_points: [point] });
    expect(html).toContain('Strong');
    expect(html).toContain('Official site');
  });

  it('shows the check date and the disagreement on the lead paragraph', () => {
    const html = summary({
      hero_narrative: 'A brand.',
      hero_checked_at: '2026-05-20',
      hero_disagreement: { found: 'The site changed owners.', date: '2026-05-21' },
    });
    expect(html).toContain('Public source checked 2026-05-20');
    expect(html).toContain('A later check disagrees</b>: The site changed owners. (2026-05-21)');
  });

  it("a person's decision closes a disagreement", () => {
    const html = summary({
      proof_points: [
        {
          ...point,
          correction,
          disagreement: {
            found: 'The site names another state.',
            decision: { outcome: 'Keep the correction.', by: 'Jordan', date: '2026-06-03' },
          },
        },
      ],
    });
    expect(html).toContain('Disagreement settled</b> by Jordan on 2026-06-03: Keep the correction.');
    expect(html).not.toContain('A later check disagrees');
  });

  it('a correction inside a corrected entry still shows', () => {
    const html = summary({
      ppc_implications: [
        {
          text: 'x',
          correction: { claim: 'Outer fix.' },
          items: [{ text: 'y', correction: { claim: 'Inner fix.' } }],
        },
      ],
    });
    expect(html).toContain('Outer fix.');
    expect(html).toContain('Inner fix.');
  });

  it('a file from another machine with broken parts still renders the good ones', () => {
    const html = summary({
      hero_narrative: ['not', 'text'],
      proof_points: [
        null,
        7.5,
        'A bare sentence.',
        {},
        { title: 'Only a title', status: 'certain' },
        { summary: 'Only a summary.', status: { a: 1 }, evidence: 'One source' },
        {
          ...point,
          evidence: [null, 3, {}, { label: 'Bad link', href: 'javascript:alert(1)' }, { url: 'https://example.invalid/a' }],
        },
      ],
    });
    expect(html).toContain('No brand summary yet');
    expect(html).toContain('A bare sentence.');
    expect(html).toContain('Only a title');
    expect(html).toContain('No detail recorded.');
    expect(html).toContain('Untitled finding');
    expect(html).toContain('Not rated');
    expect(html).toContain('One source');
    expect(html).toContain('Bad link');
    expect(html).not.toContain('javascript:');
    expect(html).toContain('href="https://example.invalid/a"');
  });

  it.each([['text'], [['a']], [{ proof_points: { a: 1 } }], [{ proof_points: 'none' }]])(
    'a file of the wrong shape is not fatal: %j',
    (intel) => {
      expect(() => summary(intel as unknown as Record<string, unknown>)).not.toThrow();
    },
  );

  it('malformed optional fields are ignored, not fatal', () => {
    const html = summary({
      researched_at: 20260301,
      hero_correction: 'yes',
      proof_points: [{ ...point, correction: { by: 'Jordan' }, disagreement: [] }],
      open_research_gaps: 'none',
    });
    expect(html).toContain('date not recorded');
    expect(html).toContain('Made in Oregon.');
    expect(html).not.toContain('Corrected');
  });
});

describe('brand-context render — seasonality honesty', () => {
  const seasonalityState = (events?: unknown): ReportState => {
    const s = stateWithSubBrands([]);
    (s.sources.context as Record<string, unknown>).structural_events = events;
    return s;
  };

  it('renders curated structural_events as brand rows with a confirmed marker', () => {
    const html = sectionSeasonality(
      seasonalityState([
        {
          id: 'prime-day-2026',
          type: 'promotional_window',
          interpretation: 'Prime Day participation; spend spike expected.',
          start: '2026-06-23',
          end: '2026-06-26',
        },
      ]),
    );
    expect(html).toContain('Brand events (from structural_events)');
    expect(html).toContain('prime-day-2026');
    expect(html).toContain('2026-06-23 to 2026-06-26');
    expect(html).toContain('promotional window: Prime Day participation');
    // The title marker itself, not just the table: curated events => confirmed.
    expect(html).toContain('is-confirmed');
  });

  it('malformed structural_events entries degrade instead of killing the page', () => {
    // Raw YAML can hold anything (`type: 2026` parses as a number; a stray
    // `- ` is null). The card must render, not throw a TypeError that takes
    // the whole Brand Context build down.
    const html = sectionSeasonality(
      seasonalityState([
        null,
        'not-an-object',
        { id: 'weird-type', type: 2026, interpretation: 'numeric type survives' },
        { id: 'end-only', type: 'stockout', interpretation: 'resolved', end: '2026-05-10' },
      ]),
    );
    expect(html).toContain('weird-type');
    expect(html).toContain('2026: numeric type survives');
    // End-only windows keep their date instead of collapsing to a dash.
    expect(html).toContain('until 2026-05-10');
  });

  it('labels the generic calendar as defaults and never asserts a specific Prime Day date', () => {
    const html = sectionSeasonality(seasonalityState(undefined));
    // The review page must not present a generic assumption as a brand fact.
    expect(html).toContain('General marketplace calendar');
    expect(html).toContain('not brand data');
    expect(html).toContain('dates change every year');
    expect(html).not.toContain('mid-July');
    // No curated events -> honest empty state prompting curation, and the
    // title marker reports the gap.
    expect(html).toContain('rc-empty');
    expect(html).toContain('structural_events');
    expect(html).toContain('is-gap');
  });
});

describe('brand-context render — scale-aware sub-brands', () => {
  it('1 sub-brand → inline one-liner (no list, no table)', () => {
    const html = sectionSubBrands(
      stateWithSubBrands([{ slug: 'alpha', name: 'Alpha', item_groups: ['x'] }]),
    );
    expect(html).toContain('One sub-brand');
    expect(html).toContain('Alpha');
    expect(html).not.toContain('<ul');
    expect(html).not.toContain('rc-table');
  });

  it('2-4 sub-brands → compact list (no giant table)', () => {
    const subs = [1, 2, 3, 4].map((i) => ({
      slug: `s${i}`,
      name: `Sub${i}`,
      item_groups: [`g${i}`],
    }));
    const html = sectionSubBrands(stateWithSubBrands(subs));
    expect(html).toContain('<ul');
    expect(html).toContain('Sub4');
    expect(html).not.toContain('rc-table');
  });

  it('5+ sub-brands → summarized roll-up (count + names, no table)', () => {
    const subs = [1, 2, 3, 4, 5, 6].map((i) => ({
      slug: `s${i}`,
      name: `Sub${i}`,
      item_groups: [`g${i}`, `h${i}`],
    }));
    const html = sectionSubBrands(stateWithSubBrands(subs));
    expect(html).toContain('<strong>6</strong> sub-brands');
    expect(html).toContain('item group'); // total item-group count line
    expect(html).toContain('Sub6'); // every name still present
    expect(html).not.toContain('rc-table');
  });

  it('0 sub-brands with no provenance → gap empty-state + set hint', () => {
    const html = sectionSubBrands(stateWithSubBrands([]));
    expect(html).toContain('rc-empty');
    expect(html).toContain('rc-set-hint');
    expect(html).toContain('set sub_brands for b');
  });
});
