// Touch gestures for the chat page on a phone: swipe from the left edge drags the sidebar open (and a swipe left
// closes it), and a drag down on the grip of a dialog or side panel closes it. Pointer events, touch only, so the mouse
// and the pen behave as before. Nothing here ever touches #permission: that dialog is answered with its buttons only.
const EDGE_FREE_PX = 16; // the outer strip belongs to the system's back gesture
const EDGE_ZONE_PX = 44; // a swipe that starts further in is a scroll, not the sidebar
const COMMIT_SHARE = 0.35; // dragged further than this share of the width = commit
const FLING_PX_PER_MS = 0.5;
const CLAIM_PX = 10; // movement before the direction is decided
const STILL_MS = 80; // no movement for this long before letting go = not a fling (#612)
const FLING_MIN_PX = 40; // a flick closes a sheet only after this distance


const scrollsSideways = (el) => el.scrollWidth > el.clientWidth + 1 && /^(auto|scroll)$/.test(getComputedStyle(el).overflowX);
// Where a stroke must not start: text fields, the permission dialog, and anything that scrolls sideways (wide code).
// A <pre> counts when its <code> scrolls (highlight.js makes the code the scroller), also from the padding of the <pre>.
export function blocked(target) {
  for (let el = target; el && el.nodeType === 1; el = el.parentElement) {
    if (el.id === 'permission') return true;
    if (/^(TEXTAREA|INPUT|SELECT)$/.test(el.tagName) || el.isContentEditable) return true;
    if (scrollsSideways(el) || (el.tagName === 'PRE' && [...el.children].some(scrollsSideways))) return true;
  }
  return false;
}

// Whether a stroke is ours yet: 'scroll' when it went the other way first, 'wait' while it is still short.
const decide = (axis, dx, dy) => {
  const main = axis === 'x' ? dx : dy, cross = axis === 'x' ? dy : dx;
  if (Math.abs(cross) > CLAIM_PX && Math.abs(cross) > Math.abs(main)) return 'scroll';
  return Math.abs(main) < CLAIM_PX ? 'wait' : 'claim';
};

// One drag: calls move(dx, dy) after the direction is claimed, end(dx, speed) on release. `axis` is 'x' or 'y'.
function track(e, axis, { move, end }) {
  const x0 = e.clientX, y0 = e.clientY, t0 = performance.now(); let claimed = false, last = { dx: 0, dy: 0, t: t0, v: 0 };
  // A non-passive touchmove stops the browser from scrolling once we own the stroke (pointercancel would end it).
  const stop = (ev) => { if (claimed) ev.preventDefault(); };
  const cleanup = () => { document.removeEventListener('pointermove', onMove); document.removeEventListener('pointerup', onUp); document.removeEventListener('pointercancel', onCancel); document.removeEventListener('touchmove', stop); };
  const onMove = (ev) => {
    if (ev.pointerId !== e.pointerId) return;
    const dx = ev.clientX - x0, dy = ev.clientY - y0, now = performance.now();
    if (!claimed) {
      const verdict = decide(axis, dx, dy);
      if (verdict === 'scroll') { cleanup(); return; }
      if (verdict === 'wait') return;
      claimed = true;
    }
    const d = axis === 'x' ? dx : dy, prev = axis === 'x' ? last.dx : last.dy;
    if (now > last.t) last.v = (d - prev) / (now - last.t);
    last = { dx, dy, t: now, v: last.v };
    move(dx, dy);
  };
  const onUp = (ev) => { if (ev.pointerId !== e.pointerId) return; cleanup(); if (claimed) end(axis === 'x' ? last.dx : last.dy, performance.now() - last.t > STILL_MS ? 0 : last.v); };
  const onCancel = (ev) => { if (ev.pointerId !== e.pointerId) return; cleanup(); if (claimed) end(0, 0); };
  document.addEventListener('pointermove', onMove); document.addEventListener('pointerup', onUp); document.addEventListener('pointercancel', onCancel);
  document.addEventListener('touchmove', stop, { passive: false });
}

// ---------- sidebar ----------
function sidebarGesture(e) {
  const s = document.getElementById('sidebar');
  if (!s || getComputedStyle(s).position !== 'fixed') return false; // desktop: the sidebar is always visible
  const open = s.classList.contains('open');
  if (open ? !s.contains(e.target) : (e.clientX < EDGE_FREE_PX || e.clientX > EDGE_ZONE_PX)) return false;
  if (!open && document.querySelector('.window:not(.hidden), .panel:not(.hidden), dialog[open]')) return false;
  if (blocked(e.target)) return false;
  const w = s.getBoundingClientRect().width || s.offsetWidth;
  const at = (dx) => open ? Math.min(0, Math.max(-w, dx)) : -w + Math.min(w, Math.max(0, dx)); // translateX in px
  track(e, 'x', {
    move: (dx) => { s.style.transition = 'none'; s.style.transform = `translateX(${at(dx)}px)`; },
    end: (dx, v) => {
      const share = Math.abs(open ? Math.min(0, dx) : Math.max(0, dx)) / w;
      const fling = open ? v < -FLING_PX_PER_MS : v > FLING_PX_PER_MS;
      const commit = share > COMMIT_SHARE || fling;
      s.style.transition = ''; s.style.transform = '';
      if (commit) s.classList.toggle('open', !open);
    },
  });
  return true;
}

// ---------- sheets (dialogs and side panels) ----------
export function closeButtonOf(sheet) { return sheet.querySelector(':scope > .panel-head button, :scope > .panel-head .close, button.close, .panel-head button'); }

function sheetGesture(e, grip) {
  const sheet = grip.parentElement;
  const owner = sheet.closest('.window') || sheet; // the element that gets .hidden
  const closer = closeButtonOf(sheet);
  if (!closer || owner.id === 'permission') return;
  track(e, 'y', {
    move: (_dx, dy) => { sheet.style.transition = 'none'; sheet.style.transform = `translateY(${Math.max(0, dy)}px)`; },
    end: (dy, v) => {
      const h = sheet.getBoundingClientRect().height || 1;
      sheet.style.transition = ''; sheet.style.transform = '';
      if (dy / h > COMMIT_SHARE || (v > FLING_PX_PER_MS && dy >= FLING_MIN_PX)) closer.click();
    },
  });
}

// A grip bar at the top of every dialog and side panel except the permission dialog.
export function addGrips(root = document) {
  for (const sheet of root.querySelectorAll('.window-card, .panel')) {
    if (sheet.closest('#permission') || sheet.querySelector(':scope > .sheet-grip') || !closeButtonOf(sheet)) continue;
    const g = document.createElement('div'); g.className = 'sheet-grip'; g.setAttribute('aria-hidden', 'true');
    sheet.prepend(g);
  }
}

function onDown(e) {
  if (e.pointerType !== 'touch' || !e.isPrimary || /** @type {Element} */ (e.target).closest?.('#permission') || document.querySelector('dialog.lightbox[open]')) return;
  const grip = /** @type {Element} */ (e.target).closest?.('.sheet-grip');
  if (grip) { sheetGesture(e, grip); return; }
  sidebarGesture(e);
}

if (typeof document !== 'undefined') {
  addGrips();
  document.addEventListener('pointerdown', onDown);
}
