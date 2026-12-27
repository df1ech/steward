// Chat tags: short free labels per chat, so the sidebar list can be filtered on a topic. A table of its own (the
// conversations schema stays as it is); the rows go with their chat through the foreign key (ON DELETE CASCADE).
// Who may see or change the tags of a chat is decided before the handler runs: the role hook answers 404 for a chat
// that is not the user's (lib/roles.js chatsOf: /api/conversations/:id/...); the list only returns the user's own chats.
import { db } from './db.js';
import { isAdmin } from './roles.js';
import { ownedBy } from './agent/chats.js';
import { required } from './auth.js';

export const MAX_TAGS = 8;
export const MAX_TAG_LENGTH = 24;
// Letters and digits of any script, with - _ . inside: readable as a chip and never markup or a path.
const TAG = /^[\p{L}\p{N}][\p{L}\p{N}_.-]*$/u;

db.exec(`CREATE TABLE IF NOT EXISTS chat_tags (
  conversation TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  tag TEXT NOT NULL,
  PRIMARY KEY (conversation, tag));
CREATE INDEX IF NOT EXISTS chat_tags_tag ON chat_tags(tag);`);

// Input from the browser → a clean list (lower case, unique, in the given order) or an Error with an English key.
export function normalizeTags(input) {
  if (!Array.isArray(input)) throw new Error('Tags must be a list.');
  const out = [];
  for (const raw of input) {
    if (typeof raw !== 'string') throw new Error('Invalid tag.');
    const tag = raw.normalize('NFKC').trim().toLowerCase();
    if (!tag) continue;
    if (tag.length > MAX_TAG_LENGTH || !TAG.test(tag)) throw new Error('Invalid tag.');
    if (!out.includes(tag)) out.push(tag);
  }
  if (out.length > MAX_TAGS) throw new Error('Too many tags.');
  return out;
}

export function tagsOf(id) {
  return db.prepare('SELECT tag FROM chat_tags WHERE conversation = ? ORDER BY rowid').all(id).map((r) => r.tag);
}

// Replaces all tags of a chat at once (the picker sends the whole list), so there is no half-changed state.
export function setTags(id, input) {
  const tags = normalizeTags(input);
  if (!db.prepare('SELECT 1 FROM conversations WHERE id = ?').get(id)) throw new Error('Unknown chat.');
  const del = db.prepare('DELETE FROM chat_tags WHERE conversation = ?');
  const ins = db.prepare('INSERT INTO chat_tags (conversation, tag) VALUES (?, ?)');
  db.transaction(() => { del.run(id); for (const tag of tags) ins.run(id, tag); })();
  return tags;
}

// { chat id: [tags] } for the chats the user may see: an admin all, a user the own chats and their sub-chats.
export function tagMap(user = null) {
  const map = Object.create(null); // keys are chat ids from the database; no prototype to collide with
  const seen = new Map();
  for (const { conversation, tag } of db.prepare('SELECT conversation, tag FROM chat_tags ORDER BY conversation, rowid').all()) {
    if (user !== null) {
      if (!seen.has(conversation)) seen.set(conversation, ownedBy(conversation, user));
      if (!seen.get(conversation)) continue;
    }
    if (!map[conversation]) map[conversation] = [];
    map[conversation].push(tag);
  }
  return map;
}

export function routes(app) {
  app.get('/api/chat-tags', async (req, reply) => {
    const s = required(req, reply);
    if (!s) return undefined;
    return { tags: tagMap(isAdmin(s) ? null : s.user) };
  });
  app.put('/api/conversations/:id/tags', async (req, reply) => {
    const s = required(req, reply);
    if (!s) return undefined;
    try { return { tags: setTags(req.params.id, req.body?.tags) }; } catch (e) {
      return reply.code(e.message === 'Unknown chat.' ? 404 : 400).send({ error: e.message });
    }
  });
}
