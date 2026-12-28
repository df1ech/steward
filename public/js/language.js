// Interface language: English (the keys themselves) or Dutch (language-nl-*.js).
// Only the interface and the fixed error texts of the server (language-nl-615.js, translated in api.js); messages from
// Claude and other server texts stay as they are.
import { NL_PART1 } from './language-nl-1.js';
import { NL_PART2 } from './language-nl-2.js';
import { NL_PART3 } from './language-nl-3.js';
import { NL_PART4 } from './language-nl-4.js';
import { NL_PART5 } from './language-nl-5.js';
import { NL_PART14 } from './language-nl-14.js';
import { NL_PART225 } from './language-nl-225.js';
import { NL_PART307 } from './language-nl-307.js';
import { NL_PART308 } from './language-nl-308.js';
import { NL_PART479 } from './language-nl-479.js';
import { NL_PART328 } from './language-nl-328.js';
import { NL_PART416 } from './language-nl-416.js';
import { NL_PART615 } from './language-nl-615.js';
import { NL_PART700 } from './language-nl-700.js';
import { NL_PART270 } from './language-nl-270.js';
import { NL_PART28 } from './language-nl-28.js';
import { NL_PART871 } from './language-nl-871.js';
import { NL_PART847 } from './language-nl-847.js';

const NL = { ...NL_PART1, ...NL_PART2, ...NL_PART3, ...NL_PART4, ...NL_PART5, ...NL_PART14, ...NL_PART225, ...NL_PART307, ...NL_PART308, ...NL_PART479, ...NL_PART328, ...NL_PART416, ...NL_PART615, ...NL_PART700, ...NL_PART270, ...NL_PART28, ...NL_PART871, ...NL_PART847 };

const KEY = 'steward-taal';
const OWN_KEY = 'steward-taal-own'; // '1' = chosen in this browser, not taken over from the site
// What this browser stored, else the language of the site, which the server gives with the page as <html lang> (#881).
let stored = null;
try { stored = localStorage.getItem(KEY); } catch { /* no storage */ }
let current = (stored || globalThis.document?.documentElement?.lang) === 'en' ? 'en' : 'nl';

export const language = () => current;
// Locale for dates and numbers: the site's ui.locale when it is in the interface language, else a default for that language.
let siteLocale = '';
export const setLocale = (l) => { siteLocale = typeof l === 'string' ? l : ''; };
export const loc = () => (siteLocale.split('-')[0].toLowerCase() === current ? siteLocale : current === 'en' ? 'en-GB' : 'nl-NL');

// All placeholders in one pass, like fill() in lib/text.js: a value that itself holds "{n}" stays as it is.
const filled = (text, values) => (values ? text.replace(/\{(\w+)\}/g, (all, k) => (Object.hasOwn(values, k) ? String(values[k]) : all)) : text);
// Only the dictionary's own texts: NL['constructor'] would be a function (#880).
const dutch = (text) => (Object.hasOwn(NL, text) ? NL[text] : text);
export const t = (text, values) => filled(current === 'nl' ? dutch(text) : text, values);

// A text of the server with one number from its configuration ("Try again in 15 minutes."): the dictionary has it with {n}.
export function tNumber(text) {
  const n = /\d+/.exec(text)?.[0];
  const key = n ? text.replace(n, '{n}') : text;
  return Object.hasOwn(NL, text) || !Object.hasOwn(NL, key) ? t(text) : t(key, { n });
}

