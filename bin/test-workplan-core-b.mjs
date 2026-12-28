// Work plan core B: tick off by number AND text, warning for a hanging tool (unattended), "stopped" only when really
// stopped, a plan waiting for a usage limit does not block a calm restart.
// Usage: node bin/test-workplan-core-b.mjs
import './fixtures/env.mjs';
import { allowFreedoms } from './fixtures/freedoms.mjs';
import './fixtures/strict-clock.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'core-b-'));
const plans = path.join(tmp, 'plans');
fs.mkdirSync(plans);
process.env.STEWARD_DATA = tmp; process.env.STEWARD_PERMISSION = path.join(tmp, 'p.sock');
allowFreedoms(process.env.STEWARD_DATA);
process.env.STEWARD_WORKPLANS = plans; process.env.STEWARD_REPORTS = path.join(tmp, 'reports');
process.env.STEWARD_MEASUREMENTS = path.join(tmp, 'measurements.csv');
process.env.STEWARD_WORKPLAN_PARALLEL = '1';
process.env.STEWARD_TOOL_HANG_MINUTES = '120';
let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const { db } = await import('../lib/db.js');
const W = await import('../lib/workplan.js');
const agent = await import('../lib/agent.js');
const { tickOff } = await import('../lib/workplan/plan.js');
const { call, turnListeners, setStatus, state: chatState } = await import('../lib/agent/state.js');
const { keep } = await import('../lib/agent/messages.js');
const { busy } = await import('../lib/restart.js');

const sent = [], stopped = [];
let stopResult = true;
W.inject({ send: (sub, text) => { sent.push({ sub, text }); }, stop: async (sub) => { stopped.push(sub); return stopResult; }, notifyHA: () => {} });
W.init(); W.recover();

const item = (t, na = 'geen') => `- [ ] ${t}\n  Na: ${na}\n  Last: klein (~0,1 M) · subchat\n  Machines: geen\n`;
const writePlan = (name, items, header = '') => fs.writeFileSync(path.join(plans, `${name}.md`), `# Werkplan: ${name}\n\n${header}\n\n${items.map(([t, na]) => item(t, na)).join('')}`);
const startPlan = (name) => { const parent = agent.fresh('all', 'auto', ''); W.start(parent, name); return parent; };
const subOf = (parent, n) => (W.state(parent)?.active || []).find((a) => a.point === n)?.sub;
const finish = (sub, text, info = {}) => { keep(sub, 'assistant', text); call(turnListeners, sub, { status: 'done', stopped: false, intern: false, full: null, ...info }); };
const messagesOf = (parent) => db.prepare('SELECT text FROM messages WHERE conversation = ?').all(parent).map((r) => r.text).join('\n');
const read = (name) => fs.readFileSync(path.join(plans, `${name}.md`), 'utf8');

// ---- 1. tickOff by number and text ----
{
  const f = path.join(plans, 't1.md');
  const w = (t) => fs.writeFileSync(f, t);
  w('# W\n\n- [ ] First **thing**\n- [ ] Second   `item` here\n  Na: 1\n');
  tickOff(f, 2, 'second item   here');
  ok(/- \[ \] First/.test(fs.readFileSync(f, 'utf8')) && /- \[x\] Second/.test(fs.readFileSync(f, 'utf8')), '1 text matches after normalizing whitespace and markdown');
  w('# W\n\n- [ ] First\n- [ ] Second\n');
  let err = null; try { tickOff(f, 2, 'First'); } catch (e) { err = e; }
  ok(err && !/\[x\]/.test(fs.readFileSync(f, 'utf8')), '1 wrong text: error, no tick', err?.message);
  w('# W\n\n- [ ] Same\n- [ ] Same\n');
  err = null; try { tickOff(f, 1, 'Same'); } catch (e) { err = e; }
  ok(err && /more than once/.test(err.message) && !/\[x\]/.test(fs.readFileSync(f, 'utf8')), '1 text twice in the plan: error, no tick', err?.message);
  err = null; try { tickOff(f, 5, 'Same'); } catch (e) { err = e; }
  ok(err && /does not exist/.test(err.message), '1 missing number: error');
  w('# W\n\n- [ ] A\n- [ ] B\n');
  tickOff(f, 1);
  ok(/- \[x\] A/.test(fs.readFileSync(f, 'utf8')), '1 without text: number only (older callers)');
}

