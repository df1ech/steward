// Scheduled tasks proposed by Claude from a chat (#117): the steward MCP tool schedule_task lands here, the checked
// proposal is stored as pending and shown as a card in the chat (details.taskProposal). Only when an admin confirms the
// card does it become a scheduled task (lib/planning.js); Claude itself can never create or start one.
import crypto from 'node:crypto';
import { db, event } from './db.js';
import { required as sessionRequired } from './auth.js';
import { adminOnly } from './roles.js';
import * as planning from './planning.js';
import { msToZoned } from './planning-extras.js';
import { TIME_ZONE } from './time.js';
import { registerInfoOp } from './agent/approvals.js';
import { reportInConversation } from './agent/messages.js';

const PENDING_PER_CHAT = 5; // a confused model must not flood a chat with cards

db.exec(`CREATE TABLE IF NOT EXISTS task_proposals (
  id TEXT PRIMARY KEY, conversation TEXT NOT NULL, data TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'pending',
  planning TEXT, created INTEGER NOT NULL, decided INTEGER, decided_by INTEGER)`);

// The fields a proposal may carry; anything else Claude sends is dropped. Confirmed proposals are saved active: the user
// confirms exactly what the card shows.
const PICK = ['name', 'assignment', 'kind', 'at', 'time', 'days', 'hours', 'level', 'model', 'effort', 'notify_only', 'quiet'];
const pick = (input) => Object.fromEntries(PICK.filter((k) => input?.[k] !== undefined).map((k) => [k, input[k]]));

// The MCP call from Claude. → text for Claude (it never learns more than whether the card was shown).
export function propose(conversation, input) {
  const raw = { level: 'read', ...pick(input) };
  let checked;
  try { checked = planning.validate(raw); } catch (e) { return `Not proposed: ${e.message} Fix the fields and call schedule_task again.`; }
  const open = db.prepare("SELECT COUNT(*) AS n FROM task_proposals WHERE conversation = ? AND state = 'pending'").get(conversation).n;
  if (open >= PENDING_PER_CHAT) return `Not proposed: this chat already has ${PENDING_PER_CHAT} unanswered proposals.`;
  const id = crypto.randomUUID();
  // Store the posted fields (not the checked row): accept() checks them again, at that moment and with the then-current rules.
  db.prepare('INSERT INTO task_proposals (id, conversation, data, created) VALUES (?, ?, ?, ?)').run(id, conversation, JSON.stringify(raw), Date.now());
  reportInConversation(conversation, `Proposed scheduled task: ${checked.name}`, { taskProposal: id });
  event('planning', `Scheduled task '${checked.name}' proposed in chat ${conversation}`, { conversation });
  return 'The proposal is shown to the user as a card in this chat. It is saved only if the user confirms it; do not try to create it another way.';
}
registerInfoOp('schedule_task', propose);

export function get(id) {
  const r = db.prepare('SELECT * FROM task_proposals WHERE id = ?').get(String(id));
  if (!r) return null;
  const data = JSON.parse(r.data);
  let checked = null, error = null;
  // at_local: the wall clock of the site's time zone, which the card shows as it stands (#858).
  try { checked = planning.validate(data); checked.days = JSON.parse(checked.days); checked.at_local = checked.at ? msToZoned(checked.at, TIME_ZONE) : ''; } catch (e) { error = e.message; }
  return { id: r.id, conversation: r.conversation, state: r.state, planning: r.planning, data, checked, error };
}

export function decide(id, accept, by) {
  const p = get(id);
  if (!p) throw new Error('Unknown proposal.');
  if (p.state !== 'pending') throw new Error('This proposal has already been answered.');
  let planningId = null;
  if (accept) planningId = planning.make(p.data); // checks again; an Error (e.g. moment passed) leaves it pending
  const res = db.prepare("UPDATE task_proposals SET state = ?, planning = ?, decided = ?, decided_by = ? WHERE id = ? AND state = 'pending'")
    .run(accept ? 'accepted' : 'rejected', planningId, Date.now(), by ?? null, p.id);
  if (!res.changes) throw new Error('This proposal has already been answered.');
  return { state: accept ? 'accepted' : 'rejected', planning: planningId };
}

export function routes(app, required = sessionRequired) {
  const admin = adminOnly(required);
  app.get('/api/task-proposals/:id', async (req, reply) => {
    if (!admin(req, reply)) return reply;
    const p = get(req.params.id);
    return p || reply.code(404).send({ error: 'Unknown proposal.' });
  });
  const answer = (accept) => async (req, reply) => {
    const s = admin(req, reply); if (!s) return reply;
    try { return decide(req.params.id, accept, s.user); } catch (e) { return reply.code(400).send({ error: e.message }); }
  };
  app.post('/api/task-proposals/:id/accept', answer(true));
  app.post('/api/task-proposals/:id/reject', answer(false));
}
