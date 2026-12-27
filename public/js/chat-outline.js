// Outline of the open chat: a side panel with every message the user wrote, to jump through a long chat.
// The list comes from the server (/api/conversations/:id/outline), so it also covers messages that are not loaded yet;
// those are reached through open(id, to), which loads older pages until the message is there (bounded).
import { api } from './api.js';
import { t } from './language.js';
import { $, act, hourMin, showError, st } from './chat-core.js';
import { setActions } from './chat-head.js';
import { jumpTo } from './chat-open.js';

const PHONE = matchMedia('(max-width: 700px)');
const panel = $('outline');
const closeOutline = () => panel.classList.add('hidden');

function item(x) {
  const li = document.createElement('li');
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'outline-item'; b.dataset.id = String(x.id);
  const time = Object.assign(document.createElement('span'), { className: 'outline-time', textContent: hourMin(x.time) });
  const text = Object.assign(document.createElement('span'), { className: 'outline-text', textContent: x.text || '…' });
  b.append(time, text);
  if (x.wrote) b.append(Object.assign(document.createElement('span'), { className: 'outline-wrote', textContent: '✎', title: t('Something was changed in this turn') }));
  b.addEventListener('click', () => {
    if (!jumpTo(x.id, false)) act.open(st.conversation, x.id).catch(showError);
    if (PHONE.matches) closeOutline(); // on a phone the panel covers the chat
  });
  li.append(b);
  return li;
}

export async function showOutline() {
  if (!st.conversation) { alert(t('Open a chat first.')); return; }
  const id = st.conversation;
  const r = await api('GET', `/api/conversations/${id}/outline`);
  if (id !== st.conversation) return;
  const list = $('outline-list');
  list.replaceChildren(...r.items.map(item));
  if (!r.items.length) list.append(Object.assign(document.createElement('li'), { className: 'sub', textContent: t('No messages from you yet.') }));
  if (r.cut) list.prepend(Object.assign(document.createElement('li'), { className: 'sub', textContent: t('Only the newest messages are listed.') }));
  panel.dataset.chat = id;
  panel.classList.remove('hidden');
  panel.scrollTop = panel.scrollHeight; // the newest message is the one usually wanted
}

$('action-outline').addEventListener('click', () => { setActions(false); showOutline().catch(showError); });
$('outline-close').addEventListener('click', closeOutline);
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.defaultPrevented || panel.classList.contains('hidden')) return;
  e.preventDefault(); closeOutline();
});
// Another chat: its outline would be a different one.
new MutationObserver(() => { if (panel.dataset.chat !== st.conversation) closeOutline(); })
  .observe($('messages'), { childList: true });
