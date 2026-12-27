// Time constants and formatting in the one configured time zone (config ui.time_zone).
import { config } from './config.js';

const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const TIME_ZONE = config.ui.time_zone;
export const LOCALE = config.ui.locale; // dates and numbers in texts the server writes
export const formatNumber = (n, options) => Number(n).toLocaleString(LOCALE, options);

const zoneOffset = (ms) => {
  const d = new Date(ms);
  return new Date(d.toLocaleString('en-US', { timeZone: TIME_ZONE })).getTime() - new Date(d.toLocaleString('en-US', { timeZone: 'UTC' })).getTime();
};

// The first moment of the current calendar month in the configured zone: { start (epoch ms), year, month (1-12) }.
export function currentMonth(now = new Date()) {
  const [year, month] = new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit' }).format(now).split('-').map(Number);
  const guess = Date.UTC(year, month - 1, 1);
  return { start: guess - zoneOffset(guess), year, month };
}

// A moment as text in the configured zone; the caller names the locale because the output format depends on it.
export const formatLocal = (ms, locale, options) => new Date(ms).toLocaleString(locale, { timeZone: TIME_ZONE, ...options });

// UTC stamps: day (YYYY-MM-DD), minute (YYYY-MM-DD HH:MM) and second for file names (YYYY-MM-DD-HH-MM-SS).
export const utcDay = (ms = Date.now()) => new Date(ms).toISOString().slice(0, 10);
export const utcMinute = (ms = Date.now()) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
export const utcFileStamp = (ms = Date.now()) => new Date(ms).toISOString().slice(0, 19).replace(/[:T]/g, '-');

// Sortable stamp for file names in the configured zone: YYYY-MM-DD_HH-MM.
export const fileStamp = (ms) => formatLocal(ms, 'sv-SE').replace(/[: ]/g, (c) => (c === ' ' ? '_' : '-')).slice(0, 16);

// Making a formatter costs ten times as much as using one, so one is kept per zone.
const formats = new Map();
function wallFormat(zone) {
  let f = formats.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
    formats.set(zone, f);
  }
  return f;
}

// The most recent moment (ms) that a wall clock reading `hhmm` in `zone` occurred, at or before `now`.
export function lastDue(now, hhmm, zone = TIME_ZONE) {
  const [h, m] = hhmm.split(':').map(Number);
  const format = wallFormat(zone);
  const parts = (t) => Object.fromEntries(format.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  const offset = (t) => { const p = parts(t); return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(t / 1000) * 1000; };
  const at = (dayShift) => {
    const p = parts(now);
    const wall = Date.UTC(+p.year, +p.month - 1, +p.day + dayShift, h, m, 0);
    let t = wall - offset(wall);
    t = wall - offset(t); // the offset can differ at the target instant (daylight saving)
    return t;
  };
  const today = at(0);
  return today <= now ? today : at(-1);
}
