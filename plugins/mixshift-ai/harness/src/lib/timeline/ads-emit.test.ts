import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { stringify as stringifyYaml } from 'yaml';
import {
  emitAdsCommitEvent,
  extractEntityIds,
  resolveBrandSlugForSeller,
  pickBrandForSeller,
  hasLabelScopedBinding,
  ADS_EMIT_TIMEOUT_MS,
  ENTITY_IDS_CAP,
} from './ads-emit.js';
import type { TimelineClient } from './client.js';
import type {
  PostTimelineEventInput,
  PostTimelineEventResult,
} from './types.js';

let testDir: string;

beforeEach(async () => {
  testDir = join(
    tmpdir(),
    `mxtest-ads-emit-${process.pid}-${Date.now()}-${Math.random()}`,
  );
  await mkdir(testDir, { recursive: true });
});

afterEach(async () => {
  await rm(testDir, { recursive: true, force: true });
});

function account(sellerId: number): Record<string, unknown> {
  return {
    seller_id: sellerId,
    seller_name: `Seller ${sellerId}`,
    merchant_alias: null,
    account_type: 'SC',
    marketplace: 'Amazon.com',
    region: 'NA',
    is_active: true,
    is_mws_user: true,
    ads_active: true,
    retail_active: true,
  };
}

async function writeRegistry(
  brands: Array<{ slug: string; sellerIds: number[]; coldStartedAt?: string | null }>,
): Promise<void> {
  const clientsDir = join(testDir, 'clients');
  await mkdir(clientsDir, { recursive: true });
  await writeFile(
    join(clientsDir, 'index.yaml'),
    stringifyYaml({
      schema_version: 1,
      discovered_at: '2026-07-01T00:00:00.000Z',
      brands: brands.map((b) => ({
        slug: b.slug,
        display_name: b.slug,
        ads_active: true,
        retail_active: true,
        is_dormant: false,
        cold_started: b.coldStartedAt != null,
        cold_started_at: b.coldStartedAt ?? null,
        accounts: b.sellerIds.map(account),
      })),
    }),
    'utf8',
  );
}

/**
 * Write a brand's local context.yaml shaped like `brand promote` output
 * (promote.ts buildBindingBlock): `label` set gives a sub_brand binding on
 * that label; null gives an unbound, account-wide brand.
 */
async function writeContext(slug: string, label: string | null): Promise<void> {
  const dir = join(testDir, 'clients', slug);
  await mkdir(dir, { recursive: true });
  const doc: Record<string, unknown> = {
    schema_version: 1,
    brand_slug: slug,
    brand_name: slug,
    last_updated: '2026-12-01',
    accounts: [{ seller_id: 574 }],
  };
  if (label !== null) {
    doc.binding = {
      kind: 'sub_brand',
      amazon_seller_id: 'A1EXAMPLE',
      seller_ids: [574],
      retail_label: { source: 'mws_items.Brand', value: label },
      ads_label: { source: 'campaign.Brand', value: label },
      scope_note: `This brand is a sub-brand: it is scoped to the "${label}" label.`,
    };
  }
  await writeFile(join(dir, 'context.yaml'), stringifyYaml(doc), 'utf8');
}

const OLD_CREATED = '2026-03-01T00:00:00.000Z';
const SUB_CREATED = '2026-12-10T00:00:00.000Z';

function capturingClient(
  result: PostTimelineEventResult = { ok: true, id: 'evt_9' },
): { client: TimelineClient; posts: PostTimelineEventInput[] } {
  const posts: PostTimelineEventInput[] = [];
  const client: TimelineClient = {
    listEvents: async () => ({ ok: true, events: [] }),
    postEvent: async (input: PostTimelineEventInput) => {
      posts.push(input);
      return result;
    },
    corroborateEvent: async () => ({
      ok: false,
      kind: 'unknown',
      message: 'unused',
      friendly: 'unused',
    }),
  };
  return { client, posts };
}

// ---------------------------------------------------------------------------
// emitAdsCommitEvent
// ---------------------------------------------------------------------------

