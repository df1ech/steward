#!/usr/bin/env node
// #221 part 1: the wait watchdog collector and rules (lib/workplan/wait-watch.js, lib/workplan/wait-proc.js).
// Fixture /proc trees for the cases from the ticket: a self-deadlock (flock in flock, inherited fd), a gone lock holder,
// a poll on a finished job (done-file and pid), a legit long job (no alarm) next to its overrun; then real processes of
// our own user: a real flock-in-flock deadlock, a poll loop on an existing done-file and a long sleep. The module itself
// is checked to be read-only (no signals, no child processes).
// Usage: node bin/test-wait-watch.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseRules, evaluate, collect, lastRun, sleepSeconds, pollTargets, DEFAULT_RULES } from '../lib/workplan/wait-watch.js';
import { readSnapshot, parseLocks, devId, cleanArgs } from '../lib/workplan/wait-proc.js';

let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wait-watch-'));
const UPTIME = 100000;
const uid = process.getuid();

// A fake proc root: one directory per pid with stat, cmdline, wchan, status, io and fd symlinks to real files.
function procRoot(name, { load = '0.40 0.50 0.60', procs, locks = [] }) {
  const root = path.join(tmp, name);
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'uptime'), `${UPTIME}.00 1.00\n`);
  fs.writeFileSync(path.join(root, 'loadavg'), `${load} 1/100 999\n`);
  fs.writeFileSync(path.join(root, 'locks'), locks.map((l, i) => `${i + 1}: ${l.blocked ? '-> ' : ''}FLOCK  ADVISORY  WRITE ${l.pid} ${l.dev}:${l.ino} 0 EOF`).join('\n') + '\n');
  for (const p of procs) {
    const dir = path.join(root, String(p.pid));
    fs.mkdirSync(path.join(dir, 'fd'), { recursive: true });
    const comm = p.comm || path.basename(p.argv[0]);
    const start = (UPTIME - (p.ageSec ?? 60)) * 100;
    fs.writeFileSync(path.join(dir, 'stat'), `${p.pid} (${comm}) ${p.state || 'S'} ${p.ppid} 1 1 0 -1 0 0 0 0 0 5 3 0 0 20 0 1 0 ${start} 0 0\n`);
    fs.writeFileSync(path.join(dir, 'cmdline'), p.argv.join('\0') + '\0');
    fs.writeFileSync(path.join(dir, 'wchan'), p.wchan || '0');
    fs.writeFileSync(path.join(dir, 'status'), `Name:\t${comm}\nUid:\t${uid}\t${uid}\t${uid}\t${uid}\n`);
    fs.writeFileSync(path.join(dir, 'io'), `rchar: ${p.io?.[0] ?? 1}\nwchar: ${p.io?.[1] ?? 1}\n`);
    (p.fds || []).forEach((f, i) => { fs.symlinkSync(f, path.join(dir, 'fd', String(3 + i))); });
  }
  return root;
}
const fileId = (f) => { const st = fs.statSync(f); return { dev: devId(st.dev), ino: st.ino }; };
const touch = (f, agoSec = 0) => { fs.writeFileSync(f, ''); const t = new Date(Date.now() - agoSec * 1000); fs.utimesSync(f, t, t); return f; };
const kinds = (r) => r.findings.map((f) => `${f.kind}:${f.pid}`).sort();
const rules = (spec) => parseRules(spec).rules;

