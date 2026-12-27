// Long user messages are folded to about FOLD_LINES lines with a fade and a Show more/less toggle.
// Folding only happens when it hides several lines (measured once the element has a size); the open state is kept per
// message id in sessionStorage; above SLICE_OVER characters only a slice is in the DOM until the message is expanded.
// Copy always copies the whole text, so a user never ends up with the slice.
import { t } from './language.js';

const FOLD_LINES = 10;
const MIN_HIDDEN_LINES = 4; // folding that hides fewer lines than this is just an annoyance
const SLICE_OVER = 20000;
const SLICE_LENGTH = 10000;
const KEY = (id) => `steward-unfold-${id}`;
const stored = (id) => { try { return sessionStorage.getItem(KEY(id)) === '1'; } catch { return false; } };
const remember = (id, open) => { try { if (open) sessionStorage.setItem(KEY(id), '1'); else sessionStorage.removeItem(KEY(id)); } catch { /* private mode */ } };

// Sets the message text in `content` (the .content element of a user message) and adds the fold controls after it.
export function foldUserText(content, b) {
  const text = b.text;
  const sliced = text.length > SLICE_OVER;
  let open = stored(b.id);
  const show = () => {
    // Do not cut a surrogate pair in half.
    let cut = SLICE_LENGTH; if (/[\uD800-\uDBFF]/.test(text[cut - 1])) cut--;
    content.textContent = sliced && !open ? `${text.slice(0, cut)}…` : text;
  };
  show();
  if (!sliced && text.split('\n').length < MIN_HIDDEN_LINES + FOLD_LINES && text.length < 600) return; // cheap exit: cannot be long
  const row = document.createElement('div'); row.className = 'fold-row hidden';
  const toggle = document.createElement('button'); toggle.type = 'button'; toggle.className = 'fold-toggle';
  row.append(toggle); // Copy lives in the message action row (chat-messages.js), whether or not the message is folded
  content.after(row);
  content.dataset.collapsible = ''; content.classList.add('foldable'); // fixed line height, so 15em = 10 lines
  const apply = () => {
    content.classList.toggle('folded', !open);
    toggle.textContent = open ? t('Show less') : t('Show more');
    toggle.setAttribute('aria-expanded', String(open));
    show();
  };
  const setOpen = (v) => { open = v; remember(b.id, v); apply(); };
  toggle.addEventListener('click', () => setOpen(!open));
  content.addEventListener('steward:expand', () => { if (!open) setOpen(true); });
  // Enough line breaks: fold now. Messages far off screen are skipped by content-visibility and have no size to
  // measure yet, and folding at once also avoids a jump when they scroll into view.
  if (sliced || text.split('\n').length >= FOLD_LINES + MIN_HIDDEN_LINES) { row.classList.remove('hidden'); apply(); return; }
  // Few line breaks but long lines: measure once, when the element is laid out: fold only if it hides at least MIN_HIDDEN_LINES lines.
  const watcher = new ResizeObserver(() => {
    if (!content.clientHeight) return;
    watcher.disconnect();
    const was = content.classList.contains('folded');
    content.classList.remove('folded');
    const line = parseFloat(getComputedStyle(content).lineHeight) || 20;
    const lines = content.scrollHeight / line;
    if (sliced || lines >= FOLD_LINES + MIN_HIDDEN_LINES) { row.classList.remove('hidden'); apply(); }
    else if (was) content.classList.remove('folded');
  });
  watcher.observe(content);
}
