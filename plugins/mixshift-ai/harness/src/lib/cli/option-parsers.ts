/**
 * commander option parsers that fail as usage errors.
 *
 * A parser passed as `.option(flags, description, parser)` runs inside
 * commander's option parsing, before any action handler's try/catch, so
 * whatever it throws lands in cli.ts's top-level catch. A plain `Error` there
 * was filed as an `unhandled_exception` crash, with a message ("Expected k=v")
 * that named neither the flag nor the fix (mx-ops#86).
 *
 * commander calls a parser with only `(value, previous)`, so these factories
 * close over the flag name. They throw InvalidOptionValueError: error_class
 * `invalid_argument`, a message that says what to pass instead, and telemetry
 * that records the value's shape, never the value.
 */

import { InvalidOptionValueError } from '../errors.js';

/** An AmazonSellerID (merchant token): `A` plus 9-15 uppercase alphanumerics. */
const MERCHANT_TOKEN = /^A[0-9A-Z]{9,15}$/;

/**
 * A second parameter joined into a value with `&`, as in a URL query string:
 * `details=true&nextToken=abc`. Only `&` followed by `name=` counts, so a bare
 * `&` (a SKU like `SALT&PEPPER` on --path) still passes. The same pattern
 * splits such a value back into its pairs, a doubled `&&` included.
 */
const AMPERSAND_JOIN = /&+(?=[A-Za-z_][A-Za-z0-9_]*=)/;

export interface KeyValueOptionHints {
  /** The command's JSON body flag, when it has one (e.g. `--body`). */
  bodyFlag?: string;
  /** A well-formed pair to show in the message, e.g. `reportPeriod=WEEK`. */
  example?: string;
}

/**
 * Collector for a repeatable `--flag key=value` option. Accumulates into a
 * record; a repeated key keeps its last value. Rejects JSON (the commonest
 * misuse: an agent passing `{"maxResults":10}` to `--query`), a value with no
 * `=`, an empty key, and several pairs joined with `&` in one value. The last
 * does not fail on its own: everything after the first `=` became one value,
 * which the gateway encodes (`&` as `%26`) and Amazon answers with a 500 that
 * reads as a retryable outage.
 */
export function keyValueOption(
  flag: string,
  hints: KeyValueOptionHints = {},
): (value: string, previous: Record<string, string>) => Record<string, string> {
  const howTo =
    `Pass each parameter as ${flag} key=value, repeating the flag once per parameter` +
    (hints.example ? ` (e.g. ${flag} ${hints.example})` : '') +
    '.';
  // Conditional: most `call` operations are GETs with no body, and a --path
  // placeholder never belongs in one.
  const bodyHint = hints.bodyFlag
    ? ` A JSON request body, for an operation that takes one, goes in ${hints.bodyFlag}.`
    : '';

  return (value, previous) => {
    const trimmed = value.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      const shape = trimmed.startsWith('{') ? 'json_object' : 'json_array';
      const corrected = correctedKeyValueFlags(flag, trimmed);
      throw new InvalidOptionValueError(
        flag,
        shape,
        `${flag} takes one key=value pair per flag, not JSON. ${howTo}${bodyHint}` +
          (corrected ? `\nFor this value: ${corrected}` : ''),
      );
    }
    const eq = value.indexOf('=');
    if (eq < 0) {
      throw new InvalidOptionValueError(
        flag,
        'missing_equals',
        `${flag} expects key=value, got "${value}". ${howTo}`,
      );
    }
    const key = value.slice(0, eq).trim();
    if (!key) {
      throw new InvalidOptionValueError(
        flag,
        'empty_key',
        `${flag} got "${value}", which has no key before the "=". ${howTo}`,
      );
    }
    if (AMPERSAND_JOIN.test(value.slice(eq + 1))) {
      // Split the value only, so an `&` in the key stays in the key. The
      // corrected flags drop URL leftovers (a leading `?`, a trailing `&`)
      // that would otherwise reach Amazon as part of a name or value.
      const [first, ...rest] = value.slice(eq + 1).replace(/&+$/, '').split(AMPERSAND_JOIN);
      const corrected = spelledFlags(flag, [`${key.replace(/^\?+/, '')}=${first}`, ...rest]);
      throw new InvalidOptionValueError(
        flag,
        'ampersand_joined',
        `${flag} takes one key=value pair per flag, not several joined with "&": ` +
          `everything after the first "=" would be sent as one value. ${howTo}` +
          (corrected ? `\nFor this value: ${corrected}` : ''),
      );
    }
    return { ...previous, [key]: value.slice(eq + 1) };
  };
}

export interface IntegerOptionHints {
  /** Smallest accepted value, inclusive. Omit for no floor. */
  min?: number;
  /**
   * The flag takes the numeric warehouse SellerID (the `mixshift data`
   * commands), which callers confuse with the AmazonSellerID that
   * `mixshift amazon` and `mixshift ads` take under the same flag name.
   */
  warehouseSellerId?: boolean;
}

