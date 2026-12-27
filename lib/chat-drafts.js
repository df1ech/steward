// Drafts per chat and user on the server (desktop ↔ phone continuity). A draft belongs to the user who wrote it:
// nobody else reads it, not even an admin looking at the same chat.
import { required } from './auth.js';
import { db } from './db.js';

const MAX_CHARS = 100_000;
db.exec('CREATE TABLE IF NOT EXISTS chat_drafts (conversation TEXT NOT NULL, user_id INTEGER NOT NULL, text TEXT NOT NULL, updated INTEGER NOT NULL, PRIMARY KEY (conversation, user_id))');

// Times go over the wire as an age in ms, so the clock of a phone or desktop does not matter.
export function get(conversation, user, now = Date.now()) {
  const row = db.prepare('SELECT text, updated FROM chat_drafts WHERE conversation = ? AND user_id = ?').get(conversation, user);
  return row ? { ...row, age: Math.max(0, now - row.updated) } : { text: '', updated: 0, age: null };
}
// `updated` = when the text was typed. An older text than the stored one is ignored: a device that was away must not
// bring back what was changed or sent elsewhere. An empty text stays as a row, so it can win too.
export function put(conversation, user, text, updated = Date.now()) {
  text = String(text ?? '');
  if (text.length > MAX_CHARS) throw new Error('The draft is too long.');
  if (!text.trim()) text = '';
  db.prepare('INSERT INTO chat_drafts (conversation, user_id, text, updated) VALUES (?, ?, ?, ?) ON CONFLICT (conversation, user_id) DO UPDATE SET text = excluded.text, updated = excluded.updated WHERE excluded.updated >= chat_drafts.updated')
    .run(conversation, user, text, updated);
}
// Sent: the draft is empty from now on.
export const clear = (conversation, user) => put(conversation, user, '');

// The routes sit under /api/conversations/:id, so the global role hook already answers 404 for a chat that is not the user's.
export function routes(app) {
  app.get('/api/conversations/:id/draft', async (req, reply) => {
    const s = required(req, reply);
    return s ? get(req.params.id, s.user) : undefined;
  });
  app.put('/api/conversations/:id/draft', async (req, reply) => {
    const s = required(req, reply);
    if (!s) return undefined;
    const age = Number(req.body?.age);
    try { put(req.params.id, s.user, req.body?.text, Date.now() - (Number.isFinite(age) && age > 0 ? age : 0)); return { ok: true }; } catch (e) { return reply.code(400).send({ error: e.message }); }
  });
}
