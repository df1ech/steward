#!/usr/bin/env node
// Audit 17 (#342, #482, #484-#487, #650): the wait watchdog sees real ages in a container, reads the loops a shell really
// runs, and gives no false verdicts. Loop texts, fixture process snapshots, the alert bookkeeping over many scans, and real
// processes of our own user (a waiting flock, a wait helper that is a script).
// Usage: node bin/test-wait-rules.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { tempData, counter } from './fixtures/harness.mjs';

const tmp = tempData('wait-rules');
const { ok, done } = counter();
const { evaluate, collect, pollTargets, DEFAULT_RULES } = await import('../lib/workplan/wait-watch.js');
const { scriptOf, waitLoops } = await import('../lib/workplan/wait-loops.js');
const { readSnapshot } = await import('../lib/workplan/wait-proc.js');
const { createWaitAlert, remoteTargets } = await import('../lib/workplan/wait-alert.js');
const { stallReport } = await import('../lib/workplan/stall.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MIN = 60_000, uid = process.getuid();
const file = (name, agoSec = 0) => { const f = path.join(tmp, name); fs.writeFileSync(f, 'x'); const t = new Date(Date.now() - agoSec * 1000); fs.utimesSync(f, t, t); return f; };

// ---- #342: ages on the clock of the start times ----
{
  const own = readSnapshot().procs.get(process.pid);
  ok(Math.abs(own.ageMs - process.uptime() * 1000) < 1500, 'the age of our own process in a real snapshot matches process.uptime()', `${own.ageMs} vs ${process.uptime() * 1000}`);
}

// ---- #482, #487: which loops, waiting for what ----
{
  const none = {
    'a pid in a variable': 'while [ -e /proc/$PID ]; do sleep 5; done',
    'a file in a variable': 'while [ -e "$LOCK" ]; do sleep 5; done',
    'a relative path': 'while [ -e run.lock ]; do sleep 5; done',
    'a file of another machine (run-on)': "run-on ct:122 'while [ -e /tmp/build.pid ]; do sleep 5; done'",
    'a pid of another machine (ssh)': "ssh proxmox 'while kill -0 987654; do sleep 5; done'",
    'pct exec': "pct exec 122 -- bash -c 'until [ -e /tmp/x ]; do sleep 5; done'",
    'ssh with a heredoc': "ssh proxmox bash -s <<'EOF'\nuntil [ -e /tmp/x ]; do sleep 5; done\nEOF\n",
    'a compound condition': 'until [ -s /tmp/log ] && grep -q DONE /tmp/log; do sleep 5; done',
    'a test inside [ -a ]': 'until [ -e /tmp/a -a -e /tmp/b ]; do sleep 5; done',
    'a glob': 'until [ -e /tmp/out*.json ]; do sleep 5; done',
    'loop text that is only printed': "echo 'until [ -e /tmp/x ]; do sleep 5; done' # while kill -0 1234; do sleep 1; done",
    'waiting for a pid to appear': 'until kill -0 99; do sleep 1; done',
  };
  for (const [name, text] of Object.entries(none)) ok(pollTargets(text).length === 0, `no target: ${name}`, JSON.stringify(pollTargets(text)));
  const same = (text, want) => JSON.stringify(pollTargets(text)) === JSON.stringify(want);
  ok(same('until [ ! -e "/run/x.lock" ]; do sleep 5; done', [{ file: '/run/x.lock', wantExists: false }]), 'target: negation inside the brackets, quoted path');
  ok(same('until [[ -f /w/a.ok ]] 2>/dev/null; do sleep 5; done', [{ file: '/w/a.ok', wantExists: true }]), 'target: [[ ]] with a redirection');
  ok(same('while kill -0 4242 2>/dev/null; do sleep 5; done', [{ pid: 4242 }]), 'target: kill -0 with a redirection');
  ok(same("cat > /tmp/f <<EOF\nit's text\nEOF\nuntil [ -e /w/done ]; do sleep 5; done", [{ file: '/w/done', wantExists: true }]), 'target: a local loop after a heredoc');
  ok(same("ssh proxmox true; while kill -0 77; do sleep 5; done", [{ pid: 77 }]), 'target: a local loop after a finished ssh');
  const wrapped = ['/bin/bash', '-c', `source /x/snap.sh && \\eval 'cd /x; until [ -e '"'"'/w/a b'"'"' ] ; do sleep 9; done; until [ -e /w/c ]; do sleep 5; done' < /dev/null && pwd -P >| /tmp/cwd`];
  ok(scriptOf(wrapped).startsWith("cd /x; until [ -e '/w/a b' ]") && scriptOf(wrapped).endsWith('done'), 'the command the CLI wraps in eval is unwrapped', scriptOf(wrapped));
  const l = waitLoops(scriptOf(wrapped));
  ok(l.length === 2 && l[1].target.file === '/w/c' && l[1].body.includes('sleep 5') && !l[1].body.includes('sleep 9'), 'every loop with its own body');
  const t0 = Date.now();
  waitLoops(`${'while '.repeat(20000)}`); waitLoops('\n'.repeat(60000)); waitLoops(`until [ -e ${' '.repeat(60000)}`); waitLoops('do;'.repeat(20000)); waitLoops("'".repeat(60001));
  ok(Date.now() - t0 < 1500, 'odd long texts are read in linear time', `${Date.now() - t0} ms`);
}

// ---- fixture snapshots ----
let nextIno = 100;
const proc = (pid, ppid, argv, extra = {}) => ({ pid, ppid, argv, args: argv.join(' ').slice(0, 400), comm: path.basename(argv[0]), state: 'S', wchan: 'do_wait', uid, ageMs: 30 * MIN, cpuMs: 0, fds: [], fdsRead: true, io: null, ...extra });
const snap = (procs, { at = 1e12, locks = [], partial = false, load = [3, 3, 3] } = {}) => ({ at, load, cpus: 4, partial, locks, procs: new Map([proc(1, 0, ['init']), proc(10, 1, ['claude']), ...procs].map((p) => [p.pid, p])) });
const roots = [{ chat: 'c', pid: 10 }];
// The kinds found in scan after scan (2 min apart) of the same processes.
function scans(n, make, options = {}) {
  let previous = null; const out = [];
  for (let i = 0; i < n; i++) { const s = make(i, Date.now() + i * 2 * MIN); out.push(evaluate(s, { roots, history: [], previous, ...options }).findings.map((f) => f.kind).join('+')); previous = s; }
  return out;
}
const loop = (text, interval = '5', ageMs = 2000) => [proc(20, 10, ['/bin/bash', '-c', text]), proc(21, 20, ['sleep', interval], { ageMs })];
{
  const gone = '/nonexistent/x.lock', here = file('here.done', 7200);
  const quiet = (name, text, interval) => ok(scans(3, (_, at) => snap(loop(text, interval), { at })).every((k) => !k), `no finding: ${name}`, JSON.stringify(scans(3, (_, at) => snap(loop(text, interval), { at }))));
  quiet('while [ -e "$LOCK" ]', 'while [ -e "$LOCK" ]; do sleep 5; done');
  quiet('while on a remote file', `run-on ct:122 'while [ -e ${gone} ]; do sleep 5; done'`);
  quiet('until with a second condition', `until [ -s ${here} ] && grep -q DONE ${here}; do sleep 5; done`);
  quiet('the first loop is over, the shell is in the second', `until [ -e ${here} ]; do sleep 30; done; until [ -e /nonexistent/y ]; do sleep 5; done`);
  quiet('two loops with the same sleep, the second still waits', `until [ -e ${here} ]; do sleep 5; done; until [ -e /nonexistent/y ]; do sleep 5; done`);
  const after = scans(3, (_, at) => snap([proc(20, 10, ['bash', '-c', `until [ -e ${here} ]; do sleep 5; done; make all`]), proc(22, 20, ['make', 'all'])], { at }));
  ok(after.every((k) => !k), 'no finding: the loop is over and the shell runs the next command', JSON.stringify(after));
  ok(JSON.stringify(scans(3, (_, at) => snap(loop(`while [ -e ${gone} ]; do sleep 600; done`, '600', 90_000), { at }))) === '["long-sleep","poll-finished+long-sleep","poll-finished+long-sleep"]', 'a file that is gone counts from the second scan on (longer than grace)', JSON.stringify(scans(3, (_, at) => snap(loop(`while [ -e ${gone} ]; do sleep 600; done`, '600', 90_000), { at }))));
  const long = `${': "padding padding padding padding";'.repeat(20)} until [ -e ${here} ]; do sleep 120; done`;
  ok(scans(2, (_, at) => snap(loop(long, '120'), { at }))[1] === 'poll-finished', '#487 a loop after 400 characters is seen');
  const helper = scans(2, (_, at) => snap([proc(20, 10, ['/bin/bash', '/usr/local/bin/wacht-tot', '600', `test -f ${here}`]), proc(21, 20, ['sleep', '5'])], { at }));
  ok(helper[1] === 'poll-finished', '#487 wacht-tot as the kernel shows it (/bin/bash <script>) is recognised', JSON.stringify(helper));
  ok(scans(2, (_, at) => snap([proc(20, 10, ['/bin/bash', '/usr/local/bin/wacht-tot', '600', 'test -f $X'])], { at })).every((k) => !k), 'wacht-tot with a variable: nothing to say');
  const cut = scans(3, (_, at) => snap(loop('while kill -0 4242; do sleep 90; done', '90'), { at, partial: true }));
  ok(cut.every((k) => !k), '#650 a scan that was cut short never says a pid is gone', JSON.stringify(cut));
}
{ // ssh: the silence adds up over scans of 2 minutes
  const ssh = (io) => [proc(30, 10, ['ssh', 'proxmox', 'run'], { io: { rchar: io, wchar: 5 } })];
  const still = scans(8, (_, at) => snap(ssh(100), { at }));
  ok(still.slice(0, 5).every((k) => !k) && still[5] === 'ssh-idle', '#484 silent ssh: a finding after ssh_min (10 min) with a scan every 2 min', JSON.stringify(still));
  ok(scans(12, (i, at) => snap(ssh(100 + Math.floor(i / 4)), { at })).every((k) => !k), 'ssh that exchanges something every 8 min: nothing');
}
{ // locks
  const L = file('x.lock'), ino = nextIno++, fd = (n) => ({ fd: n, path: L, dev: '01:01', ino });
  const locks = (holder) => [{ id: 1, blocked: false, type: 'FLOCK', mode: 'WRITE', pid: holder, dev: '01:01', ino }, { id: 1, blocked: true, type: 'FLOCK', mode: 'WRITE', pid: 41, dev: '01:01', ino }];
  const waiter = (fds) => [proc(40, 10, ['bash', '-c', 'x']), proc(41, 40, ['flock', L, 'true'], { wchan: 'locks_lock_inode_wait', fds })];
  const run = (procs, holder, o = {}) => evaluate(snap(procs, { locks: locks(holder), ...o }), { roots, history: [] }).findings;
  ok(!run([...waiter([fd(3), fd(4)]), proc(50, 1, ['make'], { fds: [fd(3)] })], 50).length, '#650 two references to the lock file while an unrelated make holds it: no deadlock');
  const dead = run(waiter([fd(3), fd(9)]), 999)[0];
  ok(dead?.kind === 'deadlock' && dead.inheritedFd && /ended process 999/.test(dead.summary), 'its own inherited fd keeps the lock (exec 9>lock; flock 9; flock lock): still a deadlock', dead?.summary);
  const rootOwned = proc(60, 1, ['bash', '/usr/local/sbin/job'], { uid: 0, fdsRead: false });
  ok(!run([...waiter([fd(3)]), rootOwned], 999).length, '#650 the holder ended but a process of another user may keep the lock: not "gone"');
  const idle = run([...waiter([fd(3)]), rootOwned], 999, { load: [0.2, 0.2, 0.2] })[0];
  ok(idle?.kind === 'lock-wait-idle' && /not visible \(unknown\)/.test(idle.summary), '… after lock_min on a quiet host it is a long wait with an unknown holder', idle?.summary);
  ok(!run(waiter([fd(3)]), 999, { partial: true }).length, '#650 a partial scan: a missing holder is not "gone"');
  ok(run(waiter([fd(3)]), 999)[0]?.kind === 'lock-holder-gone', 'all files readable and nobody has the lock file open: still reported');
}

// ---- the alert bookkeeping ----
function alerting(runs, o = {}) {
  let t = 1e12; const out = { reports: [], logs: [], made: 0, findings: [], add: (ms) => { t += ms; } };
  const agent = { fresh: () => `inv${++out.made}`, inheritOwner() {}, rename() {}, send() {}, isBusy: () => false, stop() {} };
  out.w = createWaitAlert({ runs: () => runs, agent, roots: (ids) => ids.map((chat, i) => ({ chat, pid: i })), except: () => new Set(), spec: () => '', now: () => t, setTimer: () => {}, limited: () => false,
    collect: (x) => ({ findings: out.findings.filter((f) => x.roots.some((r) => r.chat === f.chat)), trees: [], problems: [] }), report: (_, text) => out.reports.push(text), log: (...a) => out.logs.push(a[3]), ...o });
  return out;
}
const F = (chat, ino) => ({ kind: 'lock-wait-idle', chat, pid: 1, args: 'flock', lock: { dev: 1, ino }, summary: `waits on ${ino}` });
{
  const h = alerting([{ parent: 'm', name: 'p', slots: [{ current: 1, sub: 'S1' }] }]);
  h.findings = [F('S1', 1)]; h.w.tick(true);
  h.add(20 * MIN); h.findings = [F('S1', 2)]; h.w.tick(true); h.add(2 * MIN); h.w.tick(true);
  ok(h.reports.length === 1 && h.logs.filter((x) => /suppressed/.test(x)).length === 1, 'a second wait within the backoff is held back (and logged once)', JSON.stringify(h.logs));
  for (let i = 0; i < 6; i++) { h.add(2 * MIN); h.w.tick(true); }
  ok(h.reports.length === 2 && /waits on 2/.test(h.reports[1]), '#485 it alerts once the backoff is over and it is still there', String(h.reports.length));
  for (let i = 0; i < 300; i++) { h.add(2 * MIN); h.w.tick(true); }
  ok(h.reports.length === 2, 'and then stays quiet: one alert per wait');
}
{
  const slots = () => [{ current: 1, sub: 'S1' }];
  for (const [name, extra] of /** @type {[string, object][]} */ ([['another item waits for the weekly reset', { sessionWait: { number: 2, reset: 9e12 } }], ['another item failed and the chain is ending', { end: { how: 'error', reason: 'item 2 failed' } }]])) {
    const h = alerting([{ parent: 'm', name: 'p', slots: slots(), ...extra }]);
    h.findings = [F('S1', 1)]; h.w.tick(true);
    ok(h.reports.length === 1, `#486 a running item is judged while ${name}`);
  }
  const h = alerting([{ parent: 'm', name: 'p', slots: slots() }], { limited: () => true });
  h.findings = [F('S1', 1)]; h.w.tick(true);
  ok(h.made === 0 && /usage limit is reached/.test(h.reports[0]), 'no investigation chat while the usage limit is reached, the line still comes');
  const now = 1e12, stale = { name: 'p', unattended: true, status: 'running', sessionWaitUntil: now + 1e6, keptAt: 0, slots: [{ number: 1, sub: 's', activeAt: 0 }] };
  ok(stallReport([stale], { now })[0].state === 'stalled' && stallReport([{ ...stale, status: 'ended' }], { now })[0].state === 'stalled', '#486 the stall signal has no blind spot there either');
  ok(stallReport([{ ...stale, status: 'ended', slots: [] }], { now }).length === 0, 'a run that ended is not reported');
}
ok(JSON.stringify(remoteTargets({ processes: [{ args: '/bin/bash /usr/local/bin/run-on --timeout 60 ct:122,proxmox ls' }, { args: 'bash -c x' }] })) === '["ct:122","proxmox"]', '#487 the target of run-on as the kernel shows it');

// ---- real processes ----
const children = [];
const start = (argv) => { const c = spawn(argv[0], argv.slice(1), { detached: true, stdio: 'ignore' }); children.push(c); return c; };
try {
  const L = file('real.lock');
  start(['flock', L, 'sleep', '60']); await sleep(300);
  const waiting = start(['flock', L, 'true']);
  const helper = path.join(tmp, 'wacht-tot');
  fs.writeFileSync(helper, '#!/bin/bash\nwhile :; do sleep 30; done\n', { mode: 0o755 });
  const w = start([helper, '600', `test -f ${file('ready.ok', 600)}`]);
  await sleep(3000);
  const r = collect({ spec: 'lock_min=0.03 load=9999 grace_sec=1', roots: [{ chat: 'lock', pid: waiting.pid }, { chat: 'helper', pid: w.pid }] });
  const f = r.findings.find((x) => x.kind === 'lock-wait-idle');
  ok(f && f.durationMs > 2000 && f.durationMs < 20_000, '#342 a real flock that waits is a finding with its real age', JSON.stringify(r.findings.map((x) => [x.kind, x.durationMs])));
  ok(r.findings.some((x) => x.kind === 'poll-finished' && x.chat === 'helper'), '#487 a real wait helper script is recognised', JSON.stringify(r.trees.map((t) => t.processes.map((p) => p.kind))));
  ok(DEFAULT_RULES.lock_min === 20, 'defaults unchanged');
} finally { for (const c of children) { try { process.kill(-c.pid, 'SIGKILL'); } catch { /* gone */ } } }
// ---- #905: a sleep is only a finding once it is as old as the grace period ----
for (const [ageMs, found] of /** @type {[number, boolean][]} */ ([[0, false], [300, false], [59_000, false], [61_000, true], [30 * MIN, true]])) {
  const got = evaluate(snap([proc(20, 10, ['bash', '-c', 'sleep 3600']), proc(21, 20, ['sleep', '3600'], { ageMs })]), { roots, history: [] }).findings.some((f) => f.kind === 'long-sleep');
  ok(got === found, `#905 sleep 3600 of ${ageMs} ms old: ${found ? 'a finding' : 'no finding'}`);
}
// ---- #906: a file that may not be seen is not "gone" ----
{
  const closed = path.join(tmp, 'closed'), inside = path.join(closed, 'still-there'), plain = file('plain');
  fs.mkdirSync(closed); fs.writeFileSync(inside, 'x'); fs.chmodSync(closed, 0);
  for (const [name, target, found] of /** @type {[string, string, boolean][]} */ ([['no permission (EACCES)', inside, false], ['missing (ENOENT)', path.join(tmp, 'no-such'), true], ['below a file (ENOTDIR)', `${plain}/x`, true]])) {
    if (name.startsWith('no permission') && process.getuid() === 0) continue;
    const loop = (at) => snap([proc(20, 10, ['bash', '-c', `while [ -e ${target} ]; do sleep 5; done`]), proc(21, 20, ['sleep', '5'], { ageMs: 2000 })], { at });
    const got = scans(3, (_, at) => loop(at));
    ok(got.at(-1).includes('poll-finished') === found, `#906 awaited file: ${name} → ${found ? 'gone' : 'no judgement'}`, JSON.stringify(got));
  }
  fs.chmodSync(closed, 0o700);
}
// ---- #911: in a busy host a holder that does nothing between two scans is still reported ----
{
  const ino = 4242, lockFd = { dev: '08:01', ino, path: '/run/x.lock', fd: 9 };
  const busy = { load: [9, 9, 9], locks: [{ dev: '08:01', ino, pid: 30, blocked: false }, { dev: '08:01', ino, pid: 20, blocked: true }] };
  const world = (holder, child) => (i, at) => snap([proc(20, 10, ['flock', '/run/x.lock', 'true'], { wchan: 'locks_lock_inode_wait', ageMs: 30 * MIN }),
    proc(30, 1, ['holder'], { fds: [lockFd], ...holder(i) }), ...(child ? [child(i)] : [])], { at, ...busy });
  const still = () => ({ cpuMs: 500, io: { rchar: 10, wchar: 10 } });
  for (const [name, make, found] of /** @type {[string, any, boolean][]} */ ([
    ['holder does nothing', world(still), true],
    ['holder and its child do nothing', world(still, () => proc(31, 30, ['child'])), true],
    ['holder uses processor time', world((i) => ({ cpuMs: 500 + i * 40 })), false],
    ['holder reads or writes', world((i) => ({ cpuMs: 500, io: { rchar: 10 + i, wchar: 10 } })), false],
    ['its child works', world(still, (i) => proc(31, 30, ['child'], { cpuMs: i * 10 })), false],
    ['a new child each round', world(still, (i) => proc(40 + i, 30, ['step'])), false],
  ])) {
    const got = scans(3, make);
    ok(got[0] === '' && got.slice(1).every((k) => k.includes('lock-wait-idle') === found), `#911 busy host, ${name}: ${found ? 'reported from the second scan' : 'not reported'}`, JSON.stringify(got));
  }
}

done();