// --- rules and parsers ---
{
  const r = parseRules('lock_min=30, load=2 sleep_min=1 job.steward-browser-test=/x/runs nonsense bogus=1 factor=-1 job.y=rel');
  ok(r.rules.lock_min === 30 && r.rules.load === 2 && r.rules.sleep_min === 1 && r.rules.factor === DEFAULT_RULES.factor, 'parseRules: values and defaults');
  ok(r.jobs.length === 1 && r.jobs[0].name === 'steward-browser-test' && r.jobs[0].dir === '/x/runs', 'parseRules: job history entries');
  ok(r.problems.length === 4, 'parseRules: bad items are reported, not fatal', r.problems.join('; '));
  ok(DEFAULT_RULES.lock_min === 20 && DEFAULT_RULES.load === 1 && DEFAULT_RULES.sleep_min === 5 && DEFAULT_RULES.factor === 3, 'defaults as in the ticket (20 min, load 1, 5 min, 3x)');
  ok(sleepSeconds(['sleep', '600']) === 600 && sleepSeconds(['sleep', '10m']) === 600 && sleepSeconds(['sleep', '1h', '5m']) === 3900 && sleepSeconds(['sleep', 'infinity']) === null, 'sleepSeconds');
  const t = pollTargets("until [ -e /w/done ]; do sleep 30; done; while kill -0 4242; do sleep 5; done; until ! kill -0 77; do :; done; while [ -e /proc/88 ]; do sleep 1; done; wacht-tot 600 'test -f /w/x.ok'; until kill -0 99; do sleep 1; done");
  ok(JSON.stringify(t) === JSON.stringify([{ file: '/w/done', wantExists: true }, { pid: 4242 }, { pid: 77 }, { pid: 88 }, { file: '/w/x.ok', wantExists: true }]), 'pollTargets: files, pids, negation, wacht-tot', JSON.stringify(t));
  const l = parseLocks('64: FLOCK  ADVISORY  WRITE 155842 fc:0c:1229243 0 EOF\n64: -> FLOCK  ADVISORY  WRITE 155845 fc:0c:1229243 0 EOF\nrubbish\n');
  ok(l.length === 2 && !l[0].blocked && l[1].blocked && l[1].pid === 155845 && l[0].dev === 'fc:0c' && l[0].ino === 1229243, 'parseLocks: holder and waiter');
  ok(devId(64524) === 'fc:0c', 'devId matches the /proc/locks notation');
  ok(cleanArgs(['curl', '-H', 'Authorization: Bearer abc123', 'token=xyz']).includes('***') && !cleanArgs(['x', 'token=xyz']).includes('xyz'), 'secrets in arguments are masked');
  const runs = path.join(tmp, 'runs'); fs.mkdirSync(runs);
  fs.writeFileSync(path.join(runs, 'a.json'), JSON.stringify({ duration_ms: 1234 }));
  const old = new Date(Date.now() - 3600e3); fs.utimesSync(path.join(runs, 'a.json'), old, old);
  const d = new Date(Date.now() - 600e3), pad = (n) => String(n).padStart(2, '0');
  fs.writeFileSync(path.join(runs, 'b.json'), JSON.stringify({ time: `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}` }));
  const lr = lastRun(runs);
  ok(lr && Math.abs(lr.ms - 600e3) < 5000 && lr.file.endsWith('b.json'), 'lastRun: newest record, mtime - start stamp', JSON.stringify(lr));
  ok(lastRun(path.join(tmp, 'nope')) === null, 'lastRun: missing dir = null');
}

// --- fixture 1: self-deadlock, flock in flock (#220): the inner flock inherited the outer one's fd ---
{
  const L = touch(path.join(tmp, 'ui-browser.lock')); const id = fileId(L);
  const root = procRoot('deadlock', { procs: [
    { pid: 100, ppid: 1, argv: ['claude', '--print'], ageSec: 9000 },
    { pid: 101, ppid: 100, argv: ['bash', '-c', `flock ${L} steward-browser-test /w`], wchan: 'do_wait', ageSec: 8000 },
    { pid: 102, ppid: 101, argv: ['flock', L, 'steward-browser-test', '/w'], wchan: 'do_wait', ageSec: 8000, fds: [L] },
    { pid: 103, ppid: 102, argv: ['bash', '/usr/local/bin/steward-browser-test', '/w'], wchan: 'do_wait', ageSec: 7999, fds: [L] },
    { pid: 104, ppid: 103, argv: ['flock', L, 'true'], wchan: 'locks_lock_inode_wait', ageSec: 7998, fds: [L, L] },
  ], locks: [{ pid: 102, ...id }, { pid: 104, blocked: true, ...id }] });
  const r = evaluate(readSnapshot({ root }), { roots: [{ chat: 'sub-a', pid: 100 }], rules: DEFAULT_RULES });
  const f = r.findings.find((x) => x.kind === 'deadlock');
  ok(f && f.pid === 104 && f.chat === 'sub-a' && f.lock.holder === 102 && f.inheritedFd, 'self-deadlock: waiter 104, holder ancestor 102, inherited fd', kinds(r).join(' '));
  ok(f && f.lock.path === L && f.wchan === 'locks_lock_inode_wait' && f.durationMs >= 7990e3 && f.args.startsWith('flock '), 'self-deadlock: evidence has lock path, wait channel, duration, args');
  ok(f && f.lock.holderProcess.pid === 102 && f.lock.holderTree.some((p) => p.pid === 104), 'self-deadlock: holder and what it does');
  ok(kinds(r).length === 1, 'self-deadlock: one finding only (no lock-wait-idle on top)', kinds(r).join(' '));
  const tree = r.trees.find((t) => t.chat === 'sub-a');
  ok(tree && tree.processes.length === 5 && tree.processes.find((p) => p.pid === 104).kind === 'lock-wait' && tree.processes.find((p) => p.pid === 101).kind === 'wait-child', 'process tree per chat with wait kinds');
  const early = evaluate(readSnapshot({ root }), { roots: [{ chat: 'sub-a', pid: 100 }], rules: rules('grace_sec=99999') });
  ok(!early.findings.some((x) => x.kind === 'deadlock'), 'deadlock younger than grace: not called a deadlock yet', kinds(early).join(' '));
}

