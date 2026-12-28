// Proof script for lib/agent.js (the chat engine): a turn against a fake Claude CLI, the queue, the emergency brake, the
// permission levels over the real socket, rules and the When-full choice. Usage: node bin/test-agent.mjs
import './fixtures/env.mjs';
import { allowFreedoms } from './fixtures/freedoms.mjs';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-test-'));
const fake = path.join(tmp, 'fake-claude.mjs');
// A stand-in for the CLI: one init, then per user message a streamed answer, a tool call with its result and a result line.
fs.writeFileSync(fake, `#!/usr/bin/env node
import readline from 'node:readline';
const out = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
let n = 0, started = false;
readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  const msg = JSON.parse(line);
  const text = typeof msg.message?.content === 'string' ? msg.message.content : JSON.stringify(msg.message?.content);
  if (!started) { started = true; out({ type: 'system', subtype: 'init', session_id: 'sess-' + process.pid, model: 'claude-fake', slash_commands: ['help', 'compact'], mcp_servers: [] }); }
  if (/SLOW/.test(text)) await new Promise((r) => setTimeout(r, 700));
  n++;
  out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hel' } } });
  out({ type: 'assistant', uuid: 'a' + n, message: { id: 'm' + n, model: 'claude-fake', content: [{ type: 'text', text: 'Answer ' + n + ': ' + text.slice(0, 40) }, { type: 'tool_use', id: 't' + n, name: 'Bash', input: { command: 'ls' } }], usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100 } } });
  out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't' + n, content: 'file list' }] } });
  out({ type: 'result', subtype: 'success', total_cost_usd: 0.02 * n, usage: { input_tokens: 10, output_tokens: 5 } });
});
`, { mode: 0o755 });
process.env.STEWARD_CLAUDE_BIN = fake;
process.env.STEWARD_PERMISSION = path.join(tmp, 'p.sock');
process.env.STEWARD_DATA = path.join(tmp, 'data');
fs.mkdirSync(process.env.STEWARD_DATA, { recursive: true });
allowFreedoms(process.env.STEWARD_DATA);
process.env.STEWARD_INACTIVE_MS = '60000';

let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); };
const until = async (fn, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { if (fn()) return true; await new Promise((r) => setTimeout(r, 25)); } return false; };

const agent = await import('../lib/agent.js');
const { LOCAL } = await import('../lib/agent/models.js');
const { setSetting, db } = await import('../lib/db.js');
const rolesOf = (id) => agent.retrieve(id).messages.map((m) => m.role);
const textsOf = (id, role) => agent.retrieve(id).messages.filter((m) => m.role === role).map((m) => m.text);
const idle = (id) => agent.statusOf(id) === 'done';
const events = [];
agent.subscribe((e) => events.push(e));

// ---------- a plain turn ----------
const a = agent.fresh('all', '');
ok(agent.send(a, 'hello there').inQueue === false, 'send starts a turn');
ok(await until(() => idle(a) && rolesOf(a).includes('result')), 'the turn ends with status klaar');
ok(JSON.stringify(rolesOf(a).filter((r) => r !== 'system')) === JSON.stringify(['user', 'assistant', 'action', 'result']), 'lines: user, answer, action, result', rolesOf(a).join(','));
const chat = agent.retrieve(a);
ok(chat.conversation.title === 'hello there', 'the first message names the chat', chat.conversation.title);
ok(chat.conversation.tokens === 115 && chat.conversation.context === 110, 'tokens and context counted per answer', `${chat.conversation.tokens}/${chat.conversation.context}`);
ok(Math.abs(chat.conversation.cost - 0.02) < 1e-9 && chat.conversation.sdk_session?.startsWith('sess-'), 'cost and session stored');
ok(events.some((e) => e.kind === 'delta') && events.some((e) => e.kind === 'month-cost') && events.some((e) => e.kind === 'context'), 'events: delta, monthly cost, context card');
ok(agent.commands().some((c) => c.name === 'help'), 'slash commands from init are kept');
ok(agent.usage().monthlyCost.amount > 0, 'monthly cost counts the turn');
ok(chat.messages.find((m) => m.role === 'assistant')?.model === 'claude-fake', 'the answer carries its model');

// ---------- queue and stop ----------
agent.send(a, 'SLOW first');
ok(await until(() => agent.statusOf(a) === 'busy'), 'a slow turn is busy');
ok(agent.send(a, 'second one').inQueue === true, 'a message during a turn goes into the queue');
ok(await until(() => idle(a) && textsOf(a, 'user').length === 3 && rolesOf(a).filter((r) => r === 'result').length === 3), 'the queue runs after the turn');

