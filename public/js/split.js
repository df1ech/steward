// Split screen: 1, 2 or 3 chats side by side (▯). Every panel is the ordinary chat page
// (/?paneel=N) with its own conversation, live stream, permission dialog and queue. Which conversations are in which panels
// is remembered by this page (localStorage); the panels report their conversation with postMessage.
import { api, notLoggedIn } from './api.js';
import { t, translatePage, applySiteLanguage } from './language.js';
import { linkMenu } from './menu.js';
import { remember } from './back.js';
import { $ } from './util.js';

const KEY = 'steward-split';
const st = { count: 2, conversations: [null, null, null], active: 0 };
try { Object.assign(st, JSON.parse(localStorage.getItem(KEY)) || {}); } catch { /* default */ }
st.count = [1, 2, 3].includes(st.count) ? st.count : 2;
const keep = () => { try { localStorage.setItem(KEY, JSON.stringify({ count: st.count, conversations: st.conversations })); } catch { /* no storage */ } };
const valid = (id) => (/^[0-9a-f-]{36}$/.test(id || '') ? id : null);

// /split#g=<id> (from the chat): that conversation in panel 1, unless it is already in a panel.
const passed = valid(location.hash.match(/g=([\w-]+)/)?.[1]);
// on the phone (≤800px) no side by side: an old bookmark or link falls back to one chat
// (the given conversation, otherwise that of the first panel).
if (matchMedia('(max-width: 800px)').matches) {
  const g = passed || st.conversations.slice(0, st.count).find(valid);
  location.replace(g ? `/#g=${g}` : '/');
  throw new Error('side by side not on the phone');
}
if (passed && !st.conversations.slice(0, st.count).includes(passed)) st.conversations[0] = passed;
// watching along: the chat sends the active subchat along via localStorage; it goes into panel 2 (main conversation in panel 1).
try {
  const mk = JSON.parse(localStorage.getItem('steward-watch') || 'null');
  localStorage.removeItem('steward-watch');
  if (mk && Date.now() - mk.time < 30000 && valid(mk.sub) && valid(mk.main)) { st.count = Math.max(st.count, 2); st.conversations[0] = mk.main; st.conversations[1] = mk.sub; }
} catch { /* no watch request */ }
history.replaceState(null, '', '/split');
keep();

const panels = [];
// every panel knows which conversations are in the panels (for the permission requests; see vanMij in chat.js).
function reportPanels() {
  const visible = st.conversations.slice(0, st.count).filter(valid);
  for (const f of panels) f?.contentWindow?.postMessage({ kind: 'steward-panels', conversations: visible }, location.origin);
}
function char() {
  const main = $('panels');
  main.dataset.count = String(st.count);
  for (let i = 0; i < 3; i++) {
    if (i < st.count && !panels[i]) {
      const f = document.createElement('iframe');
      f.className = 'panel-frame'; f.title = t('Pane {n}', { n: i + 1 });
      const g = valid(st.conversations[i]);
      f.src = `/?panel=${i + 1}${g ? `#g=${g}` : ''}`;
      f.addEventListener('load', () => f.contentWindow?.addEventListener('focus', () => { st.active = i; }));
      main.append(f); panels[i] = f;
    } else if (i >= st.count && panels[i]) { panels[i].remove(); panels[i] = null; }
  }
  for (const b of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('[data-count]'))) b.classList.toggle('full', Number(b.dataset.count) === st.count);
  reportPanels();
}

function focusPanel(i) {
  const f = panels[i];
  if (!f) return;
  st.active = i;
  f.contentWindow?.focus();
  f.contentWindow?.document.getElementById('text')?.focus();
}

// split window activated → the active panel gets the focus (unless it is already in a panel).
addEventListener('focus', () => setTimeout(() => {
  if (matchMedia('(pointer: coarse)').matches || document.activeElement?.tagName === 'IFRAME') return;
  focusPanel(st.active ?? 0);
}, 0));

addEventListener('message', (e) => {
  if (e.origin !== location.origin || !e.data || typeof e.data !== 'object') return;
  const i = panels.findIndex((f) => f && f.contentWindow === e.source);
  if (i < 0) return;
  if (e.data.kind === 'steward-panel') { st.conversations[i] = valid(e.data.conversation); keep(); reportPanels(); }
  else if (e.data.kind === 'steward-watch' && valid(e.data.conversation)) { // a next subchat: show in the other panel
    const target = i === 0 ? 1 : 0;
    if (st.conversations[target] === e.data.conversation) return;
    st.count = Math.max(st.count, 2); st.conversations[target] = e.data.conversation; keep();
    panels[target]?.remove(); panels[target] = null; char();
  } else if (e.data.kind === 'steward-focus') focusPanel(Number(e.data.panel) - 1);
});

for (const b of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('[data-count]'))) {
  b.addEventListener('click', () => { st.count = Number(b.dataset.count); keep(); char(); });
}
// Side by side off: to the ordinary chat with the conversation of the active panel (button at the top and Chat in the menu).
// The ordinary chat then becomes the starting point again; the panels are remembered for next time.
function off(e) {
  e?.preventDefault();
  const g = valid(st.conversations[st.active]) || st.conversations.find(valid);
  location.href = g ? `/#g=${g}` : '/';
}
$('to-chat').addEventListener('click', off);
document.querySelector('#menu-list a[href="/"]')?.addEventListener('click', off);
document.addEventListener('steward-split-off', () => off()); // switch 'Naast elkaar' in the menu (menu.js)
document.addEventListener('keydown', (e) => {
  if (e.altKey && !e.ctrlKey && !e.metaKey && /^[1-3]$/.test(e.key)) { e.preventDefault(); focusPanel(Number(e.key) - 1); }
  // typing while the focus is in the split window itself → character to the input field of the active panel.
  if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing || e.key.length !== 1) return;
  if (document.activeElement?.matches?.('input, textarea, select')) return;
  if (e.key === ' ' && document.activeElement?.matches?.('button, a')) return;
  const f = panels[st.active ?? 0], v = f?.contentWindow?.document.getElementById('text');
  if (!v) return;
  e.preventDefault(); focusPanel(st.active ?? 0);
  v.setRangeText(e.key, v.selectionStart, v.selectionEnd, 'end'); v.dispatchEvent(new Event('input', { bubbles: true }));
});

translatePage();
remember();
linkMenu();
// First check whether this window is unlocked (otherwise api() asks for the passkey for the whole window); then the panels.
api('GET', '/api/me')
  .then(() => api('GET', '/api/settings').then((i) => { if (applySiteLanguage(i)) translatePage(); }).catch(() => {}))
  .then(char)
  .catch((e) => {
    if (notLoggedIn(e)) { location.href = '/login'; return; }
    // Not an empty page without a word (#607).
    document.body.append(Object.assign(document.createElement('p'), { className: 'notification error', textContent: t('Could not be loaded: {f}', { f: e.message }) }));
  });
