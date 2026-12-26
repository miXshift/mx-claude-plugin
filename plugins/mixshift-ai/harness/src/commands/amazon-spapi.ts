/**
 * `mixshift amazon operations` / `mixshift amazon call` — the generic SP-API
 * call surface. Sibling of the report and pricing subcommands; covers the
 * long tail of read operations (catalog lookups, FBA inventory, order
 * metrics, finances, orders search, offer depth, listings state, Data Kiosk,
 * vendor POs) through the service's curated operation catalog.
 *
 * Command shape:
 *   amazon operations [--family <name>]     browse what is callable
 *   amazon call <operation> [selectors] [--query k=v ...] [--path k=v ...]
 *                            [--body-file <f> | --body <json>]
 *   amazon call listings.patch_listings_item --path sku=<sku> --change-set-file <f>
 *                            preview a listing change set (nothing reaches Amazon)
 *   amazon call listings.patch_listings_item --path sku=<sku> --commit
 *                            --change-set-id <id> --approved-change-set-hash <h>
 *                            commit the previewed change set
 *
 * A listing write's change set, mode, change set id and hash are top-level
 * fields on the service call, never under `body` (mx-ops#295). The change set
 * is checked against the service's limits before it is sent (1 to 10 items,
 * at most 20 patches per item, no keys beside `items`), and a body envelope's
 * mode must agree with --commit.
 *
 * Discovery-first: run `amazon operations` and read the `notes` column before
 * calling — it carries required params, PascalCase gotchas on v0 operations,
 * caps, and body shapes. Every call is a single fast request/response (Data
 * Kiosk's wait happens by re-calling data_kiosk.get_query), so this surface
 * needs no start/poll/get split for chat hosts.
 *
 * Exit / telemetry contract matches amazon.ts: handlers set process.exitCode
 * and return; telemetry captures operation id + duration + outcome only,
 * never the payload (it can carry seller-level business data).
 */

import type { Command } from 'commander';
import { readFile } from 'node:fs/promises';
import {
  isListingsWriteOperation,
  listOperations,
  spapiCall,
  type SpApiCallInput,
  type SpApiOperationView,
  type SpApiQueryValue,
} from '../lib/amazon/spapi-call.js';
import {
  isReportFailure,
  exitCodeForKind,
  failureContractJson,
  failureContractLines,
  failureContractTelemetry,
  parseWarnings,
  warningLines,
  type ReportFailure,
} from '../lib/amazon/reports.js';
import { track, EventName } from '../lib/telemetry/index.js';
import {
  keyValueOption,
  merchantTokenOption,
  MERCHANT_TOKEN_SELLER_ID_HELP,
} from '../lib/cli/option-parsers.js';
import { parseJsonLossless } from '../lib/cli/json-lossless.js';

interface RootOptions {
  json?: boolean;
  dataDir?: string;
}

export function registerAmazonSpApiCommands(amazon: Command): void {
  registerOperations(amazon);
  registerCall(amazon);
}

// ---------------------------------------------------------------------------
// amazon operations
// ---------------------------------------------------------------------------

function registerOperations(amazon: Command): void {
  amazon
    .command('operations')
    .alias('ops')
    .description(
      'Browse the directly callable SP-API operations (beyond reports and pricing). ' +
        'Read the notes before calling: they carry required params and gotchas.',
    )
    .option('--family <name>', 'filter to one family (e.g. "Data Kiosk", "Catalog Items")')
    .action(async (opts: { family?: string }, cmd: Command) => {
      const root = cmd.optsWithGlobals<RootOptions>();
      const startedAt = Date.now();
      try {
        const result = await listOperations(opts.family, { dataDirOverride: root.dataDir });
        if (isReportFailure(result)) {
          await trackSpApi(EventName.AmazonSpApiOperationsListed, 'failed', startedAt, root.dataDir, {
            kind: result.kind,
          });
          return emitFailure(result, !!root.json);
        }
        await trackSpApi(EventName.AmazonSpApiOperationsListed, 'ok', startedAt, root.dataDir, {
          count: result.operations.length,
          ...(opts.family ? { family: opts.family } : {}),
        });
        if (root.json) {
          writeJson({ status: 'ok', count: result.operations.length, operations: result.operations });
        } else {
          process.stderr.write(`\n✓ ${result.operations.length} operation(s)\n\n`);
          process.stdout.write(renderOperations(result.operations) + '\n');
        }
        return;
      } catch (err) {
        emitError(err, !!root.json);
      }
    });
}

