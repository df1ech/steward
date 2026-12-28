// Send later: a message for an existing chat that is sent at a chosen time or when the session limit resets.
// It goes through agent.send(), the same path as a typed message, so the permission level and rules apply; before it
// is sent the sender, role and rules are checked again and the lowest level of planning and sending time is used, from
// the moment its own turn starts (a turn that is still running keeps the level of the chat).
import crypto from 'node:crypto';
import { required } from './auth.js';
import { config } from './config.js';
import { db, event } from './db.js';
import { logger } from './log.js';
import { denies } from './roles.js';
import { isOpen } from './agent/rules.js';
import { send } from './agent/turn.js';
import { isClosing } from './agent/state.js';
import { notify } from './agent/notify.js';
import { limitReset, sessionLimit } from './limit.js';
import { ONCE_MAX_AHEAD_MS } from './planning-extras.js';
import { LOCAL } from './agent/models.js';
import { keepV } from './agent/messages.js';
import { tk } from './text.js';
import { LOCALE, formatLocal } from './time.js';
import * as guard from './send-guard.js';

const log = logger('send-later');
const TICK_MS = 15_000;
const RESET_MARGIN_MS = 60_000; // after the reset moment, so the new window has really started
const MAX_PENDING = 20;
const MAX_CHARS = 100_000;
const KEEP_MS = config.retention.send_later_days * 24 * 3600_000; // a finished row, without its text

db.exec(`CREATE TABLE IF NOT EXISTS sendlater_items (
  id TEXT PRIMARY KEY, conversation TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL,
  weekly INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL, error TEXT, snap TEXT NOT NULL, created INTEGER NOT NULL
); CREATE INDEX IF NOT EXISTS sendlater_by_chat ON sendlater_items (conversation, status)`);

// A message that is not waiting any more keeps no text.
db.prepare("UPDATE sendlater_items SET text = '' WHERE status != 'pending' AND text != ''").run();

const view = (r) => ({ id: r.id, text: r.text, at: r.at, kind: r.kind, status: r.status, error: r.error });

export const pending = (conversation) => db.prepare("SELECT * FROM sendlater_items WHERE conversation = ? AND status = 'pending' ORDER BY at").all(conversation).map(view);

