// A main chat always knows its work plan (#47, #12 part A): the status block behind the user turn, the static rule in
// the system prompt, the tool workplan_status over the real socket, and the role check. No model call: the CLI is a
// fake that writes down what it receives. Usage: node bin/test-workplan-status.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { counter, makeUser } from './fixtures/harness.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-status-'));
process.env.STEWARD_WORKPLAN_PARALLEL = '3'; // fewer than the items that are ready: one of them stays open
const plans = path.join(tmp, 'plans'); fs.mkdirSync(plans);
const log = path.join(tmp, 'cli.log');
const fake = path.join(tmp, 'fake-claude.mjs');
fs.writeFileSync(fake, `#!/usr/bin/env node
import fs from 'node:fs';
import readline from 'node:readline';
const out = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ argv: process.argv.slice(2) }) + '\\n');
let started = false;
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line);
  const text = typeof msg.message?.content === 'string' ? msg.message.content : msg.message?.content.map((b) => b.text).join('');
  fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ turn: text }) + '\\n');
  if (!started) { started = true; out({ type: 'system', subtype: 'init', session_id: 'sess-' + process.pid, model: 'claude-fake', slash_commands: [], mcp_servers: [] }); }
  out({ type: 'assistant', uuid: 'a' + Date.now(), message: { id: 'm' + Date.now(), model: 'claude-fake', content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1, output_tokens: 1 } } });
  out({ type: 'result', subtype: 'success', total_cost_usd: 0.01, usage: { input_tokens: 1, output_tokens: 1 } });
});
`, { mode: 0o755 });
process.env.STEWARD_CLAUDE_BIN = fake;
process.env.STEWARD_DATA = tmp; process.env.STEWARD_PERMISSION = path.join(tmp, 'p.sock');
process.env.STEWARD_WORKPLANS = plans; process.env.STEWARD_REPORTS = path.join(tmp, 'reports');
process.env.STEWARD_MEASUREMENTS = path.join(tmp, 'metingen.csv');
process.env.STEWARD_INACTIVE_MS = '60000';
for (const k of ['STEWARD_SESSION_STOP', 'STEWARD_SESSION_SERIAL', 'STEWARD_LIMIT_SINCE']) delete process.env[k];

const { ok, done } = counter();
const until = async (fn, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { if (fn()) return true; await new Promise((r) => setTimeout(r, 25)); } return false; };

const { db } = await import('../lib/db.js');
const W = await import('../lib/workplan.js');
const agent = await import('../lib/agent.js');
const S = await import('../lib/workplan/status.js');
const { instructions } = await import('../lib/agent/prompts.js');
W.init();
W.inject({ send: () => {}, stop: async () => true, notifyHA: () => {} });
const admin = makeUser(db, 'boss', 'admin'), user = makeUser(db, 'pleb', 'user');

const item = (t) => `- [ ] ${t}\n  Na: geen\n  Last: klein (~0,1 M) · subchat\n  Machines: geen\n`;
fs.writeFileSync(path.join(plans, 'plan-one.md'), `# Werkplan: one\n\n${['alpha', 'beta', 'gamma', 'delta'].map(item).join('')}`);
fs.writeFileSync(path.join(plans, 'plan-two.md'), `# Werkplan: two\n\n${item('solo')}`);
const turns = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const sayTurn = async (id, text, n) => { agent.send(id, text); await until(() => turns().filter((t) => t.turn).length >= n); return turns().filter((t) => t.turn).at(-1).turn; };

// ---- (a) a chat without a plan gets nothing extra ----
const none = agent.fresh('all', 'sonnet', 'low', { owner: admin.id });
ok(S.planBlock(none) === '', '(a) no plan: empty block');
ok(/No work plan is linked/.test(S.toolStatus(none)), '(a) tool says so for a chat without a plan');

