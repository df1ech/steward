// Fork and rewind tree of a chat (#110): title, first prompt and cost per node; a click opens the chat.
import { t, loc } from './language.js';
import { api } from './api.js';
import { registerEscape } from './commands.js';
import { $, act, errorText, paragraph, st, titleOf } from './chat-core.js';
import { latest } from './util.js';

const WINDOW = 'fork-tree';
const closeTree = () => $(WINDOW).classList.add('hidden');
$(WINDOW).querySelector('.close').addEventListener('click', closeTree);
$(WINDOW).addEventListener('click', (e) => { if (e.target === $(WINDOW)) closeTree(); });
registerEscape('dialogs', () => !$(WINDOW).classList.contains('hidden'), closeTree);

function nodeEl(n, kids) {
  const li = document.createElement('li');
  const a = document.createElement('a'); a.href = `/#g=${n.id}`; a.className = 'fork-node' + (n.current ? ' current' : '');
  a.textContent = `${n.parent ? '🔀 ' : ''}${titleOf(n.title)}`;
  a.addEventListener('click', (e) => { e.preventDefault(); closeTree(); act.open(n.id); });
  li.append(a, paragraph(`${n.firstPrompt || '-'} · $${Number(n.cost).toFixed(2)} · ${new Date(n.created).toLocaleDateString(loc())}`, 'sub'));
  if (n.atText) li.append(paragraph(t('Forked at: "{x}"', { x: n.atText }), 'sub'));
  for (const w of n.rewinds) li.append(paragraph(t('↩ Rewound to before "{x}" ({n} messages removed)', { x: w.text || '', n: w.removed }), 'sub'));
  if (kids.length) { const ul = document.createElement('ul'); ul.className = 'fork-tree-list'; ul.append(...kids); li.append(ul); }
  return li;
}
const opening = latest(); // a slow tree of another chat must not end up in this window (#861)
export async function openForkTree() {
  const current = opening();
  const el = $('fork-tree-content'); el.replaceChildren(paragraph(t('Loading...')));
  $(WINDOW).classList.remove('hidden');
  let r;
  try { r = await api('GET', `/api/conversations/${st.conversation}/fork-tree`); } catch (e) { if (current()) el.replaceChildren(paragraph(errorText(e))); return; }
  if (!current()) return;
  const ids = new Set(r.nodes.map((n) => n.id));
  const kidsOf = (id) => r.nodes.filter((n) => n.parent === id).map((n) => nodeEl(n, kidsOf(n.id)));
  const roots = r.nodes.filter((n) => !n.parent || !ids.has(n.parent)).map((n) => nodeEl(n, kidsOf(n.id)));
  el.replaceChildren();
  if (r.nodes.length < 2 && !r.nodes[0]?.rewinds.length) el.append(paragraph(t('This chat has no forks or rewinds yet.')));
  const ul = document.createElement('ul'); ul.className = 'fork-tree-list'; ul.append(...roots); el.append(ul);
  if (r.truncated) el.append(paragraph(t('Only the first nodes are shown.')));
}
