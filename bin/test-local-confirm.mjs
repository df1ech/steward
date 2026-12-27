// The local model: web_fetch, playground and memory writes ask once per chat (then run logged), web and memory search
// stay free, a denial asks again next time, and web_fetch is not offered at all when the web service is off.
// Usage: node bin/test-local-confirm.mjs   (throwaway database, own permission socket, no network)
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tempData, counter } from './fixtures/harness.mjs';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const tmp = tempData('local-confirm');
const SOCKET = path.join(tmp, 'run', 'perm.sock');
process.env.STEWARD_PERMISSION = SOCKET;
const { ok, done } = counter();

const agent = await import('../lib/agent.js');
const { LOCAL } = await import('../lib/agent/models.js');
const { TOOL, full } = await import('../lib/local-tools.js');
const server = await agent.startPermission({ socket: SOCKET });

const asked = [];
agent.subscribe((e) => { if (e.kind === 'permission') asked.push(e.data); });
const chat = agent.fresh('ask', LOCAL, '', {});
const other = agent.fresh('ask', LOCAL, '', {});

let seq = 0;
// One permission request over the socket; `answer` (true/false) answers the dialog if one opens.
function request(conversation, tool, input, answer) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    const before = asked.length;
    const c = net.connect(SOCKET);
    let buf = '';
    let poll = null;
    c.on('data', (d) => {
      buf += d;
      if (!buf.includes('\n')) return;
      clearInterval(poll); // a request that got its answer must never answer the dialog of the next one
      c.end();
      resolve({ verdict: JSON.parse(buf).answer.behavior, asked: asked.length > before });
    });
    c.on('error', reject);
    c.write(JSON.stringify({ id, conversation, tool_name: full(tool), input }) + '\n');
    poll = setInterval(() => {
      if (asked.length <= before) return;
      clearInterval(poll);
      agent.decision(asked[asked.length - 1].id, answer, null, 'test');
    }, 20);
    setTimeout(() => clearInterval(poll), 3000);
  });
}

const fetch1 = await request(chat, TOOL.fetch, { url: 'https://example.org/' }, true);
ok(fetch1.asked && fetch1.verdict === 'allow', 'first web_fetch in a chat asks', JSON.stringify(fetch1));
const fetch2 = await request(chat, TOOL.fetch, { url: 'https://example.org/2' }, false);
ok(!fetch2.asked && fetch2.verdict === 'allow', 'second web_fetch in the same chat runs without asking', JSON.stringify(fetch2));
const fetchOther = await request(other, TOOL.fetch, { url: 'https://example.org/' }, false);
ok(fetchOther.asked && fetchOther.verdict === 'deny', 'another chat asks again (and a denial denies)', JSON.stringify(fetchOther));
const fetchOther2 = await request(other, TOOL.fetch, { url: 'https://example.org/' }, true);
ok(fetchOther2.asked && fetchOther2.verdict === 'allow', 'after a denial the next call asks again', JSON.stringify(fetchOther2));

const pg1 = await request(chat, TOOL.playground, { command: 'id' }, true);
const pg2 = await request(chat, TOOL.playground, { command: 'id' }, false);
ok(pg1.asked && !pg2.asked && pg2.verdict === 'allow', 'playground: asks once per chat', JSON.stringify([pg1, pg2]));

const rem = await request(chat, TOOL.remember, { subject: 'x', text: 'y' }, true);
const forget = await request(chat, TOOL.forget, { id: 1 }, false);
const link = await request(chat, TOOL.link, { source: 'a', relation: 'b', to: 'c' }, false);
ok(rem.asked && !forget.asked && !link.asked && forget.verdict === 'allow', 'memory writes: one confirmation covers remember/forget/link', JSON.stringify([rem, forget, link]));

const search = await request(other, TOOL.search, { question: 'x' }, false);
const searchMem = await request(other, TOOL.searchMemory, { question: 'x' }, false);
ok(!search.asked && search.verdict === 'allow' && !searchMem.asked && searchMem.verdict === 'allow', 'web search and memory search stay free (logged only)');

const sw = agent.switchesOf(chat);
ok(JSON.stringify([...(sw.localConfirmed || [])].sort()) === '["memory-write","playground","web-fetch"]', 'the confirmations are kept per chat', JSON.stringify(sw.localConfirmed));
agent.setSwitches(other, { localConfirmed: ['web-fetch', 'playground'] });
ok(!(agent.switchesOf(other).localConfirmed || []).includes('playground'), 'the switches API cannot fake a confirmation');

// #757: plan mode. Memory is not written, every playground command is asked, also after the group was confirmed; reading stays.
{
  agent.setLevel(chat, 'plan');
  for (const [tool, input] of /** @type {[string, object][]} */ ([[TOOL.remember, { subject: 'x', text: 'y' }], [TOOL.forget, { id: 1 }], [TOOL.link, { source: 'a', relation: 'b', to: 'c' }]])) {
    for (const [what, id] of [['confirmed before', chat], ['a new chat', agent.fresh('plan', LOCAL, '', {})]]) {
      const r = await request(id, tool, input, true);
      ok(!r.asked && r.verdict === 'deny', `plan mode, ${what}: ${tool} is refused`, JSON.stringify(r));
    }
  }
  const [first, second] = [await request(chat, TOOL.playground, { command: 'id' }, true), await request(chat, TOOL.playground, { command: 'id' }, false)];
  ok(first.asked && first.verdict === 'allow' && second.asked && second.verdict === 'deny', 'plan mode: every playground command is asked', JSON.stringify([first, second]));
  const free = [await request(chat, TOOL.search, { question: 'x' }, false), await request(chat, TOOL.searchMemory, { question: 'x' }, false), await request(chat, TOOL.fetch, { url: 'https://example.org/' }, false)];
  ok(free.every((r) => !r.asked && r.verdict === 'allow'), 'plan mode: searching and a confirmed web_fetch go on', JSON.stringify(free));
  const planned = agent.fresh('plan', LOCAL, '', {});
  await request(planned, TOOL.playground, { command: 'id' }, true);
  agent.setLevel(planned, 'ask');
  ok((await request(planned, TOOL.playground, { command: 'id' }, false)).asked, 'an allow in plan mode confirms nothing for later');
  agent.setLevel(chat, 'ask');
  ok(!(await request(chat, TOOL.playground, { command: 'id' }, false)).asked, 'after plan mode the confirmation counts again');
}

