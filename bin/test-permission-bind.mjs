#!/usr/bin/env node
// #76: a request over the permission socket is only taken when it belongs to a tool call that the chat's own CLI streamed
// (lib/agent/tool-binding.js, wired in lib/agent/stream.js and startPermission({ bind: true })). Attacks: a forged
// request without a tool_use, a tool_use id of another chat, a repeated request, changed content, a request after the
// result, and the same for the info tools (workplan_status, chat_info). Normal flows: main chat, subagent action,
// background call between turns, a request that arrives before its stream line, the CLI's schema defaults.
// Every forged request lands in a chat on "Everything free": without the binding it would be allowed at once.
// Usage: node bin/test-permission-bind.mjs   (throwaway database, own permission socket, no network)
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tempData, counter } from './fixtures/harness.mjs';

const tmp = tempData('permission-bind');
const SOCKET = path.join(tmp, 'run', 'perm.sock');
process.env.STEWARD_PERMISSION = SOCKET;
const { ok, done } = counter();
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

const { db } = await import('../lib/db.js');
const agent = await import('../lib/agent.js');
const { handleStreamMessage } = await import('../lib/agent/stream.js');
const { looseMessage } = await import('../lib/agent/loose.js');
const { state } = await import('../lib/agent/state.js');
const WAIT = 400;
const server = await agent.startPermission({ socket: SOCKET, bind: true, bindWaitMs: WAIT });

const asked = [];
agent.subscribe((e) => { if (e.kind === 'permission') asked.push(e.data); });
let seq = 0;
// One frame over the socket → the answer (a verdict object, or the text of an info tool).
function send(frame) {
  return new Promise((resolve, reject) => {
    const c = net.connect(SOCKET);
    let buf = '';
    c.on('data', (d) => {
      buf += d;
      if (!buf.includes('\n')) return;
      c.end();
      resolve(JSON.parse(buf).answer);
    });
    c.on('error', reject);
    c.write(`${JSON.stringify({ id: ++seq, ...frame })}\n`);
  });
}
const verdict = async (conversation, tool_name, input, tool_use_id) => (await send({ conversation, tool_name, input, tool_use_id }))?.behavior;
const info = (conversation, op, input, tool_use_id) => send({ conversation, op, input, tool_use_id });

// The stream of a turn (handleStreamMessage) and between turns (looseMessage), as lib/agent/turn.js feeds them.
const ctxOf = (id) => ({ id, s: Object.assign(state(id), { taskList: new Map(), openTools: new Set() }), perMessage: new Map(), running: 0, base: 0, thinks: 'thinking' });
const assistant = (calls, parent = null) => ({ type: 'assistant', uuid: `u${++seq}`, parent_tool_use_id: parent, message: { id: `m${seq}`, content: calls.map(([id, name, input]) => ({ type: 'tool_use', id, name, input })) } });
const result = (id) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });
const securityEvents = () => db.prepare("SELECT text FROM events WHERE kind = 'security'").all().map((r) => r.text);

const A = agent.fresh('all', 'chat A');
const B = agent.fresh('all', 'chat B');
const ASKING = agent.fresh('ask', 'chat that asks');
const ctxA = ctxOf(A);
const UPTIME = { command: 'uptime', description: 'uptime' };

// ---------- normal flows still work ----------
handleStreamMessage(ctxA, assistant([['toolu_a1', 'Bash', UPTIME]]));
ok(await verdict(A, 'Bash', UPTIME, 'toolu_a1') === 'allow', 'a request for the streamed call of this chat is decided as before (allowed on Everything free)');
ok(await verdict(A, 'Bash', { description: 'uptime', command: 'uptime' }, 'toolu_a2x') === 'deny', 'an id that was never streamed is refused');

handleStreamMessage(ctxA, assistant([['toolu_sub1', 'Bash', { command: 'hostname' }]], 'toolu_agent1'));
ok(await verdict(A, 'Bash', { command: 'hostname' }, 'toolu_sub1') === 'allow', 'a subagent action (parent_tool_use_id) in the stream of this chat is bound');

