/**
 * Lossless JSON parsing for request bodies the user passes on the command line
 * (`--body` / `--body-file` on `ads call`, `amazon call` and `walmart ads call`).
 *
 * Plain `JSON.parse` turns every number into a JS double, so an unquoted id
 * above 2^53 (an 18-digit Amazon Ads campaign, ad group, keyword or target id)
 * is rounded before the body is sent: `144168386349539039` becomes
 * `144168386349539040`, and Amazon answers NOT_FOUND or silently matches
 * nothing. The gateway parses losslessly on its side (mx-gateway
 * `src/amazon/json-lossless.ts`), but it cannot restore digits the client
 * already dropped (mx-ops#694).
 *
 * Same approach as the gateway's `quoteUnsafeIntegers` / `parseJsonLossless`:
 * before parsing, every integer literal outside a string whose value is not a
 * safe integer is wrapped in quotes, so it arrives as an exact string. Safe
 * integers, decimals and exponents are left as they are. Text inside strings
 * is never touched, and invalid JSON stays invalid (the same SyntaxError path
 * as before).
 */

/** An integer literal JSON allows: an optional minus, then 0 or a non-zero digit run. */
const JSON_INTEGER = /^-?(?:0|[1-9]\d*)$/;

function isNumberChar(c: string): boolean {
  return (c >= '0' && c <= '9') || c === '-' || c === '+' || c === '.' || c === 'e' || c === 'E';
}

/**
 * Wrap every integer literal outside a string that is not a safe integer
 * (|n| > 2^53 - 1) in double quotes. Everything else is copied unchanged.
 */
export function quoteUnsafeIntegers(text: string): string {
  let out = '';
  let i = 0;
  let copiedTo = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i]!;
    if (c === '"') {
      // Skip the whole string literal, honoring backslash escapes.
      i++;
      while (i < n) {
        const s = text[i]!;
        if (s === '\\') {
          i += 2;
          continue;
        }
        i++;
        if (s === '"') break;
      }
      continue;
    }
    if (isNumberChar(c)) {
      const start = i;
      while (i < n && isNumberChar(text[i]!)) i++;
      const token = text.slice(start, i);
      if (JSON_INTEGER.test(token) && !Number.isSafeInteger(Number(token))) {
        out += text.slice(copiedTo, start) + '"' + token + '"';
        copiedTo = i;
      }
      continue;
    }
    i++;
  }
  return copiedTo === 0 ? text : out + text.slice(copiedTo);
}

/** `JSON.parse`, except integers above 2^53 come back as exact decimal strings. */
export function parseJsonLossless(text: string): unknown {
  return JSON.parse(quoteUnsafeIntegers(text));
}
