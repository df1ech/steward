// Buttons that answer a request only work once that request has been on screen for a moment (#334): the second tap of
// a double tap, or a tap aimed at what was there before, must not answer something nobody has read yet.
// A press counts only when it began while this same request was on screen for ARM_MS; until then the buttons are off.

export const ARM_MS = 500;

// arming() → one guard per window:
//   show(key, buttons) → what is on screen now (null = nothing); a new key turns the buttons off for ARM_MS;
//   watch(button)      → note where a press on this button began;
//   ready()            → has it been on screen long enough?
//   ok(event)          → does this click answer what is on screen? A press is used up by it. A click without a press
//                        (the keyboard) only counts with { keyboard: true }.
export function arming(ms = ARM_MS) {
  let shown = null, live = false, pressedOn = null, buttons = [];
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  const draw = () => { for (const b of buttons) b.disabled = !live; };
  return {
    show(key, list = buttons) {
      buttons = list;
      if (key !== shown) {
        shown = key; live = false; pressedOn = null;
        clearTimeout(timer);
        if (key !== null) timer = setTimeout(() => { live = true; draw(); }, ms);
      }
      draw();
    },
    watch(b) { b.addEventListener('pointerdown', () => { pressedOn = live ? shown : null; }); },
    ready: () => live,
    ok(e, { keyboard = false } = {}) {
      const pressed = pressedOn !== null && pressedOn === shown;
      pressedOn = null;
      return live && (pressed || (keyboard && e.detail === 0));
    },
  };
}
