// Limit predictor: the 5-hour and weekly utilisation with a prediction ("5-hour limit 42% · reset 21:00 · at this pace
// used up at 20:15"), the check before a work plan starts, and the hard session limit for work plan items.
import fs from 'node:fs';
import { db, event, setting, setSetting } from './db.js';
import { CREDENTIALS, MEASUREMENTS } from './paths.js';
import { MINUTE, HOUR } from './time.js';
import { decimal } from './text.js';
import { LOCAL } from './agent/models.js';
import { config } from './config.js';
import { readJsonOr } from './util.js';

// Sources, from reliable to fallback:
// 1. /api/oauth/usage (what /usage shows in Claude Code) with the OAuth login of the CLI: always current (also during a
//    long turn and for usage outside Steward), accurate to 0.1% (utilization_precise) and with the exact reset time.
//    The token is only used in the Authorization header; never logged, shown or stored. Fetched every 5 min when
//    something is running, otherwise every 30 min, and shortly after every rate_limit_event; on 429/error a rest of
//    15 min. If the login has expired, nothing (the CLI refreshes it itself at the next turn).
// 2. rate_limit_event in the stream-json of the CLI: once per turn (even for a turn of forty minutes), rounded to 1%.
// 3. Own counters (conversations.tokens, without local-model chats): tokens since the last measurement × the measured
//    tokens per percent. Only if the last measurement is older than 10 min; also converts "X% left" into tokens.

const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
const DAY = 24 * HOUR;
const WINDOW_MS = { five_hour: 5 * HOUR, seven_day: 7 * DAY };
// A weekly window of one model family next to the shared one (#806). The CLI reports it by this name only in a turn on that
// model ("Current week (Fable)" in /usage); a turn on another model reports the same scope under a hashed id in
// usageScopes.others. SCOPES keeps which id belongs to which window.
const MODEL_WINDOWS = { seven_day_overage_included: 'fable' };
const SCOPES = 'limit_scopes';
const KEEP_MS = 8 * DAY; // measurements older than this are deleted
const USAGE_TIMEOUT_MS = 10_000;
const USAGE_REST_MS = 15 * MINUTE; // after an error
const USAGE_FRESH_MS = 15 * MINUTE; // a usage measurement this recent wins over the events
const ESTIMATE_AFTER_MS = 10 * MINUTE; // own counters only when the last measurement is older
const ACTIVE_MS = 15 * MINUTE;
const RECENT_MS = 10 * MINUTE;
const FETCH_ACTIVE_MS = 5 * MINUTE, FETCH_IDLE_MS = 30 * MINUTE, FETCH_EARLY_MS = 2 * MINUTE;
const TICK_FIRST_MS = 20_000, TICK_MS = MINUTE;
const PACE_MIN_MS = 5 * MINUTE; // a shorter reference period gives no pace
const KEY_ROUND_MS = 5 * MINUTE; // the "used up at" time only changes the visible state in steps of this size
const ERROR_TEXT_MAX = 60;
const FACTOR_ITEMS = 100, FACTOR_MIN_ITEMS = 3;
const MIN_STEP = { five_hour: 0.03, seven_day: 0.02 }; // less measured usage gives no tokens per percent
const MIN_WINDOW_UTIL = 0.05; // finished 5-hour windows that used less are noise
const JUMP_UP = 2.5, JUMP_DOWN = 0.4; // ratio change between usable windows that marks a plan change
// Hard session limit on the MEASURED utilisation: stop = no new work plan item until the reset; serial = at most
// one item at a time (parallel large items went from 80% to 100% in 5 minutes).
const SESSION_STOP = config.limits.session_stop;
const SESSION_SERIAL = config.limits.session_serial;
// Weekly limit: from WEEK_STOP no new item until the weekly reset; from WEEK_SERIAL, and only when more than WEEK_AHEAD
// ahead of the elapsed part of the week = Sonnet only and one item at a time.
const WEEK_STOP = config.limits.week_stop;
const WEEK_SERIAL = config.limits.week_serial;
const WEEK_AHEAD = config.limits.week_ahead;
const PLAN_FACTOR_MIN_ITEMS = 2, PLAN_FACTOR_WEIGHT = 2; // damping towards the general factor

db.exec(`CREATE TABLE IF NOT EXISTS limit_measurements (time INTEGER NOT NULL, win TEXT NOT NULL, util REAL NOT NULL, reset INTEGER,
  tokens INTEGER NOT NULL DEFAULT 0, source TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS limit_measurements_time ON limit_measurements(win, time);`);

