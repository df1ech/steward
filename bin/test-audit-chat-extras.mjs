// Audit 16 group 5: side question traffic, brake and cost (#522), steward-ask outcomes (#523), the emergency brake says
// what it dropped (#525), context card, task list and title search (#527).
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { tempData, counter, makeUser, chatApp, until } from './fixtures/harness.mjs';

const tmp = tempData('auditextra');
const fake = path.join(tmp, 'fake-claude.mjs');
fs.writeFileSync(fake, `#!/usr/bin/env node
import readline from 'node:readline';
const out = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
let first = true;
readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  const text = JSON.stringify(JSON.parse(line).message?.content ?? '');
  if (first) { first = false; out({ type: 'system', subtype: 'init', session_id: 's-' + process.pid, model: 'claude-fake', slash_commands: [], mcp_servers: [] }); }
  if (/SLOW/.test(text)) await new Promise((r) => setTimeout(r, 1500));
  if (/side question/.test(text)) for (let i = 0; i < 200; i++) out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'word ' } } });
  out({ type: 'assistant', uuid: 'a' + Date.now(), message: { id: 'm' + Date.now(), model: 'claude-fake', content: [{ type: 'text', text: 'word '.repeat(200) }], usage: { input_tokens: /FULL/.test(text) ? 900000 : 1, output_tokens: 1 } } });
  out({ type: 'result', subtype: 'success', total_cost_usd: 0.42, usage: { input_tokens: 1, output_tokens: 1 } });
});
`, { mode: 0o755 });
process.env.STEWARD_CLAUDE_BIN = fake;
process.env.STEWARD_PERMISSION = path.join(tmp, 'p.sock');
const { ok, done } = counter();

const { db, agent } = await chatApp();
const events = await import('../lib/agent/events.js');
const { sideQuestion } = await import('../lib/agent/oneshot.js');
const { ask, EXIT } = await import('../lib/ask-client.js');
const user = makeUser(db, 'alice', 'user');
const mine = () => agent.fresh('read', '', '', { owner: user.id, noOpen: true });
const count = (sql, ...a) => db.prepare(sql).pluck().get(...a);

// #522
const sent = [];
const off = events.subscribe((e) => { if (e.kind === 'side-question') sent.push(e.data); });
const a = mine();
sideQuestion(a, 'SLOW what is up?');
let second = '';
try { sideQuestion(a, 'again'); } catch (e) { second = e.message; }
ok(/still being answered/.test(second), 'a second side question in the same chat waits', second);
const others = [mine(), mine()];
for (const id of others) sideQuestion(id, 'SLOW too');
let fourth = '';
try { sideQuestion(mine(), 'one more'); } catch (e) { fourth = e.message; }
ok(/Too many/.test(fourth), 'and no more than three in total', fourth);
ok(await until(() => count('SELECT COUNT(*) FROM cost_log') === 3), 'each side question leaves a cost line', String(count('SELECT COUNT(*) FROM cost_log')));
ok(count('SELECT SUM(amount) FROM cost_log WHERE conversation = ?', a) === 0.42 && count('SELECT COUNT(*) FROM usage_turns WHERE conversation = ?', a) === 1, 'with the amount of the CLI');
await new Promise((r) => setTimeout(r, 100));
let free = true;
try { sideQuestion(a, 'free again?'); } catch { free = false; }
ok(free, 'after the answer the chat takes a new one');
const updates = sent.filter((x) => x.id === sent[0]?.id).length;
ok(updates >= 2 && updates < 30, 'the text is not sent per piece (200 pieces)', String(updates));
off();

// the model estimate of 'auto' is a cost too
const { choose } = await import('../lib/auto.js');
const e = mine();
await choose({ id: e, level: 'ask', effort: '' }, 'the garden, next week');
ok(count('SELECT COUNT(*) FROM cost_log WHERE conversation = ?', e) === 1, 'the estimate leaves a cost line');

