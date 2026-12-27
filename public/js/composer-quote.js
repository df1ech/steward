// Quote a selection of the chat: a small bar appears at the selection with Quote (into the input as "> "), Side question
// (/aside with the quote) and New chat (new chat with the quote in the input) (#96). Logic in composer-logic.js.
import { t } from './language.js';
import { $, st, touch } from './chat-core.js';
import { setComposer } from './chat-draft.js';
import { open } from './chat-open.js';
import { field } from './composer-field.js';
import { insertAt, quoteBlock } from './composer-logic.js';

let bar = null, quoted = '';

function selectedText() {
  const sel = getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const box = $('messages');
  const range = sel.getRangeAt(0);
  if (!box.contains(range.commonAncestorContainer)) return null;
  const text = String(sel);
  return text.trim() ? { text, rect: range.getBoundingClientRect() } : null;
}
function hide() { if (bar) bar.classList.add('hidden'); }
function button(label, title, fn) {
  const b = document.createElement('button');
  b.type = 'button'; b.textContent = label; b.title = title;
  b.addEventListener('pointerdown', (e) => e.preventDefault()); // keeps the selection
  b.addEventListener('click', () => { const q = quoteBlock(quoted); hide(); getSelection()?.removeAllRanges(); if (q) fn(q); });
  return b;
}
function build() {
  bar = document.createElement('div');
  bar.id = 'quote-bar'; bar.className = 'quote-bar hidden'; bar.setAttribute('role', 'toolbar'); bar.setAttribute('aria-label', t('Quote selection'));
  bar.append(
    button(t('❝ Quote'), t('Put the selection in the input as a quote'), (q) => {
      const f = field(); const r = insertAt(f.value, f.selectionStart, q);
      f.value = r.value; f.dispatchEvent(new Event('input')); f.focus(); f.setSelectionRange(r.caret, r.caret);
    }),
    button(t('Side question'), t('Ask a side question about the selection'), (q) => {
      setComposer(`/aside ${q}\n\n`, { before: true });
    }),
    button(t('New chat'), t('Start a new chat with the selection'), async (q) => {
      await open(null);
      setComposer(`${q}\n\n`);
    }),
  );
  document.body.append(bar);
}
function place() {
  const s = selectedText();
  if (!s || st.forkOnlyRead) { hide(); return; }
  if (!bar) build();
  quoted = s.text;
  bar.classList.remove('hidden');
  const w = bar.offsetWidth, h = bar.offsetHeight, pad = 6;
  // On a touch screen the selection handles and the system menu sit above/under the text: go below the handles.
  const below = touch || s.rect.top < h + 2 * pad;
  const top = below ? s.rect.bottom + (touch ? 28 : pad) : s.rect.top - h - pad;
  const left = Math.max(pad, Math.min(s.rect.left + s.rect.width / 2 - w / 2, innerWidth - w - pad));
  bar.style.top = `${Math.max(pad, Math.min(top, innerHeight - h - pad))}px`;
  bar.style.left = `${left}px`;
}

export function initQuote() {
  let timer = null;
  document.addEventListener('selectionchange', () => { clearTimeout(timer); timer = setTimeout(place, 150); });
  $('messages').addEventListener('scroll', hide, { passive: true });
}
