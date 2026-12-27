// A connection can stop delivering without any error: a network change, or a proxy that keeps the socket open and passes
// nothing on. The server sends a ping every 20 s; a stream that has been silent for much longer is given up (#843).
export const SILENT_MS = 45_000;
const LOOK_MS = 5000;

/** Calls dead() once when none of `events` (nor hello or ping) arrived for SILENT_MS. Ends by itself with the stream. */
export function watchSilence(es, events, dead) {
  let heard = Date.now();
  for (const name of new Set(['hello', 'ping', ...events])) es.addEventListener(name, () => { heard = Date.now(); });
  const timer = setInterval(() => {
    if (es.readyState === 2) { clearInterval(timer); return; } // closed on purpose or by an error
    if (Date.now() - heard < SILENT_MS) return;
    clearInterval(timer);
    es.close();
    dead();
  }, LOOK_MS);
}
