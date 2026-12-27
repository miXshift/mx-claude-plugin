/**
 * mx-ops#778: when Amazon refuses a write, the CLI says which item failed and
 * why, in text and in --json, and exits non-zero.
 *
 * The transport is the real `amazonRequest` and the real `toReportFailure`;
 * only the network edge is replaced. Each fixture is the body the gateway
 * sends, built the way the gateway builds it:
 *   - ads_write_refused on `POST /api/amazon/ads/call`: the route writes
 *     `{ ...result, ok: false, kind, source, retryable, friendly: summary }`
 *     (mx-gateway#769, src/routes/amazon-ads.ts), with `refusedItems` as
 *     `{ index, code, reason }` (src/amazon/ads-write-outcome.ts);
 *   - ads_write_refused on a proposal commit: the SpApiError extra of
 *     ads-proposal-service.ts (mx-gateway#770) at the top level;
 *   - listings_write_refused and inbound_write_failed: the SpApiError extras of
 *     listings-write-service.ts and inbound-write-service.ts (mx-gateway#777),
 *     top level like every other error extra the CLI reads (`drift`,
 *     `proposalStatus`);
 *   - preview `warnings?: string[]` on an Ads write result (mx-gateway#671).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Command } from 'commander';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { registerAdsCommands } from './ads.js';
import { registerDspCommands } from './dsp.js';
import { registerAmazonSpApiCommands } from './amazon-spapi.js';
import { track } from '../lib/telemetry/index.js';

const gateway = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();

vi.mock('../lib/amazon/reports.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/amazon/reports.js')>();
  return {
    ...actual,
    amazonRequest: (
      spec: Parameters<typeof actual.amazonRequest>[0],
      opts: Parameters<typeof actual.amazonRequest>[1],
    ) =>
      actual.amazonRequest(spec, {
        ...opts,
        apiBaseOverride: 'https://svc.test',
        tokenProvider: async () => 'tok',
        fetchImpl: ((url: string, init: RequestInit) => gateway(url, init)) as unknown as typeof fetch,
      }),
  };
});

vi.mock('../lib/telemetry/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/telemetry/index.js')>();
  return { ...actual, track: vi.fn(async () => {}) };
});

function buildProgram(): Command {
  const program = new Command();
  program.exitOverride();
  program.configureOutput({ writeOut: () => {}, writeErr: () => {} });
  program
    .option('--json', 'emit machine-readable JSON to stdout', false)
    .option('--data-dir <path>', 'override MIXSHIFT_DATA_DIR');
  registerAdsCommands(program);
  registerDspCommands(program);
  registerAmazonSpApiCommands(program.command('amazon'));
  return program;
}

async function run(...args: string[]): Promise<void> {
  await buildProgram().parseAsync(['node', 'mixshift', ...args]);
}

function reply(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

let out: string[];
let err: string[];
let exitCodeBefore: typeof process.exitCode;
let dataDir: string;
let dataDirBefore: string | undefined;

function json(): Record<string, unknown> {
  return JSON.parse(out.join(''));
}

function lastTrack(): Record<string, unknown> {
  const calls = vi.mocked(track).mock.calls;
  return calls[calls.length - 1]![0] as unknown as Record<string, unknown>;
}

beforeEach(async () => {
  vi.clearAllMocks();
  gateway.mockReset();
  out = [];
  err = [];
  exitCodeBefore = process.exitCode;
  process.exitCode = undefined;
  dataDirBefore = process.env.MIXSHIFT_DATA_DIR;
  dataDir = await mkdtemp(join(tmpdir(), 'mx-refused-'));
  process.env.MIXSHIFT_DATA_DIR = dataDir;
  vi.spyOn(process.stdout, 'write').mockImplementation((c: unknown): boolean => {
    out.push(String(c));
    return true;
  });
  vi.spyOn(process.stderr, 'write').mockImplementation((c: unknown): boolean => {
    err.push(String(c));
    return true;
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  process.exitCode = exitCodeBefore;
  if (dataDirBefore === undefined) delete process.env.MIXSHIFT_DATA_DIR;
  else process.env.MIXSHIFT_DATA_DIR = dataDirBefore;
  await rm(dataDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Fixtures: the gateway's answers
// ---------------------------------------------------------------------------

const ADV = '1000000000000000001';
const AUDIT = '62794bb8-0000-4000-8000-000000000001';

/** Two DSP video line items, both refused: the 2026-12-24 story. */
const DSP_REFUSED_400 = {
  ok: false,
  kind: 'ads_write_refused',
  source: 'amazon_rejected',
  retryable: false,
  friendly: '0 of 2 items applied; 2 refused. Nothing was changed at Amazon.',
  summary: '0 of 2 items applied; 2 refused. Nothing was changed at Amazon.',
  outcome: 'REFUSED',
  itemsApplied: 0,
  itemsRefused: 2,
  refusedItems: [
    { index: 0, code: 'INVALID_AUDIENCE', reason: 'Invalid Audience identifiers' },
    { index: 1, code: 'INVALID_ARGUMENT', reason: 'A video line item needs a completion rate tier' },
  ],
  operation: 'dsp.create_ad_groups',
  profileId: '3000000000000001',
  legacySellerId: 623,
  marketplaceId: 'ATVPDKIKX0DER',
  dryRun: false,
  itemsCount: 2,
  auditId: AUDIT,
  payload: {
    success: [],
    error: [
      { index: 0, errors: [{ errorCode: 'INVALID_AUDIENCE', message: 'Invalid Audience identifiers' }] },
      { index: 1, errors: [{ code: 'INVALID_ARGUMENT', message: 'A video line item needs a completion rate tier' }] },
    ],
  },
};

