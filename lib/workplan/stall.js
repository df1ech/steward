// Stall signal for unattended work plan runs (#11): which running unattended run made no progress for a long time, outside
// a wait for the session/usage limit. Read-only; the runner builds the snapshots (lib/workplan.js stallSnapshots).
// An external check (Checkmk local check) can poll the admin endpoint with ?format=checkmk; installing such a check is a
// separate decision, nothing here talks to a monitoring system.
import { MINUTE } from '../time.js';

export const STALL_MS = 60 * MINUTE;

// snapshot = { name, unattended, status, sessionWaitUntil, keptAt, slots: [{ number, sub, wait, limitUntil, activeAt }] }
// → [{ name, quietMs, state: 'ok' | 'waiting' | 'stalled', items: [number] }] for unattended running runs only.
export function stallReport(snapshots, { now = Date.now(), thresholdMs = STALL_MS } = {}) {
  const out = [];
  for (const s of snapshots) {
    if (!s.unattended || (s.status === 'ended' && !s.slots.length)) continue;
    // Running items decide while there are any: another item that waits for a reset must not hide a stalled one. A paused
    // item waits for the user.
    const limitWait = s.slots.length ? s.slots.every((x) => (x.limitUntil || 0) > now || x.paused) : (s.sessionWaitUntil || 0) > now;
    const last = Math.max(s.keptAt || 0, ...s.slots.map((x) => x.activeAt || 0));
    const quietMs = Math.max(0, now - last);
    const state = limitWait ? 'waiting' : quietMs >= thresholdMs ? 'stalled' : 'ok';
    out.push({ name: s.name, quietMs, state, items: s.slots.map((x) => x.number) });
  }
  return out;
}

// Wait watchdog (#221): runs with a current pointless-wait finding get the state waiting-pointless (a stall stays
// stalled); a run with findings that is not in the stall report (attended) is added. wait = { [run name]: [finding] }.
export function withWaitFindings(report, wait = {}) {
  const out = report.map((r) => (wait[r.name]?.length ? { ...r, state: r.state === 'stalled' ? r.state : 'waiting-pointless', wait: wait[r.name] } : r));
  for (const [name, list] of Object.entries(wait)) if (list.length && !out.some((r) => r.name === name)) out.push({ name, quietMs: 0, state: 'waiting-pointless', items: [...new Set(list.map((f) => f.item))], wait: list });
  return out;
}

// Checkmk local-check lines: 0 = ok, 1 = WARN when a run stalled or waits pointlessly.
export function checkmkLines(report) {
  if (!report.length) return ['0 "Steward unattended plans" - no unattended run is active'];
  return report.map((r) => {
    const min = Math.round(r.quietMs / MINUTE);
    const code = r.state === 'stalled' || r.state === 'waiting-pointless' ? 1 : 0;
    const wait = r.wait?.length ? `; waiting-pointless: ${r.wait.map((f) => `${f.kind} (item ${f.item})`).join(', ')}` : '';
    return `${code} "Steward plan ${r.name.replace(/[^\w.-]/g, '_')}" quiet_min=${min};${Math.round(STALL_MS / MINUTE)} ${r.state}: ${min} min without progress${r.items.length ? ` (item ${r.items.join(', ')})` : ''}${wait}`;
  });
}
