// @ in the composer: pick one of your chats; inserts [title](steward:chat/<id>) so Claude can look at it with the
// chat_info tool (#99). The list is /api/conversations, which only holds the chats this user may see.
import { api } from './api.js';
import { t, shownTitle } from './language.js';
import { $, st } from './chat-core.js';
import { applyChatRef, chatRefAt, filterChats } from './composer-chatref-logic.js';

const LIST_MS = 30000; // reload the chat list at most this often
let chats = [], loaded = 0, shown = [], choice = 0, at = null;

async function load() {
  if (Date.now() - loaded < LIST_MS) return;
  loaded = Date.now();
  try { chats = (await api('GET', '/api/conversations?view=active')).conversations || []; } catch { loaded = 0; }
}

function menu() {
  let el = $('chatref');
  if (!el) {
    el = document.createElement('div'); el.id = 'chatref'; el.className = 'slash hidden'; el.setAttribute('role', 'listbox'); el.setAttribute('aria-label', t('Chats'));
    $('slash').after(el);
  }
  return el;
}

export function hideChatRef() { shown = []; at = null; $('chatref')?.classList.add('hidden'); }

function draw() {
  const el = menu();
  el.replaceChildren();
  shown.forEach((c, i) => {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'slash-item' + (i === choice ? ' chosen' : ''); b.setAttribute('role', 'option');
    const n = document.createElement('span'); n.className = 'name'; n.textContent = shownTitle(c.title);
    b.append(n);
    b.addEventListener('mousedown', (e) => { e.preventDefault(); pick(c); });
    el.append(b);
  });
  el.classList.toggle('hidden', !shown.length);
}

function pick(chat) {
  const field = /** @type {HTMLTextAreaElement} */ ($('text'));
  const r = applyChatRef(field.value, at, field.selectionStart, chat);
  field.value = r.value; field.setSelectionRange(r.caret, r.caret);
  hideChatRef(); field.dispatchEvent(new Event('input')); field.focus();
}

export async function updateChatRef() {
  // The path/machine menu of the other composer extension owns '@' when it is open; this one waits for it.
  // (queried, not looked up by id: the element only exists where that extension is merged in)
  if (document.querySelector('#mention:not(.hidden)')) { hideChatRef(); return; }
  const field = /** @type {HTMLTextAreaElement} */ ($('text'));
  at = field.selectionStart === field.selectionEnd ? chatRefAt(field.value, field.selectionStart) : null;
  if (!at) { hideChatRef(); return; }
  await load();
  if (!at) return;
  shown = filterChats(chats, at.query, st.conversation); choice = 0;
  draw();
}

// → true when the key was for this menu.
export function chatRefKey(e) {
  if (!shown.length || e.isComposing || e.ctrlKey || e.altKey || e.metaKey) return false;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { choice = (choice + (e.key === 'ArrowDown' ? 1 : shown.length - 1)) % shown.length; draw(); e.preventDefault(); return true; }
  if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pick(shown[choice]); return true; }
  if (e.key === 'Escape') { hideChatRef(); e.preventDefault(); return true; }
  return false;
}

$('text').addEventListener('input', updateChatRef);
$('text').addEventListener('blur', () => setTimeout(hideChatRef, 150));
