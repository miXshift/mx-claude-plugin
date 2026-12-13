/**
 * Turns `mixshift amc report run` flags into the app's run body (pure; no I/O).
 *
 * The window: `--window <type>` (day, week, current-month, previous-month, or the app's own names), or
 * `--window YYYY-MM` for one whole month, or `--start` and `--end` (end exclusive, as in the app). Dates go
 * out as 'yyyy-MM-ddTHH:mm:ss' with no zone. The zone is the app's own (America/New_York) unless
 * `--time-zone` names another, so a run from Claude and a run from the app cover the same hours.
 */

import { APP_TIME_ZONE, WINDOW_TYPES, type CatalogOption, type RunStart, type WindowType } from './client.js';

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

const ALIASES: Readonly<Record<string, WindowType>> = {
  explicit: 'EXPLICIT',
  day: 'MOST_RECENT_DAY',
  'most-recent-day': 'MOST_RECENT_DAY',
  'last-day': 'MOST_RECENT_DAY',
  week: 'MOST_RECENT_WEEK',
  'most-recent-week': 'MOST_RECENT_WEEK',
  'last-week': 'MOST_RECENT_WEEK',
  'current-month': 'CURRENT_MONTH',
  'this-month': 'CURRENT_MONTH',
  'previous-month': 'PREVIOUS_MONTH',
  'last-month': 'PREVIOUS_MONTH',
};

const MONTH_RE = /^(\d{4})-(\d{2})$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/;

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** 'yyyy-MM-ddTHH:mm:ss' from a date or date-time; null when it is not a real calendar date. */
export function normalizeDateTime(raw: string): string | null {
  const m = DATE_RE.exec(raw.trim());
  if (!m) return null;
  const [y, mo, d, h = '00', mi = '00', s = '00'] = [Number(m[1]), Number(m[2]), Number(m[3]), m[4], m[5], m[6]];
  const probe = new Date(Date.UTC(y, mo - 1, d));
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== mo - 1 || probe.getUTCDate() !== d) return null;
  if (Number(h) > 23 || Number(mi) > 59 || Number(s) > 59) return null;
  return `${m[1]}-${m[2]}-${m[3]}T${h}:${mi}:${s}`;
}

/** The whole month: the first at T00:00:00 to the first of the next month (end exclusive). */
export function monthWindow(month: string): { start: string; end: string } | null {
  const m = MONTH_RE.exec(month.trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  if (mo < 1 || mo > 12) return null;
  const ny = mo === 12 ? y + 1 : y;
  const nm = mo === 12 ? 1 : mo + 1;
  return { start: `${m[1]}-${m[2]}-01T00:00:00`, end: `${ny}-${pad(nm)}-01T00:00:00` };
}

export function parseWindow(flags: { window?: string; start?: string; end?: string; timeZone?: string }): Parsed<NonNullable<RunStart['window']>> {
  const timeZone = flags.timeZone?.trim() || APP_TIME_ZONE;
  const raw = flags.window?.trim();
  const hasDates = flags.start !== undefined || flags.end !== undefined;

  if (raw && MONTH_RE.test(raw)) {
    if (hasDates) return { ok: false, error: 'Use --window YYYY-MM or --start/--end, not both.' };
    const w = monthWindow(raw);
    if (!w) return { ok: false, error: `--window ${raw} is not a month (YYYY-MM).` };
    return { ok: true, value: { type: 'EXPLICIT', start: w.start, end: w.end, timeZone } };
  }

  let type: WindowType | undefined;
  if (raw) {
    const key = raw.toLowerCase().replace(/_/g, '-');
    type = ALIASES[key] ?? (WINDOW_TYPES as readonly string[]).find((t) => t === raw.toUpperCase()) as WindowType | undefined;
    if (!type) {
      return {
        ok: false,
        error: `--window ${raw} is not a window. Use a month (2026-11), day, week, current-month, previous-month, or --start and --end.`,
      };
    }
  }

  if (hasDates) {
    if (type && type !== 'EXPLICIT') return { ok: false, error: `--start and --end set an explicit window; drop --window ${raw}.` };
    if (!flags.start || !flags.end) return { ok: false, error: '--start and --end go together (end exclusive: a whole month is the 1st to the 1st of the next).' };
    const start = normalizeDateTime(flags.start);
    const end = normalizeDateTime(flags.end);
    if (!start) return { ok: false, error: `--start ${flags.start} is not a date (YYYY-MM-DD).` };
    if (!end) return { ok: false, error: `--end ${flags.end} is not a date (YYYY-MM-DD).` };
    if (end <= start) return { ok: false, error: '--end must be after --start (end exclusive).' };
    return { ok: true, value: { type: 'EXPLICIT', start, end, timeZone } };
  }

  if (type === 'EXPLICIT') return { ok: false, error: '--window explicit needs --start and --end.' };
  // No window: the app's default, sent explicitly with the app's zone.
  return { ok: true, value: { type: type ?? 'MOST_RECENT_WEEK', timeZone } };
}

/**
 * `--option key=value` (repeatable) and `--options-json '{...}'` into the report's option values. A
 * `--option` value stays text here; coerceOptions turns it into a number only where the catalog says the
 * option is an `int` (a `choice` whose values are digits stays text). `--options-json` keeps its JSON types.
 * The app refuses an option the report does not take, with the list it does.
 */
export function parseOptions(pairs: readonly string[] = [], jsonText?: string): Parsed<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  if (jsonText !== undefined) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonText);
    } catch {
      return { ok: false, error: '--options-json is not valid JSON.' };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false, error: '--options-json must be a JSON object.' };
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') return { ok: false, error: `--options-json: "${k}" is not an option key.` };
      out[k] = v;
    }
  }
  for (const pair of pairs) {
    const i = pair.indexOf('=');
    if (i <= 0) return { ok: false, error: `--option ${pair}: write it as key=value.` };
    const key = pair.slice(0, i).trim();
    const value = pair.slice(i + 1).trim();
    if (!/^[A-Za-z0-9_]{1,64}$/.test(key)) return { ok: false, error: `--option ${pair}: "${key}" is not an option key.` };
    out[key] = value;
  }
  return { ok: true, value: out };
}

/** Text from `--option` becomes a number where the report's catalog entry declares the option `int`. */
export function coerceOptions(values: Record<string, unknown>, options: readonly CatalogOption[] | undefined): Parsed<Record<string, unknown>> {
  const out: Record<string, unknown> = { ...values };
  for (const o of options ?? []) {
    const v = out[o.key];
    if (o.type !== 'int' || typeof v !== 'string') continue;
    if (!/^-?\d{1,15}$/.test(v.trim())) return { ok: false, error: `--option ${o.key}=${v}: ${o.key} is a whole number.` };
    out[o.key] = Number(v.trim());
  }
  return { ok: true, value: out };
}