// ---------------------------------------------------------------------------
// amazon call <operation>
// ---------------------------------------------------------------------------

interface CallCliOptions {
  sellerId?: string;
  legacySellerId?: string;
  marketplace?: string;
  query: Record<string, string>;
  path: Record<string, string>;
  bodyFile?: string;
  body?: string;
  commit?: boolean;
  previewId?: string;
  approvedQuoteHash?: string;
  idempotencyKey?: string;
  changeSetFile?: string;
  changeSet?: string;
  changeSetId?: string;
  approvedChangeSetHash?: string;
}

/** The fields of a guarded listing write, as the service reads them: top-level
 *  on the call, never under `body` (mx-ops#295). */
type ListingsWriteFields = Pick<
  SpApiCallInput,
  'changeSet' | 'mode' | 'changeSetId' | 'approvedChangeSetHash'
>;

const LISTINGS_ENVELOPE_KEYS = ['changeSet', 'mode', 'changeSetId', 'approvedChangeSetHash'] as const;

/** The service's change set limits (its call schema: `changeSet` is a strict
 *  `{ items }`, 1 to 10 items, each `{ sku, productType, patches }` with at
 *  most 20 patches). Checked here so a change set the service would refuse is
 *  never sent, and named in --help (mx-ops#295, QA F3). */
export const LISTINGS_CHANGE_SET_MAX_ITEMS = 10;
export const LISTINGS_CHANGE_SET_MAX_PATCHES = 20;

const CHANGE_SET_LIMITS_TEXT =
  `a change set is { "items": [ { "sku", "productType", "patches": [...] } ] } with ` +
  `1 to ${LISTINGS_CHANGE_SET_MAX_ITEMS} items and at most ${LISTINGS_CHANGE_SET_MAX_PATCHES} patches per item; ` +
  `no other top-level keys`;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim() !== '';
}

/** Refuse, before anything is sent, a change set the service's schema would
 *  refuse. Throws with the reason and the limits. */
