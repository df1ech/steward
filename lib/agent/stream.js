// The messages the CLI streams during a turn, and the slash commands it announces. Between turns: lib/agent/loose.js.
import { db, event, setting, setSetting } from '../db.js';
import { logger } from '../log.js';
import { targetMachine, captionV } from '../target.js';
import { tk as tt } from '../text.js';
import { statusOffConversation } from '../mcp.js';
import * as fork from '../fork.js';
import { bashEditDetails } from '../bash-edit-diff.js';
import { emit } from './events.js';
import { editContext, keep, keepV, previousContent } from './messages.js';
import { capture as checkpoint, written } from '../checkpoints.js';
import { answerModel, isLocal, modelSwitch, sendModelinfo } from './models.js';
import { labelOfModel } from '../model-catalog.js';
import { setStatus, state } from './state.js';
import { saveSwitches, setSwitches, switchesOf } from './switches.js';
import { setTodos, trackTask, updateTodosFromTool } from './tasks.js';
import { keepContext, monthCost, recordRateLimit, sendUsage, tok } from './usage.js';
import { formatNumber } from '../time.js';
import { seeInit } from '../cli-version.js';
import { recordTurn } from '../usage-report.js';
import { keepShots, noteToolUse } from '../browser-tool.js';
import { seeStreamMessage } from './tool-binding.js';
import { measureSkill, noteSkillCalls } from './skill-size.js';

const log = logger('stream');
const RESULT_MAX_CHARS = 20_000;
const THINKING_MAX_CHARS = 20_000;
const TASK_LIST_TOOL = /^Task(Create|Update|List)$/;

// ---------- pieces shared by the turn and the messages between turns ----------

export const assistantText = (m) => m.message.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n\n');

export const toolResultText = (c) => (Array.isArray(c.content) ? c.content.map((x) => x.text || `[${x.type}]`).join('\n') : String(c.content ?? ''));

// A stopped turn normally still gets its (partial) answer from the CLI. A process that had to be killed sends none: what
// was already on the screen is then kept from the running text (#843).
export function keepCutAnswer(id, s, intern = false) {
  const text = s.stopped && !intern ? s.liveText : ''; // the text of an internal turn (/compact) is not an answer
  s.liveText = '';
  if (text?.trim()) keep(id, 'assistant', text, { stopped: true });
}

// The answer text of an assistant message, unless it belongs to a fork (those are in the fork subchat) or is empty.
export function keepAnswerText(id, m, hidden, extraDetails = {}) {
  const text = assistantText(m);
  const sub = Boolean(m.parent_tool_use_id);
  if (text.trim() && !sub) state(id).liveText = ''; // the whole answer is here: nothing is running text any more
  if (!text.trim() || hidden) return;
  keep(id, sub ? 'subagent' : 'assistant', text, sub ? null : { uuid: m.uuid, ...extraDetails }, sub ? null : answerModel(id, m));
}

export function keepAction(id, c, m, machine) {
  state(id).openTools?.add(c.id);
  checkpoint(id, c.name, c.input, machine, c.id); // the file is still as before the write (#108)
  noteToolUse(c); // #129: remember browser calls so their screenshots can be kept
  keepV(id, 'action', captionV(c.name, c.input, machine), { tool: c.name, input: c.input, machine, tool_use_id: c.id, sub: Boolean(m.parent_tool_use_id), formerly: previousContent(c.name, c.input), context: editContext(c.name, c.input) });
}

export function keepToolResult(id, c, content, toolUseResult) {
  state(id).openTools?.delete(c.tool_use_id);
  const shots = keepShots(id, c);
  keep(id, 'result', content.slice(0, RESULT_MAX_CHARS), { tool_use_id: c.tool_use_id, error: Boolean(c.is_error), shortened: content.length > RESULT_MAX_CHARS, ...(shots.length ? { attachments: shots } : {}), ...bashEditDetails(id, c, toolUseResult) });
}

const notificationStatus = (status) => (status === 'completed' ? 'done' : status === 'stopped' ? 'stopped' : 'error');
const taskUpdateStatus = (st) => {
  if (!st || st === 'running' || st === 'pending') return undefined;
  return st === 'completed' ? 'done' : st === 'killed' ? 'stopped' : st === 'failed' ? 'error' : st;
};

// ---------- the messages of a running turn ----------
// ctx = { id, s (state of the chat), local, thinks, intern, p (CLI process),
//         perMessage, running, lastUsage, output }, made by the turn (lib/agent/turn.js) or for a turn of the CLI's own.

