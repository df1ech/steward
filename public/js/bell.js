// the bell. One list of everything that waits for the user (When-full questions, permission requests), pushed by the
// server (SSE event 'pending'). A global bell stays in view on every page; the chat page also has a bell per chat.
import { api, notLoggedIn, ticketUrl, toLogin } from './api.js';
import { watchSilence } from './stream-watch.js';
import { loc, t, tv, shownTitle } from './language.js';
import { setBadgeCount } from './app-badge.js';
import { arming } from './arming.js';
import { parkWhenHidden } from './stream-park.js';
import { registerEscape } from './commands.js';

let items = [];
const listeners = new Set();
const views = new Set();
let panel = null, panelFilter = null;
let opener = null, drawn = null; // the button that opened the panel; what the panel shows now
const arm = arming(); // the list moves up when an item is handled: a second tap must not hit the next one (#334)

export const pendingFor = (id) => items.filter((x) => id && (x.conversation === id || x.parent === id));
export function onPending(fn) { listeners.add(fn); return () => listeners.delete(fn); }
// Other events of the same stream that pages may follow (work plan state, sidebar changes); no extra connection.
const streamListeners = new Set();
export function onStreamEvent(fn) { streamListeners.add(fn); return () => streamListeners.delete(fn); }
export const pendingNow = () => items;

export function bellFeed(list) {
  items = Array.isArray(list) ? list : [];
  setBadgeCount('pending', items.length); // #88 app badge and title count
  for (const fn of listeners) { try { fn(items); } catch { /* a view must not stop the others */ } }
  for (const f of views) f();
  // An update that changes nothing (every reconnect fetches the list again) leaves the panel and its focus alone (#867).
  // Buttons that are off after an answer come back with a redraw.
  if (panel && !panel.classList.contains('hidden') && (JSON.stringify(shownItems()) !== drawn || [...panel.querySelectorAll('button')].some((b) => b.disabled))) redraw();
}
export async function bellLoad() { try { bellFeed((await api('GET', '/api/pending')).items); } catch { /* not logged in or server restarting */ } }

// Pages without their own event stream open one for the bell only (the chat page passes the event on via bellFeed).
// A fresh one-time ticket per connection (see ticketUrl), so a broken stream is reopened here instead of by the browser.
const BELL_RETRY_MS = 5000;
const BELL_RETRY_MAX_MS = 60_000;
function ownStream() {
  let es = null, opening = false, wait = BELL_RETRY_MS;
  const open = async () => {
    if (es || opening || park.parked()) return;
    opening = true;
    let url;
    try { url = await ticketUrl('/api/stream'); wait = BELL_RETRY_MS; } catch (e) {
      if (notLoggedIn(e)) { toLogin(); return; } // #609
      setTimeout(open, wait); wait = Math.min(wait * 2, BELL_RETRY_MAX_MS); return;
    } finally { opening = false; }
    if (es || park.parked()) return; // hidden while the ticket was fetched
    const source = new EventSource(url);
    es = source;
    source.addEventListener('pending', (ev) => { try { bellFeed(JSON.parse(ev.data).items); } catch { /* ignore */ } });
    for (const name of ['workplan', 'workplan-item', 'conversations']) source.addEventListener(name, () => tell(name));
    // After a pause the followers look again: what happened meanwhile is not replayed here.
    source.addEventListener('hello', () => { bellLoad(); if (again) tell('conversations'); again = true; });
    source.addEventListener('reload', bellLoad);
    source.addEventListener('logged-out', toLogin);
    const lost = () => { source.close(); es = null; setTimeout(open, BELL_RETRY_MS); };
    source.onerror = lost;
    watchSilence(source, ['pending', 'workplan', 'workplan-item', 'conversations', 'reload'], lost);
  };
  let again = false;
  const tell = (name) => { for (const fn of streamListeners) { try { fn(name); } catch { /* a view must not stop the others */ } } };
  const park = parkWhenHidden({ close: () => { es?.close(); es = null; }, resume: open, poll: bellLoad });
  open();
}

const place = (item) => (item.plan ? t('📋 {plan} · item {n}', { plan: item.plan, n: item.point }) : shownTitle(item.title));
export const label = (item) => {
  const what = item.kind === 'full'
    ? t('The context is full ({n} tokens)', { n: Math.round(item.context || 0).toLocaleString(loc()) })
    : item.planReady ? t('Plan ready: waiting for your approval') : t('Permission: {a}', { a: tv(item.text) });
  return `${place(item)} — ${what}`;
};

