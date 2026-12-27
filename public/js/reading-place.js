// The place of a reader who scrolled up, kept while the same chat is drawn again (#583): the first message in view, how
// far it was from the top, and the rows that were open. null when the reader is at the bottom: that stays the bottom.
import { atBelow } from './chat-core.js';

const ROW = '.message[data-id]';

// Messages far off screen are only estimated until they come near (content-visibility, chat.css): the height above the
// reader settles over a few frames, so the message is put back in each of them, until the reader scrolls.
const HOLD_FRAMES = 8;
function hold(box, el, offset) {
  let frames = 0, moved = false;
  const stop = () => { moved = true; };
  for (const kind of ['wheel', 'touchstart', 'keydown', 'pointerdown']) box.addEventListener(kind, stop, { passive: true, once: true });
  const step = () => {
    if (moved || !el.isConnected) return;
    const off = el.getBoundingClientRect().top - box.getBoundingClientRect().top - offset;
    if (Math.abs(off) >= 1) box.scrollBy({ top: off, behavior: 'instant' });
    if (++frames < HOLD_FRAMES) requestAnimationFrame(step);
  };
  step();
}

export function keepPlace(box) {
  const top = box.getBoundingClientRect().top;
  const opened = [...box.querySelectorAll(`${ROW} > details[open]`)].map((d) => d.parentElement.dataset.id);
  const reopen = () => { for (const id of opened) box.querySelector(`.message[data-id="${id}"] > details`)?.setAttribute('open', ''); };
  const first = atBelow() ? null : [...box.querySelectorAll(ROW)].find((m) => m.getClientRects().length && m.getBoundingClientRect().bottom > top);
  if (!first) return { id: null, restore() { reopen(); return false; } };
  const id = first.dataset.id, offset = first.getBoundingClientRect().top - top;
  return {
    id,
    restore() {
      reopen();
      const el = box.querySelector(`.message[data-id="${id}"]`);
      if (!el) return false;
      hold(box, el, offset);
      return true;
    },
  };
}
