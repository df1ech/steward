#!/usr/bin/env node
// AskUserQuestion (#89): offered to the CLI only in interactive main chats, never in work plan subchats, unattended runs,
// scheduled tasks, the local model or single-turn calls; a request that arrives anyway is refused; a person's answers
// come back as updatedInput.answers and invalid answers keep the card open.
// Usage: node bin/test-ask-user.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempData, counter } from './fixtures/harness.mjs';

const tmp = tempData('ask-user');
const fake = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-claude-control.mjs');
const ARGS = path.join(tmp, 'args.log');
const SOCKET = path.join(tmp, 'perm.sock');
process.env.STEWARD_CLAUDE_BIN = fake;
process.env.STEWARD_PERMISSION = SOCKET;
process.env.STEWARD_INACTIVE_MS = '60000';
process.env.FAKE_ARGS = ARGS;
const { ok, done } = counter();
async function until(check, limit = 8000) {
  for (const start = Date.now(); Date.now() - start < limit; await new Promise((r) => setTimeout(r, 25))) if (check()) return true;
  return false;
}

const { db } = await import('../lib/db.js');
const agent = await import('../lib/agent.js');
const { LOCAL } = await import('../lib/agent/models.js'); // the real stored value; a hand-typed one hid #195
const { askAllowed, disallowedFor, questionsOf, withAnswers } = await import('../lib/agent/ask-user.js');
await agent.startPermission({ socket: SOCKET });

const QUESTIONS = { questions: [
  { question: 'Which database?', header: 'DB', multiSelect: false, options: [{ label: 'SQLite', description: 'file' }, { label: 'Postgres', description: 'server' }] },
  { question: 'Which extras?', header: 'Extras', multiSelect: true, options: [{ label: 'Cache' }, { label: 'Queue' }] },
] };

// ---------- who may ask ----------
const row = (id) => db.prepare('SELECT * FROM conversations WHERE id = ?').get(id);
const main = agent.fresh('ask', '');
const sub = agent.fresh('ask', '');
db.prepare('UPDATE conversations SET parent = ? WHERE id = ?').run(main, sub);
const point = agent.fresh('ask', '');
db.prepare('UPDATE conversations SET plan_point = 3 WHERE id = ?').run(point);
const scheduled = agent.fresh('read', '', '', { planning: 'plan-1' });
const unattendedMain = agent.fresh('ask', '');
agent.setSwitches(unattendedMain, { fullSelf: true });
const local = agent.fresh('ask', '');
db.prepare("UPDATE conversations SET model_choice = ? WHERE id = ?").run(LOCAL, local);

ok(askAllowed(row(main)) === true, 'an interactive main chat may ask');
ok(askAllowed(row(sub)) === false, 'a work plan subchat may not ask');
ok(askAllowed(row(point)) === false, 'a chat on a work plan point may not ask');
ok(askAllowed(row(scheduled)) === false, 'a scheduled task may not ask');
ok(askAllowed(row(unattendedMain)) === false, 'the main chat of an unattended run (fullSelf) may not ask');
ok(askAllowed(row(local)) === false, 'a chat on the local model may not ask');
ok(disallowedFor(row(local)).includes('AskUserQuestion'), 'a local-model chat has AskUserQuestion disallowed');
ok(askAllowed(null) === false, 'an unknown chat may not ask');
ok(!disallowedFor(row(main)).includes('AskUserQuestion') && disallowedFor(row(sub)).includes('AskUserQuestion'), 'disallowedFor lists the tool only where it is off');
ok(JSON.stringify(disallowedFor(row(main), ['WebFetch'])) === '["WebFetch"]', 'other tools are kept');

// ---------- what the CLI is started with ----------
const lastArgs = () => JSON.parse(fs.readFileSync(ARGS, 'utf8').trim().split('\n').pop());
const disallowedIn = (a) => a[a.indexOf('--disallowed-tools') + 1] || '';
const turnArgs = async (id) => { fs.writeFileSync(ARGS, ''); agent.send(id, 'hello'); await until(() => fs.readFileSync(ARGS, 'utf8').trim()); await until(() => agent.statusOf(id) === 'done'); return lastArgs(); };
ok(!/AskUserQuestion/.test(disallowedIn(await turnArgs(main))), 'the CLI of an interactive main chat is NOT told to disallow the tool');
ok(/AskUserQuestion/.test(disallowedIn(await turnArgs(sub))), 'the CLI of a work plan subchat disallows the tool');
ok(/AskUserQuestion/.test(disallowedIn(await turnArgs(scheduled))), 'the CLI of a scheduled task disallows the tool');
ok(/AskUserQuestion/.test(disallowedIn(await turnArgs(unattendedMain))), 'the CLI of an unattended run disallows the tool');
fs.writeFileSync(ARGS, '');
agent.sideQuestion(main, 'what is this?');
await until(() => fs.readFileSync(ARGS, 'utf8').trim());
ok(/AskUserQuestion/.test(disallowedIn(lastArgs())), 'a side question (single turn) disallows the tool');
const { localOptions } = await import('../lib/agent/local.js');
ok(localOptions({}, {}, null).disallowedTools.includes('AskUserQuestion'), 'the local-model options disallow the tool');

