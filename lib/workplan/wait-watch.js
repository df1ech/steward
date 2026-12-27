// Watchdog for pointless waiting (#221), part 1: collector and rules. The stall signal (lib/workplan/stall.js) only sees
// whether a chat's model is active; a sub-chat that polls a lock every few minutes counts as active. This module looks at
// what is waited for: the process tree of each running (sub)chat with state and wait channel, the lock graph (who holds
// the waited-on lock file, what that holder does), self-deadlocks (a holder that waits on its own lock, an inherited fd),
// a gone holder, a fixed sleep/poll while the awaited job already ended, a job that runs far longer than its last run,
// ssh without traffic, with the load as context. It only returns findings with evidence; notifying and starting an
// investigation is the caller's job. Strictly read-only (lib/workplan/wait-proc.js): it never stops or signals a process.
//
// Rules come from config limits.wait_watch (env STEWARD_WAIT_WATCH): "key=value" items separated by spaces or commas.
//   lock_min=20   a lock waited on longer than this (minutes) while load1 < load is a finding
//   load=1        load1 below this = the host is idle (per host, not per CPU, like the ticket)
//   sleep_min=5   a sleep longer than this (minutes) is a finding
//   factor=3      a job running longer than factor x its last recorded run is a finding
//   grace_sec=60  a deadlock, gone holder or finished poll target must be at least this old (no single-moment races)
//   ssh_min=10    ssh without any read/write for this long (minutes), followed over the scans
//   job.<name>=<dir>  job history: processes running command <name>; last duration from the newest <dir>/*.json
import fs from 'node:fs';
import path from 'node:path';
import { MINUTE } from '../time.js';
import { readSnapshot } from './wait-proc.js';
import { helperLoop, pollTargets, scriptOf, waitLoops } from './wait-loops.js';

export { pollTargets };

/** @typedef {{ lock_min: number, load: number, sleep_min: number, factor: number, grace_sec: number, ssh_min: number }} Rules */
/** @type {Readonly<Rules>} */
export const DEFAULT_RULES = Object.freeze({ lock_min: 20, load: 1, sleep_min: 5, factor: 3, grace_sec: 60, ssh_min: 10 });

// → { rules, jobs: [{ name, dir }], problems: [text] }
export function parseRules(spec = '') {
  /** @type {Rules} */
  const rules = { ...DEFAULT_RULES };
  const jobs = [], problems = [];
  for (const item of String(spec || '').split(/[\s,]+/).filter(Boolean)) {
    const m = /^([\w.-]+)=(.+)$/.exec(item);
    if (!m) { problems.push(`"${item}" is not key=value`); continue; }
    const [, key, value] = m;
    if (key.startsWith('job.') && key.length > 4) {
      if (path.isAbsolute(value)) jobs.push({ name: key.slice(4), dir: value }); else problems.push(`${key}: not an absolute path`);
    } else if (key in DEFAULT_RULES) {
      const n = Number(value);
      if (Number.isFinite(n) && n >= 0) rules[key] = n; else problems.push(`${key}: not a number >= 0`);
    } else problems.push(`${key}: unknown rule`);
  }
  return { rules, jobs, problems };
}

// Duration of the newest run record in dir (*.json, newest by mtime): an explicit duration_ms/durationMs, else ended -
// started, else file mtime - the start stamp in `time` ("YYYYMMDD-HHMMSS", host local time, as the runner writes it).
export function lastRun(dir) {
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => ({ f, m: fs.statSync(path.join(dir, f)).mtimeMs })); } catch { return null; }
  for (const { f, m } of files.sort((a, b) => b.m - a.m).slice(0, 5)) {
    let j;
    try { j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { continue; }
    let ms = Number(j.duration_ms ?? j.durationMs);
    if (!(ms > 0) && j.started && j.ended) ms = Date.parse(j.ended) - Date.parse(j.started);
    const t = /^(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)$/.exec(j.time || '');
    if (!(ms > 0) && t) ms = m - new Date(+t[1], +t[2] - 1, +t[3], +t[4], +t[5], +t[6]).getTime();
    if (ms > 0) return { ms, file: path.join(dir, f) };
  }
  return null;
}

