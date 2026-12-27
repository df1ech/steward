// Fork and rewind tree of a chat (#110). The fork itself copies messages under a new chat id and keeps no link to its
// origin, so the origin (parent chat + message) and every rewind are recorded here. Chats forked before this table
// existed have no origin and show as separate roots.
import { db } from './db.js';

const MAX_NODES = 200;
const CLIP = 160;

db.exec(`
CREATE TABLE IF NOT EXISTS fork_origin (child TEXT PRIMARY KEY, parent TEXT NOT NULL, message INTEGER, time INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS fork_origin_parent ON fork_origin (parent);
CREATE TABLE IF NOT EXISTS fork_rewinds (id INTEGER PRIMARY KEY, conversation TEXT NOT NULL, message INTEGER, removed INTEGER NOT NULL, text TEXT, time INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS fork_rewinds_conv ON fork_rewinds (conversation);
`);

const flatLabel = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, CLIP);

export function noteFork(child, parent, message = null) {
  try { db.prepare('INSERT OR REPLACE INTO fork_origin (child, parent, message, time) VALUES (?, ?, ?, ?)').run(child, parent, message ? Number(message) : null, Date.now()); } catch { /* the tree is a view, never block a fork */ }
}
export function noteRewind(conversation, message, removed, text) {
  try { db.prepare('INSERT INTO fork_rewinds (conversation, message, removed, text, time) VALUES (?, ?, ?, ?, ?)').run(conversation, Number(message), removed, flatLabel(text), Date.now()); } catch { /* idem */ }
}

// The highest ancestor that still exists and may be seen: a deleted or hidden origin must not empty the whole tree.
function rootOf(id, visible) {
  const up = db.prepare('SELECT parent FROM fork_origin WHERE child = ?');
  const exists = db.prepare('SELECT 1 FROM conversations WHERE id = ?');
  const seen = new Set();
  let cur = id;
  for (let p = up.get(cur); p && !seen.has(cur); p = up.get(cur)) {
    if (!exists.get(p.parent) || !visible(p.parent)) break;
    seen.add(cur);
    cur = p.parent;
  }
  return cur;
}

// A chat is being deleted: its forks move up to the chat it came from (the tree stays in one piece) and what was stored
// about it, including the text of its rewinds, goes.
export function forgetTree(id) {
  const own = db.prepare('SELECT parent FROM fork_origin WHERE child = ?').get(id);
  if (own) db.prepare('UPDATE fork_origin SET parent = ?, message = NULL WHERE parent = ?').run(own.parent, id);
  else db.prepare('DELETE FROM fork_origin WHERE parent = ?').run(id);
  db.prepare('DELETE FROM fork_origin WHERE child = ?').run(id);
  db.prepare('DELETE FROM fork_rewinds WHERE conversation = ?').run(id);
}

// The tree around chat `id`. visible(chatId) = may this user see that chat (admins: always true). A chat the user may not
// see is left out together with everything below it, so a tree never reveals somebody else's titles or prompts.
/** @param {string} id @param {(id: string) => boolean} [visible] */
export function tree(id, visible = (_id) => true) {
  if (!db.prepare('SELECT 1 FROM conversations WHERE id = ?').get(id)) throw new Error('Chat not found.');
  const root = rootOf(id, visible);
  const conv = db.prepare('SELECT id, title, created, cost FROM conversations WHERE id = ?');
  const first = db.prepare("SELECT text FROM messages WHERE conversation = ? AND role = 'user' ORDER BY id LIMIT 1");
  const at = db.prepare('SELECT text, role FROM messages WHERE id = ?');
  const kids = db.prepare('SELECT child, message, time FROM fork_origin WHERE parent = ? ORDER BY time');
  const rewinds = db.prepare('SELECT message, removed, text, time FROM fork_rewinds WHERE conversation = ? ORDER BY time');
  const nodes = [];
  const queue = [{ chat: root, parent: null, message: null, time: null }];
  const seen = new Set();
  while (queue.length && nodes.length < MAX_NODES) {
    const q = queue.shift();
    if (seen.has(q.chat)) continue;
    seen.add(q.chat);
    const c = conv.get(q.chat);
    if (!c || !visible(q.chat)) continue;
    nodes.push({
      id: c.id, title: c.title, parent: q.parent, atMessage: q.message, atText: q.message ? flatLabel(at.get(q.message)?.text) : null,
      firstPrompt: flatLabel(first.get(c.id)?.text), cost: c.cost || 0, created: c.created, current: c.id === id, rewinds: rewinds.all(c.id),
    });
    for (const k of kids.all(c.id)) queue.push({ chat: k.child, parent: c.id, message: k.message, time: k.time });
  }
  return { root, nodes, truncated: queue.length > 0 };
}
