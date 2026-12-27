// One lock per work plan file, valid across processes: an O_EXCL lock file next to the plan (.<plan>.md.lock).
// Every writer of a plan takes it: the plan editor (workplans.write), ticking off by a running plan (plan.tickOff) and
// the Gemini review. The sections it guards are short and synchronous (read, compare, write); only the waiting differs:
// withPlanLockAsync (HTTP routes, Gemini review, #241) waits with setTimeout and leaves the event loop free, withPlanLock
// blocks the thread while it waits (Atomics.wait) and is only for callers that are synchronous themselves (tickOff).
// In one process two holders never overlap (fn is synchronous), so the wait only happens against another process.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pidAlive } from '../util.js';

const WAIT_MS = 5000;
const STEP_MS = 25;
const STALE_MS = 60_000; // a lock older than this belongs to a writer that died (the guarded sections take milliseconds)
const sleeper = new Int32Array(new SharedArrayBuffer(4));
const pause = (ms) => Atomics.wait(sleeper, 0, 0, ms);

export const hashText = (text) => crypto.createHash('sha256').update(String(text)).digest('hex');

function lockPath(file) {
  let real = file;
  try { real = fs.realpathSync(file); } catch { /* a new plan: lock next to the name */ }
  return path.join(path.dirname(real), `.${path.basename(real)}.lock`);
}
// Dead owner (pid gone) or older than STALE_MS → the lock may be taken over.
function stale(lock) {
  try {
    const st = fs.statSync(lock);
    if (Date.now() - st.mtimeMs > STALE_MS) return true;
    const pid = Number(String(fs.readFileSync(lock, 'utf8')).split(' ')[0]);
    if (!Number.isInteger(pid) || pid <= 0) return false;
    return !pidAlive(pid);
  } catch { return false; }
}

// Removes a stale lock under a second O_EXCL file: of several writers that saw it, one looks again and removes it, so nobody
// removes the fresh lock of a writer that was faster. A guard that a crash left behind counts for STALE_MS.
function removeStale(lock) {
  const guard = `${lock}.takeover`;
  try {
    fs.closeSync(fs.openSync(guard, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600));
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    try { if (Date.now() - fs.statSync(guard).mtimeMs > STALE_MS) fs.rmSync(guard, { force: true }); } catch { /* just removed */ }
    return false;
  }
  try {
    if (stale(lock)) fs.rmSync(lock, { force: true });
  } finally { fs.rmSync(guard, { force: true }); }
  return true;
}

// One attempt: → the fd of the new lock file, or null while someone else holds it. A stale lock is removed first.
function tryLock(lock) {
  for (;;) {
    try {
      return fs.openSync(lock, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      if (!stale(lock) || !removeStale(lock)) return null;
    }
  }
}
const lockedError = () => Object.assign(new Error('The work plan is being written by something else; try again.'), { code: 'ELOCKED', statusCode: 409 });
function holding(lock, fd, fn) {
  const own = `${process.pid} ${Date.now()} ${crypto.randomUUID()}`;
  let written = false;
  try {
    try { fs.writeSync(fd, own); written = true; } finally { fs.closeSync(fd); }
    return fn();
  } finally {
    release(lock, written ? own : '');
  }
}
// Only the own lock: a holder that was gone too long lost it to someone else.
function release(lock, own) {
  try { if (fs.readFileSync(lock, 'utf8') === own) fs.rmSync(lock, { force: true }); } catch { /* gone already */ }
}

// Attempts to take the lock of this plan: yields while someone else holds it (the caller waits STEP_MS in its own way),
// then puts { lock, fd } in got; throws ELOCKED after waitMs.
function* attempts(file, waitMs, got) {
  const lock = lockPath(file);
  const end = Date.now() + waitMs;
  for (;;) {
    const fd = tryLock(lock);
    if (fd != null) { Object.assign(got, { lock, fd }); return; }
    if (Date.now() >= end) throw lockedError();
    yield;
  }
}

// Runs fn() while holding the lock of this plan; throws an error with code 'ELOCKED' after waitMs. Blocks the thread
// while it waits: only for synchronous callers.
export function withPlanLock(file, fn, { waitMs = WAIT_MS } = {}) {
  const got = {};
  for (const _wait of attempts(file, waitMs, got)) pause(STEP_MS);
  return holding(got.lock, got.fd, fn);
}

// The same, but waits with setTimeout: other requests, SSE and websockets go on meanwhile (#241). fn must be synchronous,
// so the lock is never held across an await (a synchronous waiter in this process would block the holder).
export async function withPlanLockAsync(file, fn, { waitMs = WAIT_MS } = {}) {
  const got = {};
  for (const _wait of attempts(file, waitMs, got)) await new Promise((r) => setTimeout(r, STEP_MS));
  return holding(got.lock, got.fd, fn);
}
