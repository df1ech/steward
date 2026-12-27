// Reusable chat profiles (#125): a named bundle of extra instructions, model, effort, permission level and per-machine
// rules, to start a new chat with. Export/import as JSON so a profile can move between installations.
// Security: a profile is only data. Applying it never gives more than the applying user may set by hand: for the user
// role the level 'all' (Everything free) becomes 'read', a machine rule 'free' becomes 'read' and the local model becomes
// the default model (lib/roles.js), and
// an uncertain or combined target never gets a rule. Imported files are validated field by field; unknown fields
// (tokens, ids, owners) are dropped.
import { db, migrateStoredNames } from './db.js';
import { currentId } from './model-catalog.js';
import { required } from './auth.js';
import { isAdmin, mayUseModel } from './roles.js';
import * as agent from './agent.js';
import { LEVELS, adjustable, normalRules, setRules } from './agent/rules.js';
import { PROFILE_PROMPT_MAX, setProfilePrompt } from './agent/profile-prompt.js';

db.exec(`CREATE TABLE IF NOT EXISTS chat_profiles (id INTEGER PRIMARY KEY, owner_user_id INTEGER, name TEXT NOT NULL,
  prompt TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '', effort TEXT NOT NULL DEFAULT '', level TEXT NOT NULL DEFAULT 'ask',
  rules TEXT NOT NULL DEFAULT '{}', created INTEGER NOT NULL, updated INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS chat_profiles_owner ON chat_profiles(owner_user_id);`);
migrateStoredNames(['chat_profiles']);

export const FORMAT = 'steward-chat-profiles';
export const FORMAT_VERSION = 1;
const NAME_MAX = 80, PER_USER_MAX = 100, MACHINE_MAX = 100, RULES_MAX = 50;

const profileError = (message, status = 400) => Object.assign(new Error(message), { status });

function validName(v) {
  const name = typeof v === 'string' ? v.trim() : '';
  if (!name || name.length > NAME_MAX) throw profileError(`A profile needs a name of 1 to ${NAME_MAX} characters.`);
  return name;
}
// One of the allowed values (model, effort, level) or throws with the field name.
function allowedValue(v, allowed, what) {
  if (!allowed.includes(v)) throw profileError(`Unknown ${what} '${String(v).slice(0, 40)}'.`);
  return v;
}
function validRules(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw profileError('Rules must be an object { machine: read|free }.');
  const entries = Object.entries(raw);
  if (entries.length > RULES_MAX) throw profileError(`At most ${RULES_MAX} machine rules.`);
  for (const [m, kind] of entries) {
    if (m.length > MACHINE_MAX || !adjustable(m) || m.includes(' + ')) throw profileError(`Not a valid machine: ${m.slice(0, 40)}`);
    if (kind !== 'read' && kind !== 'free') throw profileError(`Unknown rule '${String(kind).slice(0, 20)}' for ${m}.`);
  }
  return normalRules(raw);
}

// → a clean profile { name, prompt, model, effort, level, rules } or throws with what is wrong.
export function validate(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw profileError('A profile must be an object.');
  const prompt = input.prompt ?? '';
  if (typeof prompt !== 'string' || prompt.length > PROFILE_PROMPT_MAX) throw profileError(`The instructions must be text of at most ${PROFILE_PROMPT_MAX} characters.`);
  return {
    name: validName(input.name), prompt,
    model: allowedValue(currentId(input.model ?? ''), agent.MODELS, 'model'), effort: allowedValue(input.effort ?? '', agent.EFFORTS, 'effort'),
    level: allowedValue(input.level ?? 'ask', LEVELS, 'permission level'), rules: validRules(input.rules ?? {}),
  };
}

// The profile as the applying user may use it: never above their own role.
export function clampFor(profile, admin) {
  if (admin) return { ...profile, clamped: false };
  const level = profile.level === 'all' ? 'read' : profile.level;
  const rules = Object.fromEntries(Object.entries(profile.rules || {}).map(([m, k]) => [m, k === 'free' ? 'read' : k]));
  const model = mayUseModel(null, profile.model) ? profile.model : '';
  const clamped = level !== profile.level || model !== profile.model || Object.values(profile.rules || {}).includes('free');
  return { ...profile, level, rules, model, clamped };
}

const row = (r) => (r ? { id: r.id, name: r.name, prompt: r.prompt, model: r.model, effort: r.effort, level: r.level, rules: JSON.parse(r.rules || '{}'), updated: r.updated } : null);
export const list = (user) => db.prepare('SELECT * FROM chat_profiles WHERE owner_user_id IS ? ORDER BY name COLLATE NOCASE').all(user).map(row);
// The profile of this user, or throws 404 (does not exist) / 403 (someone else's).
function own(id, user) {
  const r = db.prepare('SELECT * FROM chat_profiles WHERE id = ?').get(Number(id));
  if (!r) throw profileError('Unknown profile.', 404);
  if (r.owner_user_id !== user) throw profileError('That profile belongs to someone else.', 403);
  return row(r);
}

