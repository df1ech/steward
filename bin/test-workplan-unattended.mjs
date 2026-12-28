// Unattended work plans ("Onbewaakt: ja"): the supervisor in lib/workplan.js decides instead of waiting for a user.
// Cases (a)-(i) of the unattended mode, on a temporary database with a simulated chat engine (no CLI).
// Usage: node bin/test-workplan-unattended.mjs
import './fixtures/env.mjs';
import { allowFreedoms } from './fixtures/freedoms.mjs';
import './fixtures/strict-clock.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mock } from 'node:test';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'unattended-'));
const plans = path.join(tmp, 'plans');
fs.mkdirSync(plans);
process.env.STEWARD_DATA = tmp; process.env.STEWARD_PERMISSION = path.join(tmp, 'p.sock');
allowFreedoms(process.env.STEWARD_DATA);
process.env.STEWARD_WORKPLANS = plans; process.env.STEWARD_REPORTS = path.join(tmp, 'reports');
process.env.STEWARD_MEASUREMENTS = path.join(tmp, 'metingen.csv');
process.env.STEWARD_WORKPLAN_PARALLEL = '1';
for (const k of ['STEWARD_SESSION_STOP', 'STEWARD_SESSION_SERIAL', 'STEWARD_LIMIT_SINCE']) delete process.env[k];
let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const { db } = await import('../lib/db.js');
const W = await import('../lib/workplan.js');
const agent = await import('../lib/agent.js');
const { call, turnListeners, permissions, setStatus, state: chatState } = await import('../lib/agent/state.js');
const { keep } = await import('../lib/agent/messages.js');

const sent = [], told = [], stopped = [];
W.inject({
  send: (sub, text) => { sent.push({ sub, text }); },
  stop: async (sub) => { stopped.push(sub); return true; },
  notifyHA: (title, text) => { told.push({ title, text }); },
});
W.init();
W.recover();

const item = (t, na) => `- [ ] ${t}\n  Na: ${na}\n  Last: klein (~0,1 M) · subchat\n  Machines: geen\n`;
const writePlan = (name, items, header = 'Onbewaakt: ja') => fs.writeFileSync(path.join(plans, `${name}.md`), `# Werkplan: ${name}\n\n${header}\n\n${items.map(([t, na]) => item(t, na)).join('')}`);
const startPlan = (name) => { const parent = agent.fresh('all', 'auto', ''); W.start(parent, name); return parent; };
const active = (parent) => W.state(parent)?.active || [];
const subOf = (parent, n) => active(parent).find((a) => a.point === n)?.sub;
const results = (parent) => JSON.parse(db.prepare('SELECT results FROM workplan_runs WHERE parent = ?').get(parent)?.results || '[]');
const runStatus = (parent) => db.prepare('SELECT status FROM workplan_runs WHERE parent = ?').get(parent)?.status;
const finish = (sub, text, info = {}) => { keep(sub, 'assistant', text); call(turnListeners, sub, { status: 'done', stopped: false, intern: false, full: null, ...info }); };
const messagesOf = (parent) => db.prepare('SELECT text FROM messages WHERE conversation = ?').all(parent).map((r) => r.text).join('\n');
// Everything after the assignment that started the item.
const sentTo = (sub) => sent.filter((x) => x.sub === sub).map((x) => x.text).slice(1);

// ---- (a) header: lint knows it, and it is read again on every use ----
{
  const { lintText } = W;
  const base = '- [ ] a\n  Na: geen\n  Last: klein (~1 M)\n  Machines: geen\n';
  ok(lintText(`# W\n\nOnbewaakt: ja\n\n${base}`).length === 0, '(a) header ja is accepted');
  ok(lintText(`# W\n\nOnbewaakt: nee\n\n${base}`).length === 0, '(a) header nee is accepted');
  const e = lintText(`# W\n\nOnbewaakt: misschien\n\n${base}`);
  ok(e.length === 1 && /Unattended/.test(e[0].message), '(a) a value other than yes/no is a lint error', JSON.stringify(e));
  ok(W.lintText(`# W\n\n${base}`).length === 0, '(a) no header is fine');
  writePlan('p-a', [['one', 'geen'], ['two', '1']], 'Onbewaakt: nee');
  const parent = startPlan('p-a');
  fs.writeFileSync(path.join(plans, 'p-a.md'), fs.readFileSync(path.join(plans, 'p-a.md'), 'utf8').replace('Onbewaakt: nee', 'Onbewaakt: ja'));
  const sub = subOf(parent, 1);
  finish(sub, 'Which of the two should I take?');
  await sleep(1300);
  ok(sentTo(sub).length === 1 && /Nobody answers/.test(sentTo(sub)[0]), '(a) a header changed during the run applies at the next decision', sentTo(sub).join('|').slice(0, 80));
  await W.stop(parent);
}