const ACTIONS = {
  handoff: ['🤝 Make handoff', 'Summary for a fresh chat'],
  compact: ['🗜 Compact', 'Summarise the chat and continue'],
  further: ['➡ Continue this time', 'Do nothing and just continue'],
  postpone: ['⏱ Postpone +60k', 'Ask again only once the context has grown by 60,000 tokens'],
  ignore: ['🚫 Ignore', 'Stop asking this question in this chat'],
  allow: ['✅ Allow', 'Allow this action once'],
  deny: ['⛔ Deny', 'Deny this action'],
};
async function run(item, action, button, line) {
  if (action === 'ignore' && !confirm(t('Sure? Steward will then stop asking this in this chat. You can undo this via When full.'))) return;
  const all = [...line.querySelectorAll('button')];
  for (const b of all) b.disabled = true;
  const label = button.textContent;
  if (action === 'handoff') button.textContent = t('🤝 Writing handoff…');
  try {
    const r = await api('POST', '/api/pending/act', { conversation: item.conversation, action, id: item.id });
    if (!r.ok) throw new Error(r.error ? t(r.error) : t('did not work'));
    if (action === 'handoff' && r.handoff?.id) {
      try { sessionStorage.setItem(`steward-handoff-${r.handoff.id}`, r.handoff.text || ''); } catch { /* no storage */ }
      location.href = `/#g=${r.handoff.id}`; if (location.pathname === '/') location.reload();
      return;
    }
    // The item disappears when the server confirms it is handled (event 'pending'); until then it stays, greyed out.
  } catch (e) {
    button.textContent = label;
    for (const b of all) b.disabled = false;
    const small = document.createElement('small'); small.className = 'bell-error'; small.textContent = e.message; line.append(small);
  }
}
// What the question is about (#313): the action itself, as the server sent it, and Claude's own words apart from it.
// No scroll box of its own: whoever reaches the buttons has had the whole action on screen.
function actionView(item) {
  const parts = [];
  if (item.detail) {
    const pre = document.createElement('pre'); pre.className = 'bell-detail'; pre.textContent = item.whole ? item.detail : `${item.detail}…`;
    parts.push(pre);
  }
  if (item.says) { const p = document.createElement('p'); p.className = 'bell-says'; p.textContent = t('Claude says: {d}', { d: item.says }); parts.push(p); }
  if (item.whole === false) { const p = document.createElement('p'); p.className = 'bell-cut'; p.textContent = t('Not shown in full here: open the chat to allow this.'); parts.push(p); }
  return parts;
}
function itemButtons(item, line) {
  return (item.actions || []).map((a) => {
    const [name, title] = ACTIONS[a] || [a, ''];
    const b = document.createElement('button'); b.type = 'button'; b.dataset.act = a; b.textContent = t(name); b.title = t(title);
    arm.watch(b);
    // Like in the permission dialog only a real mouse click or touch allows an action; the rest also takes the keyboard.
    b.addEventListener('click', (e) => { if (e.isTrusted && arm.ok(e, { keyboard: a !== 'allow' })) run(item, a, b, line); });
    return b;
  });
}
const shownItems = () => items.filter(panelFilter || (() => true));
// A redraw puts the focus back on the same button of the same item, else on the panel itself.
function redraw() {
  const at = panel.contains?.(document.activeElement) ? document.activeElement : null;
  const key = at?.closest('.bell-item')?.getAttribute('data-key'), act = at?.getAttribute('data-act');
  drawPanel();
  if (!at) return;
  const line = [...panel.querySelectorAll('.bell-item')].find((x) => x.getAttribute('data-key') === key);
  const same = line?.querySelector(act ? `[data-act="${act}"]` : '.bell-link');
  (same && !same.disabled ? same : panel).focus({ preventScroll: true });
}
function drawPanel() {
  const shown = shownItems();
  drawn = JSON.stringify(shown);
  const buttons = [];
  // Any change in what is listed moves the buttons, so all of them wait again.
  const settle = () => arm.show(JSON.stringify(shown.map((x) => [x.key, label(x), x.detail])), buttons);
  panel.replaceChildren();
  const head = document.createElement('div'); head.className = 'bell-head';
  const h = document.createElement('b'); h.textContent = t('Waiting for you');
  const x = document.createElement('button'); x.type = 'button'; x.className = 'bell-close'; x.textContent = '✕'; x.setAttribute('aria-label', t('Close'));
  x.addEventListener('click', () => closePanel());
  head.append(h, x); panel.append(head);
  if (!shown.length) { const e = document.createElement('p'); e.className = 'bell-none'; e.textContent = t('Nothing is waiting for you.'); panel.append(e); settle(); return; }
  for (const item of shown) {
    const line = document.createElement('div'); line.className = `bell-item ${item.kind}`; line.dataset.key = String(item.key);
    const text = document.createElement('div'); text.className = 'bell-text'; text.textContent = label(item);
    const link = document.createElement('a'); link.href = `/#g=${item.conversation}`; link.className = 'bell-link'; link.textContent = t('Open sub-chat →');
    if (!item.plan) link.textContent = t('Open chat →');
    link.addEventListener('click', () => { closePanel(); });
    const row = document.createElement('div'); row.className = 'bell-buttons';
    const own = itemButtons(item, line);
    buttons.push(...own); row.append(...own);
    line.append(text, ...actionView(item), link, row); panel.append(line);
  }
  settle();
}
function closePanel() {
  const held = !!panel?.contains?.(document.activeElement);
  panel?.classList.add('hidden'); arm.show(null, []);
  if (held && opener?.isConnected) opener.focus({ preventScroll: true });
}
function openPanel(filter, button) {
  if (!panel) {
    panel = document.createElement('div'); panel.id = 'bell-panel'; panel.className = 'bell-panel hidden'; panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', t('Waiting for you')); panel.tabIndex = -1;
    document.body.append(panel);
    document.addEventListener('click', (e) => { if (!/** @type {Element} */ (e.target).closest('#bell-panel, .bell-button')) closePanel(); });
    // A layer like every popup: Escape closes the bell and nothing else, so the page does not go back (#716).
    registerEscape('popup', () => !panel.classList.contains('hidden'), closePanel);
  }
  const same = panelFilter === filter;
  panelFilter = filter;
  opener = button;
  if (same && !panel.classList.contains('hidden')) return closePanel();
  drawPanel(); panel.classList.remove('hidden'); panel.focus?.({ preventScroll: true });
}