// --- fixture 2: stale lock — the holder is gone ---
{
  const L = touch(path.join(tmp, 'stale.lock')); const id = fileId(L);
  const root = procRoot('stale', { procs: [
    { pid: 200, ppid: 1, argv: ['claude'], ageSec: 4000 },
    { pid: 201, ppid: 200, argv: ['flock', L, 'make'], wchan: 'locks_lock_inode_wait', ageSec: 1800, fds: [L] },
  ], locks: [{ pid: 999, ...id }, { pid: 201, blocked: true, ...id }] });
  const r = evaluate(readSnapshot({ root }), { roots: [{ chat: 'sub-b', pid: 200 }] });
  ok(kinds(r).join() === 'lock-holder-gone:201' && r.findings[0].lock.holder === 999 && r.findings[0].lock.holderProcess == null, 'gone holder: waiter 201, holder 999 not present', kinds(r).join(' '));
  // A holder in another pid namespace shows as pid 0: never "gone".
  const root0 = procRoot('stale0', { procs: [
    { pid: 200, ppid: 1, argv: ['claude'], ageSec: 4000 },
    { pid: 201, ppid: 200, argv: ['flock', L, 'make'], wchan: 'locks_lock_inode_wait', ageSec: 300, fds: [L] },
  ], locks: [{ pid: 0, ...id }, { pid: 201, blocked: true, ...id }] });
  ok(!evaluate(readSnapshot({ root: root0 }), { roots: [{ chat: 'x', pid: 200 }] }).findings.length, 'holder pid 0 (other namespace) is not called gone');
}

