// One-off conversion of stored Dutch protocol values to their English names, plus the alias tables for names that
// still arrive from outside (open browser tabs, old plan files). Every step only touches rows that still hold an old
// value, so it is safe to run on every start; nothing is written when there is nothing to convert.
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { hasColumn, hasTable, parseOr, pidAlive } from './util.js';
import { RENAMED as MODEL } from './model-catalog.js';

export const LEVEL = { streng: 'ask', lezen: 'read', alles: 'all' };
export const RULE_VALUE = { vrij: 'free', lezen: 'read', vragen: 'ask' };
export const RULE_KIND = { vast: 'fixed', alles: 'all', uitvoeren: 'run', 'uitvoeren-alles': 'run-all', terugval: 'fallback' };
const TURN = { bezig: 'busy', wacht: 'waiting' };
const ROLE = { gebruiker: 'user', claude: 'assistant', systeem: 'system', actie: 'action', resultaat: 'result', fout: 'error', denken: 'thinking' };
export const EVENT_KIND = {
  fout: 'error', toestemming: 'permission', gebruikers: 'users', herstel: 'recover', herstart: 'restart', 'back-up': 'backup', lokaal: 'local',
  'login-mislukt': 'login-failed', 'login-geweigerd': 'login-denied', 'rol-geweigerd': 'role-denied', instellingen: 'settings', geheugen: 'memory',
  beveiliging: 'security', wijziging: 'change', werkplan: 'workplan', onderhoud: 'maintenance', meldingen: 'notifications', certificaat: 'certificate',
  proef: 'trial', noodrem: 'emergency-brake',
};
const STATE = { klaar: 'done', fout: 'error', bezig: 'busy', wacht: 'waiting', vol: 'full', loopt: 'running', stil: 'quiet', gestopt: 'stopped',
  mislukt: 'failed', afgebroken: 'aborted', onderbroken: 'interrupted', toestemming: 'permission', wacht_vol: 'waiting_full', wacht_toestemming: 'waiting_permission' };
const LOAD = { klein: 'small', middel: 'medium', groot: 'large' };
const ROUTE = { bundel: 'bundle' };
const AT_FULL = { vraag: 'question', niets: 'nothing' };
const SETTING_VALUES = {
  default_level: LEVEL, default_model: MODEL, notifications: { afwezig: 'absent', uit: 'off', altijd: 'always' }, passkey_per_window: { overal: 'everywhere', uit: 'off' },
};
const PLANNING_KIND = { dagelijks: 'daily' };

const swap = (map, v) => (typeof v === 'string' && Object.hasOwn(map, v) ? map[v] : v);

// Applies `edit` to the parsed JSON of a column; `edit` returns true when it changed something.
function editJson(db, table, key, column, edit) {
  const rows = db.prepare(`SELECT ${key} AS k, ${column} AS v FROM ${table} WHERE ${column} IS NOT NULL AND ${column} != ''`).all();
  const update = db.prepare(`UPDATE ${table} SET ${column} = ? WHERE ${key} = ?`);
  let n = 0;
  for (const r of rows) {
    const value = parseOr(r.v, null);
    if (value && typeof value === 'object' && edit(value)) { update.run(JSON.stringify(value), r.k); n++; }
  }
  return n;
}
const setIfOld = (obj, field, map) => { const v = swap(map, obj?.[field]); if (obj && v !== obj[field]) { obj[field] = v; return true; } return false; };

