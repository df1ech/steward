#!/usr/bin/env node
// Sidebar marks (#182): the summary mark of a main chat (public/js/sidebar-marks.js) and the extra list fields from
// the server (lib/sidebar-state.js): what a chat needs from the user, its queue and the state of its work plan.
import './fixtures/env.mjs';
import assert from 'node:assert/strict';
import { ownStatus, summaryOf } from '../public/js/sidebar-marks.js';
import { annotate, needsByChat, planMark } from '../lib/sidebar-state.js';
import { active, permissions } from '../lib/agent/state.js';
import { db } from '../lib/db.js';

// --- own dot
assert.equal(ownStatus({ status: 'waiting', needs: 'question' }), 'question', 'a question card is not a permission');
assert.equal(ownStatus({ status: 'waiting', needs: 'full' }), 'question', 'the When-full choice is a question');
assert.equal(ownStatus({ status: 'waiting', needs: 'permission' }), 'waiting');
assert.equal(ownStatus({ status: 'done', fork_status: 'busy' }), 'busy', 'a busy fork shows as working');
assert.equal(ownStatus({ status: 'error' }), 'error');

// --- summary mark: priority and texts
const mark = (g, kids) => summaryOf(g, kids)?.mark ?? null;
assert.equal(mark({}, []), null, 'nothing to show without sub-chats or plan');
assert.equal(mark({}, [{ status: 'done' }]), null, 'idle sub-chats show nothing');
assert.equal(mark({}, [{ status: 'busy' }]), 'busy');
assert.equal(mark({}, [{ status: 'busy' }, { status: 'error' }]), 'error', 'error outranks working');
assert.equal(mark({}, [{ status: 'error' }, { status: 'waiting', needs: 'permission' }]), 'permission', 'needing you outranks error');
assert.equal(mark({}, [{ status: 'waiting', needs: 'permission' }, { status: 'waiting', needs: 'question' }]), 'question', 'a question outranks a permission');
assert.equal(mark({ plan: 'running' }, []), 'busy', 'a running plan without busy sub-chat (between items) still shows working');
assert.equal(mark({ plan: 'paused' }, []), 'paused');
assert.equal(mark({ plan: 'waiting' }, []), 'paused');
assert.equal(mark({ plan: 'paused' }, [{ status: 'busy' }]), 'busy', 'working outranks paused');
assert.equal(mark({ plan: 'done' }, [{ status: 'done' }]), 'plan-done', 'completely done = green check');
assert.equal(mark({ plan: 'done-failed', plan_failed: 2 }, []), 'plan-warn');
assert.equal(mark({ plan: 'stopped' }, []), 'plan-failed');
assert.equal(mark({ plan: 'failed' }, []), 'plan-failed');
assert.equal(mark({ plan: 'done' }, [{ status: 'error' }]), 'error', 'a later error in a sub-chat outranks the old outcome');
const s = summaryOf({ plan: 'done-failed', plan_failed: 2 }, [{ status: 'busy' }, { status: 'busy' }, { status: 'waiting', needs: 'question' }]);
assert.deepEqual(s.parts, [['{n} working', 2], ['{n} question(s)', 1], ['Work plan done, {n} item(s) failed', 2]]);
assert.equal(summaryOf({}, [{ status: 'waiting', needs: 'question' }]).parts.some(([k]) => k === '{n} working'), false, 'a chat that waits on you is not counted as working');

// --- plan mark from the live run or the stored run
assert.equal(planMark(null, null), null);
assert.equal(planMark({ status: 'running' }, null), 'running');
assert.equal(planMark({ status: 'stopping' }, null), 'running');
assert.equal(planMark({ status: 'quiet' }, null), 'paused');
assert.equal(planMark({ status: 'waiting_full' }, null), 'waiting');
assert.equal(planMark({ status: 'waiting_permission' }, null), 'waiting');
assert.equal(planMark({ status: 'running' }, { status: 'done', failed: 0 }), 'running', 'a live run wins over the stored one');
assert.equal(planMark(null, { status: 'done', failed: 0 }), 'done');
assert.equal(planMark(null, { status: 'done', failed: 3 }), 'done-failed');
assert.equal(planMark(null, { status: 'waiting', failed: 0 }), 'paused');
assert.equal(planMark(null, { status: 'stopped', failed: 0 }), 'stopped');
for (const st of ['error', 'aborted', 'interrupted', 'failed']) assert.equal(planMark(null, { status: st, failed: 0 }), 'failed', st);

// --- needs from the open permission requests
permissions.set('p1', { conversation: 'a', request: { tool: 'Bash' } });
permissions.set('p2', { conversation: 'b', request: { tool: 'AskUserQuestion' } });
permissions.set('p3', { conversation: 'c', request: { tool: 'Bash' } });
permissions.set('p4', { conversation: 'c', request: { tool: 'AskUserQuestion' } });
permissions.set('p5', { conversation: 'd', request: { tool: 'ExitPlanMode' } });
const needs = needsByChat();
assert.equal(needs.get('a'), 'permission');
assert.equal(needs.get('b'), 'question');
assert.equal(needs.get('c'), 'question', 'question wins whatever the order');
assert.equal(needs.get('d'), 'question', 'plan approval is a question');
assert.equal(needs.has('e'), false);

