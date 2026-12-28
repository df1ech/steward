// One turn: sending a message, the queue, the CLI process of the chat and the stream it produces.
import { config } from '../config.js';
import crypto from 'node:crypto';
import { db, event } from '../db.js';
import { logger } from '../log.js';
import { tk as tt } from '../text.js';
import { keepAttachments, messageBlocks } from '../attachments.js';
import * as auto from '../auto.js';
import * as permission from '../permission.js';
import * as cli from '../cli.js';
import { active as localActive, currentModel as localCurrent, labelOf as localLabel } from '../local.js';
import { WORKDIR } from '../paths.js';
import { MINUTE } from '../time.js';
import { rename } from './chats.js';
import { toolsOff } from './ask-user.js';
import { EMERGENCY_BRAKE_LEAD_IN, EMERGENCY_BRAKE_TEXT, isInterruption, pullEmergencyBrake } from './interrupt.js';
import { localHealthy, localOptions, localSessionCheck, localWithoutImage } from './local.js';
import { MCP_SYSTEMS, mcpAutoCleanUp, mcpFile, mcpOn, mcpOnAtName } from './mcp.js';
import { keep, keepV, lastAnswer, lastMessageOf, titleOf } from './messages.js';
import { isLocal, sendModelinfo } from './models.js';
import { notify } from './notify.js';
import { instructions } from './prompts.js';
import { levelOf } from './rules.js';
import { cacheHead, call, closeFull, isClosing, onDrain, reportEndedTasks, sendStatus, sender, setStatus, state, taskRunning, turnListeners } from './state.js';
import { notHandled } from './steer.js';
import { handleStreamMessage } from './stream.js';
import { cutOff, expectLoose, keepOpen, looseMessage, onLooseFollowUp, processExited } from './loose.js';
import { mcpOffOf, switchesOf } from './switches.js';
import { sendTasks } from './tasks.js';
import { turnEnv } from './turn-env.js';
import { finishTurn } from './turn-finish.js';
import { EFFORT_NAMES } from '../../public/js/shared-values.js';
import { lowerFor, snapshot, takeNext } from '../send-guard.js';
import { withPlanBlock } from '../workplan/status.js';
import { promptUpdate } from './prompt-update.js';
import { blockReason as cliBlockReason } from '../cli-version.js';

const log = logger('turn');
const INACTIVE_MS = 15 * MINUTE; // how long the CLI process of a chat stays open after a turn (a fast next turn)
// Subchats compact within the turn at this window minus the CLI's fixed autocompact buffer of 33k (155k: around 120k).
const SUB_COMPACT_WINDOW = config.limits.subchat_compact_tokens;
const TITLE_FROM_MESSAGE_CHARS = 60;

// ---------- sending ----------

// snap: what the sender may do now, re-checked when the entry is sent after a restart (lib/send-guard.js). held = the
// snapshot of a message that was planned earlier (send later): entry.held, so its turn runs at the lowest of then and now.
const queueEntry = (id, text, attachments, by, held = null) => ({ id: crypto.randomUUID(), text, attachments, by, snap: held || snapshot(id, by), ...(held ? { held: true } : {}) });

const DROPPED_CHARS = 500;
// The emergency brake drops what was waiting: say so, with the text, so it can be sent again.
function noteDropped(id, queue) {
  if (!queue.length) return;
  const list = queue.map((e) => `• ${e.text.length > DROPPED_CHARS ? `${e.text.slice(0, DROPPED_CHARS)} …` : e.text}${e.attachments?.length ? ' 📎' : ''}`).join('\n');
  keepV(id, 'system', tt('Emergency brake: {n} waiting message(s) were not sent:\n{t}', { n: queue.length, t: list }));
}

// Send a message to a chat. While a turn runs it goes into the queue; an interruption ("stop", swearing, …) instead stops
// the running turn at once (emergency brake) and goes on as the only message.
// head: a fixed header of the message that goes to Claude as its own text block with a cache breakpoint, so that subchats
// of the same plan read it from the cache (1 h like the CLI's own; a 5 min breakpoint before a 1 h one is a 400).
/**
 * @param {string} id @param {string} text @param {object[]} [attachments]
 * @param {{ head?: string, by?: string, held?: object }} [from]
 */
