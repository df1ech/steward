// Command palette (Ctrl+K): registered actions, pages, chats and the chats that wait for you ("Needs you" first).
// Loaded on every page except login and offline. It fetches nothing until it opens, so a page without a session (or a
// quiet page) makes no /api request from here. A source that fails only drops its own group. Text of chats, titles and
// messages is shown through textContent / createElement, never as HTML.
import { fixedText, t, tv, shownTitle } from './language.js';
import { api } from './api.js';
import { register, registerEscape, list, currentPage } from './commands.js';
import { helpHere } from './help-links.js';
import { MENU_PAGES, MORE_PAGES } from './pages.js';

const RECENT_KEY = 'steward-palette-recent';
const RECENT_MAX = 5;
const CHATS_SHOWN = 8;
const MESSAGES_MIN_QUERY = 2;
const TYPING_PAUSE_MS = 200;
// Role user sees no admin pages; code review only when the menu offers it.
const PAGES = () => [...MENU_PAGES, ...MORE_PAGES]
  .filter((p) => (!p.admin || document.body.dataset.role !== 'user') && (p.href !== '/code-review' || document.querySelector('#menu-list a[href="/code-review"]')))
  .map((p) => [p.href, p.name]);

// Subsequence scorer: every query letter must occur in order. Consecutive letters and word starts score higher, so
// "exp" prefers "Export chat" over "Next prompt". Returns null for no match, else { score, at: [indexes] }.
export function fuzzy(query, text) {
  const q = query.toLowerCase(), s = text.toLowerCase();
  if (!q) return { score: 0, at: [] };
  const at = []; let score = 0, from = 0, run = 0;
  for (const ch of q) { // whole characters; the positions are string indexes, as highlighted() reads them
    const i = s.indexOf(ch, from);
    if (i < 0) return null;
    run = at.length && i === at[at.length - 1] + 1 ? run + 1 : 0;
    score += 1 + run * 2 + (i === 0 || /[\s\-_/.:]/.test(s[i - 1]) ? 3 : 0) - Math.min(i - from, 5) * 0.2;
    for (let k = 0; k < ch.length; k++) at.push(i + k);
    from = i + ch.length;
  }
  return { score: score - s.length * 0.01, at };
}

/** @type {any[]} */
let items = [];
let dlg = null, field, listEl, active = 0, before = null, seq = 0, timer = null, openSeq = 0;
let moved = false;
let chatsCache = null, pendingCache = [];
const isOpen = () => !!dlg?.open;

const recent = () => { try { const r = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); return Array.isArray(r) ? r.filter((x) => typeof x === 'string') : []; } catch { return []; } };
const remember = (id) => { try { localStorage.setItem(RECENT_KEY, JSON.stringify([id, ...recent().filter((x) => x !== id)].slice(0, RECENT_MAX))); } catch { /* no storage */ } };

function highlighted(text, at) {
  const span = document.createElement('span'); span.className = 'palette-title';
  const set = new Set(at);
  let run = '', inMark = false;
  const flush = () => { if (!run) return; if (inMark) { const m = document.createElement('mark'); m.textContent = run; span.append(m); } else span.append(document.createTextNode(run)); run = ''; };
  for (let i = 0; i < text.length; i++) { const hit = set.has(i); if (hit !== inMark) { flush(); inMark = hit; } run += text[i]; }
  flush();
  return span;
}

async function openChat(id, message = null) {
  if (currentPage() === 'chat') {
    const { act } = await import('./chat-core.js');
    if (act.open) { act.open(id, message); document.getElementById('sidebar')?.classList.remove('open'); return; }
  }
  location.href = `/#g=${encodeURIComponent(id)}`;
}