// --- annotate: new fields, input rows untouched; stored runs (a retried item counts by its last outcome)
db.exec(`CREATE TABLE IF NOT EXISTS workplan_runs (parent TEXT PRIMARY KEY, name TEXT NOT NULL, file TEXT NOT NULL, status TEXT NOT NULL,
  current INTEGER, sub TEXT, open TEXT NOT NULL, results TEXT NOT NULL DEFAULT '[]', extra TEXT NOT NULL DEFAULT '{}', started INTEGER NOT NULL, updated INTEGER NOT NULL)`);
const run = db.prepare("INSERT INTO workplan_runs (parent, name, file, status, open, results, started, updated) VALUES (?, 'p', 'f', ?, '[]', ?, 0, 0)");
run.run('ok', 'done', JSON.stringify([{ number: 1, outcome: 'done' }, { number: 2, outcome: 'failed' }, { number: 2, outcome: 'done' }]));
run.run('bad', 'done', JSON.stringify([{ number: 1, outcome: 'done' }, { number: 2, outcome: 'failed' }, { number: 3, outcome: 'stopped' }]));
run.run('stop', 'stopped', '[]');
run.run('broken', 'done', 'not json');
const plans = Object.fromEntries(annotate(['ok', 'bad', 'stop', 'broken'].map((id) => ({ id, status: 'done' }))).map((g) => [g.id, [g.plan, g.plan_failed]]));
assert.deepEqual(plans, { ok: ['done', 0], bad: ['done-failed', 2], stop: ['stopped', 0], broken: ['done', 0] });

active.set('a', { status: 'waiting', queue: [{}, {}], tasks: new Map([['1', { status: 'busy' }], ['2', { status: 'busy' }], ['3', { status: 'done' }]]) });
const rows = [{ id: 'a', status: 'waiting' }, { id: 'e', status: 'done' }];
const out = annotate(rows);
assert.deepEqual(out[0], { id: 'a', status: 'waiting', needs: 'permission', queued: 2, tasks: 2, plan: null, plan_failed: 0 });
assert.deepEqual(out[1], { id: 'e', status: 'done', needs: null, queued: 0, tasks: 0, plan: null, plan_failed: 0 });
assert.equal('needs' in rows[0], false, 'the input rows stay as they are');
// --- background task (#1029): table over own status x needs x tasks x collapsed/expanded x depth
const STATUSES = ['done', 'busy', 'waiting', 'error'], NEEDS = [null, 'permission', 'question', 'full'], TASKS = [0, 2];
const expected = ({ status, needs, tasks }) => (needs === 'question' || needs === 'full' ? 'question' : needs === 'permission' ? 'waiting'
  : status !== 'done' ? status : tasks ? 'background' : 'done');
const rankOf = { question: 5, permission: 4, error: 3, busy: 2, background: 1 };
const inSummary = (k) => (k.needs === 'question' || k.needs === 'full' ? 'question' : k.needs ? 'permission' : k.status === 'error' ? 'error'
  : ownStatus(k) === 'busy' ? 'busy' : ownStatus(k) === 'background' ? 'background' : null);
const chats = STATUSES.flatMap((status) => NEEDS.flatMap((needs) => TASKS.map((tasks) => ({ status, needs, tasks }))));
for (const g of chats) assert.equal(ownStatus(g), expected(g), JSON.stringify(g));
assert.equal(ownStatus({ status: 'done', fork_status: 'busy', tasks: 1 }), 'busy', 'a busy fork outranks its background task');
// The tree collects every level (descendants() in chat-list.js), expanded or not: the mark depends on the set, not on the depth.
for (const k of chats) {
  for (const depth of [1, 2, 3]) {
    const kids = [...Array.from({ length: depth - 1 }, () => ({ status: 'done' })), k];
    assert.equal(mark({}, kids), inSummary(k), `depth ${depth} ${JSON.stringify(k)}`);
  }
  for (const other of chats) {
    const want = [inSummary(k), inSummary(other)].filter(Boolean).sort((x, y) => rankOf[y] - rankOf[x])[0] ?? null;
    assert.equal(mark({}, [k, other]), want, `${JSON.stringify(k)} + ${JSON.stringify(other)}`);
  }
}
const task = { status: 'done', tasks: 2 };
assert.equal(mark({}, [{ status: 'done', tasks: 0 }]), null);
for (const plan of ['paused', 'done', 'done-failed', 'stopped', 'failed']) assert.equal(mark({ plan }, [task]), 'background', `a running task outranks the plan mark ${plan}`);
assert.equal(mark({ plan: 'running' }, [task]), 'busy', 'a running plan is working');
assert.equal(mark({ plan: 'waiting' }, [task]), 'paused', 'a plan that waits for you outranks the task');
assert.deepEqual(summaryOf({}, [task, task, { status: 'busy', tasks: 1 }]).parts, [['{n} working', 1], ['{n} background task(s) running', 4]]);
console.log('ok sidebar-marks');
