// Search in all conversations.
import { t, loc } from './language.js';
import { api } from './api.js';
import { register } from './commands.js';
import { $, $field, act, errorText, paragraph, st, titleOf } from './chat-core.js';

export const MIN_QUERY = 2;
const TYPING_PAUSE_MS = 250;
const ROLE = { user: 'You', assistant: 'Claude', subagent: 'Subagent', action: 'Action', system: 'System', error: 'Error' };
// The fragment comes with \u0001/\u0002 around the hits; build it as text, never as HTML.
function fragmentEl(f) {
  const el = document.createElement('span'); el.className = 'fragment';
  (f || '').split('\u0001').forEach((piece, i) => {
    const [hit, rest] = i ? piece.split('\u0002') : [null, piece];
    if (hit !== null) { const m = document.createElement('mark'); m.textContent = hit; el.append(m); }
    if (rest) el.append(document.createTextNode(rest.replace(/\s+/g, ' ')));
  });
  return el;
}
function result(title, below, conversation, message, archive = false) {
  const r = document.createElement('button'); r.type = 'button'; r.className = 'result';
  const head = document.createElement('span'); head.className = 'name'; head.textContent = (archive ? '🗄 ' : '') + titleOf(title);
  r.append(head);
  if (below) r.append(below);
  r.addEventListener('click', () => { act.open(conversation, message); $('sidebar').classList.remove('open'); });
  return r;
}
let searchSeq = 0, searchTimer = null;
let shownFor = '', pending = Promise.resolve(); // the term the list belongs to, and the request that fills it
export function search() {
  pending = fill();
  return pending;
}
async function fill() {
  const q = $field('search').value.trim();
  st.searchTerm = q;
  const el = $('search-results');
  $('conversations').classList.toggle('hidden', q.length >= MIN_QUERY);
  el.classList.toggle('hidden', q.length < MIN_QUERY);
  $('search-filters').classList.toggle('hidden', q.length < MIN_QUERY);
  const seq = ++searchSeq; // also for a short term: a request still out must not fill the list
  shownFor = q;
  if (q.length < MIN_QUERY) { el.replaceChildren(); return; }
  el.replaceChildren(paragraph(t('Searching...')));
  let r;
  const f = `&who=${$field('search-who').value}&days=${$field('search-days').value}&archive=${/** @type {HTMLInputElement} */ ($('search-archive')).checked ? 1 : 0}`;
  try { r = await api('GET', `/api/search?q=${encodeURIComponent(q)}${f}`); } catch (e) { if (seq === searchSeq) el.firstChild.textContent = errorText(e); return; }
  if (seq !== searchSeq) return; // more has been typed in the meantime
  el.replaceChildren();
  if (!r.conversations.length && !r.messages.length) { el.append(paragraph(t('Nothing found.'))); return; }
  if (r.conversations.length) {
    el.append(Object.assign(document.createElement('h3'), { textContent: t('Titles') }));
    for (const g of r.conversations) el.append(result(g.title, null, g.id, null, !!g.archived));
  }
  if (r.messages.length) {
    el.append(Object.assign(document.createElement('h3'), { textContent: t('Messages') }));
    for (const b of r.messages) {
      const below = document.createElement('span'); below.className = 'below';
      const who = document.createElement('span'); who.className = 'who';
      who.textContent = `${t(ROLE[b.role] || b.role)} · ${new Date(b.time).toLocaleString(loc(), { dateStyle: 'short', timeStyle: 'short' })}`;
      below.append(who, fragmentEl(b.fragment));
      el.append(result(b.title, below, b.conversation, b.id, !!b.archived));
    }
  }
}
// Enter opens the first result of what is in the field now, not of the term before it (#836).
async function firstResult() {
  clearTimeout(searchTimer);
  const q = $field('search').value.trim();
  if (q !== shownFor) search();
  await pending;
  if ($field('search').value.trim() === q) /** @type {HTMLElement} */ ($('search-results').querySelector('.result'))?.click();
}
$('search').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(search, TYPING_PAUSE_MS); });
for (const id of ['search-who', 'search-days', 'search-archive']) $(id).addEventListener('change', search);
$('search').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { $field('search').value = ''; search(); $('text').focus(); }
  if (e.key === 'Enter') { e.preventDefault(); firstResult(); }
});
// Ctrl+K belongs to the command palette now; the sidebar search stays reachable as a palette action.
register({ id: 'chat.search', title: 'Search all chats in the sidebar', group: 'Chat', pages: ['chat'], run: () => { $('sidebar').classList.add('open'); $('search').focus(); /** @type {HTMLInputElement} */ ($('search')).select(); } });
