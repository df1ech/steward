// Chat tags in the sidebar: chips above the list filter it on one tag, every row shows its tags, and the ⋯ menu edits
// the tags of the open chat. The list itself (chat-list.js) stays as it is: this module works on the rows it rendered,
// so the list code and its paging need no knowledge of tags.
import { api } from './api.js';
import { t } from './language.js';
import { $, showError, st } from './chat-core.js';
import { setActions } from './chat-head.js';

const FILTER_KEY = 'steward-tag-filter';
const FRESH_MS = 30_000; // the list re-renders on every status change; the tags are fetched again at most this often
let tags = {};
let fetched = 0;
let loading = null;
let filter = (() => { try { return localStorage.getItem(FILTER_KEY) || ''; } catch { return ''; } })();

async function load(force = false) {
  if (!force && Date.now() - fetched < FRESH_MS) return;
  loading ||= api('GET', '/api/chat-tags').then((r) => { tags = r.tags || {}; fetched = Date.now(); }).finally(() => { loading = null; });
  await loading;
}
const tagsOf = (id) => (Object.hasOwn(tags, id) ? tags[id] : []);

function setFilter(tag) {
  filter = tag;
  try { if (tag) localStorage.setItem(FILTER_KEY, tag); else localStorage.removeItem(FILTER_KEY); } catch { /* no storage */ }
  refresh();
}

// Tags in use among the chats of the list, most used first.
function counts() {
  const n = new Map();
  for (const g of st.conversations) for (const tag of tagsOf(g.id)) n.set(tag, (n.get(tag) || 0) + 1);
  return [...n].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]));
}

function chips() {
  const box = $('tag-filter');
  const used = counts();
  if (filter && !used.some(([tag]) => tag === filter)) { filter = ''; try { localStorage.removeItem(FILTER_KEY); } catch { /* no storage */ } }
  box.replaceChildren();
  box.classList.toggle('hidden', used.length === 0);
  for (const [tag, count] of used) {
    const b = Object.assign(document.createElement('button'), { type: 'button', className: 'tag-chip', textContent: `#${tag} ${count}` });
    b.setAttribute('aria-pressed', String(tag === filter));
    b.title = tag === filter ? t('Show all chats') : t('Only chats with this tag');
    b.addEventListener('click', () => setFilter(tag === filter ? '' : tag));
    box.append(b);
  }
}

function decorate(nav) {
  for (const row of nav.querySelectorAll('.conversation[data-id]')) {
    row.querySelector('.row-tags')?.remove();
    const list = tagsOf(row.dataset.id);
    if (list.length) row.querySelector('.name')?.after(Object.assign(document.createElement('span'), { className: 'row-tags', textContent: list.map((x) => `#${x}`).join(' ') }));
  }
}

// Hide what does not match; a sub-chat goes with its main chat, a period heading disappears when nothing below it is left.
function apply(nav) {
  let mainShown = true, heading = null, headingUsed = false;
  const closeHeading = () => heading?.classList.toggle('tag-hidden', !headingUsed);
  for (const el of nav.children) {
    if (el.tagName === 'H3') { closeHeading(); heading = el; headingUsed = false; continue; }
    if (!el.classList.contains('conversation')) continue;
    const sub = el.classList.contains('sub-conversation');
    const shown = !filter || tagsOf(el.dataset.id).includes(filter) || (sub && mainShown);
    if (!sub) mainShown = shown;
    el.classList.toggle('tag-hidden', !shown);
    if (shown) headingUsed = true;
  }
  closeHeading();
}

function refresh() {
  const nav = $('conversations');
  chips(); decorate(nav); apply(nav);
}

async function editTags() {
  if (!st.conversation) { alert(t('Open a chat first.')); return; }
  const id = st.conversation;
  await load(true);
  const mine = tagsOf(id);
  const others = counts().map(([tag]) => tag).filter((x) => !mine.includes(x));
  const question = t('Tags for this chat, separated by commas (letters, digits, - _ .):') + (others.length ? `\n${t('In use: {list}', { list: others.join(', ') })}` : '');
  const answer = prompt(question, mine.join(', '));
  if (answer === null) return;
  const r = await api('PUT', `/api/conversations/${id}/tags`, { tags: answer.split(/[,\s]+/).filter(Boolean) });
  tags = { ...tags, [id]: r.tags };
  if (!r.tags.length) delete tags[id];
  refresh();
}

$('action-tags').addEventListener('click', () => { setActions(false); editTags().catch(showError); });
// After every render of the list: first with what is known (no flash of hidden rows), then with fresh tags.
new MutationObserver(() => { refresh(); load().then(refresh).catch(() => {}); }).observe($('conversations'), { childList: true });