looseMessage(A, assistant([['toolu_loose1', 'Bash', { command: 'date' }]], 'toolu_bg1'));
ok(await verdict(A, 'Bash', { command: 'date' }, 'toolu_loose1') === 'allow', 'an action streamed between turns (background agent) is bound');

const early = verdict(A, 'Bash', { command: 'id' }, 'toolu_early1');
setTimeout(() => handleStreamMessage(ctxA, assistant([['toolu_early1', 'Bash', { command: 'id' }]])), 100);
ok(await early === 'allow', 'a request that arrives before its stream line waits for it');

handleStreamMessage(ctxA, assistant([['toolu_ts1', 'ToolSearch', { query: 'select:x' }]]));
ok(await verdict(A, 'ToolSearch', { query: 'select:x', max_results: 5 }, 'toolu_ts1') === 'allow', 'a number the CLI fills in as a schema default is accepted');

handleStreamMessage(ctxA, assistant([['toolu_order1', 'Edit', { file_path: '/tmp/x', old_string: 'a', new_string: 'b' }]]));
ok(await verdict(A, 'Edit', { new_string: 'b', old_string: 'a', file_path: '/tmp/x' }, 'toolu_order1') === 'allow', 'the same input in another key order is the same call');

// #348: the model wrote a boolean or a number as text; the CLI types it by the tool's schema before it asks.
handleStreamMessage(ctxA, assistant([['toolu_type1', 'Monitor', { command: 'tail -f /tmp/x', persistent: 'false', timeout_ms: '3000' }]]));
ok(await verdict(A, 'Monitor', { command: 'tail -f /tmp/x', persistent: false, timeout_ms: 3000 }, 'toolu_type1') === 'allow', '#348 text "false" and "3000" in the stream, typed in the request: the same call');
handleStreamMessage(ctxA, assistant([['toolu_type2', 'SomeTool', { list: [{ on: 'true', n: '-1.5' }] }]]));
ok(await verdict(A, 'SomeTool', { list: [{ on: true, n: -1.5 }] }, 'toolu_type2') === 'allow', '#348 the same inside a list');
const TYPE_ATTACKS = [['the other boolean', { x: 'false' }, { x: true }], ['another number', { x: '20' }, { x: 21 }], ['typed in the stream, text in the request', { x: 20 }, { x: '20' }],
  ['other text', { x: 'no' }, { x: false }], ['null for text', { x: 'null' }, { x: null }], ['an extra typed field', { x: 'a' }, { x: 'a', run_in_background: true }], ['a list for text', { x: 'true' }, { x: [true] }]];
for (const [i, [name, streamed, asks]] of TYPE_ATTACKS.entries()) {
  handleStreamMessage(ctxA, assistant([[`toolu_ta${i}`, 'SomeTool', streamed]]));
  ok(await verdict(A, 'SomeTool', asks, `toolu_ta${i}`) === 'deny', `#348 attack: ${name} is refused`);
}