// One line in the chat (and, for a work plan item, in its main chat) when another model answers than the chosen one.
export function noteModel(id, p, m) {
  if (m.type !== 'assistant' || !p?.o?.model) return;
  const found = modelSwitch(state(id), m, p.o.model);
  const row = found && db.prepare('SELECT model_choice, parent, plan_point FROM conversations WHERE id = ?').get(id);
  if (!row || isLocal(row.model_choice)) return;
  const names = { g: labelOfModel(found.got), c: labelOfModel(found.chosen) };
  keepV(id, 'system', tt('⚠ Claude Code answers with {g} instead of the chosen {c}.', names));
  if (row.parent && row.plan_point != null) keepV(row.parent, 'system', tt('⚠ Item {n}: Claude Code answers with {g} instead of the chosen {c}.', { ...names, n: row.plan_point }));
  event('model', `Chat ${id}: the CLI answers on ${found.got} instead of ${found.chosen}`, { conversation: id });
}

export function handleStreamMessage(ctx, m) {
  noteModel(ctx.id, ctx.p, m);
  seeStreamMessage(ctx.id, m); // #76: first, so a permission request for this call finds it
  try { return dispatchStreamMessage(ctx, m); } finally { if (m.type === 'assistant' || m.type === 'user') ctx.mark = Date.now(); }
}

function dispatchStreamMessage(ctx, m) {
  if (!(m.type === 'system' && m.subtype === 'init')) ctx.output = true;
  if (m.type === 'system') return onSystem(ctx, m);
  if (m.type === 'stream_event') return onStreamEvent(ctx, m);
  if (m.type === 'assistant') return onAssistant(ctx, m);
  if (m.type === 'user') return onUser(ctx, m);
  if (m.type === 'rate_limit_event') { if (!ctx.local) recordRateLimit(m.rate_limit_info); return undefined; } // the local model leaves the usage bar of the subscription alone
  if (m.type === 'result') return onResult(ctx, m);
  return undefined;
}

// Task messages between turns: a new task, or news about a known one.
export function taskMessage(id, m) {
  const s = state(id);
  s.tasks ??= new Map();
  if (m.subtype === 'task_started' || s.tasks.has(m.task_id)) SYSTEM_MESSAGES[m.subtype]?.({ id }, m);
}

const SYSTEM_MESSAGES = {
  init: onInit,
  task_started: (ctx, m) => trackTask(ctx.id, m.task_id, { caption: m.description, kind: m.task_type || (m.subagent_type ? 'agent' : ''), agent: m.subagent_type, background: m.is_backgrounded }),
  task_progress: (ctx, m) => trackTask(ctx.id, m.task_id, { caption: m.description, lastTool: m.last_tool_name, summary: m.summary, tokens: m.usage?.total_tokens, actions: m.usage?.tool_uses }),
  task_updated: (ctx, m) => trackTask(ctx.id, m.task_id, { caption: m.patch?.description, status: taskUpdateStatus(m.patch?.status), background: m.patch?.is_backgrounded, error: m.patch?.error }),
  task_notification: (ctx, m) => trackTask(ctx.id, m.task_id, { status: notificationStatus(m.status), summary: m.summary, end: Date.now(), tokens: m.usage?.total_tokens, actions: m.usage?.tool_uses }),
  compact_boundary: onCompactBoundary,
};

function onSystem(ctx, m) {
  if (/^task_/.test(m.subtype || '')) {
    try { fork.onTask(ctx.id, m); } catch (err) { event('error', `Fork subchat (${m.subtype}): ${err.message}`); log.error('fork task message failed', { conversation: ctx.id, err }); }
  }
  SYSTEM_MESSAGES[m.subtype]?.(ctx, m);
}

function onInit(ctx, m) {
  db.prepare('UPDATE conversations SET sdk_session = ?, model = ? WHERE id = ?').run(m.session_id, m.model, ctx.id);
  sendModelinfo(ctx.id); // which model is really running (also with 'default')
  keepCommands(m);
  statusOffConversation(m.mcp_servers);
  if (!ctx.local) seeInit(m); // the CLI version this turn really runs (#78)
}

