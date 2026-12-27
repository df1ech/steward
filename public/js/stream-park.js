// A browser holds at most six connections to one server over HTTP/1.1, shared by all its tabs, and every Steward page
// keeps one open for its live stream (#341). A tab that stays hidden gives its connection back and opens it again when
// it is looked at. Meanwhile it asks now and then with a short request what the title and the app badge count.
export const PARK_AFTER_MS = 10_000; // short: a reconnect is cheap, and until then the other tabs may be out of connections
export const PARKED_POLL_MS = 30_000;

/**
 * @param {{ close: () => void, resume: () => void, poll: () => unknown, doc?: Document, after?: number, every?: number }} o
 * @returns {{ parked: () => boolean }}
 */
export function parkWhenHidden({ close, resume, poll, doc = document, after = PARK_AFTER_MS, every = PARKED_POLL_MS }) {
  let parked = false, waiting = null, polling = null;
  const change = () => {
    clearTimeout(waiting);
    if (doc.hidden) {
      if (!parked) waiting = setTimeout(() => { parked = true; close(); polling = setInterval(poll, every); }, after);
      return;
    }
    if (!parked) return;
    parked = false;
    clearInterval(polling);
    resume();
  };
  doc.addEventListener('visibilitychange', change);
  change(); // a tab that was opened in the background
  return { parked: () => parked };
}
