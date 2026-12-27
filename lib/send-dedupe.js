// Idempotent sends: a message carries a client id; the same id for the same chat within the window gives the
// original answer instead of a second message (a retry after a lost response).
import { db } from './db.js';

const WINDOW_MS = 10 * 60 * 1000;
const ID = /^[A-Za-z0-9_-]{8,64}$/;
db.exec('CREATE TABLE IF NOT EXISTS send_receipts (conversation TEXT NOT NULL, client_id TEXT NOT NULL, result TEXT, at INTEGER NOT NULL, PRIMARY KEY (conversation, client_id))');

// At the start: a claim without an answer is from a process that died before the message was on its way; the retry must
// send it instead of being told it is a duplicate.
export const forgetUnanswered = () => db.prepare('DELETE FROM send_receipts WHERE result IS NULL').run().changes;
forgetUnanswered();

export const validId = (v) => typeof v === 'string' && ID.test(v);

// → null when this id is new (now claimed: the caller sends and then calls done()), else the stored answer.
export function claim(conversation, clientId, now = Date.now()) {
  db.prepare('DELETE FROM send_receipts WHERE at < ?').run(now - WINDOW_MS);
  const old = db.prepare('SELECT result FROM send_receipts WHERE conversation = ? AND client_id = ?').get(conversation, clientId);
  if (old) { let r = {}; try { r = JSON.parse(old.result || '{}'); } catch { /* claimed, answer not stored */ } return { ...r, duplicate: true }; }
  db.prepare('INSERT INTO send_receipts (conversation, client_id, result, at) VALUES (?, ?, NULL, ?)').run(conversation, clientId, now);
  return null;
}
export const done = (conversation, clientId, result) => { db.prepare('UPDATE send_receipts SET result = ? WHERE conversation = ? AND client_id = ?').run(JSON.stringify(result || {}), conversation, clientId); };
// The send failed: a retry with the same id must be allowed.
export const release = (conversation, clientId) => { db.prepare('DELETE FROM send_receipts WHERE conversation = ? AND client_id = ?').run(conversation, clientId); };