// --- fixture 3: poll on a finished job ---
{
  const done = touch(path.join(tmp, 'job.done'), 600);
  const root = procRoot('poll', { procs: [
    { pid: 300, ppid: 1, argv: ['claude'], ageSec: 4000 },
    { pid: 301, ppid: 300, argv: ['bash', '-c', `until [ -e ${done} ]; do sleep 30; done`], wchan: 'do_wait', ageSec: 1200 },
    { pid: 302, ppid: 301, argv: ['sleep', '30'], wchan: 'hrtimer_nanosleep', ageSec: 10 },
    { pid: 303, ppid: 300, argv: ['bash', '-c', 'while kill -0 4242; do sleep 600; done'], wchan: 'do_wait', ageSec: 1300 },
    { pid: 304, ppid: 303, argv: ['sleep', '600'], wchan: 'hrtimer_nanosleep', ageSec: 100 },
    { pid: 305, ppid: 300, argv: ['bash', '-c', `until [ -e ${path.join(tmp, 'not-yet.done')} ]; do sleep 30; done`], wchan: 'do_wait', ageSec: 1200 },
    { pid: 306, ppid: 305, argv: ['sleep', '30'], wchan: 'hrtimer_nanosleep', ageSec: 10 },
    { pid: 307, ppid: 300, argv: ['bash', '-c', 'while kill -0 300; do sleep 5; done'], wchan: 'do_wait', ageSec: 1200 },
  ] });
  const r = evaluate(readSnapshot({ root }), { roots: [{ chat: 'sub-c', pid: 300 }] });
  const k = kinds(r).join(' ');
  ok(r.findings.some((f) => f.kind === 'poll-finished' && f.pid === 301 && f.target.file === done), 'poll on a done-file that exists for 10 min', k);
  ok(r.findings.some((f) => f.kind === 'poll-finished' && f.pid === 303 && f.target.pid === 4242 && f.intervalSec === 600), 'fixed 600 s poll on a pid that ended', k);
  ok(r.findings.some((f) => f.kind === 'long-sleep' && f.pid === 304 && f.requestedSec === 600), 'sleep 600 > 5 min = long sleep', k);
  ok(!r.findings.some((f) => [305, 306, 307, 302].includes(f.pid)), 'no alarm: file not there yet, awaited pid alive, short sleeps', k);
  // A short poll on a gone pid: only after the previous snapshot (>= grace earlier) also missed it.
  const root2 = procRoot('poll2', { procs: [
    { pid: 310, ppid: 1, argv: ['claude'], ageSec: 4000 },
    { pid: 311, ppid: 310, argv: ['bash', '-c', 'while kill -0 5151; do sleep 5; done'], wchan: 'do_wait', ageSec: 900 },
  ] });
  const now = Date.now();
  const s1 = readSnapshot({ root: root2, now: now - 120e3 }), s2 = readSnapshot({ root: root2, now });
  ok(!evaluate(s2, { roots: [{ chat: 'c', pid: 310 }] }).findings.length, 'short poll on gone pid without previous snapshot: no alarm (race)');
  ok(kinds(evaluate(s2, { roots: [{ chat: 'c', pid: 310 }], previous: s1 })).join() === 'poll-finished:311', 'short poll on gone pid confirmed by a previous snapshot');
}

// --- fixture 4: legit long job (no alarm) and its overrun; lock wait on a busy host; ssh without traffic ---
{
  const L = touch(path.join(tmp, 'busy.lock')); const id = fileId(L);
  const procs = (age) => [
    { pid: 400, ppid: 1, argv: ['claude'], ageSec: 9000 },
    { pid: 401, ppid: 400, argv: ['bash', '/usr/local/bin/steward-browser-test', '/w'], wchan: 'do_wait', ageSec: age, fds: [L] },
    { pid: 402, ppid: 401, argv: ['bash', '/usr/local/bin/steward-browser-test', '/w'], wchan: 'do_wait', ageSec: age - 1 },
    { pid: 403, ppid: 402, argv: ['ssh', 'staging', 'run'], wchan: 'do_sys_poll', ageSec: age - 2, io: [500, 600] },
    { pid: 404, ppid: 400, argv: ['flock', L, 'steward-browser-test', '/v'], wchan: 'locks_lock_inode_wait', ageSec: 1800, fds: [L] },
    { pid: 405, ppid: 400, argv: ['sleep', '60'], wchan: 'hrtimer_nanosleep', ageSec: 30 },
  ];
  const history = [{ name: 'steward-browser-test', ms: 10 * 60e3 }];
  const locks = [{ pid: 401, ...id }, { pid: 404, blocked: true, ...id }];
  const busy = evaluate(readSnapshot({ root: procRoot('legit', { load: '2.50 2.00 1.50', procs: procs(25 * 60), locks }) }), { roots: [{ chat: 'sub-d', pid: 400 }], history });
  ok(busy.findings.length === 0 && !busy.idle, 'legit long job (2.5x last run, busy host, 30 min lock wait, short sleep): no alarm', kinds(busy).join(' '));
  const over = evaluate(readSnapshot({ root: procRoot('over', { load: '2.50 2.00 1.50', procs: procs(35 * 60), locks }) }), { roots: [{ chat: 'sub-d', pid: 400 }], history });
  ok(kinds(over).join() === 'job-overrun:401' && over.findings[0].lastMs === 600e3, 'same job at 3.5x its last run: job-overrun once (not for its own sub-process)', kinds(over).join(' '));
  const idleRoot = procRoot('idle', { load: '0.30 0.40 0.45', procs: procs(25 * 60), locks });
  const idle = evaluate(readSnapshot({ root: idleRoot }), { roots: [{ chat: 'sub-d', pid: 400 }], history });
  const f = idle.findings.find((x) => x.kind === 'lock-wait-idle');
  ok(kinds(idle).join() === 'lock-wait-idle:404' && f.lock.holder === 401 && f.lock.holderTree.some((p) => p.pid === 403) && f.load[0] === 0.3, 'idle host: 30 min lock wait with the holder and its tree as evidence', kinds(idle).join(' '));
  ok(!evaluate(readSnapshot({ root: idleRoot }), { roots: [{ chat: 'sub-d', pid: 400 }], history, rules: rules('lock_min=40') }).findings.length, 'lock_min from the rules is honoured');
  const s1 = readSnapshot({ root: idleRoot, now: Date.now() - 11 * 60e3 }), s2 = readSnapshot({ root: idleRoot });
  ok(evaluate(s2, { roots: [{ chat: 'sub-d', pid: 400 }], history, previous: s1, rules: rules('lock_min=99') }).findings.some((x) => x.kind === 'ssh-idle' && x.pid === 403), 'ssh without traffic for 11 min (previous snapshot)');
  ok(!evaluate(s2, { roots: [{ chat: 'sub-d', pid: 400 }], history, previous: readSnapshot({ root: idleRoot, now: Date.now() - 60e3 }), rules: rules('lock_min=99') }).findings.length, 'ssh quiet for 1 min: no alarm');
}