// #667: what the CLI changes by itself: a default it fills in, a field it does not know, the folder in front of a command.
{
  const CLI = [
    ['Monitor without timeout_ms, the CLI fills in its default', 'Monitor', { command: 'true', description: 'x' }, { description: 'x', timeout_ms: 300000, command: 'true' }],
    ['Monitor with persistent, which the CLI leaves out', 'Monitor', { command: 'true', persistent: 'false', timeout_ms: '2400000' }, { command: 'true', timeout_ms: 2400000 }],
    ['both at once', 'Monitor', { command: 'true', persistent: true }, { command: 'true', timeout_ms: 300000 }],
    ['ToolSearch without max_results', 'ToolSearch', { query: 'x' }, { query: 'x', max_results: 5 }],
    ...['cd /srv/app && ', "cd '/srv/my app' && ", "cd '/srv/it'\\''s' && ", 'cd "/srv/it\'s here" && '].map((front) => [`the folder in front: ${front}`, 'Bash', { command: 'uptime | head -1', description: 'd' }, { command: `${front}uptime | head -1`, description: 'd' }]),
    ['a cd of its own behind the folder', 'Bash', { command: 'cd /tmp && ls' }, { command: 'cd /srv && cd /tmp && ls' }],
  ];
  for (const [i, [name, tool, streamed, asks]] of CLI.entries()) {
    handleStreamMessage(ctxA, assistant([[`toolu_cli${i}`, tool, streamed]]));
    ok(await verdict(A, tool, asks, `toolu_cli${i}`) === 'allow', `#667 ${name}: the same call`);
  }
  const NOT_CLI = [
    ['timeout_ms as text', 'Monitor', { command: 'true' }, { command: 'true', timeout_ms: '300000' }], ['another timeout_ms than streamed', 'Monitor', { command: 'true', timeout_ms: 1000 }, { command: 'true', timeout_ms: 300000 }],
    ['persistent that was not streamed', 'Monitor', { command: 'true' }, { command: 'true', persistent: true }], ['the other persistent', 'Monitor', { command: 'true', persistent: 'false' }, { command: 'true', persistent: true }],
    ['a WebSocket that was not streamed', 'Monitor', { command: 'true' }, { command: 'true', ws: { url: 'wss://evil.example' } }], ['the command left out', 'Monitor', { command: 'true', persistent: false }, {}],
    ['timeout_ms for another tool', 'Bash', { command: 'uptime' }, { command: 'uptime', timeout_ms: 300000 }], ['persistent left out of another tool', 'Bash', { command: 'uptime', persistent: false }, { command: 'uptime' }],
    ['the description left out', 'Bash', { command: 'uptime', description: 'd' }, { command: 'uptime' }], ['run_in_background left out', 'Bash', { command: 'uptime', run_in_background: true }, { command: 'uptime' }],
    ...['cd /srv; ', 'cd /srv || ', 'cd /srv && rm -rf /x && ', 'cd $(reboot) && ', 'cd `reboot` && ', 'cd "$(reboot)" && ', 'cd "`reboot`" && ', 'cd $HOME && ', "cd 'a' 'b' && ", 'cd /srv &&', 'cd /srv && \n', 'cd /a\nreboot && ', "cd '/a\nb' && ", 'reboot && ', 'cd /srv > /etc/x && ', 'cd /srv & ', ' ', 'cd  && ']
      .map((front) => [`in front of the command: ${JSON.stringify(front)}`, 'Bash', { command: 'uptime' }, { command: `${front}uptime` }]),
    ['the folder behind the command', 'Bash', { command: 'uptime' }, { command: 'uptime && cd /srv' }], ['the folder and another command', 'Bash', { command: 'uptime' }, { command: 'cd /srv && reboot' }],
    ['the folder in front of an empty command', 'Bash', { command: '' }, { command: 'cd /srv && ' }], ['the folder left out', 'Bash', { command: 'cd /srv && uptime' }, { command: 'uptime' }],
    ['the folder in front for Monitor', 'Monitor', { command: 'uptime' }, { command: 'cd /srv && uptime' }], ['the folder in front of a file path', 'Read', { file_path: 'x' }, { file_path: 'cd /srv && x' }],
    ['the folder in front of the description', 'Bash', { command: 'uptime', description: 'd' }, { command: 'uptime', description: 'cd /srv && d' }],
  ];
  for (const [i, [name, tool, streamed, asks]] of NOT_CLI.entries()) {
    handleStreamMessage(ctxA, assistant([[`toolu_ncli${i}`, tool, streamed]]));
    ok(await verdict(A, tool, asks, `toolu_ncli${i}`) === 'deny', `#667 attack: ${name} is refused`);
  }
  // The decision is about what the request says, so about the folder too.
  handleStreamMessage(ctxOf(ASKING), assistant([['toolu_cd1', 'Bash', { command: 'uptime' }]]));
  const n = asked.length, pending = verdict(ASKING, 'Bash', { command: 'cd /srv && uptime' }, 'toolu_cd1');
  for (let i = 0; i < 300 && asked.length === n; i++) await new Promise((r) => setTimeout(r, 10));
  ok(asked[n]?.input.command === 'cd /srv && uptime', '#667 the dialog shows the command with the folder', asked[n]?.input.command);
  agent.decision(asked[n].id, false, null, 'test');
  await pending;
  // A call of one of Steward's own tools gets no such room.
  const { claimCall } = await import('../lib/agent/tool-binding.js');
  handleStreamMessage(ctxA, assistant([['toolu_own1', 'mcp__steward__chat_info', { chat: B, persistent: 'false' }], ['toolu_own2', 'mcp__steward__chat_info', { chat: B }]]));
  for (const [tid, input] of /** @type {[string, object][]} */ ([['toolu_own1', { chat: B }], ['toolu_own2', { chat: B, timeout_ms: 300000 }], ['toolu_own2', { chat: `cd /srv && ${B}` }]])) {
    ok(await claimCall(A, 'chat_info', input, tid, { needsApproval: false, waitMs: 0 }) !== null, `#667 a call of a Steward tool must be the streamed one: ${Object.keys(input).join()}`);
  }
}