// early: fetch the precise state at the next tick (after a rate_limit_event); previousKey: last visible state sent.
const ticker = { early: false, previousKey: '', listeners: [] };
const usage = { last: 0, ok: 0, error: '', restUntil: 0 };

const measurements = (win, since) => db.prepare('SELECT time, util, reset, tokens, source FROM limit_measurements WHERE win = ? AND time > ? ORDER BY time').all(win, since);

// Total of the own counter (all Claude chats together, local-model chats excluded). A deleted chat makes the total
// drop; such steps do not count.
function tokensNow() {
  try { return db.prepare("SELECT COALESCE(SUM(tokens), 0) AS n FROM conversations WHERE COALESCE(model, '') != ? AND COALESCE(model_choice, '') != ?").get(LOCAL, LOCAL).n; }
  catch { return 0; } // no conversations table (yet)
}
function lastActivity() { try { return db.prepare('SELECT MAX(updated) AS t FROM conversations').get().t || 0; } catch { return 0; } }

export function note(win, util, reset, source, now = Date.now()) {
  if (!(WINDOW_MS[win] || MODEL_WINDOWS[win]) || typeof util !== 'number' || !Number.isFinite(util)) return;
  db.prepare('INSERT INTO limit_measurements (time, win, util, reset, tokens, source) VALUES (?, ?, ?, ?, ?, ?)')
    .run(now, win, Math.max(0, util), Number.isFinite(reset) ? reset : null, tokensNow(), source);
  db.prepare('DELETE FROM limit_measurements WHERE time < ?').run(now - KEEP_MS);
}

// Source 2: a rate_limit_event from the agent; set() stores the new limits setting.
export function onEvent(info, now = Date.now(), set = null) {
  set?.({ ...(info || {}), updated: now, source: 'event' });
  const w = info?.unifiedWindows || (info?.rateLimitType ? { [info.rateLimitType]: { utilization: info.utilization, resetsAt: info.resetsAt } } : {});
  for (const [v, x] of Object.entries(w)) note(v, MODEL_WINDOWS[v] && x?.status === 'rejected' ? 1 : x?.utilization, x?.resetsAt ? x.resetsAt * 1000 : NaN, 'event', now);
  noteScopes(info, now);
  ticker.early = true;
}
function noteScopes(info, now) {
  const { claimed, others } = info?.usageScopes || {};
  const known = setting(SCOPES) || {};
  const win = Object.keys(info?.unifiedWindows || {}).find((v) => MODEL_WINDOWS[v]);
  if (win && claimed?.usage_scope && known[claimed.usage_scope] !== win) {
    known[claimed.usage_scope] = win;
    setSetting(SCOPES, known);
  }
  for (const [id, x] of [...Object.entries(others || {}), ...(claimed ? [[claimed.usage_scope, claimed]] : [])]) {
    if (Object.hasOwn(known, id)) note(known[id], x?.at_limit ? 1 : x?.utilization, x?.resets_at ? x.resets_at * 1000 : NaN, 'event', now);
  }
}
// The weekly limit of one model family when it is used up → { kind, window, family, util, reset }, else null (also without
// data). The highest value of the running window counts: parallel processes report out of order.
export function modelLimit(family, now = Date.now()) {
  const window = Object.keys(MODEL_WINDOWS).find((v) => MODEL_WINDOWS[v] === family);
  if (!window) return null;
  const last = db.prepare('SELECT reset FROM limit_measurements WHERE win = ? AND reset IS NOT NULL ORDER BY time DESC, rowid DESC LIMIT 1').get(window);
  if (!last || last.reset <= now) return null;
  const { util } = db.prepare('SELECT MAX(util) AS util FROM limit_measurements WHERE win = ? AND ABS(reset - ?) <= ?').get(window, last.reset, 10 * MINUTE);
  return util >= WEEK_STOP ? { kind: 'stop', window, family, util, reset: last.reset } : null;
}

// Source 1: /api/oauth/usage.
function readLogin() {
  return readJsonOr(CREDENTIALS, null)?.claudeAiOauth || null;
}
const windowOf = (x) => (x && typeof x === 'object'
  ? { util: Number(x.utilization_precise ?? x.utilization) / 100, reset: x.resets_at ? Date.parse(x.resets_at) : NaN }
  : x === null ? { util: 0, reset: NaN } : null);