// t() in a fixed language (independent of the interface), e.g. for the "Voer uit" prompt.
export const tIn = (lang, text, values) => filled(lang === 'nl' ? dutch(text) : text, values);
// translate server text { s, w } (lib/text.js); values may themselves be { s, w }. fmt: { sleutel: fn } for
// values that the page formats itself (e.g. m = target machine via doelTekst). { l, j } = a list. Not an object: text unchanged.
export function tv(v, fmt = {}) {
  if (v && typeof v === 'object' && Array.isArray(v.l)) return v.l.map((x) => tv(x, fmt)).join(v.j ?? ', ');
  if (!v || typeof v !== 'object' || typeof v.s !== 'string') return v == null ? '' : String(v);
  const w = {};
  for (const [k, x] of Object.entries(v.w || {})) w[k] = x && typeof x === 'object' ? tv(x, fmt) : fmt[k] ? fmt[k](x) : x;
  return t(v.s, w);
}
// simple language detection NL/EN on common words; null if it cannot be told.
const NL_W = new Set('de het een en is niet dat van op te ik je jij wat waarom hoe kun kan moet wil voor met maar ook nog dan als er dit deze die zijn geen wel naar uit bij al nu even graag doe zet mij mijn'.split(' '));
const EN_W = new Set('the a an and is not that of on to i you what why how can could should would will for with but also still then if there this these those are no yes from at all now please do set me my it'.split(' '));
export function adviceLanguage(text) {
  let nl = 0, en = 0;
  for (const w of String(text || '').replace(/```[\s\S]*?```/g, ' ').toLowerCase().match(/[a-zà-ÿ']+/g) || []) { if (NL_W.has(w)) nl++; if (EN_W.has(w)) en++; }
  return nl === en ? null : nl > en ? 'nl' : 'en';
}

// A text that a script builds once, when it loads: marked like the fixed texts of the page, so that it follows the
// language of the site when that only arrives afterwards (#858). attrs: { title: 'English text', … }.
export function fixedText(el, key, attrs = {}) {
  if (key) { el.dataset.t = key; el.textContent = t(key); }
  const names = Object.keys(attrs);
  if (names.length) el.dataset.ta = names.join(',');
  for (const a of names) { el.dataset[`en${a.replace(/-/g, '')}`] = attrs[a]; el.setAttribute(a, t(attrs[a])); }
  return el;
}
// A sub-chat is stored as "▸ item 2: …" (older ones "▸ punt 2: …"); shown in the interface language (#899).
export const shownTitle = (title) => String(title ?? '').replace(/^▸ (?:item|punt) ([\d+]+):/, (_, n) => t('▸ item {n}:', { n }));

// Fixed texts on the page: data-t (content) and data-ta="title,placeholder,aria-label" (attributes).
// The Dutch source text is stored the first time, so that switching back and forth works.
export function translatePage(root = document) {
  document.documentElement.lang = current;
  for (const el of root.querySelectorAll('[data-untranslated]')) el.removeAttribute('data-untranslated');
  for (const el of /** @type {NodeListOf<HTMLElement>} */ (root.querySelectorAll('[data-t]'))) {
    if (!el.dataset.t) el.dataset.t = el.textContent.trim();
    el.textContent = t(el.dataset.t);
  }
  for (const el of /** @type {NodeListOf<HTMLElement>} */ (root.querySelectorAll('[data-ta]'))) {
    for (const a of el.dataset.ta.split(',')) {
      const k = 'en' + a.replace(/-/g, '');
      if (!(k in el.dataset)) el.dataset[k] = el.getAttribute(a) || '';
      el.setAttribute(a, t(el.dataset[k]));
    }
  }
  for (const s of /** @type {NodeListOf<HTMLSelectElement>} */ (root.querySelectorAll('select[data-language-select]'))) s.value = current;
}

// A choice of the person in front of the screen (a language menu); kept apart from what the site prescribes.
export function chooseLanguage(fresh) {
  try { localStorage.setItem(OWN_KEY, '1'); } catch { /* no storage */ }
  return setLanguage(fresh);
}
// The language of the site (settings = GET /api/settings: language and the role of who asks). An admin's choice is that
// setting, so an admin follows it; a user cannot change it and keeps the own choice, if there is one. The event with the
// settings carries no role: as long as that is unknown the own choice stays too.
/** @param {{ language?: string, role?: string }} settings */
export function applySiteLanguage({ language: site, role }) {
  let own = false;
  try { own = localStorage.getItem(OWN_KEY) === '1'; } catch { /* no storage */ }
  return role !== 'admin' && own ? false : setLanguage(site);
}

// Returns true if the language really changed.
export function setLanguage(fresh) {
  fresh = fresh === 'en' ? 'en' : 'nl';
  try { localStorage.setItem(KEY, fresh); } catch { /* no storage */ }
  if (fresh === current) return false;
  current = fresh;
  translatePage();
  globalThis.dispatchEvent?.(new Event('steward:translated')); // for what a script wrote with its own words (#858)
  return true;
}