const STEPS = {
  settings(db) {
    let n = 0;
    for (const [key, map] of Object.entries(SETTING_VALUES)) {
      const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
      const v = row && parseOr(row.value, null);
      if (typeof v === 'string' && Object.hasOwn(map, v)) { db.prepare('UPDATE settings SET value = ? WHERE key = ?').run(JSON.stringify(map[v]), key); n++; }
    }
    return n;
  },
  sessions: (db) => column(db, 'sessions', 'network', { lokaal: 'local' }),
  events: (db) => column(db, 'events', 'kind', EVENT_KIND),
  messages: (db) => column(db, 'messages', 'role', ROLE),
  conversations(db) {
    let n = column(db, 'conversations', 'level', LEVEL) + column(db, 'conversations', 'turn', TURN);
    n += editJson(db, 'conversations', 'id', 'rules', (rules) => {
      if (Array.isArray(rules)) return false; // an old list of machine names; read as "free" by the code
      let changed = false;
      for (const m of Object.keys(rules)) changed = setIfOld(rules, m, RULE_VALUE) || changed;
      return changed;
    });
    n += editJson(db, 'conversations', 'id', 'switches', (sw) => {
      let changed = setIfOld(sw, 'atFull', AT_FULL);
      changed = setIfOld(sw, 'workplanLast', LOAD) || changed;
      if (sw.fork) changed = setIfOld(sw.fork, 'status', STATE) || changed;
      return changed;
    });
    return n;
  },
  plannings: (db) => column(db, 'plannings', 'level', LEVEL) + column(db, 'plannings', 'kind', PLANNING_KIND),
  workplan_runs(db) {
    let n = column(db, 'workplan_runs', 'status', STATE);
    const items = (list) => (Array.isArray(list) ? list.reduce((c, x) => {
      let changed = setIfOld(x, 'outcome', STATE);
      if (x?.last) { changed = setIfOld(x.last, 'kind', LOAD) || changed; changed = setIfOld(x.last, 'route', ROUTE) || changed; }
      return changed || c;
    }, false) : false);
    n += editJson(db, 'workplan_runs', 'parent', 'open', items);
    n += editJson(db, 'workplan_runs', 'parent', 'results', items);
    n += editJson(db, 'workplan_runs', 'parent', 'extra', (extra) => {
      let changed = extra.end ? setIfOld(extra.end, 'how', STATE) : false;
      for (const s of extra.slots || []) { changed = setIfOld(s, 'wait', STATE) || changed; if (s?.last) changed = setIfOld(s.last, 'kind', LOAD) || changed; }
      return changed;
    });
    return n;
  },
  // Steps named after an issue: { table, run } runs together with the named table. Each must stay additive-safe for an
  // older tree that is put back without the database (only drop what an older tree reads as off when it is missing).
  // The emergency brake no longer forces permission windows, so a stored switch would only show as a stale flag.
  i048_clearBrakeSwitch: {
    table: 'conversations',
    run: (db) => editJson(db, 'conversations', 'id', 'switches', (sw) => (Object.hasOwn(sw, 'emergencyBrake') ? delete sw.emergencyBrake : false)),
  },
};
// Stored model choices of a replaced model (see model-catalog.js) move to its successor: the chat choice and the last
// automatic choice, the model of a work plan item choice, scheduled tasks and chat profiles. History (the model of
// an answer, usage lines, work plan results) keeps the id it ran on; the catalog still labels it.
const columnIfPresent = (db, table, name) => (hasColumn(db, table, name) ? column(db, table, name, MODEL) : 0);
STEPS.m306_conversationModels = {
  table: 'conversations',
  run: (db) => columnIfPresent(db, 'conversations', 'model_choice') + columnIfPresent(db, 'conversations', 'auto_model')
    + (hasColumn(db, 'conversations', 'switches') ? editJson(db, 'conversations', 'id', 'switches', (sw) => setIfOld(sw.workplanChoice, 'model', MODEL)) : 0),
};
STEPS.m306_planningModels = { table: 'plannings', run: (db) => columnIfPresent(db, 'plannings', 'model') };
STEPS.m306_profileModels = { table: 'chat_profiles', run: (db) => columnIfPresent(db, 'chat_profiles', 'model') };
// A run that spans a model change: the forced model of an open item and the model of a planned retry.
STEPS.m306_runModels = {
  table: 'workplan_runs',
  run: (db) => editJson(db, 'workplan_runs', 'parent', 'open', (items) => (Array.isArray(items) ? items.map((p) => setIfOld(p?.force, 'model', MODEL)).includes(true) : false))
    + editJson(db, 'workplan_runs', 'parent', 'extra', (extra) => Object.values(extra.retry || {}).map((r) => setIfOld(r, 'model', MODEL)).includes(true)),
};
const stepTable = (key) => (typeof STEPS[key] === 'function' ? key : STEPS[key].table);
const runStep = (db, key) => (typeof STEPS[key] === 'function' ? STEPS[key](db) : STEPS[key].run(db));

function column(db, table, name, map) {
  const old = Object.keys(map);
  const stmt = db.prepare(`UPDATE ${table} SET ${name} = CASE ${name} ${old.map(() => 'WHEN ? THEN ?').join(' ')} ELSE ${name} END WHERE ${name} IN (${old.map(() => '?').join(',')})`);
  return stmt.run(...old.flatMap((k) => [k, map[k]]), ...old).changes;
}

