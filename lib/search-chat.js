// GET /api/search?conversation=<id>: search inside one chat (the Ctrl+F bar). Kept apart from the cross-chat search in
// settings.js because the access rule differs: the global roleHook reads no query parameters and skips admins, so the
// ownership check has to sit here, in the route itself.
import { db } from './db.js';
import { isAdmin, UNKNOWN_CHAT } from './roles.js';
import * as agent from './agent.js';

export const IN_CHAT_MAX_HITS = 200;
const ID_FORM = /^[\w.:-]{1,80}$/;

// Returns the reply payload; `question` is the FTS expression of the caller's query (empty = nothing searchable).
export function searchInChat(req, reply, s, question) {
  const id = req.query.conversation;
  // An empty or malformed id is an error and never falls back to the broad search.
  if (typeof id !== 'string' || !ID_FORM.test(id)) return reply.code(400).send({ error: 'conversation must be a chat id.' });
  const row = db.prepare('SELECT id FROM conversations WHERE id = ?').get(id);
  // Same answer for "does not exist" and "not yours" (also for admins of a missing chat): ids cannot be guessed.
  if (!row || (!isAdmin(s) && !agent.ownedBy(id, s.user))) return reply.code(404).send({ error: UNKNOWN_CHAT });
  const offset = Math.max(0, Math.min(1e7, Math.floor(Number(req.query.offset)) || 0));
  if (!question) return { messages: [], total: 0, offset };
  try {
    const total = db.prepare('SELECT COUNT(*) n FROM messages_fts JOIN messages b ON b.id = messages_fts.rowid WHERE messages_fts MATCH ? AND b.conversation = ? AND b.role <> \'thinking\'').get(question, id).n;
    const messages = db.prepare(`SELECT b.id, b.role, b.time FROM messages_fts JOIN messages b ON b.id = messages_fts.rowid
      WHERE messages_fts MATCH ? AND b.conversation = ? AND b.role <> 'thinking' ORDER BY messages_fts.rowid ASC LIMIT ? OFFSET ?`).all(question, id, IN_CHAT_MAX_HITS, offset);
    return { messages, total, offset };
  } catch (e) { return reply.code(400).send({ error: `Search query not understood: ${e.message}` }); }
}