// A name that is not taken yet for this user: "Name", "Name (2)", ...
function freeName(name, user, except = null) {
  const taken = new Set(db.prepare('SELECT name FROM chat_profiles WHERE owner_user_id IS ? AND id IS NOT ?').all(user, except).map((r) => r.name));
  if (!taken.has(name)) return name;
  for (let i = 2; ; i++) { const n = `${name.slice(0, NAME_MAX - 6)} (${i})`; if (!taken.has(n)) return n; }
}

// Saving stores what the user may use: a user cannot keep an Everything-free profile around either.
export function create(input, user, admin) {
  const p = clampFor(validate(input), admin);
  if (db.prepare('SELECT COUNT(*) AS n FROM chat_profiles WHERE owner_user_id IS ?').get(user).n >= PER_USER_MAX) throw profileError(`At most ${PER_USER_MAX} profiles.`);
  const now = Date.now();
  const r = db.prepare('INSERT INTO chat_profiles (owner_user_id, name, prompt, model, effort, level, rules, created, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(user, freeName(p.name, user), p.prompt, p.model, p.effort, p.level, JSON.stringify(p.rules), now, now);
  return { ...own(r.lastInsertRowid, user), clamped: p.clamped };
}
export function update(id, input, user, admin) {
  own(id, user);
  const p = clampFor(validate(input), admin);
  db.prepare('UPDATE chat_profiles SET name = ?, prompt = ?, model = ?, effort = ?, level = ?, rules = ?, updated = ? WHERE id = ?')
    .run(freeName(p.name, user, Number(id)), p.prompt, p.model, p.effort, p.level, JSON.stringify(p.rules), Date.now(), Number(id));
  return { ...own(id, user), clamped: p.clamped };
}
export function remove(id, user) {
  own(id, user);
  db.prepare('DELETE FROM chat_profiles WHERE id = ?').run(Number(id));
}

// Export: only the profile fields, no ids, owners or anything from the installation.
export function exportAll(user) {
  return { format: FORMAT, version: FORMAT_VERSION, profiles: list(user).map(({ name, prompt, model, effort, level, rules }) => ({ name, prompt, model, effort, level, rules })) };
}
// Import: all or nothing, so a half-imported file never leaves the user guessing.
export function importAll(doc, user, admin) {
  if (!doc || doc.format !== FORMAT || doc.version !== FORMAT_VERSION || !Array.isArray(doc.profiles)) throw profileError(`Not a ${FORMAT} file of version ${FORMAT_VERSION}.`);
  if (doc.profiles.length > PER_USER_MAX) throw profileError(`At most ${PER_USER_MAX} profiles.`);
  const clean = doc.profiles.map((p, i) => { try { return validate(p); } catch (e) { throw profileError(`Profile ${i + 1}: ${e.message}`); } });
  const out = [];
  db.transaction(() => { for (const p of clean) out.push(create(p, user, admin)); })();
  return { imported: out.length, clamped: out.filter((p) => p.clamped).length };
}

// A new chat with the profile: level, model and effort go through agent.fresh (which also refuses 'all' for a user),
// the rules through setRules after the same clamp, the instructions into the system prompt of this chat only.
export function apply(id, user, admin) {
  const p = clampFor(own(id, user), admin);
  const chat = agent.fresh(p.level, p.model, p.effort, { owner: user, noOpen: !admin });
  if (Object.keys(p.rules).length) setRules(chat, p.rules);
  if (p.prompt) setProfilePrompt(chat, p.prompt);
  agent.rename(chat, p.name);
  return { id: chat, clamped: p.clamped };
}

const handle = (fn) => async (req, reply) => {
  const s = required(req, reply);
  if (!s) return undefined;
  try { return await fn(req, s.user, isAdmin(s)); } catch (e) { return reply.code(e.status || 400).send({ error: e.message }); }
};
export function routes(app) {
  app.get('/api/chat-profiles', handle((_req, user) => list(user)));
  app.post('/api/chat-profiles', handle((req, user, admin) => create(req.body, user, admin)));
  app.get('/api/chat-profiles/export', handle((_req, user) => exportAll(user)));
  app.post('/api/chat-profiles/import', handle((req, user, admin) => importAll(req.body, user, admin)));
  app.put('/api/chat-profiles/:id', handle((req, user, admin) => update(req.params.id, req.body, user, admin)));
  app.delete('/api/chat-profiles/:id', handle((req, user) => { remove(req.params.id, user); return { ok: true }; }));
  app.post('/api/chat-profiles/:id/apply', handle((req, user, admin) => apply(req.params.id, user, admin)));
}
