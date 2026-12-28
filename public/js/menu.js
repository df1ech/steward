// Hamburger menu at the top right of every page: Chat, Terminal, Status, Settings (and language), Log out.
import { api, notLoggedIn } from './api.js';
import { isAdmin, me } from './me.js';
import { MENU_PAGES } from './pages.js';
import { aimHelpLink } from './help-links.js';
import { t, loc } from './language.js';
import { startBell } from './bell.js';
import { site } from './site.js';
import { LOCAL } from './shared-values.js';
import { $ } from './util.js';
import { addMenuButtons, MENU_END } from './issue.js';
import { addCodeReviewItem } from './code-review-menu.js';

// ---------- local test model on the local_llm target — dot + Start/Stop (selection list + ⇄ Switch) ----------
// One shared state per page; the status is only requested every 10 s as long as someone is watching
// (menu open or a chat on the local model). The user presses the button: no permission dialog.
// choice = key from the selection list (null = follow the server's stored choice, state.chosen).
const lk = { state: null, busy: '', error: '', choice: null, viewers: new Set(), timer: null, views: new Set() };
export const LK_TEXT = { off: 'off', loading: 'loading…', stopping: 'stopping…', running: 'runs', error: 'error', unreachable: '{h} unreachable' };
const LK_COLOR = { off: 'grey', loading: 'yellow', stopping: 'yellow', running: 'green', error: 'red', unreachable: 'red' };
function lkState() {
  if (lk.busy) return lk.busy === 'stop' ? 'stopping' : 'loading';
  const s = lk.state;
  if (!s) return 'off';
  if (s.busy) return s.busy === 'stopping' ? 'stopping' : 'loading';
  return LK_TEXT[s.state] ? s.state : 'error';
}
// label of a model key/alias from the server's registry.
export function localLabel(key, s = lk.state) {
  return (s?.models || []).find((m) => m.key === key)?.label || key || '';
}
const lkChoice = () => lk.state?.busyModel || lk.choice || lk.state?.chosen || '';
function lkDraw() { for (const f of lk.views) f(); }
async function lkQuestion() {
  if (!(await isAdmin())) return;
  try { lk.state = await api('GET', '/api/local'); } catch (e) { lk.state = { state: 'error', error: e.message }; }
  lkDraw();
}
// Watching on/off per reason ('menu', 'chat'); empty = stop asking.
export function followLocal(reason, on) {
  const was = lk.viewers.size;
  if (on) lk.viewers.add(reason); else lk.viewers.delete(reason);
  // menu open = every 5 s (detail block), only a Qwen chat = every 10 s.
  const ms = lk.viewers.has('menu') || lk.viewers.has('overlay') ? 5000 : 10000; // overlay too
  if (lk.timer && (!lk.viewers.size || lk.ms !== ms)) { clearInterval(lk.timer); lk.timer = null; }
  if (lk.viewers.size && !lk.timer) { lk.timer = setInterval(() => { if (!document.hidden) lkQuestion(); }, ms); lk.ms = ms; } // not from a hidden tab (#857)
  if (on && (!was || !lk.state)) lkQuestion();
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && lk.viewers.size) lkQuestion(); });
globalThis.addEventListener?.('steward:translated', () => lkDraw());
// what = 'start' | 'stop' | 'switch' (the route names); start and switch send the chosen model along (server validates against the registry).
export async function localAction(what) {
  if (lk.busy) return;
  const model = lkChoice();
  lk.busy = what; lk.error = ''; lkDraw();
  try {
    const r = await api('POST', `/api/local/${what}`, what === 'stop' || !model ? {} : { model });
    lk.choice = null; // from now on follow the stored choice again
    if (!r.ok) lk.error = r.notification || t('did not work');
  } catch (e) { lk.error = e.message; }
  lk.busy = '';
  await lkQuestion();
}
// detail lines (model, load, system of the target, sleep) from /api/lokaal; empty if the model is not running.
const kb = (n) => (n >= 1024 ? `${Math.round(n / 1024)}k` : String(n));
const gb = (mib) => (mib / 1024).toLocaleString(loc(), { maximumFractionDigits: 1 });
const duration = (s) => (s >= 3600 ? `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m` : `${Math.max(1, Math.round(s / 60))}m`);
export function localDetail(s) {
  if (s?.state !== 'running') return [];
  const r = [], m = s.model || {};
  r.push([localLabel(s.active, s) || m.name || t('Local model'), m.quant, m.ctx ? t('ctx {n}', { n: kb(m.ctx) }) : '', s.uptime ? t('running {d}', { d: duration(s.uptime) }) : ''].filter(Boolean).join(' · '));
  const busy = m.slots?.busy || m.requests || 0;
  r.push([busy ? t('● busy ({b}/{n} slots)', { b: busy, n: m.slots?.total ?? '?' }) : t('○ idle'),
    m.tokPerSec ? t('avg {n} tok/s', { n: Math.round(m.tokPerSec) }) : ''].filter(Boolean).join(' · '));
  const g = s.gpu || {};
  r.push([g.load != null ? t('GPU {p}%', { p: g.load }) : '', g.temp != null ? `${Math.round(g.temp)} °C` : '', g.watt != null ? `${Math.round(g.watt)} W` : '',
    s.vram ? t('VRAM {g} / {t} GB', { g: gb(s.vram.used), t: gb(s.vram.total) }) : ''].filter(Boolean).join(' · '));
  const c = s.cpu || {};
  r.push([c.load?.[0] != null ? t('CPU load {l} ({n} cores)', { l: c.load.map((x) => x ?? '?').join(' / '), n: c.cores ?? '?' }) : '',
    s.ram ? t('RAM {g} / {t} GB', { g: gb(s.ram.used), t: gb(s.ram.total) }) : ''].filter(Boolean).join(' · '));
  if (s.sleepBlocked != null) r.push(t(s.sleepBlocked ? '🌙 sleep blocked ✓' : '⚠ sleep not blocked (model started outside the start script?)'));
  return r.filter(Boolean);
}
// Builds a control: dot, (optional) name + selection list, state text and one button:
// off → ▶ Start (chosen model), running and choice = active → ⏹ Stop, running and choice ≠ active → ⇄ Switch.
export function localControls({ name = true } = {}) {
  const w = document.createElement('div'); w.className = 'local-bed';
  const dot = document.createElement('span'); dot.className = 'local-dot grey'; dot.setAttribute('aria-hidden', 'true');
  const label = document.createElement('span'); label.className = 'local-name'; label.dataset.t = '🦙 Local model'; label.textContent = t(label.dataset.t);
  const state = document.createElement('span'); state.className = 'local-state';
  const button = document.createElement('button'); button.type = 'button'; button.className = 'local-button';
  const error = document.createElement('div'); error.className = 'local-error hidden';
  const detail = document.createElement('div'); detail.className = 'local-detail hidden';
  const choose = document.createElement('select'); choose.className = 'local-choose';
  choose.dataset.ta = 'aria-label'; choose.dataset.enarialabel = 'Choose local model'; choose.setAttribute('aria-label', t('Choose local model'));
  choose.addEventListener('click', (e) => e.stopPropagation());
  choose.addEventListener('change', () => { lk.choice = choose.value; lk.error = ''; lkDraw(); });
  if (name) w.append(dot, label, state, choose, button, error, detail); else w.append(dot, state, button);
  button.addEventListener('click', (e) => { e.stopPropagation(); localAction(button.dataset.what); });
  const char = () => {
    const ts = lkState(), s = lk.state || {};
    dot.className = `local-dot ${LK_COLOR[ts]}`;
    state.textContent = t(LK_TEXT[ts], { h: site.localTarget });
    const runs = ts === 'running' || ts === 'stopping' || (ts === 'loading' && !lk.busy);
    const choice = lkChoice(), toggle = ts === 'running' && s.active && choice && choice !== s.active;
    button.dataset.what = toggle ? 'switch' : runs ? 'stop' : 'start';
    button.textContent = toggle ? t('⇄ Switch to {m}', { m: localLabel(choice) }) : t(runs ? '⏹ Stop' : '▶ Start');
    button.title = toggle ? t('Stop {a} and start {b}', { a: localLabel(s.active), b: localLabel(choice) })
      : !runs && choice ? t('Start {m}', { m: localLabel(choice) }) : '';
    button.disabled = !!lk.busy || !!s.busy || ts === 'unreachable';
    // selection list: only rebuild when the models change (otherwise an open list snaps shut)
    const list = s.models || [], keys = list.map((m) => m.key).join('|');
    if (choose.dataset.keys !== keys) {
      choose.replaceChildren(...list.map((m) => { const o = document.createElement('option'); o.value = m.key; o.textContent = m.label + (m.vision ? '' : ` (${t('text only')})`); return o; }));
      choose.dataset.keys = keys;
    }
    if (choice && choose.value !== choice) choose.value = choice;
    choose.disabled = !!lk.busy || !!s.busy || ts === 'loading' || ts === 'stopping' || list.length < 2;
    choose.classList.toggle('hidden', !list.length);
    const ft = lk.error || s.error || s.notification || '';
    w.title = [t('Local model (test) on {h}', { h: site.localTarget }), s.active ? localLabel(s.active) : choice ? localLabel(choice) : '', t(LK_TEXT[ts], { h: site.localTarget }),
      s.vram ? t('VRAM {g}/{t} MiB', { g: s.vram.used, t: s.vram.total }) : '',
      s.uptime ? t('running {m} min', { m: Math.round(s.uptime / 60) }) : '', ft].filter(Boolean).join(' · ');
    error.textContent = ft; error.classList.toggle('hidden', !ft || ts === 'running');
    const rules = name ? localDetail(s) : [];
    detail.replaceChildren(...rules.map((x) => { const d = document.createElement('div'); d.textContent = x; return d; }));
    detail.classList.toggle('hidden', !rules.length);
  };
  lk.views.add(char); char();
  return w;
}

