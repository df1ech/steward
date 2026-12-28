// "Retry at end: yes" (#222): items that failed are started once more at the end of the run, one step higher, together
// with the items that wait for them; and a WERKPLAN-START that is ignored says so in the chat.
// Usage: node bin/test-workplan-retry-end.mjs
import './fixtures/env.mjs';
import { allowFreedoms } from './fixtures/freedoms.mjs';
import './fixtures/strict-clock.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'retry-end-'));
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

const { db } = await import('../lib/db.js');
const W = await import('../lib/workplan.js');
const agent = await import('../lib/agent.js');
const { call, turnListeners, state: chatState } = await import('../lib/agent/state.js');
const { keep } = await import('../lib/agent/messages.js');
const TF = await import('../lib/agent/turn-finish.js');
const { createRetry } = await import('../lib/workplan/retry.js');

const sent = [];
W.inject({ send: (sub, text) => { sent.push({ sub, text }); }, stop: async () => true, notifyHA: () => {} });
W.init();
W.recover();

const item = (t, na) => `- [ ] ${t}\n  Na: ${na}\n  Last: klein (~0,1 M) · subchat\n  Machines: geen\n`;
const writePlan = (name, items, header) => fs.writeFileSync(path.join(plans, `${name}.md`), `# Werkplan: ${name}\n\n${header}\n\n${items.map(([t, na]) => item(t, na)).join('')}`);
const startPlan = (name) => { const parent = agent.fresh('all', 'auto', ''); W.start(parent, name); return parent; };
const active = (parent) => W.state(parent)?.active || [];
const subOf = (parent, n) => active(parent).find((a) => a.point === n)?.sub;
const results = (parent) => JSON.parse(db.prepare('SELECT results FROM workplan_runs WHERE parent = ?').get(parent)?.results || '[]');
const row = (parent) => db.prepare('SELECT status, extra FROM workplan_runs WHERE parent = ?').get(parent);
const finish = (sub, text) => { keep(sub, 'assistant', text); call(turnListeners, sub, { status: 'done', stopped: false, intern: false, full: null }); };
const messagesOf = (parent) => db.prepare('SELECT text FROM messages WHERE conversation = ?').all(parent).map((r) => r.text).join('\n');
const FAIL = 'RESULT: FAILED broke';
const DONE = 'RESULT: done fine';
// A failed item on its own (Haiku → one escalation already) and the item that waits for it: 1 → 2, 3 independent.
const plan3 = [['one', 'geen'], ['two', '1'], ['three', 'geen']];

// ---- (a) header and lint ----
{
  ok(typeof createRetry === 'function', '(a) lib/workplan/retry.js exports createRetry');
  const base = '- [ ] a\n  Na: geen\n  Last: klein (~1 M)\n  Machines: geen\n';
  ok(W.lintText(`# W\n\nOnbewaakt: ja\nOpnieuw bij einde: ja\n\n${base}`).length === 0, '(a) ja accepted');
  // #787: without an unattended run "yes" does nothing, so it is refused; table of header combinations.
  for (const [head, errors] of /** @type {[string, number][]} */ ([['Retry at end: yes', 1], ['Unattended: no\nRetry at end: yes', 1], ['Onbewaakt: nee\nOpnieuw bij einde: ja', 1], ['Unattended: yes\nRetry at end: yes', 0], ['Retry at end: no', 0], ['Unattended: yes', 0]])) {
    const got = W.lintText(`# W\n\n${head}\n\n${base}`);
    ok(got.length === errors && got.every((x) => /only works with "Unattended: yes"/.test(x.message)), `#787 ${head.replace('\n', ' + ')}: ${errors ? 'refused' : 'accepted'}`, JSON.stringify(got));
  }
  ok(W.lintText(`# W\n\nRetry at end: no\n\n${base}`).length === 0, '(a) English no accepted');
  const e = W.lintText(`# W\n\nOpnieuw bij einde: misschien\n\n${base}`);
  ok(e.length === 1 && /Retry at end/.test(e[0].message), '(a) another value is a lint error', JSON.stringify(e));
}

