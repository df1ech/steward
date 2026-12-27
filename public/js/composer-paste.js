// Long pastes become a text attachment "pasted-text.txt" with a "Paste as text" undo (#100).
// Own hook next to chat-attachments.js (files and screenshots stay there); text pastes only come here.
import { t } from './language.js';
import { $, st } from './chat-core.js';
import { showAttachments } from './chat-attachments.js';
import { toast } from './issue.js';
import { isLongPaste, pasteName, toBase64, PASTE_MAX_BYTES } from './composer-paste-logic.js';
import { cleanHidden } from './hidden-chars.js';

const MAX_ATTACHMENTS = 10; // same limit as chat-attachments.js; when full the paste stays text
const UNDO_MS = 12000;

function pasteLong(e) {
  if (e.defaultPrevented || e.clipboardData?.files?.length || !$('permission').classList.contains('hidden')) return;
  const text = e.clipboardData?.getData('text/plain');
  // Text with hidden Unicode belongs to paste-clean.js (#149), which filters it inline: never attach it unfiltered.
  if (!isLongPaste(text) || cleanHidden(text).removed || st.attachments.length >= MAX_ATTACHMENTS) return;
  const { data, size } = toBase64(text);
  if (size > PASTE_MAX_BYTES) return;
  e.preventDefault();
  const field = /** @type {HTMLTextAreaElement} */ ($('text'));
  const at = field.selectionStart;
  const b = { name: pasteName(st.attachments.map((x) => x.name)), type: 'text/plain', size, data, example: null };
  st.attachments.push(b); showAttachments();
  toast(t('Long paste added as an attachment.'), {
    label: t('Paste as text'), ms: UNDO_MS,
    onClick: () => {
      if (!st.attachments.includes(b)) return; // already removed by hand
      st.attachments = st.attachments.filter((x) => x !== b); showAttachments();
      field.setRangeText(text, at, at, 'end'); field.dispatchEvent(new Event('input')); field.focus();
    },
  });
}

$('text').addEventListener('paste', pasteLong);
