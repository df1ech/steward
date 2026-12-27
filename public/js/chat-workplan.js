// Work plan and fork subchat head, watching along.
import { loc, t } from './language.js';
import { api } from './api.js';
import { $, $field, PANEL, act, showError, st, titleOf } from './chat-core.js';
import { optionsDot, setSwitch } from './chat-options.js';
import { handoff } from './chat-actions.js';
import { stepper } from './stepper.js';
import { showGo } from './chat-workplan-go.js';

// The fixed status line of a running work plan; subchats show at the top which plan and item they belong to.
const WORKPLAN_STATUS = { running: 'busy', waiting_permission: 'waiting for you (permission)', waiting_full: 'waiting for you (context full)', waiting_limit: 'waiting for the usage limit', waiting_restart: 'waiting for a restart of Steward', paused: 'paused', quiet: 'no activity', stopping: 'stopping…' };
// A fork subchat (switches.fork) is read-only; the header shows main chat, status, tokens and actions.
const FORK_STATUS = { busy: 'busy', done: 'ready', stopped: 'stopped', error: 'did not work', interrupted: 'interrupted' };
function forkOfConversation(g) {
  let sc = g?.switches;
  if (typeof sc === 'string') { try { sc = JSON.parse(sc || '{}'); } catch { sc = {}; } }
  return g?.parent && sc?.fork ? sc.fork : null;
}
function setForkInput(f, parentTitle) {
  st.forkOnlyRead = !!f;
  const tx = /** @type {HTMLTextAreaElement} */ ($('text'));
  if (f) {
    if (st.plainPlaceholder == null) st.plainPlaceholder = tx.placeholder;
    tx.placeholder = t('Fork of {t} — send follow-ups via the main chat', { t: parentTitle });
  } else if (st.plainPlaceholder != null) { tx.placeholder = st.plainPlaceholder; st.plainPlaceholder = null; }
  tx.disabled = !!f; $field('send').disabled = !!f;
  $('input').classList.toggle('fork-only-read', !!f);
}
const backLink = (g, className) => {
  const a = document.createElement('a'); a.href = '#'; a.className = className; a.textContent = t('↩ to the main chat');
  a.addEventListener('click', (e) => { e.preventDefault(); act.open(g.parent); });
  return a;
};
export function showSubHead(g) {
  if (g !== undefined) st.subHeadConversation = g;
  const head = $('sub-head'); const f = forkOfConversation(g);
  const is = !!(g?.parent && (g.plan_point != null || f));
  head.classList.toggle('hidden', !is); head.replaceChildren();
  const parentTitle = f ? titleOf(st.conversations.find((x) => x.id === g.parent)?.title || '?') : '';
  setForkInput(f, parentTitle);
  if (!is) return;
  if (f) {
    const a = backLink(g, 'fork-back');
    const share = [t('🔀 Fork of {t} — send follow-ups via the main chat', { t: parentTitle }), t(FORK_STATUS[f.status] || f.status || 'busy')];
    if (f.tokens) share.push(t('{n} tokens', { n: Number(f.tokens).toLocaleString(loc()) }));
    if (f.actions) share.push(t('{n} actions', { n: f.actions }));
    head.append(document.createTextNode(`${share.join(' · ')} · `), a);
    return;
  }
  head.append(document.createTextNode(`${t('Part of work plan {n}, item {p}', { n: g.plan_name || '?', p: g.plan_point })} · `), backLink(g, ''));
}
export function showWorkplan(w) {
  st.workplan = w || null;
  $('workplan-state').classList.toggle('hidden', !w);
  if (w) $('workplan-text').textContent = `${t('Work plan {n}: item {p} of {t}', { n: w.name, p: w.current ?? '–', t: w.total })} – ${t(WORKPLAN_STATUS[w.status] || 'busy')}`;
  const old = $('workplan-steps'); // the step bar: circles instead of the text only; the text stays for screen readers
  if (old) old.replaceChildren(...(w ? [stepper(w.total, (w.active || []).map((a) => a.point), w.done || [], w.failed || [])] : []));
  showGo(w?.go);
  optionsDot();
}
export function watch(sub) {
  if (!sub || matchMedia('(max-width: 800px)').matches) return; // phone: the message in the conversation has a button
  if (PANEL) { parent.postMessage({ kind: 'steward-watch', conversation: sub }, location.origin); return; }
  try { localStorage.setItem('steward-watch', JSON.stringify({ main: st.conversation, sub, time: Date.now() })); } catch { /* no storage */ }
  location.href = `/split#g=${st.conversation}`;
}
document.getElementById('handoff-now')?.addEventListener('click', () => { if (!st.conversation) return; handoff(); });
for (const toggle of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('[data-sw]'))) {
  toggle.addEventListener('click', async () => {
    try {
      const name = toggle.dataset.sw; const on = !st.switches[name];
      await setSwitch({ [name]: on });
      if (name === 'watch' && on && st.workplan?.sub) watch(st.workplan.sub);
    } catch (e) { showError(e); }
  });
}
$('workplan-stop').addEventListener('click', () => api('POST', `/api/conversations/${st.conversation}/workplan/stop`, {}).catch(showError));
