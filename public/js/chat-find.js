// Find in this chat (Ctrl+F): a bar with "3 / 17", Enter / Shift+Enter, hits from GET /api/search?conversation=.
// Jumping loads older pages when needed (revealMessage), opens the folded parents and marks the words with <mark>.
import { t } from './language.js';
import { api } from './api.js';
import { $, st, errorText } from './chat-core.js';
import { revealMessage, showAll, unfoldInside } from './chat-open.js';
import { stopFollow } from './chat-follow.js';
import { register, registerEscape } from './commands.js';

const PAGE = 200; // the server's hit limit per request
const TYPING_PAUSE_MS = 250;
const MIN_QUERY = 2;
let bar = null, input, count, prevBtn, nextBtn;
let marks = [], cur = 0; // the marks of the current message, and which one is current
const counts = new Map(); // message id -> number of marks seen so far (unvisited messages count as 1)
let hits = [], base = 0, total = 0, index = 0, hitsFor = null, seq = 0, timer = null, wasFocused = null;
let goSeq = 0; // the newest jump; an older one that still loads pages is dropped

const isOpen = () => !!bar && !bar.classList.contains('hidden');

function build() {
  bar = document.createElement('div'); bar.id = 'find-bar'; bar.className = 'find-bar hidden'; bar.setAttribute('role', 'search');
  input = document.createElement('input'); input.type = 'search'; input.id = 'find-input'; input.autocomplete = 'off'; input.spellcheck = false;
  input.placeholder = t('Find in this chat'); input.setAttribute('aria-label', t('Find in this chat'));
  count = document.createElement('span'); count.className = 'find-count'; count.setAttribute('aria-live', 'polite');
  const btn = (id, text, label, fn) => {
    const b = document.createElement('button'); b.type = 'button'; b.id = id; b.className = 'find-button'; b.textContent = text;
    b.title = label; b.setAttribute('aria-label', label); b.addEventListener('click', fn); return b;
  };
  prevBtn = btn('find-prev', '↑', t('Previous hit'), () => step(-1));
  nextBtn = btn('find-next', '↓', t('Next hit'), () => step(1));
  bar.append(input, count, prevBtn, nextBtn, btn('find-close', '✕', t('Close'), close));
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => runSearch().catch(showCount), TYPING_PAUSE_MS); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); step(e.shiftKey ? -1 : 1); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); step(1); } else if (e.key === 'ArrowUp') { e.preventDefault(); step(-1); }
  });
  $('main').insertBefore(bar, $('messages'));
}

// A message can hold several hits: the counter counts the marks of the messages seen so far, one for the others.
const extras = () => { let n = 0; for (const c of counts.values()) n += c - 1; return n; };
const occurrence = () => {
  let n = base + index + 1 + cur;
  for (let j = 0; j < index; j++) n += (counts.get(hits[j]) || 1) - 1;
  return n;
};
const words = () => (input.value.normalize('NFKC').match(/[\p{L}\p{N}_./:-]+/gu) || []).filter((w) => /[\p{L}\p{N}]/u.test(w)).slice(0, 8);
function showCount(e) {
  const q = input.value.trim().length >= MIN_QUERY;
  count.textContent = e instanceof Error ? errorText(e) : !q ? '' : total ? `${occurrence()} / ${total + extras()}` : t('No hits');
  prevBtn.disabled = nextBtn.disabled = !total;
}

// Remove every mark of the bar and glue the split text nodes back together.
export function clearMarks() {
  const parents = new Set();
  for (const m of document.querySelectorAll('#messages mark.find-hit')) { parents.add(m.parentNode); m.replaceWith(document.createTextNode(m.textContent)); }
  for (const p of parents) p.normalize();
}
// Only text inside one text node is marked: a hit across several nodes (highlight.js spans) is not, the jump still works.
function markIn(el) {
  const w = words();
  if (!w.length) return [];
  const re = new RegExp(w.map((x) => x.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('|'), 'giu');
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.parentElement?.closest('button, mark, script, style') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) });
  const nodes = []; while (walker.nextNode()) nodes.push(walker.currentNode);
  const made = [];
  for (const n of nodes) {
    const text = n.textContent || '';
    let last = 0, frag = null;
    for (const m of text.matchAll(re)) {
      if (!m[0]) continue;
      frag ||= document.createDocumentFragment();
      if (m.index > last) frag.append(document.createTextNode(text.slice(last, m.index)));
      const mk = document.createElement('mark'); mk.className = 'find-hit'; mk.textContent = m[0]; frag.append(mk); made.push(mk);
      last = m.index + m[0].length;
    }
    if (!frag) continue;
    if (last < text.length) frag.append(document.createTextNode(text.slice(last)));
    n.parentNode?.replaceChild(frag, n);
  }
  return made;
}
// Open every folded parent of an element: a real <details>, and anything with data-collapsible via steward:expand.
function expandParents(el) {
  for (let p = el.parentElement; p && p.id !== 'messages'; p = p.parentElement) {
    if (p.tagName === 'DETAILS') p.open = true;
    if (p.hasAttribute('data-collapsible')) p.dispatchEvent(new CustomEvent('steward:expand'));
  }
}

