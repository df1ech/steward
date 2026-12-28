// The end of an item (audit 6b and the low findings of the runner): which answer counts, "WAIT: restart", a question after
// the RESULT line, the usage limit in an attended plan, retries within the limits, the note about the other items.
// Also the small modules of the runner: lib/workplan/verdict.js, lib/workplan/session-wait.js, lib/workplan/load.js, lib/workplan/measure.js.
// Throwaway database and a simulated chat engine (no CLI). Usage: node bin/test-workplan-verdict.mjs
import './fixtures/env.mjs';
import './fixtures/strict-clock.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { mock } from 'node:test';
import { planData, counter, until, makeUser } from './fixtures/harness.mjs';
const { tmp, plans } = planData('wp-verdict');
const { ok, done } = counter();
const { db } = await import('../lib/db.js');
const W = await import('../lib/workplan.js');
const agent = await import('../lib/agent.js');
const { call, turnListeners, setStatus, state } = await import('../lib/agent/state.js');
const { keep } = await import('../lib/agent/messages.js');
const T = await import('../lib/workplan/texts.js');
const { busy } = await import('../lib/restart.js');
const { statusText } = await import('../lib/workplan/status.js');
const Sup = await import('../lib/workplan/supervise-sub.js');
const { write } = await import('../lib/workplans.js');

const sent = [], stopped = [];
let sendFails = (_sub, _text) => false, tasks = new Set();
W.inject({ send: (sub, text) => { if (sendFails(sub, text)) throw new Error('disk full'); sent.push({ sub, text }); keep(sub, 'user', text); },
  stop: async (sub) => { stopped.push(sub); return true; }, taskRunning: (id) => tasks.has(id), notifyHA: () => {} });
W.init(); W.recover();

const item = (t, na = 'geen', extra = '') => `- [ ] ${t}\n  Na: ${na}\n  Last: klein (~0,1 M) · subchat\n  Machines: geen\n${extra}`;
const fileOf = (name) => path.join(plans, `${name}.md`);
const start = (name, items, unattended = false) => {
  fs.writeFileSync(fileOf(name), `# Werkplan: ${name}\n\nOnbewaakt: ${unattended ? 'ja' : 'nee'}\n\n${items.join('')}`);
  const parent = agent.fresh('all', 'auto', ''); W.start(parent, name); return parent;
};
const subOf = (parent, n) => (W.state(parent)?.active || []).find((a) => a.point === n)?.sub;
const rowOf = (parent) => db.prepare('SELECT * FROM workplan_runs WHERE parent = ?').get(parent);
const slotsOf = (parent) => JSON.parse(rowOf(parent).extra).slots;
const results = (parent) => JSON.parse(rowOf(parent)?.results || '[]');
const ended = (sub, info = {}) => call(turnListeners, sub, { status: 'done', stopped: false, intern: false, full: null, ...info });
const finish = (sub, text, info) => { keep(sub, 'assistant', text); ended(sub, info); };
const sentTo = (sub) => sent.filter((x) => x.sub === sub).map((x) => x.text).slice(1);
const blocks = (parent, except = null) => busy(db, except).some((g) => g.id === parent);
const short = (r) => JSON.stringify(r.map((x) => [x.number, x.outcome, x.rule]));

// ---- #385: the RESULT line ----
{
  const verdict = (t) => { const r = T.resultLine(t); return !r ? 'none' : T.isFailed(r) ? 'failed' : 'done'; };
  for (const [t, want] of [['RESULT: **FAILED** – tests red', 'failed'], ['RESULT: ❌ FAILED – x', 'failed'], ['**RESULT: FAILED – x**', 'failed'], ['**RESULTAAT:** MISLUKT x', 'failed'], ['RESULT:', 'none'], ['RESULT: **', 'none'],
    ['RESULTATEN:\n- all fine', 'none'], ['RESULTS of the run: 3 of 5 tests are red', 'none'], ['RESULT done', 'none'], ['RESULT: FAILED x\n\n**RESULT:**', 'failed'], ['RESULT: done part 1\n\nRESULT: FAILED – part 2 broke', 'failed'],
    ['RESULT: FAILED first try\ntext\nRESULT: done after all', 'done'], ['**RESULT:** done', 'done'], ['**RESULT**: done, 0 FAILED', 'done'], ['  RESULTAAT: klaar', 'done'], ['RESULT: failover tested', 'done']])
    ok(verdict(t) === want, `#385 ${JSON.stringify(t)} = ${want}`, T.resultLine(t));
  const t0 = Date.now(); T.resultLine(`${' '.repeat(200_000)}RESULT${'*'.repeat(200_000)}`); T.resultLine('RESULT:\n'.repeat(50_000));
  ok(Date.now() - t0 < 500, '#385 the longest answers stay fast', `${Date.now() - t0} ms`);
  const long = T.limitAnswer('p-long', 1, `RESULT: done part 1\n${'line\n'.repeat(20)}RESULT: FAILED part 2`);
  ok(/RESULT: FAILED part 2$/.test(long), '#385 the shortened answer keeps the line that counts', long.slice(-60));
  const parent = start('p-bold', [item('one'), item('two', '1')]);
  const sub = subOf(parent, 1);
  finish(sub, 'RESULT: **FAILED** – red');
  ok(results(parent)[0].outcome === 'failed' && /- \[ \] one/.test(fs.readFileSync(fileOf('p-bold'), 'utf8')) && !subOf(parent, 2), '#385 through the runner: ✗, not ticked, item 2 waits', short(results(parent)));
  await W.stop(parent);
}