// centred overlay with the local-model controls. Backdrop click, ✕ and Escape close it.
function localOverlay() {
  const win = document.createElement('div'); win.className = 'local-window hidden';
  win.setAttribute('role', 'dialog'); win.setAttribute('aria-modal', 'true'); win.setAttribute('aria-labelledby', 'local-window-title');
  const card = document.createElement('div'); card.className = 'local-window-card';
  const head = document.createElement('div'); head.className = 'local-window-head';
  const h = document.createElement('h2'); h.id = 'local-window-title'; h.dataset.t = '🦙 Local model'; h.textContent = t(h.dataset.t);
  const x = document.createElement('button'); x.type = 'button'; x.className = 'local-window-close'; x.textContent = '✕';
  x.dataset.ta = 'aria-label'; x.dataset.enarialabel = 'Close'; x.setAttribute('aria-label', t('Close'));
  head.append(h, x);
  const controls = localControls(); controls.classList.add('menu-local');
  controls.querySelector('.local-name')?.remove(); // the title already says it
  // line saying that web and restricted read permissions are active.
  const info = document.createElement('div'); info.className = 'local-info';
  info.dataset.t = '🌐 Web on (search + read page, logged) · 🔒 reading only in notes, work plans, backups, app code'; info.textContent = t(info.dataset.t);
  controls.append(info);
  card.append(head, controls); win.append(card); document.body.append(win);
  let opened = false;
  const close = () => { if (!opened) return; opened = false; win.classList.add('hidden'); followLocal('overlay', false); document.getElementById('menu-button')?.focus(); };
  const open = () => { opened = true; win.classList.remove('hidden'); followLocal('overlay', true); /** @type {HTMLElement} */ (controls.querySelector('select:not(:disabled)') || controls.querySelector('.local-button') || x).focus(); };
  win.addEventListener('keydown', (e) => { // Tab stays inside (aria-modal)
    if (e.key !== 'Tab') return;
    const all = [...card.querySelectorAll('button, select, a[href]')].filter((el) => !/** @type {HTMLButtonElement} */ (el).disabled && el.getClientRects().length);
    const edge = e.shiftKey ? all[0] : all.at(-1);
    if (document.activeElement === edge) { e.preventDefault(); /** @type {HTMLElement} */ (e.shiftKey ? all.at(-1) : all[0]).focus(); }
  });
  x.addEventListener('click', close);
  win.addEventListener('click', (e) => { if (e.target === win) close(); });
  return { open, close, isOpen: () => opened };
}

