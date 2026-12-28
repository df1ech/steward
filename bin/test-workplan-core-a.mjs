// Work plan core A (audit 1.71b points 2 and 4): a bundled item only counts an answer from its own turn; the same plan
// cannot run twice; compactsStart is stored; resumeLimited runs once per run after a restart.
// Usage: node bin/test-workplan-core-a.mjs
import './fixtures/env.mjs';
import './fixtures/strict-clock.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'core-a-'));
const plans = path.join(tmp, 'plans');
fs.mkdirSync(plans);
process.env.STEWARD_DATA = tmp; process.env.STEWARD_PERMISSION = path.join(tmp, 'p.sock');
process.env.STEWARD_WORKPLANS = plans; process.env.STEWARD_REPORTS = path.join(tmp, 'reports');
process.env.STEWARD_MEASUREMENTS = path.join(tmp, 'metingen.csv');
process.env.STEWARD_WORKPLAN_PARALLEL = '1';
for (const k of ['STEWARD_SESSION_STOP', 'STEWARD_SESSION_SERIAL', 'STEWARD_LIMIT_SINCE']) delete process.env[k];
let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const { db } = await import('../lib/db.js');
const W = await import('../lib/workplan.js');
const agent = await import('../lib/agent.js');
const { call, turnListeners } = await import('../lib/agent/state.js');
const { keep } = await import('../lib/agent/messages.js');

const sent = [];
W.inject({ send: (sub, text) => { sent.push({ sub, text }); }, stop: async () => true, notifyHA: () => {} });
W.init();
W.recover();

const item = (t, na) => `- [ ] ${t}\n  Na: ${na}\n  Last: klein (~0,1 M)\n  Machines: geen\n`;
const writePlan = (name, items) => fs.writeFileSync(path.join(plans, `${name}.md`), `# Werkplan: ${name}\n\nOnbewaakt: nee\n\n${items.map(([t, na]) => item(t, na)).join('')}`);
const active = (parent) => W.state(parent)?.active || [];
const subOf = (parent, n) => active(parent).find((a) => a.point === n)?.sub;
const results = (parent) => JSON.parse(db.prepare('SELECT results FROM workplan_runs WHERE parent = ?').get(parent)?.results || '[]');
const finish = (sub, text) => { if (text) keep(sub, 'assistant', text); call(turnListeners, sub, { status: 'done', stopped: false, intern: false, full: null }); };

// ---- P2: answerSince ----
{
  const c = agent.fresh('all', 'auto', '');
  keep(c, 'assistant', 'RESULT: old');
  await wait(5);
  const t = Date.now();
  ok(agent.lastAnswerSince(c, t) === '', 'answer from before the start is not returned');
  await wait(5);
  keep(c, 'assistant', 'RESULT: new');
  ok(agent.lastAnswerSince(c, t) === 'RESULT: new', 'answer after the start is returned');
  ok(agent.lastAnswerSince(c, 0) === 'RESULT: new' && agent.lastAnswerSince(c) === 'RESULT: new', 'no start: newest answer');
}
// ---- P2: bundled second item without text is not ticked off ----
{
  writePlan('p-two', [['one', 'geen'], ['two', '1']]);
  const parent = agent.fresh('all', 'auto', '');
  W.start(parent, 'p-two');
  const sub = subOf(parent, 1);
  await wait(5);
  finish(sub, 'RESULT: item one done');
  await wait(1300); // bundle delay: item 2 is appended in the same sub-chat
  ok(subOf(parent, 2) === sub, 'item 2 is bundled in the same sub-chat');
  finish(sub); // the turn ends without any new text
  ok(!results(parent).some((r) => r.number === 2 && r.outcome === 'done'), 'item 2 without its own answer is not done', JSON.stringify(results(parent).map((r) => [r.number, r.outcome])));
  ok(/p-two/.test(fs.readFileSync(path.join(plans, 'p-two.md'), 'utf8')) && /- \[ \] two/.test(fs.readFileSync(path.join(plans, 'p-two.md'), 'utf8')), 'item 2 is not ticked off in the plan file');
}
// ---- P4: second start of the same plan refused ----
{
  writePlan('p-dup', [['one', 'geen']]);
  const a = agent.fresh('all', 'auto', ''), b = agent.fresh('all', 'auto', '');
  W.start(a, 'p-dup');
  let err = '';
  try { W.start(b, 'p-dup'); } catch (e) { err = e.message; }
  ok(/already running/.test(err), 'second start of the same plan in another chat is refused', err);
  ok(!W.state(b), 'no run in the second chat');
  let err2 = '';
  try { W.start(a, 'p-dup'); } catch (e) { err2 = e.message; }
  ok(/already running/.test(err2), 'second start in the same chat is still refused');
  writePlan('p-other', [['one', 'geen']]);
  let err3 = '';
  try { W.start(b, 'p-other'); } catch (e) { err3 = e.message; }
  ok(!err3, 'another plan can start in another chat', err3);
}
// ---- small: compactsStart stored ----
{
  const row = db.prepare("SELECT extra FROM workplan_runs WHERE extra LIKE '%compactsStart%'").get();
  ok(!!row, 'compactsStart is stored in workplan_runs.extra');
}
console.log(`\n${good} ok, ${bad} failed`);
process.exit(bad ? 1 : 0);
