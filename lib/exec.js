// Run a program with optional stdin and a hard timeout; the promise never rejects.
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';

const CLOSE_GRACE_MS = 300;
// With no file descriptors left (EMFILE/ENFILE) spawn() returns a child without pipes: touching p.stdout throws, and the
// 'error' event that follows ends the whole process when nobody listens. True for such a child, with a listener set.
export const NO_PIPES = 'the program could not be started: no file descriptors left';
export function withoutPipes(p) {
  if (p.stdout) return false;
  p.on('error', () => {});
  return true;
}
const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_TIMER_MS = 2 ** 31 - 1; // a larger delay makes setTimeout fire after 1 ms
const timeLimit = (ms) => (ms > 0 ? Math.min(ms, MAX_TIMER_MS) : DEFAULT_TIMEOUT_MS); // missing, NaN or 0: the default
// Process groups of programs still running (or whose stdout is still held open); leaves the set at close, error or after the grace kill.
const groups = new Set();
function killPgid(pgid) {
  try { process.kill(-pgid, 'SIGKILL'); } catch { /* ESRCH: group already gone; EPERM: root program behind sudo */ }
}
// Kills every group still alive (Steward's shutdown handler).
export function cleanup() {
  for (const pgid of groups) killPgid(pgid);
  groups.clear();
}

// For a program that is not started by run() but talks back and forth (the MCP test): it was spawned with detached: true.
// Returns stop(): SIGTERM to the whole group, SIGKILL after STOP_GRACE_MS for what is left.
const STOP_GRACE_MS = 1000;
export function holdGroup(pgid) {
  if (!Number.isInteger(pgid) || pgid <= 0) return () => {}; // could not be started
  groups.add(pgid);
  return () => {
    try { process.kill(-pgid, 'SIGTERM'); } catch { /* already gone */ }
    setTimeout(() => { killPgid(pgid); groups.delete(pgid); }, STOP_GRACE_MS);
  };
}

// → { code, signal, stdout, stderr, timedOut, truncated, error } — error = message when the program could not be started
// (code -1) or did not stop after its timeout (code null). truncated: output past outMax/errMax was dropped.
// timeoutMs defaults to 60 s.
// spawner: spawn or a wrapper with the same signature (lib/privileged.js); outMax/errMax cap the collected output.
/**
 * @param {string} cmd
 * @param {string[]} args
 * @param {{ input?: string | Buffer | null, timeoutMs?: number, spawner?: Function, outMax?: number, errMax?: number }} [options]
 */
export function run(cmd, args, { input = null, timeoutMs, spawner = spawn, outMax = Infinity, errMax = Infinity } = {}) {
  return new Promise((resolve) => {
    let stdout = '', stderr = '', timedOut = false, truncated = false, done = false, graceTimer = null;
    const limit = timeLimit(timeoutMs);
    // detached: the program leads its own process group, so a timeout or cleanup() reaches its children too (tail -f x | grep y).
    const p = spawner(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'], detached: true });
    if (withoutPipes(p)) { resolve({ code: -1, signal: null, stdout, stderr, timedOut, truncated, error: NO_PIPES }); return; }
    const pgid = Number.isInteger(p.pid) && p.pid > 0 ? p.pid : null; // a failed spawn (ENOENT/EACCES) has no pid: never signal a group then
    if (pgid) groups.add(pgid);
    const killGroup = () => { if (pgid) killPgid(pgid); else try { p.kill('SIGKILL'); } catch { /* gone */ } };
    const abandon = (r) => { p.stdout.destroy(); p.stderr.destroy(); finish(r); };
    const timer = setTimeout(() => {
      timedOut = true; killGroup();
      // The kill can have no effect (a root program behind sudo answers EPERM): stop waiting for it.
      graceTimer = setTimeout(() => {
        if (p.exitCode != null || p.signalCode != null) return; // it did exit: 'exit' and 'close' finish the call
        p.stdin.destroy(); p.unref?.();
        abandon({ code: null, signal: null, error: 'timed out and could not be stopped' });
      }, CLOSE_GRACE_MS);
    }, limit);
    const finish = (r) => {
      if (done) return;
      done = true; clearTimeout(timer); clearTimeout(graceTimer);
      if (pgid) groups.delete(pgid);
      resolve({ stdout, stderr, timedOut, truncated, error: null, ...r });
    };
    p.stdin.on('error', () => { /* best effort: the program may exit before reading its input (EPIPE) */ });
    // Decoded by the stream, so a character that falls on a chunk boundary stays whole.
    p.stdout.setEncoding?.('utf8');
    p.stderr.setEncoding?.('utf8');
    p.stdout.on('data', (b) => { if (stdout.length < outMax) stdout += b; else truncated = true; });
    p.stderr.on('data', (b) => { if (stderr.length < errMax) stderr += b; else truncated = true; });
    p.on('error', (e) => finish({ code: -1, signal: null, error: e.message }));
    p.on('close', (code, signal) => finish({ code, signal }));
    // exit without close: a grandchild keeps stdout open. Give the buffered output 300 ms, then kill the group and finish.
    p.on('exit', (code, signal) => {
      if (done) return;
      clearTimeout(graceTimer);
      graceTimer = setTimeout(() => {
        killGroup();
        abandon({ code, signal });
      }, CLOSE_GRACE_MS);
    });
    if (input != null) p.stdin.end(input); else p.stdin.end();
  });
}

// Runs a program and returns its stdout; a failure throws an Error with the last line of stderr (or the exit code).
export async function output(cmd, args, options = {}) {
  const r = await run(cmd, args, options);
  if (r.error) throw new Error(r.error);
  if (r.code !== 0) throw new Error(r.stderr.trim().split('\n').pop() || (r.timedOut ? `${cmd} timed out` : `${cmd} stopped with code ${r.code ?? r.signal}`));
  if (r.truncated) throw new Error(`${cmd}: more output than the limit`);
  return r.stdout;
}

// The pids below `pid` (children, their children, …), also those in a session of their own (Linux /proc).
export function descendants(pid) {
  const children = new Map();
  let names = [];
  try { names = fs.readdirSync('/proc'); } catch { return []; }
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const stat = fs.readFileSync(`/proc/${name}/stat`, 'utf8');
      const parent = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(Number(name));
    } catch { /* gone */ }
  }
  const out = [];
  for (const queue = [pid]; queue.length;) for (const c of children.get(queue.shift()) || []) { out.push(c); queue.push(c); }
  return out;
}
export const signalAll = (pids, signal) => { for (const pid of pids) try { process.kill(pid, signal); } catch { /* gone, or not ours */ } };
const WRAPPER_GRACE_MS = 5000, KILL_GRACE_MS = 15_000;

