// Work plan panel: list, read (with a status per item), edit (with versions) and start the plans in the work plans folder.
import { currentResults } from './workplan-outcomes.js';
import fs from 'node:fs';
import path from 'node:path';
import { db, event } from './db.js';
import { mask, containsSecret } from './file.js';
import { PLANS_DIR } from './paths.js';
import { RUNNING } from './workplan-status.js';
import { lintText, lintMessage, parsePlan } from './workplan/plan.js';
import { forceLabel } from './workplan/force.js';
import { checkWarnings } from './workplan/check-cmd.js';
import { openNew } from './workplan.js';
import { httpError, sendError } from './http-error.js';
import { adminOnly, isAdmin } from './roles.js';
import { ownedBy } from './agent/chats.js';
import { utf8Of, writeAtomic } from './util.js';
import { parseOr } from './util.js';
import { withPlanLockAsync, hashText } from './workplan/lock.js';

// Safety: only names matching ^[\w.-]+\.md$, realpath inside the folder, only existing plans, behind the login.
// Secrets do not belong in a plan: a plan in which something looks like a secret is shown masked and read-only.
// The previous version of an edited plan goes to .versies/<name>/<time>.md. STEWARD_WORKPLANS moves the folder (tests).
const VERSIONS = fs.existsSync(path.join(PLANS_DIR, '.versies')) ? '.versies' : '.versions'; // the Dutch name stays for plan folders that have it
const MAX = 512 * 1024;
const NAME_MAX = 120;
const TITLE_MAX = 200;
const RULE_MAX = 300;
const POINT = /^\s{0,3}[-*]\s+\[( |x|X)\]\s+(.*)$/;

const fileNameOk = (n) => /^[\w.-]+\.md$/.test(n || '') && !n.startsWith('.') && n.length <= NAME_MAX;
// Real folder (without symlinks) and the path of an existing file in it; everything outside it is refused.
function realMap() { return fs.realpathSync(PLANS_DIR); }
function filePath(name, { mustExist = true } = {}) {
  name = String(name || '');
  if (!fileNameOk(name)) throw httpError('Invalid name: only letters, digits, - _ . and ending in .md.');
  const map = realMap();
  const p = path.join(map, name);
  let real;
  try { real = fs.realpathSync(p); } catch { if (mustExist) throw httpError('This work plan does not exist.', 404); return p; }
  if (path.dirname(real) !== map) throw httpError('This file lies outside the work plan directory.', 403);
  if (!fs.statSync(real).isFile()) throw httpError('This is not a file.', 400);
  return real;
}
const versionMap = (name) => path.join(realMap(), VERSIONS, name.replace(/\.md$/, ''));

