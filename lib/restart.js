// Safe restart. `steward restart --calm` waits until no
// conversation is busy any more (except the conversation that restarts) and only then schedules the restart (systemd-run --on-active=10):
// a restart in the middle of a turn aborts the work plan items of other plans.
// The waiter only reads the database (read-only): conversations.turn (busy/waiting, kept up to date by the agent's setStatus) and
// werkplan_runs. After --max without calm there is no restart but a message in its own conversation, via the internal socket
// (unix socket, root only); --force then restarts anyway. This file deliberately does not import db.js (no writing connection).
import fs from 'node:fs';
import network from 'node:net';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { isRoot, runPrivileged } from './privileged.js';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { config, configSources } from './config.js';
import { serve } from './socket-guard.js';
import { RUNNING, holdOf } from './workplan-status.js';
import { hasColumn } from './util.js';

export const DB_PATH = `${config.paths.data_dir}/steward.db`;
export const INTERN = config.paths.intern_socket;
// The unit name and the --wachter flag are shared with the root helper steward-start-watcher and the sudo rules.
export const WATCHER_UNIT = 'steward-herstart-rustig';
export const WATCHER_HELPER = config.paths.helpers.start_watcher;
const HELPER_ALREADY = 3; // exit code of the helper when a watcher is already waiting
const VERSION_FILE = new URL('../VERSION', import.meta.url);
export const OWN_GRACE_MS = 120_000; // the own conversation may still finish its answer, at most this long
export const STEP_MS = 3000;
export const MAX_WAIT_MS = config.limits.restart_wait_minutes * 60_000; // unless --max says otherwise
const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../bin/steward.js');

// "30m", "90s", "1h", "45" (= minutes) → milliseconds.
export function readDuration(t, defaults = MAX_WAIT_MS) {
  const m = /^(\d+(?:[.,]\d+)?)\s*(s|m|min|h|u)?$/i.exec(String(t ?? '').trim());
  if (!m) return defaults;
  const n = Number(m[1].replace(',', '.'));
  const f = { s: 1000, h: 3_600_000, u: 3_600_000 }[(m[2] || 'm').toLowerCase()] || 60_000;
  return Math.max(0, Math.round(n * f));
}

export function openRead(filePath = DB_PATH) {
  const d = new Database(filePath, { readonly: true, fileMustExist: true });
  d.pragma('busy_timeout = 3000');
  return d;
}
export const hasTurnColumn = (d) => hasColumn(d, 'conversations', 'turn');

// A background task also runs between turns; a restart ends it with the CLI process (#688).
const withTasks = (d) => (hasColumn(d, 'conversations', 'bg_tasks') ? d.prepare('SELECT id, title FROM conversations WHERE bg_tasks > 0').all() : []);

// What blocks a restart: conversations with a running turn (bezig, or waiting for permission) and work plans of which
// an item is running, even if the main conversation itself is quiet and waiting for its subchat. An item that waits for the user's
// When-full choice does not count, nor a plan whose next item waits for the limit reset: that survives a restart (the work plan resumes it). except = the conversation that restarts.
export function busy(d, except = null) {
  const out = [], seen = new Set();
  const add = (id, title, reason) => { if (id && id !== except && !seen.has(id)) { seen.add(id); out.push({ id, title: title || id, reason }); } };
  const title = (id) => d.prepare('SELECT title FROM conversations WHERE id = ?').get(id)?.title;
  if (hasTurnColumn(d)) {
    for (const g of d.prepare("SELECT id, title, turn FROM conversations WHERE turn IN ('busy', 'waiting')").all()) add(g.id, g.title, g.turn === 'waiting' ? 'waiting for permission' : 'busy');
  }
  for (const g of withTasks(d)) add(g.id, g.title, 'background task running');
  for (const r of d.prepare(`SELECT parent, name, extra FROM workplan_runs WHERE status IN (${RUNNING.map(() => '?').join(', ')})`).all(...RUNNING)) {
    let slots = [], reset = 0;
    try { const x = JSON.parse(r.extra || '{}'); if (Array.isArray(x.slots)) slots = x.slots; reset = x.sessionWait?.reset || 0; } catch { /* broken row: counts as between two items */ }
    // Waiting for a usage limit, for this restart, or paused from the main chat (#267): recover() goes on with it afterwards.
    const otherwise = slots.filter((s) => s?.sub !== except && s?.wait !== 'full' && !holdOf(s));
    if (otherwise.length) add(r.parent, title(r.parent), `work plan "${r.name}", item ${otherwise.map((s) => s.current).join(', ')} running`);
    else if (!slots.length && reset <= Date.now()) add(r.parent, title(r.parent), `work plan "${r.name}" starts the next item`);
  }
  return out;
}
export const ownBusy = (d, id) => !!id && hasTurnColumn(d) && !!d.prepare("SELECT 1 FROM conversations WHERE id = ? AND turn IN ('busy', 'waiting')").get(id);
export const listText = (l) => l.map((g) => `"${String(g.title).slice(0, 60)}" (${g.reason})`).join(', ');

