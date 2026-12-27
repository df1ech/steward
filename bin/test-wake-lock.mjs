#!/usr/bin/env node
// Wake lock controller (public/js/wake-lock.js): one lock while wanted and visible, released when no longer wanted,
// also when the request was still on its way; nothing without browser support or when hidden; the per-device switch
// is off by default and survives a storage that throws.
// Usage: node bin/test-wake-lock.mjs   (no browser: a fake navigator.wakeLock)
import './fixtures/env.mjs';
import { counter } from './fixtures/harness.mjs';
import { WAKE_KEY, setWakeEnabled, wakeController, wakeEnabled } from '../public/js/wake-lock.js';

const { ok, done } = counter();

function fakeLock({ slow = false, fail = false } = {}) {
  const lock = { requests: 0, releases: 0, open: null, resolveLater: null };
  lock.request = (kind) => {
    lock.requests++;
    if (kind !== 'screen') return Promise.reject(new Error('kind'));
    if (fail) return Promise.reject(new Error('NotAllowedError'));
    const listeners = [];
    const s = {
      released: false,
      release: async () => { if (!s.released) { s.released = true; lock.releases++; for (const f of listeners) f(); } },
      addEventListener: (name, f) => { if (name === 'release') listeners.push(f); },
    };
    lock.open = s;
    if (!slow) return Promise.resolve(s);
    return new Promise((resolve) => { lock.resolveLater = () => resolve(s); });
  };
  return lock;
}

// ---- normal flow ----
{
  let visible = true;
  const lock = fakeLock();
  const c = wakeController({ wakeLock: lock, isVisible: () => visible });
  ok((await c.update(true)) === true && c.held() && lock.requests === 1, 'wanted and visible: one lock');
  await c.update(true); await c.update(true);
  ok(lock.requests === 1, 'calling again while held asks nothing new');
  ok((await c.update(false)) === false && !c.held() && lock.releases === 1, 'no longer wanted: released');
  await c.update(false);
  ok(lock.releases === 1, 'releasing twice releases once');
  visible = false;
  ok((await c.update(true)) === false && lock.requests === 1, 'hidden: no request');
  visible = true;
  await c.update(true);
  lock.open.release(); // the browser drops the lock when the page is hidden
  ok(!c.held(), 'a lock the browser dropped is not held');
  await c.update(true);
  ok(c.held() && lock.requests === 3, 'visible again and still wanted: asked again');
}

// ---- the status changes while the request is on its way ----
{
  const lock = fakeLock({ slow: true });
  const c = wakeController({ wakeLock: lock, isVisible: () => true });
  const first = c.update(true);
  await c.update(false);
  lock.resolveLater();
  await first;
  ok(!c.held() && lock.releases === 1, 'done before the lock arrived: it is released right away');
}

// ---- no support, refusal ----
{
  const c = wakeController({ wakeLock: undefined, isVisible: () => true });
  ok((await c.update(true)) === false && !c.held(), 'without browser support nothing happens');
  const refused = wakeController({ wakeLock: fakeLock({ fail: true }), isVisible: () => true });
  ok((await refused.update(true)) === false && !refused.held(), 'a refused request is not an error');
}

// ---- the per-device switch ----
{
  const map = new Map();
  const storage = { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), removeItem: (k) => map.delete(k) };
  ok(wakeEnabled(storage) === false, 'off by default');
  setWakeEnabled(storage, true);
  ok(wakeEnabled(storage) === true && map.get(WAKE_KEY) === '1', 'switched on for this device');
  setWakeEnabled(storage, false);
  ok(wakeEnabled(storage) === false && !map.has(WAKE_KEY), 'switched off again');
  const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); }, removeItem: () => {} };
  setWakeEnabled(broken, true);
  ok(wakeEnabled(broken) === false, 'a storage that throws counts as off');
}

done();
