// Sending text to the conversation: run a command, send a message, create the conversation on first use.
import { tIn, adviceLanguage, language as uiLanguage } from './language.js';
import { api } from './api.js';
import { act, st } from './chat-core.js';
import { adoptNewDraft, draftSent } from './chat-draft.js';
import { followNow } from './chat-follow.js';

// The prompt follows the language of the last own message in this chat (not the interface language); earlier
// "Run" prompts do not count. Cannot tell: the interface language.
const RUN = 'Run this command. Decide yourself which machine it belongs on (via SSH as usual if it is not local); the permission dialog then shows me the target machine.';
function chatLanguage() {
  const own = [...document.querySelectorAll('#messages .message.user > .content')].reverse();
  for (const el of own) {
    const x = el.textContent || '';
    if (x.startsWith(tIn('nl', RUN)) || x.startsWith(tIn('en', RUN))) continue;
    const r = adviceLanguage(x);
    if (r) return r;
  }
  return null;
}
export async function run(cmd) {
  const text = tIn(chatLanguage() || uiLanguage(), RUN)
    + `\n\n\`\`\`bash\n${cmd}\n\`\`\``;
  await sendText(text);
}

// → the id of the open chat, or of a chat made now. It is only opened if the user did not move to another chat while it
// was being made; the caller uses the returned id, never st.conversation after an await (#429). Whoever asks while it
// is being made shares that one request (#845), until another chat (or a new empty one) is opened.
let making = null;
document.addEventListener('steward:chat-open', (e) => { if (!(/** @type {CustomEvent} */ (e).detail.keep)) making = null; });
export function newConversationIfNeeded() {
  if (st.conversation) return Promise.resolve(st.conversation);
  if (making) return making;
  const mine = createChat(() => making === mine).finally(() => { if (making === mine) making = null; });
  making = mine;
  return mine;
}
async function createChat(stillWanted) {
  await null; // `making` is set before the check can run
  const { id } = await api('POST', '/api/conversations', { level: st.level, model: st.model || '', effort: st.effort || '' });
  if (!st.conversation && stillWanted()) { await act.open(id, null, { keep: true }); adoptNewDraft(id); }
  return id;
}

// A send that failed keeps its client id: sending the same text again is a retry, so the server answers with the
// first result if the message had arrived after all (a lost response) instead of sending it twice. One id per message:
// with two under way the success of one must not take the id of the other (#850).
const attempts = new Map();
const MAX_ATTEMPTS = 20;
// getRandomValues also exists on a page that is not a secure context (randomUUID does not).
const newId = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
// What tells two attachments apart: name, size and a short hash (FNV-1a) of the content (#596).
function fingerprint({ name, data = '' }) {
  let h = 0x811c9dc5;
  for (let i = 0; i < data.length; i++) h = Math.imul(h ^ data.charCodeAt(i), 0x01000193);
  return `${name}:${data.length}:${h >>> 0}`;
}
// target = the chat the message is for, taken when the user sent it (null = a new chat). typed = what stood in the input
// field, when the message comes from there: that draft is now sent (#591). An error carries the chat in `chat`.
export async function sendText(text, attachments = [], { target = st.conversation, typed = null } = {}) {
  followNow();
  const id = target || await newConversationIfNeeded();
  const key = JSON.stringify([id, text, attachments.map(fingerprint)]);
  const clientId = attempts.get(key) || newId();
  attempts.set(key, clientId);
  if (attempts.size > MAX_ATTEMPTS) attempts.delete(attempts.keys().next().value);
  try {
    await api('POST', `/api/conversations/${id}/message`, { text, attachments, clientId, fromDraft: typed !== null });
  } catch (e) { e.chat = id; throw e; }
  attempts.delete(key);
  if (typed !== null) draftSent(id, typed, target);
}
