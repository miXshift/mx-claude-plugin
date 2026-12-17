import { describe, it, expect } from 'vitest';

import { parseJsonLossless, quoteUnsafeIntegers } from './json-lossless.js';

// Synthetic ids, not customer ids.
const BIG = '144168386349539039';

describe('quoteUnsafeIntegers / parseJsonLossless (mx-ops#694)', () => {
  it('quotes an unquoted integer above 2^53 so it parses to its exact digits', () => {
    expect(quoteUnsafeIntegers(`{"a":[${BIG}]}`)).toBe(`{"a":["${BIG}"]}`);
    expect(parseJsonLossless(`{"a":[${BIG}]}`)).toEqual({ a: [BIG] });
  });

  it('quotes negative unsafe integers and a top-level one', () => {
    expect(parseJsonLossless(`-${BIG}`)).toBe(`-${BIG}`);
    expect(parseJsonLossless(`[${BIG}, -${BIG}]`)).toEqual([BIG, `-${BIG}`]);
  });

  it('draws the line at Number.MAX_SAFE_INTEGER', () => {
    expect(parseJsonLossless('[9007199254740991, -9007199254740991]')).toEqual([
      9007199254740991, -9007199254740991,
    ]);
    expect(parseJsonLossless('[9007199254740992]')).toEqual(['9007199254740992']);
  });

  it('leaves safe integers, decimals and exponents as numbers', () => {
    expect(parseJsonLossless('{"a":1,"b":0.85,"c":1e3,"d":-0,"e":12345678901234567890.5}')).toEqual({
      a: 1,
      b: 0.85,
      c: 1000,
      d: -0,
      e: 12345678901234567890.5,
    });
  });

  it('never touches text inside strings, escaped quotes included', () => {
    const text = `{"s":"${BIG}","t":"a \\"${BIG}\\" b","u":"\\\\","v":${BIG}}`;
    expect(parseJsonLossless(text)).toEqual({
      s: BIG,
      t: `a "${BIG}" b`,
      u: '\\',
      v: BIG,
    });
  });

  it('returns the input unchanged when nothing needs quoting', () => {
    const text = '{"keywordId":"111","bid":0.8,"on":true,"x":null}';
    expect(quoteUnsafeIntegers(text)).toBe(text);
  });

  it('keeps invalid JSON invalid', () => {
    expect(() => parseJsonLossless(`{"a":[${BIG}]`)).toThrow(SyntaxError);
    // A leading zero is not a JSON number; quoting must not make it valid.
    expect(() => parseJsonLossless('[0144168386349539039]')).toThrow(SyntaxError);
    expect(() => parseJsonLossless('')).toThrow(SyntaxError);
  });
});
