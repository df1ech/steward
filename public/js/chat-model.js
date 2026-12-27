// Model line, model info window and rules line.
import { localControls, LOCAL, followLocal } from './menu.js';
import { t } from './language.js';
import { api } from './api.js';
import { site, catalogLabel } from './site.js';
import { $, $field, chatOnServer, showError, st } from './chat-core.js';

// Dot + Start/Stop for the local model in the chat header (only visible if this chat is set to lokaal-qwen4).
const localHead = localControls({ name: false }); localHead.id = 'local-head'; localHead.classList.add('local-head', 'hidden'); localHead.dataset.overflow = '1';
$('rules')?.after(localHead);

// Model and effort per conversation.
export function showModel(model, effort) {
  st.model = model; st.effort = effort;
  $field('model').dataset.want = model; $field('model').value = model; $field('effort').value = effort;
  $('model').classList.toggle('chosen', !!model); $('effort').classList.toggle('chosen', !!effort);
  // Local model: no effort; dot + Start/Stop in the header and the status every 10 s as long as the chat is set to it.
  const onLocal = model === LOCAL;
  $field('effort').disabled = onLocal;
  localHead.classList.toggle('hidden', !onLocal);
  followLocal('chat', onLocal);
  // Qwen chat = green border around the input field and green name in the sidebar (also right away when switching).
  $('input').classList.toggle('qwen', onLocal);
  const current = st.conversations.find((g) => g.id === st.conversation); if (current) current.model_choice = model;
  document.querySelector(`.conversation[data-id="${st.conversation}"]`)?.classList.toggle('qwen', onLocal);
  showModelinfo();
}
// Above the choices it says which model is really running: with auto Steward's choice (click = pin that model),
// with default the model that Claude Code chose. With a fixed chosen model the line is empty (the selection list already says it).
const MODELNAME = { 'lokaal-qwen4': 'Local model (test)', 'qwen4-35b-a3b': 'Qwen4 35B-A3B', 'qwen3-coder-next': 'Qwen3-Coder-Next 80B-A3B' }; // Chat choice stays lokaal-qwen4
export const modelName = (m) => catalogLabel(m) || MODELNAME[String(m || '').replace(/\[.*\]$/, '')] || m;
export const EFFORTNAME = { low: 'low', medium: 'medium', high: 'high', xhigh: 'extra high', max: 'maximum' };
export function showModelinfo() {
  const el = $('modelinfo'), i = st.modelinfo || {};
  el.replaceChildren(); el.onclick = null; el.removeAttribute('role'); el.removeAttribute('tabindex'); el.title = '';
  let text = '';
  if (st.model === 'auto') {
    text = i.auto_model
      ? t('Auto → {m} · effort {e} · {r}', { m: modelName(i.auto_model), e: t(EFFORTNAME[st.effort || i.auto_effort] || st.effort || i.auto_effort || ''), r: i.auto_reason || '' })
      : t('Auto: Steward picks the lightest model that will do, per message (never Fable)');
    if (i.auto_model && st.conversation) {
      el.setAttribute('role', 'button'); el.tabIndex = 0; el.title = t('Click to fix {m} for this chat', { m: modelName(i.auto_model) });
      el.onclick = () => api('PATCH', `/api/conversations/${st.conversation}`, { model: i.auto_model }).catch(showError);
    }
  } else if (!st.model) {
    text = i.real ? t('Default → {m} (picked by Claude Code)', { m: modelName(i.real) }) : t('Default: Claude Code picks the model');
  } else if (st.model === LOCAL) {
    text = t('Local model (test) on {h}: read-only (Read, Grep, Glob; limited to notes, work plans, backups, app code) + web (search, read page) + playground {p} + own memory on {m} (all logged), own session, cost 0. Choose the model in ☰ → 🦙 Local model; start/stop also via the dot at the top.', { h: site.localTarget, p: site.playground || '-', m: site.memory || '-' });
  }
  el.textContent = text;
  el.classList.toggle('hidden', !text);
  el.classList.toggle('auto', st.model === 'auto');
}
$('modelinfo').addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && $('modelinfo').onclick) { e.preventDefault(); $('modelinfo').onclick(undefined); } });
for (const id of ['model', 'effort']) $(id).addEventListener('change', async () => {
  const model = $field('model').value, effort = $field('effort').value;
  const conversation = st.conversation, before = { model_choice: st.model || '', effort: st.effort || '' };
  showModel(model, effort);
  if (!conversation) return;
  try { await api('PATCH', `/api/conversations/${conversation}`, { model, effort }); } catch (e) {
    showError(e);
    const real = await chatOnServer(conversation) || before;
    if (st.conversation === conversation) showModel(real.model_choice || '', real.effort || '');
  }
});

// Rules per machine in this conversation: a label in the header, click = clear.
// rules = { machine: 'read'|'free' }; an old list of machines counts as 'free' (still stored for older conversations).
export function showRules(rules) {
  const o = Array.isArray(rules) ? Object.fromEntries(rules.map((m) => [m, 'free'])) : (rules && typeof rules === 'object' ? rules : {});
  const free = Object.keys(o).filter((m) => o[m] === 'free'), read = Object.keys(o).filter((m) => o[m] === 'read');
  const r = [...free, ...read];
  $('rules').classList.toggle('hidden', !r.length);
  $('rules').textContent = [free.length ? t('allowed: {m}', { m: free.join(', ') }) : '', read.length ? t('read-only: {m}', { m: read.join(', ') }) : ''].filter(Boolean).join(' · ');
  // On mobile the header only shows a dot; the full label is in the tooltip.
  $('rules').title = (r.length ? $('rules').textContent + ' — ' : '') + t('Machines where Claude may do anything without asking in this chat. Click to clear.');
}
$('rules').addEventListener('click', async () => {
  if (!st.conversation || !confirm(t('Clear the rules? Claude will ask for permission on these machines again.'))) return;
  await api('PATCH', `/api/conversations/${st.conversation}`, { rules: [] }).catch(showError);
});