// Menu item that opens the local-model overlay, with a status dot.
function addLocalItem(list, overlay) {
  const item = document.createElement('button'); item.type = 'button'; item.className = 'menu-local-open';
  const dot = document.createElement('span'); dot.className = 'local-dot grey'; dot.setAttribute('aria-hidden', 'true');
  const label = document.createElement('span'); label.dataset.t = '🦙 Local model'; label.textContent = t(label.dataset.t);
  item.append(label, dot);
  lk.views.add(() => { dot.className = `local-dot ${LK_COLOR[lkState()]}`; });
  item.addEventListener('click', () => overlay.open());
  list.insertBefore(item, list.querySelector(MENU_END));
}

// Roles: admin gets the Users item; for role user the admin pages, the local model and the 'free' choices disappear
// (the server enforces it anyway).
const ADMIN_ITEMS = ['a[href="/terminal"]', 'a[href="/settings"]', '.menu-local-open'];
function applyRole(list) {
  me().then(({ role }) => {
    document.body.dataset.role = role;
    if (role !== 'admin') {
      for (const sel of ADMIN_ITEMS) list.querySelector(sel)?.remove();
      for (const o of document.querySelectorAll(`option[value="${LOCAL}"]`)) o.remove();
      return;
    }
    if (list.querySelector('a[href="/users"]')) return;
    const a = document.createElement('a'); a.href = '/users'; a.dataset.t = 'Users'; a.textContent = t('Users');
    list.insertBefore(a, list.querySelector('a[href="/settings"]'));
  }).catch(() => {});
}

