// Work plan features #11, #12, #114, #115: stall signal, supervisor layer for sub-chats (owner/admin, log, tools; routes in lib/workplan/supervise-routes.js), Worktree header,
// and the "Check:" command that Steward runs itself (red/green; a command that would ask is red and NOT run).
// Throwaway database and a simulated chat engine (no CLI). Usage: node bin/test-workplan-supervisor.mjs
import './fixtures/env.mjs';
import './fixtures/strict-clock.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { tempData, counter, makeUser, hookOptions } from './fixtures/harness.mjs';
import { until } from './fixtures/fake-claude.mjs';
const tmp = tempData('wp-sup');
const plans = path.join(tmp, 'plans');
fs.mkdirSync(plans);
Object.assign(process.env, { STEWARD_PERMISSION: path.join(tmp, 'p.sock'), STEWARD_WORKPLANS: plans, STEWARD_REPORTS: path.join(tmp, 'reports'),
  STEWARD_MEASUREMENTS: path.join(tmp, 'metingen.csv'), STEWARD_WORKPLAN_PARALLEL: '2' });
for (const k of ['STEWARD_SESSION_STOP', 'STEWARD_SESSION_SERIAL', 'STEWARD_LIMIT_SINCE']) delete process.env[k];
const { ok, done } = counter();

const { db } = await import('../lib/db.js');
const W = await import('../lib/workplan.js');
const agent = await import('../lib/agent.js');
const auth = await import('../lib/auth.js');
const { roleHook } = await import('../lib/roles.js');
const { config } = await import('../lib/config.js');
const { call, turnListeners } = await import('../lib/agent/state.js');
const { keep } = await import('../lib/agent/messages.js');
const { setRules } = await import('../lib/agent/rules.js');
const { readCheck, readWorktree, lintText } = await import('../lib/workplan/plan.js');
const { decideCheck, runCheck, checkWarnings } = await import('../lib/workplan/check-cmd.js');
const { worktreeNote } = await import('../lib/workplan/worktree.js');
const { stallReport, checkmkLines, STALL_MS } = await import('../lib/workplan/stall.js');
const Sup = await import('../lib/workplan/supervise-sub.js');
const { default: Fastify } = await import('fastify');
const SELF = config.self.name;

const sent = [], stopped = [];
const steered = [];
W.inject({ steerText: (sub, text) => { steered.push([sub, text]); throw Object.assign(new Error('Claude is not working on a turn right now.'), { status: 409 }); }, send: (sub, text) => { sent.push({ sub, text }); }, stop: async (sub) => { stopped.push(sub); return true; }, notifyHA: () => {} });
W.init(); W.recover();

const item = (t, extra = '') => `- [ ] ${t}\n  Na: geen\n  Last: klein (~0,1 M) · subchat\n  Machines: ${SELF}\n${extra}`;
const writePlan = (name, items, header = 'Onbewaakt: ja') => fs.writeFileSync(path.join(plans, `${name}.md`), `# Werkplan: ${name}\n\n${header}\n\n${items.join('')}`);
const start = (name, owner = null) => { const parent = agent.fresh(owner ? 'ask' : 'all', 'auto', '', owner ? { owner } : undefined); W.start(parent, name); return parent; };
const subOf = (parent, n) => (W.state(parent)?.active || []).find((a) => a.point === n)?.sub;
const results = (parent) => JSON.parse(db.prepare('SELECT results FROM workplan_runs WHERE parent = ?').get(parent)?.results || '[]');
const finish = (sub, text) => { keep(sub, 'assistant', text); call(turnListeners, sub, { status: 'done', stopped: false, intern: false, full: null }); };

