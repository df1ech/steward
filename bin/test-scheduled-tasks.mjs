// Scheduled tasks from the chat and quiet runs (#117, #118, #121): one-time tasks in the configured zone, reminders
// without a chat, the [[silent]] answer that archives the chat without a notification, the overlap guard, and the
// schedule_task proposal over the real permission socket that is only saved after an admin confirms the card.
// No model call: the CLI is a fake that answers with the text in a file. Usage: node bin/test-scheduled-tasks.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { writeFakeClaude, useFakeClaude, until } from './fixtures/fake-claude.mjs';
import { counter, makeUser } from './fixtures/harness.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sched-tasks-'));
const answerFile = path.join(tmp, 'answer.txt');
fs.writeFileSync(answerFile, 'ok');
const fake = writeFakeClaude(tmp, { answerFile, turnsLog: path.join(tmp, 'turns.log') });
useFakeClaude(fake, tmp);
process.env.STEWARD_TIME_ZONE = 'Europe/Brussels';

const { ok, done } = counter();
const turns = () => (fs.existsSync(path.join(tmp, 'turns.log')) ? fs.readFileSync(path.join(tmp, 'turns.log'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

const X = await import('../lib/planning-extras.js');
const { db } = await import('../lib/db.js');
const agent = await import('../lib/agent.js');
const planning = await import('../lib/planning.js');
const proposals = await import('../lib/task-proposals.js');
const { roleHook } = await import('../lib/roles.js');
const auth = await import('../lib/auth.js');
const { hookOptions } = await import('./fixtures/harness.mjs');
const { default: Fastify } = await import('fastify');

// ---- lib/planning-extras.js: wall-clock time in a zone, also around the summer-time switches ----
const Z = 'Europe/Brussels';
ok(X.zonedToMs('2027-01-15T09:30', Z) === Date.UTC(2027, 0, 15, 8, 30), 'winter: 09:30 Brussels = 08:30 UTC');
ok(X.zonedToMs('2027-07-01T09:30', Z) === Date.UTC(2027, 6, 1, 7, 30), 'summer: 09:30 Brussels = 07:30 UTC');
ok(Number.isNaN(X.zonedToMs('2027-03-28T02:30', Z)), 'the hour skipped at the spring switch does not exist');
ok(X.zonedToMs('2027-03-28 03:30', Z) === Date.UTC(2027, 2, 28, 1, 30), 'a space instead of T is accepted');
ok(Number.isNaN(X.zonedToMs('2027-02-30T10:00', Z)) && Number.isNaN(X.zonedToMs('tomorrow', Z)), 'impossible dates and free text are refused');
ok(X.msToZoned(Date.UTC(2027, 6, 1, 7, 30), Z) === '2027-07-01T09:30', 'msToZoned is the inverse');
const now = Date.now();
ok(X.onceAt(now - 3600e3, Z, now).error && X.onceAt(now + 400 * 86400e3, Z, now).error && X.onceAt(now + 60e3, Z, now).at === now + 60e3, 'onceAt: past and >1 year refused, near future accepted');
ok(X.isSilent('[[silent]]') && X.isSilent(' `[[silent]]`. ') && !X.isSilent('[[silent]] but the disk is 91% full') && !X.isSilent(''), 'isSilent only for the bare marker');
ok(X.stillBusy('c1', () => true) && !X.stillBusy(null, () => true) && !X.stillBusy('c1', () => false), 'stillBusy');

// ---- once / notify_only / quiet in lib/planning.js ----
const admin = makeUser(db, 'boss', 'admin');
const user = makeUser(db, 'pleb', 'user');
const later = X.msToZoned(Date.now() + 2 * 3600e3, Z);
const onceId = planning.make({ name: 'Contract', assignment: 'Cancel the energy contract', kind: 'once', at: later, level: 'read', notify_only: true });
const once = planning.get(onceId);
ok(once.kind === 'once' && once.at === X.zonedToMs(later, Z) && once.notify_only === 1, 'a one-time reminder is stored with its moment in ms');
ok(planning.list().find((p) => p.id === onceId).at_local === later, 'the list gives the moment back as local time for the form');
let threw = '';
try { planning.make({ name: 'Old', assignment: 'x', kind: 'once', at: '2001-01-01T10:00', level: 'read' }); } catch (e) { threw = e.message; }
ok(/already passed/.test(threw), 'a one-time task in the past is refused', threw);
try { threw = ''; planning.make({ name: 'Wild', assignment: 'x', kind: 'once', at: later, level: 'all' }); } catch (e) { threw = e.message; }
ok(/Level/.test(threw), 'a scheduled task can still never be Everything free', threw);
const chatsBefore = db.prepare('SELECT COUNT(*) AS n FROM conversations').get().n;
db.prepare('UPDATE plannings SET at = ? WHERE id = ?').run(Date.now() - 1000, onceId); // its moment is here
ok(planning.run(onceId) === null, 'a reminder run returns no chat');
ok(db.prepare('SELECT COUNT(*) AS n FROM conversations').get().n === chatsBefore, 'a reminder creates no chat');
ok(planning.get(onceId).active === 0 && planning.get(onceId).last > 0, 'a one-time task is switched off after its run');
planning.change(onceId, { at: X.msToZoned(Date.now() + 3 * 3600e3, Z), active: true });
ok(planning.get(onceId).last === null && planning.get(onceId).active === 1, 'a new moment lets a one-time task run again');
planning.change(onceId, { active: false });
ok(planning.get(onceId).active === 0, 'toggling keeps the stored moment valid');

// Quiet: the prompt asks for [[silent]]; that answer archives the chat and sends nothing.
fs.writeFileSync(answerFile, '[[silent]]');
const quietId = planning.make({ name: 'Disk check', assignment: 'Check the disks', kind: 'interval', hours: 24, level: 'read', model: '', quiet: true });
const quietChat = planning.run(quietId);
ok(await until(() => turns().length >= 1), 'the quiet task reached the CLI');
ok(turns().at(-1).startsWith('Check the disks') && turns().at(-1).includes('reply exactly [[silent]]'), 'the quiet suffix is appended');
ok(await until(() => db.prepare('SELECT archived FROM conversations WHERE id = ?').get(quietChat).archived === 1), 'a [[silent]] answer archives the chat');
ok(db.prepare("SELECT COUNT(*) AS n FROM events WHERE kind = 'planning' AND text LIKE '%nothing to report%'").get().n === 1, 'the quiet end is logged');
// A loud answer stays visible.
fs.writeFileSync(answerFile, 'Disk /dev/sda is 93% full.');
const loudChat = planning.run(quietId);
ok(await until(() => agent.lastAnswer(loudChat).includes('93%') && !agent.isBusy(loudChat)), 'the loud run finished');
ok(db.prepare('SELECT archived FROM conversations WHERE id = ?').get(loudChat).archived === 0, 'an answer with content is not archived');
// A normal chat (not a scheduled task) answering the marker is not archived.
fs.writeFileSync(answerFile, '[[silent]]');
const plain = agent.fresh('ask', '', '', { owner: admin.id });
agent.send(plain, 'say the marker');
ok(await until(() => agent.lastAnswer(plain) === '[[silent]]' && !agent.isBusy(plain)), 'the plain chat finished');
await new Promise((r) => setTimeout(r, 100));
ok(db.prepare('SELECT archived FROM conversations WHERE id = ?').get(plain).archived === 0, 'only scheduled-task chats are archived quietly');

// Overlap guard: while the previous chat is busy the scheduler skips, a manual run is refused.
process.env.FAKE_DELAY_MS = '1500';
fs.writeFileSync(answerFile, 'slow');
const slowId = planning.make({ name: 'Slow', assignment: 'Take your time', kind: 'interval', hours: 1, level: 'read', model: '' });
const first = planning.run(slowId);
ok(await until(() => agent.isBusy(first)), 'the first run is busy');
ok(planning.run(slowId, { skipBusy: true }) === null, 'the scheduler skips a task whose previous run is busy');
threw = '';
try { planning.run(slowId); } catch (e) { threw = e.message; }
ok(/still busy/.test(threw), 'a manual run during a busy run is refused', threw);
ok(db.prepare('SELECT last_conversation FROM plannings WHERE id = ?').get(slowId).last_conversation === first, 'no second chat was made');
ok(await until(() => !agent.isBusy(first), 8000), 'the slow run ends');
delete process.env.FAKE_DELAY_MS;

// #659: the level comes from the stored row again at every run. A row that another process rewrote never gives a level the form
// would have refused, and no run gets the default level of a new chat either. [stored level, level of the run]
{
  const { setSetting } = await import('../lib/db.js');
  setSetting('default_level', 'read');
  const reported = () => db.prepare("SELECT COUNT(*) AS n FROM events WHERE kind = 'security' AND text LIKE 'Scheduled task%changed outside Steward%'").get().n;
  const id = planning.make({ name: 'Morning', assignment: 'Look around', kind: 'daily', time: '07:00', days: [1], level: 'read' });
  for (const [stored, expected] of [['all', 'ask'], ['ALL', 'ask'], ['', 'ask'], ['everything', 'ask'], ['constructor', 'ask'], ['ask', 'ask'], ['read', 'read'], ['plan', 'plan']]) {
    db.prepare('UPDATE plannings SET level = ?, last_conversation = NULL WHERE id = ?').run(stored, id);
    const before = reported(), chat = planning.run(id);
    const level = db.prepare('SELECT level FROM conversations WHERE id = ?').get(chat).level, refused = stored !== expected;
    ok(level === expected && planning.get(id).level === expected && reported() === before + (refused ? 1 : 0), `stored level "${stored}": the run gets ${expected}${refused ? ', the row too, and it is reported' : ''}`, `${level} ${planning.get(id).level} ${reported() - before}`);
    await until(() => !agent.isBusy(chat));
  }
  planning.remove(id);
}

// ---- #117: schedule_task over the real socket → pending card → confirm ----
const handle = await agent.startPermission({ socket: path.join(tmp, 'tool.sock') });
const tool = (conversation, args) => new Promise((resolve) => {
  const p = spawn(process.execPath, [path.join(import.meta.dirname, 'permission-mcp.mjs')], { env: { ...process.env, STEWARD_CONVERSATION: conversation, STEWARD_SOCKET: path.join(tmp, 'tool.sock') } });
  let buf = '';
  p.stdout.on('data', (d) => { buf += d; const m = buf.split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((x) => x.id === 2); if (m) { p.kill(); resolve(m.result.content[0].text); } });
  p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'schedule_task', arguments: args } })}\n`);
});
const chat = agent.fresh('ask', '', '', { owner: admin.id });
const count = () => db.prepare('SELECT COUNT(*) AS n FROM plannings').get().n;
const before = count();
const said = await tool(chat, { name: 'Renew contract', assignment: 'Remind me to cancel the contract', kind: 'once', at: later, notify_only: true, owner: 99, active: false });
ok(/shown to the user as a card/.test(said), 'the tool answers that a card was shown', said);
ok(count() === before, 'nothing is saved before the user confirms');
const card = db.prepare("SELECT details FROM messages WHERE conversation = ? AND details LIKE '%taskProposal%'").get(chat);
const pid = card && JSON.parse(card.details).taskProposal;
ok(Boolean(pid), 'the chat got a system message with the card');
const stored = proposals.get(pid);
ok(stored.state === 'pending' && !('owner' in stored.data) && !('active' in stored.data), 'unknown fields from Claude are dropped');
ok(/Not proposed: .*Level/.test(await tool(chat, { name: 'x', assignment: 'y', kind: 'daily', time: '07:00', days: [1], level: 'all' })), 'a proposal at Everything free is refused at once');
ok(/Not proposed/.test(await tool(chat, { name: 'x', assignment: 'y', kind: 'once', at: 'next week' })), 'a malformed moment is refused at once');
ok(/Unknown/.test(await tool('no-such-chat', { name: 'x', assignment: 'y', kind: 'interval', hours: 2 })), 'an unknown chat is refused');

// The card routes: admin only (a user gets 403 even in their own chat), and no session = 401.
const app = Fastify();
app.addHook('preHandler', roleHook(hookOptions(auth, agent)));
proposals.routes(app);
await app.ready();
const call = (who, method, url) => app.inject({ method, url, payload: method === 'GET' ? undefined : {}, headers: { ...(who ? { cookie: who.cookie } : {}), 'content-type': 'application/json' } });
ok((await call(user, 'POST', `/api/task-proposals/${pid}/accept`)).statusCode === 403, 'a user cannot confirm a proposal (403)');
ok((await call(user, 'GET', `/api/task-proposals/${pid}`)).statusCode === 403, 'a user cannot read a proposal (403)');
ok((await call(null, 'POST', `/api/task-proposals/${pid}/accept`)).statusCode === 401, 'without a session: 401');
ok(count() === before, 'still nothing saved');
const shown = (await call(admin, 'GET', `/api/task-proposals/${pid}`)).json();
ok(shown.checked?.name === 'Renew contract' && shown.checked.notify_only === 1, 'the admin sees the checked fields of the card');
// #858: the card shows the wall clock of the site's time zone, so the server sends it along.
ok(/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(shown.checked?.at_local) && shown.checked.at_local === (await import('../lib/planning-extras.js')).msToZoned(shown.checked.at, (await import('../lib/time.js')).TIME_ZONE), 'the card carries the moment in the time zone of the site', shown.checked?.at_local);
const yes = await call(admin, 'POST', `/api/task-proposals/${pid}/accept`);
ok(yes.statusCode === 200 && yes.json().state === 'accepted' && planning.get(yes.json().planning)?.name === 'Renew contract', 'confirming saves the scheduled task');
ok(count() === before + 1, 'exactly one task saved');
ok((await call(admin, 'POST', `/api/task-proposals/${pid}/accept`)).statusCode === 400 && count() === before + 1, 'a second confirm is refused');
await tool(chat, { name: 'Other', assignment: 'z', kind: 'interval', hours: 6 });
const pid2 = JSON.parse(db.prepare("SELECT details FROM messages WHERE conversation = ? AND details LIKE '%taskProposal%' ORDER BY id DESC").get(chat).details).taskProposal;
ok((await call(admin, 'POST', `/api/task-proposals/${pid2}/reject`)).json().state === 'rejected' && count() === before + 1, 'dismissing saves nothing');
for (let i = 0; i < 6; i++) await tool(chat, { name: `Spam ${i}`, assignment: 'z', kind: 'interval', hours: 6 });
ok(db.prepare("SELECT COUNT(*) AS n FROM task_proposals WHERE conversation = ? AND state = 'pending'").get(chat).n === 5, 'at most 5 open proposals per chat');
handle.close?.();

// ---- #121: the memory tidy-up exists only as a form template (never saved or activated by itself) ----
const settingsJs = fs.readFileSync(path.join(import.meta.dirname, '..', 'public', 'js', 'settings.js'), 'utf8');
ok(/geheugen: \{[^}]*level: 'plan'[^}]*quiet: true[^}]*active: false/.test(settingsJs), 'the memory template is plan level, quiet and inactive');
ok(!planning.list().some((p) => /memory tidy/i.test(p.name)), 'no memory task was created');

await app.close();
done();
