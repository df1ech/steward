// One list of everything that waits for the user (open When-full questions, permission requests), with plan name and
// item number for work plan sub-chats. Pushed to every page over SSE (event 'pending') and used by the bell in the browser.
import * as agent from './agent.js';
import * as workplan from './workplan.js';
import { db } from './db.js';
import { isAdmin } from './roles.js';
import { captionV, shellCommand } from './target.js';
import { shorten } from './text.js';
import { hasHiddenCharacters, visibleText } from './shown-text.js';

// Title and context of all chats in the list in one query (the list is rebuilt on every change).
function chatsOf(ids) {
  const rows = ids.length ? db.prepare('SELECT id, title, context, updated FROM conversations WHERE id IN (SELECT value FROM json_each(?))').all(JSON.stringify([...new Set(ids)])) : [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  return { titleOf: (id) => byId.get(id)?.title || 'Steward', contextOf: (id) => byId.get(id)?.context || 0, updatedOf: (id) => byId.get(id)?.updated || 0 };
}
const FULL_ACTIONS = ['handoff', 'compact', 'further', 'postpone', 'ignore'];

// What the bell shows of a permission question (#313): the real action, never only the description Claude wrote for it.
// whole = every character of it is on screen; only then does the bell offer Allow, otherwise the chat has to be opened.
const DETAIL_MAX = 2000;
const DETAIL_LINES = 40;
const SAYS_MAX = 200;
function actionText(p) {
  const command = shellCommand(p.tool, p.input);
  if (command !== null) return command;
  if (p.tool === 'ExitPlanMode') return String(p.plan || p.input?.plan || '');
  return JSON.stringify(p.input ?? {}, null, 2);
}
function shownAction(p) {
  const full = actionText(p);
  const whole = Boolean(full.trim()) && full.length <= DETAIL_MAX && full.split('\n').length <= DETAIL_LINES && !hasHiddenCharacters(full);
  return { detail: visibleText(whole ? full : full.split('\n').slice(0, DETAIL_LINES).join('\n').slice(0, DETAIL_MAX)), whole };
}
function permissionItem(p) {
  if (p.tool === 'AskUserQuestion') return { text: p.caption, actions: ['deny'] }; // a question is answered on its card
  const shown = shownAction(p);
  const command = shellCommand(p.tool, p.input);
  const says = command !== null && p.input?.description ? { says: shorten(p.input.description, SAYS_MAX) } : {};
  const text = command !== null ? captionV('Bash', { command }, p.machine) : p.caption;
  return { text, ...shown, ...says, planReady: p.tool === 'ExitPlanMode', actions: shown.whole ? ['allow', 'deny'] : ['deny'] };
}

/**
 * One open item: a chat whose context is full, or an open permission.
 * @typedef {object} PendingItem
 * @property {string} key
 * @property {'full' | 'permission'} kind
 * @property {string} conversation
 * @property {string} title
 * @property {string} text
 * @property {number} since
 * @property {string[]} actions
 * @property {string} [id]
 * @property {number} [context]
 * @property {boolean} [planReady]
 * @property {string} [detail] the action itself (command, input or plan), possibly cut
 * @property {boolean} [whole] detail is the complete action
 * @property {string} [says] Claude's own description of the action
 * @property {string} [plan]
 * @property {number} [point]
 * @property {string} [parent]
 */
/** @returns {PendingItem[]} */
export function list() {
  /** @type {PendingItem[]} */
  const items = [];
  const plan = (id) => { const p = workplan.planOf(id); return p ? { plan: p.plan, point: p.point, parent: p.parent } : {}; };
  // When-full: open questions in any chat, plus plan items that are waiting for the choice (also after a restart).
  const full = new Map(agent.openFull().map((f) => [f.conversation, f]));
  const waiting = workplan.waitingFull().filter((w) => !full.has(w.conversation));
  const permissions = agent.openPermissions();
  const { titleOf, contextOf, updatedOf } = chatsOf([...full.keys(), ...waiting.map((w) => w.conversation), ...permissions.map((p) => p.conversation)]);
  for (const w of waiting) full.set(w.conversation, { conversation: w.conversation, context: contextOf(w.conversation), time: updatedOf(w.conversation) }); // not "now": the list would differ at every build
  for (const f of full.values()) {
    items.push({ key: `full:${f.conversation}`, kind: 'full', conversation: f.conversation, title: titleOf(f.conversation), ...plan(f.conversation),
      text: 'The context is full', context: f.context || contextOf(f.conversation), since: f.time, actions: FULL_ACTIONS });
  }
  for (const p of permissions) {
    items.push({ key: `permission:${p.id}`, kind: 'permission', id: p.id, conversation: p.conversation, title: titleOf(p.conversation), ...plan(p.conversation),
      since: p.time, ...permissionItem(p) });
  }
  return items.sort((x, y) => x.since - y.since);
}

// Handle one item right on the sub-chat it belongs to. Returns { ok, ... }; 'handoff' returns the new chat for the browser to open.
export async function act(conversation, action, id = null, by = null) {
  if (action === 'allow' || action === 'deny') {
    const p = agent.openPermissions().find((x) => x.id === id && x.conversation === conversation);
    if (!p) return { ok: false, error: 'This question no longer exists.' };
    if (!permissionItem(p).actions.includes(action)) return { ok: false, error: 'This action is not shown in full here: answer it in the chat.' };
    return { ok: agent.decision(id, action === 'allow', null, by) };
  }
  if (!FULL_ACTIONS.includes(action)) throw new Error('Unknown action.');
  const open = list().find((x) => x.kind === 'full' && x.conversation === conversation);
  if (!open) return { ok: false, error: 'This question no longer exists.' };
  if (action === 'handoff') { const r = await agent.handoff(conversation); return { ok: true, handoff: r }; }
  if (action === 'compact') { agent.send(conversation, '/compact'); return { ok: true }; }
  if (action === 'postpone') { agent.setSwitches(conversation, { fullFrom: Math.min(2_000_000, Math.round(open.context || 0) + 60_000) }); return { ok: true }; }
  if (action === 'ignore') { agent.setSwitches(conversation, { atFull: 'nothing' }); return { ok: true }; }
  // further: the item counts as done with the answer it has; outside a plan the question simply closes
  if (!workplan.further(conversation)) agent.closeFull(conversation);
  return { ok: true };
}

// Push to all pages whenever the list changes (recomputed after the events that can change it).
const WATCH = new Set(['workplan', 'permission', 'permission-gone', 'pending-change', 'switches', 'conversations']);
let last = '[]', timer = null;
export function push() {
  timer = null;
  const now = list(), s = JSON.stringify(now);
  if (s !== last) { last = s; agent.emit('pending', { items: now }); }
}
let started = false;
export function start() {
  if (started) return; started = true;
  agent.subscribe((e) => { if (WATCH.has(e.kind) && !timer) timer = setTimeout(push, 150); });
}

export function routes(app, required) {
  start();
  app.get('/api/pending', async (req, reply) => {
    const s = required(req, reply);
    if (!s) return;
    return { items: isAdmin(s) ? list() : list().filter((x) => !x.conversation || agent.ownedBy(x.conversation, s.user)) };
  });
  app.post('/api/pending/act', async (req, reply) => {
    const s = required(req, reply);
    if (!s) return;
    const { conversation, action, id } = req.body || {};
    const no = action === 'further' ? workplan.furtherRefusal(s, String(conversation || '')) : '';
    if (no) return reply.code(403).send({ error: no });
    try { return await act(String(conversation || ''), String(action || ''), id ? String(id) : null, s.name); } catch (e) { return reply.code(400).send({ error: e.message }); }
  });
}
