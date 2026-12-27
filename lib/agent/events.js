// Event stream to the browser (SSE) with a buffer to catch up after an interruption.
const BUFFER_MAX = 3000;
// Starts at the start time in µs, so the numbers after a restart stay higher than what a browser still knows.
const START_NR = Date.now() * 1000;
let seqNo = START_NR;
const buffer = [];
const subscribers = new Set();

export function emit(kind, data) {
  const e = { id: ++seqNo, kind, data };
  buffer.push(e);
  if (buffer.length > BUFFER_MAX) buffer.shift();
  for (const fn of subscribers) fn(e);
}

export function subscribe(fn, since) {
  // Resend missed events; if 'since' lies outside the buffer, the page must reload everything.
  if (since) {
    if (since < START_NR || (buffer.length && buffer[0].id > since + 1)) fn({ id: seqNo, kind: 'reload', data: {} });
    else for (const e of buffer) if (e.id > since) fn(e);
  }
  subscribers.add(fn);
  return () => subscribers.delete(fn);
}

export const currentSeqNo = () => seqNo;
export const recentEvents = (keepEvent, n) => buffer.filter(keepEvent).slice(-n);