function bellButton(className, filter) {
  const b = document.createElement('button'); b.type = 'button'; b.className = `bell-button ${className}`;
  const n = document.createElement('span'); n.className = 'bell-count';
  b.append('🔔', n);
  const draw = () => {
    const c = items.filter(filter).length;
    n.textContent = c ? String(c) : '';
    b.classList.toggle('some', c > 0);
    b.title = c ? t('{n} waiting for you', { n: c }) : t('Nothing is waiting for you.');
    b.setAttribute('aria-label', b.title);
    if (className === 'chat') b.classList.toggle('hidden', !c);
  };
  views.add(draw); draw();
  b.addEventListener('click', (e) => { e.stopPropagation(); openPanel(filter, b); });
  return b;
}

globalThis.addEventListener?.('steward:translated', () => { for (const draw of views) draw(); });

// Global bell: fixed at the right edge of every page, also when scrolling.
let started = false;
export function startBell({ stream = true } = {}) {
  if (started || (window.parent !== window && new URLSearchParams(location.search).get('panel'))) return; // not in a /split panel: /split has its own bell
  started = true;
  const global = bellButton('global', () => true);
  // Next to ☰ on pages with a header bar; the chat page has its own bell per chat and keeps this one floating (#642).
  const menu = document.body.classList?.contains('chat') ? null : document.querySelector?.('.page-nav .menu, .split-head .menu, .tkop .menu');
  if (menu) { global.classList.add('docked'); menu.before(global); } else document.body.append(global);
  bellLoad();
  if (stream) ownStream();
}
// Bell per chat (chat page): only the items of this chat or of its work plan sub-chats. getId() gives the open chat.
export function bindChatBell(host, getId) {
  const button = bellButton('chat hidden', (x) => getId() && (x.conversation === getId() || x.parent === getId()));
  host.replaceChildren(button);
  return () => { for (const f of views) f(); };
}
