// Live activity line: how long the turn has been running, the tool in use and the lines changed so far (+N −M).
// The clock is derived from the start time, so nothing drifts; the interval only repaints and does nothing while the
// tab is hidden. A turn that has ended stays visible (frozen) until the next one starts or another chat opens.
import { t } from './language.js';
import { $, st } from './chat-core.js';
import { fillDiff } from './chat-diff.js';

let turn = null; // { start, end, conv, tool, plus, min }

export function formatElapsed(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const sec = String(s % 60).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${sec}` : `${Math.floor(s / 60)}:${sec}`;
}
const elapsed = () => (turn ? formatElapsed((turn.end || Date.now()) - turn.start) : '');

// Called by showStatus on every status event.
export function trackTurn(status, age = null) {
  const running = status === 'busy' || status === 'waiting';
  if (turn && turn.conv !== st.conversation) turn = null;
  if (running && (!turn || turn.end)) turn = { start: Date.now(), end: 0, conv: st.conversation, tool: '', plus: 0, min: 0 };
  else if (!running && turn && !turn.end) turn.end = Date.now();
  // The server knows when the turn began: after a change of chat or a reload the clock goes on from there (#600).
  if (running && Number.isFinite(age)) turn.start = Date.now() - age;
  paint();
}

// Called for every new action message of the open chat.
export function noteAction(b) {
  if (!turn || turn.end || !b.details?.tool) return;
  turn.tool = b.details.tool;
  const counts = fillDiff(document.createElement('span'), b.details.tool, b.details.input, null);
  if (counts) { turn.plus += counts.plus; turn.min += counts.min; }
  paint();
}

// The elapsed time for the one-line status bar of the phone (rebuilt by showShort).
export function shortTime() {
  if (!turn) return null;
  const s = document.createElement('span'); s.className = 'short-time'; s.textContent = elapsed();
  return s;
}

function paint() {
  const meter = $('activity-meter');
  meter.classList.toggle('hidden', !turn);
  meter.classList.toggle('ended', !!turn?.end);
  if (!turn) return;
  meter.querySelector('.am-time').textContent = elapsed();
  meter.querySelector('.am-tool').textContent = turn.tool && !turn.end ? turn.tool : '';
  meter.querySelector('.am-edits').textContent = turn.plus || turn.min ? `+${turn.plus} −${turn.min}` : '';
  meter.title = turn.end ? t('How long the last turn took') : t('How long this turn has been running');
  const short = $('status-short').querySelector('.short-time');
  if (short) short.textContent = elapsed();
}

setInterval(() => { if (!document.hidden && turn && !turn.end) paint(); }, 1000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) paint(); });
