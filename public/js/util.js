/// <reference path="./globals.d.ts" />
// Helpers shared by the page scripts (the chat modules have their own set in chat-core.js).
import { loc, t } from './language.js';

/** @typedef {HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | HTMLButtonElement} Field */
/** @param {string} id */
export const $ = (id) => document.getElementById(id);
// The same lookup for a form control (input, select, textarea or button): its value, disabled, focus() are typed.
/** @param {string} id */
export const $field = (id) => /** @type {Field} */ (document.getElementById(id));

// Local date and time in the interface language; timeStyle is 'short' or 'medium'.
/** @param {string | number | Date} x @param {'short' | 'medium'} [timeStyle] */
export const dateTime = (x, timeStyle = 'short') => new Date(x).toLocaleString(loc(), { dateStyle: 'short', timeStyle });

// One entry of a list page (memory notes, work plans): a button with a name line and a detail line that opens `hash`.
export function listEntry(headNodes, detail, hash) {
  const li = document.createElement('li');
  const b = document.createElement('button'); b.type = 'button'; b.className = 'link';
  const head = document.createElement('span'); head.className = 'name'; head.append(...headNodes);
  const below = document.createElement('span'); below.className = 'explanation'; below.textContent = detail;
  b.append(head, below);
  b.addEventListener('click', () => { location.hash = encodeURIComponent(hash); });
  li.append(b);
  return li;
}

// Fills the #list of a list page with the items whose name or title contains the text of #filter.
// entryOf(item) returns the <li> of one item (see listEntry).
export function fillList(items, entryOf) {
  const f = $field('filter').value.trim().toLowerCase();
  const ul = $('list'); ul.replaceChildren();
  for (const x of items.filter((i) => !f || `${i.name} ${i.title}`.toLowerCase().includes(f))) ul.append(entryOf(x));
  if (!ul.children.length) ul.append(Object.assign(document.createElement('li'), { className: 'explanation', textContent: t('Nothing found.') }));
}

// Small helpers shared by the Gemini review panel and the code review page.
export const makeEl = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
export const elapsedClock = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
export const kTokens = (n) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n || 0));

// Progress ring (#159): done of total as an SVG circle; the numbers go in the aria-label, the colours come from CSS classes.
export function ring(done, total) {
  const ns = 'http://www.w3.org/2000/svg', r = 7, c = 2 * Math.PI * r;
  const svg = document.createElementNS(ns, 'svg'); svg.setAttribute('viewBox', '0 0 18 18'); svg.setAttribute('class', 'todo-ring');
  svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', t('{a} of {b} done', { a: done, b: total }));
  const circle = (cls) => { const e = document.createElementNS(ns, 'circle'); e.setAttribute('cx', '9'); e.setAttribute('cy', '9'); e.setAttribute('r', String(r)); e.setAttribute('class', cls); return e; };
  const arc = circle('ring-fill');
  arc.setAttribute('stroke-dasharray', `${total > 0 ? (Math.min(done, total) / total) * c : 0} ${c}`);
  svg.append(circle('ring-track'), arc);
  return svg;
}

// One run at a time (#855): a second click or Enter while the request is under way must not make a second thing. `el` is
// the form or the button; its (submit) button is off meanwhile.
const running = new WeakSet();
export async function whileOff(el, fn) {
  if (running.has(el)) return;
  running.add(el);
  const button = el.matches('button') ? el : el.querySelector('button[type=submit], button:not([type])');
  if (button) button.disabled = true;
  try { await fn(); } finally { running.delete(el); if (button) button.disabled = false; }
}

// Only the newest request may write its answer (#443, #602): turn() starts one and returns "is it still the newest".
export function latest() {
  let n = 0;
  const turn = () => { const mine = ++n; return () => mine === n; };
  turn.peek = () => { const mine = n; return () => mine === n; }; // the same check without starting a new one
  return turn;
}

// decodeURIComponent that does not throw on a broken address such as #% (#607).
export const safeDecode = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
