// Usage analytics (#122): tokens and cost per model, day, chat, kind and work plan, from what the database already holds.
// cost_log (one line per paid turn) is the history; usage_turns adds the tokens and the exact model per turn from the
// moment this module exists. The live limit meters and the turn footer are separate features; this is only history.
import { db, setting, setSetting } from './db.js';
import { required } from './auth.js';
import { isAdmin } from './roles.js';
import { tok } from './agent/usage.js';
import { TIME_ZONE } from './time.js';

db.exec(`CREATE TABLE IF NOT EXISTS usage_turns (time INTEGER NOT NULL, conversation TEXT, model TEXT,
  input INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0, cache_read INTEGER NOT NULL DEFAULT 0, cache_write INTEGER NOT NULL DEFAULT 0,
  cost REAL NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS usage_turns_time ON usage_turns(time);`);

const DAY_MS = 86400000;
export const GROUPS = ['day', 'model', 'chat', 'kind', 'workplan'];
const TOP_MAX = 50, RANGE_MAX_DAYS = 400, DEFAULT_DAYS = 30;

// One turn ended (lib/agent/stream.js onResult): usage = result.usage of the CLI, cost = this turn's share in USD.
// Never throws: analytics must not break a turn.
export function recordTurn(conversation, usage, cost, now = Date.now(), ran = null) {
  try {
    const u = usage || {};
    if (!tok(u) && !cost) return;
    const model = ran || db.prepare('SELECT model FROM conversations WHERE id = ?').get(conversation)?.model || null;
    db.prepare('INSERT INTO usage_turns (time, conversation, model, input, output, cache_read, cache_write, cost) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(now, conversation, model, u.input_tokens || 0, u.output_tokens || 0, u.cache_read_input_tokens || 0, u.cache_creation_input_tokens || 0, cost || 0);
  } catch { /* a full disk or a locked database: the turn itself is more important */ }
}

// A request next to a chat (side question, handoff, the model estimate): a process of its own, so total_cost_usd of its
// result is all of it. → true when a cost line was written.
export function recordAside(conversation, result, model = null) {
  if (!result) return false;
  const cost = Number(result.total_cost_usd) || 0;
  recordTurn(conversation, result.usage, cost, Date.now(), model);
  if (!cost) return false;
  try { db.prepare('INSERT INTO cost_log (time, conversation, amount) VALUES (?, ?, ?)').run(Date.now(), conversation, cost); } catch { return false; }
  return true;
}

// What a chat is for: a work plan item, a scheduled task, a sub-chat of something else or a plain chat.
const KIND_SQL = "CASE WHEN c.plan_name IS NOT NULL THEN 'workplan' WHEN c.planning IS NOT NULL THEN 'scheduled' WHEN c.parent IS NOT NULL THEN 'subchat' WHEN c.id IS NULL THEN 'deleted' ELSE 'chat' END";
const KEY_SQL = {
  day: null, // grouped in JS on the local calendar day of the server
  model: "COALESCE(x.model, 'unknown')",
  chat: "COALESCE(x.conversation, '')",
  kind: KIND_SQL,
  workplan: "COALESCE(c.plan_name, '')",
};

// A whole number of milliseconds within reason, else the default.
const ms = (v, def) => { const n = Number(v); return v !== undefined && v !== '' && Number.isSafeInteger(n) && n >= 0 ? n : def; };
export function range(q = {}, now = Date.now()) {
  const to = ms(q.to, now);
  let from = ms(q.from, to - DEFAULT_DAYS * DAY_MS);
  if (from > to) from = to;
  if (to - from > RANGE_MAX_DAYS * DAY_MS) from = to - RANGE_MAX_DAYS * DAY_MS;
  return { from, to };
}
const DAY_FMT = new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });
export const dayOf = (time) => DAY_FMT.format(new Date(time));

// Adds up the lines per group key (the local calendar day for 'day').
function sumRows(lines, group) {
  const sums = new Map();
  for (const r of lines) {
    const k = group === 'day' ? dayOf(r.time) : String(r.key ?? '');
    const s = sums.get(k) || { key: k, cost: 0, input: 0, output: 0, cache_read: 0, cache_write: 0, turns: 0 };
    s.cost += r.cost || 0; s.input += r.input || 0; s.output += r.output || 0; s.cache_read += r.cache_read || 0; s.cache_write += r.cache_write || 0; s.turns++;
    sums.set(k, s);
  }
  return [...sums.values()];
}

// → { from, to, group, since, rows: [{ key, label, cost, input, output, cache_read, cache_write, turns }], total }.
// user = null: all chats (admin); otherwise only the chats this user owns (a user never sees other people's chats).
// cost_log before the first usage_turns line counts with the chat's current model and without tokens.
export function report(q = {}, user = null, now = Date.now()) {
  const group = GROUPS.includes(q.group) ? q.group : 'day';
  const { from, to } = range(q, now);
  const since = db.prepare('SELECT MIN(time) AS t FROM usage_turns').get().t ?? Number.MAX_SAFE_INTEGER;
  const own = user === null ? '' : ' AND c.owner_user_id = ?';
  const args = (a, b) => (user === null ? [a, b] : [a, b, user]);
  const key = KEY_SQL[group] || "''";
  const turns = db.prepare(`SELECT x.time, ${key} AS key, x.cost, x.input, x.output, x.cache_read, x.cache_write
    FROM usage_turns x LEFT JOIN conversations c ON c.id = x.conversation WHERE x.time >= ? AND x.time < ?${own}`).all(...args(from, to));
  const oldKey = key.replace('x.model', 'c.model');
  const old = db.prepare(`SELECT x.time, ${oldKey} AS key, x.amount AS cost FROM cost_log x LEFT JOIN conversations c ON c.id = x.conversation
    WHERE x.time >= ? AND x.time < ?${own}`).all(...args(from, Math.min(to, since)));
  let rows = sumRows([...turns, ...old], group);
  const total = rows.reduce((t, r) => ({ cost: t.cost + r.cost, tokens: t.tokens + r.input + r.output + r.cache_read + r.cache_write, turns: t.turns + r.turns }), { cost: 0, tokens: 0, turns: 0 });
  if (group === 'day') rows.sort((x, y) => x.key.localeCompare(y.key));
  else rows = rows.sort((x, y) => y.cost - x.cost || (y.input + y.output) - (x.input + x.output)).slice(0, TOP_MAX);
  if (group === 'chat') {
    const title = db.prepare('SELECT title FROM conversations WHERE id = ?');
    for (const r of rows) r.label = title.get(r.key)?.title ?? null;
  }
  const fixed = setting(FIXED_SINCE) || null;
  return { from, to, group, since: since === Number.MAX_SAFE_INTEGER ? null : since, rows, total, tooHighBefore: fixed && from < fixed ? fixed : null };
}

// Until #676 a restarted CLI process counted the earlier turns of its chat again. Those lines cannot be repaired, so the
// page says from when the figures are right. 0 = there were no lines then (a new installation): nothing to say.
const FIXED_SINCE = 'cost_fixed_since';
export function noteCostFix(now = Date.now()) {
  if (setting(FIXED_SINCE) !== undefined && setting(FIXED_SINCE) !== null) return;
  setSetting(FIXED_SINCE, db.prepare('SELECT 1 FROM cost_log LIMIT 1').get() ? now : 0);
}

export function routes(app) {
  noteCostFix();
  app.get('/api/usage/stats', (req, reply) => {
    const s = required(req, reply);
    if (!s) return undefined;
    return report(req.query || {}, isAdmin(s) ? null : s.user);
  });
}
