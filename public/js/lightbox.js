// Image lightbox: a click on an image in the messages opens it full screen in a <dialog>, with wheel/pinch zoom around
// the pointer, drag to pan, double tap to fit/zoom, ←/→ (or a swipe) through the images of the chat, and Esc, Back or a
// swipe down to close. Captions and alt texts only ever go in through textContent.
import { t } from './language.js';
import { registerEscape } from './commands.js';

const MAX_SCALE = 8, STEP = 1.25, DOUBLE_TAP_MS = 320, DOUBLE_TAP_SCALE = 2.5, SWIPE_PX = 70;
let dlg, stage, img, caption, counter, original, prevBtn, nextBtn, closeBtn;
let items = [], index = 0, opener = null;
let scale = 1, tx = 0, ty = 0;
const pointers = new Map(); // pointerId → {x, y}

const lightboxOpen = () => !!dlg?.open;
// The images that open here: those of a chat and the figures of the Help.
const GALLERY = '#messages img, #help-text figure img';
const galleryImages = () => /** @type {HTMLImageElement[]} */ ([...document.querySelectorAll(GALLERY)]).filter((i) => i.src);
const apply = () => { img.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`; dlg.classList.toggle('zoomed', scale > 1); };
const clampPan = () => {
  // Keep the zoomed image from drifting away: at most half of the extra size beyond the stage in each direction.
  const r = stage.getBoundingClientRect();
  const mx = Math.max(0, (img.offsetWidth * scale - r.width) / 2), my = Math.max(0, (img.offsetHeight * scale - r.height) / 2);
  tx = Math.min(mx, Math.max(-mx, tx)); ty = Math.min(my, Math.max(-my, ty));
  if (scale <= 1) { tx = 0; ty = 0; }
};

// Zoom to `next`, keeping the point (px, py) under the finger/cursor (coordinates relative to the stage centre).
export function zoomAt(next, px = 0, py = 0) {
  const s = Math.min(MAX_SCALE, Math.max(1, next));
  tx = px - (px - tx) * (s / scale); ty = py - (py - ty) * (s / scale); scale = s;
  clampPan(); apply();
}
const centred = (x, y) => { const r = stage.getBoundingClientRect(); return [x - r.left - r.width / 2, y - r.top - r.height / 2]; };

function show(i) {
  index = (i + items.length) % items.length;
  const src = items[index];
  scale = 1; tx = 0; ty = 0; apply();
  img.src = src.src; img.alt = src.alt || '';
  caption.textContent = src.alt || '';
  counter.textContent = items.length > 1 ? `${index + 1} / ${items.length}` : '';
  original.href = src.src;
  original.hidden = src.src.startsWith('data:'); // diagrams: a browser does not open a data: address in a tab (#590)
  prevBtn.hidden = nextBtn.hidden = items.length < 2;
}

export function closeLightbox() {
  if (!lightboxOpen()) return;
  dlg.close(); pointers.clear();
  img.removeAttribute('src');
  const back = opener; opener = null;
  if (back?.isConnected) back.focus({ preventScroll: true }); // the scroll position of the chat stays as it was
}

const makeButton = (cls, text, label) => {
  const b = Object.assign(document.createElement('button'), { type: 'button', className: `lightbox-button ${cls}`, textContent: text });
  b.setAttribute('aria-label', label);
  return b;
};

function build() {
  dlg = document.createElement('dialog'); dlg.className = 'lightbox'; dlg.setAttribute('aria-label', t('Image'));
  stage = document.createElement('div'); stage.className = 'lightbox-stage';
  img = document.createElement('img'); img.className = 'lightbox-image'; img.draggable = false;
  stage.append(img);
  const bar = document.createElement('div'); bar.className = 'lightbox-bar';
  counter = document.createElement('span'); counter.className = 'lightbox-count';
  caption = document.createElement('span'); caption.className = 'lightbox-caption';
  original = document.createElement('a'); original.className = 'lightbox-button'; original.target = '_blank'; original.rel = 'noopener noreferrer'; original.textContent = t('Open original');
  prevBtn = makeButton('lightbox-prev', '‹', t('Previous image'));
  nextBtn = makeButton('lightbox-next', '›', t('Next image'));
  closeBtn = makeButton('lightbox-close', '✕', t('Close'));
  bar.append(counter, caption, original, closeBtn);
  dlg.append(stage, prevBtn, nextBtn, bar);
  document.body.append(dlg);

  closeBtn.addEventListener('click', closeLightbox);
  prevBtn.addEventListener('click', () => show(index - 1));
  nextBtn.addEventListener('click', () => show(index + 1));
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); closeLightbox(); });
  dlg.addEventListener('keydown', onKey);
  stage.addEventListener('wheel', (e) => { e.preventDefault(); const [x, y] = centred(e.clientX, e.clientY); zoomAt(scale * (e.deltaY < 0 ? STEP : 1 / STEP), x, y); }, { passive: false });
  stage.addEventListener('pointerdown', onDown); stage.addEventListener('pointermove', onMove);
  stage.addEventListener('pointerup', onUp); stage.addEventListener('pointercancel', onUp);
}

function onKey(e) {
  if (e.key === 'Tab') { // focus stays inside the dialog
    const f = [...dlg.querySelectorAll('button, a[href]')].filter((x) => !x.hidden);
    const at = f.indexOf(document.activeElement);
    const next = f[(at + (e.shiftKey ? -1 : 1) + f.length) % f.length];
    e.preventDefault(); next?.focus(); return;
  }
  if (e.ctrlKey || e.altKey || e.metaKey) return;
  const act = { ArrowLeft: () => show(index - 1), ArrowRight: () => show(index + 1), '+': () => zoomAt(scale * STEP), '=': () => zoomAt(scale * STEP), '-': () => zoomAt(scale / STEP), 0: () => zoomAt(1) }[e.key];
  if (act) { e.preventDefault(); act(); }
}

// ---------- pointer: pan, pinch, tap, swipe ----------
let start = null, pinch = null, lastTap = { t: 0, x: 0, y: 0 };
const dist = () => { const [a, b] = [...pointers.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
function onDown(e) {
  stage.setPointerCapture?.(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pointers.size === 2) { const [a, b] = [...pointers.values()]; pinch = { d: dist(), s: scale, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 }; start = null; return; }
  start = { x: e.clientX, y: e.clientY, tx, ty, moved: false };
}
function onMove(e) {
  const p = pointers.get(e.pointerId); if (!p) return;
  p.x = e.clientX; p.y = e.clientY;
  if (pinch && pointers.size === 2) { const [x, y] = centred(pinch.mx, pinch.my); zoomAt(pinch.s * (dist() / pinch.d), x, y); return; }
  if (!start) return;
  const dx = e.clientX - start.x, dy = e.clientY - start.y;
  if (Math.hypot(dx, dy) > 6) start.moved = true;
  if (scale > 1) { tx = start.tx + dx; ty = start.ty + dy; clampPan(); apply(); }
}
// A tap; the second one within the window fits / zooms.
function tap(e) {
  const now = performance.now();
  if (now - lastTap.t < DOUBLE_TAP_MS && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 30) {
    const [x, y] = centred(e.clientX, e.clientY); zoomAt(scale > 1 ? 1 : DOUBLE_TAP_SCALE, x, y); lastTap = { t: 0, x: 0, y: 0 };
  } else lastTap = { t: now, x: e.clientX, y: e.clientY };
}
function onUp(e) {
  const p = pointers.get(e.pointerId); pointers.delete(e.pointerId);
  if (pinch) { if (pointers.size < 2) pinch = null; start = null; return; }
  if (!start || !p) return;
  const dx = e.clientX - start.x, dy = e.clientY - start.y, s = start; start = null;
  if (e.type === 'pointercancel') return;
  if (!s.moved) { tap(e); return; }
  if (scale > 1) return; // dragging pans while zoomed
  if (Math.abs(dx) > SWIPE_PX && Math.abs(dx) > Math.abs(dy)) show(index + (dx < 0 ? 1 : -1));
  // After the touch sequence has ended: hiding the target in the middle of it made the next tap get lost.
  else if (dy > SWIPE_PX && dy > Math.abs(dx)) setTimeout(closeLightbox, 0);
}

export function openLightbox(clicked) {
  if (!dlg) build();
  items = galleryImages();
  const i = items.indexOf(clicked);
  if (i < 0) return;
  opener = clicked.closest('a') || clicked;
  show(i);
  dlg.showModal();
  closeBtn.focus({ preventScroll: true });
}

if (typeof document !== 'undefined') {
  registerEscape('lightbox', lightboxOpen, closeLightbox);
  // Delegated: messages come and go. The attachment link would open the image in a new tab (awkward in the PWA).
  document.addEventListener('click', (e) => {
    const i = /** @type {HTMLImageElement | null | undefined} */ (/** @type {Element} */ (e.target).closest?.(GALLERY));
    if (!i?.src) return;
    e.preventDefault(); e.stopPropagation(); openLightbox(i);
  }, true);
}