export function send(id, text, attachments = [], { head, by, held } = {}) {
  const g = db.prepare('SELECT * FROM conversations WHERE id = ?').get(id);
  if (!g) throw new Error('Unknown chat.');
  if (g.parent && /"fork"\s*:/.test(g.switches || '')) throw new Error('A fork subchat is read-only; send follow-ups via the main chat.');
  text = String(text || '').trim();
  if (!text && !attachments?.length) throw new Error('Empty message.');
  const stored = keepAttachments(id, attachments); // straight to disk, even if the message goes into the queue
  // Only a message that is accepted changes anything: it answers the When-full question and sets its own header.
  closeFull(id);
  if (head && text.startsWith(head.trim())) cacheHead.set(id, head.trim()); else cacheHead.delete(id);
  const s = state(id);
  const working = s.status === 'busy' || s.status === 'waiting';
  // During a rewind the message waits: a turn now would use the session that is being replaced. While Steward stops it
  // waits in the stored queue, which the next start sends.
  if (working || s.rewinding || isClosing()) {
    if (working && isInterruption(text)) {
      noteDropped(id, s.queue); // before the stop, which empties the queue
      pullEmergencyBrake(id, s);
      const braking = queueEntry(id, text, stored, by, held);
      s.brakeQueued = braking.id;
      s.queue = [braking];
      sendStatus(id);
      startWaiting(id); // after a stop without a turn nothing else starts it
      return { inQueue: true, braked: true };
    }
    s.queue.push(queueEntry(id, text, stored, by, held));
    sendStatus(id);
    return { inQueue: true };
  }
  if (held) lowerFor(id, held);
  sender.set(id, by || null);
  run(id, text, { attachments: stored });
  return { inQueue: false };
}

// A queue restored after a restart (lib/send-queue.js): the first message starts, the rest waits behind it.
export function resumeQueue(id, entries) {
  const [first, ...rest] = entries;
  state(id).queue = rest;
  startQueued(id, first);
}

// Starts the next queued message of a chat on which nothing runs any more (after a rewind, or a question of a turn that
// the CLI started itself).
function startWaiting(id) {
  const s = state(id);
  if (isClosing() || s.turn || s.loose?.owns || s.rewinding || s.status === 'busy' || s.status === 'waiting') return;
  const next = takeNext(id, s.queue);
  if (next) startQueued(id, next); else sendStatus(id);
}

onDrain(startWaiting);

// Start the next message of the queue.
function startQueued(id, entry) {
  if (entry.held) lowerFor(id, entry.snap);
  sendStatus(id);
  sender.set(id, entry.by || null);
  run(id, entry.text, { attachments: entry.attachments || [] });
}

// Turns run without await; an error in the finishing step is logged instead of taking the process down.
function run(id, text, options) {
  const s = state(id);
  const b = turnRun(id, text, options)
    .catch((err) => {
      log.error('turn failed while finishing', { conversation: id, err });
      try { event('error', `Chat ${id}: error while finishing the turn: ${err.message}`); } catch { /* the database is gone */ }
    })
    .finally(() => { if (s.turn === b) s.turn = null; });
  s.turn = b;
  return b;
}

// ---------- one turn ----------

async function turnRun(id, text, { intern = false, attachments = [] } = {}) {
  let ctx;
  try {
    ctx = startTurn(id, text, intern, attachments);
  } catch (err) {
    await null; // run() first notes this turn as the running one; otherwise the note of the next turn, started below, is lost
    // An error before the stream began (the chat line, the content): the chat must not stay on 'busy' and the queue must drain.
    log.error('turn could not start', { conversation: id, err });
    try { event('error', `Chat ${id}: ${err.message}`); } catch { /* the database is gone */ }
    const s = state(id);
    s.p = null; s.stopped = false;
    if (!isClosing()) setStatus(id, 'error', err.message);
    const next = isClosing() ? null : takeNext(id, s.queue);
    if (next) startQueued(id, next);
    else call(turnListeners, id, { status: 'error', stopped: false, intern, subtype: null, full: null }); // the work plan hears it at once
    return;
  }
  // #240: everything after startTurn is inside the try, so an exception (choosing the model, starting the process) and a
  // refused turn (local model down, CLI version guard) still end through finishTurn: the chat does not stay busy, the
  // queue drains and the work plan hears about the end at once.
  let followUp = null;
  try {
    await chooseModel(ctx);
    if (await (ctx.local ? prepareLocal(ctx) : cliAllowed(ctx))) {
      await openProcess(ctx);
      await streamTurn(ctx);
      settle(ctx);
    }
  } catch (err) {
    await haltProcess(ctx);
    failTurn(ctx, err);
  } finally {
    followUp = finishTurn(ctx);
  }
  if (!isClosing()) followOn(id, followUp);
}

