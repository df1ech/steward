// Sidebar width, fixed rules, window list, help.
import { t } from './language.js';
import { $, PANEL, st } from './chat-core.js';
import { setActions } from './chat-head.js';
import { list } from './commands.js';

// Drag the sidebar wider/narrower; the width applies to all windows and panels (localStorage).
const SIDEBAR_WIDTH_KEY = 'steward-zijbalk-breedte';
const SIDEBAR_MIN_PX = 170;
const SIDEBAR_MAX_PX = 520;
const setSidebarWidth = (px) => { if (px > 0) document.documentElement.style.setProperty('--sidebar-width', `${Math.round(Math.min(SIDEBAR_MAX_PX, Math.max(SIDEBAR_MIN_PX, px)))}px`); };
const storedSidebarWidth = () => { try { return +localStorage.getItem(SIDEBAR_WIDTH_KEY); } catch { return 0; } };
const storeSidebarWidth = (px) => { try { if (px === null) localStorage.removeItem(SIDEBAR_WIDTH_KEY); else localStorage.setItem(SIDEBAR_WIDTH_KEY, String(px)); } catch { /* no storage */ } };
setSidebarWidth(storedSidebarWidth());
addEventListener('storage', (e) => { if (e.key === SIDEBAR_WIDTH_KEY) setSidebarWidth(+e.newValue); });
$('sidebar-handle')?.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  const handle = /** @type {HTMLElement} */ (e.currentTarget); const left = $('sidebar').getBoundingClientRect().left;
  handle.setPointerCapture(e.pointerId); handle.classList.add('drags'); document.body.classList.add('drags-sidebar');
  const move = (x) => setSidebarWidth(x.clientX - left);
  const release = () => {
    handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', release); handle.removeEventListener('pointercancel', release);
    handle.classList.remove('drags'); document.body.classList.remove('drags-sidebar');
    storeSidebarWidth(Math.round($('sidebar').getBoundingClientRect().width));
  };
  handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', release); handle.addEventListener('pointercancel', release);
});
$('sidebar-handle')?.addEventListener('dblclick', () => { storeSidebarWidth(null); document.documentElement.style.removeProperty('--sidebar-width'); });
$('sidebar-open').addEventListener('click', () => $('sidebar').classList.add('open'));
$('sidebar-closed').addEventListener('click', () => $('sidebar').classList.remove('open'));
// A tap outside the slid-out sidebar (phone, panel) only closes it; the tap does not reach what is behind it.
document.addEventListener('click', (e) => {
  const s = $('sidebar');
  if (!s.classList.contains('open') || s.contains(/** @type {Node} */ (e.target)) || /** @type {Element} */ (e.target).closest?.('#sidebar-open')) return;
  if (getComputedStyle(s).position !== 'fixed') return; // desktop: the sidebar is always visible, nothing to close
  e.preventDefault(); e.stopPropagation(); s.classList.remove('open');
}, true);
// The back button never leaves the chat (on a phone that closed the app and the window lock asked for the passkey again).
// A guard entry on top of the history; back closes the sidebar or an open menu/window and stays here.
if (!PANEL) {
  const current = () => `/${location.search}${st.conversation ? `#g=${st.conversation}` : location.hash}`;
  history.replaceState({ stewardBase: true }, '', location.href);
  history.pushState({ stewardGuard: true }, '', location.href);
  addEventListener('popstate', (e) => {
    // Following a link to another chat (/#g=…) fires popstate too, without a state: that is not the back button, and
    // putting the old address back would undo it before the hashchange listener sees it (#708).
    // The new entry is marked, so that back from it counts as back button again (open() keeps the mark).
    if (!e.state) { history.replaceState({ stewardGuard: true }, '', location.href); return; }
    if ($('sidebar').classList.contains('open')) $('sidebar').classList.remove('open');
    else if (!$('actions-list').classList.contains('hidden')) setActions(false);
    else document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    history.pushState({ stewardGuard: true }, '', current());
  });
}

// Fixed rules apply in all conversations; label in the header, management on the settings page.
export function showFixedRules(list) {
  const r = Array.isArray(list) ? list : [];
  $('fixed-rules').classList.toggle('hidden', !r.length);
  $('fixed-rules').textContent = r.length ? t('fixed: {m}', { m: r.join(', ') }) : '';
  $('fixed-rules').title = (r.length ? $('fixed-rules').textContent + ' — ' : '') + t('Fixed rules: allowed in all chats. Click to manage them.');
}
$('fixed-rules').addEventListener('click', () => { location.href = '/settings#fixed-rules'; });

// Dialogs and panels: close with ✕, a click next to it or Escape (Escape: see chat-keys.js).
const WINDOWS = ['viewer', 'context-card', 'help', 'rewind', 'sessions', 'full-question', 'access'];
// A window that is busy (data-busy: the work plan is being started) stays until that is done (#597).
// The window hears that it closed and undoes what it did to the page (the start popup makes it inert, #663).
export const closeWindow = (id) => {
  if ($(id).dataset.busy) return;
  $(id).classList.add('hidden');
  $(id).dispatchEvent(new CustomEvent('steward:window-closed'));
};
for (const id of WINDOWS) {
  $(id).querySelector('.close').addEventListener('click', () => closeWindow(id));
  $(id).addEventListener('click', (e) => { if (e.target === $(id)) closeWindow(id); });
}
export const openWindow = () => WINDOWS.find((id) => !$(id).classList.contains('hidden'));

// Keyboard shortcuts overview (the shortcuts themselves: chat-keys.js).
// The registered shortcuts (commands.js, in the order they were registered) sit between the fixed ones.
const SHORTCUTS_FIRST = [
  ['Enter', 'Send (Shift+Enter = new line)'], ['Ctrl+C', 'Interrupt the running task'],
  ['Ctrl+O', 'Switch view (compact, normal, detailed)'],
];
const SHORTCUTS_LAST = [
  ['Alt+1 / 2 / 3', 'Side by side: go to pane 1, 2 or 3'], ['/', 'Commands and skills (at the start of a message)'],
  ['Ctrl+/', 'This overview'], ['Escape', 'Close the window or menu (never answers a permission request)'],
];
const shortcuts = () => [
  ...SHORTCUTS_FIRST,
  ...list('chat').filter((c) => c.keys.length && c.help !== false).map((c) => [c.help?.keys || c.keys[0], c.help?.title || c.title]),
  ...SHORTCUTS_LAST,
];
export function showHelp() {
  const table = $('help-list'); table.replaceChildren();
  for (const [key, what] of shortcuts()) {
    const row = document.createElement('tr');
    const keys = document.createElement('td'); const kbd = document.createElement('kbd'); kbd.textContent = key; keys.append(kbd);
    const text = document.createElement('td'); text.textContent = t(what);
    row.append(keys, text); table.append(row);
  }
  $('help').classList.remove('hidden');
}
$('help-button').addEventListener('click', showHelp);
