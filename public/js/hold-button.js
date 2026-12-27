// Hold-to-confirm (#146) for the buttons that hand out wide permissions ("allow everything", "run, everything
// allowed", "always allow on this machine"): one stray tap on a phone must not give Claude free rein.
// Only a real mouse press or touch counts: the press must be trusted, primary and (for a mouse) the left button.
// A click never confirms; only the timer completing does. The keyboard stays blocked by the caller (ignoreEnterAndSpace),
// as for every permission button. Any sign that the user is doing something else cancels: release, cancel, leaving the
// button, moving more than MOVE_PX, scrolling what holds the button (not another list behind the dialog), the window losing focus or the tab being hidden.

export const HOLD_MS = 1500;
const MOVE_PX = 10;

const holds = new Set(); // the running holds, so a new request can stop them all (cancelHolds)

// holdButton(button, { ms, token, run, onShort }):
//   token()  → identity of what is being confirmed (the permission request id) at the start; run only fires if it is
//              still the same at the end, so a hold started on request A never approves request B;
//   run(id)  → called once when the hold completes, with the token of the start;
//   onShort() → called when the press ended too early (to show a hint).
export function holdButton(b, { ms = HOLD_MS, token = () => null, run, onShort = () => {} }) {
  /** @type {{ id: any, x: number, y: number, pointer: number, off: Array<[EventTarget, string, () => void, any]>, timer: any, cancel: () => void } | null} */
  let h = null;
  const stop = (why) => {
    if (!h) return;
    clearTimeout(h.timer);
    b.classList.remove('holding');
    for (const [target, type, fn, opt] of h.off) target.removeEventListener(type, fn, opt);
    holds.delete(h);
    h = null;
    if (why === 'short') onShort();
  };
  const outside = (e) => {
    const r = b.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  b.style.setProperty('--hold-ms', `${ms}ms`);
  b.addEventListener('pointerdown', (e) => {
    if (!e.isTrusted || !e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return;
    stop();
    const id = token();
    const cancel = () => stop();
    // Scroll events do not bubble: catch them on document in the capture phase. Only a scroll that can move the button
    // cancels; the chat behind the dialog follows new output by itself.
    const scrolled = (e) => { if (e.target === document || /** @type {Node} */ (e.target).contains?.(b)) stop(); };
    /** @type {Array<[EventTarget, string, () => void, any]>} */
    const off = [[document, 'scroll', scrolled, { capture: true }], [window, 'blur', cancel, undefined], [document, 'visibilitychange', cancel, undefined]];
    for (const [target, type, fn, opt] of off) target.addEventListener(type, fn, opt);
    const timer = setTimeout(() => {
      const same = h && token() === h.id;
      stop();
      if (same) run(id);
    }, ms);
    h = { id, x: e.clientX, y: e.clientY, pointer: e.pointerId, off, timer, cancel };
    holds.add(h);
    b.classList.add('holding');
  });
  const end = (why) => (e) => { if (h && e.pointerId === h.pointer) stop(why); };
  b.addEventListener('pointerup', end('short'));
  b.addEventListener('pointercancel', end());
  b.addEventListener('pointerleave', end());
  b.addEventListener('pointermove', (e) => {
    if (!h || e.pointerId !== h.pointer) return;
    // With touch the pointer is captured by the button, so pointerleave often never comes: check the bounds here.
    if (Math.hypot(e.clientX - h.x, e.clientY - h.y) > MOVE_PX || outside(e)) stop();
  });
  // A click (also a synthetic one, or the click after a completed hold) never approves on its own.
  b.addEventListener('click', (e) => { e.preventDefault(); e.stopImmediatePropagation(); });
  // Long press on touch: no context menu or text selection over the button.
  b.addEventListener('contextmenu', (e) => e.preventDefault());
  b.addEventListener('selectstart', (e) => e.preventDefault());
}

// A new or re-rendered request: every running hold stops without sending anything.
export function cancelHolds() {
  for (const h of [...holds]) h.cancel();
}
// Another chat: a hold on a request of the chat that was open must not finish there.
if (typeof document !== 'undefined') document.addEventListener('steward:chat-open', cancelHolds);