// ---- #115 parsing and lint ----
{
  ok(JSON.stringify(readCheck(['Check: test -f /x @lokaal'])) === '{"command":"test -f /x","machine":"lokaal"}', '#115 Check line with machine');
  ok(readCheck(['Check: ls /tmp'])?.machine === null && readCheck(['Check: ls /tmp']).command === 'ls /tmp', '#115 Check line without machine');
  ok(readCheck(['Machines: x']) === null, '#115 no Check line = null');
  ok(lintText(`# W\n${item('a', '  Check: \n')}`).some((e) => /no command/.test(e.message)), '#115 empty Check is a lint error');
  ok(lintText(`# W\n${item('a', '  Check: true\n')}`).length === 0, '#115 a good Check line lints clean');
  const adminItem = lintText(`# W\n${item('a')}`);
  ok(adminItem.length === 0, '#115 a missing Check is no lint error (only a warning)');
  const parsed = { points: [{ ready: false, kind: 'admin', check: null }, { ready: false, kind: 'code', check: null }, { ready: false, kind: 'admin', check: { command: 'true' } }] };
  ok(checkWarnings(parsed).length === 1 && checkWarnings(parsed)[0].point === 1, '#115 warning only for an admin item without Check');
}
// ---- #114 parsing ----
{
  ok(readWorktree(['Worktree: /home/x/repo']) === '/home/x/repo' && readWorktree(['Worktree: /home/x/repo/']) === '/home/x/repo', '#114 Worktree header parsed');
  ok(readWorktree([]) === null, '#114 no header = null');
  for (const bad of ['relative/path', '/a/../b', '/a b', '/a;rm -rf x', '$(x)', '/', '']) ok(readWorktree([`Worktree: ${bad}`]) === 'invalid', `#114 rejected: ${JSON.stringify(bad)}`);
  ok(lintText(`# W\nWorktree: nope\n${item('a')}`).some((e) => /Worktree/.test(e.message)), '#114 invalid Worktree header is a lint error');
  ok(lintText(`# W\nWorktree: /home/x/repo\n${item('a')}`).length === 0, '#114 plan with a good header lints clean');
  const run = { name: 'plan-x', context: '# W\nWorktree: /home/x/repo\n' };
  const note = worktreeNote(run, 3);
  ok(/worktree add \/home\/x\/repo-wp\/plan-x-3 -b wp\/plan-x-3/.test(note) && /merge --abort/.test(note) && /status --porcelain/.test(note), '#114 note: fixed path, branch, guarded merge');
  ok(worktreeNote({ name: 'plan-x', context: '# W\n' }, 1) === '' && worktreeNote({ name: 'a b', context: run.context }, 1) === '', '#114 no header / unsafe plan name = no change');
  writePlan('wt', [item('one')], 'Onbewaakt: ja\nWorktree: /srv/repo');
  start('wt');
  ok(sent.some((s) => /Git worktree for this item/.test(s.text) && /\/srv\/repo-wp\/wt-1/.test(s.text)), '#114 the assignment of the item carries the worktree instructions');
}
// ---- #115 decision and run ----
{
  const flag = path.join(tmp, 'flag');
  const pt = (machines = [{ name: SELF }]) => ({ machines });
  const freeSub = agent.fresh('read', 'auto', '');
  const read = (command, machine = null) => decideCheck({ command, machine }, pt(), freeSub);
  // the level and machine rules of the item's sub-chat decide, as for its own Bash calls
  const strict = agent.fresh('ask', 'auto', ''), ruled = agent.fresh('ask', 'auto', ''), all = agent.fresh('all', 'auto', '');
  setRules(ruled, { [SELF]: 'read' });
  const strictD = decideCheck({ command: 'true' }, pt(), strict);
  ok(!strictD.run && strictD.red === true && /would ask/.test(strictD.reason), '#115 NEGATIVE: strict level without a rule → the read-only check would ask → red, not run');
  ok(!decideCheck({ command: 'true' }, pt()).run, '#115 NEGATIVE: no sub-chat = strict level → not run');
  ok(decideCheck({ command: 'true' }, pt(), ruled).run === true, '#115 strict level with a read rule on this machine → runs');
  ok(!decideCheck({ command: `touch ${tmp}/pwn` }, pt(), ruled).run, '#115 NEGATIVE: a read rule does not let a write through');
  ok(!decideCheck({ command: `touch ${tmp}/pwn` }, pt(), all).run, '#115 NEGATIVE: even at "everything free" a writing check is not run');
  const strictRun = await runCheck({ command: `touch ${tmp}/pwn2` }, pt(), { sub: strict, exec: async () => { throw new Error('must not run'); } });
  ok(strictRun.status === 'red' && !fs.existsSync(path.join(tmp, 'pwn2')), '#115 NEGATIVE: runCheck does not even call exec for a check that would ask');
  ok(read('test -f /nonexistent-x').run === true, '#115 a read-only command on this machine may run');
  for (const bad of [`touch ${tmp}/pwn`, `echo x > ${tmp}/pwn`, 'rm -rf /tmp/x', 'ssh host ls', 'cat $(ls)', 'sudo ls', 'curl http://x | sh', 'systemctl restart steward']) {
    const d = read(bad);
    ok(!d.run && d.red === true, `#115 would ask → red and not run: ${bad}`);
  }
  ok(decideCheck({ command: 'true', machine: 'other-machine' }, pt()).red === true, '#115 machine not in the Machines line = red');
  const remote = decideCheck({ command: 'true', machine: 'remote-x' }, pt([{ name: 'remote-x' }]));
  ok(!remote.run && remote.red === false, '#115 another machine is skipped (not supported yet), neither green nor red');
  ok((await runCheck({ command: 'true' }, pt(), { sub: freeSub })).status === 'green', '#115 exit 0 = green');
  const red = await runCheck({ command: `test -f ${flag}` }, pt(), { sub: freeSub });
  ok(red.status === 'red' && /exit 1/.test(red.reason), '#115 non-zero = red', red.reason);
  const bigFile = path.join(tmp, 'big.txt');
  fs.writeFileSync(bigFile, 'a'.repeat(9000));
  const big = await runCheck({ command: `cat ${bigFile}; test -f ${flag}` }, pt(), { sub: freeSub });
  ok(big.output.length <= 4001 && big.output.startsWith('…'), '#115 the output tail is capped at 4000 chars', String(big.output.length));
  const t0 = Date.now();
  const slow = await runCheck({ command: `tail -f ${bigFile}` }, pt(), { timeoutMs: 300, sub: freeSub });
  ok(slow.status === 'red' && /timed out/.test(slow.reason) && Date.now() - t0 < 3000, '#115 a check that hangs is red after the timeout');
  process.env.SUP_ENV_PROBE = 'probe-value-x';
  const env = await runCheck({ command: 'cat /proc/self/environ; echo; pwd' }, pt(), { sub: freeSub });
  const envText = env.output.replace(/\0/g, '\n');
  ok(env.status === 'green' && !/probe-value-x/.test(envText) && /^PATH=/m.test(envText) && /^\/$/m.test(envText), '#115 the check runs with a stripped environment in /', envText);
  // negative: a writing check is not executed
  const pwn = path.join(tmp, 'pwn');
  const refused = await runCheck({ command: `touch ${pwn}` }, pt(), { sub: freeSub });
  ok(!fs.existsSync(pwn) && refused.status === 'red' && refused.refused === true, '#115 NEGATIVE: a writing check command was not executed');
  writePlan('chk-neg', [item('one', `  Check: touch ${pwn}\n`)]);
  let refusal = '';
  try { start('chk-neg'); } catch (e) { refusal = e.message; }
  ok(/item 1: "Check:" can never run: .*not a read-only command/.test(refusal), '#392 a plan with a check that may never run does not start', refusal);
  // refused by the strict level only: red, and no second attempt on a stronger model
  writePlan('chk-strict', [item('one', '  Check: cat /etc/hostname\n')]);
  const parent = agent.fresh('ask', 'auto', '');
  W.start(parent, 'chk-strict');
  finish(subOf(parent, 1), 'did it\nRESULT: done all fine');
  await until(() => results(parent).length > 0);
  const r = results(parent);
  ok(r.length === 1 && r[0].outcome === 'failed' && /check failed/.test(r[0].rule) && !r[0].again && !subOf(parent, 1), '#392 a refused check is red without a retry', JSON.stringify(r.map((x) => [x.outcome, x.rule, x.again])));
  await W.stop(parent);
  // green and red through the runner
  writePlan('chk-red', [item('one', `  Check: test -f ${flag}\n`)]);
  const p2 = start('chk-red');
  finish(subOf(p2, 1), 'did it\nRESULT: done all fine');
  await until(() => results(p2).some((x) => x.outcome === 'failed'));
  const r2 = results(p2);
  ok(r2.some((x) => x.outcome === 'failed' && /check failed \(exit 1\)/.test(x.rule)) && !r2.some((x) => x.outcome === 'done'), '#115 red check → item failed, not done', JSON.stringify(r2.map((x) => [x.outcome, x.rule])));
  await W.stop(p2);
  fs.writeFileSync(flag, 'x');
  writePlan('chk-green', [item('one', `  Check: test -f ${flag}\n`)]);
  const p3 = start('chk-green');
  finish(subOf(p3, 1), 'did it\nRESULT: done all fine');
  ok(await until(() => results(p3).some((x) => x.outcome === 'done')), '#115 green check → item done');
  writePlan('chk-none', [item('one')]);
  const p4 = start('chk-none');
  finish(subOf(p4, 1), 'did it\nRESULT: done all fine');
  ok(results(p4).some((x) => x.outcome === 'done'), '#115 an item without Check is judged as before (synchronously)');
}
// ---- #11 stall signal ----
{
  const now = 10_000_000_000;
  const snap = (o) => ({ name: 'p', unattended: true, status: 'running', sessionWaitUntil: 0, keptAt: now - 5 * 60_000, slots: [], ...o });
  const st = (o, now2 = now) => stallReport([snap(o)], { now: now2 })[0];
  ok(st({}).state === 'ok', '#11 recent progress = ok');
  ok(st({ keptAt: now - STALL_MS - 1 }).state === 'stalled', '#11 no progress for 60 min = stalled');
  ok(st({ keptAt: now - STALL_MS - 1, slots: [{ number: 2, sub: 's', activeAt: now - 60_000 }] }).state === 'ok', '#11 a sub-chat that is active counts as progress');
  ok(st({ keptAt: now - STALL_MS - 1, sessionWaitUntil: now + 1000 }).state === 'waiting', '#11 a wait for the session reset is not a stall');
  ok(st({ keptAt: now - STALL_MS - 1, slots: [{ number: 1, sub: 's', limitUntil: now + 5000, activeAt: 0 }] }).state === 'waiting', '#11 a wait for the usage limit is not a stall');
  ok(stallReport([snap({ unattended: false, keptAt: 0 })], { now }).length === 0, '#11 an attended run is not reported');
  ok(/^1 "Steward plan p" quiet_min=\d+;60 stalled/.test(checkmkLines(stallReport([snap({ keptAt: 0 })], { now }))[0]) && /^0 /.test(checkmkLines([])[0]), '#11 Checkmk lines: WARN for stalled, OK when nothing runs');
  writePlan('stall-live', [item('one')]);
  const parent = start('stall-live');
  ok(W.stallOverview().some((r) => r.name === 'stall-live' && r.state === 'ok'), '#11 the live runs appear in the overview');
  await W.stop(parent);
}
// ---- #12 supervisor layer ----
{
  const admin = makeUser(db, 'boss', 'admin'), alice = makeUser(db, 'alice', 'user'), bob = makeUser(db, 'bob', 'user');
  writePlan('sup', [item('one'), item('two')]);
  const parent = start('sup', alice.id);
  const sub1 = subOf(parent, 1), sub2 = subOf(parent, 2);
  ok(!!sub1 && !!sub2, '#12 two items run in parallel');
  const S = { admin, alice, bob };
  const control = (who, p = parent) => Sup.mayControl(who === 'chat' ? { chat: p } : { user: S[who].id, role: who === 'admin' ? 'admin' : 'user' }, p) ? 1 : 0;
  ok(control('alice') && control('admin') && control('chat') && !control('bob'), '#12 owner, admin and the main chat itself may control; a stranger may not');
  ok(!Sup.mayControl({ chat: sub1 }, parent), '#12 a sub-chat cannot control its own plan');
  // routes: with the role hook a stranger gets 404; without it the handler itself says 403
  const hooked = Fastify(); hooked.addHook('preHandler', roleHook(hookOptions(auth, agent)));
  const { routes } = await import('../lib/chat-routes.js');
  routes(hooked); await hooked.ready();
  const plain = Fastify(); routes(plain); await plain.ready();
  const req = (app, who, method, url, payload = method === 'GET' ? undefined : {}) => app.inject({ method, url, payload, headers: { cookie: who.cookie, 'content-type': 'application/json', origin: 'x' } });
  const url = (a, sub = sub1) => `/api/conversations/${parent}/workplan/sub/${sub}/${a}`;
  ok((await req(hooked, bob, 'POST', url('stop'))).statusCode === 404, '#12 role hook: a stranger does not even see the chat (404)');
  const plain403 = await req(plain, bob, 'POST', url('stop'));
  ok(plain403.statusCode === 403 && !!subOf(parent, 1), '#12 handler: a stranger gets 403 and nothing is stopped', String(plain403.statusCode));
  ok((await req(plain, bob, 'GET', url('report'))).statusCode === 403 && (await req(plain, bob, 'GET', `/api/conversations/${parent}/workplan/supervisor-log`)).statusCode === 403, '#12 report and log: 403 for a stranger');
  ok(![401, 403, 404].includes((await req(plain, alice, 'POST', url('steer'), { text: 'use B' })).statusCode), '#12 steer route reachable by the owner');
  // steer is wired to agent.steerText (#90); a sub-chat without a working turn refuses it (409). Without a mechanism pause is 501.
  const idleSteer = await req(plain, alice, 'POST', url('steer'), { text: 'use B instead' });
  ok(idleSteer.statusCode === 409 && steered.at(-1)?.join('|') === `${sub1}|use B instead`, '#12 steer goes to agent.steerText of that sub-chat; without a working turn 409', `${idleSteer.statusCode} ${JSON.stringify(steered)}`);
  Sup.setMechanism(null); // the pause mechanism of #267 is wired by the runner; unplugged it answers 501
  const noPause = await req(plain, alice, 'POST', url('pause'));
  ok(noPause.statusCode === 501 && /#90/.test(noPause.json().message), '#12 pause without a mechanism (501)', noPause.body.slice(0, 80));
  ok((await req(plain, alice, 'POST', url('bogus'))).statusCode === 400, '#12 unknown action = 400');
  // CSRF: controlling is POST only (a cross-site GET or link cannot trigger it) and every non-GET request passes the global origin hook in server.js
  ok([404, 405].includes((await req(plain, alice, 'GET', url('stop'))).statusCode) && !!subOf(parent, 1), '#12 CSRF: a GET on a control action does nothing');
  const serverSrc = fs.readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  // The only exemption (#119) is the fixed list of Bearer-key hook routes; the supervisor routes are not on it.
  ok(/!\['GET', 'HEAD'\]\.includes\(req\.method\) && req\.headers\.origin !== ORIGIN( && !originFree\(routePattern\(req\)\))?\)[\s\S]{0,80}403/.test(serverSrc), '#12 CSRF: the global origin check (403) still covers every POST');
  const { originFree } = await import('../lib/api-hooks.js');
  ok(!originFree('/api/conversations/:id/workplan/sub/:sub/:action') && !originFree('/api/conversations/:id/workplan/stop'), '#12 CSRF: the supervisor routes are not exempt from the origin check');
  ok((await req(plain, alice, 'POST', url('stop', 'nonexistent-sub'))).statusCode === 404, '#12 a sub-chat that is not an item of this run = 404');
  const calls = [];
  Sup.setMechanism({ steer: async (sub, text) => calls.push(['steer', sub, text]), pause: async (sub) => calls.push(['pause', sub]), resume: async (sub) => calls.push(['resume', sub]) });
  const steer = await req(plain, alice, 'POST', url('steer'), { text: 'use B instead' });
  ok(steer.statusCode === 200 && calls[0]?.join('|') === `steer|${sub1}|use B instead`, '#12 steer goes through the mechanism, to that sub-chat only', JSON.stringify(calls));
  ok((await req(plain, alice, 'POST', url('steer'), { text: '' })).statusCode === 400, '#12 an empty steer is refused');
  ok((await req(plain, alice, 'POST', url('pause'))).statusCode === 200 && calls.length === 2, '#12 pause through the mechanism');
  const stop = await req(plain, admin, 'POST', url('stop', sub2));
  ok(stop.statusCode === 200 && !subOf(parent, 2) && !!subOf(parent, 1), '#12 stop acts on that sub-chat only', JSON.stringify(W.state(parent)?.active));
  const log = (await req(plain, alice, 'GET', `/api/conversations/${parent}/workplan/supervisor-log`)).json().log;
  ok(log.length >= 4 && log.some((l) => l.action === 'stop' && l.actor === `user:${admin.id}`) && log.some((l) => /refused/.test(l.outcome)), '#12 every action (also refused ones) is logged with who did it', JSON.stringify(log.map((l) => [l.action, l.outcome.slice(0, 20)])));
  ok(sent.every((s) => !/use B instead/.test(s.text)), '#12 the call layer itself sends nothing to the sub-chat (the mechanism does)');
  // report: capped and masked
  fs.mkdirSync(path.join(tmp, 'reports', 'sup'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'reports', 'sup', '1.md'), `${'x'.repeat(5000)}\npassword: hunter2hunter2 end`);
  const rep = (await req(plain, alice, 'GET', url('report'))).json();
  ok(rep.ok && rep.message.length < 3200 && !/hunter2hunter2/.test(rep.message), '#12 report is capped and secrets are masked', String(rep.message.length));
  // tool path: only the main chat itself
  ok(/Refused/.test(await Sup.toolSubControl(sub1, { sub: sub2, action: 'stop' })), '#12 tool: a sub-chat cannot control other items');
  ok(/Refused/.test(await Sup.toolSubControl(agent.fresh('ask', 'sonnet', 'low'), { sub: sub1, action: 'stop' })), '#12 tool: another main chat cannot control this run');
  ok(/pause sent/.test(await Sup.toolSubControl(parent, { sub: sub1, action: 'pause' })), '#12 tool: the main chat can pause its own item');
  ok(/Refused/.test(await Sup.toolSubReport(sub1, { sub: sub1 })), '#12 tool report: only from the main chat');
  Sup.setMechanism(null);
  await W.stop(parent);
}
// the result of an ended item keeps its sub-chat id, so the report of a finished (or failed) item can still be read
{
  fs.mkdirSync(path.join(tmp, 'reports', 'subkeep'), { recursive: true });
  writePlan('subkeep', [item('one'), item('two')]);
  const parent = start('subkeep');
  const s1 = subOf(parent, 1), s2 = subOf(parent, 2);
  // written by the items themselves, after their start (an older report is set aside then, #395)
  fs.writeFileSync(path.join(tmp, 'reports', 'subkeep', '1.md'), 'report of the first item');
  fs.writeFileSync(path.join(tmp, 'reports', 'subkeep', '2.md'), 'report of the failed item');
  finish(s1, 'did it\nRESULT: done all fine');
  finish(s2, 'broke\nRESULT: FAILED cannot do it');
  await until(() => results(parent).length === 2);
  const r = results(parent);
  ok(r.find((x) => x.number === 1)?.sub === s1 && r.find((x) => x.number === 2)?.sub === s2, 'the stored results carry the sub-chat id (done and failed)', JSON.stringify(r.map((x) => [x.number, x.outcome, !!x.sub])));
  const done1 = await Sup.toolSubReport(parent, { sub: s1 }), failed2 = await Sup.toolSubReport(parent, { sub: s2 });
  ok(/^Item 1:\nreport of the first item/.test(done1), 'subReport of a finished item gives its report, no 404', done1.slice(0, 80));
  ok(/^Item 2:\n/.test(failed2) && /cannot do it/.test(failed2), 'subReport of a FAILED item gives its (archived) answer, no 404', JSON.stringify(failed2.slice(0, 120)));
  ok(/belongs to no item/.test(await Sup.toolSubReport(parent, { sub: 'no-such-sub' })), 'subReport of an unknown sub-chat keeps the existing fallback');
  await W.stop(parent);
}
// approvals: the report tool is free, the control tool is not (the permission path asks first)
{
  const src = fs.readFileSync(new URL('../lib/agent/approvals.js', import.meta.url), 'utf8');
  ok(/FREE_TOOLS = new Set\([^)]*workplan_subreport/.test(src) && !/FREE_TOOLS = new Set\([^)]*workplan_control/.test(src), '#12 workplan_control is not a free tool');
}
done();