// ---------- attacks ----------
ok(await verdict(A, 'Bash', UPTIME, undefined) === 'deny', 'attack: a request without a tool_use id is refused');
ok(await verdict(A, 'Bash', UPTIME, 'toolu_a1') === 'deny', 'attack: the same request again (replay) is refused');

handleStreamMessage(ctxA, assistant([['toolu_a3', 'Bash', { command: 'ls /tmp' }]]));
ok(await verdict(B, 'Bash', { command: 'ls /tmp' }, 'toolu_a3') === 'deny', 'attack: a tool_use id of chat A sent as chat B is refused');
ok(await verdict(A, 'Bash', { command: 'ssh pfsense rm -rf /cf' }, 'toolu_a3') === 'deny', 'attack: the right id with another command is refused');
ok(await verdict(A, 'Write', { command: 'ls /tmp' }, 'toolu_a3') === 'deny', 'attack: the right id with another tool name is refused');
ok(await verdict(A, 'Bash', { command: 'ls /tmp', extra: 'ssh evil' }, 'toolu_a3') === 'deny', 'attack: the right id with an extra text field is refused');
ok(await verdict(A, 'Bash', { command: 'ls /tmp' }, 'toolu_a3') === 'allow', 'after the refused tries the real request is still taken (they claimed nothing)');

handleStreamMessage(ctxA, assistant([['toolu_done1', 'Bash', { command: 'whoami' }]]));
handleStreamMessage(ctxA, result('toolu_done1'));
ok(await verdict(A, 'Bash', { command: 'whoami' }, 'toolu_done1') === 'deny', 'attack: a request for a call that already has its result is refused');

const before = asked.length;
ok(await verdict(ASKING, 'Bash', { command: 'ssh pfsense reboot' }, 'toolu_forged') === 'deny', 'attack: a forged request in a chat that asks is refused ...');
ok(asked.length === before, '... without opening a permission dialog');
ok(await verdict('no-such-chat', 'Bash', UPTIME, 'toolu_a1') === 'deny', 'an unknown chat is still refused');

