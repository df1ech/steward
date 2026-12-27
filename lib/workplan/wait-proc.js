// Read-only process snapshot for the wait watchdog (#221, lib/workplan/wait-watch.js): every visible process with state,
// wait channel, age, CPU time, arguments and open files (fdsRead = they could be read), plus the file locks (/proc/locks), load and CPU count. Only
// reads files below the proc root; it never signals, stops or attaches to a process and needs no root for the processes
// of its own user (other users' fds/io are simply skipped). The proc root is a parameter so tests can use a fixture tree.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { argsLine } from '../mask.js';

const CLK_TCK = 100; // USER_HZ on Linux; /proc/<pid>/stat counts start time and CPU time in these ticks
const MAX_ARGS = 400; // evidence is kept short

const read = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };

// Arguments as evidence: NUL-separated cmdline, secrets masked (lib/mask.js), cut to MAX_ARGS characters.
export function cleanArgs(argv) {
  const s = argsLine(argv);
  return s.length > MAX_ARGS ? `${s.slice(0, MAX_ARGS)}…` : s;
}

// "maj:min" in /proc/locks is hex; stat() gives a combined dev_t number.
export const devId = (dev) => {
  const major = ((dev >> 8) & 0xfff) | Math.floor(dev / 2 ** 32) & ~0xfff;
  const minor = (dev & 0xff) | ((dev >> 12) & 0xfff00);
  return `${major.toString(16).padStart(2, '0')}:${minor.toString(16).padStart(2, '0')}`;
};
const normDev = (s) => s.split(':').map((x) => parseInt(x, 16).toString(16).padStart(2, '0')).join(':');

// One line of /proc/locks: "64: FLOCK  ADVISORY  WRITE 155842 fc:0c:1229243 0 EOF", a waiter has "-> " after the id.
export function parseLocks(text) {
  const out = [];
  for (const line of (text || '').split('\n')) {
    const m = /^(\d+):\s+(->\s+)?(\S+)\s+\S+\s+(\S+)\s+(-?\d+)\s+([0-9a-f]+:[0-9a-f]+):(\d+)\s/i.exec(line);
    if (m) out.push({ id: Number(m[1]), blocked: !!m[2], type: m[3], mode: m[4], pid: Number(m[5]), dev: normDev(m[6]), ino: Number(m[7]) });
  }
  return out;
}

// Seconds on the clock that the start times in /proc/<pid>/stat use (since the boot of the host). Not /proc/uptime: in a
// container lxcfs shows the uptime of the container there, and every age would come out negative. Our own start time plus
// our own running time gives the same clock everywhere; a fixture tree has no process of ours, so there uptime counts.
function clockSeconds(root) {
  if (root === '/proc') {
    const st = read('/proc/self/stat') || '';
    const started = Number(st.slice(st.lastIndexOf(')') + 2).split(' ')[19]);
    if (started > 0) return started / CLK_TCK + process.uptime();
  }
  return Number((read(path.join(root, 'uptime')) || '0').split(' ')[0]);
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: recorded debt from before the lint gate (#469); only shrink
function readProcess(dir, pid, uptimeSec, withFds) {
  const stat = read(path.join(dir, 'stat'));
  if (!stat) return null;
  const close = stat.lastIndexOf(')');
  const comm = stat.slice(stat.indexOf('(') + 1, close);
  const f = stat.slice(close + 2).split(' ');
  const argv = (read(path.join(dir, 'cmdline')) || '').split('\0').filter(Boolean);
  const wchan = (read(path.join(dir, 'wchan')) || '').trim();
  const uid = Number(/^Uid:\s+(\d+)/m.exec(read(path.join(dir, 'status')) || '')?.[1] ?? -1);
  const p = { pid, ppid: Number(f[1]), state: f[0], comm, argv, args: cleanArgs(argv.length ? argv : [`[${comm}]`]),
    wchan: wchan === '0' ? '' : wchan, uid, ageMs: Math.max(0, Math.round((uptimeSec - Number(f[19]) / CLK_TCK) * 1000)),
    cpuMs: Math.round(((Number(f[11]) || 0) + (Number(f[12]) || 0)) * (1000 / CLK_TCK)), fds: [], fdsRead: false, io: null };
  if (withFds) {
    let names = [];
    try { names = fs.readdirSync(path.join(dir, 'fd')); p.fdsRead = true; } catch { /* not our process */ }
    for (const fd of names) {
      const link = path.join(dir, 'fd', fd);
      let target, st;
      try { target = fs.readlinkSync(link); } catch { continue; }
      if (!target.startsWith('/')) continue; // pipes, sockets, anon inodes: no lock files
      try { st = fs.statSync(link); } catch { continue; }
      if (st.isFile()) p.fds.push({ fd: Number(fd), path: target.replace(/ \(deleted\)$/, ''), dev: devId(st.dev), ino: st.ino });
    }
    const io = read(path.join(dir, 'io'));
    if (io) p.io = { rchar: Number(/^rchar:\s+(\d+)/m.exec(io)?.[1] || 0), wchar: Number(/^wchar:\s+(\d+)/m.exec(io)?.[1] || 0) };
  }
  return p;
}

// → { at, root, load: [1, 5, 15], cpus, partial, procs: Map(pid → process), locks: [...] }
// budgetMs bounds the scan (a busy host with thousands of processes): the rest is skipped and partial = true.
// uid (default: our own) limits the fd/io scan to processes of that user; null = try all.
/** @param {{ root?: string, now?: number, budgetMs?: number, uid?: number | null, cpus?: number }} [options] */
export function readSnapshot({ root = '/proc', now = Date.now(), budgetMs = 1500, uid = process.getuid?.() ?? null, cpus } = {}) {
  const start = Date.now();
  const uptimeSec = clockSeconds(root);
  const load = (read(path.join(root, 'loadavg')) || '0 0 0').split(' ').slice(0, 3).map(Number);
  const procs = new Map();
  let partial = false;
  let pids = [];
  try { pids = fs.readdirSync(root).filter((n) => /^\d+$/.test(n)).map(Number); } catch { partial = true; }
  for (const pid of pids) {
    if (Date.now() - start > budgetMs) { partial = true; break; }
    const dir = path.join(root, String(pid));
    const owner = uid == null ? null : (() => { try { return fs.statSync(dir).uid; } catch { return -1; } })();
    const p = readProcess(dir, pid, uptimeSec, uid == null || owner === uid);
    if (p) procs.set(pid, p);
  }
  return { at: now, root, load, cpus: cpus ?? (os.availableParallelism?.() || os.cpus().length || 1), partial, procs, locks: parseLocks(read(path.join(root, 'locks'))) };
}