// 'Side by side' is a switch. On = /split is the chat of this tab (or you are on it); clicking toggles it.
function makeSplitSwitch(split, chat) {
  const on = location.pathname === '/split' || String(chat).startsWith('/split');
  split.setAttribute('role', 'switch'); split.setAttribute('aria-checked', String(on));
  split.classList.add('switch-item');
  // Label and switch each with data-t, so that the language switch does not overwrite the switch.
  const label = document.createElement('span'); label.dataset.t = split.dataset.t || split.textContent.trim(); label.textContent = t(label.dataset.t);
  const s = document.createElement('span'); s.className = `switch${on ? ' on' : ''}`; s.dataset.t = on ? 'on' : 'off'; s.textContent = t(s.dataset.t);
  split.removeAttribute('data-t'); split.replaceChildren(label, s);
  if (location.pathname === '/split') split.addEventListener('click', (e) => { e.preventDefault(); document.dispatchEvent(new CustomEvent('steward-split-off')); });
  else if (on) split.href = '/';
}

// The page links, written once (pages.js) instead of in every HTML file. Runs on import: chat.js and split.js look for
// the links as soon as they start. They go in front of the language choice and Log out.
// Help opens at the section of this page; on Settings that changes with the tab, so again on every opening.
const aimHelp = (list) => { const a = list.querySelector('a[href^="/help"]'); if (a) aimHelpLink(a); };
function buildMenu() {
  const list = globalThis.document?.getElementById?.('menu-list');
  if (!list) return;
  const before = list.querySelector('.menu-language, #menu-sign-out');
  const pages = [...MENU_PAGES];
  // On the code review page itself code-review-menu.js adds nothing.
  if (globalThis.location?.pathname === '/code-review') pages.splice(pages.findIndex((p) => p.href === '/settings'), 0, { href: '/code-review', name: '🔎 Code review' });
  for (const p of pages) {
    const a = document.createElement('a'); a.href = p.href; a.dataset.t = p.name; a.textContent = t(p.name);
    list.insertBefore(a, before);
  }
  aimHelp(list);
}
buildMenu();