// ---- (b) full context: no waiting for the user ----
{
  writePlan('p-b', [['one', 'geen'], ['two', '1']]);
  const parent = startPlan('p-b');
  ok(agent.switchesOf(parent).fullSelf === true, '(b) the main chat gets "Decide myself when full"');
  const sub = subOf(parent, 1);
  finish(sub, 'done\nRESULTAAT: klaar fine', { full: 'question' });
  ok(results(parent).some((r) => r.number === 1 && r.outcome === 'done') && !!subOf(parent, 2), '(b) a full context does not wait: item 1 is judged, item 2 starts');
  ok(!/is waiting for you/.test(messagesOf(parent)), '(b) no ⏸ line for the user');
  writePlan('p-b2', [['one', 'geen']], 'Onbewaakt: nee');
  const p2 = startPlan('p-b2');
  agent.setSwitches(p2, { fullSelf: false });
  finish(subOf(p2, 1), 'done\nRESULTAAT: klaar fine', { full: 'question' });
  ok(W.state(p2)?.status === 'waiting_full', '(b) control: an attended plan still waits for the choice');
  await W.stop(parent); await W.stop(p2);
}

// ---- (c) permission question: refused automatically ----
{
  writePlan('p-c', [['one', 'geen']]);
  const parent = startPlan('p-c');
  const sub = subOf(parent, 1);
  let answer = /** @type {any} */ (null);
  permissions.set('t1', { conversation: sub, resolve: (a) => { answer = a; }, request: { tool: 'Bash', caption: 'rm -rf /tmp/x', machine: 'lokaal (CT 116)', input: {} } });
  setStatus(sub, 'waiting', 'waiting for approval');
  ok(answer?.behavior === 'deny' && /unattended/.test(answer?.message) && /FAILED/.test(answer?.message), '(c) the question is denied with the fixed text', JSON.stringify(answer));
  ok(!permissions.has('t1') && W.state(parent).status === 'running', '(c) nothing waits any more');
  writePlan('p-c2', [['one', 'geen']], 'Onbewaakt: nee');
  const p2 = startPlan('p-c2');
  const sub2 = subOf(p2, 1);
  let answer2 = null;
  permissions.set('t2', { conversation: sub2, resolve: (a) => { answer2 = a; }, request: { tool: 'Bash', caption: 'x', machine: 'm', input: {} } });
  setStatus(sub2, 'waiting', 'waiting');
  ok(answer2 === null && W.state(p2).status === 'waiting_permission', '(c) control: an attended plan keeps waiting for the user');
  permissions.delete('t2');
  await W.stop(parent); await W.stop(p2);
}

// ---- (d) usage limit: its own outcome, no escalation, the same subchat resumes after the reset ----
{
  writePlan('p-d', [['one', 'geen']]);
  const parent = startPlan('p-d');
  const sub = subOf(parent, 1);
  const subsBefore = db.prepare('SELECT COUNT(*) AS n FROM conversations WHERE parent = ?').get(parent).n;
  const now = Date.now();
  db.prepare('INSERT INTO limit_measurements (time, win, util, reset, tokens, source) VALUES (?,?,?,?,?,?)').run(now, 'five_hour', 0.5, now + 10 * 60_000, 0, 'usage');
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now });
  finish(sub, "You've hit your limit · resets 3pm", { status: 'error' });
  ok(results(parent).length === 0, '(d) the limit is not a result (no ✗)');
  ok(db.prepare('SELECT COUNT(*) AS n FROM conversations WHERE parent = ?').get(parent).n === subsBefore, '(d) no escalation subchat');
  ok(W.state(parent)?.active.length === 1 && runStatus(parent) === 'waiting', '(d) the item stays and the run waits', runStatus(parent));
  const before = sentTo(sub).length;
  mock.timers.tick(5 * 60_000);
  ok(sentTo(sub).length === before, '(d) nothing happens before the reset');
  mock.timers.tick(10 * 60_000 + 3 * 60_000);
  mock.timers.tick(2000);
  mock.timers.reset();
  ok(sentTo(sub).length === before + 1 && /usage limit has been reset/.test(sentTo(sub).at(-1)), '(d) the same subchat is resumed after the reset + margin', sentTo(sub).at(-1)?.slice(0, 60));
  db.exec('DELETE FROM limit_measurements');
  finish(sub, 'RESULTAAT: klaar after the limit');
  ok(results(parent).length === 1 && results(parent)[0].outcome === 'done' && !results(parent)[0].again, '(d) afterwards the item ends normally, not counted as a retry');
}

