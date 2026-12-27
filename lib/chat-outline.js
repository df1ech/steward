// Outline of a long chat: every message the user wrote (id, start of the text, time) with a flag whether the turn
// after it changed something (a write action, the same rule as the "What has changed" panel). The browser shows it
// as a list to jump through; the full text stays in the chat itself. Ownership: the role hook (lib/roles.js) answers
// 404 for a chat that is not the user's before this handler runs.
import { db } from './db.js';
import { required } from './auth.js';
import { onlyRead } from './target.js';
import { NO_CHANGE } from './changes.js';
import { parseOr } from './util.js';

export const OUTLINE_TEXT = 80;
export const OUTLINE_MAX = 1000; // the newest ones; a chat with more user messages is cut at the old end

const wrote = (details) => {
  const d = parseOr(details, null);
  return Boolean(d?.tool) && !NO_CHANGE.has(d.tool) && !onlyRead(d.tool, d.input || {});
};
const short = (text) => {
  const line = String(text || '').replace(/\s+/g, ' ').trim();
  return line.length > OUTLINE_TEXT ? `${line.slice(0, OUTLINE_TEXT - 1)}…` : line;
};

export function outline(id) {
  if (!db.prepare('SELECT 1 FROM conversations WHERE id = ?').get(id)) return null;
  const items = [];
  const rows = db.prepare("SELECT id, time, role, text, details FROM messages WHERE conversation = ? AND role IN ('user', 'action') ORDER BY id").iterate(id);
  for (const r of rows) {
    if (r.role === 'user') items.push({ id: r.id, text: short(r.text), time: r.time, wrote: false });
    else if (items.length && !items.at(-1).wrote && wrote(r.details)) items.at(-1).wrote = true;
  }
  return { items: items.slice(-OUTLINE_MAX), cut: items.length > OUTLINE_MAX };
}

export function routes(app) {
  app.get('/api/conversations/:id/outline', async (req, reply) => {
    if (!required(req, reply)) return undefined;
    return outline(req.params.id) ?? reply.code(404).send({ error: 'Unknown chat.' });
  });
}
