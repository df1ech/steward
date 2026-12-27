// The card of a scheduled task that Claude proposed in the chat (#117, lib/task-proposals.js). It shows exactly what
// would be saved and offers Save / Dismiss; nothing is stored before the user taps Save. Everything Claude wrote is
// put in as text (textContent), never as HTML.
import { t } from './language.js';
import { api } from './api.js';
import { me } from './me.js';
import { dateTime } from './util.js';
import { barButton, showError } from './chat-core.js';

const DAYNAME = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [0, 'Sun']];
const LEVELNAME = { read: 'Reading free', ask: 'Strict', plan: 'Plan first' };

// One line that says when the task runs, from the checked fields of the server.
export function whenText(c) {
  if (c.kind === 'once') return t('once at {u}', { u: dateTime(c.at_local || c.at) });
  if (c.kind === 'interval') return t('every {n} hours', { n: c.hours });
  const days = c.days.length === 7 ? t('every day') : DAYNAME.filter(([n]) => c.days.includes(n)).map(([, x]) => t(x)).join(', ');
  return t('{d} at {u}', { d: days, u: c.time });
}

const line = (text) => Object.assign(document.createElement('small'), { textContent: text });

function show(bar, p) {
  bar.replaceChildren();
  const c = p.checked;
  if (c) {
    const how = c.notify_only ? t('reminder only (no chat)') : t(LEVELNAME[c.level] || c.level);
    const model = c.model ? ` · ${t('Model')}: ${c.model}` : '';
    const effort = c.effort ? ` · ${t('Effort')}: ${c.effort}` : '';
    bar.append(line(`⏰ ${c.name} · ${whenText(c)} · ${how}${model}${effort}${c.quiet ? ` · ${t('quiet when nothing changed')}` : ''}`));
    const a = document.createElement('small'); a.textContent = c.assignment; bar.append(a);
  }
  if (p.state === 'accepted') { bar.append(line(t('Saved as a scheduled task.'))); return; }
  if (p.state === 'rejected') { bar.append(line(t('Proposal dismissed.'))); return; }
  if (p.error) bar.append(line(t('Cannot be saved: {e}', { e: p.error })));
  const decide = (accept) => async () => {
    const id = encodeURIComponent(p.id);
    try { show(bar, { ...p, ...(await (accept ? api('POST', `/api/task-proposals/${id}/accept`, {}) : api('POST', `/api/task-proposals/${id}/reject`, {}))) }); } catch (e) { showError(e); }
  };
  if (!p.error) bar.append(barButton(t('💾 Save scheduled task'), t('Save this proposal as a scheduled task'), decide(true)));
  bar.append(barButton(t('Dismiss'), t('Do not save this proposal'), decide(false)));
}

// Fills `bar` (the button bar under the system message) for proposal `id`.
export function proposalCard(id, bar) {
  bar.append(line(t('Loading the proposal…')));
  const adminsOnly = () => bar.replaceChildren(line(t('Only an admin can save scheduled tasks.')));
  me().then(async ({ role }) => {
    if (role === 'user') adminsOnly();
    else show(bar, await api('GET', `/api/task-proposals/${encodeURIComponent(id)}`));
  }).catch((e) => { if (e.status === 403) adminsOnly(); else bar.replaceChildren(line(e.message)); }); // 403: no admin any more since the page opened
}