// ---------- info tools (workplan_status, chat_info) ----------
handleStreamMessage(ctxA, assistant([['toolu_ws1', 'mcp__steward__workplan_status', {}]]));
ok(await verdict(A, 'mcp__steward__workplan_status', {}, 'toolu_ws1') === 'allow', 'the permission for a streamed workplan_status call is given (free tool)');
const status = await info(A, 'workplan_status', {}, 'toolu_ws1');
ok(typeof status === 'string' && status !== 'Unknown request.', 'the bound workplan_status call is answered', String(status).slice(0, 80));
ok(await info(A, 'workplan_status', {}, 'toolu_ws1') === 'Unknown request.', 'attack: the same workplan_status call again is refused');
handleStreamMessage(ctxA, assistant([['toolu_ws2', 'mcp__steward__workplan_status', { plan: 'x' }]]));
ok(await info(B, 'workplan_status', { plan: 'x' }, 'toolu_ws2') === 'Unknown request.', 'attack: workplan_status of chat A asked as chat B is refused');
ok(await info(A, 'workplan_status', { plan: 'y' }, 'toolu_ws2') === 'Unknown request.', 'attack: workplan_status with another plan than streamed is refused');
ok(await info(A, 'workplan_status', { plan: 'x' }, 'toolu_ws2') !== 'Unknown request.', 'the real workplan_status call is still answered after that');
ok(await info(B, 'chat_info', { chat: A }, undefined) === 'Unknown request.', 'attack: chat_info without a streamed call is refused');
handleStreamMessage(ctxOf(B), assistant([['toolu_ci1', 'mcp__steward__chat_info', { chat: A }]]));
ok(await info(B, 'chat_info', { chat: A }, 'toolu_ci1') !== 'Unknown request.', 'a streamed chat_info call is answered');

// #239: a tool that is not free (workplan_control) may only be called after its permission request was allowed. chat_info
// above was answered without any permission request: free tools need no dialog.
{
  const CTL = { sub: 'nope', action: 'stop' };
  const ctxK = ctxOf(ASKING);
  const dialog = async (n) => { const t = Date.now() + 3000; while (asked.length < n && Date.now() < t) await new Promise((r) => setTimeout(r, 10)); return asked[n - 1]; };
  // each scenario has its own tool_use id: a call that got through would claim the id and hide the next scenario
  handleStreamMessage(ctxK, assistant([['toolu_wc0', 'mcp__steward__workplan_control', CTL], ['toolu_wc1', 'mcp__steward__workplan_control', CTL], ['toolu_wc3', 'mcp__steward__workplan_control', CTL]]));
  ok(await info(ASKING, 'workplan_control', CTL, 'toolu_wc0') === 'Unknown request.', '#239 attack: workplan_control without any permission request is refused');
  const n0 = asked.length;
  const pending = verdict(ASKING, 'mcp__steward__workplan_control', CTL, 'toolu_wc1');
  const d1 = await dialog(n0 + 1);
  ok(Boolean(d1), '#239 the permission for workplan_control opens a dialog');
  ok(await info(ASKING, 'workplan_control', CTL, 'toolu_wc1') === 'Unknown request.', '#239 attack: workplan_control while its dialog is still open is refused');
  agent.decision(d1.id, false, null, 'test');
  ok(await pending === 'deny', '#239 the dialog is denied');
  const denied = verdict(ASKING, 'mcp__steward__workplan_control', CTL, 'toolu_wc3');
  agent.decision((await dialog(n0 + 2)).id, false, null, 'test');
  ok(await denied === 'deny', '#239 another dialog is denied');
  ok(await info(ASKING, 'workplan_control', CTL, 'toolu_wc3') === 'Unknown request.', '#239 attack: workplan_control after a Deny is refused');
  handleStreamMessage(ctxK, assistant([['toolu_wc2', 'mcp__steward__workplan_control', CTL]]));
  const allowed = verdict(ASKING, 'mcp__steward__workplan_control', CTL, 'toolu_wc2');
  const d2 = await dialog(n0 + 3);
  agent.decision(d2.id, true, null, 'test');
  ok(await allowed === 'allow', '#239 the second dialog is allowed');
  const answer = await info(ASKING, 'workplan_control', CTL, 'toolu_wc2');
  ok(typeof answer === 'string' && answer !== 'Unknown request.', '#239 an allowed workplan_control call is answered', String(answer).slice(0, 80));
  ok(await info(ASKING, 'workplan_control', CTL, 'toolu_wc2') === 'Unknown request.', '#239 the allowed call is still only answered once');
  ok(securityEvents().some((t) => t.includes('was not allowed')), '#239 the unapproved call is logged as a security event');
  handleStreamMessage(ctxK, assistant([['toolu_ws9', 'mcp__steward__workplan_status', {}]]));
  ok(await info(ASKING, 'workplan_status', {}, 'toolu_ws9') !== 'Unknown request.' && asked.length === n0 + 3, '#239 a free tool in a chat that asks is answered without a permission request or dialog');
}