const DSP_ARGS = [
  'ads', 'call', 'dsp.create_ad_groups',
  '--legacy-seller-id', '623',
  '--path', `advertiserId=${ADV}`,
  '--body', '{"adGroups":[{"name":"v1"},{"name":"v2"}]}',
  '--commit',
];

const LISTINGS_REFUSED_400 = {
  ok: false,
  kind: 'listings_write_refused',
  source: 'amazon_rejected',
  retryable: false,
  message:
    'No SKU of this listings change was applied (0 of 2): 1 refused by Amazon as INVALID, 1 failed before or at the send. perSku carries each verdict (issues or detail). Nothing was changed at Amazon.',
  operation: 'listings.patch_listings_item',
  changeSetId: 'cs-0001',
  status: 'FAILED',
  mutatedAmazon: true,
  perSku: [
    {
      sku: 'ACME-RED-1',
      status: 'INVALID',
      auditId: 'child-1',
      submissionId: 'sub-1',
      issues: [
        {
          code: '90220',
          message: "'item_name' is required but not supplied.",
          severity: 'ERROR',
          attributeNames: ['item_name'],
        },
      ],
    },
    { sku: 'ACME-RED-2', status: 'ERROR', auditId: 'child-2', detail: 'IMAGE_FETCH_FAILED: could not download the image' },
  ],
};

const INBOUND_FAILED_400 = {
  ok: false,
  kind: 'inbound_write_failed',
  source: 'amazon_rejected',
  retryable: false,
  friendly: 'Amazon ended this operation FAILED. Nothing was applied.',
  operation: 'fulfillment_inbound.create_inbound_plan',
  auditId: 'inb-audit-1',
  operationId: 'op-123',
  operationStatus: 'FAILED',
  operationProblems: [
    {
      code: 'MissingPrep',
      message: 'Prep details are missing for one or more items.',
      details: 'msku ACME-RED-1',
      severity: 'ERROR',
    },
  ],
  outcome: 'FAILED',
};

// ---------------------------------------------------------------------------
// ads / dsp: ads_write_refused
// ---------------------------------------------------------------------------

