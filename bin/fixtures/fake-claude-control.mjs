#!/usr/bin/env node
// A stand-in for the Claude CLI that speaks the parts of the stream-json protocol that turn control needs, as observed on
// CLI 2.1.355: command_lifecycle frames, control_request interrupt / stop_task with their control_response, and a message
// with priority 'next' that is taken into the running turn. Behaviour per message text:
//   HANG   → starts a background task 'task1' and keeps the turn open until interrupted, task stopped or steered
//   SLOW   → answers after FAKE_SLOW_MS (default 1500)
//   BROKEN → sends an assistant message that Steward cannot handle and keeps working until interrupted
//   LOOSE  → answers, and afterwards runs a turn of its own (tool call, FAKE_LOOSE_MS later the result), as after a task
//   BG     → starts background task 'bg1' and ends the turn; FAKE_BG_MS later the task is done and a turn of its own
//            answers with a RESULT line. BGSTAY → that turn never comes and the task keeps running; AGENTBG → a sub-agent
//            that is still running is started as well; BGFAIL / BGDONE → the turn ends with that RESULT line
//   STEERLATE → answers after 600 ms; a steered message is then not taken in but gets a turn of its own afterwards
//   UNI    → answers with a raw U+2028 and U+2029 inside the text
//   SUB <dir> → starts a sub-agent that writes <dir>/sub.txt and edits <dir>/sub.ipynb, then answers
//   NOTHING → ends the turn without an answer
//   SKILL <name> <chars> → loads a skill of that length as on 2.1.357: a call, a short result and the text as a message of its own;
//     0 = the text is still in the context, -1 = the call is refused
//   BEHIND → the CLI is in a turn of its own when the message comes in: the message waits behind it
//   HANG KEEPSTEER → like HANG, but a steered message is not taken in: it waits for a turn of its own
//   HANG TASKDONE → like HANG, and the notification of a finished task waits for a turn of its own
// What waits starts right after the running turn, also after an interrupt, unless that says cancel_queued (as on 2.1.357).
// When stdin closes while 'bg1' runs the process lives on (as measured on 2.1.357); SIGINT ends both.
//   PLAN <name> → answers with a WORKPLAN line
//   other  → answers at once
// FAKE_INTERRUPT_DELAY=<ms>: the interrupted turn ends that long after the control_response, as with the real CLI.
// Env: FAKE_OLD_INTERRUPT=1 does not know cancel_queued (still_queued lists what waits); =2 gives no list at all.
// FAKE_NO_CONTROL=1 ignores control requests (an old CLI), FAKE_LOG=<file> appends every stdin frame as a line.
import fs from 'node:fs';
import readline from 'node:readline';

const out = (m) => process.stdout.write(`${JSON.stringify(m)}\n`);
const MODEL_MS = 500; // the first action of the next turn takes the model a moment: longer than a busy machine needs for SIGINT (#921)
const LATE_TEXT = 'the late steer is handled';
const life = (state, uuid, more = {}) => uuid && out({ type: 'command_lifecycle', command_uuid: uuid, state, ...more });
if (process.env.FAKE_ARGS) fs.appendFileSync(process.env.FAKE_ARGS, `${JSON.stringify(process.argv.slice(2))}\n`); // the options the app started this process with
let started = false, pending = null, taskOpen = false, own = null, late = [], lateTimer = null, keepSteer = false, bgOpen = false;
let ending = null; // while the result of an interrupted turn of the CLI's own is still to come: what came in meanwhile
let queued = []; // what waits for a turn of its own: { uuid?, text }; no uuid = the notification of a finished task

function finish(text, subtype = 'success') {
  if (!pending) return;
  const { uuid } = pending;
  pending = null;
  if (subtype === 'success') {
    out({ type: 'assistant', uuid: `a-${Date.now()}`, message: { id: 'm1', model: 'fake', content: [{ type: 'text', text }] } });
    out({ type: 'result', subtype, result: text });
  } else out({ type: 'result', subtype, is_error: true, errors: ['interrupted'] });
  life(subtype === 'success' ? 'completed' : 'cancelled', uuid);
}

function say(content, parent = null) {
  out({ type: 'assistant', uuid: `s-${Date.now()}`, parent_tool_use_id: parent, message: { id: `m-${Date.now()}`, model: 'fake', content } });
}

process.on('SIGINT', () => {
  finish('', 'error_during_execution');
  if (bgOpen) out({ type: 'system', subtype: 'task_notification', task_id: 'bg1', status: 'stopped', summary: 'long build' });
  process.exit(0);
});

// The turn of the CLI's own for everything that waits.
function runQueued() {
  const now = queued;
  queued = [];
  if (!now.length) return;
  for (const w of now) life('started', w.uuid);
  ownTurn(now[0].text, now[0].after ?? 500, () => { for (const w of now) life('completed', w.uuid); });
}

