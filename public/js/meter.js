// Limit meters (5-hour and week): a thin bar with the fill, a tick where an even pace would be by now, an accent change when
// usage is ahead of that pace and a glow near exhaustion. Pure model first (tested without a DOM), then the element.
import { t } from './language.js';
import { CRITICAL_PCT } from './shared-values.js';

export const HOUR_MS = 3_600_000;
export const WINDOW_MS = { five_hour: 5 * HOUR_MS, seven_day: 7 * 24 * HOUR_MS };

// pct 0..100+, windowMs the length of the limit window, resetAt in ms (null = unknown, so no pace tick).
export function paceModel(pct, windowMs, resetAt, now = Date.now()) {
  const used = Math.max(0, Math.min(100, Number(pct) || 0));
  let elapsed = null;
  if (typeof resetAt === 'number' && Number.isFinite(resetAt) && windowMs > 0) elapsed = Math.max(0, Math.min(100, (1 - (resetAt - now) / windowMs) * 100));
  return { used, elapsed, ahead: elapsed != null && used > elapsed, near: used >= CRITICAL_PCT };
}

// A meter element. `label` is the visible name ("5h", "week"); compact leaves out the text for the phone status line.
export function meter(label, pct, windowMs, resetAt, { compact = false, now = Date.now() } = {}) {
  const m = paceModel(pct, windowMs, resetAt, now);
  const box = document.createElement('span'); box.className = `limit-meter${compact ? ' compact' : ''}${m.ahead ? ' ahead' : ''}${m.near ? ' near' : ''}`;
  box.setAttribute('role', 'meter'); box.setAttribute('aria-valuemin', '0'); box.setAttribute('aria-valuemax', '100'); box.setAttribute('aria-valuenow', String(Math.round(m.used)));
  const detail = m.elapsed == null ? t('{l}: {p}% used', { l: label, p: Math.round(m.used) })
    : t('{l}: {p}% used, {e}% of the window has passed', { l: label, p: Math.round(m.used), e: Math.round(m.elapsed) });
  box.setAttribute('aria-label', detail); box.title = detail;
  if (!compact) { const n = document.createElement('span'); n.className = 'limit-name'; n.textContent = label; box.append(n); }
  const track = document.createElement('span'); track.className = 'limit-track';
  const fill = document.createElement('span'); fill.className = 'limit-fill'; fill.style.width = `${m.used}%`;
  track.append(fill);
  if (m.elapsed != null) { const tick = document.createElement('span'); tick.className = 'limit-tick'; tick.style.left = `${m.elapsed}%`; track.append(tick); }
  box.append(track);
  if (!compact) { const v = document.createElement('span'); v.className = 'limit-value'; v.textContent = `${Math.round(m.used)}%`; box.append(v); }
  return box;
}

// { five, week } from the limits object of /api/usage and the 'limits' event; the prediction (own counters) wins for the 5 hours.
export function limitWindows(l) {
  const win = (name) => {
    const w = l?.unifiedWindows?.[name] || (l?.rateLimitType === name ? { utilization: l.utilization, resetsAt: l.resetsAt } : null);
    return w && typeof w.utilization === 'number' ? { pct: Math.round(w.utilization * 100), reset: w.resetsAt ? w.resetsAt * 1000 : null } : null;
  };
  const v = l?.prediction;
  const five = v && v.win === 'five_hour' && typeof v.pct === 'number' ? { pct: Math.round(v.pct), reset: v.reset || null } : win('five_hour');
  return { five, week: win('seven_day') };
}
