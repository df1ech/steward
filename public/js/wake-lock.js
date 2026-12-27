// Screen wake lock while Claude works (opt-in per device). No DOM at import: the controller gets the browser's
// navigator.wakeLock and a visibility check, so it runs in a unit test with a fake (bin/test-wake-lock.mjs).
// The browser itself drops a wake lock when the page is hidden; update() asks again when it is visible and still wanted.

export const WAKE_KEY = 'steward-wake-lock';

export function wakeEnabled(storage) {
  try { return storage.getItem(WAKE_KEY) === '1'; } catch { return false; }
}
export function setWakeEnabled(storage, on) {
  try { if (on) storage.setItem(WAKE_KEY, '1'); else storage.removeItem(WAKE_KEY); } catch { /* no storage: stays off */ }
}

// wakeController({ wakeLock, isVisible }) → { update(want), held() }. update() may be called often (every status
// change); it requests at most one lock and releases it as soon as it is no longer wanted, also when the request was
// still on its way at that moment.
export function wakeController({ wakeLock, isVisible }) {
  let sentinel = null;
  let pending = null;
  let wanted = false;
  const drop = async () => {
    const s = sentinel; sentinel = null;
    if (s && !s.released) await s.release().catch(() => {});
  };
  async function update(want) {
    wanted = Boolean(want) && Boolean(wakeLock) && isVisible();
    if (!wanted) { await drop(); return false; }
    if (sentinel && !sentinel.released) return true;
    pending ||= wakeLock.request('screen').then((s) => {
      sentinel = s;
      s.addEventListener?.('release', () => { if (sentinel === s) sentinel = null; });
    }).catch(() => { sentinel = null; }).finally(() => { pending = null; });
    await pending;
    if (!wanted) await drop(); // the status changed while the request was on its way
    return Boolean(sentinel);
  }
  return { update, held: () => Boolean(sentinel && !sentinel.released) };
}
