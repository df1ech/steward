// Large editor: the same textarea as a fixed overlay (body.composer-big), for long prompts. Draft, attachments and
// slash menu stay as they are; Esc, the ⤢ button or Alt+M restore the normal composer, and so does sending.
// On the phone the overlay is as high as the visible screen (--height, set by viewport.js), so the keyboard
// never covers the text.
import { t } from './language.js';
import { $, growth } from './chat-core.js';
import { register, registerEscape } from './commands.js';

let returnTo = null;
export const bigOpen = () => document.body.classList.contains('composer-big');

function sync() {
  const b = $('big-button'), on = bigOpen();
  b.setAttribute('aria-pressed', String(on));
  b.title = b.ariaLabel = on ? t('Close the large editor (Alt+M or Esc)') : t('Large editor (Alt+M)');
  growth();
  // viewport.js measures again on a resize: the overlay height follows the keyboard.
  dispatchEvent(new Event('resize'));
}

export function openBig() {
  if (bigOpen()) return;
  returnTo = document.activeElement instanceof HTMLElement ? document.activeElement : $('big-button');
  document.body.classList.add('composer-big');
  sync();
  $('text').focus();
}

// restoreFocus = false after sending: the phone keyboard stays folded.
export function closeBig(restoreFocus = true) {
  if (!bigOpen()) return;
  document.body.classList.remove('composer-big');
  sync();
  const back = returnTo?.isConnected ? returnTo : $('big-button');
  returnTo = null;
  if (restoreFocus) back.focus();
}
const toggle = () => (bigOpen() ? closeBig() : openBig());

$('big-button').addEventListener('click', toggle);
register({ id: 'composer.big', title: 'Large editor', group: 'Composer', keys: ['Alt+M'], pages: ['chat'], run: toggle, help: { keys: 'Alt+M', title: 'Large editor on/off' } });
registerEscape('big-editor', bigOpen, closeBig);

// Focus stays inside the form while the overlay is open.
$('input').addEventListener('keydown', (e) => {
  if (e.key !== 'Tab' || !bigOpen()) return;
  const items = /** @type {HTMLElement[]} */ ([...$('input').querySelectorAll('button, textarea, select, input:not([type=file])')]).filter((x) => !x.hasAttribute('disabled') && x.getClientRects().length);
  if (!items.length) return;
  const first = items[0], end = items[items.length - 1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); end.focus(); }
  else if (!e.shiftKey && document.activeElement === end) { e.preventDefault(); first.focus(); }
});