// ---- (b) with the flag: failed item and its dependant start once more; success ends the run done ----
{
  writePlan('p-b', plan3, 'Onbewaakt: ja\nOpnieuw bij einde: ja');
  const parent = startPlan('p-b');
  ok(JSON.parse(row(parent).extra).retryFailedAtEnd === true, '(b) the flag is stored on the run');
  finish(subOf(parent, 1), FAIL); // first failure: the usual escalation (same item, a new subchat)
  const esc = subOf(parent, 1);
  ok(esc && results(parent).some((r) => r.number === 1 && r.again), '(b) the normal escalation still happens');
  finish(esc, FAIL); // second failure: final ✗, the dependant 2 is skipped
  finish(subOf(parent, 3), DONE);
  const st = row(parent);
  ok(st.status !== 'error' && st.status !== 'done' && !!subOf(parent, 1), '(b) the run does not end: item 1 runs again', st.status);
  ok(/failed items restarted at the end: 1 \(items waiting for them: 2\)/.test(messagesOf(parent)), '(b) a line in the main chat names the items');
  ok(!subOf(parent, 3) && !results(parent).some((r) => r.number === 2), '(b) item 3 (done) and item 2 (not yet) are not started');
  ok(/Previous attempt/.test(sent.filter((x) => x.sub === subOf(parent, 1)).map((x) => x.text).join('')), '(b) the retry gets the previous attempt');
  // a restart: the run comes back from the database with the flag and the "already retried" mark
  const x = JSON.parse(row(parent).extra);
  ok(x.retriedAtEnd === true && x.retryFailedAtEnd === true && !!x.retry[1], '(b) flag, mark and step are kept in the database', JSON.stringify(x.retry));
  finish(subOf(parent, 1), DONE);
  ok(!!subOf(parent, 2), '(b) the dependant starts after the retry succeeded');
  finish(subOf(parent, 2), DONE);
  ok(row(parent).status === 'done', '(b) the run ends done', row(parent).status);
}

// ---- (c) the retry fails too: the run ends with the error, not a third time ----
{
  writePlan('p-c', plan3, 'Onbewaakt: ja\nOpnieuw bij einde: ja');
  const parent = startPlan('p-c');
  finish(subOf(parent, 1), FAIL); finish(subOf(parent, 1), FAIL); finish(subOf(parent, 3), DONE);
  const retry = subOf(parent, 1);
  ok(!!retry, '(c) restarted once');
  finish(retry, FAIL);
  ok(!subOf(parent, 1) && !subOf(parent, 2), '(c) not a third time, the dependant stays skipped');
  ok(row(parent).status === 'error', '(c) the run ends with error', row(parent).status);
  ok(results(parent).filter((r) => r.number === 1).length === 3, '(c) three attempts in total', String(results(parent).filter((r) => r.number === 1).length));
}

// ---- (d) without the flag: as before ----
{
  writePlan('p-d', plan3, 'Onbewaakt: ja');
  const parent = startPlan('p-d');
  finish(subOf(parent, 1), FAIL); finish(subOf(parent, 1), FAIL); finish(subOf(parent, 3), DONE);
  ok(row(parent).status === 'error' && !subOf(parent, 1), '(d) the run ends with error, nothing restarts', row(parent).status);
  ok(!/restarted at the end/.test(messagesOf(parent)), '(d) no restart line');
}

// ---- (e) WERKPLAN-START ignored: a system line with the reason and the start button; a real order still starts ----
{
  writePlan('p-e', [['one', 'geen']], 'Onbewaakt: nee');
  const started = [];
  TF.onWorkplanStart((_id, name) => { started.push(name); return 'new-chat'; });
  const turn = (userText) => {
    const id = agent.fresh('all', 'auto', '');
    keep(id, 'user', userText); keep(id, 'assistant', 'Plan ready.\nWERKPLAN-START: p-e');
    TF.finishTurn({ id, s: Object.assign(chatState(id), { status: 'done', queue: [] }), intern: false, g: {}, p: { alive: true } });
    return id;
  };
  const idle = turn('I wonder what the plan looks like');
  const line = db.prepare("SELECT text, details FROM messages WHERE conversation = ? AND role = 'system' ORDER BY id DESC LIMIT 1").get(idle);
  ok(started.length === 0 && /WERKPLAN-START for "p-e" was not carried out: your last message is not an explicit order/.test(line?.text || ''), '(e) an ignored start says why', line?.text);
  ok(JSON.parse(line?.details || '{}').workplan === 'p-e', '(e) the line carries the start button');
  const real = turn('voer uit');
  const line2 = db.prepare("SELECT text FROM messages WHERE conversation = ? AND role = 'system' ORDER BY id DESC LIMIT 1").get(real);
  ok(started.length === 1 && /opened in a new chat/.test(line2?.text || ''), '(e) an explicit order still starts the plan', line2?.text);
}

console.log(`${good} OK, ${bad} FAIL`);
process.exit(bad ? 1 : 0);