const OLD_INTERRUPT = process.env.FAKE_OLD_INTERRUPT;
function interrupt(request, reply) {
  if (late.length) { queued.push(...late.slice(1).map((uuid) => ({ uuid, text: LATE_TEXT }))); late = []; }
  clearTimeout(lateTimer);
  const uuids = queued.map((w) => w.uuid).filter(Boolean);
  if (request.cancel_queued === true && !OLD_INTERRUPT) {
    queued = [];
    for (const u of uuids) life('cancelled', u);
    reply({ still_queued: [], cancelled: uuids });
  } else reply(OLD_INTERRUPT === '2' ? {} : { still_queued: uuids });
  const end = () => { finish('', 'error_during_execution'); setTimeout(runQueued, MODEL_MS); };
  const delay = Number(process.env.FAKE_INTERRUPT_DELAY || 0);
  if (own) {
    clearTimeout(own); own = null;
    // Like the real CLI: a message that comes in meanwhile starts only after this result.
    ending = [];
    const stopped = () => {
      out({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['interrupted'] });
      setTimeout(runQueued, MODEL_MS);
      const held = ending;
      ending = null;
      for (const run of held) run();
    };
    if (!delay) stopped(); else setTimeout(stopped, delay);
    return;
  }
  if (!delay) end(); else setTimeout(end, delay);
}

function control(msg) {
  if (process.env.FAKE_NO_CONTROL) return;
  const reply = (response) => out({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response } });
  const sub = msg.request?.subtype;
  if (sub === 'interrupt') { interrupt(msg.request, reply); return; }
  if (sub === 'stop_task' && taskOpen && msg.request.task_id === 'task1') {
    taskOpen = false;
    reply({});
    out({ type: 'system', subtype: 'task_updated', task_id: 'task1', patch: { status: 'killed' } });
    out({ type: 'system', subtype: 'task_notification', task_id: 'task1', status: 'stopped', summary: 'sleep' });
    return;
  }
  out({ type: 'control_response', response: { subtype: 'error', request_id: msg.request_id, error: `unknown task ${msg.request?.task_id}` } });
}

let skillCalls = 0;
function loadSkill(name, chars) {
  const id = `skill${++skillCalls}`;
  const user = (block, more = {}) => out({ type: 'user', message: { role: 'user', content: [block] }, parent_tool_use_id: null, ...more });
  say([{ type: 'tool_use', id, name: 'Skill', input: { skill: name } }]);
  user({ type: 'tool_result', tool_use_id: id, content: chars < 0 ? 'refused' : `Launching skill: ${name}`, is_error: chars < 0 });
  if (chars >= 0) user({ type: 'text', text: chars ? 'x'.repeat(chars) : `Skill /${name} is already loaded above; instructions unchanged.` }, { isSynthetic: true });
  finish('loaded');
  user({ type: 'text', text: 'y'.repeat(90_000) }, { isSynthetic: true }); // something else that is no skill
}

// Messages that do more than answer at once. → true when the text asked for one of them.
function special(text, uuid) {
  if (/SLOW/.test(text)) { setTimeout(() => finish(`ANSWER:${text}`), Number(process.env.FAKE_SLOW_MS || 1500)); return true; }
  if (/BROKEN/.test(text)) { say([null]); return true; }
  const skill = /^SKILL (\S+) (-?\d+)$/.exec(text);
  if (skill) { loadSkill(skill[1], Number(skill[2])); return true; }
  if (/NOTHING/.test(text)) { pending = null; out({ type: 'result', subtype: 'success', result: '' }); life('completed', uuid); return true; }
  const plan = /PLAN ([\w.-]+)/.exec(text);
  if (plan) { finish(`Ready.\nWORKPLAN: ${plan[1]}`); return true; }
  if (/UNI/.test(text)) { finish('one\u2028two\u2029three'); return true; }
  return false;
}

const usage = { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
// A turn that the CLI starts itself: no lifecycle frames, a result with usage and the running cost of the process.
function ownTurn(text, after = 0, done = () => {}) {
  out({ type: 'assistant', uuid: `o-${Date.now()}`, message: { id: `own-${Date.now()}`, model: 'fake', usage, content: [{ type: 'tool_use', id: 'loose1', name: 'Bash', input: { command: 'touch /tmp/x' } }] } });
  own = setTimeout(() => {
    own = null;
    out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'loose1', content: 'ok' }] } });
    out({ type: 'assistant', uuid: `p-${Date.now()}`, message: { id: `own2-${Date.now()}`, model: 'fake', content: [{ type: 'text', text }] } });
    out({ type: 'result', subtype: 'success', result: text, total_cost_usd: 0.25, usage });
    done();
  }, after);
}

