// Unseen markers per chat and user (#88): a chat is unseen for a user when it was updated after they last had it open
// on screen. The page marks the open chat seen (POST /api/conversations/:id/seen, owner check by the role hook) and
// asks which of its chats are unseen (GET /api/chat-seen). A row with conversation '*' holds the moment tracking
// started for that user, so chats from before this feature do not all show up as unseen at once.
import { db } from './db.js';

db.exec(`CREATE TABLE IF NOT EXISTS chat_seen (
  user_id TEXT NOT NULL, conversation TEXT NOT NULL, seen INTEGER NOT NULL, PRIMARY KEY (user_id, conversation))`);

const START = '*';
const upsert = db.prepare(`INSERT INTO chat_seen (user_id, conversation, seen) VALUES (?, ?, ?)
  ON CONFLICT(user_id, conversation) DO UPDATE SET seen = MAX(seen, excluded.seen)`);

function startOf(userId, now) {
  const row = db.prepare('SELECT seen FROM chat_seen WHERE user_id = ? AND conversation = ?').get(String(userId), START);
  if (row) return row.seen;
  upsert.run(String(userId), START, now);
  return now;
}

export function markSeen(userId, conversation, now = Date.now()) {
  if (userId == null || !conversation || conversation === START) return;
  startOf(userId, now);
  upsert.run(String(userId), String(conversation), now);
}

// rows = the chats this user may see (id, updated, parent, archived), e.g. agent.list() or agent.listFor(user).
// → { unseen: [chat ids], subs: { parent id: number of unseen sub-chats } }. Archived chats never count.
export function unseenOf(userId, rows, now = Date.now()) {
  const start = startOf(userId, now);
  const seen = new Map(db.prepare('SELECT conversation, seen FROM chat_seen WHERE user_id = ?').all(String(userId)).map((r) => [r.conversation, r.seen]));
  const unseen = [];
  const subs = {};
  for (const g of rows || []) {
    if (g.archived || !(g.updated > Math.max(start, seen.get(g.id) ?? 0))) continue;
    unseen.push(g.id);
    if (g.parent) subs[g.parent] = (subs[g.parent] || 0) + 1;
  }
  return { unseen, subs };
}

// Has an admin had this chat open since `time`? Push notifications go to admin devices, so that is what makes a held
// "done" push (#85) unnecessary.
export function seenByAdminSince(conversation, time) {
  return Boolean(db.prepare(`SELECT 1 FROM chat_seen s JOIN users u ON CAST(u.id AS TEXT) = s.user_id
    WHERE s.conversation = ? AND s.seen >= ? AND u.role = 'admin'`).get(String(conversation), time));
}
