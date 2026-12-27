// Steering a running turn (#90) and stopping one background task (#91), on top of the CLI's own protocol (lib/cli.js):
// a queued message goes in at the next tool boundary of the SAME turn (priority 'next') instead of waiting for the next turn.
// Both only change what the chat's own, already authorised process does; the level and machine rules decide as always.
import crypto from 'node:crypto';
import * as cli from '../cli.js';
import { db, event } from '../db.js';
import { messageBlocks } from '../attachments.js';
import { tk as tt } from '../text.js';
import { keep, keepV } from './messages.js';
import { sendStatus, sender, state } from './state.js';
import { trackTask } from './tasks.js';

const SHOWN_CHARS = 500;

// Why this chat cannot be steered right now, or null. Steering needs a live turn that is working (not waiting for an
// answer, not an internal /compact) on a process that exists.
export function cannotSteer(s) {
  if (!s.p?.alive || !s.p.busy) return 'Claude is not working on a turn right now: the message goes out as the next turn.';
  if (s.status !== 'busy') return 'Claude is waiting for an answer, not working: the message goes out as the next turn.';
  if (s.intern || s.stopped || s.brakeStop) return 'This turn cannot take a message now.';
  return null;
}

// Moves one queued message into the running turn. → { steered: true }
export function steerQueued(id, qid, { by = null } = {}) {
  const s = state(id);
  const entry = s.queue.find((w) => w.id === qid);
  if (!entry) throw new Error('This message is no longer in the queue.');
  const why = cannotSteer(s);
  if (why) throw new Error(why);
  const uuid = crypto.randomUUID();
  const content = entry.attachments?.length ? messageBlocks(id, entry.text, entry.attachments) : entry.text;
  s.queue = s.queue.filter((w) => w !== entry); // out of the queue first: a failing write puts it back below
  try { s.p.steer(content, uuid); } catch (err) { s.queue.unshift(entry); sendStatus(id); throw err; }
  const user = by || entry.by || sender.get(id) || null;
  keep(id, 'user', entry.text, { uuid, adjusted: true, ...(entry.attachments?.length ? { attachments: entry.attachments } : {}), ...(user ? { user } : {}) });
  event('chat', `Chat ${id}: queued message steered into the running turn${user ? ` (${user})` : ''}`);
  sendStatus(id);
  return { steered: true };
}

// A text from outside the chat's own composer (the main chat steering one of its work plan sub-chats, #12) goes into the
// running turn the same way as a queued message. Without a working turn it is refused (status 409) and nothing is
// queued: the main chat then decides itself what to do. It is an ordinary user message, so every action still asks.
export function steerText(id, text, { by = null } = {}) {
  const body = String(text ?? '').trim();
  if (!body) throw Object.assign(new Error('A steer needs a text.'), { status: 400 });
  const s = state(id);
  const why = cannotSteer(s);
  if (why) throw Object.assign(new Error(why), { status: 409 });
  const uuid = crypto.randomUUID();
  s.p.steer(body, uuid);
  keep(id, 'user', body, { uuid, adjusted: true, ...(by ? { user: by } : {}) });
  event('chat', `Chat ${id}: steered into the running turn${by ? ` (${by})` : ''}`);
  sendStatus(id);
  return { steered: true };
}

// A stop took these messages out of the CLI's queue: say so, otherwise it looks as if Claude has read them.
export function notHandled(id, uuids) {
  const find = db.prepare("SELECT text FROM messages WHERE conversation = ? AND role = 'user' AND json_extract(details, '$.uuid') = ?");
  for (const uuid of uuids) {
    const text = find.get(id, uuid)?.text;
    if (text) keepV(id, 'system', tt('Not handled because of the stop: {t}', { t: text.length > SHOWN_CHARS ? `${text.slice(0, SHOWN_CHARS)} …` : text }));
  }
}

// ✕ per running task: asks the CLI to stop that one background command or helper agent; the turn carries on.
export async function stopTask(id, taskId, { by = null } = {}) {
  const s = state(id);
  const task = s.tasks?.get(taskId);
  if (task?.status !== 'busy') throw new Error('This task is not running (anymore).');
  const p = s.p ?? cli.processOf(id); // after the turn the process stays, and so can its background tasks
  if (!p?.alive) throw new Error('There is no running Claude process for this chat.');
  await p.stopTask(taskId);
  if (s.tasks?.get(taskId)?.status === 'busy') trackTask(id, taskId, { status: 'stopped', end: Date.now() }); // the CLI's own task_updated usually came already
  keepV(id, 'system', tt('Task stopped: {t}', { t: String(task.caption || taskId).slice(0, 80) }), { taskStopped: taskId, ...(by ? { user: by } : {}) });
  event('chat', `Chat ${id}: task ${taskId} stopped${by ? ` by ${by}` : ''}`);
  return { stopped: true };
}