// ---- (d2) after a limit and the resume, another error is a ✗, not a new limit pause; resumedAt survives a reload ----
{
  writePlan('p-d2', [['one', 'geen']]);
  const parent = startPlan('p-d2');
  const sub = subOf(parent, 1);
  const now = Date.now();
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now });
  keep(sub, 'error', "You've hit your limit · resets 3pm");
  finish(sub, '', { status: 'error' });
  ok(runStatus(parent) === 'waiting', '(d2) the limit error pauses the item', runStatus(parent));
  mock.timers.tick(20 * 60_000);
  mock.timers.tick(2000);
  const extra = JSON.parse(db.prepare('SELECT extra FROM workplan_runs WHERE parent = ?').get(parent).extra);
  const stored = extra.slots.find((s) => s.sub === sub);
  ok(typeof stored?.resumedAt === 'number' && stored.resumedAt >= now, '(d2) resumedAt is stored with the slot (what a restart loads again)', String(stored?.resumedAt));
  mock.timers.tick(1000);
  keep(sub, 'error', 'Connection reset by peer');
  finish(sub, 'it broke', { status: 'error' });
  mock.timers.reset();
  ok(runStatus(parent) !== 'waiting', '(d2) the other error after the resume is no new limit pause', runStatus(parent));
  ok(results(parent).length === 1 && results(parent)[0].outcome === 'failed', '(d2) the other error makes the item fail', JSON.stringify(results(parent).map((r) => r.outcome)));
  await W.stop(parent);
}

// ---- (d3) #242: a long answer that only talks about limits is no limit pause; a short limit notice still is ----
{
  writePlan('p-d3', [['one', 'geen']]);
  const parent = startPlan('p-d3');
  const sub = subOf(parent, 1);
  const talk = `I changed limitHit so a subchat that hit your limit is detected from the error first. ${'Some more explanation of the change. '.repeat(20)}`;
  finish(sub, talk);
  ok(runStatus(parent) !== 'waiting', '(d3) a long successful answer mentioning "hit your limit" is no limit pause', runStatus(parent));
  await sleep(1300);
  ok(sentTo(sub).length === 1 && /Nobody answers/.test(sentTo(sub)[0]), '(d3) it gets the follow-up turn instead', sentTo(sub).join('|').slice(0, 60));
  await W.stop(parent);
  const p2 = startPlan('p-d3');
  const s2 = subOf(p2, 1);
  const now = Date.now();
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now });
  finish(s2, "You've hit your limit · resets 3pm");
  ok(runStatus(p2) === 'waiting', '(d3) a short successful limit notice still pauses', runStatus(p2));
  mock.timers.reset();
  await W.stop(p2);
}

// ---- (e) a final answer without RESULTAAT: one follow-up turn, then ✗ ----
{
  writePlan('p-e', [['one', 'geen']]);
  const parent = startPlan('p-e');
  const sub = subOf(parent, 1);
  finish(sub, 'Shall I go ahead with option A or B?');
  ok(results(parent).length === 0, '(e) no ✗ yet');
  await sleep(1300);
  ok(sentTo(sub).length === 1 && /Nobody answers/.test(sentTo(sub)[0]), '(e) one automatic follow-up turn', sentTo(sub).join('|').slice(0, 60));
  finish(sub, 'Still unsure?');
  ok(results(parent).length === 1 && results(parent)[0].outcome === 'failed', '(e) a second answer without RESULTAAT is a ✗');
  await W.stop(parent);
  const p2 = startPlan('p-e');
  const s2 = subOf(p2, 1);
  finish(s2, 'A or B?'); await sleep(1300);
  finish(s2, 'Decided: A.\nRESULTAAT: klaar chose A');
  ok(results(p2).some((r) => r.outcome === 'done'), '(e) the follow-up turn can finish the item');
}