export function serviceActive() {
  return spawnSync('systemctl', ['is-active', '--quiet', 'steward']).status === 0;
}

// Wait until it is calm. All side effects can be injected (tests: no real restart, no real clock).
// settleMs: how long it must stay calm before the answer. Returns { calm, after } or { calm: false, busy, after }.
/**
 * @param {{ d?: import('better-sqlite3').Database, except?: string | null, maxMs?: number, stepMs?: number, graceMs?: number, settleMs?: number,
 *   now?: () => number, sleep?: (ms: number) => Promise<unknown>, active?: () => boolean }} [deps]
 */
export async function wait({ d, except = null, maxMs = MAX_WAIT_MS, stepMs = STEP_MS, graceMs = OWN_GRACE_MS, settleMs = 0,
  now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), active = serviceActive } = {}) {
  const start = now();
  // Still quiet a moment later? A turn that started in between would be cut off by the restart, and is what keeps the
  // restart waiting from then on.
  const stillBusyAfter = async (ms) => { await sleep(ms); return active() ? busy(d, except) : []; };
  for (;;) {
    const on = active();
    let list = on ? busy(d, except) : [];
    const self = on && ownBusy(d, except);
    const after = now() - start;
    if (!list.length && (!self || after >= graceMs)) {
      if (!settleMs) return { calm: true, after };
      list = await stillBusyAfter(settleMs);
      if (!list.length) return { calm: true, after: now() - start };
    }
    if (now() - start >= maxMs) return { calm: false, busy: list.length ? list : [{ id: except, title: 'own chat', reason: 'does not finish its answer' }], after };
    await sleep(stepMs);
  }
}

// The real restart: always deferred via systemd-run (a direct restart breaks off the own turn).
export function planRestart(seconds = 10) {
  const unit = `steward-herstart-${Date.now()}`;
  const r = runPrivileged('/usr/bin/systemd-run', [`--on-active=${seconds}`, `--unit=${unit}`, '--collect', '--quiet', '/bin/systemctl', 'restart', 'steward'], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`systemd-run failed: ${String(r.stderr || '').trim().slice(0, 300)}`);
  return unit;
}

export function planRestartSoon(plan = planRestart) {
  try { return plan(2); } catch { return plan(10); }
}

// ---------- after the restart: did the new version come up? ----------
export function servicePid() {
  return Number(spawnSync('systemctl', ['show', '-p', 'MainPID', '--value', 'steward'], { encoding: 'utf8' }).stdout) || 0;
}
// The version on disk now, not the one this process started with: a delivery may have come in while it waited.
export const versionOnDisk = () => { try { return fs.readFileSync(VERSION_FILE, 'utf8').trim(); } catch { return ''; } };
/**
 * Waits until another process than `before` runs the service and answers on the internal socket that it listens, with the
 * version on disk. → { ok, reason, after, outdated }; outdated = it runs, but another version was delivered since. Side effects can be injected, as for wait().
 * @param {{ before: number, maxMs?: number, stepMs?: number, now?: () => number, sleep?: (ms: number) => Promise<unknown>,
 *   pid?: () => number, health?: () => Promise<any>, version?: () => string }} deps
 */
export async function confirmStart({ before, maxMs = 90_000, stepMs = 2000, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  pid = servicePid, health = () => sendIntern({ kind: 'health' }), version = versionOnDisk }) {
  const start = now();
  for (;;) {
    let reason = 'the service was not restarted';
    const current = pid();
    if (!current) reason = 'the service is not running';
    else if (current !== before) {
      const h = await health();
      // A version before 1.92 (after a rollback) does not know the question, but it does answer.
      if (h.error === 'unknown kind' || (h.ok && h.listening && h.version === version())) return { ok: true, reason: '', after: now() - start };
      if (h.ok && h.listening) return { ok: false, outdated: true, reason: `it runs ${h.version}, on disk is ${version()}`, after: now() - start };
      reason = !h.ok ? `no answer (${h.error})` : 'it does not listen yet';
    }
    if (now() - start >= maxMs) return { ok: false, reason, after: now() - start };
    await sleep(stepMs);
  }
}