function points(text) {
  const found = [];
  for (const r of text.split('\n')) {
    const m = r.match(POINT);
    if (m) found.push({ number: found.length + 1, ready: m[1] !== ' ', title: m[2].trim().slice(0, TITLE_MAX) });
  }
  return found;
}
const titleOf = (text, name) => mask(text.match(/^#\s+(?:(?:Work plan|Werkplan):\s*)?(.+)$/im)?.[1].trim() ?? '').slice(0, TITLE_MAX) || name.replace(/\.md$/, '');

// Last run of this plan from workplan_runs (null = never started; also when the table does not exist yet).
// see(chatId) → may the caller reach that chat (null = admin): a user only gets runs started from their own chats,
// because a run carries the ids and result lines of its sub-chats.
function lastRun(base, see = null) {
  try {
    const rows = db.prepare('SELECT parent, status, results, extra, started, updated FROM workplan_runs WHERE name = ? ORDER BY started DESC').iterate(base);
    for (const run of rows) if (!see || see(run.parent)) return run;
    return null;
  } catch { return null; }
}
// The chat filter of a session for lastRun()/pointStates(): null for an admin.
const runFilter = (s) => (isAdmin(s) ? null : (id) => ownedBy(id, s?.user));
const runState = (run) => (!run ? 'not-started' : RUNNING.includes(run.status) ? 'busy' : run.status === 'done' ? 'done' : 'error');
const json = parseOr;

export function list(see = null) {
  let names = [];
  try { names = fs.readdirSync(realMap()).filter(fileNameOk); } catch { return []; }
  const plans = [];
  for (const name of names) {
    let p, text, st;
    try { p = filePath(name); st = fs.statSync(p); text = fs.readFileSync(p, 'utf8'); } catch { continue; }
    const pt = points(text);
    const run = lastRun(name.replace(/\.md$/, ''), see);
    plans.push({ name, title: titleOf(text, name), changed: st.mtimeMs, points: pt.length, ready: pt.filter((x) => x.ready).length, readyNumbers: pt.filter((x) => x.ready).map((x) => x.number),
      status: runState(run), runStatus: run?.status || null, started: run?.started || null });
  }
  return plans.sort((a, b) => b.changed - a.changed);
}

// Status per item: [x] in the file = done; otherwise from the last run (outcome or running slot); link to the subchat if it exists.
function pointStates(base, pt, run, see = null) {
  const res = currentResults(json(run?.results, []));
  const slots = run && RUNNING.includes(run.status) ? json(run.extra, {}).slots || [] : [];
  let subs = [];
  try { subs = db.prepare('SELECT id, plan_point FROM conversations WHERE plan_name = ? AND plan_point IS NOT NULL ORDER BY created').all(base); } catch { /* no table (test) */ }
  const subOf = new Map(subs.filter((s) => !see || see(s.id)).map((s) => [s.plan_point, s.id])); // the newest wins
  return pt.map((p) => {
    const slot = slots.find((s) => s.current === p.number && s.sub);
    const r = res.filter((x) => x.number === p.number).at(-1);
    return { ...p, state: pointState(p, slot, r), outcome: r?.outcome || null, rule: r?.rule ? String(r.rule).slice(0, RULE_MAX) : '', ...(r?.ruleV && r.rule.length <= RULE_MAX ? { ruleV: r.ruleV } : {}),
      sub: slot?.sub || subOf.get(p.number) || null, ...measurementOf(slot, r) };
  });
}
function pointState(p, slot, r) {
  if (p.ready) return 'done';
  if (slot) return 'busy';
  if (r?.outcome && r.outcome !== 'done') return 'error';
  return r?.outcome === 'done' ? 'done' : 'open';
}
// Peak context and compactions: live from the subchat of a running item, otherwise from the result.
function measurementOf(slot, r) {
  if (slot) return liveMeasurement(slot);
  return r?.peak ? { peak: r.peak, compacts: r.compacts || 0 } : {};
}
function liveMeasurement(slot) {
  let r = null;
  try { r = db.prepare('SELECT context_peak, switches, tokens, model FROM conversations WHERE id = ?').get(slot.sub); } catch { /* no column (test) */ }
  if (!r) return {};
  // Card data of the live board (model, tokens and start of this item); older clients ignore the extra fields.
  const card = { model: r.model || null, tokens: Math.max(0, (r.tokens || 0) - (slot.tokensStart || 0)), since: slot.pointStart || null };
  if (!r.context_peak) return card;
  const compacts = Math.max(0, (json(r.switches, {}).compacts || 0) - (slot.compactsStart || 0));
  return { ...card, peak: r.context_peak, compacts };
}

export function versions(name) {
  filePath(name);
  try { return fs.readdirSync(versionMap(name)).filter(fileNameOk).sort().reverse(); } catch { return []; }
}

// The forced model/effort of each item (#307) for the panel: a label, or the warnings of an invalid Model/Effort line.
function withForce(pts, raw) {
  let parsed = [];
  try { parsed = parsePlan(raw).points; } catch { /* the panel shows the plan without them */ }
  return pts.map((p, i) => {
    const x = parsed[i];
    return x ? { ...p, force: x.force ? forceLabel(x.force) : '', forceWhy: x.force?.why || '', proposal: x.proposal ? forceLabel(x.proposal) : '', proposalWhy: x.proposal?.why || '', forceWarnings: x.forceWarnings } : p;
  });
}
export function read(name, see = null) {
  const p = filePath(name);
  const st = fs.statSync(p);
  const raw = fs.readFileSync(p, 'utf8');
  const masked = containsSecret(raw);
  const text = masked ? mask(raw) : raw;
  const base = name.replace(/\.md$/, '');
  const run = lastRun(base, see);
  return { name, title: titleOf(text, name), text, masked, changed: st.mtimeMs, points: withForce(pointStates(base, points(text), run, see), text),
    status: runState(run), runStatus: run?.status || null, parent: run?.parent || null, started: run?.started || null, versions: versions(name) };
}

export function readVersion(name, version) {
  filePath(name);
  if (!fileNameOk(version)) throw httpError('Invalid version.');
  const map = versionMap(name);
  let real;
  try { real = fs.realpathSync(path.join(map, version)); } catch { throw httpError('This version does not exist.', 404); }
  if (path.dirname(real) !== fs.realpathSync(map)) throw httpError('This version lies outside the version directory.', 403);
  const t = fs.readFileSync(real, 'utf8');
  return { name, version, text: containsSecret(t) ? mask(t) : t };
}

// changed = the time of the version the panel showed: Steward ticks off items while a plan runs, so never overwrite silently.
// expectHash (compare-and-swap, used by the Gemini review) = the sha256 of the text the caller started from; when given it
// replaces the time check. Reading, comparing and writing happen under the plan lock that every writer of a plan takes;
// waiting for it does not block the event loop (#241).
export async function write(name, text, changed, who, { expectHash = null } = {}) {
  const p = filePath(name);
  text = String(text ?? '').replace(/\r\n/g, '\n');
  if (Buffer.byteLength(text) > MAX) throw httpError('Too large (at most 512 kB).');
  if (!text.trim()) throw httpError('An empty work plan cannot be saved.');
  if (containsSecret(text)) throw httpError('It contains something that looks like a secret (password, token, key). Secrets do not belong in a work plan; remove it.');
  return withPlanLockAsync(p, () => {
    const old = utf8Of(fs.readFileSync(p));
    if (expectHash != null) {
      if (hashText(old) !== expectHash) throw Object.assign(httpError('Changed in the meantime: the plan on disk is not the version this change was made for.', 409), { code: 'changed' });
    } else if (changed == null || !(Math.abs(fs.statSync(p).mtimeMs - Number(changed)) <= 1)) throw httpError('Changed in the meantime (by Claude or a running work plan?). Reload the plan and make your change again.', 409);
    if (containsSecret(old)) throw httpError('This work plan is shown masked and cannot be edited here.', 403);
    if (old === text) return { name, changed: fs.statSync(p).mtimeMs, unchanged: true, hash: hashText(text) };
    const vm = versionMap(name);
    fs.mkdirSync(vm, { recursive: true, mode: 0o700 });
    const version = `${new Date().toISOString().replace(/[:.]/g, '-')}.md`;
    fs.writeFileSync(path.join(vm, version), old, { mode: 0o600 });
    writeAtomic(p, text);
    event('workplan', `${who} changed work plan ${name} (previous version: ${VERSIONS}/${name.replace(/\.md$/, '')}/${version})`);
    return { name, changed: fs.statSync(p).mtimeMs, version, hash: hashText(text) };
  });
}
// The raw text and its hash, for the Gemini review (which refuses masked plans itself).
export function rawPlan(name) {
  const p = filePath(name);
  const text = fs.readFileSync(p, 'utf8');
  return { file: p, text, hash: hashText(text), masked: containsSecret(text) };
}
// The text of this plan (current file or a kept version) with this sha256, or null; for per-round diff and restore.
export function textByHash(name, hash) {
  const cur = rawPlan(name);
  if (cur.hash === hash) return cur.text;
  const map = versionMap(name);
  for (const v of versions(name)) {
    let t;
    try { t = fs.readFileSync(path.join(map, v), 'utf8'); } catch { continue; }
    if (hashText(t) === hash) return t;
  }
  return null;
}
export { filePath as planFile };

export function routes(app, required) {
  const admin = adminOnly(required);
  app.get('/api/workplan-panel', async (req, reply) => {
    const s = required(req, reply);
    return s ? { map: PLANS_DIR, plans: list(runFilter(s)) } : reply;
  });
  app.get('/api/workplan-panel/:name', async (req, reply) => {
    const s = required(req, reply);
    if (!s) return;
    try {
      const plan = read(req.params.name, runFilter(s));
      let lint = [], checks = [];
      try {
        const text = fs.readFileSync(filePath(req.params.name), 'utf8');
        lint = lintText(text);
        checks = checkWarnings(parsePlan(text)).map(({ point, kind }) => ({ point, kind }));
      } catch { /* the lint must never hide the plan */ }
      return { ...plan, lint, checks };
    } catch (e) { return sendError(reply, e); }
  });
  app.get('/api/workplan-panel/:name/versions/:version', async (req, reply) => {
    if (!required(req, reply)) return;
    try { return readVersion(req.params.name, req.params.version); } catch (e) { return sendError(reply, e); }
  });
  app.put('/api/workplan-panel/:name', async (req, reply) => {
    const s = admin(req, reply);
    if (!s) return;
    try { return await write(req.params.name, req.body?.text, req.body?.changed ?? null, s.name); } catch (e) { return sendError(reply, e); }
  });
  // Starting = the existing flow: a new work plan chat with the summary and the 🔐 access popup; there the user starts it.
  app.post('/api/workplan-panel/:name/start', async (req, reply) => {
    const s = required(req, reply);
    if (!s) return;
    try {
      const file = filePath(req.params.name);
      const errors = lintText(fs.readFileSync(file, 'utf8'));
      if (errors.length) throw httpError(`The work plan has errors and cannot be started: ${lintMessage(errors)}`);
      return openNew(null, req.params.name.replace(/\.md$/, ''), { accessQuestion: true, owner: s.user, noOpen: s.role !== 'admin' });
    } catch (e) { return sendError(reply, e); }
  });
}