// ---- (f) a final ✗ only skips the items that depend on it ----
{
  writePlan('p-f', [['fails', 'geen'], ['dependent', '1'], ['independent', 'geen'], ['transitive', '2']]);
  const parent = startPlan('p-f');
  for (let i = 0; i < 4 && subOf(parent, 1); i++) finish(subOf(parent, 1), 'RESULTAAT: MISLUKT cannot do it');
  ok(!!subOf(parent, 3) && !subOf(parent, 2), '(f) the independent item starts after the ✗, the dependent one does not');
  finish(subOf(parent, 3), 'RESULTAAT: klaar fine');
  const r = results(parent);
  ok(runStatus(parent) === 'error' && !r.some((x) => x.number === 2 || x.number === 4), '(f) the run ends, items 2 and 4 are not started', runStatus(parent));
  ok(/\[x\][^\n]*independent/.test(fs.readFileSync(path.join(plans, 'p-f.md'), 'utf8')), '(f) the independent item is ticked off');
  ok(/skipped because they depend on it: 2, 4/.test(messagesOf(parent)), '(f) the end message names the skipped items', messagesOf(parent).match(/aborted[^\n]*/)?.[0]);
  ok(/blocked because item/.test(messagesOf(parent)), '(f) the summary lists the skipped items');
}

// ---- (g) quiet subchat: stopped and resumed once, the second time ✗ ----
{
  writePlan('p-g', [['one', 'geen']]);
  const parent = startPlan('p-g');
  const sub = subOf(parent, 1);
  setStatus(sub, 'busy', 'working');
  const later = Date.now() + 3_600_000;
  chatState(sub).openTools = new Set(['tool-1']);
  W.watchdog(later);
  ok(stopped.filter((x) => x === sub).length === 0, '(g) a running tool is not a quiet subchat');
  chatState(sub).openTools = new Set();
  W.watchdog(later);
  ok(stopped.filter((x) => x === sub).length === 1, '(g) a silent subchat without a running tool is stopped');
  setStatus(sub, 'done');
  call(turnListeners, sub, { status: 'done', stopped: true, intern: false, full: null });
  await sleep(1300);
  ok(sentTo(sub).length === 1 && /no progress/.test(sentTo(sub)[0]) && results(parent).length === 0, '(g) it resumes once instead of ending as ■');
  setStatus(sub, 'busy', 'working');
  W.watchdog(later + 3_600_000);
  await sleep(50);
  ok(results(parent).length === 0 && subOf(parent, 1) === sub, '(g) #532 the item stays open while the stopped turn is still ending');
  setStatus(sub, 'done');
  call(turnListeners, sub, { status: 'done', stopped: true, intern: false, full: null });
  ok(results(parent).some((r) => r.outcome === 'failed' && /again after a resume/.test(r.rule)), '(g) the second time it is a ✗', results(parent)[0]?.rule);
  await W.stop(parent);
}

// ---- (h) information to the phone per item and at the end ----
{
  told.length = 0;
  writePlan('p-h', [['one', 'geen']]);
  const parent = startPlan('p-h');
  finish(subOf(parent, 1), 'RESULTAAT: klaar fine');
  ok(told.length === 2 && /item 1 done/.test(told[0].text) && /done/.test(told[1].text), '(h) one message for the item and one at the end', JSON.stringify(told.map((x) => x.text)));
  told.length = 0;
  writePlan('p-h2', [['one', 'geen']], 'Onbewaakt: nee');
  const p2 = startPlan('p-h2');
  finish(subOf(p2, 1), 'RESULTAAT: klaar fine');
  ok(told.length === 0, '(h) control: an attended plan sends nothing');
}