// ---- #327: "WAIT: restart" ----
{
  const parent = start('p-wait', [item('deliver'), item('next', '1')], true);
  const sub = subOf(parent, 1);
  const task = sent.find((x) => x.sub === sub).text;
  ok(/its last line is `WAIT: restart`/.test(task), '#327 the assignment names the line');
  setStatus(sub, 'busy', 'x'); ok(blocks(parent), '#327 control: a running item blocks a calm restart');
  setStatus(sub, 'done'); tasks.add(sub); // the task of the delivery itself still runs
  finish(sub, 'Delivered 1.91; a calm restart is planned.\n\n**WAIT: restart**');
  ok(results(parent).length === 0 && subOf(parent, 1) === sub && sentTo(sub).length === 0, '#327 the item is not judged', short(results(parent)));
  ok(W.state(parent).status === 'waiting_restart' && slotsOf(parent)[0].wait === 'restart' && !blocks(parent), '#327 the restart does not wait for it', W.state(parent).status);
  ok(/waiting for a restart of Steward/.test(statusText('p-wait', rowOf(parent))), '#327 the status block says so');
  finish(sub, 'The version is 1.91.');
  ok(results(parent).length === 0 && slotsOf(parent)[0].wait === 'restart', '#327 a question in between does not end the wait');
  W.watchdog(Date.now() + 20 * 60_000);
  ok(results(parent).length === 0 && sentTo(sub).length === 0, '#327 20 minutes: still waiting');
  tasks.clear();
  W.watchdog(Date.now() + 40 * 60_000);
  await until(() => sentTo(sub).length, 3000);
  ok(sentTo(sub).length === 1 && /was not restarted/.test(sentTo(sub)[0]) && slotsOf(parent)[0].wait === null, '#327 no restart within 35 minutes: one more turn', JSON.stringify(sentTo(sub)));
  finish(sub, 'RESULT: done delivered');
  ok(results(parent)[0].outcome === 'done' && !!subOf(parent, 2), '#327 then the RESULT line counts');
  finish(subOf(parent, 2), 'WAIT: restart\nRESULT: done');
  ok(results(parent)[1]?.outcome === 'done', '#327 with a RESULT line there is nothing to wait for');
}

// ---- #387: a question after the RESULT line ----
{
  const parent = start('p-ask', [item('one'), item('two', '1'), item('three', '2')]);
  const sub = subOf(parent, 1);
  keep(sub, 'action', 'npm test'); keep(sub, 'assistant', 'RESULT: done, 12 tests green'); keep(sub, 'user', 'which file?');
  finish(sub, 'It is lib/x.js.');
  ok(results(parent)[0]?.outcome === 'done' && /12 tests green/.test(results(parent)[0].rule), '#387 the RESULT line before the question counts', short(results(parent)));
  const s2 = subOf(parent, 2);
  keep(s2, 'assistant', 'RESULT: done'); keep(s2, 'user', 'also change y'); keep(s2, 'action', 'Edit y');
  finish(s2, 'Changed y.');
  await until(() => sentTo(s2).length, 3000);
  ok(results(parent).length === 1 && sentTo(s2).length === 1 && /has no RESULT line/.test(sentTo(s2)[0]), '#387 work after the RESULT line: one more turn for the final line, attended too', JSON.stringify(sentTo(s2)));
  finish(s2, 'RESULT: FAILED y broke it');
  ok(results(parent)[1]?.outcome === 'failed', '#387 the new line counts');
  await W.stop(parent);
  const p2 = start('p-none', [item('one')]);
  finish(subOf(p2, 1), 'Shall I go on?');
  ok(results(p2)[0]?.outcome === 'failed' && /no RESULT line/.test(results(p2)[0].rule), '#387 control: attended without any RESULT line = ✗');
  await W.stop(p2);
}

