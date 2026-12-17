/**
 * `mixshift portfolio snapshot`: build the portfolio dashboard's data.json.
 *
 * Resumable across calls (chat surfaces cap a shell call at about 45 s):
 *   call 1     start today's run, start the on-demand reports, save state;
 *   calls 2..k advance the reports within the time budget, save state;
 *   last call  read warehouse, timeline, assignments and per-brand config,
 *              evaluate the rules, write site/data.json (+ site/index.html).
 * Every call prints `pending` or `complete`. State lives in <out>/state.json;
 * the last good report readings and alert open dates in <out>/history.json.
 */

import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { dirname, join } from 'node:path';
import { parse as parseYaml } from 'yaml';

import { readIndex, isStale, runDiscoveryAndPersist, filterIndex } from '../clients/index.js';
import type { IndexBrand } from '../clients/index-schema.js';
import { contextPath, resolveDataDir } from '../paths/resolve.js';
import { loadSkillManifest } from '../prefetch/manifest.js';
import { pluginPath } from '../prefetch/plugin-root.js';
import { extractCalibration } from '../calibration/manifest-schema.js';
import { prepareConfirmation, applyConfirmation } from '../calibration/confirm-flow.js';
import { createTimelineClient, listAllEvents } from '../timeline/client.js';
import type { WireTimelineEvent } from '../timeline/types.js';
import { loadCredentials, getValidAccessToken } from '../auth/credentials.js';
import { intentHeader } from '../auth/intent.js';
import * as amazon from '../amazon/reports.js';
import { fetchWarehouse } from './queries.js';
import { advanceReports, marketplaceIdFor, reportsComplete, type ReportJob, type ReportDeps } from './reports.js';
import { flushTransitions, planTransitions, stageTransitions, type FlushDeps, type StakeTrack, type TransitionInput } from './timeline-events.js';

/** Per call timeout for a timeline post or close, and the most calls one run makes. */
const TIMELINE_POST_TIMEOUT_MS = 8_000;
const TIMELINE_MAX_CALLS = 30;
import {
  DEFAULT_CONFIG,
  RULE_IDS,
  RULE_TEXT,
  STALE_DAYS,
  addDays,
  currencyFor,
  daysBetween,
  rankTopSkus,
  evaluateAccount,
  markActedOn,
  type AccountInput,
  type ActivityEvent,
  type Alert,
  type HealthReading,
  type PortfolioConfig,
  type RuleId,
  type SuppressedRow,
} from './rules.js';

export const SKILL_ID = 'mx-portfolio-dashboard';
const REPORT_DEADLINE_MS = 20 * 60_000;
/** Time the assemble step needs; below this, finish the reports and assemble next call. */
const ASSEMBLE_RESERVE_MS = 20_000;

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------

export interface BoardAccount {
  seller_id: number;
  brand_slug: string;
  brand_name: string;
  account_name: string;
  marketplace: string;
  account_type: string;
  ads_active: boolean;
  retail_active: boolean;
}

/** One row per seller account (a seller listed under two brands shows once, first brand wins). */
export function boardAccounts(brands: IndexBrand[], retired: Map<string, Set<number> | 'all'>, only?: Set<string>): BoardAccount[] {
  const out = new Map<number, BoardAccount>();
  for (const b of [...brands].sort((x, y) => x.slug.localeCompare(y.slug))) {
    if (only && !only.has(b.slug)) continue;
    const r = retired.get(b.slug);
    if (r === 'all') continue;
    for (const a of b.accounts) {
      if (!(a.ads_active || a.retail_active)) continue;
      if (a.account_type !== 'SC' && a.account_type !== 'VC') continue;
      if (r && r.has(a.seller_id)) continue;
      if (out.has(a.seller_id)) continue;
      out.set(a.seller_id, {
        seller_id: a.seller_id,
        brand_slug: b.slug,
        brand_name: b.display_name,
        account_name: a.merchant_alias || a.seller_name,
        marketplace: a.marketplace ?? '',
        account_type: a.account_type,
        ads_active: Boolean(a.ads_active),
        retail_active: Boolean(a.retail_active),
      });
    }
  }
  return [...out.values()];
}

interface ContextFacts {
  acosPlaceholder: boolean;
  retiredSellers: Set<number>;
  allRetired: boolean;
}

async function readContextFacts(slug: string, dataDir?: string): Promise<ContextFacts> {
  try {
    const doc = parseYaml(await readFile(contextPath(slug, dataDir), 'utf-8')) as Record<string, any> | null;
    const accounts: any[] = Array.isArray(doc?.accounts) ? doc!.accounts : [];
    const retiredSellers = new Set<number>(
      accounts.filter((a) => a?.status === 'retired').map((a) => Number(a.seller_id)).filter(Number.isInteger),
    );
    return {
      acosPlaceholder: doc?.management?.acos_target_source === 'default',
      retiredSellers,
      allRetired: accounts.length > 0 && accounts.every((a) => a?.status === 'retired'),
    };
  } catch {
    return { acosPlaceholder: false, retiredSellers: new Set(), allRetired: false };
  }
}

// ---------------------------------------------------------------------------
// Per-brand config (the skill's OCL, seeded from brand context)
// ---------------------------------------------------------------------------

export interface RulesDoc {
  brand_slug: string;
  brand_name: string;
  fields: Array<{ id: string; label: string; value: string; source: 'default' | 'brand context' | 'set'; set_by: string | null; set_at: string | null }>;
  change_prompt_examples: string[];
}

const num = (v: unknown, fallback: number): number => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : fallback;
};
const numOrNull = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};