// ---- (b) a plan opened but not started: known from the opening ----
const opened = W.openNew(null, 'plan-two', { owner: admin.id }).id;
let block = S.planBlock(opened);
ok(/plan-two/.test(block) && /opened, not started/.test(block) && /plan-two\.md/.test(block), '(b) opened plan is recognised', block.slice(0, 120));

// ---- (c) a run from before (no extra marker at all) is recognised through workplan_runs ----
const parent = agent.fresh('all', 'auto', '', { owner: admin.id });
W.start(parent, 'plan-one');
db.prepare("UPDATE conversations SET switches = '{}' WHERE id = ?").run(parent); // no marker: like a chat that started its plan before this feature
block = S.planBlock(parent);
ok(/Plan: plan-one/.test(block) && /plan-one\.md/.test(block) && /Run: running/.test(block), '(c) run of a 1.50 chat recognised');
ok(/1\. running/.test(block) && /4\. open/.test(block), '(c) state per item', block);
ok(Buffer.byteLength(block) <= 1500, '(c) block within 1.5 KB', String(Buffer.byteLength(block)));

// ---- #362: a chat opened with an API key of the same admin sees only plans of that key's chats ----
{
  const keyChat = agent.fresh('ask', '', '', { owner: admin.id, viaKey: 'k1' });
  ok(/Run: running/.test(S.toolStatus(none, 'plan-one')), '#362 control: another chat of the admin sees the run');
  ok(/No run of work plan "plan-one" that you may see/.test(S.toolStatus(keyChat, 'plan-one')), '#362 a key chat does not');
  db.prepare("UPDATE conversations SET via_key = 'k1' WHERE id = ?").run(parent);
  ok(/Run: running/.test(S.toolStatus(keyChat, 'plan-one')), '#362 it does see a run of its own key');
  db.prepare('UPDATE conversations SET via_key = NULL WHERE id = ?').run(parent);
}

// ---- (d) states: waiting for go, done, failed; at most 3 result lines, cut ----
const long = 'x'.repeat(400);
const set = (patch) => { const r = db.prepare('SELECT results, extra FROM workplan_runs WHERE parent = ?').get(parent); const e = JSON.parse(r.extra); Object.assign(e, patch.extra || {}); db.prepare('UPDATE workplan_runs SET results = ?, extra = ?, status = ? WHERE parent = ?').run(JSON.stringify(patch.results ?? JSON.parse(r.results)), JSON.stringify(e), patch.status || 'running', parent); };
set({ results: [0, 1, 2, 3].map((n) => ({ number: n, outcome: n === 3 ? 'failed' : 'done', rule: `${long}${n}` })), extra: { slots: [{ current: 4, sub: 'zz', wait: 'permission' }] } });
block = S.planBlock(parent);
ok(/4\. waiting for go/.test(block) && /3\. failed/.test(block) && /1\. done/.test(block), '(d) waiting for go / failed / done', block);
ok((block.match(/^[✓✗■?] item/gm) || []).length === 3 && !/item 4:/.test(block) && /item 1:/.test(block), '(d) only the last 3 result lines');
ok(!block.includes('x'.repeat(200)), '(d) result lines are cut');
ok(Buffer.byteLength(block) <= 1500, '(d) still within 1.5 KB', String(Buffer.byteLength(block)));
// a big plan falls back to the compact item list and stays in 1.5 KB
fs.writeFileSync(path.join(plans, 'plan-big.md'), `# Werkplan: big\n\n${Array.from({ length: 40 }, (_, i) => item(`item number ${i} with a fairly long title that goes on`)).join('')}`);
const big = agent.fresh('all', 'auto', '', { owner: admin.id });
W.start(big, 'plan-big');
ok(Buffer.byteLength(S.planBlock(big)) <= 1500 && /plan-big/.test(S.planBlock(big)), '(d) a 40-item plan stays within 1.5 KB', String(Buffer.byteLength(S.planBlock(big))));