function onCompactBoundary(ctx, m) {
  const { id } = ctx;
  const before = m.compact_metadata?.pre_tokens;
  db.prepare('UPDATE conversations SET context = 0 WHERE id = ?').run(id);
  if (switchesOf(id).fullFrom !== undefined) setSwitches(id, { fullFrom: null }); // a postponement no longer applies after a compact
  const sc = switchesOf(id);
  sc.compacts = (sc.compacts || 0) + 1; // counter for 'This chat is large'
  saveSwitches(id, sc);
  keepV(id, 'system', before ? tt('Chat summarised (context was {n} tokens). Claude continues with a summary.', { n: formatNumber(before) }) : tt('Chat summarised. Claude continues with a summary.'));
  sendUsage(id);
}

function onStreamEvent(ctx, m) {
  const { id, s } = ctx;
  const e = m.event;
  if (e.type === 'content_block_delta' && e.delta?.type === 'text_delta' && !m.parent_tool_use_id) {
    s.liveText = (s.liveText || '') + e.delta.text; // for a page that opens the chat halfway an answer (retrieve)
    emit('delta', { conversation: id, text: e.delta.text });
    if (s.activity !== 'writing answer') setStatus(id, 'busy', 'writing answer');
  } else if (e.type === 'content_block_start' && e.content_block?.type === 'tool_use') {
    setStatus(id, 'busy', tt('preparing action: {a}', { a: e.content_block.name }));
  } else if (e.type === 'content_block_start' && e.content_block?.type === 'thinking') {
    setStatus(id, 'busy', ctx.thinks);
  }
}

// One tool call of the model: bookkeeping (MCP use, task lists), the action line in the chat and the status.
function onToolUse(ctx, m, c, hidden) {
  const { id, s } = ctx;
  const sub = Boolean(m.parent_tool_use_id);
  const machine = targetMachine(c.name, c.input);
  const server = /^mcp__([^_].*?)__/.exec(c.name || '');
  if (server) {
    s.mcpUsed ??= new Set();
    s.mcpUsed.add(server[1]);
  }
  if (c.name === 'TodoWrite' && Array.isArray(c.input?.todos) && !sub) setTodos(id, c.input.todos);
  if (TASK_LIST_TOOL.test(c.name) && !sub) s.taskList.set(c.id, { tool: c.name, input: c.input || {} });
  if (!hidden) keepAction(id, c, m, machine);
  else checkpoint(id, c.name, c.input, machine, c.id); // a sub-agent's write is rewound with the chat too
  if (!sub && fork.isAgentTool(c.name)) {
    try { fork.onAgentCall(id, c); } catch (err) { event('error', `Creating the fork subchat: ${err.message}`); log.error('creating the fork subchat failed', { conversation: id, err }); }
  }
  setStatus(id, 'busy', captionV(c.name, c.input, machine));
}

// Tokens are counted per answer (message.id), not per content block: the CLI sends an assistant message per block
// with the same id and usage, so only the last usage per id counts.
export function countUsage(ctx, m) {
  const { id } = ctx;
  const u = m.message.usage;
  if (!u) return;
  const key = m.message.id || m.uuid;
  const added = tok(u) - (ctx.perMessage.get(key) || 0);
  ctx.running += added;
  ctx.perMessage.set(key, tok(u));
  if (!m.parent_tool_use_id && ctx.outPerMessage) ctx.outPerMessage.set(key, u.output_tokens || 0);
  if (!m.parent_tool_use_id) {
    ctx.lastUsage = u;
    const context = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
    db.prepare('UPDATE conversations SET context = ?, context_peak = MAX(context_peak, ?) WHERE id = ?').run(context, context, id);
  }
  db.prepare('UPDATE conversations SET tokens = tokens + ? WHERE id = ?').run(added, id); // added, not set: turns may overlap
  sendUsage(id);
}

function onAssistant(ctx, m) {
  const { id } = ctx;
  // The thinking is only visible in the 'Detailed' view. The text is empty if the CLI was not asked for summaries; the row
  // is then kept without text, so the chat still shows that the model thought and for how long (#167).
  const blocks = m.message.content.filter((c) => c.type === 'thinking');
  const thinking = blocks.map((c) => c.thinking || '').join('\n\n').trim();
  // durationMs: time since the previous message of the turn, which is when the model started on this one (#140).
  if (blocks.length && !m.parent_tool_use_id) keep(id, 'thinking', thinking.slice(0, THINKING_MAX_CHARS), { durationMs: Math.max(0, Date.now() - (ctx.mark ?? Date.now())) });
  const hidden = Boolean(m.parent_tool_use_id) && fork.takeSub(id, m);
  keepAnswerText(id, m, hidden);
  noteSkillCalls(ctx, m);
  for (const c of m.message.content.filter((x) => x.type === 'tool_use')) onToolUse(ctx, m, c, hidden);
  countUsage(ctx, m);
}