// when = { at: ms } or { reset: true, weekly?: bool }. by = web user name.
export function schedule(conversation, by, text, when, now = Date.now()) {
  text = String(text || '').trim();
  const chat = db.prepare('SELECT parent, switches FROM conversations WHERE id = ?').get(conversation);
  if (!chat) throw new Error('Unknown chat.');
  if (chat.parent && /"fork"\s*:/.test(chat.switches || '')) throw new Error('A fork subchat is read-only; send follow-ups via the main chat.');
  if (!text) throw new Error('Empty message.');
  if (text.length > MAX_CHARS) throw new Error('The message is too long.');
  if (db.prepare("SELECT COUNT(*) FROM sendlater_items WHERE conversation = ? AND status = 'pending'").pluck().get(conversation) >= MAX_PENDING) throw new Error('Too many scheduled messages in this chat.');
  let at, kind = 'time', weekly = 0;
  if (when?.reset) {
    weekly = when.weekly ? 1 : 0;
    const r = limitReset({ weekly: !!weekly, now });
    if (!r) throw new Error('The moment the limit resets is not known yet.');
    at = r + RESET_MARGIN_MS; kind = 'reset';
  } else {
    at = Number(when?.at);
    if (!Number.isSafeInteger(at) || at <= now) throw new Error('Choose a time in the future.');
    if (at > now + ONCE_MAX_AHEAD_MS) throw new Error('At most one year ahead.');
  }
  const id = crypto.randomUUID();
  db.prepare('INSERT INTO sendlater_items (id, conversation, text, at, kind, weekly, status, snap, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, conversation, text, at, kind, weekly, 'pending', JSON.stringify(guard.snapshot(conversation, by)), now);
  return { id, at, kind };
}

export function cancel(conversation, id) {
  return db.prepare("UPDATE sendlater_items SET status = 'cancelled', text = '' WHERE id = ? AND conversation = ? AND status = 'pending'").run(id, conversation).changes > 0;
}

function sayWaits(conversation, reset) {
  const t = formatLocal(reset, LOCALE, { weekday: 'short', hour: '2-digit', minute: '2-digit' });
  try {
    keepV(conversation, 'system', tk('⏳ The scheduled message waits: the usage limit is full. It is sent after the reset ({t}).', { t }));
  } catch (err) { log.warn('waiting line not written', { conversation, err }); }
}

// A message that did not go out: in the list it is gone, so the chat, the history and the phone say so.
function failed(r, reason) {
  db.prepare("UPDATE sendlater_items SET status = 'failed', error = ?, text = '' WHERE id = ?").run(reason, r.id);
  try { guard.refuse(r.conversation, reason); } catch { /* the chat is gone */ }
  event('chat', `Chat ${r.conversation}: scheduled message not sent (${reason})`);
  notify('error', { title: 'Steward', text: `A scheduled message was not sent: ${reason}`, conversation: r.conversation });
}

const usesModel = (conversation) => {
  const c = db.prepare('SELECT model, model_choice FROM conversations WHERE id = ?').get(conversation);
  return !!c && c.model !== LOCAL && c.model_choice !== LOCAL;
};

// A full usage limit moves the message to after the reset → true.
function waitsForLimit(r, now) {
  const hold = usesModel(r.conversation) ? sessionLimit(now) : null;
  if (hold?.kind !== 'stop' || hold.reset <= now) return false;
  db.prepare('UPDATE sendlater_items SET at = ? WHERE id = ?').run(hold.reset + RESET_MARGIN_MS, r.id);
  // "At the reset" moving on to the other window (the week is full) is news too.
  if (r.kind === 'time' || hold.window !== (r.weekly ? 'seven_day' : 'five_hour')) sayWaits(r.conversation, hold.reset);
  return true;
}

// One pass: send what is due. While the usage limit is full a message moves to after the reset (#689): the CLI would only
// answer with its limit notice. For a chosen time the chat says so.
export function tick(now = Date.now(), sender = send) {
  if (isClosing()) return; // nothing may start that the stop would cut off
  db.prepare("DELETE FROM sendlater_items WHERE status != 'pending' AND at < ?").run(now - KEEP_MS);
  for (const r of db.prepare("SELECT * FROM sendlater_items WHERE status = 'pending' AND at <= ? ORDER BY at").all(now)) {
    if (waitsForLimit(r, now)) continue;
    let snap = null;
    try { snap = JSON.parse(r.snap); } catch { /* damaged snapshot: refused below */ }
    const res = snap ? guard.check(r.conversation, snap) : { ok: false, reason: 'the scheduled message is damaged' };
    if (!res.ok) {
      failed(r, res.reason);
      continue;
    }
    // Marked sent before sending: a crash in between must never send the message twice.
    db.prepare("UPDATE sendlater_items SET status = 'sent', text = '' WHERE id = ?").run(r.id);
    try {
      sender(r.conversation, r.text, [], { by: snap.by, held: snap });
    } catch (err) {
      log.warn('scheduled message failed', { conversation: r.conversation, err });
      failed(r, err.message);
    }
  }
}

let timer = null;
export function start() {
  if (timer) return;
  timer = setInterval(() => { try { tick(); } catch (err) { log.error('tick failed', { err }); } }, TICK_MS);
  timer.unref();
}

// Under /api/conversations/:id: the global role hook answers 404 for a chat that is not the user's.
export function routes(app) {
  const gate = (fn, { schedules = false } = {}) => async (req, reply) => {
    const s = required(req, reply);
    if (!s) return undefined;
    // Same barrier as sending, but only for scheduling: listing and cancelling stay with the owner, also after an
    // admin put the chat on Everything free (otherwise a user could not cancel their own scheduled message).
    const why = schedules ? denies(s, 'POST', '/api/conversations/:id/later', null, isOpen, req.params) : null;
    if (why) return reply.code(403).send({ error: why });
    try { return await fn(req, s, reply); } catch (e) { return reply.code(400).send({ error: e.message }); }
  };
  app.get('/api/conversations/:id/later', gate((req) => ({ items: pending(req.params.id) })));
  app.post('/api/conversations/:id/later', gate((req, s) => schedule(req.params.id, s.name, req.body?.text, req.body?.reset ? { reset: true, weekly: req.body.weekly === true } : { at: req.body?.at }), { schedules: true }));
  app.delete('/api/conversations/:id/later/:lid', gate((req, _s, reply) => (cancel(req.params.id, req.params.lid) ? { ok: true } : reply.code(404).send({ error: 'No such scheduled message.' }))));
}
