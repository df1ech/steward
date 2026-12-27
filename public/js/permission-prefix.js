// "Always allow commands that start with …" (#83): one extra button in the permission dialog. The server only proposes
// a prefix (request.prefix) for a read-only shell command on a certain machine; it checks the (edited) prefix again,
// so this file only shows the choice. The dialog itself belongs to chat-permission.js.
import { t } from './language.js';
import { $, mouseButton, targetText } from './chat-core.js';
// @ts-expect-error -- a URL that server.js maps onto lib/shown-text.js; tsc cannot resolve it (see globals.d.ts)
import { visibleText } from '/static/shared/shown-text.js';

let shown = null;
let onChoose = null;
let accept = (_e) => false;

// The one extra button (made on first use), also for the dialog, which guards it like its other buttons.
/** @returns {HTMLButtonElement} */
export function prefixElement() {
  const b = /** @type {HTMLButtonElement | null} */ ($('allow-prefix'));
  if (b) return b;
  const made = document.createElement('button');
  made.type = 'button';
  made.id = 'allow-prefix';
  made.className = 'allow-rule hidden';
  $('allow-machine').before(made);
  mouseButton('allow-prefix', (e) => { if (accept(e)) choose(); });
  return made;
}

// The user may shorten or lengthen the proposal (whole words); the server refuses anything that is not the start of
// this very command.
function choose() {
  if (!shown || !onChoose) return;
  const prefix = prompt(t('Allow without asking from now on, in this chat, read-only commands on {m} that start with:', { m: targetText(shown.machine) }), shown.prefix);
  if (prefix === null || !prefix.trim()) return;
  onChoose(prefix.trim());
}

// a = the request on screen; decide(prefix) answers it with rule 'prefix'; ok(e) = may this click answer it (arming.js).
export function prefixButton(a, decide, ok) {
  const b = prefixElement();
  accept = ok;
  shown = a?.prefix ? a : null;
  onChoose = decide;
  b.classList.toggle('hidden', !shown);
  b.textContent = shown ? t('Always allow “{p}” on {m} (this chat, read-only)', { p: visibleText(shown.prefix), m: targetText(shown.machine) }) : '';
}
