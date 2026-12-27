// Helpers for scheduled tasks that do not need the chat engine: one-time tasks (wall-clock time in the configured zone),
// the quiet marker and the overlap guard. Kept apart from lib/planning.js so that the turn end (lib/agent/turn-finish.js)
// can use the quiet check without importing the scheduler, and so the rules can be tested without a database.

// A quiet task tells Claude to answer exactly this when nothing needs attention: the chat is then archived at once and
// no notification goes out, so a daily check that finds nothing does not wake the user.
export const SILENT = '[[silent]]';
export const QUIET_SUFFIX = `\n\nIf nothing needs attention, reply exactly ${SILENT} and nothing else.`;
// Trailing punctuation or a code fence around the marker still counts; anything else in the answer does not.
export const isSilent = (text) => String(text || '').trim().replace(/[.!\s]+$/, '').replace(/^`+|`+$/g, '').replace(/[.!\s]+$/, '').trim() === SILENT;

// At most a year ahead: a one-time reminder further out is almost certainly a typo in the year.
export const ONCE_MAX_AHEAD_MS = 366 * 24 * 3600000;
// A one-time time this far in the past is still accepted (the user confirms a card a minute after Claude proposed it).
export const ONCE_GRACE_MS = 5 * 60000;

function zoneParts(ms, zone) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { year: Number(p.year), month: Number(p.month), day: Number(p.day), hour: Number(p.hour), minute: Number(p.minute) };
}
const offsetAt = (ms, zone) => {
  const p = zoneParts(ms, zone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - Math.floor(ms / 60000) * 60000;
};

// 'YYYY-MM-DDTHH:MM' (or with a space) as wall-clock time in `zone` → epoch ms, or NaN for a malformed or
// non-existent time (e.g. the hour skipped when summer time starts).
export function zonedToMs(text, zone) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})$/.exec(String(text ?? '').trim());
  if (!m) return NaN;
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  // Two rounds: the offset at the guessed instant can differ from the offset at the real one around a DST switch.
  let t = wall - offsetAt(wall, zone);
  t = wall - offsetAt(t, zone);
  const back = zoneParts(t, zone);
  if (back.year !== y || back.month !== mo || back.day !== d || back.hour !== h || back.minute !== mi) return NaN;
  return t;
}

// Epoch ms → 'YYYY-MM-DDTHH:MM' in `zone` (the value of an <input type="datetime-local">).
export function msToZoned(ms, zone) {
  const p = zoneParts(ms, zone);
  const two = (n) => String(n).padStart(2, '0');
  return `${p.year}-${two(p.month)}-${two(p.day)}T${two(p.hour)}:${two(p.minute)}`;
}

// The moment of a one-time task from a posted value (ms number or wall-clock text) → ms, or an Error text.
export function onceAt(value, zone, now = Date.now()) {
  const at = typeof value === 'number' ? value : zonedToMs(value, zone);
  if (!Number.isFinite(at)) return { error: 'One-time: date and time as YYYY-MM-DDTHH:MM.' };
  if (at < now - ONCE_GRACE_MS) return { error: 'One-time: that moment has already passed.' };
  if (at > now + ONCE_MAX_AHEAD_MS) return { error: 'One-time: at most one year ahead.' };
  return { at };
}

// Overlap guard: a task whose previous chat is still working is not started again. → true = skip this run.
export const stillBusy = (lastConversation, isBusy) => Boolean(lastConversation && isBusy(lastConversation));
