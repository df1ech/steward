// Small text helpers shared by the server modules.

// Server text that the user sees goes to the browser as a key plus values ({ s, w }), so that the browser
// translates it. The key is the Dutch text with {placeholders}, like in public/js/language.js. A value may itself be
// { s, w } again (e.g. a permission description inside "Toegestaan: {o}"). Value 'm' is always a target machine.
// The DB keeps the filled-in text; details.vertaal stores { s, w }.
/**
 * A text as translation key plus values.
 * A value may also be a list { l: [values], j: separator }: every part is translated on its own.
 * @typedef {{ s: string, w?: Record<string, unknown> }} Translation
 */
/** @param {string} s @param {Record<string, unknown>} [w] @returns {Translation} */
export const tk = (s, w) => (w ? { s, w } : { s });

export const tl = (list, separator = ', ') => ({ l: list, j: separator });

// All placeholders in one pass: a value (an item title, an answer) that itself holds "{n}" stays as it is.
export function fill(v) {
  if (v && typeof v === 'object' && Array.isArray(v.l)) return v.l.map(fill).join(v.j ?? ', ');
  if (v == null || typeof v !== 'object' || typeof v.s !== 'string') return v == null ? '' : String(v);
  const w = v.w;
  return w ? v.s.replace(/\{(\w+)\}/g, (all, k) => (Object.hasOwn(w, k) ? fill(w[k]) : all)) : v.s;
}

// One line of at most n characters, with … when it was cut.
export function shorten(s, n) {
  s = String(s || '').replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

// A number written with a decimal comma or point ("1,5" → 1.5); NaN when it is not a number.
export const decimal = (t) => Number(String(t).replace(',', '.'));

// Every run of blanks that holds a line break becomes one space; other blanks stay. Same result as
// replace(/\s*\n\s*/g, ' '), which backtracks quadratically on long runs of blanks without a line break.
export const unwrapLines = (s) => s.replace(/\s+/g, (w) => (w.includes('\n') ? ' ' : w));

// Text between the first open tag and the first close tag after it, or null. Same as /<a>(.*?)<\/a>/ without the
// quadratic search of the lazy regex when an open tag has no close tag.
export function between(t, open, close) {
  const i = t.indexOf(open);
  if (i < 0) return null;
  const j = t.indexOf(close, i + open.length);
  return j < 0 ? null : t.slice(i + open.length, j);
}
// The same within one line (what . in /<a>(.*?)<\/a>/ allows: \n is already a space here, \r \u2028 \u2029 are not).
export function betweenOnLine(t, open, close) {
  for (const line of t.split(/[\r\u2028\u2029]/)) {
    const r = between(line, open, close);
    if (r !== null) return r;
  }
  return null;
}

// s without the characters of chars at its end. Same as replace(/[chars]+$/, '') without the quadratic search the
// regex does on a long run of those characters followed by something else.
export function trimTrailing(s, chars) {
  let end = s.length;
  while (end > 0 && chars.includes(s[end - 1])) end--;
  return s.slice(0, end);
}

// Line patterns (m flag) start with ^[^\S\n\r\u2028\u2029]* instead of ^\s*: \s* also eats line breaks, so every
// blank line before the text was tried as a start (quadratic on a long run of them). The groups stay the same; only
// the match starts on the line itself. withoutLine() removes such a match together with the blank lines right
// before it, which is exactly what text.replace(/^\s*…/m, '') removed.
export function withoutLine(text, re) {
  const m = re.exec(text);
  if (!m) return text;
  let start = m.index;
  while (start > 0 && /\s/.test(text[start - 1])) start--; // nosemgrep: regex_dos — one character
  const lineStart = start === 0 ? 0 : text.slice(start, m.index).search(/[\n\r\u2028\u2029]/);
  const from = start === 0 ? 0 : lineStart < 0 ? m.index : start + lineStart + 1;
  return text.slice(0, from) + text.slice(m.index + m[0].length);
}

// Text for between tags or inside a double-quoted attribute of HTML that the server or a build script writes.
export const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
