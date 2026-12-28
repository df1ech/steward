// Conversation list in the sidebar.
import { setDot } from './status-dot.js';
import { ownStatus, summaryOf } from './sidebar-marks.js';
import { api } from './api.js';
import { t } from './language.js';
import { LOCAL } from './shared-values.js';
import { latest } from './util.js';
import { $, $field, act, button, paragraph, st, titleOf } from './chat-core.js';

const MS_PER_DAY = 86_400_000;

// Sidebar: pinned at the top, then per period; archived conversations only in the archive.
const SORT = 'steward-sort';
const SORTS = ['updated', 'created', 'name'];
// A choice stored under the old key or with an old value is converted once and written back under the new key.
const OLD_SORT_KEY = 'steward-sorteer';
const OLD_SORT = { bijgewerkt: 'updated', gemaakt: 'created', naam: 'name' };
function storedSort() {
  try {
    let v = localStorage.getItem(SORT);
    if (v === null && localStorage.getItem(OLD_SORT_KEY) !== null) {
      const old = localStorage.getItem(OLD_SORT_KEY);
      v = Object.hasOwn(OLD_SORT, old) ? OLD_SORT[old] : old;
      localStorage.setItem(SORT, v);
      localStorage.removeItem(OLD_SORT_KEY);
    }
    return SORTS.includes(v) ? v : SORTS[0];
  } catch { return SORTS[0]; }
}
st.sort = storedSort();
function groupOf(g) {
  if (g.fixed) return 'Pinned';
  if (st.sort === 'name') return '';
  const time = st.sort === 'created' ? g.created : g.updated;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const d = (today.getTime() - time) / MS_PER_DAY;
  return time >= today ? 'Today' : d <= 1 ? 'Yesterday' : d <= 7 ? 'Last 7 days' : d <= 30 ? 'Last 30 days' : 'Older';
}
const sortKey = () => (st.sort === 'name' ? (g) => titleOf(g.title).toLowerCase() : st.sort === 'created' ? (g) => -g.created : (g) => -g.updated);

// Subchats (parent) are indented under their main conversation: the tree of what is visible.
function subTree(visible) {
  const ids = new Set(visible.map((g) => g.id));
  const children = new Map();
  const isSub = (g) => !st.archive && g.parent && ids.has(g.parent);
  for (const g of visible) if (isSub(g)) children.set(g.parent, [...(children.get(g.parent) || []), g]);
  for (const l of children.values()) l.sort((x, y) => (x.plan_point || 0) - (y.plan_point || 0) || x.created - y.created);
  return { children, isSub };
}

async function deleteChat(g, children) {
  if (!confirm(t("Delete chat '{t}' permanently?", { t: g.title }))) return;
  // Fork subchats always go along; the question is only about the other subchats.
  const kids = children.get(g.id) || [];
  const count = kids.filter((x) => x.fork_type == null).length;
  const along = count > 0 && confirm(t('This chat has {n} sub-chat(s). Delete them too? (Cancel = the sub-chats stay as separate chats)', { n: count }));
  await api('DELETE', `/api/conversations/${g.id}${along ? '?sub=1' : ''}`);
  if (g.id === st.conversation || kids.some((x) => x.id === st.conversation && (along || x.fork_type != null))) act.open(null);
}

function rowActions(g, children) {
  const actions = document.createElement('span'); actions.className = 'actions';
  actions.append(
    button(g.fixed ? '📍' : '📌', t(g.fixed ? 'Unpin' : 'Pin'), () => api('PATCH', `/api/conversations/${g.id}`, { fixed: !g.fixed })),
    button('✎', t('Rename'), () => rename(g.id, g.title)),
    button(g.archived ? '↩' : '🗄', t(g.archived ? 'Restore from the archive' : 'Archive this chat'), () => api('PATCH', `/api/conversations/${g.id}`, { archived: !g.archived })),
    button('🗑', t('Delete'), () => deleteChat(g, children)),
  );
  // Narrow screens: the actions sit behind one ⋯ button and fold out up and to the left.
  const wrap = document.createElement('span'); wrap.className = 'row-actions';
  const toggle = button('⋯', t('Actions'), () => {
    const open = !actions.classList.contains('open');
    closeRowMenus();
    if (open) placeMenu(actions, toggle);
  });
  toggle.classList.add('actions-toggle');
  actions.addEventListener('click', () => setTimeout(closeRowMenus), true);
  wrap.append(toggle, actions);
  return wrap;
}