// execFile for a wrapper that runs its real work in a child of its own (the Gemini wrappers: sudo in a new session).
// Stopping the wrapper alone leaves that child running and the wrapper's temporary files behind (#422). So on abort
// or timeout the programs BELOW it get SIGTERM first and the wrapper ends and cleans up by itself; only a wrapper that
// stays gets SIGTERM, and after that everything gets SIGKILL. → { err, stdout, stderr, aborted, timedOut }.
/**
 * @param {string} cmd @param {string[]} args
 * @param {{ timeoutMs: number, signal?: AbortSignal, maxBuffer?: number, graceMs?: number }} options
 * @returns {Promise<{ err: any, stdout: string, stderr: string, aborted: boolean, timedOut: boolean }>}
 */
export function execStoppable(cmd, args, { timeoutMs, signal, maxBuffer, graceMs = WRAPPER_GRACE_MS }) {
  return new Promise((resolve) => {
    if (signal?.aborted) { resolve({ err: new Error('aborted'), stdout: '', stderr: '', aborted: true, timedOut: false }); return; }
    let aborted = false, timedOut = false;
    const timers = [];
    const child = execFile(cmd, args, { maxBuffer, encoding: 'utf8' }, (err, stdout, stderr) => {
      for (const t of timers) clearTimeout(t);
      signal?.removeEventListener('abort', onAbort);
      resolve({ err: err || (aborted || timedOut ? new Error('stopped') : null), stdout, stderr, aborted, timedOut });
    });
    const stop = () => {
      if (!child.pid || child.exitCode != null) return;
      const below = descendants(child.pid);
      if (!below.length) child.kill('SIGTERM'); else signalAll(below, 'SIGTERM');
      timers.push(setTimeout(() => child.kill('SIGTERM'), graceMs));
      timers.push(setTimeout(() => { signalAll(descendants(child.pid), 'SIGKILL'); child.kill('SIGKILL'); }, Math.max(KILL_GRACE_MS, graceMs * 3)));
    };
    // A process the program left behind can hold the output open: then neither the time limit nor Cancel would ever be
    // answered. Shortly after the program itself has gone, its output counts as complete.
    child.on('exit', () => timers.push(setTimeout(() => { child.stdout?.destroy(); child.stderr?.destroy(); }, CLOSE_GRACE_MS)));
    function onAbort() { if (!aborted && !timedOut) { aborted = true; stop(); } }
    signal?.addEventListener('abort', onAbort, { once: true });
    timers.push(setTimeout(() => { if (!aborted) { timedOut = true; stop(); } }, timeLimit(timeoutMs)));
  });
}
