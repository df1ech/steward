// The end of a turn: what is announced, what is warned about and what runs next.
import { config } from '../config.js';
import fs from 'node:fs';
import { db, event } from '../db.js';
import { tk as tt } from '../text.js';
import { PLANS_DIR } from '../paths.js';
import { emit } from './events.js';
import { keep, keepV, lastMessageOf, titleOf } from './messages.js';
import { notify, notifyHA } from './notify.js';
import { seenByAdminSince } from '../chat-seen.js';
import { keepCutAnswer } from './stream.js';
import { call, isClosing, markFull, turnListeners } from './state.js';
import { mcpAutoCount } from './mcp.js';
import { atFullOf, fullSelfOf, saveSwitches, switchesOf } from './switches.js';
import { sendTasks } from './tasks.js';
import { fullThreshold } from './usage.js';
import { formatNumber } from '../time.js';
import { takeNext } from '../send-guard.js';
import { isSilent } from '../planning-extras.js';
import { mask } from '../mask.js';
import { setWithForks as setArchiveWithForks } from '../archive.js';

const TOKENS_WARNING = config.limits.turn_tokens_warning || Infinity; // above this many consumed tokens in one chat a soft "consider a handoff" notice appears once
const LARGE_AFTER_COMPACTS = 3; // … and after this many compactions
const NOTIFICATION_TEXT_CHARS = 200;

// Push titles are plain strings: the phone shows them as they are, there is no browser to translate a { s, w } key.
export const fullTitle = (asking, chat) => `${asking ? 'Context full' : 'Handoff suggestion'}: ${chat}`;
export const doneTitle = (planning, chat) => `${planning ? 'Scheduled task done' : 'Done'}: ${chat}`;