describe('emitAdsCommitEvent', () => {
  it('POSTs one action.ads_change_committed event with proposal linkage and decision', async () => {
    await writeRegistry([{ slug: 'acme', sellerIds: [574] }]);
    const { client, posts } = capturingClient();

    const result = await emitAdsCommitEvent(
      {
        operation: 'sp.update_keywords',
        legacySellerId: 574,
        auditId: 'audit_commit_1',
        itemsCount: 2,
        requestBody: [
          { keywordId: '111', bid: 0.8 },
          { keywordId: '222', bid: 1.1 },
        ],
        beforeState: [{ keywordId: '111', bid: 0.7 }],
        responsePayload: { success: [{}, {}], error: [] },
        proposalId: 'audit_preview_0',
      },
      { dataDirOverride: testDir, client, env: {} },
    );

    expect(result).toEqual({ posted: true, id: 'evt_9', brand_slug: 'acme' });
    expect(posts).toHaveLength(1);
    const evt = posts[0]!;
    expect(evt.brand_slug).toBe('acme');
    expect(evt.family).toBe('action');
    expect(evt.kind).toBe('action.ads_change_committed');
    // proposal_id = the threaded PREVIEW audit id; decision = approved.
    expect(evt.proposal_id).toBe('audit_preview_0');
    expect(evt.decision).toBe('approved');
    expect(evt.payload).toMatchObject({
      operation: 'sp.update_keywords',
      entity_type: 'keywords',
      entity_ids: ['111', '222'],
      items_count: 2,
      success_count: 2,
      error_count: 0,
      change_set_id: 'audit_commit_1',
    });
    expect(String(evt.payload!.before_summary)).toContain('111');
  });

  it('falls back to the commit audit id as proposal_id when none was threaded', async () => {
    await writeRegistry([{ slug: 'acme', sellerIds: [574] }]);
    const { client, posts } = capturingClient();
    await emitAdsCommitEvent(
      { operation: 'sp.update_campaigns', legacySellerId: 574, auditId: 'audit_x' },
      { dataDirOverride: testDir, client, env: {} },
    );
    expect(posts[0]!.proposal_id).toBe('audit_x');
    expect(posts[0]!.payload).toMatchObject({ change_set_id: 'audit_x' });
  });

  it('attributes skill_id / model_id from the env convention', async () => {
    await writeRegistry([{ slug: 'acme', sellerIds: [574] }]);
    const { client, posts } = capturingClient();
    await emitAdsCommitEvent(
      { operation: 'sp.update_campaigns', legacySellerId: 574 },
      {
        dataDirOverride: testDir,
        client,
        env: {
          MIXSHIFT_SKILL_ID: 'mx-keyword-bid-health@1.2.0',
          MIXSHIFT_MODEL_ID: 'claude-fable-5',
        },
      },
    );
    expect(posts[0]!.skill_id).toBe('mx-keyword-bid-health@1.2.0');
    expect(posts[0]!.model_id).toBe('claude-fable-5');
  });

  it.each([
    'dsp.create_campaigns',
    'dsp.create_ad_groups',
    'dsp.create_targets',
    'dsp.create_ad_associations',
    'dsp.update_campaigns',
    'amc.create_audience',
    'amc.update_audience',
    'amc.delete_audience',
  ])(
    'never emits %s: DSP and AMC are advertiser- or instance-scoped, so the selected seller must not pick the brand',
    async (operation) => {
      // The selected seller maps to exactly one brand, which is precisely the
      // case that used to file a DSP change on that brand's timeline.
      await writeRegistry([{ slug: 'acme', sellerIds: [1001] }]);
      const { client, posts } = capturingClient();

      const result = await emitAdsCommitEvent(
        {
          operation,
          legacySellerId: 1001,
          auditId: 'audit_dsp_1',
          itemsCount: 1,
          requestBody: { campaigns: [{ name: 'Example' }] },
          responsePayload: { success: [{}], error: [] },
        },
        { dataDirOverride: testDir, client, env: {} },
      );

      expect(result).toEqual({ posted: false, reason: 'server_recorded' });
      expect(posts).toHaveLength(0);
    },
  );

  it('still emits for the sponsored families (sp, sb, sd) exactly as before', async () => {
    await writeRegistry([{ slug: 'acme', sellerIds: [1001] }]);
    for (const operation of ['sp.create_campaigns', 'sb.update_keywords', 'sd.update_targets']) {
      const { client, posts } = capturingClient();
      const result = await emitAdsCommitEvent(
        { operation, legacySellerId: 1001, auditId: 'audit_x' },
        { dataDirOverride: testDir, client, env: {} },
      );
      expect(result).toEqual({ posted: true, id: 'evt_9', brand_slug: 'acme' });
      expect(posts).toHaveLength(1);
    }
  });

  it('SKIPS silently when the seller maps to no registry brand (never guesses)', async () => {
    await writeRegistry([{ slug: 'acme', sellerIds: [574] }]);
    const { client, posts } = capturingClient();
    const result = await emitAdsCommitEvent(
      { operation: 'sp.update_keywords', legacySellerId: 999 },
      { dataDirOverride: testDir, client, env: {} },
    );
    expect(result).toEqual({ posted: false, reason: 'no_brand' });
    expect(posts).toHaveLength(0);
  });

  it('SKIPS when the seller maps to MULTIPLE brands (ambiguity = never guess)', async () => {
    await writeRegistry([
      { slug: 'acme', sellerIds: [574] },
      { slug: 'zenco', sellerIds: [574] },
    ]);
    const { client, posts } = capturingClient();
    const result = await emitAdsCommitEvent(
      { operation: 'sp.update_keywords', legacySellerId: 574 },
      { dataDirOverride: testDir, client, env: {} },
    );
    expect(result).toEqual({ posted: false, reason: 'no_brand' });
    expect(posts).toHaveLength(0);
  });

  it('SKIPS when no registry exists at all', async () => {
    const { client, posts } = capturingClient();
    const result = await emitAdsCommitEvent(
      { operation: 'sp.update_keywords', legacySellerId: 574 },
      { dataDirOverride: testDir, client, env: {} },
    );
    expect(result).toEqual({ posted: false, reason: 'no_brand' });
    expect(posts).toHaveLength(0);
  });

  it('a failing POST is swallowed (never throws, never affects the commit)', async () => {
    await writeRegistry([{ slug: 'acme', sellerIds: [574] }]);
    const { client } = capturingClient({
      ok: false,
      kind: 'host_unreachable',
      message: 'down',
      friendly: 'unreachable',
    });
    const result = await emitAdsCommitEvent(
      { operation: 'sp.update_keywords', legacySellerId: 574 },
      { dataDirOverride: testDir, client, env: {} },
    );
    expect(result).toEqual({
      posted: false,
      reason: 'post_failed',
      detail: 'unreachable',
    });
  });

  it('a THROWING client is swallowed too', async () => {
    await writeRegistry([{ slug: 'acme', sellerIds: [574] }]);
    const client: TimelineClient = {
      listEvents: async () => ({ ok: true, events: [] }),
      postEvent: async () => {
        throw new Error('boom');
      },
      corroborateEvent: async () => ({
        ok: false,
        kind: 'unknown',
        message: 'unused',
        friendly: 'unused',
      }),
    };
    const result = await emitAdsCommitEvent(
      { operation: 'sp.update_keywords', legacySellerId: 574 },
      { dataDirOverride: testDir, client, env: {} },
    );
    expect(result).toEqual({ posted: false, reason: 'error', detail: 'boom' });
  });

  it('a HUNG POST (e.g. token refresh outside the fetch timeout) is bounded by the deadline race', async () => {
    await writeRegistry([{ slug: 'acme', sellerIds: [574] }]);
    const client: TimelineClient = {
      listEvents: async () => ({ ok: true, events: [] }),
      postEvent: () => new Promise(() => {}), // never settles
      corroborateEvent: async () => ({
        ok: false,
        kind: 'unknown',
        message: 'unused',
        friendly: 'unused',
      }),
    };
    const t0 = Date.now();
    const result = await emitAdsCommitEvent(
      { operation: 'sp.update_keywords', legacySellerId: 574 },
      { dataDirOverride: testDir, client, env: {}, timeoutMs: 50 },
    );
    expect(Date.now() - t0).toBeLessThan(2_000);
    expect(result).toEqual({
      posted: false,
      reason: 'post_failed',
      detail: 'timed out after 50ms',
    });
  });

  it('pins the default emission budget', () => {
    expect(ADS_EMIT_TIMEOUT_MS).toBe(2_000);
  });
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

describe('resolveBrandSlugForSeller', () => {
  it('maps a unique seller id to its brand slug', async () => {
    await writeRegistry([
      { slug: 'acme', sellerIds: [574, 575] },
      { slug: 'zenco', sellerIds: [900] },
    ]);
    expect(await resolveBrandSlugForSeller(575, testDir)).toBe('acme');
    expect(await resolveBrandSlugForSeller(900, testDir)).toBe('zenco');
    expect(await resolveBrandSlugForSeller(1, testDir)).toBeNull();
  });

  it('returns null on a malformed registry instead of throwing', async () => {
    const clientsDir = join(testDir, 'clients');
    await mkdir(clientsDir, { recursive: true });
    await writeFile(join(clientsDir, 'index.yaml'), '{ not yaml !!!', 'utf8');
    expect(await resolveBrandSlugForSeller(574, testDir)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// The seller rule (mx-ops#664): a promoted sub-brand pair on one seller
// ---------------------------------------------------------------------------

describe('resolveBrandSlugForSeller after a sub-brand promote (mx-ops#664)', () => {
  it('promote_label alone: resolves to the old account-wide brand, not the label-scoped sub-brand', async () => {
    await writeRegistry([
      { slug: 'acme', sellerIds: [574], coldStartedAt: OLD_CREATED },
      { slug: 'acme-zing', sellerIds: [574], coldStartedAt: SUB_CREATED },
    ]);
    await writeContext('acme', null);
    await writeContext('acme-zing', 'Zing');
    expect(await resolveBrandSlugForSeller(574, testDir)).toBe('acme');
  });

  it('promote_label alone: the old brand wins even when it is the newer row or has no time', async () => {
    await writeRegistry([
      { slug: 'acme', sellerIds: [574], coldStartedAt: null },
      { slug: 'acme-zing', sellerIds: [574], coldStartedAt: OLD_CREATED },
    ]);
    await writeContext('acme', null);
    await writeContext('acme-zing', 'Zing');
    expect(await resolveBrandSlugForSeller(574, testDir)).toBe('acme');
  });

  it('promote_label plus rebind_old_brand: both label-scoped, so the first-created brand (the one promoted out of) answers', async () => {
    await writeRegistry([
      { slug: 'acme-zing', sellerIds: [574], coldStartedAt: SUB_CREATED },
      { slug: 'acme', sellerIds: [574], coldStartedAt: OLD_CREATED },
    ]);
    await writeContext('acme', 'Acme');
    await writeContext('acme-zing', 'Zing');
    expect(await resolveBrandSlugForSeller(574, testDir)).toBe('acme');
  });

  it('every declarer label-scoped with a missing or equal creation time resolves to null', async () => {
    await writeRegistry([
      { slug: 'acme', sellerIds: [574], coldStartedAt: null },
      { slug: 'acme-zing', sellerIds: [574], coldStartedAt: SUB_CREATED },
    ]);
    await writeContext('acme', 'Acme');
    await writeContext('acme-zing', 'Zing');
    expect(await resolveBrandSlugForSeller(574, testDir)).toBeNull();

    await writeRegistry([
      { slug: 'acme', sellerIds: [574], coldStartedAt: SUB_CREATED },
      { slug: 'acme-zing', sellerIds: [574], coldStartedAt: SUB_CREATED },
    ]);
    expect(await resolveBrandSlugForSeller(574, testDir)).toBeNull();
  });

  it('two sub-brands out of one rebound brand: the first-created of the three answers', async () => {
    await writeRegistry([
      { slug: 'acme', sellerIds: [574], coldStartedAt: OLD_CREATED },
      { slug: 'acme-zing', sellerIds: [574], coldStartedAt: SUB_CREATED },
      { slug: 'acme-bolt', sellerIds: [574], coldStartedAt: '2026-12-11T00:00:00.000Z' },
    ]);
    await writeContext('acme', 'Acme');
    await writeContext('acme-zing', 'Zing');
    await writeContext('acme-bolt', 'Bolt');
    expect(await resolveBrandSlugForSeller(574, testDir)).toBe('acme');
  });

  it('two account-wide brands on one seller stay null (a real conflict, not a promote)', async () => {
    await writeRegistry([
      { slug: 'acme', sellerIds: [574], coldStartedAt: OLD_CREATED },
      { slug: 'zenco', sellerIds: [574], coldStartedAt: SUB_CREATED },
    ]);
    await writeContext('acme', null);
    await writeContext('zenco', null);
    expect(await resolveBrandSlugForSeller(574, testDir)).toBeNull();
  });

  it('a retired (parked) old brand still counts: its registry row stays, its folder reads as not scoped, so it answers', async () => {
    await writeRegistry([
      { slug: 'acme', sellerIds: [574], coldStartedAt: OLD_CREATED },
      { slug: 'acme-zing', sellerIds: [574], coldStartedAt: SUB_CREATED },
    ]);
    // retire_old_brand parks clients/acme as clients/acme.parked: no context.yaml at the slug.
    await writeContext('acme.parked', null);
    await writeContext('acme-zing', 'Zing');
    expect(await resolveBrandSlugForSeller(574, testDir)).toBe('acme');
  });

  it('a declarer with no local context.yaml that is not parked is unknown, so the seller resolves to null (never guesses)', async () => {
    // promote_label plus rebind_old_brand: the old brand is label-scoped and
    // present; the sub-brand's row is in index.yaml with no local context.
    await writeRegistry([
      { slug: 'acme', sellerIds: [574], coldStartedAt: OLD_CREATED },
      { slug: 'acme-zing', sellerIds: [574], coldStartedAt: SUB_CREATED },
    ]);
    await writeContext('acme', 'Acme');
    expect(await resolveBrandSlugForSeller(574, testDir)).toBeNull();

    // An unreadable context (a directory where the file should be) is unknown too.
    await mkdir(join(testDir, 'clients', 'acme-zing', 'context.yaml'), { recursive: true });
    expect(await resolveBrandSlugForSeller(574, testDir)).toBeNull();

    const { client, posts } = capturingClient();
    const result = await emitAdsCommitEvent(
      { operation: 'sp.update_keywords', legacySellerId: 574 },
      { dataDirOverride: testDir, client, env: {} },
    );
    expect(result).toEqual({ posted: false, reason: 'no_brand' });
    expect(posts).toHaveLength(0);
  });

  it('emitAdsCommitEvent posts to the old brand after a promote instead of skipping with no_brand', async () => {
    await writeRegistry([
      { slug: 'acme', sellerIds: [574], coldStartedAt: OLD_CREATED },
      { slug: 'acme-zing', sellerIds: [574], coldStartedAt: SUB_CREATED },
    ]);
    await writeContext('acme', null);
    await writeContext('acme-zing', 'Zing');
    const { client, posts } = capturingClient();
    const result = await emitAdsCommitEvent(
      { operation: 'sp.update_keywords', legacySellerId: 574, auditId: 'audit_p' },
      { dataDirOverride: testDir, client, env: {} },
    );
    expect(result).toEqual({ posted: true, id: 'evt_9', brand_slug: 'acme' });
    expect(posts[0]!.brand_slug).toBe('acme');
  });
});

describe('pickBrandForSeller (the gateway rule, gw#724)', () => {
  const f = (labelScoped: boolean, createdAt: string | null) => ({ labelScoped, createdAt });
  it('none or one declarer, unscoped preference, first-created among scoped', () => {
    expect(pickBrandForSeller(undefined, new Map())).toBeNull();
    expect(pickBrandForSeller(new Set(), new Map())).toBeNull();
    expect(pickBrandForSeller(new Set(['a']), new Map())).toBe('a');
    expect(
      pickBrandForSeller(new Set(['a', 'b']), new Map([['a', f(true, OLD_CREATED)], ['b', f(false, SUB_CREATED)]])),
    ).toBe('b');
    expect(
      pickBrandForSeller(new Set(['a', 'b']), new Map([['a', f(true, SUB_CREATED)], ['b', f(true, OLD_CREATED)]])),
    ).toBe('b');
    expect(
      pickBrandForSeller(new Set(['a', 'b']), new Map([['a', f(false, OLD_CREATED)], ['b', f(false, SUB_CREATED)]])),
    ).toBeNull();
    expect(
      pickBrandForSeller(new Set(['a', 'b']), new Map([['a', f(true, 'not a date')], ['b', f(true, OLD_CREATED)]])),
    ).toBeNull();
  });
});

describe('hasLabelScopedBinding', () => {
  it('counts a binding as label-scoped only with a retail_label or ads_label that names a value', () => {
    expect(hasLabelScopedBinding('brand_slug: a\n')).toBe(false);
    expect(hasLabelScopedBinding('binding:\n  kind: sub_brand\n  amazon_seller_id: A1\n')).toBe(false);
    expect(hasLabelScopedBinding('binding:\n  retail_label:\n    source: mws_items.Brand\n    value: Zing\n')).toBe(true);
    expect(hasLabelScopedBinding('binding:\n  ads_label:\n    source: campaign.Brand\n    value: Zing\n')).toBe(true);
    expect(hasLabelScopedBinding('binding:\n  ads_label:\n    source: campaign.Brand\n    value: "  "\n')).toBe(false);
    expect(hasLabelScopedBinding('binding: [unclosed\n')).toBe(false);
  });
});

describe('extractEntityIds', () => {
  it('collects conventional *Id keys from arrays and wrappers, deduped', () => {
    expect(
      extractEntityIds({
        keywords: [
          { keywordId: 1, campaignId: 'c1' },
          { keywordId: 2, campaignId: 'c1' },
        ],
      }),
    ).toEqual(['1', 'c1', '2']);
  });

  it('caps at ENTITY_IDS_CAP', () => {
    const body = Array.from({ length: 80 }, (_, i) => ({ keywordId: i }));
    expect(extractEntityIds(body)).toHaveLength(ENTITY_IDS_CAP);
  });

  it('ignores non-id keys and non-scalar values, tolerates junk', () => {
    expect(extractEntityIds({ bid: 1.2, name: 'x', keywordId: { nested: true } })).toEqual([]);
    expect(extractEntityIds(null)).toEqual([]);
    expect(extractEntityIds('string')).toEqual([]);
  });
});