// What runs after a turn: the summary of a full context, or the next queued message.
function followOn(id, followUp) {
  if (followUp?.compact) run(id, '/compact', { intern: true });
  else if (followUp?.queued) startQueued(id, followUp.queued);
}
onLooseFollowUp(followOn);

// The stream of the turn ended well. The CLI may already be on a turn of its own, or still has one to come.
function settle(ctx) {
  const { id, s, p } = ctx;
  if (!s.loose?.owns) expectLoose(id, p);
  if (!s.loose?.owns) setStatus(id, 'done');
}

// Everything before the model is asked: the chat's line for the message, the emergency brake, the content for the CLI.
// ctx = the state of this turn that the stream handlers (lib/agent/stream.js) and the finish step (turn-finish.js) share.
function startTurn(id, text, intern, attachments) {
  const s = state(id);
  s.intern = intern;
  s.earlyStop = false;
  s.loose = null;
  const g = db.prepare('SELECT * FROM conversations WHERE id = ?').get(id);
  if (!intern && g.title === 'New chat') rename(id, (text || `📎 ${attachments.map((b) => b.name).join(', ')}`).replace(/\s+/g, ' ').slice(0, TITLE_FROM_MESSAGE_CHARS));
  const local = isLocal(g.model_choice);
  const ctx = {
    id, s, g, text, intern, attachments, local, thinks: local ? 'Local model is thinking' : 'Claude is thinking',
    perMessage: new Map(), running: 0, lastUsage: null, output: false,
    startedAt: Date.now(), mark: Date.now(), outPerMessage: new Map(), // turn footer (#139) and thinking time (#140)
    choice: { model: g.model_choice || undefined, effort: g.effort || undefined },
  };
  if (!intern && g.plan_point == null && !local) { mcpAutoCleanUp(id, text); mcpOnAtName(id, text); } // work plan subchats: workplan.js decides
  const braked = keepUserLine(ctx);
  ctx.content = buildContent(ctx, braked);
  s.subtype = null;
  setStatus(id, 'busy', intern ? 'summarising the chat (saving tokens)' : ctx.thinks);
  return ctx;
}

// The user's line in the chat. Ordinary messages get their own uuid (rewind, fork); /-commands and the internal /compact go
// without, as in the terminal. → true if this message was the interruption that pulled the emergency brake: it gets a
// lead-in for Claude only (not in the chat) and a system line.
function keepUserLine(ctx) {
  const { id, s, text, intern, attachments } = ctx;
  const slash = !attachments.length && text.startsWith('/');
  ctx.uuid = slash || intern ? undefined : crypto.randomUUID();
  const user = sender.get(id);
  if (!intern) {
    const details = slash && !user ? null : { ...(slash ? {} : { uuid: ctx.uuid }), ...(attachments.length && !slash ? { attachments } : {}), ...(user ? { user } : {}) };
    keep(id, 'user', text, details);
  }
  return !intern && !slash && releaseBrake(id, s);
}

// → true if this user message is the one that pulled the emergency brake (it gets the lead-in and the system line).
function releaseBrake(id, s) {
  if (!s.brakeLeadIn) return false;
  s.brakeLeadIn = false;
  keep(id, 'system', EMERGENCY_BRAKE_TEXT, { emergencyBrake: true });
  return true;
}