// Start the waiter as its own systemd unit: it survives the turn (and the restart) of whoever started it.
export function startWatcher({ except, maxMs, force }) {
  if (spawnSync('systemctl', ['is-active', '--quiet', WATCHER_UNIT]).status === 0) return { already: true };
  runPrivileged('/usr/bin/systemctl', ['reset-failed', WATCHER_UNIT], { stdio: 'ignore' });
  if (!isRoot()) { // not root: the fixed-form helper (validates its arguments) starts the unit via sudo
    const h = runPrivileged(WATCHER_HELPER, [String(Math.round(maxMs / 1000)), except || '-', force ? 'force' : '-'], { encoding: 'utf8' });
    if (h.status === HELPER_ALREADY) return { already: true }; // one started since the check above
    if (h.status !== 0) throw new Error(`watcher helper failed: ${String(h.stderr || '').trim().slice(0, 300)}`);
    return { already: false };
  }
  const args = [`--unit=${WATCHER_UNIT}`, '--collect', '--quiet', `--property=RuntimeMaxSec=${Math.ceil(maxMs / 1000) + 600}`,
    ...(configSources['paths.data_dir'] === 'env STEWARD_DATA' ? [`--setenv=STEWARD_DATA=${config.paths.data_dir}`] : []),
    process.execPath, BIN, 'restart', '--wachter', '--max', `${Math.round(maxMs / 1000)}s`,
    ...(except ? ['--except', except] : []), ...(force ? ['--force'] : [])];
  const r = runPrivileged('/usr/bin/systemd-run', args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`systemd-run failed: ${String(r.stderr || '').trim().slice(0, 300)}`);
  return { already: false };
}

// ---------- internal socket (root only): this is how the waiter reports in its own conversation ----------
// One JSON line per connection: { kind, ... } → { ok, ... }. actions = { kind: (v) => object|void }.
// Action names a steward command of the previous release still sends while the update is being installed.
const OLD_KIND = { melding: 'notice' };
// The answer to one command line; never throws.
function answerTo(actions, line) {
  try {
    const v = JSON.parse(line);
    const kind = Object.hasOwn(OLD_KIND, v?.kind) ? OLD_KIND[v.kind] : v?.kind;
    const fn = Object.hasOwn(actions, kind) ? actions[kind] : null;
    return fn ? { ok: true, ...(fn(v) || {}) } : { ok: false, error: 'unknown kind' };
  } catch (e) { return { ok: false, error: String(e.message).slice(0, 200) }; }
}
// One connection: reads one JSON line, runs the action, answers with one JSON line.
function internConnection(actions) {
  return (c) => {
    let buf = '', done = false;
    c.setEncoding('utf8');
    c.setTimeout(5000, () => c.destroy());
    c.on('error', () => { /* client gone */ });
    c.on('data', (piece) => {
      if (done) return; // one command per connection
      buf += piece;
      if (buf.length > 16384) { c.destroy(); return; }
      const n = buf.indexOf('\n');
      if (n < 0) return;
      done = true;
      c.end(`${JSON.stringify(answerTo(actions, buf.slice(0, n)))}\n`);
    });
  };
}
export async function startIntern(actions, { socket = INTERN, log = () => {}, onRebind = undefined, checkMs = undefined } = {}) {
  fs.mkdirSync(path.dirname(socket), { recursive: true, mode: 0o700 });
  const create = () => network.createServer(internConnection(actions));
  return serve({ socket, create, name: 'intern', log, onRebind, checkMs });
}

export function sendIntern(v, { socket = INTERN, ms = 5000 } = {}) {
  return new Promise((ok) => {
    let buf = '';
    const c = network.createConnection(socket);
    const ready = (r) => { c.destroy(); ok(r); };
    c.setEncoding('utf8');
    c.setTimeout(ms, () => ready({ ok: false, error: 'no answer from Steward' }));
    c.on('error', (e) => ready({ ok: false, error: e.message }));
    c.on('connect', () => c.write(`${JSON.stringify(v)}\n`));
    c.on('data', (s) => { buf += s; const n = buf.indexOf('\n'); if (n >= 0) { try { ready(JSON.parse(buf.slice(0, n))); } catch { ready({ ok: false, error: 'unreadable answer' }); } } });
    c.on('end', () => ready({ ok: false, error: 'connection closed' }));
  });
}

// Text of the message in its own conversation if it was still not calm after --max (Dutch stored, translated in the browser).
export function denyNotification(busyList, maxMs) {
  const s = '⚠ No restart of Steward: after {m} min it was still not quiet. Still busy: {l}. Restart anyway with: steward restart --force';
  const w = { m: String(Math.round(maxMs / 60_000)), l: listText(busyList) };
  return { text: s.split('{m}').join(w.m).split('{l}').join(w.l), translate: { s, w } };
}