const SHELLS = new Set(['bash', 'sh', 'dash', 'zsh', 'ksh']);
const INTERPRETERS = new Set([...SHELLS, 'node', 'python', 'python3', 'perl']);
const LOCK_WCHAN = /lock_inode_wait|flock|posix_lock|fcntl/;
const base = (s) => (s ? path.basename(s) : '');
// The command a process runs: argv[0], or the script for an interpreter ("bash /usr/local/bin/x" → x).
const command = (p) => base(commandWords(p.argv)[0]) || p.comm;
// The words of a command line without the interpreter of a script: "/bin/bash /usr/local/bin/run-on x" → run-on x.
export const commandWords = (argv) => (INTERPRETERS.has(base(argv[0])) && argv[1] && !argv[1].startsWith('-') ? argv.slice(1) : argv);
const sameCommand = (a, b) => a.argv.length === b.argv.length && a.argv.every((x, i) => x === b.argv[i]);

// Seconds a sleep was asked for: "sleep 600", "sleep 10m", "sleep 1h 5m"; null when unknown or infinite.
export function sleepSeconds(argv) {
  const unit = { s: 1, m: 60, h: 3600, d: 86400 };
  let total = 0;
  for (const a of argv.slice(1)) {
    const m = /^(\d+(?:\.\d+)?)([smhd]?)$/.exec(a);
    if (!m) return null;
    total += Number(m[1]) * unit[m[2] || 's'];
  }
  return total || null;
}

const brief = (p) => p && { pid: p.pid, ppid: p.ppid, state: p.state, wchan: p.wchan, ageMs: p.ageMs, args: p.args };

function index(snap) {
  const children = new Map();
  for (const p of snap.procs.values()) { if (!children.has(p.ppid)) children.set(p.ppid, []); children.get(p.ppid).push(p); }
  const descendants = (pid, max = 500) => {
    const out = [], todo = [...(children.get(pid) || [])];
    while (todo.length && out.length < max) { const p = todo.shift(); out.push(p); todo.push(...(children.get(p.pid) || [])); }
    return out;
  };
  const ancestors = (pid) => {
    const out = [];
    for (let p = snap.procs.get(snap.procs.get(pid)?.ppid); p && out.length < 100; p = snap.procs.get(p.ppid)) out.push(p);
    return out;
  };
  return { children, descendants, ancestors };
}

// The wait loops a process runs itself: a wacht-tot helper, or a shell with loops in its script. Read once per process.
const loopCache = new WeakMap();
function loopsOf(p) {
  if (!loopCache.has(p)) loopCache.set(p, command(p) === 'wacht-tot' ? [helperLoop(p.argv)] : SHELLS.has(base(p.argv[0])) ? waitLoops(scriptOf(p.argv)).filter((l) => !l.helper) : []);
  return loopCache.get(p);
}

// What a process in a chat's tree is doing, for the tree view in the result.
function waitKind(p, snap) {
  if (LOCK_WCHAN.test(p.wchan) || snap.locks.some((l) => l.blocked && l.pid === p.pid)) return 'lock-wait';
  if (p.comm === 'sleep' || /nanosleep/.test(p.wchan)) return 'sleep';
  if (loopsOf(p).some((l) => l.helper || /\bsleep\b/.test(l.body))) return 'poll';
  if (base(p.argv[0]) === 'ssh') return 'ssh';
  if (p.wchan === 'do_wait') return 'wait-child';
  return p.state === 'R' ? 'running' : 'other';
}

// Lock files a waiter waits on: its blocked /proc/locks entries; for a flock command without one (another namespace),
// the file named in its arguments that it has open.
function waitedLocks(p, snap) {
  const out = snap.locks.filter((l) => l.blocked && l.pid === p.pid).map((l) => ({ dev: l.dev, ino: l.ino }));
  if (!out.length && base(p.argv[0]) === 'flock') for (const fd of p.fds) if (p.argv.includes(fd.path)) { out.push({ dev: fd.dev, ino: fd.ino }); break; }
  return out;
}

