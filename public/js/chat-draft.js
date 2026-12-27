// Drafts per chat, kept on the server (desktop ↔ phone) and mirrored in localStorage for an instant restore.
import { api } from './api.js';
import { $, st } from './chat-core.js';

export const input = () => /** @type {HTMLTextAreaElement} */ ($('text'));

const DEBOUNCE_MS = 800;
const local = (id) => `steward-draft-${id || 'new'}`; // a chat that does not exist yet has its draft here only
let timer = null;
let restoring = false; // the field is filled by restoreDraft: that is not typing

// The local copy: { text, at = when it was typed }. An empty text is kept too (sent or erased), so it can win over an
// older one. A copy of before 1.90 is the bare text and counts as old.
function read(id) {
  let raw = null;
  try { raw = localStorage.getItem(local(id)); } catch { /* no storage */ }
  if (raw === null) return null;
  try { const d = JSON.parse(raw); if (typeof d?.text === 'string' && typeof d.at === 'number') return d; } catch { /* bare text */ }
  return { text: raw, at: 0 };
}
const store = (id, text, at = Date.now()) => { try { localStorage.setItem(local(id), JSON.stringify({ text, at })); } catch { /* no storage */ } };
const send = (id, d) => api('PUT', `/api/conversations/${id}/draft`, { text: d.text, age: Math.max(0, Date.now() - d.at) }).catch(() => {});

function fill(field, text) {
  field.value = text;
  restoring = true;
  try { field.dispatchEvent(new Event('input')); } finally { restoring = false; }
}

// The input field changed: mirror at once, send to the server after a pause.
input().addEventListener('input', () => {
  const id = st.conversation, text = input().value;
  if (restoring) return;
  const d = { text, at: Date.now() };
  store(id, d.text, d.at);
  if (!id) return;
  clearTimeout(timer);
  timer = setTimeout(() => send(id, d), DEBOUNCE_MS);
});

// A chat was opened: put the newest draft (this device or the server) in the field, unless the user is already typing.
export async function restoreDraft(id) {
  const field = input();
  const mine = read(id);
  if (mine?.text && !field.value) fill(field, mine.text);
  if (!id) return;
  const shown = field.value;
  try {
    const d = await api('GET', `/api/conversations/${id}/draft`);
    if (id !== st.conversation || field.value !== shown) return;
    const serverWins = !mine || (Number.isFinite(d.age) && d.age <= Date.now() - mine.at);
    if (!serverWins) { if (mine) send(id, mine); return; } // typed here while the server could not be reached
    if (shown && shown !== mine?.text) return; // text put there by something else (fork, handoff)
    const text = d.text || '';
    if (text || mine) store(id, text, Date.now() - (d.age || 0));
    if (text !== shown) fill(field, text);
  } catch { /* offline: the local copy has to do */ }
}

// Another chat is opening (#258): keep the text typed for the chat that was open, then empty the field, so the new chat
// shows (and later saves) only its own draft instead of the old text. A chat that does not exist yet (prevId null) keeps
// its text as it is typed (#431).
export function leaveDraft(prevId) {
  const field = input();
  if (prevId) {
    const text = field.value, mine = read(prevId);
    clearTimeout(timer);
    if (mine || text) { // unchanged text keeps its time: leaving a chat does not make an old draft new
      const d = mine?.text === text ? mine : { text, at: Date.now() };
      store(prevId, d.text, d.at);
      send(prevId, d);
    }
  }
  field.value = '';
  field.style.height = '';
}

// Before the page goes to the login (#473): keep the field as the draft of its chat (also of a chat that does not exist yet).
addEventListener('steward:login', () => { if (input().value) store(st.conversation, input().value); });

export const readDraft = (id) => read(id)?.text || '';
// Sets the draft of a chat that is not on screen (a failed send, dictation).
export function saveDraft(id, text) {
  const d = { text, at: Date.now() };
  store(id, d.text, d.at);
  if (id) send(id, d);
}
// The chat was just made for what is in the composer: the draft of "a new chat" is now the draft of this one.
export function adoptNewDraft(id) {
  store(null, '');
  if (input().value) saveDraft(id, input().value);
}

// Text that a button or shortcut puts in the composer is added to what is typed there, never instead of it (#592), and
// is saved as a draft. before = the text goes in front of the typed text (a command such as '/aside ').
export function setComposer(text, { before = false } = {}) {
  const field = input(), typed = field.value;
  let value = text;
  if (typed.trim() && typed !== text) {
    if (!before) value = `${typed.replace(/\s+$/, '')}\n\n${text}`;
    else value = typed.startsWith(text) ? typed : text + typed;
  }
  field.value = value;
  field.dispatchEvent(new Event('input'));
  field.focus();
  field.setSelectionRange(value.length, value.length);
}

// The composer's text (typed) was sent to this chat (from = the chat it was typed for, null = a new chat). Text typed since then
// stays the draft; the server emptied its copy, so it gets it again.
export function draftSent(id, text, from = id) {
  if (!from && read(null)?.text.trim() === text.trim()) store(null, '');
  const d = read(id);
  if (d?.text.trim() && d.text.trim() !== text.trim()) { send(id, d); return; }
  clearTimeout(timer); store(id, '');
}