// ---- 2. closePoint: ✓ with a duplicate text → no tick, line in the chat; normal ✓ ticks ----
{
  writePlan('p-dup', [['Same', 'geen'], ['Other', 'geen']]);
  const parent = startPlan('p-dup');
  writePlan('p-dup', [['Same', 'geen'], ['Same', 'geen']]); // edited while it runs: the lint refuses this at the start
  const sub = subOf(parent, 1);
  finish(sub, 'RESULTAAT: klaar fine');
  ok(!/\[x\]/.test(read('p-dup')), '2 duplicate text: nothing ticked');
  ok(/NOT ticked off/.test(messagesOf(parent)), '2 the chat gets a message', messagesOf(parent).match(/[^\n]*NOT ticked[^\n]*/)?.[0]);
  await W.stop(parent);
  writePlan('p-ok', [['Alpha one', 'geen'], ['Beta two', 'geen']]);
  const p2 = startPlan('p-ok');
  finish(subOf(p2, 1), 'RESULTAAT: klaar fine');
  ok(/\[x\] Alpha one/.test(read('p-ok')) && /\[ \] Beta two/.test(read('p-ok')), '2 normal item is ticked');
  await W.stop(p2);
}

// ---- 3. hanging tool in an unattended plan: one warning, nothing stopped ----
{
  writePlan('p-hang', [['one']], 'Onbewaakt: ja');
  const parent = startPlan('p-hang');
  const sub = subOf(parent, 1);
  setStatus(sub, 'busy', 'working');
  chatState(sub).openTools = new Set(['tool-1']);
  const n0 = stopped.length;
  W.watchdog(Date.now() + 60 * 60_000);
  ok(!/may be hanging/.test(messagesOf(parent)), '3 a tool that runs 60 min: no warning (limit 120)');
  W.watchdog(Date.now() + 3 * 3_600_000);
  W.watchdog(Date.now() + 4 * 3_600_000);
  const count = (messagesOf(parent).match(/may be hanging/g) || []).length;
  ok(count === 1, '3 a tool that runs 3 h: exactly one warning', String(count));
  ok(stopped.length === n0, '3 the turn is not stopped');
  chatState(sub).openTools = new Set();
  await W.stop(parent);
}

// ---- 4. stop: "stopped" only when the sub-chat is really not busy any more ----
{
  writePlan('p-stop', [['one']]);
  const parent = startPlan('p-stop');
  const sub = subOf(parent, 1);
  setStatus(sub, 'busy', 'working');
  stopResult = true;
  await W.stop(parent);
  await sleep(3500);
  ok(!!W.state(parent) && /\[ \]/.test(read('p-stop')) && !/⏹ Item 1/.test(messagesOf(parent)), '4 still busy after the safety net: not reported as stopped yet');
  setStatus(sub, 'done');
  await sleep(3500);
  ok(/⏹ Item 1/.test(messagesOf(parent)), '4 once not busy: reported as stopped', messagesOf(parent).slice(-120));
}

// ---- 5. restart: a plan that waits for a usage limit does not block ----
{
  const d = new Database(':memory:');
  d.exec(`CREATE TABLE conversations (id TEXT, title TEXT, turn TEXT); CREATE TABLE workplan_runs (parent TEXT, name TEXT, status TEXT, extra TEXT)`);
  const put = (slots) => { d.exec('DELETE FROM workplan_runs'); d.prepare('INSERT INTO workplan_runs VALUES (?,?,?,?)').run('p', 'plan', 'running', JSON.stringify({ slots })); };
  put([{ sub: 's1', current: 1, limitUntil: Date.now() + 3_600_000 }]);
  ok(busy(d).length === 0, '5 a slot waiting for a limit does not block the restart');
  put([{ sub: 's1', current: 1, limitUntil: null }]);
  ok(busy(d).length === 1, '5 a running slot still blocks');
  put([{ sub: 's1', current: 1, limitUntil: Date.now() + 1 }, { sub: 's2', current: 2 }]);
  ok(busy(d).length === 1, '5 mixed: the running one blocks');
}

console.log(`\n${good} ok, ${bad} failed`);
process.exit(bad ? 1 : 0);