// → { at, load, cpus, idle, partial, trees: [{ chat, pid, processes }], findings: [...] }
// snap: from readSnapshot; roots: [{ chat, pid }] (the Claude CLI process of each running (sub)chat; empty = every
// process of our user without a parent of our user is a root); previous: an older snapshot (ssh traffic, poll targets
// that were already gone); history: [{ name, ms, file }] (job durations, default from rules jobs via lastRun).
/** @param {any} snap @param {{ roots?: any[] | null, rules?: Partial<Rules>, jobs?: { name: string, dir: string }[], history?: any[] | null, previous?: any }} [options] */
export function evaluate(snap, { roots = null, rules = DEFAULT_RULES, jobs = [], history = null, previous = null } = {}) {
  const r = { ...DEFAULT_RULES, ...rules };
  const { children, descendants, ancestors } = index(snap);
  const idle = snap.load[0] < r.load;
  const graceMs = r.grace_sec * 1000;
  const hist = history ?? jobs.map((j) => ({ name: j.name, ...lastRun(j.dir) })).filter((h) => h.ms > 0);
  const findings = [];
  const add = (f) => findings.push({ ...f, load: snap.load, idle });

  const rootList = roots ?? [...snap.procs.values()].filter((p) => p.uid === process.getuid?.() && snap.procs.get(p.ppid)?.uid !== p.uid).map((p) => ({ chat: null, pid: p.pid }));
  const trees = [], allRead = everyFdRead();
  snap.doneSince = new Map(); // `${pid}|${target}` → since when the target of that poll loop is reached
  snap.quietSince = new Map(); // ssh pid → since when its counters stand still
  for (const root of rootList) {
    const top = snap.procs.get(root.pid);
    if (!top) continue;
    const members = [top, ...descendants(root.pid)];
    trees.push({ chat: root.chat, pid: root.pid, processes: members.map((p) => ({ ...brief(p), kind: waitKind(p, snap) })) });
    for (const p of members) check(p, root.chat);
  }

  // Only with the open files of every process can a lock be called orphaned: "exec 9>lock; flock 9" leaves the ended flock
  // as the registered holder while the shell (of another user perhaps) keeps the lock.
  function everyFdRead() { return [...snap.procs.values()].every((q) => q.fdsRead || !q.argv.length); }

  function holderOf(lock) {
    const granted = snap.locks.find((l) => !l.blocked && l.dev === lock.dev && l.ino === lock.ino);
    const fdHolders = [...snap.procs.values()].filter((q) => q.fds.some((fd) => fd.dev === lock.dev && fd.ino === lock.ino));
    const path_ = fdHolders.flatMap((q) => q.fds).find((fd) => fd.dev === lock.dev && fd.ino === lock.ino)?.path || null;
    return { granted, pid: granted?.pid ?? null, proc: granted ? snap.procs.get(granted.pid) : null, fdHolders, path: path_ };
  }

  // The holder and its children used no processor time and moved no data since the earlier scan (#911): the load of other
  // work on the host says nothing about them. A new or ended child means it does something.
  function stalled(holder) {
    if (!holder || !previous || snap.partial || previous.partial || snap.at - previous.at < graceMs) return false;
    const tree = [holder, ...descendants(holder.pid)];
    const before = (q) => previous.procs.get(q.pid);
    return tree.every((q) => { const old = before(q); return old && sameCommand(old, q) && old.cpuMs === q.cpuMs && old.io?.rchar === q.io?.rchar && old.io?.wchar === q.io?.wchar; });
  }

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: recorded debt from before the lint gate (#469); only shrink
  function checkLock(p, chat, lock) {
    const h = holderOf(lock);
    const chain = ancestors(p.pid);
    const ownFds = p.fds.filter((fd) => fd.dev === lock.dev && fd.ino === lock.ino).length;
    const holderIsAncestor = h.pid != null && chain.some((a) => a.pid === h.pid);
    const holderGone = h.pid > 0 && !h.proc && !snap.partial; // a scan that was cut short says nothing about a missing pid
    const chainWaits = holderIsAncestor && chain.slice(0, chain.findIndex((a) => a.pid === h.pid) + 1).every((a) => a.wchan === 'do_wait');
    const lockInfo = { path: h.path, dev: lock.dev, ino: lock.ino, holder: h.pid, holderProcess: brief(h.proc),
      holderTree: h.proc ? descendants(h.proc.pid, 10).map(brief) : [], fdHolders: h.fdHolders.map((q) => q.pid) };
    const ev = { chat, pid: p.pid, args: p.args, state: p.state, wchan: p.wchan, durationMs: p.ageMs, lock: lockInfo };
    // A second fd on the lock file only means a deadlock when nobody unrelated holds the lock.
    const inherited = ownFds >= 2 && (h.pid === p.pid || holderIsAncestor || holderGone);
    if (p.ageMs >= graceMs && (h.pid === p.pid || inherited || chainWaits)) {
      add({ kind: 'deadlock', ...ev, inheritedFd: inherited,
        summary: `pid ${p.pid} waits on lock ${h.path || `${lock.dev}:${lock.ino}`} held by ${h.pid === p.pid ? 'itself' : holderIsAncestor ? `its ancestor ${h.pid}` : `the ended process ${h.pid}`}${inherited ? ' (inherited fd)' : ''}` });
    } else if (p.ageMs >= graceMs && holderGone && allRead && !h.fdHolders.some((q) => q.pid !== p.pid)) {
      add({ kind: 'lock-holder-gone', ...ev, summary: `pid ${p.pid} waits on lock ${h.path || `${lock.dev}:${lock.ino}`}; holder ${h.pid} is gone` });
    } else if (p.ageMs >= r.lock_min * MINUTE && (idle || stalled(h.proc))) {
      add({ kind: 'lock-wait-idle', ...ev, summary: `pid ${p.pid} waits ${Math.round(p.ageMs / MINUTE)} min on lock ${h.path || `${lock.dev}:${lock.ino}`} while ${idle ? `load is ${snap.load[0]}` : 'the holder did no work since the last scan'}; holder ${h.pid ?? 'unknown'}: ${h.proc ? `${h.proc.state}/${h.proc.wchan || '-'} ${h.proc.args}` : 'not visible (unknown)'}` });
    }
  }

  function check(p, chat) {
    const kind = waitKind(p, snap);
    if (kind === 'lock-wait') for (const lock of waitedLocks(p, snap)) checkLock(p, chat, lock);
    if (kind === 'sleep' && p.comm === 'sleep') {
      const s = sleepSeconds(p.argv);
      if (s != null && s > r.sleep_min * 60 && p.ageMs >= graceMs) add({ kind: 'long-sleep', chat, pid: p.pid, args: p.args, state: p.state, wchan: p.wchan, durationMs: p.ageMs, requestedSec: s, remainingSec: Math.max(0, Math.round(s - p.ageMs / 1000)), summary: `pid ${p.pid} sleeps ${s} s (limit ${r.sleep_min * 60} s)` });
    }
    if (kind === 'poll' && !ancestors(p.pid).some((a) => sameCommand(a, p))) checkPoll(p, chat); // a forked subshell of the loop counts once
    if (kind === 'ssh') checkSsh(p, chat);
    checkJob(p, chat);
  }

  function checkJob(p, chat) {
    const job = hist.find((h) => h.name === command(p));
    if (job && p.ageMs > r.factor * job.ms && !ancestors(p.pid).some((a) => command(a) === job.name)) {
      add({ kind: 'job-overrun', chat, pid: p.pid, args: p.args, state: p.state, wchan: p.wchan, durationMs: p.ageMs, lastMs: job.ms, lastRecord: job.file || null, summary: `${job.name} (pid ${p.pid}) runs ${Math.round(p.ageMs / MINUTE)} min, ${(p.ageMs / job.ms).toFixed(1)}x its last run (limit ${r.factor}x)` });
    }
  }
  // ssh without a byte read or written. The scans are minutes apart, so the start of the silence goes along from snapshot
  // to snapshot instead of asking for two scans that are ssh_min apart.
  function checkSsh(p, chat) {
    const old = previous?.procs.get(p.pid);
    const still = old?.io && p.io && sameCommand(old, p) && old.io.rchar === p.io.rchar && old.io.wchar === p.io.wchar;
    const since = still ? previous.quietSince?.get(p.pid) ?? previous.at : snap.at;
    snap.quietSince.set(p.pid, since);
    const quietMs = snap.at - since;
    if (still && quietMs >= r.ssh_min * MINUTE) add({ kind: 'ssh-idle', chat, pid: p.pid, args: p.args, state: p.state, wchan: p.wchan, durationMs: p.ageMs, quietMs, summary: `ssh ${p.pid} exchanged no data for ${Math.round(quietMs / MINUTE)} min` });
  }

  // The sleep a loop is in right now: a child of the shell, or of its forked subshell (same command line).
  function sleeperOf(p, depth = 0) {
    const kids = children.get(p.pid) || [];
    return kids.find((c) => c.comm === 'sleep') || (depth < 5 ? kids.filter((c) => sameCommand(c, p)).map((c) => sleeperOf(c, depth + 1)).find(Boolean) : null) || null;
  }
  // The loops the shell can be in now: those whose body has the running sleep. No sleep but another command: the shell is
  // past its loop (or between two rounds), nothing to say.
  function activeLoops(p, sleeper) {
    const loops = loopsOf(p);
    if (sleeper) { const call = sleeper.argv.join(' '); return loops.filter((l) => l.helper || l.body.includes(call) || /\bsleep\s+["']?\$/.test(l.body)); }
    return (children.get(p.pid) || []).some((c) => !sameCommand(c, p)) ? [] : loops;
  }
  // A poll loop whose awaited job already ended: the pid or file is gone, or the file exists, for longer than grace, seen
  // in two snapshots (or, without an earlier one: an old file, or a pid while the loop sleeps longer than grace per round).
  // More than one loop fits: only when all of them could go on.
  function checkPoll(p, chat) {
    const sleeper = sleeperOf(p);
    const intervalSec = sleeper ? sleepSeconds(sleeper.argv) : null;
    const loops = activeLoops(p, sleeper);
    if (!loops.length || loops.some((l) => !l.target)) return;
    const results = loops.map((l) => ({ t: l.target, why: finished(p, l.target, intervalSec) }));
    if (results.some((x) => !x.why)) return;
    const { t, why } = results.at(-1);
    add({ kind: 'poll-finished', chat, pid: p.pid, args: p.args, state: p.state, wchan: p.wchan, durationMs: p.ageMs, target: t, intervalSec, sleeper: brief(sleeper), summary: `poll loop ${p.pid} still waits: ${why}` });
  }
  // → why the loop could go on (its target is reached for longer than grace), or ''.
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: recorded debt from before the lint gate (#469); only shrink
  function finished(p, t, intervalSec) {
    const key = `${p.pid}|${t.pid ?? t.file}`;
    let st = null;
    if (t.file) { try { st = fs.statSync(t.file); } catch (e) { if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') return ''; /* not ours to see */ } if (st && t.filled && !st.size) st = null; }
    const reached = t.pid ? !snap.partial && !snap.procs.has(t.pid) : t.wantExists === !!st;
    if (!reached) return '';
    const seen = previous?.doneSince?.get(key) ?? (t.pid && previous && !previous.partial && !previous.procs.has(t.pid) ? previous.at : null);
    snap.doneSince.set(key, seen ?? snap.at);
    if (p.ageMs < graceMs) return '';
    const fileMs = st ? snap.at - st.mtimeMs : 0;
    const long = previous ? seen != null && snap.at - seen >= graceMs : t.pid ? intervalSec != null && intervalSec * 1000 > graceMs : !!st && fileMs >= graceMs;
    if (!long) return '';
    return t.pid ? `awaited pid ${t.pid} has ended` : st ? `awaited file ${t.file} exists since ${Math.round(fileMs / 1000)} s` : `awaited file ${t.file} is gone`;
  }

  // A finding per process and kind once (a process in two trees, or two lock entries for one inode).
  const seen = new Set();
  const unique = findings.filter((f) => { const k = `${f.kind}:${f.pid}`; if (seen.has(k)) return false; seen.add(k); return true; });
  return { at: snap.at, load: snap.load, cpus: snap.cpus, idle, partial: snap.partial, trees, findings: unique };
}

// One call: read /proc and evaluate. spec = config limits.wait_watch; other options go to readSnapshot / evaluate.
/** @param {{ spec?: string, roots?: any[] | null, previous?: any, history?: any[] | null, root?: string, now?: number, budgetMs?: number }} [options] */
export function collect({ spec = '', roots = null, previous = null, history = null, root, now, budgetMs } = {}) {
  const { rules, jobs, problems } = parseRules(spec);
  const snap = readSnapshot({ root, now, budgetMs });
  return { ...evaluate(snap, { roots, rules, jobs, history, previous }), problems, snapshot: snap };
}