async function fetchHits(offset) {
  const q = input.value.trim();
  const mySeq = ++seq, id = st.conversation;
  const r = await api('GET', `/api/search?q=${encodeURIComponent(q)}&conversation=${encodeURIComponent(id)}&offset=${offset}`);
  if (mySeq !== seq || id !== st.conversation) return false; // typed on, or another chat opened
  hits = r.messages.map((x) => x.id); total = r.total; base = r.offset; hitsFor = id;
  return true;
}
async function runSearch() {
  goSeq++;
  clearMarks(); hits = []; total = 0; base = 0; index = 0; marks = []; cur = 0; counts.clear();
  if (input.value.trim().length < MIN_QUERY || !st.conversation) { seq++; showCount(); return; }
  if (!await fetchHits(0)) return;
  showCount();
  if (hits.length) await go();
}
function showMark() {
  for (const [i, m] of marks.entries()) m.classList.toggle('current', i === cur);
  if (marks[cur]) { stopFollow(); expandParents(marks[cur]); marks[cur].scrollIntoView({ block: 'center' }); }
  showCount();
}
async function step(d) {
  if (!total) return;
  if (hitsFor !== st.conversation) { await runSearch(); return; }
  // First walk through the marks inside the current message, then on to the next message.
  if (marks.length && marks.every((m) => m.isConnected) && cur + d >= 0 && cur + d < marks.length) { cur += d; showMark(); return; }
  let i = index + d;
  if (i >= hits.length || i < 0) {
    const last = Math.floor((total - 1) / PAGE) * PAGE;
    const offset = d > 0 ? (base + hits.length < total ? base + hits.length : 0) : (base > 0 ? base - PAGE : last);
    if (offset !== base && !await fetchHits(offset)) return;
    i = d > 0 ? 0 : hits.length - 1;
  }
  index = i;
  await go(d < 0);
}
async function go(fromEnd = false) {
  const mine = ++goSeq;
  clearMarks(); marks = []; cur = 0;
  showCount();
  const id = hits[index];
  try { if (!await revealMessage(id, () => mine === goSeq)) return; } catch (e) { if (mine === goSeq) showCount(e); return; }
  // A tool result has no row of its own: it sits in the row of its action (#134), found by data-result-id.
  const el = $('messages').querySelector(`[data-id="${id}"], [data-result-id="${id}"]`);
  if (!el) return;
  // Unfold first: unfolding sets the text again, which would drop marks made before (#143).
  unfoldInside(el);
  const marked = () => (el === st.live ? [] : markIn(el)); // a message that is still streaming changes under the marks
  marks = marked();
  if (!marks.length && showAll(el)) marks = marked();
  counts.set(id, marks.length || 1);
  cur = fromEnd ? Math.max(0, marks.length - 1) : 0;
  showMark();
}

export function openFind() {
  if (!bar) build();
  if (!isOpen()) wasFocused = document.activeElement;
  bar.classList.remove('hidden');
  input.focus(); input.select();
  // Closing dropped the hits: search the word that is still in the field again, so Enter works (#834).
  if (!total && input.value.trim()) runSearch().catch(showCount);
}
export function close() {
  if (!isOpen()) return;
  clearTimeout(timer); seq++; goSeq++;
  clearMarks();
  bar.classList.add('hidden');
  hits = []; total = 0; marks = []; cur = 0; counts.clear();
  (wasFocused?.isConnected ? wasFocused : $('text'))?.focus?.({ preventScroll: true });
}

register({ id: 'chat.find', title: 'Find in this chat', group: 'Chat', keys: 'Ctrl+F', pages: ['chat'], run: openFind, skip: () => isOpen() && document.activeElement === input });
registerEscape('find', isOpen, close);
document.addEventListener('steward:chat-open', close); // the hits belong to the chat that was open
$('action-find')?.addEventListener('click', () => { $('actions-list').classList.add('hidden'); openFind(); });
