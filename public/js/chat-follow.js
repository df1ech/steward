// Follow the bottom of the chat (#178). Sending glides the view down (animated) and from then on it follows the output,
// until the reader scrolls up (wheel, touch, keys, scrollbar). Scrolling back down to the very bottom resumes following.
import { $ } from './chat-core.js';

const box = $('messages');
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const EASE = 0.2; // share of the remaining distance per frame: fast start, soft landing
const MIN_STEP_PX = 2;
const BOTTOM_PX = 8; // "at the very bottom" for resuming; stricter than atBelow() so a small scroll up sticks
const UP_PX = 2;
let follow = true, frame = 0, lastTop = box.scrollTop, lastHeight = box.scrollHeight, lastClient = box.clientHeight, touchY = null;

const distance = () => box.scrollHeight - box.clientHeight - box.scrollTop;
function step() {
  frame = 0;
  if (!follow) return;
  const d = distance();
  if (d <= 1) return;
  box.scrollTop += reduced.matches ? d : Math.max(MIN_STEP_PX, d * EASE);
  lastTop = box.scrollTop; lastHeight = box.scrollHeight; lastClient = box.clientHeight;
  frame = requestAnimationFrame(step);
}
export function kick() { if (follow && !frame) frame = requestAnimationFrame(step); }
export function followNow() { follow = true; kick(); }
// A jump to a hit leaves the bottom: without this the next growth of the page pulls the view back down (#344).
export function stopFollow() { stop(); }
function stop() { follow = false; if (frame) { cancelAnimationFrame(frame); frame = 0; } }

// Scrolling inside a window of its own (a work block, an output well) is not scrolling the chat: it does not stop following.
function innerScrolls(target, up) {
  for (let el = target instanceof Element ? target : null; el && el !== box; el = el.parentElement) {
    if (el.scrollHeight <= el.clientHeight + 1) continue;
    const y = getComputedStyle(el).overflowY;
    if ((y === 'auto' || y === 'scroll') && (up ? el.scrollTop > 0 : el.scrollTop + el.clientHeight < el.scrollHeight - 1)) return true;
  }
  return false;
}
box.addEventListener('wheel', (e) => { if (e.deltaY < 0 && !innerScrolls(e.target, true)) stop(); }, { passive: true });
box.addEventListener('touchstart', (e) => { touchY = e.touches[0]?.clientY ?? null; }, { passive: true });
box.addEventListener('touchmove', (e) => { const y = e.touches[0]?.clientY; if (touchY !== null && y > touchY + UP_PX * 2 && !innerScrolls(e.target, true)) stop(); }, { passive: true });
box.addEventListener('touchend', () => { touchY = null; }, { passive: true });
addEventListener('keydown', (e) => {
  if (['PageUp', 'ArrowUp', 'Home'].includes(e.key) && !/** @type {Element} */ (e.target).closest?.('textarea, input, select, [contenteditable]')) stop();
});
box.addEventListener('scroll', () => {
  const top = box.scrollTop, height = box.scrollHeight, client = box.clientHeight;
  // A taller box (the composer shrank after sending, the phone keyboard folded away) makes the browser clamp scrollTop
  // down: that is not the reader scrolling up (#193). Real scrolling up stops through wheel/touch/keys above.
  if (top < lastTop - UP_PX && height === lastHeight && client === lastClient) stop(); // moved up while the content stayed (scrollbar, find, jump to a hit)
  else if (!follow && top > lastTop && distance() <= BOTTOM_PX) follow = true; // the reader came back down
  lastTop = top; lastHeight = height; lastClient = client;
}, { passive: true });

// Anything that grows the chat (stream text, tool blocks, images, an unfolded block, a taller composer) keeps it at the bottom.
new MutationObserver(kick).observe(box, { childList: true, subtree: true, characterData: true });
// Growth without a DOM change (code highlighting, fonts, an off-screen message getting its real height) counts too.
const sizes = new ResizeObserver(kick);
sizes.observe(box);
const watch = (node) => { if (node instanceof Element) sizes.observe(node); };
[...box.children].forEach(watch);
new MutationObserver((list) => { for (const m of list) { m.addedNodes.forEach(watch); m.removedNodes.forEach((n) => { if (n instanceof Element) sizes.unobserve(n); }); } }).observe(box, { childList: true });
box.addEventListener('load', kick, true);
box.addEventListener('toggle', kick, true);