export function configFromEffective(eff: Record<string, unknown>, acosSource: PortfolioConfig['acos_target_source']): PortfolioConfig {
  const rulesOff = String(eff.rules_off ?? '')
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter((s): s is RuleId => (RULE_IDS as readonly string[]).includes(s));
  const ignored = Array.isArray(eff.ignored_asins) ? eff.ignored_asins.map(String) : [];
  const acos = numOrNull(eff.acos_target);
  return {
    acos_target: acos,
    acos_target_source: acos === null ? null : acosSource,
    tacos_goal: numOrNull(eff.tacos_goal),
    cover_watch_days: num(eff.cover_watch_days, DEFAULT_CONFIG.cover_watch_days),
    cover_act_days: num(eff.cover_act_days, DEFAULT_CONFIG.cover_act_days),
    top_skus: Math.max(1, Math.min(50, Math.round(num(eff.top_skus, DEFAULT_CONFIG.top_skus)))),
    buybox_floor: num(eff.buybox_floor, DEFAULT_CONFIG.buybox_floor),
    slow_mover_drop: num(eff.slow_mover_drop, DEFAULT_CONFIG.slow_mover_drop),
    rules_off: rulesOff,
    ignored_asins: ignored,
  };
}

async function brandConfig(
  slug: string,
  name: string,
  facts: ContextFacts,
  dataDir?: string,
): Promise<{ config: PortfolioConfig; rules: RulesDoc; warning?: string }> {
  const examples = [
    `Using MixShift, set the low inventory alert for ${name} to 30 days of cover.`,
    `Using MixShift, turn off Buy Box alerts for ${name}.`,
    `Using MixShift, ignore these discontinued ASINs for ${name}: <ASINs>.`,
  ];
  try {
    const manifest = extractCalibration(await loadSkillManifest(SKILL_ID));
    if (!manifest) throw new Error('skill manifest has no calibration block');
    const payload = await prepareConfirmation({ brandSlug: slug, brandName: name, skillId: SKILL_ID, manifest, dataDirOverride: dataDir });
    const applied = await applyConfirmation(payload, { action: 'confirm' } as never, { dataDirOverride: dataDir });
    // Anything but ok (a required field missing, a threshold to reconfirm) falls back to defaults with a warning,
    // so the board and the Rules view never disagree.
    if (applied.status !== 'ok') throw new Error(`the saved rules need attention (${applied.status})`);
    const eff = applied.effective_config ?? {};
    const acosEntry = payload.fields.find((f) => f.field.id === 'acos_target');
    const acosSource: PortfolioConfig['acos_target_source'] =
      acosEntry?.source === 'stored' ? 'config' : acosEntry?.source === 'seed' ? (facts.acosPlaceholder ? 'default' : 'context') : null;
    const rules: RulesDoc = {
      brand_slug: slug,
      brand_name: name,
      fields: payload.fields.map((f) => ({
        id: f.field.id,
        label: (f.field as { label?: string }).label ?? f.field.id,
        value: f.display || 'not set',
        source: f.source === 'stored' ? 'set' : f.source === 'seed' ? 'brand context' : 'default',
        set_by: null,
        set_at: null,
      })),
      change_prompt_examples: examples,
    };
    return { config: configFromEffective(eff, acosSource), rules };
  } catch (err) {
    return {
      config: { ...DEFAULT_CONFIG },
      rules: { brand_slug: slug, brand_name: name, fields: [], change_prompt_examples: examples },
      warning: `${name}: rules fell back to defaults (${err instanceof Error ? err.message : String(err)}).`,
    };
  }
}

// ---------------------------------------------------------------------------
// Gateway reads: assignments and timeline
// ---------------------------------------------------------------------------

