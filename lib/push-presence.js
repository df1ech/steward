// Who is really using Steward right now, and holding a push while they are (#85).
// A visible tab alone is not enough: a forgotten desktop tab used to swallow every push. A page counts as "looking at
// chat X" only while it is visible, shows X and had real input (key, pointer, wheel, touch) in the last ACTIVE_MS.
// An alert for a chat someone is looking at is held and checked again later: dropped when it was dealt with in the
// meantime (stillOpen() false), otherwise sent once nobody looks any more or MAX_HOLD_MS has passed.
import { config } from './config.js';

export const ACTIVE_MS = 30_000;
export const PRESENT_MS = 100_000; // a page reports every 45 s; without a report it expires
export const HOLD_MS = config.notify.hold_seconds * 1000;
export const MAX_HOLD_MS = config.notify.max_hold_seconds * 1000;
const IDLE_MAX_MS = 7 * 24 * 3600_000;
const PAGES_MAX = 500;

const pages = new Map(); // page id -> { visible, time, inputAt, conversation }

const cleanId = (v) => String(v || '').slice(0, 64);
const cleanChat = (v) => (typeof v === 'string' && /^[\w-]{1,64}$/.test(v) ? v : null); // nosemgrep: regex_dos — anchored, at most 64 characters

// info = { visible, idleMs, conversation }. idleMs = ms since the last input on that page, measured by the page itself
// (no clock comparison between browser and server). A page that sends no idleMs (opened before this version) never
// holds an alert, it only counts for someoneLooks().
export function setPresent(id, info = {}, now = Date.now()) {
  id = cleanId(id);
  if (!id) return;
  const idle = Number(info.idleMs);
  const inputAt = Number.isFinite(idle) && idle >= 0 && idle <= IDLE_MAX_MS ? now - idle : null;
  if (!pages.has(id) && pages.size >= PAGES_MAX) expire(now);
  if (!pages.has(id) && pages.size >= PAGES_MAX) return; // a flood of page ids must not grow the map without end
  pages.set(id, { visible: info.visible === true, time: now, inputAt, conversation: cleanChat(info.conversation) });
}

function expire(now) {
  for (const [id, p] of pages) if (p.time < now - PRESENT_MS) pages.delete(id);
}

// The old meaning: some page is visible. Kept for callers and tests that only ask "is a window open on screen".
export function someoneLooks(now = Date.now()) {
  expire(now);
  for (const p of pages.values()) if (p.visible) return true;
  return false;
}

// Is someone actively using a page that shows this chat? Without a chat (test, a scheduled task without a chat):
// is someone actively using any page.
export function looksAt(conversation, now = Date.now()) {
  expire(now);
  for (const p of pages.values()) {
    if (!p.visible || p.inputAt == null || now - p.inputAt > ACTIVE_MS) continue;
    if (!conversation || p.conversation === conversation) return true;
  }
  return false;
}

// send() now, or hold it. → 'sent' | 'held'. The later checks end in send() or in dropping it (dealt with).
// clock/later are injectable for tests; later() timers must not keep the process alive.
/**
 * @param {() => void} send
 * @param {{ conversation?: string | null, stillOpen?: () => boolean, clock?: () => number, later?: (fn: () => void, ms: number) => unknown }} [o]
 */
export function hold(send, { conversation = null, stillOpen = () => true, clock = Date.now, later = defaultLater } = {}) {
  const start = clock();
  if (!HOLD_MS || !looksAt(conversation, start)) { send(); return 'sent'; }
  const check = () => {
    let open = true;
    try { open = stillOpen() !== false; } catch { /* an unknown state is treated as still open: better one push too many */ }
    if (!open) return;
    const now = clock();
    if (looksAt(conversation, now) && now - start < MAX_HOLD_MS) later(check, Math.min(HOLD_MS, MAX_HOLD_MS - (now - start)));
    else send();
  };
  later(check, HOLD_MS);
  return 'held';
}
/** @param {() => void} fn @param {number} ms */
function defaultLater(fn, ms) { const t = setTimeout(fn, ms); t.unref?.(); return t; }

// Tests only: forget every page.
export function resetPresence() { pages.clear(); }