// ---- #529: agent.send() throws at the start ----
{
  sendFails = (_, text) => /## Task\nYour item: 1\./.test(text);
  const parent = start('p-throw', [item('one'), item('two'), item('three')], true);
  sendFails = () => false;
  const now = W.state(parent).active.map((a) => a.point).sort();
  ok(new Set(now).size === now.length && now.includes(2) && now.includes(3), '#529 every item once', JSON.stringify(now));
  await W.stop(parent);
}

// ---- #531: usage limit ----
{
  const parent = start('p-limit', [item('one')]);
  const sub = subOf(parent, 1);
  keep(sub, 'error', "You've hit your session limit · resets 3pm");
  ended(sub, { status: 'error' });
  ok(results(parent).length === 0 && subOf(parent, 1) === sub && slotsOf(parent)[0].limitUntil > Date.now(), '#531 an attended plan waits for the reset too', short(results(parent)));
  ok(W.state(parent).status === 'waiting_limit' && !blocks(parent), '#394 the fixed line names the limit');
  finish(sub, 'Still busy.');
  ok(results(parent).length === 0, '#531 an answer without a RESULT line does not end the wait');
  finish(sub, 'RESULT: done with another model');
  ok(results(parent)[0]?.outcome === 'done', '#531 the user finished it there: done');
  // a retry while the limit is reached waits as well
  const p2 = start('p-again', [item('one')]);
  const s2 = subOf(p2, 1), now = Date.now(), reset = now + 3_600_000;
  const measure = db.prepare('INSERT INTO limit_measurements (time, win, util, reset, tokens, source) VALUES (?, ?, ?, ?, ?, ?)');
  measure.run(now, 'five_hour', 0.99, reset, 1e6, 'usage');
  finish(s2, 'RESULT: FAILED x');
  ok(results(p2)[0].again && !W.state(p2).active.length && W.state(p2).status === 'waiting_limit', '#531 the retry on a stronger model waits for the reset', JSON.stringify(W.state(p2)));
  // #394: stored, and no reason to keep a calm restart waiting
  ok(JSON.parse(rowOf(p2).extra).sessionWait?.number === 1 && rowOf(p2).status === 'waiting' && !blocks(p2), '#394 a plan that only waits for the reset does not block a calm restart', rowOf(p2).status);
  ok(/Waiting: item 1 starts by itself after the reset/.test(statusText('p-again', rowOf(p2))) && /1\. waiting for the usage limit/.test(statusText('p-again', rowOf(p2))), '#394 the status block gives the reason', statusText('p-again', rowOf(p2)));
  db.exec('DELETE FROM limit_measurements');
  mock.timers.enable({ apis: ['Date'], now: reset + 60_000 });
  ok(blocks(p2), '#394 control: once the reset has passed the plan counts as busy');
  mock.timers.reset();
  await W.stop(p2);
}

// ---- #532: second quiet stop ----
{
  const parent = start('p-quiet', [item('one')], true);
  const sub = subOf(parent, 1), later = Date.now() + 3_600_000;
  setStatus(sub, 'busy', 'x'); W.watchdog(later); setStatus(sub, 'done'); ended(sub, { stopped: true });
  await until(() => sentTo(sub).length, 3000);
  setStatus(sub, 'busy', 'x'); W.watchdog(later + 3_600_000);
  await until(() => stopped.length >= 2, 1000);
  ok(results(parent).length === 0 && W.state(parent).active.length === 1, '#532 no new attempt while the old turn still ends', short(results(parent)));
  setStatus(sub, 'done'); ended(sub, { stopped: true });
  ok(results(parent)[0]?.outcome === 'failed' && !!subOf(parent, 1) && subOf(parent, 1) !== sub, '#532 the new attempt starts after it');
  await W.stop(parent);
}