// ---------- emergency brake ----------
const { isInterruption } = await import('../lib/agent/interrupt.js');
ok(isInterruption('stop') && isInterruption('ho, wacht even') && isInterruption('what are you doing?'), 'interruptions are recognised');
ok(!isInterruption('stop de container') && !isInterruption('wacht op de back-up'), 'an ordinary command with stop/wacht is no interruption');
agent.send(a, 'SLOW third');
ok(await until(() => agent.statusOf(a) === 'busy'), 'busy again');
const brake = agent.send(a, 'stop, wait!');
ok(brake.braked === true, 'an interruption pulls the emergency brake');
ok(await until(() => idle(a) && textsOf(a, 'user').includes('stop, wait!') && rolesOf(a).includes('system')), 'the interrupting message runs as a new turn');
ok(textsOf(a, 'system').some((t) => t.includes('Emergency brake')), 'the system line names the emergency brake');
agent.send(a, 'carry on');
ok(await until(() => idle(a) && textsOf(a, 'user').includes('carry on')), 'the next user message runs as usual');
ok(textsOf(a, 'system').filter((t) => t.includes('Emergency brake')).length === 1, 'the system line comes only with the interrupting message');

// ---------- when the context is full ----------
setSetting('compact_threshold', 50);
const f = agent.fresh('all', '');
agent.send(f, 'fill it');
ok(await until(() => idle(f) && agent.openFull().some((x) => x.conversation === f)), 'above the threshold the When-full question is asked');
agent.closeFull(f);
agent.setSwitches(f, { atFull: 'compact' });
agent.send(f, 'again');
ok(await until(() => idle(f) && textsOf(f, 'user').length >= 2 && textsOf(f, 'system').some((t) => t.includes('summarised automatically'))), 'with compact the chat summarises itself');
agent.setSwitches(f, { atFull: 'nothing' });
const before = agent.retrieve(f).messages.length;
agent.send(f, 'and again');
ok(await until(() => idle(f) && agent.retrieve(f).messages.length > before + 3), 'with nothing chosen the chat just goes on');
ok(!agent.openFull().some((x) => x.conversation === f), 'no question when "nothing" is chosen');
setSetting('compact_threshold', 100000000);

// ---------- the local model that is not running ----------
const l = agent.fresh('all', LOCAL);
agent.send(l, 'anyone there?');
ok(await until(() => agent.statusOf(l) === 'error' && textsOf(l, 'error').some((t) => t.includes('local model is not running'))), 'a local chat without llama-server says so, ends in error (#240) and starts no CLI');

// ---------- subchat and switches ----------
const sub = agent.newSub(a, 3, 'try', 'a-plan', { last: 'klein', text: 'do a small thing' });
ok(agent.retrieve(sub).conversation.parent === a && agent.retrieve(sub).conversation.plan_point === 3, 'newSub creates a subchat of the plan item');
db.prepare("UPDATE conversations SET model_choice = 'auto', auto_model = 'claude-haiku-5-5' WHERE id = ?").run(sub);
ok(agent.modelOf(sub) === 'claude-haiku-5-5', 'modelOf answers with the model chosen for the chat', String(agent.modelOf(sub)));
agent.setSubPoint(sub, 4);
ok(agent.retrieve(sub).conversation.title.includes('3+4'), 'a bundled item extends the title');
let threw = false; try { agent.setSwitches(a, { fullFrom: -1 }); } catch { threw = true; }
ok(threw, 'an invalid switch value is refused');
agent.setSwitches(a, { fullFrom: 1000 });
ok(agent.switchesOf(a).fullFrom === 1000, 'switch stored');
ok(agent.fullThreshold(a) >= 1000, 'fullThreshold takes the postponement into account');

// ---------- permission over the real socket ----------
const handle = await agent.startPermission();
await until(() => fs.existsSync(process.env.STEWARD_PERMISSION));
const client = net.connect(process.env.STEWARD_PERMISSION);
const answers = new Map();
let buf = '';
client.on('data', (d) => {
  buf += d;
  const lines = buf.split('\n');
  buf = lines.pop();
  for (const line of lines) { const m = JSON.parse(line); answers.set(m.id, m.answer); }
});
let seq = 0;
const seen = new Set();
const ask = async (conversation, tool_name, input) => {
  const id = `r${++seq}`;
  client.write(`${JSON.stringify({ id, conversation, tool_name, input })}\n`);
  const dialog = () => events.find((e) => e.kind === 'permission' && e.data.conversation === conversation && !seen.has(e.data.id));
  await until(() => answers.has(id) || dialog(), 3000);
  const shown = dialog();
  if (shown) { seen.add(shown.data.id); answers.set(`open-${id}`, shown.data); }
  return id;
};

const strict = agent.fresh('ask', '');
const idOpen = await ask(strict, 'Bash', { command: 'uptime' });
const open = answers.get(`open-${idOpen}`);
ok(Boolean(open) && agent.openPermissions().some((p) => p.id === open.id), 'strict level: the action goes to the dialog');
ok(agent.statusOf(strict) === 'waiting', 'the chat waits for approval');
ok(agent.decision(open.id, true, null, 'tester') === true, 'the user allows');
ok(await until(() => answers.get(idOpen)?.behavior === 'allow'), 'the socket gets allow');
ok(textsOf(strict, 'system').some((t) => t.startsWith('Allowed:')), 'a system line records the decision');