// With attachments the message goes as blocks (text, images, PDFs) instead of plain text; a cached header goes as its own block.
function buildContent(ctx, braked) {
  const { id, text, intern, attachments, local } = ctx;
  // The work plan state goes behind this turn's text (never into the system prompt: that would break the cache).
  const lead = braked ? `${EMERGENCY_BRAKE_LEAD_IN}\n\n${text}` : text;
  ctx.toClaude = intern ? lead : withPlanBlock(lead, id);
  // Not behind a slash command (it would become part of its argument); the local model gets a fresh prompt every time.
  const update = intern || local || text.startsWith('/') ? '' : promptUpdate(id, Boolean(sessionOf(id)));
  if (update) ctx.toClaude += `\n\n${update}`;
  let content = attachments.length ? messageBlocks(id, ctx.toClaude, attachments) : ctx.toClaude;
  const head = intern ? null : cacheHead.get(id);
  if (head) {
    cacheHead.delete(id);
    if (!attachments.length && !braked && !local && ctx.toClaude.startsWith(head) && ctx.toClaude.length > head.length) {
      content = [{ type: 'text', text: head, cache_control: { type: 'ephemeral', ttl: '1h' } }, { type: 'text', text: ctx.toClaude.slice(head.length).trim() }];
    }
  }
  return content;
}

// ---------- the model of this turn ----------

// With 'auto' lib/auto.js chooses per message: fixed rules, from a work plan load line, or when in doubt the estimate of a small model.
async function autoChoice(ctx) {
  const { id, g, intern, text, attachments } = ctx;
  // Another model or effort restarts the process and ends its background tasks: Auto keeps what it has while one runs.
  const now = cli.processOf(id);
  if (g.auto_model && now?.alive && !now.closing && !now.outdated && taskRunning(id)) {
    return { model: g.auto_model, effort: g.auto_effort, reason: 'a background task is running', candidate: g.auto_candidate };
  }
  // A work plan subchat: workplanChoice (load line + risk signal, set on creation or bundling) takes precedence; old subchats: the load only.
  const planSwitches = g.parent ? switchesOf(id) : {}; // also an internal turn (/compact) keeps a forced choice
  const last = planSwitches.workplanLast || null;
  // Main chats pass along which MCP servers are still off; the estimator (only when in doubt) then also chooses from them.
  const mcpOff = g.plan_point == null && !intern ? mcpOffOf(id).filter((n) => MCP_SYSTEMS[n]) : [];
  const fromPlan = Boolean(planSwitches.workplanChoice?.model) || Boolean(auto.LAST[last]);
  const k = fromPlan ? auto.lastChoice(g, last, planSwitches.workplanChoice) : await auto.choose(g, text, { attachments, intern, previous: lastAnswer(id), mcpOff });
  if (k.mcp?.length && mcpOff.length) mcpOn(id, k.mcp, `${auto.ESTIMATOR_NAME}'s estimate finds them necessary`); // before the process starts: same turn
  return k;
}

// A warning if the choice is lighter than the previous answer (model; with the same model the effort); a click pins the
// previous model. Not in work plan subchats or internal turns; old answers without a model do not count.
function announceChoice(ctx, k) {
  const { id, g, intern } = ctx;
  const previous = !intern && !g.parent ? lastMessageOf(id, 'assistant') : null;
  if (previous?.model && auto.lighter(k, previous)) {
    keep(id, 'system', `Lighter model: ${auto.label(k.model, k.effort)} (${k.reason}) — click to fix ${auto.label(previous.model, previous.effort)}`,
      { lighter: { model: previous.model, effort: previous.effort || '', now: k.model, nowEffort: k.effort || '', reason: k.reason || '' } });
  } else if (k.switched) keepV(id, 'system', tt('Auto: {m} · effort {e} ({r})', { m: auto.nameOf(k.model) || k.model, e: EFFORT_NAMES[k.effort] || k.effort, r: k.reason }));
}

