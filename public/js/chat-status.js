// Status line, queue, status panel, log and level.
import { t, loc } from './language.js';
import { api } from './api.js';
import { $, $field, STATUSTEXT, chatOnServer, realClick, showError, st, tvs } from './chat-core.js';
import { allWarning } from './chat-permission.js';
import { showShort } from './chat-usage.js';
import { trackTurn } from './chat-activity.js';

export function showStatus(status, activity, activityV = null, turnAge = null) {
  st.status = status;
  $('activity').className = `activity ${status}`;
  const dot = $('activity').getElementsByTagName('span')[0], label = t(STATUSTEXT[status] || STATUSTEXT.done);
  dot.setAttribute('role', 'img'); dot.setAttribute('aria-label', label); dot.title = label;
  st.activity = activity; st.activityV = activityV;
  // While waiting for approval only the description is shown, not the status word twice.
  $('activity-text').textContent = t(STATUSTEXT[status]) + (activityV ? `: ${tvs(activityV)}` : activity ? `: ${t(activity)}` : '');
  $('log-activity').textContent = activityV ? tvs(activityV) : activity ? t(activity) : '';
  trackTurn(status, turnAge); // before showShort: the phone bar shows the elapsed time
  showShort();
  $('messages').setAttribute('aria-busy', String(status === 'busy')); // a screen reader waits for the whole answer (#614)
  $('stop').classList.toggle('rest-state', !(status === 'busy' || status === 'waiting'));
}

export function showQueue(w) {
  const el = $('queue');
  el.replaceChildren();
  el.classList.toggle('hidden', !w.length);
  if (!w.length) return;
  // A queued message goes out as the next turn, or "Steer now" puts it into the running turn at its next tool boundary.
  const head = document.createElement('div'); head.textContent = t('Queued ({n}): sent as the next turn when Claude is done, or use Steer now to put it into the running turn at the next step.', { n: w.length }); el.append(head);
  for (const item of w) {
    const r = document.createElement('div'); r.className = 'item';
    const s = document.createElement('span'); s.textContent = item.text + (item.attachments?.length ? ` 📎${item.attachments.length}` : '');
    const b = document.createElement('button'); b.type = 'button'; b.className = 'copy'; b.textContent = t('Remove');
    b.addEventListener('click', () => api('DELETE', `/api/conversations/${st.conversation}/queue/${item.id}`).catch(showError));
    if (st.status === 'busy') {
      const n = document.createElement('button'); n.type = 'button'; n.className = 'copy now'; n.textContent = t('Steer now');
      n.addEventListener('click', (e) => { if (realClick(e)) api('POST', `/api/conversations/${st.conversation}/queue/${item.id}/steer`).catch(showError); else e.preventDefault(); });
      r.append(s, n, b);
    } else r.append(s, b);
    el.append(r);
  }
}
function setStatusOpen(open) {
  document.body.classList.toggle('status-open', open);
  $('status-short').setAttribute('aria-expanded', String(open));
  try { localStorage.setItem('steward-status-open', open ? '1' : '0'); } catch { /* no storage */ }
}
$('status-short').addEventListener('click', () => setStatusOpen(true));
$('activity').addEventListener('click', () => { if (matchMedia('(max-width: 800px)').matches) setStatusOpen(false); });
try { setStatusOpen(localStorage.getItem('steward-status-open') === '1'); } catch { setStatusOpen(false); }

// Log window: literal output, collapsed by default. A closed log holds no text on the page (every result is already in
// the chat): the messages wait, and at most LOG_KEEP lines are drawn and kept (#588).
const LOG_KEEP = 500;
let waiting = [];
const logClosed = () => $('log').classList.contains('collapsed');
export function resetLog() { waiting = []; $('log-content').replaceChildren(); }
export function logLine(b) {
  if (!logClosed()) { drawLine(b); return; }
  waiting.push(b);
  if (waiting.length > LOG_KEEP) waiting.shift();
}
function drawLine(b) {
  const pre = $('log-content');
  const below = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 60;
  const time = new Date(b.time).toLocaleTimeString(loc());
  const r = document.createElement('span');
  if (b.role === 'action') {
    r.className = 'cmd';
    r.textContent = `[${time}] [${b.details?.machine || '?'}] ` + (b.details?.tool === 'Bash' ? `$ ${b.details.input?.command}` : `${b.details?.tool} ${JSON.stringify(b.details?.input)}`) + '\n';
  } else if (b.role === 'result') {
    r.className = b.details?.error ? 'err' : '';
    r.textContent = b.text + (b.details?.shortened ? '\n' + t('… (truncated)') : '') + '\n';
  } else if (b.role === 'system' || b.role === 'error') {
    r.className = b.role === 'error' ? 'err' : 'sys';
    r.textContent = `[${time}] # ${b.details?.translate?.s ? tvs(b.details.translate) : b.text}\n`;
  } else return;
  pre.append(r);
  while (pre.childElementCount > LOG_KEEP) pre.firstElementChild.remove();
  if (below) pre.scrollTop = pre.scrollHeight;
}
export function setLog(open) {
  $('log').classList.toggle('collapsed', !open);
  $('log-head').setAttribute('aria-expanded', String(open));
  $('log-head').textContent = `${open ? '▾' : '▸'} ${t('Log: literal output')}`;
  try { localStorage.setItem('steward-log', open ? '1' : '0'); } catch { /* no storage */ }
  if (open) { for (const b of waiting) drawLine(b); waiting = []; }
  if (open) $('log-content').scrollTop = $('log-content').scrollHeight;
}
$('log-head').addEventListener('click', () => setLog($('log').classList.contains('collapsed')));
try { setLog(localStorage.getItem('steward-log') === '1'); } catch { setLog(false); }

// Permission level of the chat.
export function showLevel(n) { $('level').removeAttribute('data-loading'); st.level = n; $field('level').value = n; $('level').className = `level ${n}`; }
// → true when the chat now has this level.
export async function changeLevel(n) {
  const conversation = st.conversation, before = st.level;
  if (n === 'all' && !confirm(allWarning())) { showLevel(before); return false; }
  showLevel(n);
  if (!conversation) return true;
  try { await api('PATCH', `/api/conversations/${conversation}`, { level: n }); return true; } catch (e) {
    showError(e);
    const real = (await chatOnServer(conversation))?.level || before; // never show Strict while the chat is still free
    if (st.conversation === conversation) showLevel(real);
    return false;
  }
}
$('level').addEventListener('change', () => changeLevel($field('level').value));
