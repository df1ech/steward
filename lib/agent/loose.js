// What the CLI says outside a user's turn. A turn that it starts itself (the notification of a background task, a
// steered message that came too late) is a real turn: the chat is busy, it can be stopped, its usage counts and it ends
// like any other turn (finishTurn: queue, work plan, notification). Messages of sub-agents in the background are only shown.
import { db, event } from '../db.js';
import { logger } from '../log.js';
import { tk as tt } from '../text.js';
import { targetMachine } from '../target.js';
import * as fork from '../fork.js';
import { capture as checkpoint, written } from '../checkpoints.js';
import { keep, keepV } from './messages.js';
import { isLocal } from './models.js';
import { active, isClosing, permissions, setStatus, state, taskRunning } from './state.js';
import { countUsage, handleStreamMessage, keepAction, keepAnswerText, keepToolResult, noteModel, taskMessage, toolResultText } from './stream.js';
import { endBusyTasks, finishTurn } from './turn-finish.js';
import { seeStreamMessage } from './tool-binding.js';

const log = logger('loose');

// Starting what follows such a turn (queued message, compact): set by lib/agent/turn.js (an import would be a cycle).
let follow = (_id, _followUp) => {};
export const onLooseFollowUp = (fn) => { follow = fn; };

const rowOf = (id) => db.prepare('SELECT * FROM conversations WHERE id = ?').get(id);
const asking = (id) => [...permissions.values()].some((x) => x.conversation === id);

// The same kind of context as a turn has (lib/agent/turn.js). owns: the chat's status follows this turn; false while a
// turn of the user is under way on this chat, then only the messages and the usage count.
function newTurn(id, g, p, owns) {
  const s = state(id);
  s.openTools ??= new Set();
  s.tasks ??= new Map();
  s.taskList ??= new Map();
  const local = isLocal(g.model_choice);
  return {
    id, s, g, p, loose: true, owns, handedOver: false, intern: false, local, thinks: local ? 'Local model is thinking' : 'Claude is thinking',
    perMessage: new Map(), running: 0, lastUsage: null, output: false, startedAt: Date.now(), mark: Date.now(), outPerMessage: new Map(),
  };
}

function takeOver(id, s, p) {
  s.p = p; s.proc = p; s.stopped = false;
  if (s.status !== 'waiting') setStatus(id, 'busy', tt('reacting to a background task'));
}

// opens: an answer begins. A result on its own (late, or after nothing) is only counted: it takes nothing over.
function startTurn(id, p, opens) {
  const g = rowOf(id);
  if (!g) return null;
  const s = state(id);
  const owns = opens && Boolean(p) && !p.busy && !s.switches && (!s.turn || s.p === p);
  s.loose = newTurn(id, g, p, owns);
  if (owns) takeOver(id, s, p);
  return s.loose;
}

// After a turn: a steered message that is still waiting gets its own turn; the chat stays busy for it.
export function expectLoose(id, p) {
  const s = state(id);
  const g = rowOf(id);
  if (!g || s.stopped || !p.expectLoose()) return;
  s.loose = newTurn(id, g, p, true);
  takeOver(id, s, p);
}

const opensTurn = (m) => !m.parent_tool_use_id && (m.type === 'assistant' || m.type === 'stream_event');

export function looseMessage(id, m, p) {
  const s = state(id);
  const turn = s.loose?.p === p ? s.loose : (opensTurn(m) || m.type === 'result') && rowOf(id) ? startTurn(id, p, opensTurn(m)) : null;
  if (turn) {
    // The turn ends also when handling its result fails (a database error), or the chat would stay 'busy' (#672).
    try { handleStreamMessage(turn, m); } finally { if (m.type === 'result') endTurn(id, turn, m.subtype !== 'success' && !m.interrupted); }
    return;
  }
  noteModel(id, p, m);
  betweenTurns(id, m);
}

// Sub-agents and tasks between turns: text, actions, results, tasks and usage; the status of the chat is left alone.
function betweenTurns(id, m) {
  seeStreamMessage(id, m); // #76: first, so a permission request for this call finds it
  if (m.type === 'system' && /^task_/.test(m.subtype || '')) { fork.onTask(id, m); taskMessage(id, m); }
  if (m.type === 'assistant') sideAssistant(id, m);
  else if (m.type === 'user' && Array.isArray(m.message?.content)) sideUser(id, m);
}

function sideAssistant(id, m) {
  const s = state(id);
  const hidden = Boolean(m.parent_tool_use_id) && fork.takeSub(id, m);
  keepAnswerText(id, m, hidden);
  for (const c of m.message.content.filter((x) => x.type === 'tool_use')) {
    const machine = targetMachine(c.name, c.input);
    if (hidden) checkpoint(id, c.name, c.input, machine, c.id); else keepAction(id, c, m, machine);
  }
  if (!rowOf(id)) return;
  s.side ??= { id, perMessage: new Map(), running: 0 };
  countUsage(s.side, m);
}

function sideUser(id, m) {
  const results = m.message.content.filter((x) => x.type === 'tool_result');
  for (const c of results) written(c.tool_use_id, Boolean(c.is_error)); // also a sub-agent's write (#774)
  if (m.parent_tool_use_id && fork.takeSub(id, m)) return;
  for (const c of results) keepToolResult(id, c, toolResultText(c), m.tool_use_result);
}

// The end of a turn of the CLI's own. While the user's turn still has to finish, that one does the rest.
function endTurn(id, turn, failed) {
  const { s } = turn;
  s.loose = null;
  if (!turn.owns || (s.turn && !turn.handedOver) || isClosing()) return;
  if (asking(id)) { s.p = null; return; } // a sub-agent still asks: answering it sets the chat free (approvals.js)
  try {
    setStatus(id, failed && !s.stopped ? 'error' : 'done');
    const followUp = finishTurn(turn);
    if (followUp) follow(id, followUp);
  } catch (err) {
    log.error('turn of the CLI failed while finishing', { conversation: id, err });
    event('error', `Chat ${id}: error while finishing the turn: ${err.message}`);
    setStatus(id, 'error', err.message);
  }
}

// The CLI process of a chat is gone: what ran on it has ended too (turn of its own, background tasks, sub-agents).
export function processExited(id, p) {
  const s = active.get(id);
  if (!s || isClosing() || (s.proc !== p && s.p !== p && s.loose?.p !== p)) return;
  fork.endAll(id);
  const turn = s.loose?.p === p ? s.loose : null;
  if (turn) {
    const unexpected = !s.stopped && !p.stopped && !p.closing;
    const cut = !unexpected && p.closing && !s.stopped; // closed under a turn that had not finished: that is not done
    if (unexpected) keep(id, 'error', `Claude Code stopped unexpectedly (${p.code}).`);
    if (cut && turn.owns) keepV(id, 'error', tt('The Claude process was closed before this turn was finished.'));
    endTurn(id, turn, unexpected || cut);
  }
  if (!s.turn || s.p !== p) endBusyTasks(id, s); // a running turn of the user ends its own tasks
}

// Keeps the idle clock from closing the process (lib/cli.js).
export function keepOpen(id) {
  if (state(id).status === 'waiting') return 'waiting';
  return taskRunning(id) || state(id).loose?.owns ? 'working' : false;
}
export function cutOff(id) {
  if (taskRunning(id)) keepV(id, 'system', tt('The Claude process was closed after hours without output; the background task that was still running has ended with it.'));
}
