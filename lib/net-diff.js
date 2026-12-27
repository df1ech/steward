// Net change between two points of a chat (#109): per file the state before point A against the state at point B
// (or now when B is open), plus the cost spent in between. Points are ids of user messages of the chat (the same ids
// as the rewind window); built on the checkpoints of lib/checkpoints.js, so only files this chat wrote appear.
import { db } from './db.js';
import { secret, containsSecret } from './file.js';
import { restorable, readPlain } from './changes.js';
import { earliest, blob, EXPIRED } from './checkpoints.js';

const MAX_FILES = 200;

function pointRow(conversation, id) {
  const r = db.prepare("SELECT id, time FROM messages WHERE id = ? AND conversation = ? AND role = 'user'").get(Number(id), conversation);
  if (!r) throw new Error('Unknown point: pick one of your messages in this chat.');
  return r;
}

const stateOf = (row) => (!row ? { known: false } : row.masked === EXPIRED ? { known: false, expired: true } : row.masked ? { known: false, masked: true } : row.absent ? { known: true, text: null } : { known: true, text: blob(row.hash) });

// The current content of a local file, or unknown when it cannot be shown (secret, outside the viewable folders, too large).
function currentState(p) {
  try {
    if (secret(p)) return { known: false, masked: true };
    const now = readPlain(restorable(p));
    if (now && containsSecret(now.text)) return { known: false, masked: true };
    return { known: true, text: now ? now.text : null };
  } catch { return { known: false }; }
}

export function netDiff(conversation, from, to = null) {
  if (!db.prepare('SELECT 1 FROM conversations WHERE id = ?').get(conversation)) throw new Error('Chat not found.');
  const a = pointRow(conversation, from);
  const b = to === null || to === undefined || to === '' ? null : pointRow(conversation, to);
  if (b && b.id <= a.id) throw new Error('The end point must come after the start point.');
  const until = b ? b.id : Number.MAX_SAFE_INTEGER;
  const later = new Map(earliest(conversation, until).map((r) => [r.path, r]));
  const rows = earliest(conversation, a.id, until);
  const files = rows.slice(0, MAX_FILES).map((r) => {
    const before = stateOf(r);
    // The state at B = the pre-image kept for the first write after B; without one the file is as it is now.
    const after = b && later.has(r.path) ? stateOf(later.get(r.path)) : currentState(r.path);
    return {
      path: r.path, machine: r.machine,
      before: before.known ? before.text : null, after: after.known ? after.text : null,
      beforeKnown: before.known, afterKnown: after.known, masked: Boolean(before.masked || after.masked), expired: Boolean(before.expired || after.expired),
      same: before.known && after.known && before.text === after.text,
    };
  });
  const end = b ? b.time : Date.now() + 1;
  const cost = db.prepare('SELECT COALESCE(SUM(amount), 0) c FROM cost_log WHERE conversation = ? AND time >= ? AND time < ?').get(conversation, a.time, end).c;
  const messages = db.prepare('SELECT COUNT(*) n FROM messages WHERE conversation = ? AND id >= ? AND id < ?').get(conversation, a.id, until).n;
  return { from: a.id, to: b ? b.id : null, files, incomplete: files.some((f) => f.expired), truncated: rows.length > MAX_FILES, cost, messages, tokens: null };
}