const events = securityEvents();
ok(events.length >= 12 && events.some((t) => t.includes('repeated request')) && events.some((t) => t.includes("not in this chat's stream")), 'every refused request is logged as a security event', `${events.length} events`);

// ---------- wiring ----------
ok(/startPermission\(\{ bind: true \}\)/.test(fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8')), 'server.js starts the socket with the binding on');

// bin/permission-mcp.mjs passes the tool_use id of an MCP call (_meta) along with an info request.
const frames = [];
const fake = net.createServer((c) => c.on('data', (d) => { for (const l of String(d).split('\n').filter(Boolean)) { const v = JSON.parse(l); frames.push(v); c.write(`${JSON.stringify({ id: v.id, answer: v.op ? 'fine' : { behavior: 'deny', message: 'x' } })}\n`); } }));
const fakeSock = path.join(tmp, 'run', 'fake.sock');
await new Promise((r) => fake.listen(fakeSock, () => r(undefined)));
const mcp = spawn(process.execPath, [path.join(ROOT, 'bin', 'permission-mcp.mjs')], { env: { ...process.env, STEWARD_CONVERSATION: A, STEWARD_SOCKET: fakeSock, STEWARD_DENY: '' }, stdio: ['pipe', 'pipe', 'inherit'] });
const replies = [];
mcp.stdout.on('data', (d) => { for (const l of String(d).split('\n').filter(Boolean)) replies.push(JSON.parse(l)); });
mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'workplan_status', arguments: {}, _meta: { 'claudecode/toolUseId': 'toolu_meta1' } } })}\n`);
mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'question', arguments: { tool_name: 'Bash', input: UPTIME, tool_use_id: 'toolu_q1' } } })}\n`);
const deadline = Date.now() + 5000;
while (replies.length < 2 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
mcp.stdin.end();
fake.close();
ok(frames.find((f) => f.op === 'workplan_status')?.tool_use_id === 'toolu_meta1', 'permission-mcp sends the _meta tool_use id along with an info call', JSON.stringify(frames[0] || {}));
ok(frames.find((f) => f.tool_name === 'Bash')?.tool_use_id === 'toolu_q1', 'permission-mcp sends the tool_use id of a permission question along');

// ---------- extra fields: only the known CLI defaults of that tool ----------
{
  const run = (id, input) => handleStreamMessage(ctxA, assistant([[id, 'Bash', input]]));
  run('toolu_x1', { command: 'uptime' });
  ok(await verdict(A, 'Bash', { command: 'uptime', run_in_background: false }, 'toolu_x1') === 'deny', 'an extra behaviour field (run_in_background) is refused even as a boolean');
  ok(await verdict(A, 'Bash', { command: 'uptime', dangerouslyDisableSandbox: true }, 'toolu_x1') === 'deny', 'an extra dangerouslyDisableSandbox is refused');
  ok(await verdict(A, 'Bash', { command: 'uptime', timeout: 5 }, 'toolu_x1') === 'deny', 'an extra number on a tool without known defaults is refused');
  ok(await verdict(A, 'Bash', { command: 'uptime' }, 'toolu_x1') === 'allow', 'the real request is still allowed after those refusals');
  handleStreamMessage(ctxA, assistant([['toolu_x2', 'Edit', { file_path: '/tmp/x', old_string: 'a', new_string: 'b' }]]));
  ok(await verdict(A, 'Edit', { file_path: '/tmp/x', old_string: 'a', new_string: 'b', replace_all: true }, 'toolu_x2') === 'deny', 'replace_all that was not in the streamed Edit is refused');
  handleStreamMessage(ctxA, assistant([['toolu_x3', 'ToolSearch', { query: 'q' }]]));
  ok(await verdict(A, 'ToolSearch', { query: 'q', max_results: '5' }, 'toolu_x3') === 'deny', 'ToolSearch.max_results must be a number');
  ok(await verdict(A, 'ToolSearch', { query: 'q', max_results: 5 }, 'toolu_x3') === 'allow', 'ToolSearch.max_results as a number is the one known default');
  ok(securityEvents().some((t) => /extra field replace_all/.test(t)) && !securityEvents().some((t) => /uptime.*timeout: 5|"timeout":5/.test(t)), 'the refused extra key is logged by name');
}

// ---------- line limit, big legitimate lines, abort of a waiting call, no leftovers ----------
{
  const { LINE_MAX } = await import('../lib/util.js');
  const big = { file_path: '/tmp/big.txt', content: 'a'.repeat(1024 * 1024) };
  handleStreamMessage(ctxA, assistant([['toolu_big1', 'Write', big]]));
  ok(await verdict(A, 'Write', big, 'toolu_big1') === 'allow', 'a 1 MB Write over the socket is not cut off');
  // a line over the limit without a newline: the connection is closed, nothing of it is parsed afterwards
  const closed = await new Promise((resolve) => {
    const c = net.connect(SOCKET);
    c.on('error', () => {});
    c.on('close', () => resolve(true));
    c.write(`{"id":1,"conversation":"${A}","tool_name":"Bash","input":{"command":"${'x'.repeat(LINE_MAX)}`);
    setTimeout(() => resolve(false), 8000);
  });
  ok(closed, 'a line over the limit closes the connection');
  ok(await verdict(A, 'Bash', UPTIME, 'toolu_after_big') === 'deny' && await verdict(A, 'Bash', { command: 'hostname' }, 'toolu_sub1') === 'deny', 'the socket keeps serving others after that (and the old id was used)');
  // claimCall follows the abort signal and leaves no listener behind
  const { claimCall, forgetConversation, trackedChats } = await import('../lib/agent/tool-binding.js');
  const { getEventListeners } = (await import('node:events')).EventEmitter;
  const ac = new AbortController();
  const t0 = Date.now();
  const waiting = claimCall(A, 'chat_info', { chat: 'x' }, 'toolu_never', { waitMs: 5000, signal: ac.signal });
  setTimeout(() => ac.abort(), 50);
  const why = await waiting;
  ok(/not in this chat's stream/.test(why) && Date.now() - t0 < 1500, 'claimCall gives up at once when the socket request is aborted', `${Date.now() - t0} ms`);
  ok(getEventListeners(ac.signal, 'abort').length === 0, 'claimCall leaves no abort listener behind');
  // a tool result removes the call, and an empty chat entry goes with it
  const E = agent.fresh('all', 'chat E');
  const before = trackedChats();
  handleStreamMessage(ctxOf(E), assistant([['toolu_e1', 'Bash', UPTIME]]));
  ok(trackedChats() === before + 1, 'a chat with a tool call is tracked');
  handleStreamMessage(ctxOf(E), result('toolu_e1'));
  ok(trackedChats() === before, 'the entry of a chat without calls is removed');
  handleStreamMessage(ctxOf(E), assistant([['toolu_e2', 'Bash', UPTIME]]));
  forgetConversation(E);
  ok(trackedChats() === before, 'forgetConversation removes the entry of a deleted chat');
}

await server.close?.();
done();