export async function fetchAssignments(dataDir?: string, fetchImpl: typeof fetch = fetch): Promise<Map<string, string[]>> {
  const { credentials } = await loadCredentials(dataDir);
  const base = credentials?.datahub?.api_base ?? credentials?.service?.api_base;
  const out = new Map<string, string[]>();
  if (!base) return out;
  const call = async (force: boolean): Promise<Response> =>
    fetchImpl(`${base}/api/context/assignments`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${await getValidAccessToken(dataDir, force)}`, ...intentHeader() },
      signal: AbortSignal.timeout(15_000),
    });
  let res = await call(false);
  if (res.status === 401) res = await call(true);
  if (!res.ok) return out;
  const body = (await res.json()) as { assignments?: Array<{ actor?: string; brand_slug?: string }> };
  for (const a of body.assignments ?? []) {
    if (!a.actor || !a.brand_slug) continue;
    const list = out.get(a.brand_slug) ?? [];
    if (!list.includes(a.actor)) list.push(a.actor);
    out.set(a.brand_slug, list);
  }
  return out;
}

export interface TimelineView {
  actions: Map<string, ActivityEvent[]>;
  active: Map<string, string[]>;
  upcoming: Map<string, Array<{ ts: string; end_ts: string | null; label: string }>>;
  notes: Map<string, { ts: string; actor: string; text: string }>;
}

function eventText(e: WireTimelineEvent): string {
  const p = (e.payload ?? {}) as Record<string, unknown>;
  const pick = [e.interpretation, p.summary, p.note, p.description, p.digest].find((v) => typeof v === 'string' && v.trim());
  if (typeof pick === 'string') return pick.trim().slice(0, 240);
  return e.kind.replace(/^[a-z]+\./, '').replace(/_/g, ' ');
}

/** Display names for timeline client ids (an assumption for `bids`: the PPC Engine's client). */
const SURFACE_LABELS: Record<string, string> = { plugin: 'plugin', 'claude.ai': 'Claude', bids: 'PPC Engine' };

/** How many events one timeline read takes at most (the client's cap). */
const TIMELINE_CAP = 2000;

const KIND_NOUNS: Record<string, [string, string]> = {
  'action.ads_change_committed': ['ads change', 'ads changes'],
};

/**
 * Activity rows for the page: consecutive changes by the same person, from the
 * same place, of the same kind and on the same day become one row ("14 ads
 * changes"), so a busy day is not a wall of single bid edits. Newest first.
 */
export function groupActivities(list: ActivityEvent[]): ActivityEvent[] {
  const out: Array<ActivityEvent & { n: number }> = [];
  for (const e of list) {
    const last = out[out.length - 1];
    if (last && last.actor === e.actor && last.surface === e.surface && last.kind === e.kind && last.ts.slice(0, 10) === e.ts.slice(0, 10)) {
      last.n++;
      continue;
    }
    out.push({ ...e, n: 1 });
  }
  return out.map(({ n, ...e }) => {
    if (n === 1) return e;
    const nouns = e.kind ? KIND_NOUNS[e.kind] : undefined;
    return { ...e, summary: nouns ? `${n} ${nouns[1]}` : `${n} changes (${e.summary})` };
  });
}

export function buildTimelineView(actions: WireTimelineEvent[], stakes: WireTimelineEvent[], comments: WireTimelineEvent[], nowMs: number): TimelineView {
  const view: TimelineView = { actions: new Map(), active: new Map(), upcoming: new Map(), notes: new Map() };
  const byTsDesc = (x: WireTimelineEvent, y: WireTimelineEvent): number => Date.parse(y.ts) - Date.parse(x.ts);
  for (const e of [...actions].sort(byTsDesc)) {
    const p = (e.payload ?? {}) as Record<string, unknown>;
    const list = view.actions.get(e.brand_slug) ?? [];
    const surface = typeof p.surface === 'string' ? p.surface : e.client_id ? SURFACE_LABELS[e.client_id] ?? e.client_id : null;
    list.push({ ts: e.ts, actor: e.actor, surface, summary: eventText(e), kind: e.kind });
    view.actions.set(e.brand_slug, list);
  }
  for (const e of stakes) {
    // The dashboard's own stock-out and suppression events are not context: they must not soften its alerts.
    if (Array.isArray(e.tags) && e.tags.includes('portfolio-dashboard')) continue;
    const start = Date.parse(e.ts);
    const end = e.end_ts ? Date.parse(e.end_ts) : null;
    const label = eventText(e);
    if (start <= nowMs && (end === null ? nowMs - start <= 7 * 86_400_000 : end >= nowMs)) {
      const list = view.active.get(e.brand_slug) ?? [];
      list.push(label);
      view.active.set(e.brand_slug, list);
    } else if (start > nowMs && start - nowMs <= 30 * 86_400_000) {
      const list = view.upcoming.get(e.brand_slug) ?? [];
      list.push({ ts: e.ts, end_ts: e.end_ts ?? null, label });
      view.upcoming.set(e.brand_slug, list);
    }
  }
  for (const list of view.upcoming.values()) list.sort((x, y) => Date.parse(x.ts) - Date.parse(y.ts));
  for (const e of [...comments].sort(byTsDesc)) {
    if (!view.notes.has(e.brand_slug)) view.notes.set(e.brand_slug, { ts: e.ts, actor: e.actor, text: eventText(e) });
  }
  return view;
}

async function fetchTimeline(dataDir: string | undefined, nowMs: number, warnings: string[]): Promise<TimelineView> {
  const client = createTimelineClient({ dataDirOverride: dataDir });
  const iso = (ms: number): string => new Date(ms).toISOString();
  const get = async (label: string, q: Record<string, unknown>): Promise<WireTimelineEvent[]> => {
    try {
      const r = await listAllEvents(client, q as never, TIMELINE_CAP);
      if (r.ok) {
        if (r.events.length >= TIMELINE_CAP) warnings.push(`Timeline ${label}: the read stopped at ${TIMELINE_CAP.toLocaleString('en-US')} events, so some may be missing.`);
        return r.events;
      }
      warnings.push(`Timeline ${label} could not be read.`);
    } catch {
      warnings.push(`Timeline ${label} could not be read.`);
    }
    return [];
  };
  const [actions, stakes, comments] = await Promise.all([
    get('activity', { family: 'action', since: iso(nowMs - 7 * 86_400_000) }),
    get('events', { family: 'structural', stakes: true, include_future: true, since: iso(nowMs - 60 * 86_400_000) }),
    get('notes', { family: 'comment', since: iso(nowMs - 30 * 86_400_000) }),
  ]);
  return buildTimelineView(actions, stakes, comments, nowMs);
}

// ---------------------------------------------------------------------------
// Assemble (pure)
// ---------------------------------------------------------------------------

export { currencyFor };

export interface History {
  alerts_open: Record<string, string>;
  last_reports: Record<string, { health?: HealthReading; suppressed?: { rows: SuppressedRow[]; checked_at: string } }>;
  /** Stock-outs and suppressions open on the brand timeline, by fixed key. */
  timeline_tracks?: Record<string, StakeTrack>;
}

export interface AssembleInput {
  run_id: string;
  generated_at: string;
  today: string;
  accounts: Array<BoardAccount & { input: AccountInput; config: PortfolioConfig; managers: string[] }>;
  rules: RulesDoc[];
  timeline: TimelineView;
  history: History;
  warnings: string[];
}

/** A history file from an older or damaged run still loads: missing maps start empty. */
export function normalizeHistory(h: unknown): History {
  const o = (h && typeof h === 'object' ? h : {}) as Partial<History>;
  const isMap = (v: unknown): v is Record<string, never> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
  return {
    alerts_open: isMap(o.alerts_open) ? o.alerts_open : {},
    last_reports: isMap(o.last_reports) ? o.last_reports : {},
    timeline_tracks: isMap(o.timeline_tracks) ? o.timeline_tracks : {},
  };
}

export function assembleData(inp: AssembleInput & { plugin_version?: string | null }): { data: Record<string, unknown>; history: History } {
  // Keep open dates for accounts outside this run (a --brand run must not reset the others).
  const inRun = new Set(inp.accounts.map((a) => String(a.seller_id)));
  const kept = Object.fromEntries(Object.entries(inp.history.alerts_open).filter(([id]) => !inRun.has(id.split(':')[0]!)));
  const history: History = { alerts_open: kept, last_reports: inp.history.last_reports, timeline_tracks: inp.history.timeline_tracks ?? {} };
  const accounts: Record<string, unknown>[] = [];
  const alerts: Record<string, unknown>[] = [];
  const counts = { act: 0, watch: 0, clear: 0, stopped: 0 };
  const through = { ads: null as string | null, retail: null as string | null, inventory: null as string | null };
  const maxDay = (a: string | null, b: string | null): string | null => (a === null ? b : b === null ? a : a > b ? a : b);

  for (const acc of inp.accounts) {
    const a = acc.input;
    const res = evaluateAccount(a, acc.config, inp.today);
    const currency = currencyFor(acc.marketplace);
    for (const f of ['ads', 'retail', 'inventory'] as const) through[f] = maxDay(through[f], a.through[f]);
    if (res.severity === 2) counts.act++;
    else if (res.severity === 1) counts.watch++;
    else counts.clear++;
    if (res.stale.ads || res.stale.retail) counts.stopped++;

    const actions = inp.timeline.actions.get(acc.brand_slug) ?? [];
    for (const al of res.alerts) {
      const opened_on = inp.history.alerts_open[al.id] ?? inp.today;
      history.alerts_open[al.id] = opened_on;
      const withOpen = { ...al, opened_on } as Alert & { opened_on: string };
      alerts.push({ ...withOpen, currency, acted_on: markActedOn(withOpen, actions) });
    }

    const end = maxDay(a.through.ads, a.through.retail);
    const series = end
      ? Array.from({ length: 14 }, (_, i) => {
          const d = addDays(end, i - 13);
          return { d, sales: a.retail_daily.get(d)?.sales ?? null, spend: a.ads_daily.get(d)?.spend ?? null, ad_sales: a.ads_daily.get(d)?.ad_sales ?? null };
        })
      : [];
    const last = inp.history.last_reports[String(a.seller_id)] ?? {};
    accounts.push({
      seller_id: a.seller_id,
      brand_slug: acc.brand_slug,
      brand_name: acc.brand_name,
      account_name: acc.account_name,
      marketplace: acc.marketplace,
      account_type: acc.account_type,
      managers: acc.managers,
      severity: res.severity,
      alert_count: res.alerts.length,
      through: a.through,
      stale: res.stale,
      kpis: res.kpis,
      currency,
      series,
      normal: res.normal,
      top_skus: res.top_skus.slice(0, 5),
      activities: groupActivities(actions).slice(0, 5),
      upcoming: (inp.timeline.upcoming.get(acc.brand_slug) ?? []).slice(0, 5),
      note: inp.timeline.notes.get(acc.brand_slug) ?? null,
      health: a.health ?? null,
      suppressed: a.suppressed,
      suppressed_checked_at: last.suppressed?.checked_at ?? null,
    });
  }

  const sevRank = (x: Record<string, unknown>): number => Number(x.severity ?? 0);
  accounts.sort((x, y) => sevRank(y) - sevRank(x) || String(x.brand_name).localeCompare(String(y.brand_name)));
  alerts.sort((x, y) => sevRank(y) - sevRank(x) || Number(y.money_at_stake ?? 0) - Number(x.money_at_stake ?? 0));

  return {
    data: {
      meta: {
        schema: 1,
        run_id: inp.run_id,
        generated_at: inp.generated_at,
        data_through: through,
        counts,
        accounts_total: accounts.length,
        rules: RULE_IDS.map((id) => ({ id, ...RULE_TEXT[id] })),
        warnings: inp.warnings,
        plugin_version: inp.plugin_version ?? null,
      },
      accounts,
      alerts,
      rules: inp.rules,
    },
    history,
  };
}

// ---------------------------------------------------------------------------
// Run state and the command entry point
// ---------------------------------------------------------------------------

interface RunState {
  run_id: string;
  today: string;
  started_at: string;
  phase: 'reports' | 'assemble' | 'complete';
  jobs: ReportJob[];
  sellers: number[];
  /** Brands filter and reports flag the run was started with; a call with a different one starts a new run. */
  filter_key?: string;
}

/** A report reading older than this no longer drives alerts (it is still shown with its date). */
const REPORT_MAX_AGE_DAYS = 3;
/** An unfinished run older than this is abandoned and a new one starts (runs may cross UTC midnight). */
const RUN_MAX_AGE_MS = 2 * 60 * 60_000;
/** A report read this recently is reused instead of pulled again. */
const REPORT_REUSE_MS = 12 * 60 * 60_000;

/** A snapshot that must not publish: the caller keeps the previous data. */
export class SnapshotError extends Error {
  constructor(
    readonly kind: 'not_authenticated' | 'warehouse_unavailable' | 'no_accounts',
    message: string,
  ) {
    super(message);
  }
}

const AUTH_HINT = /credential|sign in|signed in|not_authenticated|session expired|session_expired|log ?in|401/i;

export interface SnapshotOptions {
  dataDir?: string;
  outDir?: string;
  budgetMs?: number;
  reports?: boolean;
  brands?: string[];
  newRun?: boolean;
  /** Post stock-out and suppression events to the brand timeline (default true; off for dry runs). */
  timelineWrites?: boolean;
  /** Test injection for the timeline post. */
  timelineDeps?: FlushDeps;
  /** Injection points for tests. */
  now?: () => number;
  reportDeps?: Partial<ReportDeps>;
}

export interface SnapshotResult {
  status: 'pending' | 'complete' | 'busy';
  run_id: string | null;
  phase: RunState['phase'] | null;
  reports: { total: number; done: number; failed: number; open: number };
  out_dir: string;
  /** True for a --brand run: its data is written to partial/ and must never be published. */
  partial?: boolean;
  data_file?: string;
  page_file?: string;
  /** site/index.html with today's data inside, for hosts that can only publish one document. */
  inline_file?: string;
  /** Stock-out and suppression events posted to the brand timeline this run. */
  timeline?: { posted: number; failed: number; skipped: boolean };
  /** sha256 of site/index.html: republish the page when it differs from the one last published. */
  page_sha256?: string;
  counts?: { act: number; watch: number; clear: number; stopped: number };
  accounts?: number;
  warnings: string[];
}

async function readJson<T>(path: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(path, 'utf-8')) as T;
  } catch {
    return fallback;
  }
}

async function writeJsonAtomic(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, `${JSON.stringify(value)}\n`, 'utf-8');
  await rename(tmp, path);
}

async function writeTextAtomic(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, text, 'utf-8');
  await rename(tmp, path);
}

function pidAlive(pid: unknown): boolean {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** A lock whose process is still alive counts as held, up to this cap (a hung call). */
const LOCK_HARD_CAP_MS = 15 * 60_000;
/** An empty or half-written lock counts as held only this long after it was last written. */
const LOCK_WRITE_GRACE_MS = 60_000;

/**
 * One run at a time per output folder (a scheduled run and "refresh my
 * dashboard" can overlap). The lock is held while its process is alive (up to
 * the hard cap), so a call killed by a shell time limit frees it at once. A
 * stale lock is removed and the exclusive create is retried, so two callers
 * cannot both take it; only the owner (by token) removes it.
 */
interface LockInfo {
  pid?: number;
  host?: string;
  at?: number;
  token?: string;
}

async function takeLock(path: string, nowMs: number, token: string): Promise<boolean> {
  await mkdir(dirname(path), { recursive: true });
  const host = hostname();
  const mine = JSON.stringify({ pid: process.pid, host, at: nowMs, token });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await writeFile(path, mine, { flag: 'wx' });
      // Read it back: a racing caller that judged an older lock stale may have replaced ours.
      const back = await readJson<{ token?: string } | null>(path, null);
      return back?.token === token;
    } catch {
      const raw = await readFile(path, 'utf-8').catch(() => null);
      let held: LockInfo | null = null;
      try {
        held = raw ? (JSON.parse(raw) as LockInfo) : null;
      } catch {
        held = null;
      }
      // Empty or half written: held only while it is fresh (being written right now). A lock left half
      // written by a killed process or a failed write is removed after the grace, like any stale lock.
      if (raw !== null && held === null) {
        const mtime = await stat(path).then((s) => s.mtimeMs, () => null);
        if (mtime !== null && nowMs - mtime < LOCK_WRITE_GRACE_MS) return false;
      }
      const young = held !== null && typeof held.at === 'number' && nowMs - held.at < LOCK_HARD_CAP_MS;
      // A pid only means something on its own machine; another host's lock is held until the hard cap.
      const alive = young && (held!.host && held!.host !== host ? true : pidAlive(held!.pid));
      if (alive) return false;
      // Remove it only if it is still the lock we judged stale.
      const again = await readFile(path, 'utf-8').catch(() => null);
      if (again === raw) await unlink(path).catch(() => undefined);
    }
  }
  return false;
}

async function releaseLock(path: string, token: string): Promise<void> {
  const held = await readJson<{ token?: string } | null>(path, null);
  if (held?.token === token) await unlink(path).catch(() => undefined);
}

async function pluginVersion(): Promise<string | null> {
  const v = await readJson<{ version?: string } | null>(pluginPath('.claude-plugin', 'plugin.json'), null);
  return v?.version ?? null;
}

const fresh = (iso: string | undefined, nowMs: number): boolean =>
  typeof iso === 'string' && nowMs - Date.parse(iso) <= REPORT_MAX_AGE_DAYS * 86_400_000;

/** The page with the data inside, before its LAST </body>; every < in the JSON escaped so no value can end the element. */
export function inlinePage(template: string, data: unknown): string {
  const json = JSON.stringify(data).replace(/</g, '\\u003c');
  const at = template.lastIndexOf('</body>');
  const tag = `<script type="application/json" id="portfolio-data">${json}</script>\n`;
  return at < 0 ? `${template}\n${tag}` : `${template.slice(0, at)}${tag}${template.slice(at)}`;
}

export async function runSnapshot(opts: SnapshotOptions = {}): Promise<SnapshotResult> {
  const now = opts.now ?? Date.now;
  const started = now();
  const budget = opts.budgetMs ?? 40_000;
  const out = opts.outDir ?? join(resolveDataDir(opts.dataDir), 'portfolio');
  const today = new Date(started).toISOString().slice(0, 10);
  const warnings: string[] = [];
  const empty = { total: 0, done: 0, failed: 0, open: 0 };
  const brandFilter = [...new Set(opts.brands ?? [])].sort();
  const partial = brandFilter.length > 0;
  // A --brand look never pulls reports: the full run may have the same reports open (no duplicate Amazon requests).
  const reportsOn = opts.reports !== false && !partial;
  const filterKey = `${brandFilter.join(',')}|${reportsOn ? 'reports' : 'no-reports'}`;
  // One state file per filter, so a --brand or --no-reports call never replaces the full run's state.
  const statePath = join(out, filterKey === '|reports' ? 'state.json' : `state-${createHash('sha256').update(filterKey).digest('hex').slice(0, 8)}.json`);
  const historyPath = join(out, 'history.json');
  const lockPath = join(out, 'run.lock');
  const lockToken = randomBytes(8).toString('hex');

  if (!(await takeLock(lockPath, started, lockToken))) {
    return { status: 'busy', run_id: null, phase: null, reports: empty, out_dir: out, warnings: ['Another dashboard update is running; try again in a few minutes.'] };
  }
  try {
    // Accounts (refresh a stale registry first).
    let { index } = await readIndex(opts.dataDir);
    let discoveryError: string | null = null;
    if (index.brands.length === 0 || isStale(index)) {
      try {
        index = (await runDiscoveryAndPersist({ dataDirOverride: opts.dataDir })).index;
      } catch (err) {
        discoveryError = err instanceof Error ? err.message : String(err);
        warnings.push('The brand list could not be refreshed; using the saved one.');
      }
    }
    const brands = filterIndex(index, 'active');
    const factList = await Promise.all(brands.map(async (b) => [b.slug, await readContextFacts(b.slug, opts.dataDir)] as const));
    const facts = new Map<string, ContextFacts>(factList);
    const retired = new Map<string, Set<number> | 'all'>();
    for (const [slug, f] of facts) retired.set(slug, f.allRetired ? 'all' : f.retiredSellers);
    const board = boardAccounts(brands, retired, partial ? new Set(brandFilter) : undefined);
    // An empty board is never published over the shared page (a fresh sandbox with no sign-in reads no brands).
    if (!partial && board.length === 0) {
      if (discoveryError && AUTH_HINT.test(discoveryError)) {
        throw new SnapshotError('not_authenticated', `MixShift could not list your brands because the sign-in is missing or expired (${discoveryError}).`);
      }
      if (discoveryError) throw new SnapshotError('warehouse_unavailable', `MixShift could not list your brands (${discoveryError}). Try again later.`);
      throw new SnapshotError('no_accounts', 'No active brand has ads or retail data switched on, so there is nothing to show yet.');
    }
    const history = normalizeHistory(await readJson<unknown>(historyPath, null));

    // Resume an unfinished run started with the same filter in the last 2 hours (even across UTC midnight), else start one.
    let state = await readJson<RunState | null>(statePath, null);
    const reusable =
      state !== null &&
      Array.isArray(state.jobs) &&
      !opts.newRun &&
      state.phase !== 'complete' &&
      (state.filter_key ?? '|reports') === filterKey &&
      Array.isArray(state.sellers) &&
      state.sellers.some((id) => board.some((a) => a.seller_id === id)) &&
      started - Date.parse(state.started_at) <= RUN_MAX_AGE_MS;
    if (!reusable) {
      const readAt = (id: number, kind: 'suppressed' | 'health'): number => {
        const r = history.last_reports[String(id)] ?? {};
        const t = kind === 'health' ? r.health?.checked_at : r.suppressed?.checked_at;
        const ms = t ? Date.parse(t) : NaN;
        return Number.isFinite(ms) ? ms : 0; // an unreadable date counts as never read
      };
      const lastRead = (id: number): number => Math.min(readAt(id, 'suppressed'), readAt(id, 'health'));
      // Skip a report read in the last 12 hours (a chat refresh after the scheduled run), unless --new.
      const due = (id: number, kind: 'suppressed' | 'health'): boolean => Boolean(opts.newRun) || started - readAt(id, kind) >= REPORT_REUSE_MS;
      // Oldest reading first, so a large portfolio does not starve the same accounts every day.
      const jobs: ReportJob[] =
        !reportsOn
          ? []
          : board
              .filter((a) => a.account_type === 'SC' && a.retail_active)
              .sort((x, y) => lastRead(x.seller_id) - lastRead(y.seller_id) || x.seller_id - y.seller_id)
              .flatMap((a) =>
                (['suppressed', 'health'] as const)
                  .filter((kind) => due(a.seller_id, kind))
                  .map((kind) => ({ seller_id: a.seller_id, kind, marketplace_id: marketplaceIdFor(a.marketplace), status: 'pending' as const })),
              );
      state = {
        run_id: `${today}-${createHash('sha256').update(String(started)).digest('hex').slice(0, 6)}`,
        today,
        started_at: new Date(started).toISOString(),
        phase: jobs.length ? 'reports' : 'assemble',
        jobs,
        sellers: board.map((a) => a.seller_id),
        filter_key: filterKey,
      };
      await writeJsonAtomic(statePath, state);
    }
    const run = state!;

    const summarize = (s: RunState): SnapshotResult['reports'] => ({
      total: s.jobs.length,
      done: s.jobs.filter((j) => j.status === 'done').length,
      failed: s.jobs.filter((j) => j.status === 'failed').length,
      open: s.jobs.filter((j) => j.status === 'pending' || j.status === 'starting' || j.status === 'started').length,
    });

    if (run.phase === 'reports') {
      const left = budget - (now() - started);
      const deps: ReportDeps = {
        startReport: (i) => amazon.startReport(i, { dataDirOverride: opts.dataDir }),
        pollReport: (id) => amazon.pollReport(id, { dataDirOverride: opts.dataDir }),
        getReportDocument: (id) => amazon.getReportDocument(id, { dataDirOverride: opts.dataDir }),
        now,
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        ...opts.reportDeps,
      };
      await advanceReports(run.jobs, deps, {
        budgetMs: Math.max(0, left - ASSEMBLE_RESERVE_MS),
        deadlineMs: Date.parse(run.started_at) + REPORT_DEADLINE_MS,
        onProgress: () => writeJsonAtomic(statePath, run),
      });
      if (reportsComplete(run.jobs)) run.phase = 'assemble';
      await writeJsonAtomic(statePath, run);
      if (run.phase !== 'assemble' || budget - (now() - started) < ASSEMBLE_RESERVE_MS) {
        return { status: 'pending', run_id: run.run_id, phase: run.phase, reports: summarize(run), out_dir: out, partial, warnings };
      }
    }

    // Assemble: only the run's own accounts, every read in parallel.
    const runDay = run.today;
    const runSellers = new Set(run.sellers);
    const runBoard = board.filter((a) => runSellers.has(a.seller_id));
    // A resumed run whose accounts are no longer on the board must not publish a short or empty page.
    if (!partial && runBoard.length === 0) {
      throw new SnapshotError('no_accounts', "None of this run's accounts are active any more; run again to start a fresh update.");
    }
    for (const j of run.jobs) {
      const key = String(j.seller_id);
      const rec = (history.last_reports[key] ??= {});
      if (j.status === 'done' && j.kind === 'health' && j.health) rec.health = j.health;
      if (j.status === 'done' && j.kind === 'suppressed' && j.suppressed) rec.suppressed = { rows: j.suppressed, checked_at: j.finished_at ?? new Date(now()).toISOString() };
      if (j.status === 'failed') {
        const acc = runBoard.find((a) => a.seller_id === j.seller_id);
        const who = acc ? `${acc.account_name} ${acc.marketplace}` : 'One account';
        warnings.push(`${who}: the ${j.kind === 'health' ? 'account health' : 'suppressed listings'} report was not pulled today; showing the last reading.`);
      }
    }

    const sellerIds = runBoard.map((a) => a.seller_id);
    const slugs = [...new Set(runBoard.map((a) => a.brand_slug))];
    const [wh, timeline, managers, configList, version] = await Promise.all([
      sellerIds.length ? fetchWarehouse(sellerIds, runDay, { dataDirOverride: opts.dataDir }) : Promise.resolve(null),
      fetchTimeline(opts.dataDir, now(), warnings),
      fetchAssignments(opts.dataDir).catch(() => {
        warnings.push('Account manager assignments could not be read.');
        return new Map<string, string[]>();
      }),
      Promise.all(
        slugs.map((slug) =>
          brandConfig(slug, runBoard.find((a) => a.brand_slug === slug)!.brand_name, facts.get(slug) ?? { acosPlaceholder: false, retiredSellers: new Set(), allRetired: false }, opts.dataDir),
        ),
      ),
      pluginVersion(),
    ]);

    // Without ads or retail the board would read every account as "data stopped": never publish that.
    const core = (wh?.errors ?? []).filter((e) => e.family === 'ads' || e.family === 'retail');
    if (core.length) {
      const msg = core.map((e) => `${e.family}: ${e.message}`).join('; ');
      if (AUTH_HINT.test(msg)) throw new SnapshotError('not_authenticated', `MixShift could not read the warehouse because the sign-in is missing or expired (${msg}).`);
      throw new SnapshotError('warehouse_unavailable', `The ads or retail data could not be read, so the dashboard was not updated (${msg}). Try again later.`);
    }
    for (const e of wh?.errors ?? []) warnings.push(`The ${e.family} data could not be read: ${e.message}`);
    const configs = new Map<string, PortfolioConfig>();
    const rulesDocs: RulesDoc[] = [];
    configList.forEach((c, i) => {
      if (c.warning) warnings.push(c.warning);
      configs.set(slugs[i]!, c.config);
      rulesDocs.push(c.rules);
    });

    const nowMs = now();
    const lastDay = (m: ReadonlyMap<string, unknown> | undefined): string | null => (m && m.size ? [...m.keys()].sort().at(-1)! : null);
    const accounts = runBoard.map((acc) => {
      const last = history.last_reports[String(acc.seller_id)] ?? {};
      const inv = wh?.inventory.get(acc.seller_id);
      const input: AccountInput = {
        ...acc,
        through: {
          ads: lastDay(wh?.ads.get(acc.seller_id)),
          retail: lastDay(wh?.retail.get(acc.seller_id)),
          inventory: inv?.snap ?? null,
          products: wh?.skuEnd.get(acc.seller_id) ?? null,
        },
        ads_daily: wh?.ads.get(acc.seller_id) ?? new Map(),
        retail_daily: wh?.retail.get(acc.seller_id) ?? new Map(),
        limits: wh?.limits.get(acc.seller_id) ?? { sales: null, spend: null },
        skus: (wh?.skus.get(acc.seller_id) ?? []).map((s) => ({ ...s, fulfillable: inv ? inv.byAsin.get(s.asin) ?? null : null })),
        // Old readings are shown with their date but no longer raise alerts.
        health: last.health && fresh(last.health.checked_at, nowMs) ? last.health : null,
        suppressed: last.suppressed && fresh(last.suppressed.checked_at, nowMs) ? last.suppressed.rows : null,
        active_events: timeline.active.get(acc.brand_slug) ?? [],
        actions: timeline.actions.get(acc.brand_slug) ?? [],
      };
      return { ...acc, input, config: configs.get(acc.brand_slug) ?? { ...DEFAULT_CONFIG }, managers: managers.get(acc.brand_slug) ?? [] };
    });

    const { data, history: nextHistory } = assembleData({
      run_id: run.run_id,
      generated_at: new Date(nowMs).toISOString(),
      today: runDay,
      accounts,
      rules: rulesDocs,
      timeline,
      history,
      warnings,
      plugin_version: version,
    });
    (data.meta as Record<string, unknown>).partial = partial;
    // Show the last readings (with their dates) even when they are too old to alert on.
    for (const doc of data.accounts as Array<Record<string, unknown>>) {
      const last = history.last_reports[String(doc.seller_id)] ?? {};
      if (doc.health === null && last.health) doc.health = last.health;
      if (doc.suppressed === null && last.suppressed) doc.suppressed = last.suppressed.rows;
    }

    // A --brand run never touches site/ (what gets published).
    const dir = join(out, partial ? 'partial' : 'site');
    const dataFile = join(dir, 'data.json');
    const pageFile = join(dir, 'index.html');
    const inlineFile = join(dir, 'inline.html');
    await writeJsonAtomic(dataFile, data);
    let pageSha: string | undefined;
    try {
      const template = await readFile(pluginPath('skills', SKILL_ID, 'assets', 'dashboard.html'), 'utf-8');
      await writeTextAtomic(pageFile, template);
      await writeTextAtomic(inlineFile, inlinePage(template, data));
      pageSha = createHash('sha256').update(template, 'utf8').digest('hex');
    } catch {
      warnings.push('The page template could not be copied.');
    }
    // Stock-out and suppression events on the brand timeline: full runs only, fresh data only, top sellers only.
    let timelineOutcome: SnapshotResult['timeline'] = { posted: 0, failed: 0, skipped: true };
    if (!partial && opts.timelineWrites !== false) {
      const inputs: TransitionInput[] = accounts
        .filter((acc) => acc.account_type === 'SC' && acc.retail_active)
        .map((acc) => {
          const inv = wh?.inventory.get(acc.seller_id) ?? null;
          const invFresh = inv !== null && daysBetween(inv.snap, runDay) <= STALE_DAYS.inventory;
          const sup = history.last_reports[String(acc.seller_id)]?.suppressed ?? null;
          return {
            brand_slug: acc.brand_slug,
            seller_id: acc.seller_id,
            account_name: acc.account_name,
            marketplace: acc.marketplace,
            top_asins: rankTopSkus(acc.input.skus, acc.config).map((s) => s.asin.toUpperCase()),
            inventory: invFresh ? inv : null,
            suppressed: sup && fresh(sup.checked_at, nowMs) ? sup : null,
          };
        });
      // Stage first and save it, so a run killed mid-post retries the same keys next time instead of opening new ones.
      nextHistory.timeline_tracks = stageTransitions(nextHistory.timeline_tracks ?? {}, planTransitions(nextHistory.timeline_tracks ?? {}, inputs));
      await writeJsonAtomic(historyPath, nextHistory);
      const client = opts.timelineDeps ? null : createTimelineClient({ dataDirOverride: opts.dataDir });
      const deps: FlushDeps = opts.timelineDeps ?? {
        post: (input) => client!.postEvent(input, { timeoutMs: TIMELINE_POST_TIMEOUT_MS }),
        corroborate: (id, input) => client!.corroborateEvent(id, input, { timeoutMs: TIMELINE_POST_TIMEOUT_MS }),
        now,
      };
      // Within this call's budget (the data is already written), at most a few dozen calls a run.
      const res = await flushTransitions(nextHistory.timeline_tracks, deps, run.run_id, {
        deadlineMs: started + budget - 2_000,
        maxCalls: TIMELINE_MAX_CALLS,
      });
      nextHistory.timeline_tracks = res.open;
      timelineOutcome = { posted: res.posted, failed: res.failed, skipped: false };
      if (res.failed) warnings.push(`${res.failed} stock-out or suppression event(s) could not be written to the brand timeline; retryable ones are tried again on the next run.`);
      if (res.stopped) warnings.push('Some stock-out or suppression events wait for the next run (time or call limit reached).');
    }
    await writeJsonAtomic(historyPath, nextHistory);
    run.phase = 'complete';
    await writeJsonAtomic(statePath, run);

    const meta = data.meta as { counts: SnapshotResult['counts'] };
    return {
      status: 'complete',
      run_id: run.run_id,
      phase: 'complete',
      reports: summarize(run),
      out_dir: out,
      partial,
      data_file: dataFile,
      page_file: pageFile,
      inline_file: inlineFile,
      timeline: timelineOutcome,
      page_sha256: pageSha,
      counts: meta.counts,
      accounts: accounts.length,
      warnings,
    };
  } finally {
    await releaseLock(lockPath, lockToken);
  }
}
