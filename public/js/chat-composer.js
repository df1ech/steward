// Composer: send, stop, slash menu, own commands.
import { t } from './language.js';
import { api } from './api.js';
import { trackViewport } from './viewport.js';
import { compactComposer } from './composer.js';
import { $, $field, busy, growth, showError, st, touch } from './chat-core.js';
import { sendText } from './chat-send.js';
import { hideSlash, matchOwnCommand, ownCommand, showSlash, slashKey } from './chat-slash.js';
import { showAttachments, attachmentsBack, rememberSent } from './chat-attachments.js';
import { readDraft, saveDraft } from './chat-draft.js';
import { changeLevel } from './chat-status.js';
import { toast } from './issue.js';
import { showPermission } from './chat-permission.js';
import { closeBig } from './composer-big.js';
import { clearPasteNotice } from './paste-clean.js';
import { hideMention, mentionInput, mentionKey } from './composer-mention.js';
import { historyKey } from './composer-history.js';
import { initQuote } from './composer-quote.js';
import './composer-paste.js';
import './composer-voice.js';
import { chatRefKey } from './composer-chatref.js';

const BLUR_HIDE_MS = 150;

async function send() {
  if (st.forkOnlyRead) return; // A fork subchat is read-only
  const text = $field('text').value.trim();
  if (st.attachments.some((b) => !b.data)) { alert(t('One moment: the attachments are still being prepared.')); return; }
  const along = st.attachments;
  if (!text && !along.length) return;
  clearPasteNotice(); // the pasted text is sent now; "Paste original" no longer applies
  const chat = st.conversation; // the message is for this chat, whatever is open when it arrives (#429)
  // Steward's own commands (/aside, /plan, ...) do not go to Claude.
  const own = along.length ? null : matchOwnCommand(text);
  let message = text;
  const typed = $field('text').value;
  if (own) {
    if (commandRunning) return; // a second Enter while the level changes must not send it twice (#707)
    commandRunning = true;
    try { message = await runOwn(...own, chat); } finally { commandRunning = false; }
    if (message === null) return;
  }
  // Only what is being sent leaves the box, and only the box of its own chat: a command waits for the server, and
  // meanwhile the user may have typed on, attached a file or opened another chat (#707).
  if (st.conversation === chat) {
    emptyOfSent(typed);
    st.attachments = st.attachments.filter((b) => !along.includes(b)); showAttachments();
  }
  $field('send').disabled = true;
  try { await sendText(message, along.map(({ name, type, data }) => ({ name, type, data })), { target: chat, typed: text }); rememberSent(along); if (st.reportDelay) { st.reportDelay = null; showPermission(); } }
  catch (e) { showError(e); giveBack(e.chat || chat, message, along); }
  finally { $field('send').disabled = !!st.forkOnlyRead; }
}

// A failed send: text and attachments go back to their own chat, together with what was typed there since (#430).
function giveBack(chat, text, along) {
  const here = (chat || '') === (st.conversation || '');
  const since = here ? $field('text').value : readDraft(chat);
  const both = [text, since.trim() && since.trim() !== text ? since : ''].filter(Boolean).join('\n\n');
  if (here) { $field('text').value = both; $('text').dispatchEvent(new Event('input')); } else saveDraft(chat, both);
  attachmentsBack(chat, along);
}

let commandRunning = false;
function emptyOfSent(typed) {
  const now = $field('text').value;
  if (now !== typed) {
    if (now.startsWith(typed)) { $field('text').value = now.slice(typed.length).trimStart(); $('text').dispatchEvent(new Event('input')); }
    return;
  }
  $field('text').value = ''; growth(); closeBig(false); hideSlash();
  // On a touch screen the keyboard folds away after sending and the input bar goes back down (compact).
  if (matchMedia('(pointer: coarse)').matches) $('text').blur();
}
function emptyComposer() { $field('text').value = ''; $('text').dispatchEvent(new Event('input')); closeBig(false); hideSlash(); }
// One of Steward's own commands typed in the composer (#437). → the text to send to Claude after it, or null.
const LEVEL_COMMANDS = ['plan', 'ask', 'read'];
async function runOwn(name, rest, chat) {
  const more = rest.trim();
  if (!more) { emptyComposer(); ownCommand(name); return null; }
  if (LEVEL_COMMANDS.includes(name)) return (await changeLevel(name)) ? more : null; // the level first, then the message
  if (name === 'aside') {
    const typed = $field('text').value;
    if (await ownCommand(name, rest) && st.conversation === chat && $field('text').value === typed) emptyComposer();
    return null;
  }
  toast(t('/{n} takes no text behind it: nothing was done, your text is still in the input.', { n: name }));
  return null;
}

async function stop() {
  if (!st.conversation || !busy()) return;
  // Open requests stay on screen until the server says they are gone (permission-gone): a failed stop leaves them (#439).
  await api('POST', `/api/conversations/${st.conversation}/stop`, {}).catch(showError);
}

// Android app: page height = visible viewport, so neither the navigation buttons nor the keyboard cover the input.
trackViewport();
compactComposer($('input'), $('text'));
$('text').addEventListener('input', () => { growth(); showSlash(); mentionInput(); });
$('text').addEventListener('blur', () => setTimeout(() => { hideSlash(); hideMention(); }, BLUR_HIDE_MS));
$('text').addEventListener('keydown', (e) => {
  if (slashKey(e) || mentionKey(e) || historyKey(e) || chatRefKey(e)) return;
  // Ctrl+Enter also sends on a touch device with a keyboard, and in the large editor where Enter is a line break on the phone.
  if (e.key === 'Enter' && !e.shiftKey && (!touch || e.ctrlKey || e.metaKey) && !e.isComposing) { e.preventDefault(); send(); }
});
$('input').addEventListener('submit', (e) => { e.preventDefault(); send(); });
initQuote();
$('stop').addEventListener('click', stop);
// A selection inside a text field (the input, a deny reason, "Other", search …) is not in getSelection() in every browser
// (#849). Number and e-mail fields have no selection positions at all: with text in them the keys are left to the browser.
function selectedInField(el) {
  if (!el?.matches?.('input, textarea')) return false;
  const f = /** @type {HTMLInputElement} */ (el);
  if (f.type === 'number' || f.type === 'email') return f.value !== '';
  return f.selectionStart !== f.selectionEnd;
}
document.addEventListener('keydown', (e) => {
  // Ctrl-C stops the running task, unless text is selected for copying.
  if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'c') {
    if (!selectedInField(document.activeElement) && !String(getSelection()).length && busy()) { e.preventDefault(); stop(); }
  }
});
