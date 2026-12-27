// Composer input layer: hidden Unicode in pasted or dropped text is removed (hidden-chars.js) and a notice says what
// went; "Paste original" puts the unfiltered text back in place of the last inserted piece. Only the text field of the
// composer is filtered: sent and stored messages are never touched.
import { t } from './language.js';
import { $ } from './chat-core.js';
import { KINDS, cleanHidden, insertedRange } from './hidden-chars.js';

const KIND_NAME = { tag: 'tag character', selector: 'variation selector', 'zero-width': 'zero-width character', bidi: 'bidi override', control: 'control character' };
let last = null; // { start, length, original, value }: the last filtered piece, valid while the field still has `value`
let own = false; // our own edit: not "the user edited the field another way"
let beforeDrop = null;
const composer = () => /** @type {HTMLTextAreaElement} */ ($('text'));

// The notice is about the text pasted in the chat that was open.
document.addEventListener('steward:chat-open', () => clearPasteNotice());

export function clearPasteNotice() {
  last = null;
  const el = $('paste-notice');
  el.classList.add('hidden'); el.replaceChildren();
}

function insert(start, end, text) {
  const field = composer();
  own = true;
  try { field.setRangeText(text, start, end, 'end'); field.dispatchEvent(new Event('input', { bubbles: true })); } finally { own = false; }
}

function showNotice(r) {
  const el = $('paste-notice');
  const kinds = KINDS.filter((k) => r.kinds[k]).map((k) => t(KIND_NAME[k])).join(', ');
  const text = document.createElement('span');
  text.textContent = r.removed === 1 ? t('Removed 1 hidden character ({kinds})', { kinds }) : t('Removed {n} hidden characters ({kinds})', { n: r.removed, kinds });
  const original = document.createElement('button'); original.type = 'button'; original.className = 'copy'; original.textContent = t('Paste original');
  original.addEventListener('click', () => {
    const field = composer();
    // Only while the field is still as we left it, otherwise the saved position no longer fits.
    if (last && field.value === last.value) insert(last.start, last.start + last.length, last.original);
    clearPasteNotice(); field.focus();
  });
  const close = document.createElement('button'); close.type = 'button'; close.className = 'copy close'; close.textContent = '✕'; close.title = t('Close'); close.setAttribute('aria-label', t('Close'));
  close.addEventListener('click', clearPasteNotice);
  el.replaceChildren(text, original, close);
  el.classList.remove('hidden');
}

// Replaces [start, end) of the field by the cleaned text and shows the notice; false when nothing was hidden.
function filtered(start, end, original) {
  const r = cleanHidden(original);
  if (!r.removed) return false;
  insert(start, end, r.text);
  last = { start, length: r.text.length, original, value: composer().value };
  showNotice(r);
  return true;
}

const field = composer();
field.addEventListener('paste', (e) => {
  // Files go to the attachments (chat-attachments.js); only plain text is filtered here.
  if (!e.clipboardData || e.clipboardData.files?.length) return;
  const original = e.clipboardData.getData('text/plain');
  if (!original || !cleanHidden(original).removed) return; // ordinary paste; its input event clears an old notice
  e.preventDefault();
  filtered(field.selectionStart, field.selectionEnd, original);
});
field.addEventListener('beforeinput', (e) => { beforeDrop = e.inputType === 'insertFromDrop' ? field.value : null; });
field.addEventListener('input', (/** @type {InputEvent} */ e) => {
  if (own) return;
  if (e.inputType === 'insertFromDrop' && beforeDrop !== null) {
    // The browser already inserted the dropped text; find it by comparing with the value before.
    const { start, end } = insertedRange(beforeDrop, field.value);
    beforeDrop = null;
    if (filtered(start, end, field.value.slice(start, end))) return;
  }
  clearPasteNotice();
});