// ---------- the request reaches decide(): refused where nobody can answer ----------
const asked = [];
agent.subscribe((e) => { if (e.kind === 'permission') asked.push(e.data); });
let seq = 0;
function request(conversation, onAsk = null) {
  return new Promise((resolve, reject) => {
    const before = asked.length;
    const c = net.connect(SOCKET);
    let buf = '', poll = null;
    c.on('data', (d) => { buf += d; if (buf.includes('\n')) { clearInterval(poll); c.end(); resolve(JSON.parse(buf).answer); } });
    c.on('error', reject);
    c.write(`${JSON.stringify({ id: ++seq, conversation, tool_name: 'AskUserQuestion', input: QUESTIONS })}\n`);
    if (onAsk) poll = setInterval(() => { if (asked.length > before) { clearInterval(poll); onAsk(asked[asked.length - 1]); } }, 10);
  });
}
for (const [name, id] of [['a work plan subchat', sub], ['a scheduled task', scheduled], ['an unattended run', unattendedMain], ['the local model', local]]) {
  const answer = await request(id);
  ok(answer.behavior === 'deny' && /cannot ask/.test(answer.message), `a question from ${name} is refused at once`, JSON.stringify(answer).slice(0, 80));
}
ok(asked.length === 0, 'no card was opened for any refused question');
const empty = await new Promise((resolve) => { const c = net.connect(SOCKET); let b = ''; c.on('data', (d) => { b += d; if (b.includes('\n')) { c.end(); resolve(JSON.parse(b).answer); } }); c.write(`${JSON.stringify({ id: 99, conversation: main, tool_name: 'AskUserQuestion', input: { questions: [] } })}\n`); });
ok(empty.behavior === 'deny', 'a question without questions is refused');

// ---------- the card and the answers ----------
const level = (id, l) => db.prepare('UPDATE conversations SET level = ? WHERE id = ?').run(l, id);
level(main, 'all'); // even on Everything free a question still needs a person
/** @type {any} */
let seen = null;
const answered = request(main, (card) => {
  seen = card;
  try { agent.decision(card.id, true, null, 'tester', { answers: { 'Which database?': 'SQLite' } }); } catch (e) { seen.firstError = e.message; }
  agent.decision(card.id, true, null, 'tester', { answers: { 'Which database?': 'SQLite', 'Which extras?': ['Cache', 'Queue'] } });
});
const answer = await answered;
ok(seen?.tool === 'AskUserQuestion' && seen.questions?.length === 2 && seen.questions[1].multiSelect === true, 'the card carries the parsed questions', JSON.stringify(seen?.questions || '').slice(0, 60));
ok(/Answer every question/.test(seen?.firstError || ''), 'answering only some of the questions throws and keeps the card open');
ok(answer.behavior === 'allow' && answer.updatedInput.answers['Which database?'] === 'SQLite' && answer.updatedInput.answers['Which extras?'] === 'Cache, Queue', 'the answers come back as updatedInput.answers (multi-select joined)', JSON.stringify(answer.updatedInput?.answers));
ok(answer.updatedInput.questions.length === 2, 'the original questions stay in the input');
ok(agent.retrieve(main).messages.some((m) => m.role === 'system' && /Answered: SQLite/.test(m.text)), 'a system line records the answer');
ok(agent.statusOf(main) !== 'waiting', 'the chat is no longer waiting');

const other = await request(main, (card) => agent.decision(card.id, true, null, 'tester', { answers: { 'Which database?': 'MariaDB please', 'Which extras?': 'Cache' } }));
ok(other.updatedInput.answers['Which database?'] === 'MariaDB please', 'a free "Other" text is accepted as the answer');
const skipped = await request(main, (card) => agent.decision(card.id, false, null, 'tester'));
ok(skipped.behavior === 'deny' && /not to answer/.test(skipped.message), 'skipping the question denies it with a text for Claude');

// ---------- negatives ----------
const threw = (fn) => { try { fn(); return ''; } catch (e) { return e.message; } };
ok(/one answer/.test(threw(() => withAnswers(QUESTIONS, { 'Which database?': ['SQLite', 'Postgres'], 'Which extras?': 'Cache' }))), 'two answers to a single-choice question are refused');
ok(/nothing to answer/.test(threw(() => withAnswers({}, {}))), 'an input without questions is refused');
ok(/Answer every/.test(threw(() => withAnswers(QUESTIONS, null))), 'no answers at all is refused');
ok(/Answer every/.test(threw(() => withAnswers(QUESTIONS, { 'Which database?': '  ', 'Which extras?': 'Cache' }))), 'a blank answer is refused');
const out = withAnswers(QUESTIONS, { 'Which database?': 'x'.repeat(5000), 'Which extras?': 'Cache', 'Not asked': 'injected' });
ok(out.answers['Which database?'].length === 2000 && !('Not asked' in out.answers), 'answers are capped and only the asked questions are kept');
ok(questionsOf({ questions: [{ question: 'q', options: [{ label: '' }, { label: 'ok' }] }, { question: '' }] }).length === 1, 'questions without text are dropped and blank options removed');
let rule = '';
await request(main, (card) => { rule = threw(() => agent.decision(card.id, true, 'all', 'tester', { answers: { 'Which database?': 'SQLite', 'Which extras?': 'Cache' } })); agent.decision(card.id, false, null, 'tester'); });
ok(/no rule/.test(rule), 'a question card can never grant a rule (e.g. Everything free)');
const notAsk = await new Promise((resolve) => {
  const before = asked.length;
  const c = net.connect(SOCKET);
  c.write(`${JSON.stringify({ id: 120, conversation: main, tool_name: 'Bash', input: { command: 'rm -rf /tmp/zzz-ask' } })}\n`);
  c.on('data', () => c.end());
  setTimeout(() => resolve(asked.length > before ? asked[asked.length - 1] : null), 300);
});
level(main, 'ask');
ok(notAsk === null, 'on Everything free an ordinary action still needs no card (unchanged)');
ok(threw(() => agent.decision(notAsk?.id || 'x', true, null, 'tester', { answers: { a: 'b' } })) === '' , 'decision on an unknown question stays false without throwing');
done();