export function validateListingsChangeSet(changeSet: unknown): void {
  const refuse = (why: string): never => {
    throw new Error(`Change set refused: ${why}. ${capitalize(CHANGE_SET_LIMITS_TEXT)}. Nothing was sent.`);
  };
  if (!isPlainObject(changeSet)) {
    refuse(`it must be a JSON object, not ${changeSet === null ? 'null' : Array.isArray(changeSet) ? 'an array' : typeof changeSet}`);
  }
  const cs = changeSet as Record<string, unknown>;
  const extra = Object.keys(cs).filter((k) => k !== 'items');
  if (extra.length > 0) {
    refuse(`unexpected top-level key(s) ${extra.map((k) => JSON.stringify(k)).join(', ')}`);
  }
  if (!Object.hasOwn(cs, 'items')) refuse('it has no "items" list');
  const items = cs.items;
  if (!Array.isArray(items)) refuse('"items" must be a list');
  const list = items as unknown[];
  if (list.length === 0) refuse('"items" is empty');
  if (list.length > LISTINGS_CHANGE_SET_MAX_ITEMS) {
    refuse(
      `it has ${list.length} items; split it into change sets of at most ${LISTINGS_CHANGE_SET_MAX_ITEMS} and preview each`,
    );
  }
  list.forEach((item, i) => {
    const at = `items[${i}]`;
    if (!isPlainObject(item)) refuse(`${at} must be an object`);
    const it = item as Record<string, unknown>;
    if (!isNonEmptyString(it.sku)) refuse(`${at} needs a "sku"`);
    if (!isNonEmptyString(it.productType)) refuse(`${at} needs a "productType"`);
    if (!Array.isArray(it.patches)) refuse(`${at} needs a "patches" list`);
    const patches = it.patches as unknown[];
    if (patches.length > LISTINGS_CHANGE_SET_MAX_PATCHES) {
      refuse(`${at} has ${patches.length} patches; the most is ${LISTINGS_CHANGE_SET_MAX_PATCHES}`);
    }
  });
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Build the listing-write fields for listings.patch_listings_item.
 *
 *  The change set may come from --change-set / --change-set-file, or from
 *  --body / --body-file, which is where callers put it before this fix (and
 *  where the service silently dropped it). A body holding any of the envelope
 *  keys (changeSet, mode, changeSetId, approvedChangeSetHash) is read as that
 *  envelope; any other body is the change set itself. Either way the result is
 *  sent top-level and nothing goes out under `body`.
 *
 *  Throws (before anything is sent) when the flags cannot make a valid call. */
function listingsWriteFields(
  operation: string,
  opts: CallCliOptions,
  body: unknown,
  changeSetFromFlag: unknown,
): ListingsWriteFields {
  if (opts.previewId || opts.approvedQuoteHash) {
    throw new Error(
      `${operation} commits by --change-set-id and --approved-change-set-hash; --preview-id and --approved-quote-hash belong to FBA inbound writes. Nothing was sent.`,
    );
  }
  if (changeSetFromFlag !== undefined && body !== undefined) {
    throw new Error(
      'Pass the change set once: --change-set / --change-set-file, or --body / --body-file, not both. Nothing was sent.',
    );
  }

  let changeSet = changeSetFromFlag;
  let changeSetId = opts.changeSetId;
  let approvedChangeSetHash = opts.approvedChangeSetHash;
  let envelopeMode: unknown;
  if (body !== undefined) {
    const envelope =
      isPlainObject(body) && LISTINGS_ENVELOPE_KEYS.some((k) => Object.hasOwn(body, k));
    if (envelope) {
      const extra = Object.keys(body).filter(
        (k) => !(LISTINGS_ENVELOPE_KEYS as readonly string[]).includes(k),
      );
      if (extra.length > 0) {
        throw new Error(
          `The body holds { ${LISTINGS_ENVELOPE_KEYS.join(', ')} } and nothing else; unexpected key(s) ${extra.map((k) => JSON.stringify(k)).join(', ')}. Nothing was sent.`,
        );
      }
      if (Object.hasOwn(body, 'mode') && body.mode !== 'preview' && body.mode !== 'commit') {
        throw new Error(
          `The body's "mode" must be "preview" or "commit", not ${JSON.stringify(body.mode)}. Nothing was sent.`,
        );
      }
      changeSet = body.changeSet;
      envelopeMode = body.mode;
      if (!changeSetId && typeof body.changeSetId === 'string') changeSetId = body.changeSetId;
      if (!approvedChangeSetHash && typeof body.approvedChangeSetHash === 'string') {
        approvedChangeSetHash = body.approvedChangeSetHash;
      }
    } else {
      changeSet = body;
    }
  }

  if (!opts.commit) {
    if (envelopeMode === 'commit' || changeSetId || approvedChangeSetHash) {
      throw new Error(
        `A change set id or hash means a commit: add --commit to commit the previewed change set, or drop them to preview. Nothing was sent.`,
      );
    }
    if (changeSet === undefined) {
      throw new Error(
        `${operation} previews a change set first: pass it with --change-set-file <file> (or --change-set <json>). Nothing was sent.`,
      );
    }
    validateListingsChangeSet(changeSet);
    return { changeSet, mode: 'preview' };
  }

  if (envelopeMode === 'preview') {
    throw new Error(
      `The body says "mode": "preview" but --commit was given. Drop --commit to preview, or set "mode": "commit" (or leave it out) to commit. Nothing was sent.`,
    );
  }
  if (!changeSetId || !approvedChangeSetHash) {
    throw new Error(
      `--commit on ${operation} needs --change-set-id and --approved-change-set-hash, both from the preview of the same change set. Nothing was sent.`,
    );
  }
  if (changeSet !== undefined) {
    throw new Error(
      'A commit sends the previewed change set by its id and hash, not the change set again: drop --change-set / --body for the commit. Nothing was sent.',
    );
  }
  return { mode: 'commit', changeSetId, approvedChangeSetHash };
}

function registerCall(amazon: Command): void {
  amazon
    .command('call <operation>')
    .description(
      'Execute one cataloged SP-API operation. Run `amazon operations` first for the ' +
        'operation id and its parameter notes. Guarded write operations (FBA inbound ' +
        'shipments, listings.patch_listings_item) preview by default; only --commit sends one to Amazon. ' +
        `A listings change set holds 1 to ${LISTINGS_CHANGE_SET_MAX_ITEMS} items (split more SKUs into several ` +
        `change sets) and at most ${LISTINGS_CHANGE_SET_MAX_PATCHES} patches per item; the CLI refuses one outside ` +
        'these limits before sending. With --body / --body-file the body is the change set, or ' +
        '{ changeSet, mode, changeSetId, approvedChangeSetHash } with nothing else, and its mode must agree with --commit.',
    )
    .option('--seller-id <id>', MERCHANT_TOKEN_SELLER_ID_HELP, merchantTokenOption('--seller-id'))
    .option(
      '--legacy-seller-id <id>',
      'exact per-marketplace seller record id (authoritative disambiguator)',
    )
    .option('--marketplace <m>', 'country code (US, UK, ...) or raw marketplaceId')
    .option(
      '--query <k=v>',
      'query param per the operation notes (repeatable; csv values pass through)',
      keyValueOption('--query', { bodyFlag: '--body' }),
      {},
    )
    .option(
      '--path <k=v>',
      'path placeholder, e.g. --path asin=B0CV4JLCVZ (repeatable)',
      keyValueOption('--path', { bodyFlag: '--body' }),
      {},
    )
    .option('--body-file <file>', 'JSON request body from a file (body-required operations)')
    .option('--body <json>', 'inline JSON request body (small payloads; prefer --body-file)')
    .option(
      '--commit',
      'guarded write operations only: send it to Amazon. Without it a write is a dry run ' +
        '(a preview, for a step that commits a fee) and nothing is sent.',
    )
    .option('--preview-id <id>', 'with --commit on a fee-committing step: the preview id from its dry run')
    .option(
      '--approved-quote-hash <hash>',
      'with --commit on a fee-committing step: the quoteHash from that same preview',
    )
    .option(
      '--idempotency-key <key>',
      'with --commit: your own key (8-128 letters, digits, . : - _). A resend with the same key ' +
        'replays the first commit and is never sent to Amazon twice.',
    )
    .option(
      '--change-set-file <file>',
      `listings.patch_listings_item: JSON change set to preview, from a file (${CHANGE_SET_LIMITS_TEXT})`,
    )
    .option(
      '--change-set <json>',
      `listings.patch_listings_item: inline JSON change set to preview (same limits as --change-set-file)`,
    )
    .option(
      '--change-set-id <id>',
      'listings.patch_listings_item with --commit: the change set id from its preview',
    )
    .option(
      '--approved-change-set-hash <hash>',
      'listings.patch_listings_item with --commit: the change set hash from that same preview',
    )
    .action(async (operation: string, opts: CallCliOptions, cmd: Command) => {
      const root = cmd.optsWithGlobals<RootOptions>();
      const startedAt = Date.now();
      try {
        let body: unknown;
        if (opts.bodyFile && opts.body) {
          return emitError(new Error('Pass --body-file or --body, not both.'), !!root.json);
        }
        // Lossless: an unquoted id above 2^53 is sent as its exact digits (mx-ops#694).
        if (opts.bodyFile) {
          body = parseJsonLossless(await readFile(opts.bodyFile, 'utf8'));
        } else if (opts.body) {
          body = parseJsonLossless(opts.body);
        }
        if (opts.changeSetFile && opts.changeSet) {
          return emitError(
            new Error('Pass --change-set-file or --change-set, not both.'),
            !!root.json,
          );
        }
        let changeSetFromFlag: unknown;
        if (opts.changeSetFile) {
          changeSetFromFlag = JSON.parse(await readFile(opts.changeSetFile, 'utf8'));
        } else if (opts.changeSet) {
          changeSetFromFlag = JSON.parse(opts.changeSet);
        }

        // Guarded listing writes: the change set and mode go top-level on the
        // call (mx-ops#295), so `body` is consumed here and never sent.
        let listingsWrite: ListingsWriteFields | undefined;
        if (isListingsWriteOperation(operation)) {
          try {
            listingsWrite = listingsWriteFields(operation, opts, body, changeSetFromFlag);
          } catch (err) {
            return emitError(err, !!root.json);
          }
          body = undefined;
        } else if (
          changeSetFromFlag !== undefined ||
          opts.changeSetId ||
          opts.approvedChangeSetHash
        ) {
          return emitError(
            new Error(
              `--change-set, --change-set-file, --change-set-id and --approved-change-set-hash are for listings.patch_listings_item only, not ${operation}. Nothing was sent.`,
            ),
            !!root.json,
          );
        }

        if (opts.commit && !opts.idempotencyKey && !listingsWrite) {
          return emitError(
            new Error(
              '--commit needs --idempotency-key <key> (8-128 letters, digits, . : - _), so a resend of a lost answer replays the first commit instead of sending it twice. Nothing was sent.',
            ),
            !!root.json,
          );
        }
        if (
          !opts.commit &&
          (opts.previewId || opts.approvedQuoteHash || opts.idempotencyKey)
        ) {
          return emitError(
            new Error(
              '--preview-id, --approved-quote-hash and --idempotency-key belong on a commit: add --commit, or drop them for a dry run. Nothing was sent.',
            ),
            !!root.json,
          );
        }

        const input: SpApiCallInput = {
          operation,
          amazonSellerId: opts.sellerId,
          legacySellerId: opts.legacySellerId,
          marketplace: opts.marketplace,
          pathParams: opts.path,
          query: opts.query as Record<string, SpApiQueryValue>,
          ...(body !== undefined ? { body } : {}),
          // A listing write commits by mode, id and hash; dryRun is the FBA
          // inbound commit switch and is never sent with it.
          ...(listingsWrite ?? {}),
          ...(opts.commit && !listingsWrite ? { dryRun: false as const } : {}),
          ...(opts.previewId ? { previewId: opts.previewId } : {}),
          ...(opts.approvedQuoteHash ? { approvedQuoteHash: opts.approvedQuoteHash } : {}),
          ...(opts.idempotencyKey ? { idempotencyKey: opts.idempotencyKey } : {}),
        };
        const result = await spapiCall(input, { dataDirOverride: root.dataDir });
        if (isReportFailure(result)) {
          await trackSpApi(EventName.AmazonSpApiCalled, 'failed', startedAt, root.dataDir, {
            operation,
            kind: result.kind,
            ...(result.httpStatus ? { http_status: result.httpStatus } : {}),
            // Amazon's OWN error code. The whole point: (operation,
            // amazon_error_code) recurring across users is a catalog-gap
            // signature. The CODE and not the message, because it is
            // low-cardinality and carries no seller/order/ASIN identifiers.
            ...(result.amazonErrorCode ? { amazon_error_code: result.amazonErrorCode } : {}),
            ...(result.amazonStatus ? { amazon_status: result.amazonStatus } : {}),
            // Contract drift: the service sent a `kind` this build does not
            // know, so the class above came from the status, not the wire.
            // Recording the raw value keeps the drift visible (mx-ops#43).
            ...(result.unrecognizedKind
              ? { unrecognized_kind: result.unrecognizedKind }
              : {}),
            // Which parameters the caller SUPPLIED, by NAME only, never value
            // (mx-ops#70). Same privacy reasoning already used above for
            // amazon_error_code: names are low-cardinality and carry no
            // seller/order/ASIN identifiers, while values are exactly the
            // seller-level business data this file refuses to send.
            //
            // Earns its place because the most useful question about a repeated
            // rejection is "was a required parameter missing", and nothing in
            // this payload could answer it. On 2026-09-18 a caller sent 621
            // identical rejected listings.get_listings_item calls over 2h35m and
            // we could not tell whether our own operation catalog had led it to
            // build them that way; by the time anyone looked, the gateway's
            // Railway logs (which DO carry Amazon's detail) had aged out.
            //
            // Sorted so the same shape produces the same array, which makes
            // (operation, query_keys) groupable as a signature.
            //
            // Body keys are deliberately NOT included: a body can carry dynamic
            // keys that are themselves customer data (listing attribute names),
            // which query and path parameters cannot.
            ...(input.query && Object.keys(input.query).length > 0
              ? { query_keys: Object.keys(input.query).sort() }
              : {}),
            ...(input.pathParams && Object.keys(input.pathParams).length > 0
              ? { path_keys: Object.keys(input.pathParams).sort() }
              : {}),
            // The gateway contract (mx-ops#144): who acts, and whether the same
            // call can succeed later. Enums and a flag; never the fix text.
            ...failureContractTelemetry(result),
            ...(result.requestOutcome ? { request_outcome: result.requestOutcome } : {}),
          });
          return emitFailure(result, !!root.json);
        }
        // A commit the service answered 200 can still have ended FAILED,
        // UNCERTAIN or PENDING. Only DONE (and a still-running ACCEPTED /
        // IN_PROGRESS) is a success; never log or exit the others as one.
        const commitOutcome =
          opts.commit && result.write ? String(result.write.outcome ?? '') : '';
        if (commitOutcome === 'FAILED' || commitOutcome === 'UNCERTAIN' || commitOutcome === 'PENDING') {
          const uncertain = commitOutcome !== 'FAILED';
          await trackSpApi(EventName.AmazonSpApiCalled, 'failed', startedAt, root.dataDir, {
            operation,
            kind: uncertain ? 'commit_uncertain' : 'commit_failed',
            write_outcome: commitOutcome,
          });
          if (root.json) {
            writeJson({
              status: uncertain ? 'uncertain' : 'failed',
              operation: result.operation,
              amazon_seller_id: result.amazonSellerId,
              legacy_seller_id: result.legacySellerId,
              marketplace_id: result.marketplaceId,
              write: result.write,
            });
          } else {
            process.stderr.write(
              uncertain
                ? `\n? ${result.operation}: the outcome is unknown (${commitOutcome}). Do not send it as a new request: resend the same command with the same --idempotency-key, or read the plan.\n\n`
                : `\n✗ ${result.operation}: Amazon did not apply it (FAILED).\n\n`,
            );
            process.stdout.write(JSON.stringify(result.write, null, 2) + '\n');
          }
          process.exitCode = uncertain ? 21 : 1;
          return;
        }
        // Beta richness (feedback #10): stamp the resolved merchant/marketplace
        // identifiers so SP-API usage can be sliced by seller/marketplace, not
        // just operation. Mirrors the JSON output below; never the payload
        // (Amazon's response body carries seller-level data).
        await trackSpApi(EventName.AmazonSpApiCalled, 'ok', startedAt, root.dataDir, {
          operation,
          ...(result.amazonSellerId ? { amazon_seller_id: result.amazonSellerId } : {}),
          ...(result.legacySellerId ? { legacy_seller_id: result.legacySellerId } : {}),
          ...(result.marketplaceId ? { marketplace_id: result.marketplaceId } : {}),
          ...(result.write ? { write_mode: opts.commit ? 'commit' : 'dry_run' } : {}),
        });
        // The gateway's own notes on a write preview or commit: in both output
        // modes, at the top level, not only inside the write answer.
        const warnings = parseWarnings(result.write?.warnings);
        if (root.json) {
          writeJson({
            status: 'ok',
            operation: result.operation,
            amazon_seller_id: result.amazonSellerId,
            legacy_seller_id: result.legacySellerId,
            marketplace_id: result.marketplaceId,
            ...(warnings ? { warnings } : {}),
            payload: result.payload,
            ...(result.write ? { write: result.write } : {}),
          });
        } else {
          process.stderr.write(
            `\n✓ ${result.operation} (${result.amazonSellerId} / ${result.marketplaceId})\n` +
              warningLines(warnings).map((l) => `${l}\n`).join('') +
              '\n',
          );
          process.stdout.write(
            JSON.stringify(result.write ?? result.payload, null, 2) + '\n',
          );
        }
        return;
      } catch (err) {
        emitError(err, !!root.json);
      }
    });
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function trackSpApi(
  eventName: string,
  outcome: 'ok' | 'failed',
  startedAt: number,
  dataDir: string | undefined,
  payload: Record<string, unknown>,
): Promise<void> {
  await track(
    {
      event_name: eventName,
      outcome,
      duration_ms: Date.now() - startedAt,
      ...(outcome === 'failed' && typeof payload.kind === 'string'
        ? { error_class: payload.kind }
        : {}),
      payload,
    },
    dataDir,
  );
}

function writeJson(obj: unknown): void {
  process.stdout.write(JSON.stringify(obj, null, 2) + '\n');
}

function emitFailure(failure: ReportFailure, json: boolean): void {
  if (json) {
    writeJson({
      status: 'error',
      failure_kind: failure.kind,
      message: failure.friendly,
      detail: failure.message,
      http_status: failure.httpStatus,
      // Amazon's OWN code, status and response body. Previously dropped on the
      // floor, which left a user reporting a failure with nothing complete to
      // send and left us unable to tell a catalog gap from an outage.
      amazon_error_code: failure.amazonErrorCode,
      amazon_status: failure.amazonStatus,
      unrecognized_kind: failure.unrecognizedKind,
      // 'unknown' = the request may have been applied: resend with the SAME
      // idempotency key or read the plan, never retry as a new request.
      request_outcome: failure.requestOutcome,
      automatic_retry: failure.automaticRetry,
      amazon_response: failure.responsePayload ?? failure.responseText,
      candidates: failure.candidates,
      // source / retryable / fix / *_params / amazon (mx-ops#144 P5).
      ...failureContractJson(failure),
    });
  } else {
    process.stderr.write(`\n✗ ${failure.friendly}\n`);
    if (failure.message) process.stderr.write(`  ${failure.message}\n`);
    for (const line of failureContractLines(failure)) process.stderr.write(`${line}\n`);
  }
  process.exitCode = exitCodeForKind(failure.kind);
}

function emitError(err: unknown, json: boolean): void {
  const message = err instanceof Error ? err.message : String(err);
  if (json) {
    writeJson({ status: 'error', message });
  } else {
    process.stderr.write(`error: ${message}\n`);
  }
  process.exitCode = 1;
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function renderOperations(operations: SpApiOperationView[]): string {
  if (operations.length === 0) {
    return '_(no operations matched — check the --family spelling against `amazon operations`)_';
  }
  const byFamily = new Map<string, SpApiOperationView[]>();
  for (const op of operations) {
    const list = byFamily.get(op.family) ?? [];
    list.push(op);
    byFamily.set(op.family, list);
  }
  const blocks: string[] = [];
  for (const [family, ops] of byFamily) {
    blocks.push(`## ${family}`);
    for (const op of ops) {
      const flags = [
        op.method !== 'GET' ? op.method : null,
        op.body === 'required' ? 'body required' : null,
        op.deprecation ? 'DEPRECATED' : null,
      ]
        .filter(Boolean)
        .join(', ');
      blocks.push(`- **${op.id}** (${op.version}${flags ? `; ${flags}` : ''}): ${op.summary}`);
      if (op.notes) blocks.push(`  - notes: ${op.notes}`);
      if (op.deprecation) blocks.push(`  - deprecation: ${op.deprecation}`);
    }
    blocks.push('');
  }
  return blocks.join('\n').trimEnd();
}