// The link to the chat opens the last conversation of this tab; the current page is highlighted.
function markLinks(list) {
  let chat = '/';
  try { chat = JSON.parse(sessionStorage.getItem('steward-chat')) || '/'; } catch { /* no storage */ }
  const split = list.querySelector('a[href="/split"]');
  if (split) makeSplitSwitch(split, chat);
  for (const a of list.querySelectorAll('a')) {
    if (a.classList.contains('switch-item')) continue;
    // On /split itself Chat means: side by side off, ordinary chat (split.js fills in the conversation).
    if (a.getAttribute('href') === '/' && location.pathname !== '/split') a.href = chat;
    if (a.pathname === location.pathname) { a.classList.add('here'); a.setAttribute('aria-current', 'page'); }
  }
}

function addVersion(list) {
  fetch('/api/version').then((r) => r.json()).then(({ version, source }) => {
    const v = document.createElement('div'); v.className = 'menu-version'; v.textContent = `Steward ${version}`; list.append(v);
    if (!source) return; // ui.source_url
    const a = document.createElement('a'); a.href = source; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.dataset.t = 'Source code'; a.textContent = t(a.dataset.t);
    v.append(' · ', a);
  }).catch(() => {});
}

export function linkMenu({ stream = true } = {}) {
  startBell({ stream }); // global bell on every page
  const button = $('menu-button'), list = $('menu-list');
  if (!button || !list) return;
  const set = (open) => {
    list.classList.toggle('hidden', !open);
    button.setAttribute('aria-expanded', String(open));
    if (open) { addMenuButtons(list); aimHelp(list); }
    followLocal('menu', open);
    if (open) /** @type {HTMLElement} */ (list.querySelector('a:not(.here), button, select'))?.focus();
  };
  // The local model has its own overlay in the middle of the screen; the menu only holds an item with a status dot.
  const overlay = localOverlay();
  addLocalItem(list, overlay);
  applyRole(list);
  addMenuButtons(list); // again on every opening below: a failed config request is retried (#606)
  addCodeReviewItem(list);
  button.addEventListener('click', (e) => {
    e.stopPropagation();
    document.dispatchEvent(new CustomEvent('steward:menu-open')); // the ⋯ menu of the chat closes (#641)
    set(list.classList.contains('hidden'));
  });
  list.addEventListener('click', (e) => { if (/** @type {Element} */ (e.target).closest('a, button')) set(false); });
  document.addEventListener('click', (e) => { if (/** @type {Element} */ (e.target).closest('.menu') !== button.parentElement) set(false); });
  // Escape first closes the overlay or the menu (and then does not also go back).
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    if (overlay.isOpen()) { e.preventDefault(); e.stopImmediatePropagation(); overlay.close(); button.focus(); }
    else if (!list.classList.contains('hidden')) { e.preventDefault(); set(false); button.focus(); }
  }, true);
  markLinks(list);
  addVersion(list);
  $('menu-sign-out')?.addEventListener('click', async () => {
    try { await api('POST', '/api/sign-out', {}); } catch (e) {
      if (!notLoggedIn(e)) { alert(t('Logging out failed: {e}', { e: t(e.message) })); return; } // stay: the session still exists
    }
    top.location.href = '/login'; // also from a panel of /split the whole window
  });
}