// ---- building the rows ----
const commandRow = (c, at) => ({
  group: c.group || 'Actions', title: t(c.title), at, keys: c.keys[0] || '', danger: c.danger, id: `cmd:${c.id}`,
  run: () => {
    if (c.danger && !confirm(t('Run "{title}"? This cannot be undone.', { title: t(c.title) }))) return;
    remember(c.id); c.run();
  },
});
const needRow = (p, at = []) => ({ group: 'Needs you', title: p.text, at, id: `need:${p.conversation}:${p.id || ''}`, run: () => openChat(p.conversation) });
function goTo(href) {
  if (href !== '/help') { location.href = href; return; }
  const help = helpHere();
  if (help.newTab) window.open(help.href, '_blank'); else location.href = help.href; // the chat stays as it is
}
const pageRows = (q) => {
  const here = (location.pathname.replace(/\/$/, '') || '/');
  return PAGES().filter(([href]) => href !== here).flatMap(([href, label]) => {
    const m = fuzzy(q, t(label));
    return m ? [{ group: 'Pages', title: t(label), at: m.at, id: `page:${href}`, run: () => goTo(href), score: m.score }] : [];
  });
};
const chatRows = (q) => {
  const found = (chatsCache || []).flatMap((g) => {
    const m = fuzzy(q, shownTitle(g.title));
    return m ? [{ group: 'Chats', title: shownTitle(g.title), at: m.at, id: `chat:${g.id}`, run: () => openChat(g.id), score: m.score }] : [];
  });
  return q ? found.sort((a, b) => b.score - a.score) : found.slice(0, CHATS_SHOWN);
};
// A destructive action is never the first row: it moves behind the first safe one.
const dangerNotFirst = (all) => {
  if (all[0]?.danger) { const i = all.findIndex((x) => !x.danger); if (i > 0) all.unshift(...all.splice(i, 1)); }
  return all;
};
/** @returns {any[]} */
function rows(query) {
  const q = query.trim();
  const known = new Map(list().map((c) => [c.id, c]));
  const recents = q ? [] : recent().filter((id) => known.has(id));
  /** @type {any[]} */
  const out = [];
  // Waiting chats come first; while typing only the ones that match.
  for (const p of pendingCache) { const m = fuzzy(q, p.text); if (m) out.push(needRow(p, m.at)); }
  out.push(...recents.map((id) => ({ ...commandRow(known.get(id), []), group: 'Recent' })));
  for (const c of known.values()) {
    const m = fuzzy(q, t(c.title));
    if (m && !recents.includes(c.id)) out.push({ ...commandRow(c, m.at), score: m.score });
  }
  out.push(...pageRows(q), ...chatRows(q));
  return out;
}

const GROUP_ORDER = ['Needs you', 'Recent', 'Messages'];
function draw() {
  /** @type {any[]} */
  const all = [...rows(field.value), ...messageRows];
  // Fixed groups first/last; the others keep the order in which they first appear, so a group stays together.
  const firstSeen = [...new Set(all.map((r) => r.group))];
  const rank = (g) => { const i = GROUP_ORDER.indexOf(g); return i === 0 ? -1 : i === 1 ? 0 : i === 2 ? 1000 : 1 + firstSeen.indexOf(g); };
  // Stable by registration order within a group; with a query the better match first.
  const q = field.value.trim();
  const keep = moved ? items[active]?.id : undefined; // the row the user picked with the arrows (#862)
  items = dangerNotFirst(all.map((r, i) => ({ ...r, order: i })).sort((a, b) => rank(a.group) - rank(b.group) || (q && a.group === b.group ? (b.score || 0) - (a.score || 0) : 0) || a.order - b.order));
  const at = keep === undefined ? -1 : items.findIndex((x) => x.id === keep);
  active = at >= 0 ? at : Math.min(active, Math.max(0, items.length - 1));
  listEl.replaceChildren();
  if (!items.length) { const p = document.createElement('p'); p.className = 'palette-empty'; p.textContent = t('Nothing found.'); listEl.append(p); return; }
  let group = null;
  items.forEach((r, i) => {
    if (r.group !== group) { group = r.group; const h = document.createElement('div'); h.className = 'palette-group'; h.setAttribute('role', 'presentation'); h.textContent = t(group); listEl.append(h); }
    const row = document.createElement('div'); row.className = 'palette-row'; row.id = `palette-row-${i}`; row.setAttribute('role', 'option');
    if (r.danger) row.classList.add('danger');
    row.append(highlighted(r.title, r.at || []));
    if (r.below) { const b = document.createElement('span'); b.className = 'palette-below'; b.textContent = r.below; row.append(b); }
    if (r.keys) { const k = document.createElement('kbd'); k.textContent = r.keys; row.append(k); }
    row.addEventListener('click', () => choose(i));
    listEl.append(row);
  });
  select(active);
}
function select(i) {
  active = i;
  for (const r of listEl.querySelectorAll('.palette-row')) { r.classList.remove('active'); r.setAttribute('aria-selected', 'false'); }
  const row = listEl.querySelector(`#palette-row-${i}`);
  row?.classList.add('active');
  row?.setAttribute('aria-selected', 'true');
  row?.scrollIntoView({ block: 'nearest' });
  if (row) field.setAttribute('aria-activedescendant', row.id); else field.removeAttribute('aria-activedescendant');
}
function choose(i) {
  const r = items[i];
  if (!r) return;
  close(false);
  r.run();
}