async function chooseModel(ctx) {
  const { id, g, intern } = ctx;
  if (g.model_choice !== 'auto') return;
  if (!intern) setStatus(id, 'busy', 'choosing model (auto)');
  const k = await autoChoice(ctx);
  db.prepare('UPDATE conversations SET auto_model = ?, auto_effort = ?, auto_reason = ?, auto_candidate = ? WHERE id = ?').run(k.model, k.effort, k.reason, k.candidate, id);
  announceChoice(ctx, k);
  sendModelinfo(id);
  Object.assign(ctx.choice, { model: k.model, effort: k.effort });
  if (!intern) setStatus(id, 'busy', ctx.thinks);
}

// A turn that is refused before any process starts: the reason as an error line, status error (no "done" notice, no
// WERKPLAN line of an older answer); finishTurn then runs what was queued meanwhile (the same route, checks again).
function refuseTurn(ctx, text, meta = {}) {
  keep(ctx.id, 'error', text, meta);
  setStatus(ctx.id, 'error', text);
  return false;
}

// The local model first needs llama-server to run: if it does not, no CLI is started but a notification with a Start button
// appears. → false if the turn ends here. Otherwise a different model than last time means a new session, and a model
// without vision gets no images.
async function prepareLocal(ctx) {
  const { id, intern, attachments } = ctx;
  const error = await localHealthy();
  if (error) return refuseTurn(ctx, `The local model is not running — start it via ☰ → 🦙 Local model or the dot below (${error}).`, { localStart: true });
  const alias = (await localActive()) || localCurrent();
  ctx.thinks = tt('{m} is thinking', { m: localLabel(alias) });
  if (!intern) setStatus(id, 'busy', ctx.thinks);
  localSessionCheck(id, alias);
  if (localWithoutImage(id, alias, attachments)) ctx.content = messageBlocks(id, ctx.toClaude, attachments, { withoutImage: true });
  return true;
}

// Version guard (lib/cli-version.js, only with claude_cli.guard = block): refuse the turn before a process starts.
async function cliAllowed(ctx) {
  const why = await cliBlockReason();
  return why ? refuseTurn(ctx, why) : true;
}

// ---------- the CLI process ----------

const sessionOf = (id) => db.prepare('SELECT sdk_session FROM conversations WHERE id = ?').get(id)?.sdk_session || undefined;

// Hooks of a CLI process: stderr lines that mention an error, and messages outside a turn.
const cliHooks = (id, label) => ({
  event,
  stderr: (d) => { if (/error/i.test(d)) event('error', `${label}: ${String(d).slice(0, 300)}`); },
  loose: (m, p) => looseMessage(id, m, p),
  cancelled: (uuids) => notHandled(id, uuids),
  exit: (p) => processExited(id, p),
  keepOpen: () => keepOpen(id),
  cutOff: () => cutOff(id),
  // close() is only used for a restart of the process (model, effort, MCP servers, …); stopping Steward is not one.
  ending: () => !isClosing() && reportEndedTasks(id, tt('Steward restarted the Claude process for changed settings')),
});

// The options of the CLI process as a function: the retry (safety net) reads the session again, init may have set it.
// The unmodified Claude CLI runs one process per chat (lib/cli.js); every action asks for approval via the permission tool
// and its socket (lib/permission.js), ExitPlanMode too.
function cliOptions(ctx) {
  const { id, g, local, choice } = ctx;
  const cliOpt = permission.cliOptions(id, { local });
  return () => {
    if (local) return localOptions(cliOpt, { resume: sessionOf(id), inactiveMs: INACTIVE_MS, ...cliHooks(id, 'Lokaal-CLI') }, id);
    return {
      cwd: WORKDIR,
      resume: sessionOf(id),
      appendSystemPrompt: instructions(id),
      permissionMode: levelOf(id) === 'plan' ? 'plan' : 'default',
      model: choice.model,
      effort: choice.effort,
      disallowedTools: toolsOff(g), // questions only in interactive main chats
      ...cliOpt,
      mcpConfig: [mcpFile(id), cliOpt.mcpConfig], // own servers (minus what is off in this chat; a file, so secrets stay out of ps) + the permission server
      inactiveMs: INACTIVE_MS,
      // STEWARD_CONVERSATION = the chat's own id, the default for `steward restart --calm --except`.
      env: turnEnv(id, g.parent, SUB_COMPACT_WINDOW),
      ...cliHooks(id, 'Claude-CLI'),
    };
  };
}