describe('ads call --commit refused in full (ads_write_refused, DSP line items)', () => {
  it('text: names each refused item with Amazon code and reason, and exits non-zero', async () => {
    gateway.mockResolvedValueOnce(reply(400, DSP_REFUSED_400));
    await run(...DSP_ARGS);
    expect(process.exitCode).toBe(1);
    const text = err.join('');
    expect(text).toContain('0 of 2 items applied; 2 refused. Nothing was changed at Amazon.');
    expect(text).toContain('item 0: INVALID_AUDIENCE: Invalid Audience identifiers');
    expect(text).toContain('item 1: INVALID_ARGUMENT: A video line item needs a completion rate tier');
    expect(text).toContain(`audit: ${AUDIT}`);
    expect(text).toContain('Fix what is named above and preview again');
    expect(text).not.toContain('COMMITTED');
  });

  it('--json: the kind is ads_write_refused (never unknown) and refused_items carry code and reason', async () => {
    gateway.mockResolvedValueOnce(reply(400, DSP_REFUSED_400));
    await run('--json', ...DSP_ARGS);
    expect(process.exitCode).toBe(1);
    const j = json();
    expect(j).toMatchObject({
      status: 'error',
      failure_kind: 'ads_write_refused',
      source: 'amazon_rejected',
      retryable: false,
      summary: DSP_REFUSED_400.summary,
      audit_id: AUDIT,
      refused_items: DSP_REFUSED_400.refusedItems,
    });
    expect(j.unrecognized_kind).toBeUndefined();
  });

  it('telemetry records the kind (D5: never unknown) and a count, never Amazon reasons', async () => {
    gateway.mockResolvedValueOnce(reply(400, DSP_REFUSED_400));
    await run('--json', ...DSP_ARGS);
    const ev = lastTrack();
    expect(ev.error_class).toBe('ads_write_refused');
    expect(ev.payload).toMatchObject({ kind: 'ads_write_refused', refused_count: 2 });
    expect(ev.payload).not.toHaveProperty('unrecognized_kind');
    expect(JSON.stringify(ev)).not.toContain('Invalid Audience identifiers');
  });

  it('a proposal commit Amazon refused prints the reasons and the FAILED proposal', async () => {
    const proposal = {
      id: '11111111-2222-3333-4444-555555555555',
      status: 'APPROVED',
      operation: 'sp.update_campaigns',
      payloadHash: 'abcdef0123456789abcdef0123456789',
      itemsCount: 1,
      guard: { thresholdPct: 25, flagged: [] },
    };
    gateway
      .mockResolvedValueOnce(reply(200, { status: 'ok', proposal }))
      .mockResolvedValueOnce(
        reply(400, {
          ok: false,
          kind: 'ads_write_refused',
          source: 'amazon_rejected',
          retryable: false,
          message: '0 of 1 item applied; 1 refused. Nothing was changed at Amazon.',
          proposalId: proposal.id,
          proposalStatus: 'FAILED',
          auditId: AUDIT,
          outcome: 'REFUSED',
          summary: '0 of 1 item applied; 1 refused. Nothing was changed at Amazon.',
          itemsCount: 1,
          succeededCount: 0,
          failedCount: 1,
          refusedItems: [{ index: 0, code: 'budget', reason: 'too low' }],
        }),
      );
    await run('ads', 'proposals', 'commit', proposal.id);
    expect(process.exitCode).toBe(1);
    const text = err.join('');
    expect(text).toContain('item 0: budget: too low');
    expect(text).toContain(`proposal: ${proposal.id} (FAILED)`);
  });
});