/** @type {any[]} */
let messageRows = [];
async function searchMessages() {
  const q = field.value.trim(), mine = ++seq;
  if (q.length < MESSAGES_MIN_QUERY) { messageRows = []; draw(); return; }
  let r;
  try { r = await api('GET', `/api/search?q=${encodeURIComponent(q)}&archive=0`); } catch { r = { messages: [] }; }
  if (mine !== seq || !isOpen()) return;
  messageRows = (r.messages || []).slice(0, 8).map((b) => ({
    group: 'Messages', title: String(b.title || ''), id: `msg:${b.id}`, run: () => openChat(b.conversation, b.id),
    below: String(b.fragment || '').replaceAll('\u0001', '').replaceAll('\u0002', '').replace(/\s+/g, ' '),
  }));
  draw();
}

function build() {
  dlg = document.createElement('dialog'); dlg.id = 'palette'; dlg.className = 'palette';
  dlg.setAttribute('aria-label', t('Command palette'));
  field = document.createElement('input'); field.type = 'text'; field.id = 'palette-input'; field.className = 'palette-input';
  field.placeholder = t('Type a command, chat or page'); field.setAttribute('aria-label', t('Command palette'));
  field.setAttribute('role', 'combobox'); field.setAttribute('aria-controls', 'palette-list'); field.setAttribute('aria-expanded', 'true');
  field.autocomplete = 'off'; field.spellcheck = false;
  const x = document.createElement('button'); x.type = 'button'; x.id = 'palette-close'; x.className = 'palette-close'; x.textContent = '✕'; x.title = t('Close'); x.setAttribute('aria-label', t('Close'));
  x.addEventListener('click', () => close());
  const top = document.createElement('div'); top.className = 'palette-top'; top.append(field, x);
  listEl = document.createElement('div'); listEl.id = 'palette-list'; listEl.className = 'palette-list'; listEl.setAttribute('role', 'listbox');
  dlg.append(top, listEl);
  field.addEventListener('input', () => { active = 0; moved = false; draw(); clearTimeout(timer); timer = setTimeout(searchMessages, TYPING_PAUSE_MS); });
  dlg.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (items.length) { moved = true; select((active + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length); } }
    else if (e.key === 'Enter' && e.target === field) { e.preventDefault(); choose(active); }
    else if (e.key === 'Tab') { // focus stays inside: the field and the close button
      e.preventDefault();
      (e.target === field ? x : field).focus();
    }
  });
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  dlg.addEventListener('click', (e) => { if (e.target === dlg) close(); });
  document.body.append(dlg);
}

async function loadSources(mine) {
  const [chats, pending] = await Promise.allSettled([api('GET', '/api/conversations?view=active&limit=100'), api('GET', '/api/pending')]);
  if (mine !== openSeq || !isOpen()) return;
  chatsCache = chats.status === 'fulfilled' ? (chats.value.conversations || []).map((g) => ({ id: g.id, title: shownTitle(g.title) })) : [];
  pendingCache = pending.status === 'fulfilled'
    ? (pending.value.items || []).filter((p) => p.conversation).map((p) => ({ conversation: p.conversation, id: p.id, text: `${p.plan ? `📋 ${p.plan} · ` : ''}${shownTitle(p.title)}${p.text ? ` — ${tv(p.text)}` : ''}` }))
    : [];
  draw();
}

export function openPalette() {
  if (isOpen()) { field.focus(); return; }
  if (!dlg) build();
  before = document.activeElement;
  field.value = ''; active = 0; moved = false; messageRows = []; chatsCache = null; pendingCache = [];
  dlg.showModal();
  draw();
  field.focus();
  loadSources(++openSeq);
}
export function close(restore = true) {
  if (!isOpen()) return;
  clearTimeout(timer); seq++; openSeq++;
  dlg.close();
  if (restore && before?.isConnected) before.focus?.({ preventScroll: true });
}

const NOT_TERMINAL = ['chat', 'split', 'settings', 'status', 'memory', 'users', 'workplans', 'code-review', 'claude-config', 'help'];
register({ id: 'palette.open', title: 'Command palette', group: 'Navigation', keys: 'Ctrl+K', pages: NOT_TERMINAL, run: openPalette });
registerEscape('palette', isOpen, close);

// Phone: a 🔍 button in the header (hidden on wide screens by CSS), because there is no Ctrl+K there.
const host = document.querySelector('header.head, .page-nav');
if (host && currentPage() !== 'terminal') {
  const b = document.createElement('button'); b.type = 'button'; b.id = 'palette-open'; b.className = 'palette-open'; b.textContent = '🔍';
  fixedText(b, '', { title: 'Command palette', 'aria-label': 'Command palette' });
  b.addEventListener('click', openPalette);
  host.append(b);
}