/** Parser for an integer option. Same leniency as `Number.parseInt(v, 10)`. */
export function integerOption(
  flag: string,
  hints: IntegerOptionHints = {},
): (value: string) => number {
  return (value) => {
    const n = Number.parseInt(value, 10);
    if (Number.isNaN(n)) {
      if (hints.warehouseSellerId) {
        const isToken = MERCHANT_TOKEN.test(value.trim());
        throw new InvalidOptionValueError(
          flag,
          isToken ? 'merchant_token' : 'not_integer',
          `${flag} takes the numeric warehouse SellerID (the legacySellerId column of ` +
            '`mixshift amazon merchants`)' +
            (isToken ? `, not the AmazonSellerID "${value}".` : `, got "${value}".`) +
            ' Run `mixshift amazon merchants` (or `mixshift ads profiles` for a seller' +
            " with Ads only) and pass that merchant's legacySellerId.",
        );
      }
      throw new InvalidOptionValueError(
        flag,
        'not_integer',
        `${flag} expects an integer, got "${value}".`,
      );
    }
    if (hints.min !== undefined && n < hints.min) {
      throw new InvalidOptionValueError(
        flag,
        'below_minimum',
        `${flag} expects an integer of at least ${hints.min}, got "${value}".`,
      );
    }
    return n;
  };
}

/** An all-digit value: a numeric warehouse SellerID. No AmazonSellerID is all digits. */
const WAREHOUSE_SELLER_ID = /^\d+$/;

/**
 * Parser for the `--seller-id` of `amazon call`, `ads call`, `ads upload-image`
 * and `amazon report start|run`, which takes the AmazonSellerID (merchant
 * token). The `mixshift data` commands take the numeric warehouse SellerID
 * under the same flag name, and agents carry one into the other: the gateway
 * then answers `merchant_not_found` for a call that `--legacy-seller-id` would
 * have served (mx-ops#88). An all-digit value is never a merchant token, so it
 * is refused here, before the action runs and before anything is sent, with
 * the flag to rerun with. Any other value passes through unchanged.
 */
export function merchantTokenOption(flag: string): (value: string) => string {
  return (value) => {
    const trimmed = value.trim();
    if (WAREHOUSE_SELLER_ID.test(trimmed)) {
      throw new InvalidOptionValueError(
        flag,
        'warehouse_id',
        `${flag} takes the AmazonSellerID (the merchant token from \`mixshift amazon merchants\`), ` +
          `not the numeric warehouse SellerID "${trimmed}". A numeric warehouse SellerID is the ` +
          `legacySellerId, which goes in --legacy-seller-id. Nothing was sent.\n` +
          `Rerun the same command with --legacy-seller-id ${trimmed} in place of ${flag} ${trimmed}.`,
      );
    }
    return value;
  };
}

/** `--seller-id` help for the commands that take a merchant token (mx-ops#88). */
export const MERCHANT_TOKEN_SELLER_ID_HELP =
  'AmazonSellerID (merchant token) from `amazon merchants` ' +
  '(NOT the numeric warehouse id; that goes in --legacy-seller-id)';

/**
 * The corrected flags for a flat JSON object, e.g. `{"a":1,"b":["x","y"]}`
 * becomes `--query a=1 --query b=x,y` (a list is the comma-separated value
 * the flags accept). Null when the JSON does not parse, holds a nested value
 * or a list item with a comma, which have no single key=value spelling, or
 * holds a single quote, which has no quoting that works in both a POSIX
 * shell and PowerShell.
 */
function correctedKeyValueFlags(flag: string, json: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const pairs: string[] = [];
  for (const [key, v] of Object.entries(parsed)) {
    const value = Array.isArray(v) ? csvValue(v) : scalarValue(v);
    if (value === null) return null;
    pairs.push(`${key}=${value}`);
  }
  return spelledFlags(flag, pairs);
}

/**
 * `--query a=1 --query 'b=two words'`: one flag per pair, single-quoted when
 * the pair holds anything beyond a safe set. Null when following the flags
 * would not send these pairs: no pairs; a pair with a single quote, which has
 * no quoting that works in both a POSIX shell and PowerShell; a pair
 * keyValueOption rejects; or a key given twice, which would silently keep only
 * its last value.
 */
function spelledFlags(flag: string, pairs: string[]): string | null {
  if (pairs.length === 0) return null;
  const keys = new Set<string>();
  for (const pair of pairs) {
    const eq = pair.indexOf('=');
    const key = eq < 0 ? '' : pair.slice(0, eq).trim();
    if (!key || keys.has(key) || pair.includes("'") || AMPERSAND_JOIN.test(pair.slice(eq + 1))) {
      return null;
    }
    keys.add(key);
  }
  return pairs
    .map((pair) => `${flag} ${/^[\w.,:/@%+=-]+$/.test(pair) ? pair : `'${pair}'`}`)
    .join(' ');
}

function scalarValue(v: unknown): string | null {
  return typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v) : null;
}

function csvValue(items: unknown[]): string | null {
  const values = items.map(scalarValue);
  if (values.length === 0 || values.some((s) => s === null || s.includes(','))) return null;
  return values.join(',');
}
