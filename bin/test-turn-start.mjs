// The start of a turn (lib/agent/turn.js): a turn after a failed start is registered (#771), a refused message changes
// nothing (#779), a message while Steward stops waits for the next start (#775), and which sentences start a work plan
// (lib/agent/turn-finish.js, #773). Usage: node bin/test-turn-start.mjs
import './fixtures/env.mjs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { counter, planData, until } from './fixtures/harness.mjs';
import { chatEngine } from './fixtures/chat-engine.mjs';

const self = fileURLToPath(import.meta.url);

// ---------- the next start of Steward: the stored queue of the first process ----------
if (process.argv[2] === 'next-start') {
  const { retrieve } = await import('../lib/agent.js');
  const { restore } = await import('../lib/send-queue.js');
  const id = process.argv[3];
  restore();
  const texts = (role) => retrieve(id).messages.filter((m) => m.role === role).map((m) => m.text);
  await until(() => texts('assistant').length > 1);
  console.log(JSON.stringify({ user: texts('user'), answers: texts('assistant') }));
  process.exit(0);
}

const { tmp } = planData('turn-start');
const { ok, done } = counter();
const { db, agent, cli, state, msgs, idle, row } = await chatEngine(tmp, { FAKE_SLOW_MS: '600' });
const { finish, cacheHead, markFull, openFull } = await import('../lib/agent/state.js');
await import('../lib/send-queue.js'); // stores the queues, as in server.js
const { isStartAssignment } = await import('../lib/agent/turn-finish.js');
const chat = () => agent.fresh('all', '');
const texts = (id, role) => msgs(id, role).map((m) => m.text);

// ---------- #771 ----------
db.exec("CREATE TRIGGER no_boom BEFORE INSERT ON messages WHEN NEW.role = 'user' AND NEW.text LIKE 'BOOM%' BEGIN SELECT RAISE(ABORT, 'disk full'); END");
for (const [name, bad] of /** @type {[string, string[]][]} */ ([['one failed start', ['BOOM 1']], ['two failed starts in a row', ['BOOM 1', 'BOOM 2']]])) {
  const id = chat();
  agent.send(id, 'SLOW first');
  for (const t of bad) agent.send(id, t);
  agent.send(id, 'SLOW last');
  ok(await until(() => texts(id, 'user').includes('SLOW last')), `#771 ${name}: the message behind it runs`);
  ok(Boolean(state(id).turn), `#771 ${name}: its turn is registered`);
  const turn = state(id).turn;
  await turn;
  ok(texts(id, 'assistant').includes('ANSWER:SLOW last') && await until(() => idle(id)), `#771 ${name}: waiting for the turn waits for the answer`, JSON.stringify(texts(id, 'assistant')));
}
{
  const id = chat();
  agent.send(id, 'BOOM alone');
  ok(await until(() => !state(id).turn) && agent.statusOf(id) === 'error', '#771 a failed start with nothing behind it ends in an error, without a turn left over');
}

// ---------- #779 ----------
{
  const parent = chat(), fork = chat();
  db.prepare('UPDATE conversations SET parent = ?, switches = ? WHERE id = ?').run(parent, '{"fork":{"status":"done"}}', fork);
  const plain = chat();
  const tooMany = Array.from({ length: 11 }, () => ({ name: 'a', data: 'eA==' }));
  for (const [name, id, text, files] of /** @type {[string, string, any, any[]][]} */ ([
    ['an empty text', plain, '', []], ['only spaces', plain, ' \n\t ', []], ['no text at all', plain, undefined, []],
    ['too many attachments', plain, 'x', tooMany], ['an empty attachment', plain, 'x', [{ name: 'a', data: '' }]], ['a read-only fork', fork, 'x', []],
  ])) {
    markFull(id, 1000); cacheHead.set(id, 'HEAD');
    let why = '';
    try { agent.send(id, text, files); } catch (e) { why = e.message; }
    ok(why && openFull().some((x) => x.conversation === id) && cacheHead.get(id) === 'HEAD', `#779 ${name}: refused, and the "context full" question stays open`, why);
  }
  cacheHead.delete(plain); cacheHead.delete(fork);
  agent.send(plain, 'an answer');
  ok(!openFull().some((x) => x.conversation === plain), '#779 a real message closes it');
  await until(() => idle(plain));
}

// ---------- #773 ----------
for (const t of ['go', 'Go!', 'go.', 'ok go', 'ja, go ahead', 'go ahead with the plan', 'go for it', 'go, start maar', 'go voor 2.03', 'je hebt mijn go', 'you have my go',
  'start', 'start maar', 'start het plan', 'ok, start the plan', 'begin', 'begin maar met punt 1', 'please begin', 'keep the plan as it is and start', 'you may start now', 'voer uit', 'voer het plan uit', 'run it', 'run the plan', 'run now'])
  ok(isStartAssignment(t), `#773 start: "${t}"`);
for (const t of ['go back to the previous version', 'go through the plan with me', 'go over the items once more', 'go to item 3', 'go into detail on item 2', 'go deeper into item 4', 'go check the logs first', 'go look at the report', 'go and read the report', 'ok, go back one step', 'go terug naar de vorige versie', 'go naar punt 3',
  'the start of point 3 is unclear', 'verplaats de start naar punt 2', 'zet dat aan het begin', 'move it to the beginning', 'put that at the start', 'an early start is better', 'het begin klopt niet', 'the whole start is wrong', 'from start to finish it takes an hour', 'look at bin/start.sh', 'pas start.sh aan', 'the cold-start is slow', 'rename start_date', 'run it through the linter', 'run this past me first'])
  ok(!isStartAssignment(t), `#773 no start: "${t}"`);

// ---------- #775 (last: this process counts as stopping from here on) ----------
{
  const quiet = chat(), busy = chat();
  agent.send(quiet, 'before');
  await until(() => idle(quiet));
  agent.send(busy, 'SLOW busy');
  await until(() => cli.processOf(busy)?.init);
  await cli.processOf(quiet)?.close();
  finish();
  const r = agent.send(quiet, 'during the stop');
  const r2 = agent.send(busy, 'behind the turn');
  await new Promise((r3) => setTimeout(r3, 300));
  ok(r.inQueue === true && !cli.processOf(quiet)?.alive, '#775 a message while Steward stops starts no process', JSON.stringify(r));
  ok(!texts(quiet, 'user').includes('during the stop') && row(quiet).turn === null, '#775 it is not in the chat as if it had been sent');
  const stored = (id) => db.prepare('SELECT entry FROM sendq_items WHERE conversation = ? ORDER BY pos').pluck().all(id).map((e) => JSON.parse(e).text);
  ok(stored(quiet).join() === 'during the stop' && r2.inQueue && stored(busy).join() === 'behind the turn', '#775 it is in the stored queue, like a message behind a running turn', JSON.stringify([stored(quiet), stored(busy)]));
  await cli.processOf(busy)?.stop();
  const next = spawnSync(process.execPath, [self, 'next-start', quiet], { encoding: 'utf8', env: { ...process.env, STEWARD_PERMISSION: path.join(tmp, 'p2.sock') }, timeout: 30_000 });
  let after = { user: [], answers: [] };
  try { after = JSON.parse(next.stdout.trim().split('\n').pop()); } catch { /* reported below */ }
  ok(after.user.at(-1) === 'during the stop' && after.answers.at(-1) === 'ANSWER:during the stop', '#775 the next start of Steward sends it', next.stdout.slice(-300) + next.stderr.slice(-300));
}
done();