function onUser(ctx, m) {
  if (!Array.isArray(m.message?.content)) return;
  const { id, s } = ctx;
  measureSkill(ctx, m);
  const hidden = Boolean(m.parent_tool_use_id) && fork.takeSub(id, m);
  for (const c of m.message.content.filter((x) => x.type === 'tool_result')) {
    written(c.tool_use_id, Boolean(c.is_error)); // also a sub-agent's write (#774)
    if (hidden) continue;
    const content = toolResultText(c);
    const todoTool = s.taskList.get(c.tool_use_id);
    if (todoTool && !c.is_error) { s.taskList.delete(c.tool_use_id); updateTodosFromTool(id, todoTool, m.tool_use_result, content); }
    keepToolResult(id, c, content, m.tool_use_result);
    if (!m.parent_tool_use_id) {
      try { fork.onAgentResult(id, c, m.tool_use_result); } catch (err) { event('error', `Fork result: ${err.message}`); log.error('fork result failed', { conversation: id, err }); }
    }
  }
  setStatus(id, 'busy', ctx.thinks);
}

// The end of the turn: tokens and cost. The de-duplicated total is leading; result.usage only counts if nothing was counted
// along the way. total_cost_usd adds up over all turns of this CLI process, so only the difference with the previous turn is
// this turn's; the local model costs nothing (the CLI charges a price for the unknown model).
function onResult(ctx, m) {
  const { id, s, p } = ctx;
  const tokens = ctx.running ? 0 : tok(m.usage || {}); // only when nothing was counted along the way
  const cost = ctx.local ? 0 : Math.max(0, (m.total_cost_usd || 0) - (p.costUntil || 0));
  if (m.total_cost_usd) p.costUntil = m.total_cost_usd;
  db.prepare('UPDATE conversations SET tokens = tokens + ?, cost = cost + ? WHERE id = ?').run(tokens, cost, id);
  if (cost) {
    db.prepare('INSERT INTO cost_log (time, conversation, amount) VALUES (?, ?, ?)').run(Date.now(), id, cost);
    emit('month-cost', monthCost());
  }
  recordTurn(id, m.usage, cost); // #122 usage analytics (lib/usage-report.js)
  s.subtype = m.subtype;
  keepTurnStats(ctx, m, cost);
  if (m.subtype !== 'success' && !s.stopped && !m.interrupted) keepV(id, 'error', tt('The turn ended with: {r}', { r: `${m.subtype}${m.errors ? ` — ${m.errors.join('; ')}` : ''}` }));
  sendUsage(id);
  keepContext(id, ctx.lastUsage, m.modelUsage);
}

// #139: duration, output tokens and cost of the turn go into the details of the closing answer (additive: older versions
// and chats without it just show nothing). The answer is already in the chat, so the browser gets a 'turn-stats' event.
function keepTurnStats(ctx, m, cost) {
  const { id } = ctx;
  const row = db.prepare("SELECT id FROM messages WHERE conversation = ? AND role = 'assistant' AND time >= ? ORDER BY id DESC LIMIT 1").get(id, ctx.startedAt);
  if (!row) return;
  const outTokens = ctx.outPerMessage ? [...ctx.outPerMessage.values()].reduce((a, b) => a + b, 0) : 0;
  const stats = { durationMs: Math.round(Number.isFinite(m.duration_ms) ? m.duration_ms : Date.now() - ctx.startedAt), outTokens: outTokens || m.usage?.output_tokens || 0, cost: Math.round(cost * 1e6) / 1e6 };
  db.prepare("UPDATE messages SET details = json_set(COALESCE(details, '{}'), '$.turn', json(?)) WHERE id = ?").run(JSON.stringify(stats), row.id);
  emit('turn-stats', { conversation: id, id: row.id, turn: stats });
}

// ---------- the / menu: commands and skills of Claude Code, fetched once per service start ----------

// From slash_commands of system/init (names only); the explanation and argument known from earlier are kept.
let commandsReached = false;
function keepCommands(init) {
  if (commandsReached || !Array.isArray(init.slash_commands)) return;
  commandsReached = true;
  const old = new Map((setting('commands') || []).map((x) => [x.name, x]));
  const terminal = new Set(init.terminal_slash_commands || []);
  setSetting('commands', init.slash_commands.filter((n) => !terminal.has(n)).map((n) => old.get(n) || { name: n, explanation: '', argument: '' }));
}
export const commands = () => setting('commands') || [];