const NEEDS = { conversations: ['level', 'turn', 'rules', 'switches'] };

// Copies of the database made before a conversion: <db>.before-<version>-<stamp> (up to 1.91 one file, before-english-names).
// They hold sessions and password hashes, so they do not stay forever: the newest COPIES, for at most COPY_DAYS. A copy that was
// cut off (<copy>.tmp-<pid>) goes as soon as its process is gone.
const COPIES = config.retention.db_copies, COPY_DAYS = config.retention.db_copy_days;
export function pruneCopies(dir, { base = 'steward.db', now = Date.now() } = {}) {
  const found = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.startsWith(`${base}.before-`)) continue;
    const file = path.join(dir, name);
    const pid = Number(/\.tmp-(\d+)$/.exec(name)?.[1]);
    if (pid) { if (pid === process.pid || !pidAlive(pid)) fs.rmSync(file, { force: true }); continue; }
    const st = fs.lstatSync(file, { throwIfNoEntry: false });
    if (st?.isFile()) found.push({ file, time: st.mtimeMs });
  }
  const gone = found.sort((a, b) => b.time - a.time).filter((c, i) => i >= COPIES || now - c.time > COPY_DAYS * 86_400_000);
  for (const c of gone) fs.rmSync(c.file, { force: true });
  return gone.map((c) => path.basename(c.file));
}

// Converts the named tables. `backupTo`: path for a copy of the database made before the first change (only if the file does
// not exist yet), so that an older Steward tree can be put back. Returns the number of converted values per table.
/** @param {import('better-sqlite3').Database} db @param {string[]} tables @param {{ backupTo?: string | null, log?: (done: object) => void }} [options] */
export function migrateNames(db, tables, { backupTo = null, log = () => {} } = {}) {
  const done = {};
  if (backupTo) { // leftovers of a copy that was interrupted: only <target>.tmp-*, in the same directory
    const dir = path.dirname(backupTo), prefix = `${path.basename(backupTo)}.tmp-`;
    for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) if (f.startsWith(prefix)) fs.rmSync(path.join(dir, f), { force: true });
  }
  const present = Object.keys(STEPS).filter((k) => {
    const t = stepTable(k);
    return tables.includes(t) && hasTable(db, t) && (NEEDS[t] || []).every((c) => hasColumn(db, t, c));
  });
  const run = db.transaction(() => { for (const k of present) { const n = runStep(db, k); if (n) done[k] = n; } });
  const pending = (() => { // dry run inside a rolled-back transaction: is there anything to convert?
    try { db.exec('SAVEPOINT names_probe'); let any = false; for (const k of present) if (runStep(db, k)) any = true; return any; } finally { db.exec('ROLLBACK TO names_probe; RELEASE names_probe'); }
  })();
  if (!pending) return done;
  if (backupTo && !fs.existsSync(backupTo)) { // copy next to the target, then rename: a half-written copy never has the final name
    const tmp = `${backupTo}.tmp-${process.pid}`;
    try {
      db.exec(`VACUUM INTO '${tmp.replaceAll("'", "''")}'`);
      fs.chmodSync(tmp, 0o600);
      fs.renameSync(tmp, backupTo);
    } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
  }
  run();
  log(done);
  return done;
}

const ACCESS_CHOICE = { stap: 'step', alles: 'all', afgestemd: 'tuned' };
// Request bodies from a browser tab that was opened before the rename still carry the old words. They are translated
// before any role check, so that the admin-only rules keep seeing the new names.
export function renameOldBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
  if (typeof body.level === 'string') body.level = swap(LEVEL, body.level);
  if (typeof body.model === 'string') body.model = swap(MODEL, body.model);
  if (typeof body.default_model === 'string') body.default_model = swap(MODEL, body.default_model);
  if (typeof body.rule === 'string') body.rule = swap(RULE_KIND, body.rule);
  if (typeof body.workplanAccess === 'string') body.workplanAccess = swap(ACCESS_CHOICE, body.workplanAccess);
  if (body.rules && typeof body.rules === 'object' && !Array.isArray(body.rules)) for (const m of Object.keys(body.rules)) body.rules[m] = swap(RULE_VALUE, body.rules[m]);
  return body;
}