// --- real processes of our own user ---
const children = [];
const run = (cmd) => { const c = spawn('bash', ['-c', cmd], { detached: true, stdio: 'ignore' }); children.push(c); return c; };
try {
  const L = touch(path.join(tmp, 'real.lock'));
  const dl = run(`flock ${L} bash -c 'flock ${L} true'`);
  const done = path.join(tmp, 'real.done');
  const poll = run(`until [ -e ${done} ]; do sleep 120; done`);
  await sleep(500); touch(done); // the job finishes after the loop started
  const sl = run('sleep 400');
  await sleep(1500);
  const r = collect({ spec: 'grace_sec=0', roots: [{ chat: 'real-dl', pid: dl.pid }, { chat: 'real-poll', pid: poll.pid }, { chat: 'real-sleep', pid: sl.pid }] });
  const d = r.findings.find((f) => f.kind === 'deadlock' && f.chat === 'real-dl');
  ok(d && d.wchan && d.lock.path === L && d.lock.holder > 0, 'real flock in flock: deadlock found via /proc/locks and /proc/*/fd', `${kinds(r).join(' ')} wchan=${d?.wchan}`);
  ok(r.findings.some((f) => f.kind === 'poll-finished' && f.chat === 'real-poll'), 'real poll loop on an existing done-file', kinds(r).join(' '));
  ok(r.findings.some((f) => f.kind === 'long-sleep' && f.chat === 'real-sleep' && f.requestedSec === 400), 'real sleep 400', kinds(r).join(' '));
  ok(r.problems.length === 0 && Array.isArray(r.load) && r.load.length === 3 && r.cpus >= 1 && r.partial === false, 'load and CPU count as context, full scan');
  const t0 = Date.now(); const tiny = readSnapshot({ budgetMs: 0 });
  ok(Date.now() - t0 < 1000 && tiny.partial === true, 'scan budget: stops early and says partial');
  ok([dl, poll, sl].every((c) => { try { process.kill(c.pid, 0); return true; } catch { return false; } }), 'the watchdog left every process running');
} finally {
  for (const c of children) { try { process.kill(-c.pid, 'SIGKILL'); } catch { /* gone */ } }
}

// --- read-only: the module never signals or starts processes ---
{
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'workplan');
  const src = ['wait-watch.js', 'wait-proc.js'].map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
  ok(!/child_process|process\.kill|\.kill\(|writeFile|unlink|rmSync|appendFile/.test(src), 'wait watchdog modules are read-only (no kill, spawn or writes)');
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${good} OK, ${bad} failed`);
process.exit(bad ? 1 : 0);