// ---- (e) placement: behind the user turn, never in the system prompt; the system prompt is byte-identical ----
const before = instructions(parent);
const turn1 = await sayTurn(parent, 'which plan is this?', 1);
ok(turn1.startsWith('which plan is this?') && turn1.indexOf('[Work plan status') > 0 && /Plan: plan-one/.test(turn1), '(e) block comes after the user text', turn1.slice(0, 80));
set({ status: 'waiting', extra: { slots: [] }, results: [] });
const after = instructions(parent);
ok(before === after, '(e) system prompt is byte-identical when the state changes');
ok(!/plan-one/.test(before) && /Never answer "no plan"/.test(before), '(e) static rule yes, no state in the system prompt');
const argv = turns().find((t) => t.argv)?.argv.join('\u0000') || '';
ok(!/plan-one/.test(argv), '(e) the CLI system prompt has no plan state');
const turn2 = await sayTurn(parent, 'and now?', 2);
ok(/Run: waiting/.test(turn2) && !/Run: running/.test(turn2), '(e) the next turn has the new state');
ok(!/\[Work plan status/.test(db.prepare("SELECT group_concat(text) AS t FROM messages WHERE conversation = ? AND role = 'user'").get(parent).t || ''), '(e) the block is not stored in the visible user message');
const plain = await sayTurn(none, 'hello', 3);
ok(plain === 'hello', '(e) a chat without a plan gets exactly its text', JSON.stringify(plain).slice(0, 150));

// ---- (f) after compaction, restart + resume, model change, new session: built again from the database ----
// (compaction keeps the CLI session but drops old turns: the block of the next turn is built from the database, so it is there again)
db.prepare('UPDATE conversations SET sdk_session = NULL, model_choice = ? WHERE id = ?').run('opus', parent); // new session + model change
ok(/Plan: plan-one/.test(S.planBlock(parent)) && /Run: waiting/.test(S.planBlock(parent)), '(f) new session / other model: same block');
W.recover(); // restart + resume of the runs
ok(/Plan: plan-one/.test(S.planBlock(parent)), '(f) after restart + resume');

// ---- (g) the tool over the real socket, and the role check ----
const handle = await agent.startPermission({ socket: path.join(tmp, 'tool.sock') });
const ask = (conversation, args = {}) => new Promise((resolve) => {
  const p = spawn(process.execPath, [path.join(import.meta.dirname, 'permission-mcp.mjs')], { env: { ...process.env, STEWARD_CONVERSATION: conversation, STEWARD_SOCKET: path.join(tmp, 'tool.sock') } });
  let buf = '';
  p.stdout.on('data', (d) => { buf += d; const m = buf.split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((x) => x.id === 2); if (m) { p.kill(); resolve(m.result.content[0].text); } });
  p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'workplan_status', arguments: args } })}\n`);
});
const own = await ask(parent);
ok(/Plan: plan-one/.test(own) && /plan-one\.md/.test(own), '(g) tool: own plan over the socket', own.slice(0, 80));
ok(/No work plan is linked/.test(await ask(none)), '(g) tool: chat without a plan');
const userChat = agent.fresh('ask', 'auto', '', { owner: user.id });
const peek = await ask(userChat, { plan: 'plan-one' });
ok(/No run of work plan "plan-one" that you may see/.test(peek), '(g) a user does not see the plan of an admin', peek);
const userParent = agent.fresh('ask', 'auto', '', { owner: user.id });
W.start(userParent, 'plan-two');
ok(/Plan: plan-two/.test(await ask(userParent)), '(g) a user sees the plan of their own chat');
ok(/Plan: plan-two/.test(await ask(userChat, { plan: 'plan-two' })), '(g) a user sees the run of their own other chat');
ok(/Plan: plan-two/.test(await ask(parent, { plan: 'plan-two' })), '(g) an admin sees every run');
ok(/Unknown|unknown/.test(await ask('no-such-chat')), '(g) unknown chat refused');
handle.close?.();

done();
