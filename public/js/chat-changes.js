// Changes panel.
import { t, loc } from './language.js';
import { api } from './api.js';
import { $, act, errorText, growth, paragraph, showError, st, targetText, titleOf, tvs } from './chat-core.js';
import { fillDiff } from './chat-diff.js';
import { setActions } from './chat-head.js';
import { setTaskPanel } from './chat-tasks.js';

// Panel "What has changed" (chat + fork and work plan subchats): write actions with machine and time.
// Edit/Write local → Restore (server, after confirmation); change-log commands (change_log.commands) → Undo only puts "Undo: …" in the input field
// (the normal permission applies after that).
const REFRESH_DELAY_MS = 1500;
export const changeOpen = () => !$('change-panel').classList.contains('hidden');
export function showChangeButton(n) {
  const button = $('change-button');
  button.classList.toggle('hidden', !n);
  $('change-count').textContent = String(n || 0);
  $('change-word').textContent = t(n === 1 ? 'change' : 'changes');
  button.title = t('{n} change(s) in this chat and its subchats: what has changed', { n: n || 0 });
  button.setAttribute('aria-label', button.title);
}
let changeTimer = null;
export async function countChanges() {
  const id = st.conversation;
  if (!id) { showChangeButton(0); return; }
  try { const r = await api('GET', `/api/conversations/${id}/changes?count=1`); if (id === st.conversation) showChangeButton(r.count); } catch { /* again later */ }
}
// After a new action or restore: count (and refresh the open panel), at most once per 1.5 s, also while actions keep coming.
export function changesChanged() {
  if (changeTimer) return;
  changeTimer = setTimeout(() => { changeTimer = null; if (changeOpen()) loadChanges(); else countChanges(); }, REFRESH_DELAY_MS);
}
const changeTime = (ms) => new Date(ms).toLocaleString(loc(), { dateStyle: 'short', timeStyle: 'short' });
function changeChatLabel(x) {
  if (x.kind === 'deze') return null;
  const a = document.createElement('a'); a.href = `/#g=${x.conversation}`; a.className = 'change-chat';
  a.textContent = (x.kind === 'fork' ? '🔀 ' : x.kind === 'workplan' ? t('📋 item {p}: ', { p: x.point }) : '↳ ') + titleOf(x.chat);
  a.addEventListener('click', (e) => { e.preventDefault(); setChangePanel(false); act.open(x.conversation); });
  return a;
}
function appendLogRows(el, logs) {
  el.append(Object.assign(document.createElement('h3'), { textContent: t('Change log: {n}', { n: logs.length }) }));
  for (const x of logs) {
    const d = document.createElement('div'); d.className = 'change wijzig-log';
    const head = document.createElement('div'); head.className = 'change-head';
    head.append(Object.assign(document.createElement('strong'), { textContent: x.system }), document.createTextNode(` · ${changeTime(x.time)}`));
    const chat = changeChatLabel(x); if (chat) head.append(document.createElement('br'), chat);
    const undo = Object.assign(document.createElement('button'), { type: 'button', className: 'change-button', textContent: t('↶ Undo') });
    undo.title = t('Puts "Undo: …" in the input field; nothing is run');
    undo.addEventListener('click', () => {
      const field = /** @type {HTMLTextAreaElement} */ ($('text'));
      if (field.value.trim() && !confirm(t('The input field is not empty. Replace it?'))) return;
      field.value = t('Undo: {o}', { o: x.undone }); growth(); field.dispatchEvent(new Event('input', { bubbles: true })); // keeps the draft
      setChangePanel(false); field.focus();
    });
    d.append(head, paragraph(x.what, 'change-text'), paragraph(t('Undone: {o}', { o: x.undone }), 'change-undone'), undo); el.append(d);
  }
}
// A file change: the diff is only loaded when the row is expanded. A recorded change does not alter, so a row of an
// earlier drawing is used again (kept, by chat and change): open diffs stay open when the panel is refreshed (#586).
function fileChange(x, text, kept) {
  const key = `${st.conversation}:${x.id}`;
  const earlier = kept.get(key);
  if (earlier) return earlier;
  const det = document.createElement('details');
  det.dataset.change = key;
  const s = Object.assign(document.createElement('summary'), { textContent: text });
  const pre = document.createElement('pre'); pre.className = 'diff';
  det.addEventListener('toggle', async () => {
    if (!det.open || det.dataset.loaded) return;
    det.dataset.loaded = '1';
    try {
      const i = await api('GET', `/api/conversations/${st.conversation}/changes/${x.id}`);
      if (i.piece) fillDiff(pre, 'Edit', { file_path: i.filePath, old_string: i.before, new_string: i.after }); else fillDiff(pre, 'Write', { file_path: i.filePath, content: i.after }, i.before);
    } catch (e) { pre.textContent = errorText(e); delete det.dataset.loaded; }
  });
  det.append(s, pre);
  return det;
}
function actionRow(x, kept) {
  const d = document.createElement('div'); d.className = 'change' + (x.restored ? ' restored' : '');
  const head = document.createElement('div'); head.className = 'change-head';
  head.append(Object.assign(document.createElement('span'), { className: 'machine', textContent: `[${targetText(x.machine)}]` }), document.createTextNode(` ${changeTime(x.time)}`));
  const chat = changeChatLabel(x); if (chat) head.append(document.createElement('br'), chat);
  d.append(head);
  const text = x.translate ? tvs(x.translate) : x.text;
  d.append(['Edit', 'Write', 'MultiEdit'].includes(x.tool) && x.filePath ? fileChange(x, text, kept) : paragraph(text, 'change-text'));
  if (x.restored) d.append(paragraph(t('↩ Restored on {t}', { t: changeTime(x.restored.time) }), 'change-undone'));
  else if (x.back) {
    const restoreButton = Object.assign(document.createElement('button'), { type: 'button', className: 'change-button change-restore', textContent: t('↩ Restore') });
    restoreButton.addEventListener('click', () => restore(x, restoreButton));
    d.append(restoreButton);
  }
  return d;
}
let loadSeq = 0; // the newest request for the panel: a later answer to an older one is dropped (#837)
// Another chat: its predecessor's rows (and their Restore buttons) go at once.
document.addEventListener('steward:chat-open', (e) => {
  const { id, prev } = /** @type {CustomEvent} */ (e).detail;
  if (id !== prev) { loadSeq++; $('change-content').replaceChildren(); }
});
export async function loadChanges() {
  const mine = ++loadSeq, id = st.conversation, el = $('change-content');
  if (!id) { el.replaceChildren(paragraph(t('Open a chat first.'))); return; }
  let r;
  try { r = await api('GET', `/api/conversations/${id}/changes`); } catch (x) { if (mine === loadSeq) el.replaceChildren(paragraph(errorText(x))); return; }
  if (mine !== loadSeq || id !== st.conversation) return;
  showChangeButton(r.count);
  const kept = new Map([...el.querySelectorAll('details[data-change]')].map((/** @type {HTMLElement} */ d) => [d.dataset.change, d]));
  const scroller = el.closest('#change-panel'), at = [el.scrollTop, scroller?.scrollTop];
  el.replaceChildren();
  if (!r.count) { el.append(paragraph(t('No changes in this chat or its subchats yet.'))); return; }
  el.append(paragraph(r.chats > 1 ? t('{n} write actions in this chat and {c} subchat(s), newest first.', { n: r.count, c: r.chats - 1 }) : t('{n} write actions in this chat, newest first.', { n: r.count })));
  if (r.logs.length) appendLogRows(el, r.logs);
  el.append(Object.assign(document.createElement('h3'), { textContent: t('Write actions: {n}', { n: r.actions.length }) }));
  for (const x of r.actions) el.append(actionRow(x, kept));
  el.scrollTop = at[0]; if (scroller) scroller.scrollTop = at[1];
}
async function restore(x, button) {
  const url = `/api/conversations/${st.conversation}/changes/${x.id}/restore`;
  button.disabled = true;
  try {
    const plan = await api('POST', url, { test: true });
    let question = plan.kind === 'verwijder'
      ? t('Delete {p}? Claude created this file.', { p: plan.filePath })
      : t('Restore {p} to its state before this {t}?', { p: plan.filePath, t: x.tool });
    if (plan.changed) question += '\n\n' + t('Note: the file has changed again since. Those later changes will be lost too.');
    if (plan.unsure) question += '\n\n' + t('Note: it is not known how often this text was replaced. Other places with the new text are changed back too.');
    question += '\n\n' + t('The current content is saved first; the restore is noted in the chat and in the change log.');
    if (!confirm(question)) { button.disabled = false; return; }
    await api('POST', url, { force: !!(plan.changed || plan.unsure) });
    await loadChanges();
  } catch (e) { showError(e); button.disabled = false; }
}
export function setChangePanel(open) {
  $('change-panel').classList.toggle('hidden', !open);
  if (open) { setTaskPanel(false); loadChanges(); }
}
$('change-button').addEventListener('click', () => setChangePanel(!changeOpen()));
$('change-closed').addEventListener('click', () => setChangePanel(false));
$('action-change').addEventListener('click', () => { setActions(false); if (!st.conversation) { alert(t('Open a chat first.')); return; } setChangePanel(true); });
