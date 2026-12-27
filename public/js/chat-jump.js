// "To the latest message" button: shown while the chat is scrolled up, with the number of messages that arrived since.
// It watches the message list instead of hooking into the stream code (chat-stream.js), so the live tail and its
// follow-the-bottom rule stay untouched; a click uses the same toBelow() as the stream.
import { t } from './language.js';
import { $, atBelow, toBelow } from './chat-core.js';
import { followNow } from './chat-follow.js';

const box = $('messages');
const button = $('jump-latest');
const number = $('jump-count');
let count = 0;

// A message that counts: a finished, visible message (the streaming one is not finished; the concise view hides some).
const counts = (n) => n.nodeType === 1 && n.classList.contains('message') && !n.classList.contains('live') && n.getClientRects().length > 0;

function showJump() {
  const away = !atBelow();
  if (!away) count = 0;
  button.classList.toggle('hidden', !away);
  number.textContent = count ? String(count) : '';
  const label = count ? t('To the latest message ({n} new)', { n: count }) : t('To the latest message');
  button.title = label; button.setAttribute('aria-label', label);
}

// newMessages(records) → how many finished messages were appended at the end. A batch that fills an empty list is
// a chat being (re)opened, not news: it returns -1 and the count starts again.
function newMessages(records) {
  let n = 0;
  for (const r of records) {
    for (const node of r.addedNodes) {
      if (node.nodeType !== 1 || !node.classList.contains('message')) continue;
      if (!r.previousSibling) return -1;
      // Older pages are inserted above. A streamed answer lands in front of its live text (#196, #585).
      if ((!r.nextSibling || r.nextSibling.classList?.contains('live')) && counts(node)) n++;
    }
  }
  return n;
}

// A freshly opened chat sits at the bottom, but messages far off screen are skipped by the browser (content-visibility,
// chat.css) and only get their real height when they come near: the page grows after toBelow() and the button would
// show at the bottom of a long chat. So for a few frames the view is pinned to the bottom again, until the reader scrolls.
const PIN_FRAMES = 8;
let pinned = false;
function pin() {
  pinned = true;
  let frames = 0, mine = box.scrollTop;
  const step = () => {
    if (box.scrollTop < mine - 2) pinned = false; // moved up by something else (a script, the keyboard): not ours to undo
    if (!pinned || ++frames > PIN_FRAMES) { pinned = false; return; }
    if (!atBelow()) { toBelow(); mine = box.scrollTop; }
    showJump();
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
for (const kind of ['wheel', 'touchstart', 'keydown']) box.addEventListener(kind, () => { pinned = false; }, { passive: true });

new MutationObserver((records) => {
  const n = newMessages(records);
  if (n < 0) { count = 0; if (atBelow()) pin(); } // opened at the bottom (a search hit elsewhere is left where it is)
  else if (!atBelow()) count += n;
  showJump();
}).observe(box, { childList: true });
box.addEventListener('scroll', showJump, { passive: true });
addEventListener('resize', showJump);
button.addEventListener('click', () => { followNow(); toBelow(); count = 0; showJump(); pin(); });