let waiting = null; // the answer that is not drawn yet because a row menu is open (#847)
function closeRowMenus() {
  for (const m of document.querySelectorAll('.conversation .actions.open')) { m.classList.remove('open'); m.removeAttribute('style'); }
  if (waiting) draw(waiting);
}

// Fixed position so the scrolling list does not clip the menu; corrected afterwards for a transformed ancestor.
function placeMenu(menu, toggle) {
  menu.classList.add('open');
  const r = toggle.getBoundingClientRect();
  menu.style.right = '0px'; menu.style.bottom = '0px';
  const m = menu.getBoundingClientRect();
  menu.style.right = `${m.right - r.right}px`;
  menu.style.bottom = `${m.bottom - r.top + 4}px`;
  // No room above (top of the list): fold out downward instead.
  if (menu.getBoundingClientRect().top < 4) {
    menu.style.bottom = ''; menu.style.top = '0px';
    menu.style.top = `${r.bottom + 4 - menu.getBoundingClientRect().top}px`;
  }
}

document.addEventListener('click', (e) => { if (!/** @type {Element} */ (e.target).closest?.('.row-actions')) closeRowMenus(); });
$('sidebar').addEventListener('scroll', closeRowMenus, true);

// Every sub-chat below a chat, also deeper levels and also when the tree is collapsed.
function descendants(g, children, seen = new Set()) {
  const out = [];
  for (const k of children.get(g.id) || []) {
    if (seen.has(k.id)) continue; // damaged data with a loop ends here
    seen.add(k.id); out.push(k, ...descendants(k, children, seen));
  }
  return out;
}

function summaryMark(g, children) {
  const s = summaryOf(g, descendants(g, children));
  if (!s) return null;
  s.text = s.parts.map(([key, n]) => t(key, { n })).join(' · ');
  const el = document.createElement('span');
  el.className = `sub-state ${s.mark}`;
  el.setAttribute('role', 'img'); el.setAttribute('aria-label', s.text); el.title = s.text;
  return el;
}

function queueMark(g) {
  if (!g.queued) return null;
  const label = t('{n} message(s) in the queue', { n: g.queued });
  return Object.assign(document.createElement('span'), { className: 'queue-count', textContent: String(g.queued), title: label, ariaLabel: label });
}

// The list follows status changes of every chat (also collapsed sub-chats); a burst of events gives one reload.
const RELOAD_DELAY_MS = 400;
let reloadTimer = null;
export function reloadListSoon() {
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(() => { reloadTimer = null; loadList(); }, RELOAD_DELAY_MS);
}
// A status event changes the marks only when the status or the queue length differs from what the list shows.
export function statusChanged(d) {
  const g = st.conversations?.find((x) => x.id === d.conversation);
  if (!g) return false;
  const queued = Array.isArray(d.queue) ? d.queue.length : 0;
  if (g.status === d.status && (g.queued || 0) === queued) return false;
  g.status = d.status; g.queued = queued;
  return true;
}

// A tasks event of any chat, also one that is not open (#1029): its own dot changes at once, the summary mark of its
// main chat with the reload.
export function tasksChanged(d) {
  const g = st.conversations?.find((x) => x.id === d.conversation);
  const running = (d.tasks || []).filter((x) => x.status === 'busy').length;
  if (!g || (g.tasks || 0) === running) return;
  g.tasks = running;
  const dot = $('conversations').querySelector(`[data-id="${d.conversation}"] .dot`);
  if (dot) setDot(dot, ownStatus(g), g.tasks);
  reloadListSoon();
}

const subKind = (g) => (g.fork_type != null ? 'sub-fork' : g.plan_point != null ? 'sub-workplan' : 'sub-handoff');
const rowClass = (g, sub) => 'conversation' + (sub ? ` sub-conversation ${subKind(g)}` : '') + (g.id === st.conversation ? ' active' : '') + (g.model_choice === LOCAL ? ' qwen' : '');

