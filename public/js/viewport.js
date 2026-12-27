// keeps the page height equal to the visible part of the screen (visual viewport), so the Android keyboard
// never covers the input field, also in the installed app where interactive-widget is not honoured.
const root = document.documentElement;
let pending = 0;
const KEYBOARD_MIN_PX = 120; // smaller changes are the address bar

// Visible height in CSS px. vv.height is already in CSS px of the layout viewport (it only shrinks with pinch zoom),
// so it is not multiplied by the scale: that made the page taller than the visible area when the scale was > 1.
// A pinch-zoomed page (scale above 1) is left alone. The visible part never exceeds the layout viewport (innerHeight), which shrinks too with interactive-widget=resizes-content.
export function visibleHeight(vv, inner) {
  if (!vv || !(vv.height > 0) || (vv.scale || 1) > 1.01) return inner; // zoomed in: the page keeps its size (#458)
  return Math.min(vv.height, inner);
}
// A pinch-zoomed page keeps the app at full size; only the keyboard counts as "up".
export function isKeyboardUp(h, fullHeight, scale = 1) { return (scale || 1) <= 1.01 && h < fullHeight - KEYBOARD_MIN_PX; }

function apply() {
  pending = 0;
  const vv = window.visualViewport;
  const h = visibleHeight(vv, innerHeight);
  root.style.setProperty('--height', `${Math.round(h)}px`);
  root.style.setProperty('--vv-top', `${Math.round(vv?.offsetTop || 0)}px`);
  keyboard(h, vv?.scale || 1);
  // The browser may have scrolled the page to reveal the focused field; the layout itself is already the right size.
  if (window.scrollY || window.scrollX) window.scrollTo?.(0, 0);
}
// keyboard detection. The tallest height seen at this width is the screen without keyboard; clearly less means
// the keyboard is up. When it goes down (Android back/collapse) while a text field still has focus, drop the focus,
// so the input returns to its compact state exactly as when tapping elsewhere.
let fullHeight = 0, seenWidth = 0, keyboardUp = false;
function keyboard(h, scale = 1) {
  const a = document.activeElement, typing = a?.tagName === 'TEXTAREA';
  // Rotated while typing: the keyboard is still there, so do not take this height for the whole screen (#611).
  if (window.innerWidth !== seenWidth) { seenWidth = window.innerWidth; fullHeight = keyboardUp && typing ? h + KEYBOARD_MIN_PX + 1 : 0; }
  fullHeight = Math.max(fullHeight, h);
  // Only a touch screen has an on-screen keyboard: a smaller desktop window is not one (#611).
  const up = (globalThis.matchMedia?.('(pointer: coarse)')?.matches ?? true) && isKeyboardUp(h, fullHeight, scale);
  if (up === keyboardUp) return;
  keyboardUp = up;
  root.classList.toggle('keyboard-up', up);
  if (!up && typing) /** @type {HTMLTextAreaElement} */ (a).blur();
}
function later() { if (!pending) pending = (window.requestAnimationFrame || setTimeout)(apply); }

export function trackViewport() {
  apply();
  const vv = window.visualViewport;
  if (vv?.addEventListener) { vv.addEventListener('resize', later); vv.addEventListener('scroll', later); }
  addEventListener('resize', later);
  addEventListener('pageshow', later);
  addEventListener('scroll', later, { passive: true });
  // The keyboard animates in; measure again once it has settled.
  document.addEventListener?.('focusin', () => { later(); setTimeout(apply, 350); });
  document.addEventListener?.('focusout', () => setTimeout(apply, 350));
  document.addEventListener?.('visibilitychange', () => { if (!document.hidden) { later(); setTimeout(apply, 350); } });
}