describe('ads call --commit partly refused (PARTIAL, 200)', () => {
  const PARTIAL = {
    ok: true,
    summary: '1 of 2 items applied; 1 refused. Only the applied items changed at Amazon.',
    outcome: 'PARTIAL',
    itemsApplied: 1,
    itemsRefused: 1,
    refusedItems: [{ index: 1, code: 'INVALID_ARGUMENT', reason: 'Keyword is invalid' }],
    operation: 'sp.create_keywords',
    profileId: 'p1',
    legacySellerId: 623,
    marketplaceId: 'ATVPDKIKX0DER',
    dryRun: false,
    itemsCount: 2,
    auditId: AUDIT,
    payload: { keywords: { success: [{ index: 0, keywordId: 'K1' }], error: [{ index: 1 }] } },
  };
  const ARGS = ['ads', 'call', 'sp.create_keywords', '--legacy-seller-id', '623', '--body', '{"keywords":[{},{}]}', '--commit'];

  it('text: the summary and the refused item replace "check the arrays below"', async () => {
    gateway.mockResolvedValueOnce(reply(200, PARTIAL));
    await run(...ARGS);
    expect(process.exitCode).toBeUndefined();
    const text = err.join('');
    expect(text).toContain(PARTIAL.summary);
    expect(text).toContain('item 1: INVALID_ARGUMENT: Keyword is invalid');
  });

  it('--json: summary, outcome and refused_items', async () => {
    gateway.mockResolvedValueOnce(reply(200, PARTIAL));
    await run('--json', ...ARGS);
    expect(json()).toMatchObject({
      status: 'ok',
      summary: PARTIAL.summary,
      outcome: 'PARTIAL',
      refused_items: PARTIAL.refusedItems,
    });
  });

  it('a 200 with outcome REFUSED (a gateway older than #769) still exits non-zero and lists the reasons', async () => {
    const { ok: _ok, kind: _kind, source: _source, retryable: _retryable, friendly: _friendly, ...result } = DSP_REFUSED_400;
    gateway.mockResolvedValueOnce(reply(200, { ...result, ok: true }));
    await run(...DSP_ARGS);
    expect(process.exitCode).toBe(1);
    expect(err.join('')).toContain('item 0: INVALID_AUDIENCE: Invalid Audience identifiers');
  });
});

// ---------------------------------------------------------------------------
// Preview warnings[] in both output modes
// ---------------------------------------------------------------------------