// The active conversation expands its subchats, the rest is collapsed.
function appendRow(nav, g, sub, { children, activeSub }) {
  const row = document.createElement('div');
  row.className = rowClass(g, sub);
  row.dataset.id = g.id;
  const dot = document.createElement('span'); setDot(dot, ownStatus(g), g.tasks);
  const name = document.createElement('span'); name.className = 'name'; name.textContent = (g.fixed ? '📌 ' : '') + (g.fork_type != null ? '🔀 ' : '') + titleOf(g.title);
  name.title = titleOf(g.title); // a cut-off name can still be read (#476)
  const kids = children.get(g.id) || [];
  const expanded = kids.length ? (st.expanded.has(g.id) ? st.expanded.get(g.id) : (g.id === st.conversation || g.id === activeSub)) : false;
  if (kids.length) row.append(button(expanded ? '▾' : '▸', t(expanded ? 'Collapse sub-chats' : 'Expand sub-chats'), () => { st.expanded.set(g.id, !expanded); loadList(); }));
  row.append(dot, ...[summaryMark(g, children)].filter(Boolean), name, ...[queueMark(g)].filter(Boolean), rowActions(g, children));
  row.addEventListener('click', () => { act.open(g.id); $('sidebar').classList.remove('open'); });
  nav.append(row);
  if (expanded) for (const kid of kids) appendRow(nav, kid, true, { children, activeSub });
}

// The sidebar loads the chats that are not archived; the archive comes in pages (Show more raises the count).
const ARCHIVE_PAGE = 100;
let archiveCount = ARCHIVE_PAGE;
const listing = latest(); // only the newest request is shown: an older one can answer later (#847)
export async function loadList() {
  const current = listing();
  const r = await api('GET', st.archive ? `/api/conversations?view=archive&limit=${archiveCount}` : '/api/conversations?view=active');
  if (!current()) return;
  st.conversations = r.conversations;
  const shown = st.conversations.find((g) => g.id === st.conversation);
  if (shown) setTitle(titleOf(shown.title));
  // Redrawing would take an open menu away under the finger: it is done as soon as the menu closes.
  if (document.querySelector('#conversations .actions.open')) waiting = r;
  else draw(r);
}
function draw(r) {
  waiting = null;
  const nav = $('conversations');
  nav.replaceChildren();
  const visible = st.conversations.filter((g) => !!g.archived === st.archive);
  const key = sortKey();
  visible.sort((x, y) => (y.fixed - x.fixed) || (key(x) < key(y) ? -1 : key(x) > key(y) ? 1 : 0));
  $('archive-button').textContent = st.archive ? t('← Back to the chats') : t('Archive ({n})', { n: r.archived });
  $('archive-button').setAttribute('aria-pressed', String(st.archive));
  if (st.archive && !visible.length) nav.append(paragraph(t('The archive is empty.')));
  const { children, isSub } = subTree(visible);
  const activeSub = st.conversations.find((g) => g.id === st.conversation)?.parent;
  let group = null;
  for (const g of visible) {
    if (isSub(g)) continue;
    const label = st.archive ? '' : groupOf(g);
    if (label !== group) { group = label; if (label) nav.append(Object.assign(document.createElement('h3'), { textContent: t(label) })); }
    appendRow(nav, g, false, { children, activeSub });
  }
  if (st.archive && r.more) {
    const more = Object.assign(document.createElement('button'), { type: 'button', className: 'list-more', textContent: t('Show more') });
    more.addEventListener('click', () => { archiveCount += ARCHIVE_PAGE; loadList(); });
    nav.append(more);
  }
}
$field('sort').value = st.sort;
$('sort').addEventListener('change', () => { st.sort = $field('sort').value; try { localStorage.setItem(SORT, st.sort); } catch { /* no storage */ } loadList(); });
$('archive-button').addEventListener('click', () => { st.archive = !st.archive; archiveCount = ARCHIVE_PAGE; loadList(); });
// On the phone the title is hidden; the name of the chat is then in the tooltip of ‹.
export function setTitle(x) {
  $('title').textContent = x;
  const l = `${t('Show chats')}: ${x}`;
  $('sidebar-open').title = l; $('sidebar-open').setAttribute('aria-label', l);
}
export async function rename(id, old) {
  const n = prompt(t('New name for this chat:'), old);
  if (n?.trim()) await api('PATCH', `/api/conversations/${id}`, { title: n });
}