function background(text) {
  if (/AGENTBG/.test(text)) say([{ type: 'tool_use', id: 'agent9', name: 'Agent', input: { description: 'long agent', prompt: 'work', subagent_type: 'general-purpose' } }]);
  out({ type: 'system', subtype: 'task_started', task_id: 'bg1', description: 'long build', task_type: 'local_bash', is_backgrounded: true });
  bgOpen = true;
  finish(/BGFAIL/.test(text) ? 'RESULT: FAILED – red' : /BGDONE/.test(text) ? 'RESULT: done' : 'The build is still running.');
  if (/BGSTAY/.test(text)) return;
  setTimeout(() => {
    bgOpen = false;
    out({ type: 'system', subtype: 'task_notification', task_id: 'bg1', status: 'completed', summary: 'built' });
    ownTurn('Built.\nRESULT: done built', 100);
  }, Number(process.env.FAKE_BG_MS || 800));
}

function subAgent(dir) {
  say([{ type: 'tool_use', id: 'agent1', name: 'Agent', input: { description: 'write files', prompt: 'write', subagent_type: 'general-purpose' } }]);
  say([{ type: 'tool_use', id: 'w1', name: 'Write', input: { file_path: `${dir}/sub.txt`, content: 'new' } },
    { type: 'tool_use', id: 'n1', name: 'NotebookEdit', input: { notebook_path: `${dir}/sub.ipynb`, new_source: 'x' } }], 'agent1');
  out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'agent1', content: 'done' }] } });
}

function hang(uuid, text) {
  keepSteer = /KEEPSTEER/.test(text);
  if (/TASKDONE/.test(text)) queued.push({ text: 'the finished task is handled' });
  pending = { uuid };
  taskOpen = true;
  out({ type: 'assistant', uuid: 'a0', message: { id: 'm0', model: 'fake', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'sleep 99' } }] } });
  out({ type: 'system', subtype: 'task_started', task_id: 'task1', description: 'sleep 99', task_type: 'local_bash' });
}

// A message with priority 'next' while a turn runs: folded into it at its next boundary, its own frames first, one result.
function steered(msg, text) {
  if (late.length) { late.push(msg.uuid); return; }
  if (keepSteer) { queued.push({ uuid: msg.uuid, text: LATE_TEXT }); return; }
  life('started', msg.uuid); life('completed', msg.uuid);
  setTimeout(() => finish(`STEERED:${text}`), 50);
}

function steerLate(text) {
  late = [null];
  lateTimer = setTimeout(() => {
    finish(`ANSWER:${text}`);
    queued.push(...late.slice(1).map((uuid) => ({ uuid, text: LATE_TEXT })));
    late = [];
    lateTimer = setTimeout(runQueued, Number(process.env.FAKE_LATE_GAP_MS || 100));
  }, 600);
}

function behind(msg, text) {
  queued.push({ uuid: msg.uuid, text: `ANSWER:${text}`, after: 0 });
  ownTurn('own turn done', 20_000, () => setTimeout(runQueued, MODEL_MS));
}

function userTurn(msg, text) {
  if (/BEHIND/.test(text)) { behind(msg, text); return; }
  life('started', msg.uuid);
  if (/HANG/.test(text)) { hang(msg.uuid, text); return; }
  pending = { uuid: msg.uuid };
  if (/BG/.test(text)) { background(text); return; }
  if (/STEERLATE/.test(text)) { steerLate(text); return; }
  if (special(text, msg.uuid)) return;
  const dir = /SUB (\S+?)(?=["\\]|\s|$)/.exec(text)?.[1];
  if (dir) subAgent(dir);
  finish(`ANSWER:${text}`);
  if (/LOOSE/.test(text)) setTimeout(() => ownTurn('loose done', Number(process.env.FAKE_LOOSE_MS || 1200)), 100);
}

const input = readline.createInterface({ input: process.stdin });
input.on('close', () => { const t = setInterval(() => { if (!bgOpen) clearInterval(t); }, 50); });
input.on('line', (line) => {
  if (process.env.FAKE_LOG) fs.appendFileSync(process.env.FAKE_LOG, `${line}\n`);
  const msg = JSON.parse(line);
  if (msg.type === 'control_request') { control(msg); return; }
  const text = typeof msg.message?.content === 'string' ? msg.message.content : JSON.stringify(msg.message?.content);
  if (!started) { started = true; out({ type: 'system', subtype: 'init', session_id: `sess-${process.pid}`, model: 'fake', slash_commands: [], mcp_servers: [], capabilities: OLD_INTERRUPT ? [] : ['interrupt_receipt_v1', 'interrupt_cancel_queued_v1'] }); }
  life('queued', msg.uuid);
  const run = () => { if (msg.priority === 'next' && pending) steered(msg, text); else userTurn(msg, text); };
  if (ending) ending.push(run); else run();
});
