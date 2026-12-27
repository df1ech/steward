// Single-turn requests next to the chat: side question and handoff.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { db, event } from '../db.js';
import { tk as tt } from '../text.js';
import { mask } from '../file.js';
import * as permission from '../permission.js';
import * as cli from '../cli.js';
import { WORKDIR, HANDOFF_DIR } from '../paths.js';
import { fileStamp } from '../time.js';
import { toolsOff } from './ask-user.js';
import { emit } from './events.js';
import { localOptions } from './local.js';
import { mcpFile, newSwitches } from './mcp.js';
import { clipTitle, keepV } from './messages.js';
import { isLocal, modelFor } from './models.js';
import { profilePromptOf } from './profile-prompt.js';
import { instructions } from './prompts.js';
import { levelOf } from './rules.js';
import { noteChat } from './rule-seal.js';
import { fullChoiceCreated, isBusy } from './state.js';
import { assistantText } from './stream.js';
import { monthCost, recordRateLimit } from './usage.js';
import { recordAside } from '../usage-report.js';

const SIDE_QUESTION_MAX_CHARS = 4000;
const BUSY_ERROR = 'Claude is still working: wait until done or stop first (Ctrl-C).';

// Side question and handoff = one single turn via the CLI on a copy of the session (--fork-session, nothing saved),
// effort low; the permission server refuses every action. A chat on the local model stays local.
// Two turns, not one: a model that reaches for a tool anyway gets the refusal as its tool result and then still answers
// in text; with a single turn that refused call used up the turn and the answer came back empty.
const LOOSE_MAX_TURNS = 2;
const STDERR_KEEP = 600;
function looseTurn(g, stderr) {
  const local = isLocal(g.model_choice), cliOpt = permission.cliOptions(null, { deny: true, local });
  const session = { resume: g.sdk_session || undefined, forkSession: Boolean(g.sdk_session), persistSession: false, maxTurns: LOOSE_MAX_TURNS, stderr };
  if (local) return localOptions(cliOpt, session, g.id);
  return {
    cwd: WORKDIR, ...session,
    appendSystemPrompt: instructions(g.id), model: modelFor(g), effort: 'low',
    disallowedTools: [...new Set(['AskUserQuestion', ...toolsOff(g)])], ...cliOpt, mcpConfig: [mcpFile(g.id), cliOpt.mcpConfig], // the same tools as the chat, so the cache counts
  };
}

// Why a loose turn ended without text, from what the CLI told us: the result message (subtype, error), tool calls the model
// tried, and the CLI's stderr. Never empty, so the user sees a cause instead of a bare "(no answer)".
export function emptyReason({ result = null, toolCalls = [], stderr = '' } = {}) {
  const parts = [];
  if (result?.subtype && result.subtype !== 'success') parts.push(result.subtype);
  else if (result?.is_error) parts.push('error result');
  const detail = [result?.result, ...(Array.isArray(result?.errors) ? result.errors : [])].filter((x) => typeof x === 'string' && x.trim());
  if (detail.length) parts.push(detail.join('; ').replace(/\s+/g, ' ').slice(0, 300));
  if (toolCalls.length) parts.push(`the model tried to call ${[...new Set(toolCalls)].join(', ')} instead of answering (refused)`);
  const err = String(stderr).replace(/\s+/g, ' ').trim();
  if (err) parts.push(`stderr: ${err.slice(-STDERR_KEEP)}`);
  if (!result && !parts.length) parts.push('the Claude process ended without a result');
  return parts.length ? parts.join(' | ') : 'the model returned an empty answer';
}

// Runs one loose turn (also used by lib/answer-check.js). `onText(text)` gets the text so far. Resolves to { text, reason }: `reason` is set when there is no text.
export async function runLoose(prompt, g, { onText = null, streaming = false } = {}) {
  const turn = { text: '', stderr: '', result: null, toolCalls: [] };
  const options = looseTurn(g, (t) => { turn.stderr = (turn.stderr + t).slice(-2 * STDERR_KEEP); });
  for await (const m of cli.once(prompt, options)) {
    if (collect(turn, m, streaming) && turn.text) onText?.(turn.text);
  }
  // The local model costs nothing (the CLI charges a price for an unknown model).
  if (!isLocal(g.model_choice) && recordAside(g.id, turn.result, modelFor(g))) emit('month-cost', monthCost());
  if (!turn.text.trim() && turn.result?.subtype === 'success' && typeof turn.result.result === 'string' && turn.result.result.trim()) {
    turn.text = turn.result.result;
    onText?.(turn.text);
  }
  return { text: turn.text, reason: turn.text.trim() ? '' : emptyReason(turn) };
}

// Folds one CLI message into the turn; true when the text changed.
function collect(turn, m, streaming) {
  if (m.type === 'result') { turn.result = m; return false; }
  if (m.type === 'rate_limit_event') { recordRateLimit(m.rate_limit_info); return false; }
  if (m.type === 'stream_event') {
    const d = m.event.type === 'content_block_delta' && !m.parent_tool_use_id ? m.event.delta : null;
    if (!streaming || d?.type !== 'text_delta') return false;
    turn.text += d.text;
    return true;
  }
  if (m.type !== 'assistant' || m.parent_tool_use_id) return false;
  for (const b of m.message?.content || []) if (b?.type === 'tool_use') turn.toolCalls.push(String(b.name));
  const t = assistantText(m);
  if (!t.trim() || turn.text.includes(t.trim())) return false;
  turn.text = turn.text ? `${turn.text}\n\n${t}` : t;
  return true;
}

