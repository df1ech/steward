// Create, read and change chats.
import crypto from 'node:crypto';
import { db, event, setting } from '../db.js';
import { currentId } from '../model-catalog.js';
import { tk as tt } from '../text.js';
import { clearConversation } from '../attachments.js';
import * as auto from '../auto.js';
import * as permission from '../permission.js';
import * as cli from '../cli.js';
import { setWithForks as setArchiveWithForks } from '../archive.js';
import * as fork from '../fork.js';
import { forgetTree } from '../fork-tree.js';
import { emit, currentSeqNo } from './events.js';
import { newSwitches } from './mcp.js';
import { deleteChatData } from './chat-data.js';
import { clipTitle, keepV, resetSession } from './messages.js';
import { forgetConversation } from './tool-binding.js';
import { EFFORTS, MODELS, isLocal, newModel } from './models.js';
import { LEVELS, LEVELTEXT, freeAllowed } from './rules.js';
import { chatPermissions, forgetChat, noteChat } from './rule-seal.js';
import { BUSY_ERROR, active, closeFull, expireProcess, isBusy, permissions, state, turnAge, stop, removeListeners } from './state.js';
import { clearMcpChatFile, saveSwitches, switchesOf } from './switches.js';
import { tasksOf } from './tasks.js';
import { fullThreshold, sendUsage } from './usage.js';
import { parseOr } from '../util.js';

const TURN_END_WAIT_MS = 20_000; // how long remove() waits for a running turn to end
const PROCESS_CLOSE_MS = 5000;

