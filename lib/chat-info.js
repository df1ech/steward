// Tool chat_info (#99): a chat can look at another chat of the same user ("@chat" in the composer inserts
// [title](steward:chat/<id>)). Read-only and bounded: title, level, machine rules and the last few messages, with secrets
// masked. Access follows the rule of workplan_status: an admin's chat may read any chat, anyone else only chats of its own
// user (same chain rule as agent.ownedBy); a chat opened with an API key reads only chats of that key. A chat that may not
// be read answers like one that does not exist. The local model reads inside its allowlist only (lib/local-paths.js), so
// never another chat (#668).
import { db } from './db.js';
import { keyOfChat, ownedBy } from './agent/chats.js';
import { isLocal } from './agent/models.js';
import { levelOf, rulesOf } from './agent/rules.js';
import { mask } from './file.js';

export const MESSAGES_DEFAULT = 6;
export const MESSAGES_MAX = 20;
export const TEXT_CUT = 1200; // characters per message
export const TOTAL_CUT = 6000; // characters for the whole answer (a few kB)
const REF = /^(?:steward:chat\/)?([0-9a-f-]{36})$/i;
const NOT_FOUND = 'No such chat that you may read.';

// The user who owns the chat (walking up the parent chain, like agent.ownedBy) and whether that user is an admin.
function chatOwner(id) {
  const step = db.prepare('SELECT owner_user_id, parent FROM conversations WHERE id = ?');
  for (let cur = id, i = 0; cur && i < 50; i++) {
    const row = step.get(cur);
    if (!row) return null;
    if (row.owner_user_id != null) {
      const role = db.prepare('SELECT role FROM users WHERE id = ?').get(row.owner_user_id)?.role;
      return { user: row.owner_user_id, admin: role === 'admin' };
    }
    cur = row.parent;
  }
  return null;
}

// May the chat `caller` read `target`? A caller without a known owner reads only itself.
export function mayRead(caller, target) {
  if (!caller || !target) return false;
  if (caller === target) return true;
  if (isLocal(db.prepare('SELECT model_choice FROM conversations WHERE id = ?').get(caller)?.model_choice)) return false;
  const key = keyOfChat(caller); // whoever holds the key writes the prompt, and this tool never asks permission
  if (key) return keyOfChat(target) === key;
  const who = chatOwner(caller);
  if (!who) return false;
  return who.admin ? !!db.prepare('SELECT 1 FROM conversations WHERE id = ?').get(target) : ownedBy(target, who.user);
}

// Titles that differ only in capitals are the same, also outside a-z (lower() of SQLite knows only those), and so is an
// accent written as one character or as two.
const titleKey = (s) => String(s ?? '').normalize('NFC').toLowerCase().trim();

// A reference is an id, a steward:chat/<id> link or an exact (case-insensitive) title among the readable chats.
function resolve(caller, ref) {
  const text = String(ref ?? '').trim();
  const m = REF.exec(text);
  if (m) return mayRead(caller, m[1].toLowerCase()) ? m[1].toLowerCase() : null;
  if (!text) return null;
  const wanted = titleKey(text);
  const rows = db.prepare('SELECT id, title FROM conversations ORDER BY updated DESC').all(); // no limit: the readable one may be older than others with this title
  return rows.find((r) => titleKey(r.title) === wanted && mayRead(caller, r.id))?.id ?? null;
}

const ellipsize = (s, n) => (s.length > n ? `${s.slice(0, n)} …` : s);

// → text for the model.
export function chatInfo(caller, input = {}) {
  const id = resolve(caller, input.chat);
  if (!id) return NOT_FOUND;
  const last = Math.min(MESSAGES_MAX, Math.max(1, Number.isInteger(input.last) ? input.last : MESSAGES_DEFAULT));
  const g = db.prepare('SELECT title FROM conversations WHERE id = ?').get(id);
  const rules = Object.entries(rulesOf(id)).map(([machine, kind]) => `${machine}=${kind}`).join(', ') || 'none';
  const rows = db.prepare("SELECT role, text FROM messages WHERE conversation = ? AND role IN ('user', 'assistant') ORDER BY id DESC LIMIT ?").all(id, last).reverse();
  let out = `Chat "${mask(g.title)}" (${id})\nLevel: ${levelOf(id)}\nMachine rules: ${rules}\nLast ${rows.length} message(s):\n`;
  for (const r of rows) {
    const line = `- ${r.role}: ${ellipsize(mask(r.text).replace(/\s+/g, ' ').trim(), TEXT_CUT)}\n`;
    if (out.length + line.length > TOTAL_CUT) { out += '- … (more omitted: answer size cap)\n'; break; }
    out += line;
  }
  return out.trimEnd();
}