// Streams the answer to a side question; `onText` is called with every streamed piece. Resolves to { text, reason }.
async function streamSideAnswer(question, g, onText) {
  const prompt = `${question}\n\n(This is a side question from the user (/aside), separate from the task. Answer briefly and only from what you already know from this chat; take no actions. Your answer does not go into the chat.)`;
  return runLoose(prompt, g, { onText, streaming: true });
}

// A side question costs a process of its own: one per chat, a few in total, and its text goes to the browser at most
// every SIDE_UPDATE_MS (every update carries the whole answer so far).
const SIDE_PER_CHAT_BUSY = 'A side question is still being answered in this chat.';
const SIDE_MAX = 3;
const SIDE_UPDATE_MS = 150;
const sideRunning = new Set();

function throttled(send) {
  let last = 0, timer = null, text = '';
  const push = () => { clearTimeout(timer); timer = null; last = Date.now(); send(text); };
  return {
    text: () => text,
    add(t) { text = t; const wait = SIDE_UPDATE_MS - (Date.now() - last); if (wait <= 0) push(); else timer ||= setTimeout(push, wait); },
    stop() { clearTimeout(timer); timer = null; },
  };
}

// A short question next to the chat (/aside): Claude sees the whole chat (a copy of the session), but the answer does not
// enter the chat and Claude takes no actions. Same system prompt and tools as the chat, so that the cache counts.
export function sideQuestion(id, question) {
  const g = db.prepare('SELECT * FROM conversations WHERE id = ?').get(id);
  if (!g) throw new Error('Unknown chat.');
  question = String(question || '').trim().slice(0, SIDE_QUESTION_MAX_CHARS);
  if (!question) throw new Error('Empty side question.');
  if (sideRunning.has(id)) throw new Error(SIDE_PER_CHAT_BUSY);
  if (sideRunning.size >= SIDE_MAX) throw new Error('Too many side questions are being answered; try again in a moment.');
  sideRunning.add(id);
  const sideId = crypto.randomUUID();
  const sendUpdate = (x) => emit('side-question', { conversation: id, id: sideId, question, ...x });
  sendUpdate({ text: '', ready: false });
  const update = throttled((text) => sendUpdate({ text, ready: false }));
  (async () => {
    try {
      const { text, reason } = await streamSideAnswer(question, g, update.add);
      update.stop();
      if (reason) event('error', `Side question without an answer: ${reason}`);
      sendUpdate(reason ? { text: '', error: `No answer: ${reason}`, ready: true } : { text, ready: true });
    } catch (err) { update.stop(); sendUpdate({ text: update.text(), error: err.message, ready: true }); }
    finally { sideRunning.delete(id); }
  })();
  return { id: sideId };
}

// Handoff: instead of summarising, Claude itself writes down what the next session needs (goal, state, decisions, open items,
// files). That goes to a file and to a NEW, empty chat; you read it and send it (loading then costs only that note instead
// of the whole chat). The old chat stays unchanged. Without a session (nothing said yet) it is not possible.
const HANDOFF_QUESTION = `Now write a HANDOFF for a new session that has to take over this chat without seeing the history. Take no actions and use no tools: only write the note, in the language of this chat, compact (preferably under 400 words), in Markdown with exactly these headings:
## Goal
## State of affairs (what is done, what is proven)
## Decisions and agreements (also what the user explicitly does/does not want)
## Open items and next step
## Important files, machines and commands (paths, names; NO passwords or keys)
Include only what the next session really needs; make nothing up.`;
// Ask Claude for the handoff note (one turn, no actions). The text is masked for secrets.
async function askHandoff(g) {
  const { text, reason } = await runLoose(HANDOFF_QUESTION, g);
  return { text: mask(text.trim()), reason };
}

export async function handoff(id) {
  const g = db.prepare('SELECT * FROM conversations WHERE id = ?').get(id);
  if (!g) throw new Error('Unknown chat.');
  if (isBusy(id)) throw new Error(BUSY_ERROR);
  if (!g.sdk_session) throw new Error('This chat has no content to hand over yet.');
  const { text, reason } = await askHandoff(g);
  if (!text) { event('error', `Handoff without text: ${reason}`); throw new Error(`Claude returned no handoff (${reason}); try again.`); }
  const now = Date.now();
  const file = path.join(HANDOFF_DIR, `${fileStamp(now)}-${id.slice(0, 8)}.md`);
  fs.mkdirSync(HANDOFF_DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, `# Handoff from "${g.title}"

${text}
`, { mode: 0o600 });
  const profile = profilePromptOf(id) || null; // also makes sure the column exists
  const title = clipTitle(`⇢ ${g.title}`);
  const newId = crypto.randomUUID();
  db.prepare('INSERT INTO conversations (id, title, sdk_session, created, updated, level, model_choice, effort, parent, switches, profile_prompt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(newId, title, null, now, now, levelOf(id) === 'all' ? 'ask' : levelOf(id), 'auto', '', id, newSwitches(), profile); // a parent without plan_point = a handoff child
  noteChat(newId);
  // The handoff chat starts on auto with the default effort and the MCP servers off, like a new chat.
  keepV(newId, 'system', tt('Handoff from "{t}", saved in {b}. Read it, adjust what is needed and send it: this chat then starts with only this note as context. The original chat stays unchanged.', { t: g.title, b: file }));
  event('chat', `Handoff from ${id} to ${newId} (${file})`);
  emit('conversations', {});
  fullChoiceCreated(id, 'handoff');
  return { id: newId, text: `This is a handoff from an earlier chat ("${g.title}", stored in ${file}). Read it, say in one or two sentences what you understand of the state and what the next step is, and then wait for my approval.

${text}` };
}