// ---- (i) opening an unattended plan: no popup, it starts by itself ----
{
  writePlan('p-i', [['one', 'geen']]);
  const { id } = W.openNew(null, 'p-i', { accessQuestion: true });
  const details = db.prepare("SELECT details FROM messages WHERE conversation = ? AND details LIKE '%\"summary\":true%'").all(id).map((r) => JSON.parse(r.details));
  ok(details.length === 1 && !details[0].accessQuestion, '(i) the summary has no access question');
  ok(!!W.state(id) && active(id).length === 1, '(i) the plan has started by itself');
  writePlan('p-i2', [['one', 'geen']], 'Onbewaakt: nee');
  const o2 = W.openNew(null, 'p-i2', { accessQuestion: true });
  const d2 = db.prepare("SELECT details FROM messages WHERE conversation = ? AND details LIKE '%\"summary\":true%'").all(o2.id).map((r) => JSON.parse(r.details));
  ok(d2[0]?.accessQuestion === true && !W.state(o2.id), '(i) control: an attended plan still shows the access question and waits');
}

// ---- (j) #226: an unattended plan whose open items need more access than the chat has does not start by itself ----
{
  const { accessGap } = await import('../lib/workplan/open.js');
  const { setSetting } = await import('../lib/db.js');
  const planWith = (name, machines) => fs.writeFileSync(path.join(plans, `${name}.md`), `# Werkplan: ${name}\n\nOnbewaakt: ja\n\n- [ ] one\n  Na: geen\n  Last: klein (~0,1 M) · subchat\n  Machines: ${machines}\n`);
  const summaryOf = (id) => db.prepare("SELECT details FROM messages WHERE conversation = ? AND details LIKE '%\"summary\":true%'").all(id).map((r) => JSON.parse(r.details))[0];
  const reasonOf = (id) => db.prepare("SELECT text, details FROM messages WHERE conversation = ? AND text LIKE '%does not start by itself%'").get(id);
  planWith('p-j', 'Proxmox-host');
  const src = agent.fresh('read', 'auto', '');
  const { id } = W.openNew(src, 'p-j', { accessQuestion: true });
  ok(!W.state(id), '(j) level read + a write on Proxmox-host: the plan does not start by itself');
  ok(summaryOf(id)?.accessQuestion === true, '(j) the access popup is offered instead');
  const why = reasonOf(id);
  ok(!!why && /Proxmox-host \(write\)/.test(why.text), '(j) a line names the machine and what is missing', why?.text?.slice(0, 120));
  ok(JSON.parse(why?.details || '{}').translate?.s?.startsWith('⚠ This plan runs unattended'), '(j) the line is translatable');
  const { NL_PART14 } = await import('../public/js/language-nl-14.js');
  ok(!!NL_PART14[JSON.parse(why.details).translate.s] && !!NL_PART14['{n} (write)'], '(j) the line has a Dutch translation');
  planWith('p-j2', 'Proxmox-host (lezen)');
  const o2 = W.openNew(src, 'p-j2', { accessQuestion: true });
  ok(!!W.state(o2.id) && !reasonOf(o2.id), '(j) a read-only item at level read starts by itself');
  await W.stop(o2.id);
  const all = agent.fresh('all', 'auto', '');
  const o3 = W.openNew(all, 'p-j', { accessQuestion: true });
  ok(!!W.state(o3.id), '(j) at Everything free the write item starts by itself');
  await W.stop(o3.id);
  setSetting('fixed_rules', ['Proxmox-host']);
  const o4 = W.openNew(src, 'p-j', { accessQuestion: true });
  ok(!!W.state(o4.id), '(j) a fixed rule on the machine lets it start by itself');
  await W.stop(o4.id);
  setSetting('fixed_rules', []);
  const plan = { points: [{ ready: false, machines: [{ name: 'Proxmox-host', read: false, known: true }, { name: 'nosuchbox', read: true, known: false }] }], context: '' };
  ok(JSON.stringify(accessGap(plan, 'ask', { 'Proxmox-host': 'free' }).map((x) => x.name)) === '["nosuchbox"]', '(j) a free rule fits; an unknown machine name always counts');
  ok(accessGap(plan, 'ask', { 'Proxmox-host': 'read' }).length === 2, '(j) a read rule does not fit a write');
  ok(accessGap(plan, 'all').length === 0, '(j) Everything free fits all');
  ok(accessGap({ ...plan, points: [{ ...plan.points[0], ready: true }] }, 'ask').length === 0, '(j) done items do not count');
}

console.log(`${good} OK, ${bad} FAIL`);
process.exit(bad ? 1 : 0);
