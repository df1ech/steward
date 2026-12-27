// Overviews of all chats and raw state for the report.
import { db } from '../db.js';
import { recentEvents } from './events.js';
import { fixedFor, fixedRules, rulesOf } from './rules.js';
import { active, permissions } from './state.js';
import { switchesOf } from './switches.js';
import { visibleEvent } from '../roles.js';

// Raw state for "Report this"; lib/report.js shapes and masks it. No side effects: it does not create state entries.
// see(chatId) → may the caller reach that chat (null = admin, everything): the events without a chat id (the
// pending list among them) carry data of every chat, so they go through the same filter as the live stream.
export function reportData(id, see = null) {
  const g = id ? db.prepare('SELECT id, title, model, model_choice, effort, level, auto_model, auto_effort, auto_reason, parent, plan_point, plan_name, context, tokens FROM conversations WHERE id = ?').get(id) : null;
  const s = g ? (active.get(id) || { status: 'done', activity: '', queue: [] }) : null;
  return {
    g, status: s?.status || null, activity: s?.activity || '', queue: s?.queue || [],
    permissions: [...permissions.values()].filter((t) => (!g || t.conversation === id) && (!see || see(t.conversation))).map((t) => t.request),
    rules: g ? rulesOf(id) : {}, fixedRules: g ? fixedFor(id) : fixedRules(), switches: g ? switchesOf(id) : {},
    events: recentEvents((e) => !g || e.data?.conversation === id || e.data?.conversation === undefined, Infinity)
      .map((e) => (see ? visibleEvent(e, see) : e)).filter(Boolean).slice(-30),
  };
}
export const openPermissions = () => [...permissions].map(([id, p]) => ({ id, conversation: p.conversation, tool: p.request.tool, input: p.request.input, plan: p.request.plan, caption: p.request.captionV || p.request.caption, machine: p.request.machine, time: p.request.time }));
const LIST_COLUMNS = "id, owner_user_id, title, created, updated, tokens, archived, fixed, planning, parent, plan_point, model_choice, CASE WHEN json_valid(switches) THEN json_extract(switches, '$.fork.type') END AS fork_type, CASE WHEN json_valid(switches) THEN json_extract(switches, '$.fork.status') END AS fork_status";
const withStatus = (rows) => rows.map((g) => ({ ...g, status: active.get(g.id)?.status || 'done' }));
export function list() {
  return withStatus(db.prepare(`SELECT ${LIST_COLUMNS} FROM conversations ORDER BY updated DESC, id DESC`).all());
}
// One page for the sidebar: view 'active' = every chat that is not archived (they are few and grouped as a tree);
// view 'archive' = archived chats, newest first, at most `limit` that come after the chat { updated: before, id: beforeId }
// of the last page. Chats can share a time, so the id decides between them; without beforeId only older ones count.
// → { conversations, archived (count), more }. user = only that user's chats (same rule as listFor).
export function listPage({ view, limit = 100, before = null, beforeId = '', user = null }) {
  if (user !== null) {
    const own = listFor(user);
    const rows = own.filter((g) => (view === 'active' ? !g.archived : g.archived && (before === null || g.updated < before || (g.updated === before && g.id < beforeId))));
    const page = view === 'active' ? rows : rows.slice(0, limit);
    return { conversations: page, archived: own.filter((g) => g.archived).length, more: page.length < rows.length };
  }
  const archived = db.prepare('SELECT COUNT(*) AS n FROM conversations WHERE archived = 1').get().n;
  if (view === 'active') return { conversations: withStatus(db.prepare(`SELECT ${LIST_COLUMNS} FROM conversations WHERE archived = 0 ORDER BY updated DESC, id DESC`).all()), archived, more: false };
  const rows = before === null
    ? db.prepare(`SELECT ${LIST_COLUMNS} FROM conversations WHERE archived = 1 ORDER BY updated DESC, id DESC LIMIT ?`).all(limit + 1)
    : db.prepare(`SELECT ${LIST_COLUMNS} FROM conversations WHERE archived = 1 AND (updated < ? OR (updated = ? AND id < ?)) ORDER BY updated DESC, id DESC LIMIT ?`).all(before, before, beforeId, limit + 1);
  return { conversations: withStatus(rows.slice(0, limit)), archived, more: rows.length > limit };
}
// The rows of list() a user may see: their own chats and the sub-chats below them (same rule as ownedBy()).
function ownRows(rows, user) {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const known = new Map();
  const mine = (r) => {
    if (known.has(r.id)) return known.get(r.id);
    known.set(r.id, false); // a loop in damaged data ends here instead of recursing forever
    const yes = r.owner_user_id === user || Boolean(r.parent && byId.has(r.parent) && mine(byId.get(r.parent)));
    known.set(r.id, yes);
    return yes;
  };
  return rows.filter(mine);
}
export const listFor = (user) => ownRows(list(), user);
// The chat an open permission question belongs to (null when the question is gone).
export const permissionChat = (id) => permissions.get(id)?.conversation ?? null;
// For the status page: how many chats are working or waiting for permission now.
export function busyConversations() {
  const r = { busy: 0, waiting: 0 };
  for (const s of active.values()) if (s.status in r) r[s.status]++;
  return r;
}
// Chats that automatic archiving must skip: busy, waiting, with a queue or an open permission.
export function protectedConversations() {
  const ids = new Set([...permissions.values()].map((t) => t.conversation));
  for (const [id, s] of active) if ((s.status && s.status !== 'done' && s.status !== 'error') || s.queue?.length) ids.add(id);
  return ids;
}