export function setOwner(id, user) {
  if (user) db.prepare('UPDATE conversations SET owner_user_id = ? WHERE id = ? AND owner_user_id IS NULL').run(user, id);
}
export function inheritOwner(id, from) {
  if (!from) return;
  db.prepare('UPDATE conversations SET owner_user_id = (SELECT owner_user_id FROM conversations WHERE id = ?) WHERE id = ? AND owner_user_id IS NULL').run(from, id);
  keepKey(id, keyOfChat(from));
}
// Parent chains are a few levels deep; the cap only stops a loop in damaged data.
const OWNER_CHAIN_MAX = 50;
let chainStep = null;
// A user reaches the chats they own and every sub-chat below one of them (work plan items, forks, handoffs).
export function ownedBy(id, user) {
  chainStep ||= db.prepare('SELECT owner_user_id, parent FROM conversations WHERE id = ?');
  let cur = typeof id === 'string' ? id : '';
  for (let i = 0; cur && i < OWNER_CHAIN_MAX; i++) {
    const row = chainStep.get(cur);
    if (!row) return false;
    if (user != null && row.owner_user_id === user) return true;
    cur = row.parent;
  }
  return false;
}
// The API key that opened this chat or a chat above it, or null. Such a chat reaches only what that key opened, not all
// chats of the key's owner (#362). A chat that comes out of a key chat without its owner (a work plan it opens, an
// investigation) or that loses it as parent keeps the key itself (#780). A fork does not: its owner makes it in the
// browser and goes on there alone, so the key must not read along.
export function keyOfChat(id) {
  const step = db.prepare('SELECT via_key, parent FROM conversations WHERE id = ?');
  for (let cur = id, i = 0; cur && i < OWNER_CHAIN_MAX; i++) {
    const row = step.get(cur);
    if (!row) return null;
    if (row.via_key) return row.via_key;
    cur = row.parent;
  }
  return null;
}
const keepKey = (id, key) => { if (key) db.prepare('UPDATE conversations SET via_key = ? WHERE id = ? AND via_key IS NULL').run(key, id); };
export const hasSubchats = (id) => db.prepare('SELECT COUNT(*) AS n FROM conversations WHERE parent = ?').get(id).n;
export function setArchive(id, archived) {
  setArchiveWithForks(id, Boolean(archived)); // fork subchats go along; restoring gives the full period again until the auto-archive
  emit('conversations', {});
}
export function setFixed(id, fixed) {
  db.prepare('UPDATE conversations SET fixed = ? WHERE id = ?').run(fixed ? 1 : 0, id);
  emit('conversations', {});
}
export function fresh(level, model, effort = '', extra = {}) {
  if (model === undefined || model === null) model = newModel('');
  if (!LEVELS.includes(level)) level = setting('default_level');
  if ((extra.noOpen || !freeAllowed()) && level === 'all') level = 'ask'; // role user never gets Everything free, nobody while it is off
  const wanted = currentId(model);
  if (!MODELS.includes(wanted)) event('chat', `New chat: unknown model "${String(model).slice(0, 60)}", using the default of Claude Code`);
  model = MODELS.includes(wanted) ? wanted : '';
  if (!EFFORTS.includes(effort)) effort = '';
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare('INSERT INTO conversations (id, title, created, updated, level, model_choice, effort, planning, switches, via_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, 'New chat', now, now, level, model, effort, extra.planning || null, extra.planning ? '{}' : newSwitches(), extra.viaKey || null);
  noteChat(id);
  setOwner(id, extra.owner);
  if (level !== 'ask') {
    keepV(id, 'system', tt('Permission level: {n}', { n: tt(LEVELTEXT[level]) }));
    event('permission', `Chat ${id}: new with level ${level}`);
  }
  emit('conversations', {});
  return id;
}

const MESSAGE_COLUMNS = 'id, time, role, text, details, model, effort';
// The messages of a chat, old to new: all, or (limit) the newest `limit` before message id `before`; older = more exist.
function messagesOf(id, { limit = null, before = null } = {}) {
  if (limit === null) return { rows: db.prepare(`SELECT ${MESSAGE_COLUMNS} FROM messages WHERE conversation = ? ORDER BY id`).all(id), older: false };
  const rows = db.prepare(`SELECT ${MESSAGE_COLUMNS} FROM messages WHERE conversation = ? AND id < ? ORDER BY id DESC LIMIT ?`).all(id, before ?? Number.MAX_SAFE_INTEGER, limit + 1);
  return { rows: rows.slice(0, limit).reverse(), older: rows.length > limit };
}
// A fork copies the lines and the files of its original: the card of an offered file belongs to the chat it stands in, or its
// button dies with the original.
const ownFile = (id, details) => (details?.offeredFile ? { ...details, offeredFile: { ...details.offeredFile, conversation: id } } : details);
export function retrieve(id, page = {}) {
  chatPermissions(id); // the row below shows the level and rules that count
  const g = db.prepare('SELECT * FROM conversations WHERE id = ?').get(id);
  if (!g) return null;
  const { rows, older } = messagesOf(id, page);
  const messages = rows.map(({ model, effort, ...b }) => ({ ...b, details: ownFile(id, parseOr(b.details, null)), ...(model ? { model, effort } : {}) })); // model/effort only if they are present
  const s = state(id);
  const open = [...permissions.values()].filter((t) => t.conversation === id).map((t) => t.request);
  return { conversation: { ...g, threshold: fullThreshold(id) }, messages, older, status: s.status, activity: s.activity, activityV: s.activityV, turnAge: turnAge(id), queue: s.queue, permissions: open, ...tasksOf(id),
    // The running answer so far, and the number of the last event this state includes: the page skips older ones.
    live: s.status === 'busy' || s.status === 'waiting' ? s.liveText || '' : '', seq: currentSeqNo() };
}
// Switching between Claude and the local model never mixes sessions: the chat starts a new one.
function startNewSession(id) {
  resetSession(id);
  expireProcess(id);
  const sc = switchesOf(id);
  if (sc.localAlias) { delete sc.localAlias; saveSwitches(id, sc); } // the session is new, so the remembered alias is too
}

// The running turn would write its session and context count over the new, empty session.
function refuseWhileWorking(id, toggle) {
  if (toggle && (isBusy(id) || state(id).rewinding)) throw new Error(BUSY_ERROR);
}

// What setModel would store (undefined = unchanged); throws before anything changed.
export function checkModel(id, model, effort) {
  const g = db.prepare('SELECT model_choice, effort, plan_point FROM conversations WHERE id = ?').get(id);
  if (!g) throw new Error('Unknown chat.');
  if (model === undefined) model = g.model_choice;
  if (effort === undefined) effort = g.effort;
  if (!MODELS.includes(model) || !EFFORTS.includes(effort)) throw new Error('Unknown model or effort.');
  if (isLocal(model) && g.plan_point != null) throw new Error('A work plan sub-chat cannot run on the local model (test).');
  const toggle = isLocal(model) !== isLocal(g.model_choice);
  refuseWhileWorking(id, toggle);
  return { model, effort, toggle };
}
export function setModel(id, wantedModel, wantedEffort) {
  const { model, effort, toggle } = checkModel(id, wantedModel, wantedEffort);
  db.prepare('UPDATE conversations SET model_choice = ?, effort = ? WHERE id = ?').run(model, effort, id);
  if (toggle) startNewSession(id);
  if (toggle) keepV(id, 'system', tt('Switched to {m} — new session', { m: model === 'auto' ? 'auto' : auto.nameOf(model) || tt('default model') }), { newSession: true });
  else keepV(id, 'system', tt('Model: {m}, effort: {e} (from the next message)', { m: model === 'auto' ? tt('auto (Steward chooses per message)') : auto.nameOf(model) || tt('default'), e: effort || tt(model === 'auto' ? 'auto' : 'default') }));
  emit('model', { conversation: id, model, effort });
  if (toggle) sendUsage(id);
}
export function rename(id, title) {
  db.prepare('UPDATE conversations SET title = ? WHERE id = ?').run(clipTitle(String(title).trim()) || 'Untitled', id);
  emit('conversations', {});
}

// Delete a chat. With a main chat, `withSub` takes its subchats along; otherwise they stay as separate chats.
export async function remove(id, { withSub = false } = {}) {
  // First what still works with this chat (a work plan, #686).
  for (const fn of removeListeners) { try { await fn(id); } catch (e) { event('error', `Deleting chat ${id}: ${e.message}`); } }
  const subs = db.prepare('SELECT id FROM conversations WHERE parent = ?').all(id).map((r) => r.id);
  // Fork subchats always go along (without a main chat they are pointless); other subchats according to withSub.
  const forkSubs = new Set(fork.forkIds(id));
  for (const s of subs) if (withSub || forkSubs.has(s)) await remove(s, { withSub: true });
  if (!withSub) db.prepare('UPDATE conversations SET parent = NULL, plan_point = NULL, via_key = COALESCE(via_key, ?) WHERE parent = ?').run(keyOfChat(id), id);
  fork.stopFollow(id);
  // First let the running turn end; otherwise its finish step writes into a deleted chat (foreign key).
  const turn = active.get(id)?.turn;
  await stop(id);
  if (turn) await Promise.race([turn, new Promise((r) => setTimeout(r, TURN_END_WAIT_MS))]);
  await cli.processOf(id)?.close(PROCESS_CLOSE_MS);
  active.delete(id);
  db.transaction(() => {
    forgetTree(id); // first: it moves the forks up to the parent, which it reads from a row that deleteChatData removes
    deleteChatData(id); // drafts, queued and planned messages and other text of the user without a foreign key
    db.prepare('DELETE FROM conversations WHERE id = ?').run(id);
  })();
  forgetChat(id);
  clearConversation(id);
  closeFull(id);
  permission.clearCliOptions(id);
  forgetConversation(id);
  clearMcpChatFile(id);
  emit('conversations', {});
}
