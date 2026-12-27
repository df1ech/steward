// compact input on the phone, like the Claude app. While the text field is empty and not being typed in, the
// text sits on one row between the buttons; on focus it opens to a card with the buttons below. The switch is
// animated FLIP-style: every part glides from its old place to the new one and the card's height follows.
// duration comes from the app-wide --motion variable (style.css), 560 ms as fallback.
function duration() {
  const v = getComputedStyle(document.documentElement).getPropertyValue('--motion').trim();
  const ms = v.endsWith('ms') ? parseFloat(v) : parseFloat(v) * 1000;
  return Number.isFinite(ms) ? ms : 560;
}
const EASING = 'cubic-bezier(.2, .8, .2, 1)';

export function compactComposer(form, text) {
  if (!form || !text || !window.matchMedia) return;
  const narrow = matchMedia('(max-width: 800px)');
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  let compact = null;

  const want = () => narrow.matches && !text.value && document.activeElement !== text;
  const parts = () => [...form.children].filter((e) => e.getClientRects().length && e.tagName !== 'INPUT' && !e.classList.contains('mcp-menu'));

  function update(animate = true) {
    const c = want();
    if (c === compact) return;
    const first = compact === null;
    if (first || !animate || calm.matches || !form.animate) { compact = c; set(c); return; }
    const els = parts();
    const before = new Map(els.map((e) => [e, e.getBoundingClientRect()]));
    const h0 = form.getBoundingClientRect().height;
    compact = c; set(c);
    const h1 = form.getBoundingClientRect().height;
    const opts = { duration: duration(), easing: EASING };
    form.classList.add('animating');
    const done = form.animate([{ height: `${h0}px` }, { height: `${h1}px` }], opts);
    done.onfinish = done.oncancel = () => form.classList.remove('animating');
    for (const e of els) {
      const a = before.get(e), b = e.getBoundingClientRect();
      const dx = a.left - b.left, dy = a.top - b.top;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(a.width - b.width) < 1) continue;
      const frames = [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }];
      if (e === text) { frames[0].width = `${a.width}px`; frames[1].width = `${b.width}px`; }
      e.animate(frames, opts);
    }
  }
  function set(c) {
    form.classList.toggle('compact', c);
    if (c) text.style.height = '';
  }

  text.addEventListener('focus', () => update());
  text.addEventListener('blur', () => update());
  text.addEventListener('input', () => update());
  narrow.addEventListener?.('change', () => update(false));
  // A tap on a button in the card keeps the focus in the text field, so the card does not jump away under the finger.
  form.addEventListener('pointerdown', (e) => {
    if (document.activeElement === text && /** @type {Element} */ (e.target).closest('button')) e.preventDefault();
  });
  // Text set from code (chat switch, handoff, send) does not fire 'input'.
  setInterval(() => { if (document.activeElement !== text) update(); }, 500);
  update(false);
}