describe('preview warnings', () => {
  const LOCATION_WARNING =
    'A video line item needs a positive LOCATION target before it can deliver: add one with dsp.create_targets.';
  const DRY = {
    ok: true,
    operation: 'dsp.create_ad_groups',
    profileId: 'p1',
    legacySellerId: 623,
    marketplaceId: 'ATVPDKIKX0DER',
    dryRun: true,
    itemsCount: 2,
    auditId: AUDIT,
    preview: { adGroups: [{}, {}] },
    warnings: [LOCATION_WARNING],
  };
  const ARGS = ['ads', 'call', 'dsp.create_ad_groups', '--legacy-seller-id', '623', '--path', `advertiserId=${ADV}`, '--body', '{"adGroups":[{},{}]}'];

  it('ads call dry run, text: each warning is printed', async () => {
    gateway.mockResolvedValueOnce(reply(200, DRY));
    await run(...ARGS);
    expect(err.join('')).toContain(`warning: ${LOCATION_WARNING}`);
  });

  it('ads call dry run, --json: warnings[] is in the output', async () => {
    gateway.mockResolvedValueOnce(reply(200, DRY));
    await run('--json', ...ARGS);
    expect(json()).toMatchObject({ status: 'ok', dry_run: true, warnings: [LOCATION_WARNING] });
  });

  const AG = '3000000000000000006';
  const DELETE_WARNING = 'This removes the last open-exchange supply target of line item 3000000000000000006.';
  function wireSupply(): void {
    gateway.mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init.body)) as { operation: string };
      if (body.operation === 'dsp.query_targets') {
        return reply(200, {
          ok: true,
          operation: body.operation,
          profileId: 'p1',
          legacySellerId: 574,
          marketplaceId: null,
          payload: {
            targets: [
              { adGroupId: AG, targetId: 'keep', targetType: 'INVENTORY_SOURCE', targetDetails: { inventorySourceTarget: { inventorySourceType: 'AMAZON' } } },
              { adGroupId: AG, targetId: 'x1', targetType: 'INVENTORY_SOURCE', targetDetails: { inventorySourceTarget: { inventorySourceType: 'THIRD_PARTY_EXCHANGE' } } },
            ],
          },
        });
      }
      return reply(200, {
        ok: true,
        operation: body.operation,
        profileId: 'p1',
        legacySellerId: 574,
        marketplaceId: null,
        dryRun: true,
        itemsCount: 1,
        auditId: 'audit-123',
        preview: {},
        warnings: [DELETE_WARNING],
      });
    });
  }

  it('dsp supply-preset dry run, text: the preview warning is printed', async () => {
    wireSupply();
    await run('dsp', 'supply-preset', AG, '--advertiser-id', ADV, '--legacy-seller-id', '574', '--out-dir', dataDir);
    expect(process.exitCode).toBeUndefined();
    expect(out.join('')).toContain(`warning: ${DELETE_WARNING}`);
  });

  it('dsp supply-preset dry run, --json: each preview carries its warnings', async () => {
    wireSupply();
    await run('--json', 'dsp', 'supply-preset', AG, '--advertiser-id', ADV, '--legacy-seller-id', '574', '--out-dir', dataDir);
    const j = json() as { previews: Array<{ warnings?: string[] }> };
    expect(j.previews[0]!.warnings).toEqual([DELETE_WARNING]);
  });

  const INBOUND_DRY = {
    ok: true,
    dryRun: true,
    operation: 'fulfillment_inbound.create_inbound_plan',
    amazonSellerId: 'A1SELLER',
    legacySellerId: 71,
    marketplaceId: 'ATVPDKIKX0DER',
    previewId: 'pv-1',
    warnings: ['No name was given: the plan gets a generated one.'],
  };

  it('amazon call (SP-API) dry run, text: the warning is printed above the answer', async () => {
    gateway.mockResolvedValueOnce(reply(200, INBOUND_DRY));
    await run('amazon', 'call', 'fulfillment_inbound.create_inbound_plan', '--body', '{"items":[]}');
    expect(err.join('')).toContain('warning: No name was given: the plan gets a generated one.');
  });

  it('amazon call (SP-API) dry run, --json: warnings[] at the top level', async () => {
    gateway.mockResolvedValueOnce(reply(200, INBOUND_DRY));
    await run('--json', 'amazon', 'call', 'fulfillment_inbound.create_inbound_plan', '--body', '{"items":[]}');
    expect(json()).toMatchObject({ status: 'ok', warnings: INBOUND_DRY.warnings });
  });
});

// ---------------------------------------------------------------------------
// amazon call (SP-API): listings_write_refused and inbound_write_failed
// ---------------------------------------------------------------------------

describe('amazon call: listings_write_refused', () => {
  const ARGS = [
    'amazon', 'call', 'listings.patch_listings_item',
    '--legacy-seller-id', '71',
    '--commit', '--change-set-id', 'cs-0001', '--approved-change-set-hash', 'h1',
  ];

  it('text: each SKU with Amazon issue code and message, or the send detail; exits non-zero', async () => {
    gateway.mockResolvedValueOnce(reply(400, LISTINGS_REFUSED_400));
    await run(...ARGS);
    expect(process.exitCode).toBe(1);
    const text = err.join('');
    expect(text).toContain("SKU ACME-RED-1 (INVALID): [ERROR] 90220: 'item_name' is required but not supplied. (attributes: item_name)");
    expect(text).toContain('SKU ACME-RED-2 (ERROR): IMAGE_FETCH_FAILED: could not download the image');
    expect(text).toContain('change set: cs-0001');
  });

  it('--json: per_sku with issues', async () => {
    gateway.mockResolvedValueOnce(reply(400, LISTINGS_REFUSED_400));
    await run('--json', ...ARGS);
    expect(process.exitCode).toBe(1);
    const j = json();
    expect(j).toMatchObject({
      failure_kind: 'listings_write_refused',
      change_set_id: 'cs-0001',
      per_sku: [
        {
          sku: 'ACME-RED-1',
          status: 'INVALID',
          issues: [{ code: '90220', severity: 'ERROR', attribute_names: ['item_name'] }],
        },
        { sku: 'ACME-RED-2', status: 'ERROR', detail: 'IMAGE_FETCH_FAILED: could not download the image' },
      ],
    });
    expect(j.unrecognized_kind).toBeUndefined();
  });
});