// #523: the client
const run = async (answers) => {
  let n = 0, clock = 0;
  const fetch = async (url) => {
    if (String(url).endsWith('/api/hooks/ask')) return { ok: true, json: async () => ({ conversation: 'c1' }) };
    const x = answers[Math.min(n++, answers.length - 1)];
    if (x === 'down') throw new Error('fetch failed');
    if (x.http) return { ok: false, status: x.http, json: async () => ({ error: `HTTP ${x.http}` }) };
    return { ok: true, json: async () => x };
  };
  return ask({ url: 'https://s', key: 'k', level: 'read', timeoutS: 60 }, { prompt: 'q' }, { fetch, sleep: async () => { clock += 3000; }, now: () => clock });
};
let r = await run(['down', { http: 503 }, { done: true, status: 'done', answer: 'fine' }]);
ok(r.code === EXIT.ok && r.out === 'fine', 'a restart of Steward does not end the call', JSON.stringify(r));
r = await run([{ http: 404 }]);
ok(r.code === EXIT.failed, 'a refusal does');
r = await run(['down']);
ok(r.code === EXIT.timeout && /fetch failed/.test(r.err), 'a lasting gap ends at the time limit', JSON.stringify(r));
r = await run([{ done: true, status: 'error', answer: 'half' }]);
ok(r.code === EXIT.failed && !r.out && /half/.test(r.err), 'a broken-off answer is an error, the text goes to stderr', JSON.stringify(r));
r = await run([{ done: true, status: 'done', answer: '' }]);
ok(r.code === EXIT.failed, 'stopped without text: an error at once', JSON.stringify(r));

// #525
const b = mine();
agent.send(b, 'SLOW job');
agent.send(b, 'first waiting message');
agent.send(b, 'second waiting message');
agent.send(b, 'stop');
const note = db.prepare("SELECT text FROM messages WHERE conversation = ? AND role = 'system' AND text LIKE '%not sent%'").pluck().get(b) || '';
ok(/2 waiting/.test(note) && /first waiting message/.test(note) && /second waiting message/.test(note), 'the emergency brake says what it dropped', note);
await until(() => !agent.isBusy(b));

// #527
const { keepContext } = await import('../lib/agent/usage.js');
const c = mine();
db.prepare('UPDATE conversations SET switches = ? WHERE id = ?').run(JSON.stringify({ fullFrom: 900000 }), c);
keepContext(c, { input_tokens: 1 }, {});
ok(JSON.parse(db.prepare('SELECT context_info FROM conversations WHERE id = ?').pluck().get(c)).summarize === 900000, 'the context card shows the postponed threshold');
const { setTodos } = await import('../lib/agent/tasks.js');
setTodos(c, Array.from({ length: 130 }, (_, i) => ({ id: String(i), content: `t${i}`, status: 'pending' })));
const todos = JSON.parse(db.prepare('SELECT todos FROM conversations WHERE id = ?').pluck().get(c));
ok(todos.at(-1).content === 't129', 'the newest tasks stay', todos.at(-1).content);
const { chatInfo } = await import('../lib/chat-info.js');
const own = mine();
agent.rename(own, 'Status');
db.prepare('UPDATE conversations SET updated = 1 WHERE id = ?').run(own);
const bob = makeUser(db, 'bob', 'user');
for (let i = 0; i < 25; i++) agent.rename(agent.fresh('read', '', '', { owner: bob.id }), 'Status');
ok(chatInfo(c, { chat: 'Status' }).includes(own), 'an own chat is found behind many chats with the same title');
// #517: the internal /compact of a sub-chat keeps the forced choice
const sub = mine();
const forced = { model: 'claude-opus-5-6', effort: 'xhigh', why: 'item forces Opus', forced: true };
db.prepare("UPDATE conversations SET parent = ?, model_choice = 'auto', switches = ? WHERE id = ?").run(mine(), JSON.stringify({ atFull: 'compact', workplanChoice: forced }), sub);
agent.send(sub, 'FULL context');
const compacted = await until(() => count("SELECT COUNT(*) FROM messages WHERE conversation = ? AND text LIKE '%ummar%'", sub) > 0 && !agent.isBusy(sub));
await until(() => !agent.isBusy(sub), 2000);
const ran = db.prepare('SELECT auto_model, auto_effort FROM conversations WHERE id = ?').get(sub);
ok(compacted && ran.auto_model === forced.model && ran.auto_effort === 'xhigh', 'a /compact keeps the forced model and effort', JSON.stringify({ compacted, ...ran }));
done();
