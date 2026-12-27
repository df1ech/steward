// Header ⋯ menu: export, print, report, sessions.
import { api, download } from './api.js';
import { language as uiLanguage, t, loc, shownTitle } from './language.js';
import { initHeadOverflow } from './head-overflow.js';
import { setComposer } from './chat-draft.js';
import { $, PANEL, act, errorText, ofMe, showError, size, st } from './chat-core.js';
import { showAttachments } from './chat-attachments.js';
import { branch, handoff } from './chat-actions.js';
import { openForkTree } from './fork-tree.js';
import { showPermission } from './chat-permission.js';
import { safeHtml } from './safe-html.js';

// Export and print.
export function doExport() {
  if (!st.conversation) return;
  download(`/api/conversations/${st.conversation}/export`).catch(showError);
}
export async function print() {
  if (!st.conversation) return;
  let x;
  try { x = await api('GET', `/api/conversations/${st.conversation}/export?kind=json`); } catch (e) { showError(e); return; }
  const el = $('print');
  safeHtml(el, x.text);
  document.body.classList.add('print');
  const ready = () => { document.body.classList.remove('print'); el.replaceChildren(); removeEventListener('afterprint', ready); };
  addEventListener('afterprint', ready);
  setTimeout(() => window.print(), 50);
}

// 🐞 Report this: collect state → new chat with attachment and "Report this: ".
// Steward never sends by itself: the user completes and sends. The server part (/api/report) masks secrets.
export async function reportThis() {
  setActions(false);
  const source = st.conversation;
  const waiting = st.permissions.find(ofMe);
  let r;
  try {
    r = await api('POST', '/api/report', { conversation: source || null, browser: {
      ua: navigator.userAgent, viewport: `${innerWidth}x${innerHeight}`, dpr: devicePixelRatio, language: `${navigator.language} / ${uiLanguage()}`,
      page: PANEL ? 'panel' : location.pathname, online: navigator.onLine,
      permissionIn: waiting ? (waiting.conversation === source ? 'this chat' : waiting.conversation) : '-',
    } });
  } catch (e) { showError(e); return; }
  if (waiting) { st.reportDelay = new Set(st.permissions.map((x) => x.id)); } // dialog briefly gone; comes back after sending
  await act.open(null);
  const bytes = new TextEncoder().encode(r.text);
  let bin = ''; for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
  st.attachments = [...st.attachments, { name: r.name, type: 'text/plain', size: bytes.length, data: btoa(bin), example: null }];
  showAttachments();
  setComposer(t('Report this: '));
  showPermission();
}
$('action-report').addEventListener('click', reportThis);
$('permission-report').addEventListener('click', reportThis);

// Terminal sessions.
export async function showSessions() {
  const el = $('sessions-content'); el.replaceChildren(Object.assign(document.createElement('p'), { className: 'sub', textContent: t('Loading...') }));
  $('sessions').classList.remove('hidden');
  let list;
  try { list = await api('GET', '/api/terminal-sessions'); } catch (e) { el.firstChild.textContent = errorText(e); return; }
  el.replaceChildren();
  if (!list.length) { el.append(Object.assign(document.createElement('p'), { className: 'sub', textContent: t('No Claude Code terminal sessions found.') })); return; }
  for (const s of list) {
    const r = document.createElement('div'); r.className = 'session';
    const head = document.createElement('div'); head.className = 'name'; head.textContent = shownTitle(s.title);
    const info = document.createElement('div'); info.className = 'sub';
    info.textContent = [new Date(s.changed).toLocaleString(loc(), { dateStyle: 'short', timeStyle: 'short' }), s.size ? size(s.size) : '', s.runs ? t('still running or just used') : ''].filter(Boolean).join(' · ');
    r.append(head, info);
    if (s.first && s.first !== s.title) r.append(Object.assign(document.createElement('div'), { className: 'sub first', textContent: s.first }));
    const b = document.createElement('button'); b.type = 'button'; b.className = 'choice';
    b.textContent = s.conversation ? t('Open the chat') : t('Open in Steward');
    b.disabled = s.runs && !s.conversation;
    if (b.disabled) b.title = t('Quit Claude Code in that terminal first; then it works (after 10 quiet minutes).');
    b.addEventListener('click', async () => {
      b.disabled = true; b.textContent = t('Working...');
      try { const x = await api('POST', `/api/terminal-sessions/${s.id}`, {}); $('sessions').classList.add('hidden'); $('sidebar').classList.remove('open'); await act.open(x.id); }
      catch (e) { showError(e); b.disabled = false; b.textContent = t('Open in Steward'); }
    });
    r.append(b); el.append(r);
  }
}
$('sessions-button').addEventListener('click', showSessions);

// ---------- actions for the whole conversation: ⋯ menu in the header ----------
export function setActions(open) {
  const was = !$('actions-list').classList.contains('hidden');
  if (!open && $('actions-list').contains(document.activeElement)) $('actions-button').focus(); // keep focus order sane
  $('actions-list').classList.toggle('hidden', !open);
  $('actions-button').setAttribute('aria-expanded', String(open));
  if (open !== was) { if (open) headOverflow?.setAll(true); headOverflow?.animate(open); if (!open) headOverflow?.setAll(false); }
}
const headOverflow = initHeadOverflow({ head: document.querySelector('header.head'), list: $('actions-list'), close: () => setActions(false) });
$('actions-button').addEventListener('click', (e) => {
  e.stopPropagation();
  $('menu-list').classList.add('hidden'); $('menu-button').setAttribute('aria-expanded', 'false'); // one menu at a time (#641)
  setActions($('actions-list').classList.contains('hidden'));
});
document.addEventListener('steward:menu-open', () => setActions(false));
document.addEventListener('click', (e) => { if (!/** @type {Element} */ (e.target).closest('#actions')) setActions(false); });
document.addEventListener('keydown', (e) => { // Escape closes the ⋯ menu and puts focus back on the button
  if (e.key !== 'Escape' || e.defaultPrevented || $('actions-list').classList.contains('hidden')) return;
  e.preventDefault(); setActions(false); $('actions-button').focus();
});
for (const [id, fn] of /** @type {[string, () => void][]} */ ([['action-fork', () => branch(null)], ['action-handoff', handoff], ['action-export', doExport], ['action-print', print], ['action-sessions', showSessions], ['action-fork-tree', openForkTree]])) {
  $(id).addEventListener('click', () => { setActions(false); if (!st.conversation && id !== 'action-sessions') { alert(t('Open a chat first.')); return; } fn(); });
}
// Side by side. From the ordinary chat: to /split with this conversation in panel 1; from a panel: this conversation on the whole screen.
$('action-split').dataset.t = PANEL ? '⤢ Only this chat (full screen)' : '⧉ Side by side (2 or 3 chats)';
$('action-split').textContent = t($('action-split').dataset.t);
$('action-split').addEventListener('click', () => {
  setActions(false);
  if (PANEL) { top.location.href = st.conversation ? `/#g=${st.conversation}` : '/'; return; }
  location.href = st.conversation ? `/split#g=${st.conversation}` : '/split';
});