describe('amazon call: inbound_write_failed', () => {
  const ARGS = [
    'amazon', 'call', 'fulfillment_inbound.create_inbound_plan',
    '--body', '{"items":[]}', '--commit', '--idempotency-key', 'plan-2026-12-26',
  ];

  it('text: each operation problem with Amazon code, message and details; exits non-zero', async () => {
    gateway.mockResolvedValueOnce(reply(400, INBOUND_FAILED_400));
    await run(...ARGS);
    expect(process.exitCode).toBe(1);
    const text = err.join('');
    expect(text).toContain('problem: [ERROR] MissingPrep: Prep details are missing for one or more items. (msku ACME-RED-1)');
    expect(text).toContain('operation: op-123 (FAILED)');
  });

  it('--json: operation_problems', async () => {
    gateway.mockResolvedValueOnce(reply(400, INBOUND_FAILED_400));
    await run('--json', ...ARGS);
    expect(json()).toMatchObject({
      failure_kind: 'inbound_write_failed',
      operation_id: 'op-123',
      operation_status: 'FAILED',
      operation_problems: [
        { code: 'MissingPrep', severity: 'ERROR', message: 'Prep details are missing for one or more items.', details: 'msku ACME-RED-1' },
      ],
    });
  });
});

describe('DSP product category names on a line item write', () => {
  const CATEGORIES = [
    {
      index: 0,
      name: 'Prospecting',
      categories: [{ id: '7001', name: 'Sports Nutrition', parentId: '70', parentName: 'Sports & Outdoors' }],
      summary: 'Sports & Outdoors > Sports Nutrition (7001)',
    },
  ];
  const reply200 = (dryRun: boolean) =>
    reply(200, {
      ok: true,
      operation: 'dsp.create_ad_groups',
      profileId: '1',
      legacySellerId: 2,
      marketplaceId: null,
      dryRun,
      itemsCount: 1,
      auditId: 'a1',
      productCategories: [...CATEGORIES, { index: 'bad' }, null],
      ...(dryRun ? { preview: {} } : { payload: {} }),
    });
  const args = ['ads', 'call', 'dsp.create_ad_groups', '--profile-id', '1', '--path', 'advertiserId=9', '--body', '{"adGroups":[{}]}'];

  it('names them on the preview, in text and in --json', async () => {
    gateway.mockImplementation(async () => reply200(true));
    await run(...args);
    expect(err.join('')).toContain('product categories, item 0 (Prospecting): Sports & Outdoors > Sports Nutrition (7001)');
    out = [];
    await run('--json', ...args);
    expect(json().product_categories).toEqual(CATEGORIES);
  });

  it('keeps a name with a line break on one line, and passes an unknown name as null', async () => {
    const item = { index: 0, name: 'A\n✓ applied', categories: [{ id: '9' }], summary: 'name not found (9)' };
    gateway.mockImplementation(async () =>
      reply(200, { ok: true, operation: 'dsp.create_ad_groups', profileId: '1', dryRun: true, preview: {}, productCategories: [item] }),
    );
    await run(...args);
    expect(err.join('')).toContain('item 0 (A ✓ applied): name not found (9)');
    out = [];
    await run('--json', ...args);
    expect(json().product_categories).toMatchObject([{ categories: [{ id: '9', name: null, parentId: null, parentName: null }] }]);
  });

  it('names them on the commit', async () => {
    gateway.mockImplementation(async () => reply200(false));
    await run(...args, '--commit');
    expect(err.join('')).toContain('Sports & Outdoors > Sports Nutrition (7001)');
  });
});
