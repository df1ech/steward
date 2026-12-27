// Presence, focus and keyboard shortcuts.
import './presence.js'; // presence (visible + real input + the chat shown, #85)
import { $, $field, PANEL, st, touch } from './chat-core.js';
import { setComposer } from './chat-draft.js';
import { branch } from './chat-actions.js';
import { doExport } from './chat-head.js';
import { setLog } from './chat-status.js';
import { nextView, setTaskPanel } from './chat-tasks.js';
import { changeOpen, setChangePanel } from './chat-changes.js';
import { closeWindow, openWindow, showHelp } from './chat-layout.js';
import { loadList } from './chat-list.js';
import { open } from './chat-open.js';
import { contextCard } from './chat-context.js';
import { register, registerEscape } from './commands.js';
import { bigOpen } from './composer-big.js';

// Input field active on return.
// Window clicked or switched to → be able to type right away. Not on touch screens (the keyboard would pop up),
// not if a dialog (permission, viewer …) is open, you were in another input field or have text selected.
function focusInput() {
  if (touch || document.hidden) return;
  if (document.querySelector('.window:not(.hidden)')) return;
  const a = document.activeElement;
  if (a && a !== document.body && a !== $('text') && a.matches?.('input, textarea, select, [contenteditable]')) return;
  if (getSelection?.()?.toString()) return;
  $('text').focus({ preventScroll: true });
}
addEventListener('focus', () => setTimeout(focusInput, 0));
document.addEventListener('visibilitychange', () => { if (!document.hidden) setTimeout(focusInput, 0); });
// If you start typing while the focus is not in an input field (after a click in the chat, on a button, …),
// the focus goes to the input field and the character ends up there. Not with an open dialog or shortcuts (Ctrl/Alt/Meta).
const editable = (el) => el?.matches?.('input, textarea, select, [contenteditable], [contenteditable] *');
document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1) return;
  const a = document.activeElement;
  if (a === $('text') || editable(a) || document.querySelector('.window:not(.hidden):not(#permission)')) return; // The permission dialog does not block typing
  if (e.key === ' ' && a?.matches?.('button, a, summary, [role="button"], [tabindex]')) return; // space operates the button
  $('text').focus({ preventScroll: true }); // no preventDefault: the character goes into the input field
});
// The Alt shortcuts, as registered commands (commands.js matches the keys; the shortcut overview lists them).
const CHAT = ['chat'];
const alt = (id, title, keys, run, extra = {}) => register({ id: `chat.${id}`, title, group: 'Chat', keys, pages: CHAT, run, ...extra });
alt('new', 'New chat', 'Alt+N', () => { open(null); $('text').focus(); });
alt('previous', 'Previous chat', 'Alt+ArrowUp', () => besideConversation(-1), { help: { keys: 'Alt+↑ / Alt+↓', title: 'Previous / next chat' } });
alt('next', 'Next chat', 'Alt+ArrowDown', () => besideConversation(1), { help: false });
alt('tasks', 'Tasks panel', 'Alt+T', () => setTaskPanel($('task-panel').classList.contains('hidden')));
alt('context', 'Context card', 'Alt+X', contextCard);
alt('log', 'Open or close the log', 'Alt+L', () => setLog($('log').classList.contains('collapsed')));
alt('plan', 'Plan first on or off', 'Alt+P', () => { $field('level').value = st.level === 'plan' ? 'ask' : 'plan'; $('level').dispatchEvent(new Event('change')); });
alt('aside', 'Side question (/aside)', 'Alt+B', () => setComposer('/aside ', { before: true }));
alt('archive', 'Show the archive', 'Alt+A', () => { st.archive = !st.archive; loadList(); $('sidebar').classList.add('open'); });
alt('fork', 'Fork chat (/fork)', 'Alt+F', () => branch(null));
alt('export', 'Export chat as Markdown (/export)', 'Alt+E', doExport);
function besideConversation(step) {
  const r = [.../** @type {NodeListOf<HTMLElement>} */ ($('conversations').querySelectorAll('.conversation'))];
  if (!r.length) return;
  const i = r.findIndex((x) => x.dataset.id === st.conversation);
  const target = r[Math.max(0, Math.min(r.length - 1, i < 0 ? 0 : i + step))];
  if (target) open(target.dataset.id);
}
// Windows, the command list and side panels lie above the large editor: Escape closes them before the editor (#715).
registerEscape('popup', () => bigOpen() && !$('slash').classList.contains('hidden'), () => $('slash').classList.add('hidden'));
registerEscape('windows', () => bigOpen() && !!openWindow(), () => closeWindow(openWindow()));
registerEscape('windows', () => bigOpen() && (!$('task-panel').classList.contains('hidden') || changeOpen()), () => { if (!$('task-panel').classList.contains('hidden')) setTaskPanel(false); if (changeOpen()) setChangePanel(false); });
registerEscape('windows', () => bigOpen() && !$('outline').classList.contains('hidden'), () => $('outline-close').click());
document.addEventListener('keydown', (e) => {
  // In a panel Alt+1/2/3 jumps to the first, second or third panel.
  if (PANEL && e.altKey && !e.ctrlKey && !e.metaKey && /^[1-3]$/.test(e.key)) { e.preventDefault(); parent.postMessage({ kind: 'steward-focus', panel: e.key }, location.origin); return; }
  const key = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && !e.altKey && key === 'o') { e.preventDefault(); nextView(); return; }
  if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key === '/') { e.preventDefault(); showHelp(); return; }
  if (e.key === 'Escape') {
    if (e.defaultPrevented) return; // a layer of commands.js already closed
    const v = openWindow();
    if (v) { e.preventDefault(); e.stopImmediatePropagation(); closeWindow(v); return; }
    if (!$('slash').classList.contains('hidden')) { e.stopImmediatePropagation(); $('slash').classList.add('hidden'); return; }
    if (!$('task-panel').classList.contains('hidden')) { e.stopImmediatePropagation(); setTaskPanel(false); }
    if (changeOpen()) { e.stopImmediatePropagation(); setChangePanel(false); }
  }
}, true);