const free = agent.fresh('all', '');
const idFree = await ask(free, 'Bash', { command: 'uptime' });
ok(answers.get(idFree)?.behavior === 'allow', 'everything-free level allows at once');

const readOnly = agent.fresh('read', '');
const idRead = await ask(readOnly, 'Read', { file_path: '/etc/hostname' });
ok(answers.get(idRead)?.behavior === 'allow', 'read-only level allows a read');

const plan = agent.fresh('plan', '');
const idWrite = await ask(plan, 'Write', { file_path: '/tmp/x.txt', content: 'x' });
ok(answers.get(idWrite)?.behavior === 'deny', 'plan mode refuses a write');
const idPlanRead = await ask(plan, 'Read', { file_path: '/etc/hostname' });
ok(answers.get(idPlanRead)?.behavior === 'allow', 'plan mode allows a read');

const idUnknown = await ask('no-such-chat', 'Bash', { command: 'ls' });
ok(answers.get(idUnknown)?.behavior === 'deny', 'an unknown chat is refused');

// The emergency brake stops the running turn, but on Everything free the next change still runs without a window.
const brakeChat = agent.fresh('all', '');
agent.send(brakeChat, 'SLOW work');
ok(await until(() => agent.statusOf(brakeChat) === 'busy'), 'the braked chat is busy');
ok(agent.send(brakeChat, 'stop!').braked === true, 'an interruption during the turn pulls the emergency brake');
ok(await until(() => idle(brakeChat) && textsOf(brakeChat, 'system').some((t) => t.includes('Emergency brake'))), 'the braked turn ends with the brake line');
ok(!textsOf(brakeChat, 'assistant').some((t) => t.includes('SLOW work')), 'the running turn was stopped before it answered', textsOf(brakeChat, 'assistant').join(' | '));
const idBrake = await ask(brakeChat, 'Bash', { command: 'rm -f /tmp/some-file' });
ok(answers.get(idBrake)?.behavior === 'allow' && !answers.has(`open-${idBrake}`), 'after the brake, everything-free allows a change without a window');
const strictBrake = agent.fresh('ask', '');
const idStrict = await ask(strictBrake, 'Bash', { command: 'rm -f /tmp/some-file' });
const openStrict = answers.get(`open-${idStrict}`);
ok(Boolean(openStrict), 'a strict chat still asks');
agent.decision(openStrict.id, false, null, 'tester');
ok(await until(() => answers.get(idStrict)?.behavior === 'deny'), 'a refusal reaches the socket');

// rules
ok(Object.keys(agent.setAllRules(strict, {})).length === 0, 'setAllRules with no machines clears the rules');
let badRule = false; try { agent.setAllRules(strict, { x: 'maybe' }); } catch { badRule = true; }
ok(badRule, 'an unknown rule value is refused');
agent.setLevel(strict, 'read');
ok(db.prepare('SELECT level FROM conversations WHERE id = ?').get(strict).level === 'read', 'setLevel stores the level');
agent.clearRules(strict);

// ---------- remove ----------
await agent.remove(f);
ok(agent.retrieve(f) === null, 'remove deletes the chat');
ok(agent.list().some((c) => c.id === a), 'list shows the other chats');
ok(agent.busyConversations().busy >= 0 && agent.protectedConversations() instanceof Set, 'overviews answer');

// WERKPLAN-START: only an explicit command starts the plan, in Dutch or in English; questions and negations do not.
const { isStartAssignment } = await import('../lib/agent/turn-finish.js');
for (const t of ['run it', 'Run the plan', 'voer uit', 'voer het plan uit', 'start', 'go']) ok(isStartAssignment(t), `start command: "${t}"`);
for (const t of ['can you run it?', 'can you run it', "don't run it", 'don’t run it', 'the last run failed.', 'do not start', 'niet starten', 'why did it start', 'never go']) ok(!isStartAssignment(t), `no start command: "${t}"`);

// Sub-chat titles are English; bundling also extends the Dutch titles older rows carry.
const { bundledTitle } = await import('../lib/agent/subchats.js');
ok(bundledTitle('▸ item 2: build', 3) === '▸ item 2+3: build', 'bundled title: new form', bundledTitle('▸ item 2: build', 3));
ok(bundledTitle('▸ punt 2+4: build', 5) === '▸ item 2+4+5: build', 'bundled title: an old Dutch title gets the new form', bundledTitle('▸ punt 2+4: build', 5));
ok(bundledTitle('plain title', 3) === 'plain title', 'bundled title: other titles stay');
const subSource = fs.readFileSync(new URL('../lib/agent/subchats.js', import.meta.url), 'utf8');
ok(/`▸ item \$\{point\}: \$\{title\}`/.test(subSource), 'a new sub-chat title starts with ▸ item');

client.destroy(); await handle.close();
console.log(`${good} OK, ${bad} FAIL`);
process.exit(bad ? 1 : 0);