// → { five_hour, seven_day } or null; writes the measurements and updates the limits setting via set(). fetcher can be injected (test).
/** @param {{ now?: number, fetcher?: UsageFetch, set?: ((value: object) => void) | null, current?: () => object }} [deps] */
async function fetchUsage({ now = Date.now(), fetcher = globalThis.fetch, set = null, current = undefined } = {}) {
  usage.last = now;
  const login = readLogin();
  if (!login?.accessToken) { usage.error = 'no login'; return null; }
  if (login.expiresAt && login.expiresAt < now) { usage.error = 'login expired'; return null; }
  let d;
  try {
    const r = await fetcher(USAGE_URL, { headers: { Authorization: `Bearer ${login.accessToken}`, 'anthropic-beta': 'oauth-2025-04-20', 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(USAGE_TIMEOUT_MS), redirect: 'error' }); // the token goes to this address only
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    d = await r.json();
  } catch (e) {
    const error = String(e?.message || e).slice(0, ERROR_TEXT_MAX); // never headers or token in a message
    if (usage.error !== error) event('error', `Fetching the limit status (/usage) failed: ${error}; falling back to the stream events`);
    usage.error = error; usage.restUntil = now + USAGE_REST_MS;
    return null;
  }
  const windows = {};
  for (const v of Object.keys(WINDOW_MS)) {
    const w = windowOf(d?.[v]);
    if (!w || !Number.isFinite(w.util)) continue;
    windows[v] = w; note(v, w.util, w.reset, 'usage', now);
  }
  if (!Object.keys(windows).length) { usage.error = 'unknown answer'; return null; }
  usage.ok = now; usage.error = '';
  // Read only now: an event that arrived while fetching (a rejected limit) must not be written over.
  if (set) set(withWindows(current?.() || {}, windows, now));
  return windows;
}
// The top-level status the status page reads: 'rejected' or a warning of the last event lasts until its reset.
function statusAfter(old, uw, now) {
  if (Object.values(uw).some((w) => w.status === 'rejected')) return 'rejected';
  return old.status && !(old.resetsAt * 1000 <= now) ? old.status : 'allowed';
}
function withWindows(old, windows, now) {
  const uw = { ...(old.unifiedWindows || {}) };
  for (const [v, w] of Object.entries(windows)) {
    // What a stream event said about a window holds for that window only, not for the one after its reset.
    const same = sameWindow(uw[v]?.resetsAt * 1000, w.reset);
    uw[v] = { ...(uw[v] || {}), utilization: w.util, resetsAt: Number.isFinite(w.reset) ? Math.round(w.reset / 1000) : null, status: (same && uw[v]?.status) || 'allowed' };
  }
  return { ...old, unifiedWindows: uw, updated: now, source: 'usage', status: statusAfter(old, uw, now) };
}

// Tokens per percent: the sum of the token steps divided by the sum of the limit steps between consecutive
// measurements of the same source in the same window (last 7 days), counting only measurements after the last plan
// change (see planChange). Usage outside Steward makes the ratio lower, so it is conservative.
const sameWindow = (a, b) => (a == null && b == null) || (a != null && b != null && Math.abs(a - b) <= 10 * MINUTE);

// Sum of util and token steps over the rows of one source in the same window. Each CLI process reports the state of its
// own last answer, so with parallel processes the values arrive out of order: a step counts only above the highest state
// seen so far, otherwise the same percent counts again after every older answer (#687). A token total that drops (a
// deleted chat) restarts the token count there.
function steps(rows) {
  let du = 0, dt = 0;
  for (const source of ['usage', 'event']) {
    let top = null;
    for (const b of rows) {
      if (b.source !== source) continue;
      if (!top || !sameWindow(top.reset, b.reset)) { top = b; continue; }
      if (b.tokens < top.tokens) { top = { ...b, util: Math.max(top.util, b.util) }; continue; }
      if (b.util <= top.util) continue;
      du += b.util - top.util; dt += b.tokens - top.tokens; top = b;
    }
  }
  return { du, dt };
}

// Moment (ms) of the last subscription change, or 0 when there is none. limits.since (date-time) overrides detection.
// Detection: per five_hour window (the running one included) the ratio tokens/util; windows under MIN_WINDOW_UTIL are
// skipped; a ratio more than JUMP_UP× above or JUMP_DOWN× below the previous usable window is a jump (upgrade or
// downgrade); everything before the last jump is ignored.
export function planChange(now = Date.now()) {
  const override = Date.parse(config.limits.since || '');
  if (Number.isFinite(override)) return override;
  const groups = [];
  for (const r of measurements('five_hour', now - KEEP_MS)) {
    if (r.reset == null) continue; // idle measurements without a running window
    const g = groups.at(-1);
    if (g && sameWindow(g.reset, r.reset)) g.rows.push(r); else groups.push({ reset: r.reset, rows: [r] });
  }
  let previous = null, since = 0;
  for (const g of groups) {
    const { du, dt } = steps(g.rows);
    if (du < MIN_WINDOW_UTIL || dt <= 0) continue;
    const ratio = dt / du;
    if (previous != null && (ratio > previous * JUMP_UP || ratio < previous * JUMP_DOWN)) since = g.rows[0].time;
    previous = ratio;
  }
  return since;
}

// Tokens per unit of utilisation (1 = 100%) in a window, or null if there is too little data.
export function tokensPerUnit(win, now = Date.now()) {
  const since = planChange(now);
  let rows = measurements(win, Math.max(now - WINDOW_MS.seven_day, since - 1));
  // The weekly window has no clean history of its own: only the running week after the change counts.
  if (win === 'seven_day' && rows.length) { const current = rows.at(-1).reset; rows = rows.filter((x) => sameWindow(x.reset, current)); }
  const { du, dt } = steps(rows);
  return du >= MIN_STEP[win] && dt > 0 ? dt / du : null;
}

// Choosing the source: usage if it gave a measurement in the last USAGE_FRESH_MS, otherwise the events.
export function state(win = 'five_hour', now = Date.now()) {
  const rows = measurements(win, now - WINDOW_MS[win] - HOUR);
  if (!rows.length) return null;
  const source = rows.some((r) => r.source === 'usage' && r.time > now - USAGE_FRESH_MS) ? 'usage' : rows.at(-1).source;
  const own = rows.filter((r) => r.source === source);
  // An answer of a window that has ended may still arrive after one of the running window.
  const last = own.filter((r) => !r.reset || r.reset > now).at(-1) || own.at(-1);
  if (last.reset && last.reset <= now) return { win, util: 0, reset: null, expired: true, source, updated: last.time, rows: [] };
  // The highest state of the last minutes: an older answer must not lower it (#687). A real drop (plan change) still
  // comes through after RECENT_MS.
  let util = Math.max(...own.filter((r) => sameWindow(r.reset, last.reset) && r.time > last.time - RECENT_MS).map((r) => r.util)), stateSource = source;
  const tokensPerUnitNow = tokensPerUnit(win, now), added = tokensNow() - last.tokens;
  if (now - last.time > ESTIMATE_AFTER_MS && added > 0 && tokensPerUnitNow) { util = Math.min(1, util + added / tokensPerUnitNow); stateSource = 'estimate'; }
  return { win, util, reset: last.reset, source: stateSource, updated: last.time, tokensPerUnitNow, rows: own.filter((r) => sameWindow(r.reset, last.reset)) };
}
// Pace = sliding average over the last hour: (state now − state an hour ago) / time. If the window started less than
// an hour ago, the start counts (state 0).
export function predict(now = Date.now(), win = 'five_hour') {
  const s = state(win, now);
  if (!s) return null;
  const pct = Math.round(s.util * 1000) / 10;
  if (s.expired) return { win, pct: 0, reset: null, pace: 0, on: null, onForReset: false, source: s.source, updated: s.updated, expired: true };
  const ref = paceReference(s, now, win);
  const dt = ref ? now - ref.time : 0;
  const perMs = ref && dt >= PACE_MIN_MS ? Math.max(0, (s.util - ref.util) / dt) : 0;
  const on = s.util >= 1 ? now : perMs > 0 ? Math.round(now + (1 - s.util) / perMs) : null;
  return { win, pct, reset: s.reset, pace: Math.round(perMs * HOUR * 1000) / 10, on, onForReset: !!(on && (!s.reset || on < s.reset)),
    source: s.source, updated: s.updated, tokensPerPercent: s.tokensPerUnitNow ? Math.round(s.tokensPerUnitNow / 100) : null };
}
function paceReference(s, now, win) {
  const limit = now - HOUR, begin = s.reset ? s.reset - WINDOW_MS[win] : null;
  if (begin != null && begin >= limit) return { time: begin, util: 0 };
  return [...s.rows].reverse().find((r) => r.time <= limit) || (begin != null ? { time: begin, util: 0 } : s.rows[0]);
}

// Rows of the measurements file as arrays (without the header line).
function measurementRows() {
  try { return fs.readFileSync(MEASUREMENTS, 'utf8').trim().split('\n').slice(1).map((r) => r.split(',')); } catch { return []; } // no measurements yet
}
const factorOf = (rows) => {
  const s = rows.reduce((n, [x]) => n + x, 0), w = rows.reduce((n, [, x]) => n + x, 0);
  return w / s;
};
const round2 = (x) => Math.round(x * 100) / 100;
// Measured factor actual/estimate from the measurements file (last FACTOR_ITEMS items with both numbers); fewer than
// FACTOR_MIN_ITEMS → factor 1.
export function factor() {
  const ok = measurementRows().map((r) => [Number(r[3]), Number(r[4])]).filter(([s, w]) => s > 0 && w > 0).slice(-FACTOR_ITEMS);
  return ok.length >= FACTOR_MIN_ITEMS ? { factor: round2(factorOf(ok)), n: ok.length } : { factor: 1, n: ok.length };
}
// Factor of one plan: only its finished items count (outcome klaar). From PLAN_FACTOR_MIN_ITEMS items on it is weighed
// against the general factor, (n × plan + 2 × general) / (n + 2), so that one overrun does not block the plan.
export function planFactor(name) {
  const general = factor();
  const ok = measurementRows().filter((r) => r[1] === name && (r[7] === 'done' || r[7] === 'klaar')).map((r) => [Number(r[3]), Number(r[4])]).filter(([s, w]) => s > 0 && w > 0);
  if (!name || ok.length < PLAN_FACTOR_MIN_ITEMS) return { factor: general.factor, n: ok.length, source: 'general' };
  const n = ok.length, f = (n * factorOf(ok) + PLAN_FACTOR_WEIGHT * general.factor) / (n + PLAN_FACTOR_WEIGHT);
  return { factor: round2(f), n, source: 'plan' };
}
// plan = read() from lib/workplan.js. Estimate = sum of the Last lines of the open items, otherwise the plan's Totaal
// line. → per window what is left (in tokens via tokens per percent) next to what the plan is expected to need.
export function planLimit(plan, now = Date.now()) {
  const open = (plan?.points || []).filter((p) => !p.ready);
  let estimate = open.reduce((n, p) => n + (p.last?.estimate || 0), 0), source = 'items';
  if (!estimate) {
    const m = String(plan?.context || '').match(/(?:Total|Totaal):\s*~?\s*([\d.,]+)\s*M/i);
    estimate = m ? Math.round(decimal(m[1]) * 1e6) : 0; source = 'total';
  }
  if (!estimate) return null;
  const f = factor();
  const needed = Math.round(estimate * f.factor);
  const windows = Object.keys(WINDOW_MS).map((v) => {
    const s = state(v, now);
    if (!s) return { win: v, pct: null };
    const tokensPerUnitNow = s.tokensPerUnitNow ?? tokensPerUnit(v, now);
    const over = tokensPerUnitNow ? Math.round((1 - s.util) * tokensPerUnitNow) : null;
    return { win: v, pct: Math.round(s.util * 1000) / 10, reset: s.reset, over, shortage: over != null && needed > over };
  });
  return { estimate, source, factor: f.factor, measurements: f.n, needed, windows, warning: windows.some((x) => x.shortage) };
}

// Does an item with this estimate (times the factor of its plan) still fit under the session limit? → null (start) or
// { reset, util, expected, needed, over } (wait until the reset). No data, no estimate or an item that would not even
// fit in an empty session: just start (never block on a guess). expected = utilisation after the item (1 = 100%).
// reserved = tokens the running items are still expected to use (their plan factor already applied).
/**
 * @param {number} estimate @param {string | null} [plan] @param {number} [now] @param {number} [reserved]
 * @returns {{ reset: number, util: number, expected: number, needed: number, over: number, weekUtil?: number } | null}
 */
export function waitOnSession(estimate, plan = null, now = Date.now(), reserved = 0) {
  if (!estimate) return null;
  const s = state('five_hour', now);
  if (!s?.reset || s.reset <= now) return null;
  const tokensPerUnitNow = s.tokensPerUnitNow ?? tokensPerUnit('five_hour', now);
  if (!tokensPerUnitNow) return null;
  const needed = Math.round(estimate * planFactor(plan).factor), expected = s.util + (needed + reserved) / tokensPerUnitNow;
  return expected > SESSION_STOP && needed <= SESSION_STOP * tokensPerUnitNow
    ? { reset: s.reset, util: s.util, expected, needed, over: Math.round((SESSION_STOP - s.util) * tokensPerUnitNow) } : null;
}
// The weekly window: { util, reset, elapsed (0..1), ahead }. The reset is that of Anthropic's window; "elapsed" is clamped
// because now can be just past the reset before the next measurement arrives.
export function weekState(now = Date.now()) {
  const s = state('seven_day', now);
  if (!s?.reset || s.reset <= now) return null;
  const elapsed = Math.min(1, Math.max(0, (now - (s.reset - WINDOW_MS.seven_day)) / WINDOW_MS.seven_day));
  return { util: s.util, reset: s.reset, elapsed, ahead: s.util >= WEEK_SERIAL && s.util > elapsed + WEEK_AHEAD };
}
// Hard limits on the MEASURED utilisation → null or { kind, window, util (session), weekUtil, reset, sonnetOnly }.
// stop = no new item until `reset` (of the window named in `window`); serieel = one item at a time; sonnetOnly = no Opus
// either (week usage ahead of schedule).
export function sessionLimit(now = Date.now()) {
  const week = weekState(now), s = state('five_hour', now);
  const session = s?.reset && s.reset > now ? s : null;
  const base = { util: session?.util ?? 0, weekUtil: week?.util ?? null, sonnetOnly: !!week?.ahead };
  if (week && week.util >= WEEK_STOP) return { ...base, kind: 'stop', window: 'seven_day', reset: week.reset };
  if (session && session.util >= SESSION_STOP) return { ...base, kind: 'stop', window: 'five_hour', reset: session.reset };
  if (session && session.util >= SESSION_SERIAL) return { ...base, kind: 'serial', window: 'five_hour', reset: session.reset };
  if (week?.ahead) return { ...base, kind: 'serial', window: 'seven_day', reset: week.reset };
  return null;
}

// When does the usage limit that was just hit end? The weekly reset if `weekly`, else that of the 5-hour window; null if
// unknown or already past (the caller then waits a fixed time).
export function limitReset({ weekly = false, now = Date.now() } = {}) {
  const r = weekly ? weekState(now)?.reset : state('five_hour', now)?.reset;
  return r && r > now ? r : null;
}

// Tick: fetch usage when due and pass on a new prediction.
export function onNew(fn) { ticker.listeners.push(fn); }
/** @typedef {(url: string, init: RequestInit) => Promise<Pick<Response, 'ok' | 'status' | 'json'>>} UsageFetch */
/**
 * Injectable parts of a usage fetch (tests): the clock, fetch(), the current numbers and where they go.
 * @typedef {object} UsageDeps
 * @property {number} [now]
 * @property {UsageFetch} [fetcher]
 * @property {() => object} [current]
 * @property {(value: object) => void} [set]
 */
/** @param {UsageDeps} [deps] */
export async function tap({ now = Date.now(), fetcher, current, set } = {}) {
  const wait = lastActivity() > now - ACTIVE_MS ? FETCH_ACTIVE_MS : FETCH_IDLE_MS;
  if (now >= usage.restUntil && (now - usage.last >= wait || (ticker.early && now - usage.last >= FETCH_EARLY_MS))) {
    ticker.early = false;
    await fetchUsage({ now, fetcher, current, set });
  }
  const v = predict(now);
  // Only what is visible: "used up at" only if it falls before the reset, rounded (no SSE event per minute).
  const key = JSON.stringify([v?.pct, v?.onForReset ? Math.round(v.on / KEY_ROUND_MS) : 0, v?.reset, v?.source]);
  if (key !== ticker.previousKey) {
    ticker.previousKey = key;
    for (const fn of ticker.listeners) { try { fn(v); } catch { /* a listener must not break the tick */ } }
  }
  return v;
}
// Fetch now on request (the refresh button in the status block); at most once per REFRESH_MIN_MS and not while resting after an error.
const REFRESH_MIN_MS = 20_000;
export async function refresh(now = Date.now()) {
  if (!config.limits.usage_fetch || !ticker.set) return false;
  if (now < usage.restUntil || now - usage.last < REFRESH_MIN_MS) return false;
  return !!(await fetchUsage({ now, current: ticker.current, set: ticker.set }));
}
export function startTicker({ current, set }) {
  ticker.current = current; ticker.set = set;
  if (!config.limits.usage_fetch) return;
  const go = () => tap({ current, set }).catch((e) => event('error', `Limit predictor: ${String(e?.message || e).slice(0, 80)}`));
  setTimeout(go, TICK_FIRST_MS).unref();
  setInterval(go, TICK_MS).unref();
}