// ---- #536: items that start in the same round ----
{
  const parent = start('p-par', [item('one'), item('two'), item('three'), item('four'), item('five', '1')]);
  const task = (n) => sent.find((x) => x.sub === subOf(parent, n)).text;
  ok(/- item 2: two\n- item 3: three\n/.test(task(1)) && !/- item 1:/.test(task(1)) && !/- item 4/.test(task(1)), '#536 the first item knows the others that start with it', task(1).match(/# Items running[\s\S]{0,160}/)?.[0]);
  ok(/- item 1: one\n- item 3: three\n/.test(task(2)) && /also ones that start later/.test(task(1)), '#536 and that more may follow');
  await W.stop(parent);
}

// ---- #537: the report after the end of the run ----
{
  const parent = start('p-rep', [item('one')]);
  const sub = subOf(parent, 1);
  finish(sub, 'All fine here.\nRESULT: done');
  const r = await Sup.toolSubReport(parent, { sub });
  ok(!W.state(parent) && /^Item 1:\nAll fine here/.test(r), '#537 workplan_subreport works after the end', r);
  ok(/^Refused/.test(await Sup.toolSubReport(sub, { sub })) && /^Refused/.test(await Sup.toolSubReport(parent, { sub: 'x' })), '#537 but only for the own plan');
}

// ---- #538: the ⏸ line of a second attempt ----
{
  const parent = start('p-full', [item('one')]);
  const lines = () => db.prepare("SELECT COUNT(*) AS n FROM messages WHERE conversation = ? AND text LIKE '⏸ item 1 is waiting for you: the context%'").get(parent).n;
  const s1 = subOf(parent, 1);
  finish(s1, 'busy', { full: 'question' });
  W.further(s1);
  const s2 = subOf(parent, 1);
  ok(!!s2 && s2 !== s1 && lines() === 1, '#538 the first attempt failed, a second one runs');
  finish(s2, 'busy', { full: 'question' });
  ok(lines() === 2, '#538 the second attempt gets its own line with a button', String(lines()));
  await W.stop(parent);
}

// ---- #662: the When-full question comes after the planned restart and a running background task ----
{
  const RESTART = 'Delivered 1.96.\n\nWAIT: restart', RESULT = 'All built.\nRESULT: done';
  const asked = (parent) => db.prepare("SELECT COUNT(*) AS n FROM messages WHERE conversation = ? AND text LIKE '%the context of the sub-chat is full%'").get(parent).n;
  // Every row: the turns of the sub-chat (answer, full, a task runs), what the item waits for after them, and how often the question was asked.
  /** @type {[string, [string, string | null, boolean?][], string, number][]} */
  const FULL = [
    ['WAIT: restart', [[RESTART, 'question']], 'restart', 0],
    ['a running task', [['The build runs.', 'question', true]], 'background', 0],
    ['WAIT: restart and a running task', [[RESTART, 'question', true]], 'restart', 0],
    ['the restart planned after the question', [['Half way.', 'question'], [RESTART, 'question']], 'restart', 1],
    ['the restart planned after the question, no longer full', [['Half way.', 'question'], [RESTART, null]], 'restart', 1],
    ['a task started after the question', [['Half way.', 'question'], ['The build runs.', 'question', true]], 'background', 1],
    ['a question answered during the wait', [[RESTART, 'question'], ['The version is 1.96.', 'question']], 'restart', 0],
    ['a RESULT line', [[RESULT, 'question']], 'full', 1],
    ['a RESULT line and a running task', [[RESULT, 'question', true]], 'full', 1],
    ['a RESULT line, then a task for a question', [[RESULT, 'question'], ['Looking it up.', 'question', true]], 'full', 1],
    ['neither', [['Half way.', 'question']], 'full', 1],
  ];
  for (const [i, [label, turns, wait, questions]] of FULL.entries()) {
    const parent = start(`p-hold-${i}`, [item('deliver')]), sub = subOf(parent, 1);
    for (const [text, full, task] of turns) { if (task) state(sub).tasks = new Map([['t1', { id: 't1', status: 'busy' }]]); finish(sub, text, { full }); }
    ok(slotsOf(parent)[0]?.wait === wait && results(parent).length === 0 && asked(parent) === questions, `#662 full, ${label}: waits for ${wait}`, `${slotsOf(parent)[0]?.wait} ${short(results(parent))} ${asked(parent)}`);
    if (wait === 'full') { W.further(sub); ok(results(parent)[0]?.outcome === (/RESULT/.test(turns[0][0]) ? 'done' : 'failed'), `#662 full, ${label}: judged after the choice`, short(results(parent))); } else {
      ok(W.further(sub) === false && results(parent).length === 0, `#662 full, ${label}: "continue here" does not judge it`, short(results(parent)));
      state(sub).tasks = null; finish(sub, RESULT, {});
      ok(results(parent)[0]?.outcome === 'done' && subOf(parent, 1) === undefined, `#662 full, ${label}: done in the same sub-chat`, short(results(parent)));
    }
    if (W.state(parent)) await W.stop(parent);
  }
}

// ---- #533: "changed" must be a number ----
{
  makeUser(db, 'boss', 'admin');
  fs.writeFileSync(fileOf('p-save'), '# W\n\n- [ ] a\n');
  let e = null;
  try { await write('p-save.md', '# W\n\n- [ ] b\n', 'not-a-number', 'boss'); } catch (x) { e = x; }
  ok(e?.statusCode === 409 && /\] a/.test(fs.readFileSync(fileOf('p-save'), 'utf8')), '#533 saving with changed = "not-a-number" is refused', e?.message);
  const r = await write('p-save.md', '# W\n\n- [ ] b\n', String(fs.statSync(fileOf('p-save')).mtimeMs), 'boss');
  ok(!!r.changed && /\] b/.test(fs.readFileSync(fileOf('p-save'), 'utf8')), '#533 control: the right time saves');
}
// ---- #394: every state of the fixed line has a text, also in Dutch ----
{
  const { statusCode } = await import('../lib/workplan-status.js');
  const s = (x) => ({ wait: null, ...x }), run = (...slots) => ({ slots, stopped: false });
  const codes = [run(s({ limitUntil: 1 })), run(s({ paused: 'paused' }), s({ paused: 'paused' })), run(s({ wait: 'restart' })), { slots: [], sessionWait: { number: 1, reset: 1 } }, run(s({ limitUntil: 1 }), s({})), run(s({ limitUntil: 1 }), s({ wait: 'full' }))].map(statusCode);
  ok(codes.join() === 'waiting_limit,paused,waiting_restart,waiting_limit,running,waiting_full', '#394 the state per kind of wait; one working item = running', codes.join());
  const read = (f) => fs.readFileSync(new URL(`../public/js/${f}`, import.meta.url), 'utf8');
  const labels = Object.fromEntries([...read('chat-workplan.js').match(/WORKPLAN_STATUS = \{([^}]*)\}/)[1].matchAll(/(\w+): '([^']+)'/g)].map((m) => [m[1], m[2]]));
  ok([...new Set(codes)].every((c) => labels[c] && read('language-nl-2.js').includes(`'${labels[c]}': '`) || c === 'running'), '#394 each has a label and a translation', JSON.stringify(labels));
}
// ---- the modules that were taken out of lib/workplan.js ----
{
  const { announcesRestart } = await import('../lib/workplan/verdict.js');
  ok(['WAIT: restart', 'text\n**WAIT: restart**\n', '`WAIT: restart`', 'wait:  Restart.'].every(announcesRestart) && !['WAIT: restart when done', 'I WAIT: restart', 'WAIT: go', ''].some(announcesRestart), '#327 only a line of its own announces the restart');
  const { separate, keepsOpen } = await import('../lib/workplan/load.js');
  const p = (kind, route, text = 'x') => ({ text, last: kind ? { kind, route } : null });
  ok(!separate(p('small')) && separate(p('large')) && separate(p('small', 'subchat')) && !separate(p('large', 'bundle')) && !separate(p()), 'load line: which item gets its own sub-chat');
  ok(keepsOpen(p('small')) && !keepsOpen(p('medium')) && keepsOpen(p()) && !keepsOpen(p(null, null, 'run the tests')) && !keepsOpen(p(null, null, 'y'.repeat(701))), 'load line: which item keeps its sub-chat open for the next one');
  const csv = fs.readFileSync(process.env.STEWARD_MEASUREMENTS, 'utf8').split('\n');
  ok(/^datum,plan,punt,/.test(csv[0]) && csv.some((l) => /,p-rep,1,100000,0,small,subchat,done,/.test(l)), 'one measurement per item, with one header', csv.find((l) => /p-rep/.test(l)));
  // the wait for the week: the reason, and one timer for the earliest moment
  const { fill } = await import('../lib/text.js');
  const { createSessionWait } = await import('../lib/workplan/session-wait.js');
  const said = []; let woke = 0;
  const w = createSessionWait({ report: (_, t) => said.push(fill(t)), retryMs: 20, wake: () => { woke++; } });
  const run = { parent: 'x' }, reset = Date.now() + 60_000;
  w.sessionWait(run, { number: 3 }, { window: 'seven_day', weekUtil: 0.97, util: 0.4, reset }); w.sessionWait(run, { number: 3 }, { window: 'seven_day', weekUtil: 0.97, util: 0.4, reset });
  ok(said.length === 1 && /item 3 is waiting for the weekly reset .*the week is at 97%/.test(said[0]) && run.sessionWait.reset === reset, 'the wait for the week is reported once', said[0]);
  w.armTimer(run, Date.now());
  await until(() => woke, 1000);
  ok(woke === 1 && run.sessionWait === null, 'an earlier moment replaces the timer');
}
fs.rmSync(tmp, { recursive: true, force: true });
done();
