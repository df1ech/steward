// The message queue of a chat survives a restart: every change of the queue is stored, and at startup the stored
// messages are re-checked (lib/send-guard.js) and started again through the normal turn path.
import { db, event } from './db.js';
import { logger } from './log.js';
import * as guard from './send-guard.js';
import { onQueue, sendStatus, state } from './agent/state.js';
import { resumeQueue } from './agent/turn.js';

const log = logger('send-queue');
db.exec(`CREATE TABLE IF NOT EXISTS sendq_items (
  id TEXT PRIMARY KEY, conversation TEXT NOT NULL, pos INTEGER NOT NULL, entry TEXT NOT NULL
); CREATE INDEX IF NOT EXISTS sendq_by_chat ON sendq_items (conversation)`);

onQueue((id, queue) => save(id, queue));
const saved = new Map(); // chat id → ids as last stored, so an unchanged queue costs no write

// Called with every status update of a chat (the queue changes together with it).
export function save(id, queue) {
  const ids = queue.map((e) => e.id).join(',');
  if ((saved.get(id) ?? '') === ids) return;
  saved.set(id, ids);
  db.transaction(() => {
    db.prepare('DELETE FROM sendq_items WHERE conversation = ?').run(id);
    const add = db.prepare('INSERT INTO sendq_items (id, conversation, pos, entry) VALUES (?, ?, ?, ?)');
    queue.forEach((e, i) => { add.run(e.id, id, i, JSON.stringify(e)); });
  })();
}

const parse = (text) => { try { return JSON.parse(text); } catch { return null; /* damaged row: dropped */ } };

// At startup: put the stored queues back. Entries that fail the re-check are dropped with a line in the chat.
export function restore() {
  const chats = db.prepare('SELECT DISTINCT conversation FROM sendq_items').pluck().all();
  for (const id of chats) {
    // The rows stay until the queue is back: save() replaces them when the queue changes, so a failure here loses nothing.
    const rows = db.prepare('SELECT id, entry FROM sendq_items WHERE conversation = ? ORDER BY pos').all(id);
    const keep = [];
    for (const e of rows.map((r) => parse(r.entry))) {
      if (!e?.text && !e?.attachments?.length) continue;
      const res = guard.check(id, e.snap);
      if (!res.ok) { guard.refuse(id, res.reason); event('chat', `Chat ${id}: queued message dropped after restart (${res.reason})`); continue; }
      keep.push({ ...e, held: true }); // checked again, and the chat lowered to its level, when its turn starts
    }
    if (!keep.length) { db.prepare('DELETE FROM sendq_items WHERE conversation = ?').run(id); continue; }
    saved.set(id, rows.map((r) => r.id).join(',')); // or an emptied queue would look unchanged and be sent again
    try {
      const s = state(id);
      if (s.status === 'busy' || s.status === 'waiting') { s.queue = [...keep, ...s.queue]; sendStatus(id); } // a turn is already running: it picks them up
      else resumeQueue(id, keep);
      log.info('queue restored', { conversation: id, messages: keep.length });
    } catch (err) {
      log.error('restoring the queue failed', { conversation: id, err });
      try { guard.refuse(id, err.message); } catch { /* the chat is gone */ }
    }
  }
}
