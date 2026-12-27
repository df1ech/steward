// Header overflow (steward 1.28): when the chat header gets too narrow, the lowest-priority buttons move (the real DOM
// nodes, never clones) into the ⋯ menu and move back when there is room again. Priority: data-overflow="n", higher stays longer.
import { fixedText, t } from './language.js';

const MIN_TITLE = 60; // px the title may shrink to before buttons have to go
const MARGIN = 8;     // hysteresis: moving back needs this much extra room
// on mobile, opening ⋯ moves ALL bar buttons into the menu so their full text is readable.
const MOBILE = '(pointer: coarse), (max-width: 700px)';

// el is "shown" if it (or, for an empty wrapper span, one of its children) takes part in the layout.
function shown(el) {
  if (el.hidden || getComputedStyle(el).display === 'none') return false;
  if (el.tagName === 'SPAN' && el.children.length) return [...el.children].some((c) => getComputedStyle(c).display !== 'none');
  return el.tagName !== 'SPAN' || el.textContent.trim() !== '' || el.children.length > 0;
}

export function initHeadOverflow({ head, list, close = () => {}, title = head.querySelector('.title') }) {
  if (!head || !list) return { refresh() {} };
  const section = document.createElement('div');
  section.className = 'overflow-section hidden';
  const label = document.createElement('div');
  label.className = 'overflow-label';
  fixedText(label, 'Bar');
  section.append(label);
  list.prepend(section);

  // Candidates in DOM order (also fixes the menu order); priority from data-overflow.
  const items = [...head.querySelectorAll(':scope > [data-overflow]')].map((el, order) => ({ el, order, prio: Number(el.dataset.overflow) || 0, slot: null, wrap: null }));
  const inMenu = (it) => it.wrap !== null;

  function toMenu(it) {
    it.slot = document.createComment('slot:' + (it.el.id || it.order));
    it.el.before(it.slot);
    it.wrap = document.createElement('div');
    it.wrap.className = 'overflow-item';
    if (it.el.tagName === 'SELECT') {
      const sub = document.createElement('span');
      sub.className = 'overflow-sub';
      sub.textContent = it.el.getAttribute('aria-label') || '';
      it.wrap.classList.add('has-sub');
      it.wrap.append(sub);
    }
    it.wrap.append(it.el);
    // keep the bar order inside the menu
    const next = items.filter((o) => inMenu(o) && o !== it && o.order > it.order).sort((a, b) => a.order - b.order)[0];
    section.insertBefore(it.wrap, next ? next.wrap : null);
  }
  function toBar(it) {
    it.slot.replaceWith(it.el);
    it.wrap.remove();
    it.slot = it.wrap = null;
  }

  // True when everything in the bar fits (the title counts as a shrinking element that needs MIN_TITLE px).
  function fits(extra = 0) {
    const cs = getComputedStyle(head);
    if (extra) head.style.paddingRight = (parseFloat(cs.paddingRight) + extra) + 'px';
    const right = head.getBoundingClientRect().right - parseFloat(cs.paddingRight) - parseFloat(cs.borderRightWidth);
    let ok = true;
    for (const c of head.children) {
      if (getComputedStyle(c).display === 'none') continue;
      const r = c.getBoundingClientRect();
      if (r.width && r.right > right + 0.5) { ok = false; break; }
    }
    if (ok && title && getComputedStyle(title).display !== 'none' && title.getBoundingClientRect().width < MIN_TITLE) ok = false;
    if (extra) head.style.paddingRight = '';
    return ok;
  }

  let busy = false, all = false, allTimer = 0, before = new Set();
  function fit() {
    if (busy || !head.isConnected) return;
    busy = true;
    mo.disconnect();
    try {
      if (all) { for (const it of items) if (!inMenu(it) && shown(it.el)) toMenu(it); }
      else {
      // 1. move back: hidden ones at once, visible ones highest priority first, as long as everything still fits (with margin)
      for (const it of items.filter(inMenu)) if (!shown(it.el)) toBar(it);
      for (const it of items.filter(inMenu).sort((a, b) => b.prio - a.prio || a.order - b.order)) {
        toBar(it);
        if (!fits(MARGIN)) { toMenu(it); break; }
      }
      // 2. move out: lowest priority first until it fits
      while (!fits()) {
        const next = items.filter((it) => !inMenu(it) && shown(it.el)).sort((a, b) => a.prio - b.prio || b.order - a.order)[0];
        if (!next) break;
        toMenu(next);
      }
      }
      // 3. menu bookkeeping: rows of hidden items disappear, empty section too, ⋯ shows how many
      let n = 0;
      for (const it of items.filter(inMenu)) { const s = shown(it.el); it.wrap.hidden = !s; if (s) n++; }
      section.classList.toggle('hidden', n === 0);
      const button = list.parentElement?.querySelector('.menu-button');
      if (button) {
        button.dataset.overflowCount = String(n);
        // Attention badge on ⋯: a hidden item that needs you (waiting bell, running tasks).
        const hot = items.filter((it) => inMenu(it) && !it.wrap.hidden && (it.el.matches('.active') || it.el.querySelector('.bell-button.some')));
        const bellCount = Number(items.find((it) => inMenu(it) && !it.wrap.hidden && it.el.querySelector('.bell-button.some'))?.el.querySelector('.bell-count')?.textContent) || 0;
        button.classList.toggle('has-badge', hot.length > 0);
        if (hot.length) button.dataset.badge = bellCount > 0 ? String(bellCount) : ''; else delete button.dataset.badge;
        if (button.dataset.baseLabel === undefined) button.dataset.baseLabel = button.getAttribute('aria-label') || '';
        const base = button.dataset.enarialabel ? t(button.dataset.enarialabel) : button.dataset.baseLabel; // translated later (#646)
        if (n > 0) button.setAttribute('aria-label', `${base} (${n} ${t('more')})`); else button.setAttribute('aria-label', base);
      }
    } finally {
      busy = false;
      mo.observe(head, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class', 'hidden'] });
    }
  }

  let queued = false;
  function refresh() { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; fit(); }); }
  const mo = new MutationObserver(refresh);
  new ResizeObserver(refresh).observe(head);
  document.fonts?.ready.then(refresh);
  // A click on a moved button closes the menu (the button's own handler has already run); the level select stays open until it changes.
  section.addEventListener('click', (e) => { if (/** @type {Element} */ (e.target).closest('button, a')) close(); });
  section.addEventListener('change', () => close());

  // Open/close animation (FLIP): the rows fly from the ⋯ button to their menu place and grow to full size, staggered.
  const motion = (name) => { const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim(); return v.endsWith('ms') ? parseFloat(v) : parseFloat(v) * 1000 || 0; };
  const ease = () => getComputedStyle(document.documentElement).getPropertyValue('--ease').trim() || 'ease';
  function animate(open) {
    const button = list.parentElement?.querySelector('.menu-button');
    const rows = [.../** @type {NodeListOf<HTMLElement>} */ (section.querySelectorAll('.overflow-item'))].filter((w) => !w.hidden);
    for (const w of rows) w.getAnimations().forEach((a) => a.cancel());
    const dur = motion(open ? '--motion' : '--motion-close');
    if (!button || !rows.length || !dur || !rows[0].animate) return;
    const b = button.getBoundingClientRect();
    rows.forEach((w, i) => {
      const r = w.getBoundingClientRect();
      const dx = b.left + b.width / 2 - (r.left + r.width / 2), dy = b.top + b.height / 2 - (r.top + r.height / 2);
      const away = { transform: `translate(${dx}px, ${dy}px) scale(.15)`, opacity: 0 }, home = { transform: 'none', opacity: 1 };
      const a = w.animate(open ? [away, home] : [home, away], { duration: dur, delay: open ? i * dur / 8 : 0, easing: ease(), fill: open ? 'backwards' : 'forwards' });
      if (!open) a.onfinish = () => a.cancel();
    });
  }

  // Menu open on mobile: everything into the menu; on close the bar is refitted after the close animation.
  function setAll(open) {
    clearTimeout(allTimer);
    if (open && matchMedia(MOBILE).matches) {
      if (!all) before = new Set(items.filter(inMenu));
      all = true; fit();
    } else if (!open && all) allTimer = window.setTimeout(() => {
      all = false;
      // restore exactly the pre-open bar (no hysteresis), then fit() only moves out what no longer fits
      for (const it of items) if (inMenu(it) && !before.has(it)) toBar(it);
      fit();
    }, motion('--motion-close') + 20);
  }

  fit();
  return { refresh: fit, animate, setAll };
}