// WERKPLAN-START starts the plan only if the last user message is an explicit command (fixed regex, not left to Claude).
// "run" only in a command form (run it / run the plan / run now): a bare \brun\b would also match "the last run failed".
// "start" and "begin" as a verb: not the noun behind an article or a preposition, and not part of a name (start.sh, cold-start).
const START_ASSIGNMENT = /\b(?:voer\b[^.?!\n]{0,40}\buit|run\s+(?:it|this|the\s+plan|now)(?!\s+(?:through|past|by|against)\b))\b|(?<![\w./-])(?<!\b(?:de|het|een|the|an?|this|that|its?|each|every|elke|iedere|deze|dit|dat|at|from|since|before|after|until|aan|in|van|vanaf|sinds|voor|na|bij|tot)\s+(?:(?:early|late|new|whole|entire|first|last|nieuwe|vroege|late|hele|eerste|laatste)\s+)?)(?:start|begin)(?![\w-]|\.\w)/i;
// "go" only as the first word (after ok/ja/…) or as "my go": elsewhere it is mostly something else ("go.mod", "go tests").
// And not as the verb of another sentence: "go back to …", "go through the plan", "go check the logs".
const GO_ASSIGNMENT = /^(?:(?:ok[eé]?|oké|ja|yes|prima|goed)[\s,!.]+)?go(?![\w-]|\.\w)(?!\s+(?:back|through|over|to|into|in|up|down|deeper|further|via|by|past|from|away|easy|naar|terug|door|and\s+(?:check|look|see|read|find)|check|look|see|read|find|fetch|get)\b)|\b(?:my|mijn)\s+go(?![\w-]|\.\w)/i;
// A question or a negation is never a command, in Dutch or in English.
const QUESTION_START = /^(kan|kun|kunnen|mag|moet|zou|wil|hoe|wat|waarom|can|could|would|should|may|how|what|why)\b/i;
const NEGATION = /\b(niet|not|don['’]?t|never|tomorrow|morgen)\b|\bnog\s+geen\b|\bgeen\s+(?:start|go|uitvoering)\b|\bpas\s+(?:als|wanneer|nadat|na|later|volgende)\b|\bonly\s+(?:after|when|if)\b/i;
export function isStartAssignment(text) {
  const t = String(text || '').trim();
  if (!t || t.length > 400 || /\?\s*$/.test(t)) return false;
  if (QUESTION_START.test(t) || NEGATION.test(t)) return false;
  return START_ASSIGNMENT.test(t) || GO_ASSIGNMENT.test(t);
}

let workplanStarter = null; // set by workplan.js: opens the plan in a new chat and starts it, the same way as the button
export const onWorkplanStart = (fn) => { workplanStarter = fn; };

const largeNotification = (tokens, compacts) => tokens > TOKENS_WARNING || (compacts || 0) >= LARGE_AFTER_COMPACTS;

// After a stop or crash the Claude process is gone: whatever was still running is ended with it.
export function endBusyTasks(id, s) {
  let changed = false;
  for (const task of s.tasks?.values() || []) if (task.status === 'busy') { task.status = 'ended'; task.end = Date.now(); changed = true; }
  if (changed) sendTasks(id);
}

// Release what the turn held: the process, the MCP use, the stop flags and the tasks that ended with the process.
// p is missing when the turn never got a process (refused, or an error before it started, #240): then no MCP use is
// counted and the tasks of the chat's process are left alone. → { wasStopped, brakeStop }
function releaseTurn(ctx) {
  const { id, s, intern, g, p } = ctx;
  s.p = null;
  if (p && !intern && !g.parent && !ctx.loose) {
    try { mcpAutoCount(id, s.mcpUsed || new Set()); } catch (e) { event('error', `Chat ${id}: mcpAutoCount: ${e.message}`); }
  }
  s.mcpUsed = new Set();
  // The MCP servers changed during the turn: the next turn starts with the new config. Not while a turn of the CLI's own
  // runs on this process: its end comes through here too (#671).
  if (p?.outdated && !s.loose?.owns) p.close();
  const wasStopped = s.stopped;
  const brakeStop = wasStopped && s.brakeStop; // after an emergency brake the system line comes at the next turn
  s.brakeStop = false;
  if (wasStopped && !brakeStop) {
    try { keepV(id, 'system', tt('Stopped with Ctrl-C.')); } catch (e) { event('error', `Chat ${id}: ${e.message}`); }
  }
  s.stopped = false;
  // A soft stop leaves the process, and with it its background commands, running: only a process that is gone (or on its
  // way out after Ctrl-C) takes them with it.
  if (p && (!p.alive || p.stopped)) endBusyTasks(id, s);
  else if (p && wasStopped && [...(s.tasks?.values() || [])].some((t) => t.status === 'busy')) {
    keepV(id, 'system', tt('A background task is still running; stop it with ✕ under Tasks.'));
  }
  emit('conversations', {});
  return { wasStopped, brakeStop };
}

// Claude mentions the plan file on its own line "WERKPLAN: name", which produces a start button; "WERKPLAN-START: name"
// after an explicit command from the user starts the plan itself. Also without the work plan switch (an existing plan
// that was loaded), except in work plan subchats; the file must exist.
// Line pattern: ^[^\S\n\r\u2028\u2029]* instead of ^\s* (see withoutLine in lib/text.js).
export const PLAN_LINE = /^[^\S\n\r\u2028\u2029]*(?:WORKPLAN|WERKPLAN)(-START)?:\s*([\w.-]+)\s*$/m;
function announceWorkplan(ctx, after) {
  const { id } = ctx;
  const answer = lastMessageOf(id, 'assistant');
  // Only an answer of this turn: after a failed turn or /compact the newest one is an older answer, already announced.
  const m = answer && !(answer.time < ctx.startedAt) ? answer.text.match(PLAN_LINE) : null;
  if (!m || !fs.existsSync(`${PLANS_DIR}/${m[2]}.md`)) return;
  const [, startNow, name] = m;
  const asked = lastMessageOf(id, 'user');
  let started = null, error = '';
  if (startNow && !after?.plan_name && workplanStarter && asked && asked.id < answer.id && isStartAssignment(asked.text)) {
    try { started = workplanStarter(id, name); } catch (e) { error = e.message; event('error', `Chat ${id}: work plan ${name} not started: ${e.message}`); }
  }
  // An ignored WERKPLAN-START is never silent (#222): the line says why and carries the start button.
  const ignored = startNow && !started && !error ? (after?.plan_name ? 'this chat already belongs to a work plan.' : !workplanStarter ? 'starting from a chat is not available now.' : 'your last message is not an explicit order to start (for example "start it" or "voer uit").') : '';
  if (ignored) keepV(id, 'system', tt('WERKPLAN-START for "{w}" was not carried out: {r} Start it with the button.', { w: name, r: tt(ignored) }), { workplan: name });
  else if (started) keepV(id, 'system', tt('▶ Work plan "{w}" opened in a new chat after your order; it starts as soon as you choose the access there (🔐).', { w: name }), { chat: started, accessQuestion: true });
  else keepV(id, 'system', error ? tt('Work plan "{w}" is ready in {p}/{w}.md. Automatic start failed: {f}', { w: name, f: error, p: PLANS_DIR }) : tt('Work plan "{w}" is ready in {p}/{w}.md.', { w: name, p: PLANS_DIR }), { workplan: name });
}

// A soft warning when many tokens have been used, once per chat (flag in the switches); no automatic action.
function warnWhenLarge(ctx, after) {
  const { id } = ctx;
  const sw = switchesOf(id);
  if (sw.tokensReported) return;
  sw.tokensReported = true;
  saveSwitches(id, sw);
  const million = (after.tokens / 1e6).toFixed(1).replace('.', ',');
  keep(id, 'system', `This chat is large (${million} M). New chat with handover?`, { handoffNotification: true, large: true, tokensM: +(after.tokens / 1e6).toFixed(1), translate: { s: 'This chat is big ({m} M). New chat with a handoff?', w: { m: million } } });
}

// The context is above the threshold. Depending on the chat's choice: nothing, a notice with buttons, or a compact.
// → 'ask' (the user decides, stop here), 'compact' (summarise first) or null (carry on).
function handleFullContext(ctx, after, threshold) {
  const { id, s } = ctx;
  const numbers = { n: formatNumber(after.context), d: formatNumber(threshold) };
  const mode = atFullOf(id);
  if (mode === 'nothing') {
    if (fullSelfOf(id)) keepV(id, 'system', tt('The context is {n} tokens (threshold {d}): 🌙 Decide myself when full is on in the main chat. The point has finished, so no compact: the work plan judges the point and continues.', numbers));
    return null;
  }
  if (mode === 'handoff' || mode === 'question') {
    const asking = mode === 'question';
    if (asking && s.queue.length) return null; // asked after the queued messages; asked now it would stay open beside them
    keepV(id, 'system', tt(asking ? 'The context is {n} tokens (threshold {d}): choose what should happen.' : 'The context is {n} tokens (threshold {d}): make a handoff to a fresh chat.', numbers), asking ? { handoffNotification: true, fullChoice: true, context: after.context } : { handoffNotification: true });
    if (asking) markFull(id, after.context);
    notify('done', { title: fullTitle(asking, titleOf(id)), text: asking ? 'The context is full; choose handoff, compact or nothing.' : 'The context is full; make a handoff.', conversation: id });
    return asking ? 'ask' : null;
  }
  keepV(id, 'system', tt('The context is {n} tokens (threshold {d}): the chat is being summarised automatically.', numbers));
  return 'compact';
}

// Completely done (no queue, no summary any more): a notification with the beginning of the last answer.
function notifyDone({ id, intern, startedAt }, after) {
  const since = intern ? 0 : startedAt;
  // After an internal turn (/compact) the answer that counts is the one before it; otherwise only this turn's own.
  const answer = lastMessageOf(id, 'assistant');
  const last = answer && answer.time >= since ? answer.text : '';
  const at = Date.now();
  const stillOpen = () => !seenByAdminSince(id, at); // held while someone looks (#85): dropped once they have seen it
  // feat-11 (#118): a scheduled task that found nothing answers [[silent]]: archive the chat, wake nobody.
  if (after?.planning && isSilent(last)) {
    setArchiveWithForks(id, true);
    emit('conversations', {});
    event('planning', `Scheduled task chat ${id}: nothing to report, archived quietly`, { conversation: id });
    return;
  }
  const shown = mask(last); // before the markdown marks go: without its underscores a token is no longer recognised
  notify('done', { title: doneTitle(!!after?.planning, titleOf(id)), text: shown.replace(/[`*#>_]/g, '').replace(/\s+/g, ' ').slice(0, NOTIFICATION_TEXT_CHARS), conversation: id, stillOpen });
  if (after?.planning) notifyHA(titleOf(id).replace(/^⏰\s*/, ''), shown.replace(/[`*#>]/g, '').trim());
}

// The CLI already works on a turn of its own (lib/agent/loose.js): that one reports the end, for both.
function handedToOwnTurn({ s, loose }) {
  if (!s.loose?.owns || loose) return false;
  s.p = s.loose.p;
  s.loose.handedOver = true;
  return true;
}

// Everything that happens when a turn ends, however it ended. → what runs next: { compact: true }, { queued: entry } or null.
export function finishTurn(ctx) {
  keepCutAnswer(ctx.id, ctx.s, ctx.intern); // no running answer stays behind
  const { id, s, intern } = ctx;
  const { wasStopped, brakeStop } = releaseTurn(ctx);
  if (handedToOwnTurn(ctx) || isClosing()) return null; // Steward is stopping: no result, no notification, no next message (the queue is saved and resumes at the next start)
  const after = db.prepare('SELECT * FROM conversations WHERE id = ?').get(id);
  const finished = !intern && !wasStopped && s.status !== 'error';
  if (finished && (switchesOf(id).workplan || !after?.plan_name)) announceWorkplan(ctx, after);
  if (finished && after && !after.planning && largeNotification(after.tokens, switchesOf(id).compacts)) warnWhenLarge(ctx, after);
  const threshold = fullThreshold(id);
  // The listeners (work plan) always hear about the end of the turn, even if a compact follows; `full` = 'question' if the
  // When-full question was asked (then the chain waits for the user's choice).
  const readyReport = (full = null) => call(turnListeners, id, { status: s.status, stopped: wasStopped, intern, subtype: s.subtype, full });
  const braking = s.brakeLeadIn && s.queue.length > 0; // the message that pulled the emergency brake waits only for the interrupted turn, not for a compact
  const contextAction = finished && !braking && after && after.context > threshold ? handleFullContext(ctx, after, threshold) : null;
  if (contextAction === 'ask') { readyReport('question'); return null; }
  if (contextAction === 'compact') {
    if (!s.queue.length) readyReport('compact'); // before the compact, otherwise the work plan never hears that the item is done
    return { compact: true };
  }
  const next = takeNext(id, s.queue);
  if (!next || brakeStop) readyReport();
  if (next) return { queued: next };
  if (!wasStopped && s.status === 'done') notifyDone(ctx, after);
  return null;
}

