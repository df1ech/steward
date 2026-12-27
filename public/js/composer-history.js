// Up-arrow recall of earlier prompts of this chat in the composer (#97). Logic in composer-logic.js.
import { growth, st } from './chat-core.js';
import { messageOf } from './chat-resend.js';
import { field } from './composer-field.js';
import { createHistory, historyWanted } from './composer-logic.js';

const history = createHistory();
let shown = null, forChat = null;

// The user messages of the open chat, oldest first, no neighbouring duplicates. The text comes from the message itself: a
// very long one is only partly in the page (#601).
function prompts() {
  const list = [];
  for (const el of document.querySelectorAll('#messages .message.user > .content')) {
    const text = String(messageOf(el.parentElement)?.text ?? el.textContent);
    if (text.trim() && list[list.length - 1] !== text) list.push(text);
  }
  return list;
}
function put(value) {
  const input = field();
  shown = value; input.value = value; growth();
  input.setSelectionRange(value.length, value.length);
}
// True when the key was used.
export function historyKey(e) {
  if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return false;
  const input = field();
  if (forChat !== st.conversation || (history.active() && input.value !== shown)) { history.reset(); shown = null; forChat = st.conversation; }
  if (!historyWanted(e, input.value, input.selectionStart, input.selectionEnd, history.active())) return false;
  const list = prompts();
  const v = e.key === 'ArrowUp' ? history.up(input.value, list) : history.down(list);
  if (v === null) return false;
  e.preventDefault(); put(v);
  return true;
}