// If the chat's process is switched (MCP/model/effort changed, or the old one is still closing), processFor waits until the
// old one is really gone. The status stays 'busy': what the user sends meanwhile goes into the queue and runs after this turn.
// Ctrl-C during the switch (s.switches) stops the turn before anything is sent.
async function startProcess(ctx, activity) {
  const { id, s } = ctx;
  const options = ctx.options();
  const old = cli.processOf(id);
  s.switches = true;
  if (old?.alive && (old.closing || old.stopped || old.key !== cli.keyOf(options)) && !s.stopped) setStatus(id, 'busy', activity);
  try { return await cli.processFor(id, options); } finally { s.switches = false; }
}

async function openProcess(ctx) {
  const { id, s } = ctx;
  ctx.options = cliOptions(ctx);
  s.stopped = Boolean(s.earlyStop); // an emergency brake before this point (choosing the model, health check): send nothing
  if (s.stopped) throw new Error('Stopped.'); // and start no process either
  ctx.p = await startProcess(ctx, 'Restarting Claude (MCP/model changed)');
  s.p = ctx.p;
  s.planFile = null;
  s.openTools = new Set(); // tool calls without a result yet (a quiet turn with one running is not stuck)
  // Per turn, but a background task that is still running on this same process stays in the panel (and can be stopped).
  s.tasks = new Map(s.proc === ctx.p ? [...(s.tasks || [])].filter(([, t]) => t.status === 'busy') : []);
  s.proc = ctx.p; // the process of the last turn
  s.taskList = new Map(); // tool_use_id → TaskCreate/TaskUpdate/TaskList still waiting for their result
  sendTasks(id);
}

// Read the stream of the turn. Safety net: if the process died with code 0 or because it was closed (restart) before the
// turn produced anything, once more with a fresh process (--resume) and the same message, which is already in the database.
// After Ctrl-C or a second time it is just the error.
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: recorded debt from before the lint gate (#469); only shrink
async function streamTurn(ctx) {
  const { id, s, intern } = ctx;
  let repeated = false;
  for (;;) {
    try {
      if (s.stopped) throw new Error('Stopped.');
      if ((s.activityV?.s ?? s.activity) !== (ctx.thinks.s ?? ctx.thinks) && !intern) setStatus(id, 'busy', ctx.thinks);
      for await (const m of ctx.p.turn(ctx.content, { uuid: ctx.uuid })) {
        if (isClosing()) throw new Error('Steward is stopping.'); // no more results are processed while shutting down
        handleStreamMessage(ctx, m);
      }
      return;
    } catch (err) {
      const { p } = ctx;
      const closed = p.closing || (!p.alive && p.code === 0);
      if (repeated || ctx.output || s.stopped || !closed || isClosing()) throw err;
      repeated = true;
      event('chat', `Chat ${id}: Claude process ${p.pid} stopped before the answer (${err.message}); again with a fresh process`);
      ctx.p = await startProcess(ctx, 'Restarting Claude (process stopped before the answer)');
      s.p = ctx.p;
    }
  }
}

// The turn failed on our side (an exception while handling a message) while the CLI is still working on it: stop that
// work before the turn is reported as ended. The status stays 'busy' meanwhile, so new messages wait in the queue.
async function haltProcess(/** @type {{ s: any, p?: cli.Process }} */ { s, p }) {
  if (isClosing() || s.stopped || !p?.alive || !p.busy) return;
  await p.interrupt().catch(() => p.stop());
}

function failTurn(ctx, err) {
  const { id, s } = ctx;
  if (isClosing()) return; // the process died with Steward: the status stays frozen in the DB and the restart reports it
  if (s.stopped) { setStatus(id, 'done'); return; }
  keep(id, 'error', `Error: ${err.message}`);
  event('error', `Chat ${id}: ${err.message}`);
  log.error('turn failed', { conversation: id, err });
  setStatus(id, 'error', err.message);
  notify('error', { title: `Error: ${titleOf(id)}`, text: err.message, conversation: id, urgent: true });
}
