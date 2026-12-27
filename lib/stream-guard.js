// Per-connection write guard for the live stream (SSE). write() is called synchronously from agent.subscribe, so it never
// waits: a client that does not read gets closed instead. Two limits per connection:
//  - res.writableLength above maxBuffered: close at once;
//  - res.write() returned false: one timer starts (only if none runs; later false-writes do not move it) and is cleared on
//    'drain'; when it fires the connection is closed.
export const STREAM_MAX_BUFFERED = 4 * 1024 * 1024;
export const STREAM_DRAIN_WAIT_MS = 30000;

/** @param {import('node:http').ServerResponse} res @param {{ maxBuffered?: number, drainWaitMs?: number, onClose?: () => void }} [options] */
export function guardStream(res, { maxBuffered = STREAM_MAX_BUFFERED, drainWaitMs = STREAM_DRAIN_WAIT_MS, onClose = () => {} } = {}) {
  let drainTimer = null;
  let closed = false;
  const clear = () => { if (drainTimer) { clearTimeout(drainTimer); drainTimer = null; } };
  const close = () => {
    if (closed) return;
    closed = true;
    clear();
    res.off('drain', clear);
    try { onClose(); } finally { res.destroy(); }
  };
  res.on('drain', clear);
  res.once('close', () => { closed = true; clear(); });
  const write = (text) => {
    if (closed || res.destroyed || res.writableEnded) return false;
    if (res.writableLength > maxBuffered) { close(); return false; }
    const flowing = res.write(text);
    if (!flowing && !drainTimer) { drainTimer = setTimeout(close, drainWaitMs); drainTimer.unref?.(); }
    return flowing;
  };
  return { write, close };
}