// #668: the local model has none of Steward's own tools: not in its list, no permission, and no answer when it asks anyway.
{
  const { chatInfo, mayRead } = await import('../lib/chat-info.js');
  const { keepV } = await import('../lib/agent/messages.js');
  const { db } = await import('../lib/db.js');
  const { makeUser } = await import('./fixtures/harness.mjs');
  const admin = makeUser(db, 'local-admin', 'admin').id;
  const secret = agent.fresh('ask', '', '', {}), claude = agent.fresh('ask', '', '', {});
  for (const id of [secret, claude, chat]) db.prepare('UPDATE conversations SET owner_user_id = ? WHERE id = ?').run(admin, id);
  keepV(secret, 'user', 'the alarm code of the shed is 4711');
  ok(mayRead(claude, secret) && /4711/.test(chatInfo(claude, { chat: secret })), 'a Claude chat of the administrator reads another chat');
  ok(!mayRead(chat, secret) && !/4711/.test(chatInfo(chat, { chat: secret })) && mayRead(chat, chat), 'the local model does not, only its own');
  const send = (frame) => new Promise((resolve, reject) => {
    const c = net.connect(SOCKET);
    c.on('error', reject);
    c.on('data', (d) => { c.end(); resolve(JSON.parse(String(d)).answer); });
    c.write(`${JSON.stringify({ id: ++seq, ...frame })}\n`);
  });
  const OPS = [['chat_info', { chat: secret }], ['chat_info', { chat: chat }], ['workplan_status', { plan: 'x' }], ['workplan_status', {}], ['workplan_subreport', { sub: secret }], ['workplan_control', { sub: secret, action: 'stop' }], ['workplan_edit', { op: 'view' }],
    ['schedule_task', { name: 'x', assignment: 'y', kind: 'once' }], ['offer_file', { path: 'x' }]];
  for (const [op, input] of OPS) {
    const [verdict, answer] = [await send({ conversation: chat, tool_name: `mcp__steward__${op}`, input }), await send({ conversation: chat, op, input })];
    ok(verdict.behavior === 'deny' && answer === verdict.message && !/4711/.test(answer), `the local model gets no ${op} ${JSON.stringify(Object.keys(input))}`, JSON.stringify([verdict, answer]).slice(0, 120));
  }
  ok(/4711/.test(await send({ conversation: claude, op: 'chat_info', input: { chat: secret } })), 'the same over the socket for a Claude chat');
  const permission = await import('../lib/permission.js');
  const toolsOf = (options) => {
    const { command, args, env } = JSON.parse(fs.readFileSync(options.mcpConfig, 'utf8')).mcpServers.steward;
    const out = execFileSync(command, args, { env: { ...process.env, ...env }, input: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n', encoding: 'utf8' });
    return JSON.parse(out).result.tools.map((x) => x.name);
  };
  ok(JSON.stringify([toolsOf(permission.cliOptions(chat, { local: true })), toolsOf(permission.cliOptions(null, { deny: true, local: true }))]) === '[["question"],["question"]]', 'its tool list has the permission tool only, in a turn and in a side question');
  ok(toolsOf(permission.cliOptions(claude)).includes('chat_info') && toolsOf(permission.cliOptions(null, { deny: true })).includes('chat_info'), 'a Claude chat keeps them');
}

await server.close?.();

// web.active = false: web_fetch (and web_search) are not in the tool list and a direct call is refused.
const cfg = fs.mkdtempSync(path.join(os.tmpdir(), 'local-confirm-cfg-'));
for (const f of fs.readdirSync(path.join(HERE, 'fixtures', 'config'))) fs.copyFileSync(path.join(HERE, 'fixtures', 'config', f), path.join(cfg, f));
const toml = path.join(cfg, 'steward.toml');
fs.writeFileSync(toml, fs.readFileSync(toml, 'utf8').replace('[web]\n', '[web]\nenabled = false\n'));
const probe = `const m = await import(${JSON.stringify(path.join(HERE, '..', 'lib', 'web-mcp.mjs'))});
const r = await m.callOn('web_fetch', { url: 'https://example.org/' });
console.log(JSON.stringify({ tools: m.TOOLS.map((t) => t.name), refused: r.error === true && /not configured/.test(r.text) }));`;
const run = (dir) => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', probe], { env: { ...process.env, STEWARD_CONFIG_DIR: dir, STEWARD_DATA: tmp }, encoding: 'utf8' }).trim().split('\n').pop());
const off = run(cfg);
ok(!off.tools.includes('web_fetch') && !off.tools.includes('web_search') && off.refused, 'web off: no web_fetch/web_search, a direct call is refused', JSON.stringify(off));
const on = run(path.join(HERE, 'fixtures', 'config'));
ok(on.tools.includes('web_fetch'), 'web on: web_fetch is offered', JSON.stringify(on.tools));

fs.rmSync(cfg, { recursive: true, force: true });
fs.rmSync(tmp, { recursive: true, force: true });
done();
