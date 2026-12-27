// Automatic archiving of quiet chats, and archiving/restoring by hand with the fork subchats below a chat.
import { db as mainDb, setting, event } from './db.js';
import { RUNNING } from './workplan-status.js';
import { addColumn } from './util.js';

// - Subchats of a finished work plan run: after archive_sub_after_days (default 1) of silence.
// - Main chats without 📌 (also handoff follow-up chats): after archive_after_days (default 14) of silence, counted
//   over the chat and all its subchats (an active subchat keeps the main chat open).
// - Fork subchats (🔀, switches.fork) go along with their main chat, also when archiving/restoring by hand.
// Never: pinned chats, chats that are busy, waiting or have an open permission or a message that is still to be sent
// later (lib/send-later.js), subchats of a running run.
// 0 days = that rule is off. Reversible (column archived); restoring by hand sets archive_back, so that the chat then
// gets the full period again and does not go straight back into the archive in the next round.

const DAY = 86_400_000;
export const EACH_MS = 6 * 3_600_000;
const FIRST_MS = 60_000; // first round shortly after the start, when the work plan recovery has the running runs back

const hasFork = (s) => { try { return !!JSON.parse(s || '{}')?.fork; } catch { return false; } };

const ready = new WeakSet();
function careColumn(db) {
  if (ready.has(db)) return;
  addColumn(db, 'conversations', 'archive_back INTEGER');
  ready.add(db);
}

const days = (v, defaults) => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : defaults; };

// Which chats would be archived now. protectedIds = ids that are busy, waiting or have an open permission.
/**
 * What candidates() and archive() look at: the database, the time, the day limits and the ids that stay.
 * @typedef {object} ArchiveScope
 * @property {import('better-sqlite3').Database} [db]
 * @property {number} [now]
 * @property {number} [subDays]
 * @property {number} [mainDays]
 * @property {Set<string>} [protectedIds]
 * @property {boolean} [dry]
 */
/** @param {ArchiveScope} [scope] */
export function candidates({ db = mainDb, now = Date.now(), subDays, mainDays, protectedIds = new Set() } = {}) {
  careColumn(db);
  subDays = days(subDays ?? setting('archive_sub_after_days'), 1);
  mainDays = days(mainDays ?? setting('archive_after_days'), 14);
  const tree = chatTree(db, protectedIds);
  const found = { sub: [], chat: [], fork: [] };
  const chosen = new Set();
  const choose = (kind, g) => { found[kind].push(g.id); chosen.add(g.id); };
  if (subDays > 0) {
    // work plan subchats, not of a running run
    for (const g of tree.chats()) if (g.plan_point != null && !g.fork && tree.may(g) && !tree.running.has(g.parent) && tree.last(g) < now - subDays * DAY) choose('sub', g);
  }
  if (mainDays > 0) {
    for (const g of tree.chats()) if (g.plan_point == null && !g.fork && tree.may(g) && tree.last(g) < now - mainDays * DAY) choose('chat', g);
  }
  followParents(tree, chosen, (g) => choose('fork', g));
  return { ...found, total: chosen.size, subDays, mainDays };
}
// Forks follow their main chat (also one that was already in the archive); a fork you restored yourself then stays.
function followParents(tree, chosen, choose) {
  for (let more = true; more;) {
    more = false;
    for (const g of tree.chats()) {
      if (!g.fork || chosen.has(g.id) || !tree.may(g)) continue;
      const o = tree.per.get(g.parent);
      if (!o || !(chosen.has(o.id) || (o.archived && !g.archive_back))) continue;
      choose(g); more = true;
    }
  }
}
// All chats with their descendants, last activity and whether they may be archived at all.
function chatTree(db, protectedIds) {
  const per = new Map(db.prepare('SELECT id, parent, plan_point, fixed, archived, updated, archive_back, switches FROM conversations').all()
    .map((g) => [g.id, { ...g, fork: hasFork(g.switches) }]));
  const kids = new Map();
  for (const g of per.values()) if (g.parent && per.has(g.parent)) kids.set(g.parent, [...(kids.get(g.parent) || []), g.id]);
  let running = [];
  try { running = db.prepare(`SELECT parent FROM workplan_runs WHERE status IN (${RUNNING.map(() => '?').join(', ')})`).all(...RUNNING).map((r) => r.parent); } catch { /* no work plan table yet */ }
  const runningRuns = new Set(running);
  let planned = [];
  try { planned = db.prepare("SELECT DISTINCT conversation FROM sendlater_items WHERE status = 'pending'").pluck().all(); } catch { /* no such table yet */ }
  const scheduled = new Set(planned);
  const below = new Map(); // id → all descendants (subchats, their forks, …)
  const descendants = (id) => {
    if (below.has(id)) return below.get(id);
    const acc = new Set(); below.set(id, acc);
    for (const k of kids.get(id) || []) if (!acc.has(k)) { acc.add(k); for (const x of descendants(k)) acc.add(x); }
    return acc;
  };
  const quiet = (g) => Math.max(g.updated || 0, g.archive_back || 0);
  const busy = (id) => protectedIds.has(id) || runningRuns.has(id) || scheduled.has(id);
  const blocked = (g) => busy(g.id) || [...descendants(g.id)].some(busy);
  return {
    per, running: runningRuns,
    chats: () => per.values(),
    last: (g) => Math.max(quiet(g), ...[...descendants(g.id)].map((k) => quiet(per.get(k)))),
    may: (g) => !g.archived && !g.fixed && !blocked(g),
  };
}

// One round; dry = only count.
/** @param {ArchiveScope} [scope] */
export function archive({ db = mainDb, dry = false, ...rest } = {}) {
  const k = candidates({ db, ...rest });
  if (!dry && k.total) {
    const set = db.prepare('UPDATE conversations SET archived = 1 WHERE id = ? AND archived = 0 AND fixed = 0');
    db.transaction((ids) => { for (const id of ids) set.run(id); })([...k.sub, ...k.chat, ...k.fork]);
  }
  return k;
}

// Archive or restore by hand (sidebar, /archive): the fork subchats below it go along.
export function setWithForks(id, on, { db = mainDb, now = Date.now() } = {}) {
  careColumn(db);
  const ids = [id];
  const step = db.prepare('SELECT id, switches FROM conversations WHERE parent = ?');
  for (let i = 0; i < ids.length; i++) for (const r of step.all(ids[i])) if (hasFork(r.switches) && !ids.includes(r.id)) ids.push(r.id);
  const set = on ? db.prepare('UPDATE conversations SET archived = 1 WHERE id = ?') : db.prepare('UPDATE conversations SET archived = 0, archive_back = ? WHERE id = ?');
  db.transaction(() => { for (const x of ids) (on ? set.run(x) : set.run(now, x)); })();
  return ids.length;
}

// At start (after a minute) and then every 6 hours. protectedIds() gives the ids that must not be touched now; emit() refreshes the sidebar.
let clock = null;
export function start({ protectedIds = () => new Set(), emit = () => {} } = {}) {
  if (clock) return;
  const round = () => {
    try {
      const r = archive({ protectedIds: protectedIds() });
      if (!r.total) return;
      event('chat', `Archived automatically: ${r.total} (${r.sub.length} work plan sub-chats after ${r.subDays} d, ${r.chat.length} chats after ${r.mainDays} d, ${r.fork.length} forks)`);
      emit();
    } catch (e) { event('error', `Automatic archiving: ${e.message}`); }
  };
  setTimeout(round, FIRST_MS).unref();
  clock = setInterval(round, EACH_MS);
  clock.unref();
}
