// Hidden Unicode in text that a person pastes or drops into the composer. Pure functions, no DOM: unit-tested in
// bin/test-hidden-chars.mjs. Tag characters and invisible selectors can smuggle instructions that nobody sees, bidi
// overrides can make text read differently from what it says, so they are removed from new input (never from
// existing messages) and the composer tells how many were removed.

// Order of the kinds in the notice.
export const KINDS = ['tag', 'selector', 'zero-width', 'bidi', 'control'];

const EMOJI_PART = /^(?:\p{Extended_Pictographic}|\uFE0F|[\u{1F3FB}-\u{1F3FF}]|\u20E3)$/u;
const SCRIPT_LETTER = /^[\p{L}\p{M}]$/u;
const LATIN = /^\p{Script=Latin}$/u;

function kindOf(cp) {
  if (cp >= 0xE0000 && cp <= 0xE007F) return 'tag'; // also the tags of subdivision flags: that emoji falls back to a plain flag
  if (cp >= 0xE0100 && cp <= 0xE01EF) return 'selector'; // supplementary variation selectors, a known way to hide data
  if (cp === 0x200C || cp === 0x200D) return 'joiner';
  if (cp === 0x200B || cp === 0x2060 || (cp >= 0x2061 && cp <= 0x2064) || cp === 0xFEFF || cp === 0x180E) return 'zero-width';
  if ((cp >= 0x202A && cp <= 0x202E) || (cp >= 0x2066 && cp <= 0x2069)) return 'bidi'; // embeddings, overrides, isolates; the plain marks LRM/RLM stay
  if ((cp < 0x20 && cp !== 9 && cp !== 10 && cp !== 13) || cp === 0x7F || (cp >= 0x80 && cp <= 0x9F)) return 'control';
  return null;
}

// A joiner is needed (and kept) inside an emoji sequence (ZWJ) or between letters of a non-Latin script (the Persian ZWNJ).
function joinerKept(cp, before, after) {
  if (!before || !after) return false;
  if (cp === 0x200D && EMOJI_PART.test(before) && EMOJI_PART.test(after)) return true;
  return [before, after].every((c) => SCRIPT_LETTER.test(c) && !LATIN.test(c) && c.codePointAt(0) > 0x7F);
}

// → { text, removed, kinds: { tag: n, ... } }; removed counts code points.
export function cleanHidden(input) {
  const text = String(input ?? '');
  const kinds = {};
  let removed = 0;
  const chars = Array.from(text);
  const out = [];
  chars.forEach((c, i) => {
    let kind = kindOf(c.codePointAt(0));
    if (kind === 'joiner') kind = joinerKept(c.codePointAt(0), chars[i - 1], chars[i + 1]) ? null : 'zero-width';
    if (!kind) { out.push(c); return; }
    kinds[kind] = (kinds[kind] || 0) + 1; removed++;
  });
  return { text: removed ? out.join('') : text, removed, kinds };
}

// The part of `now` that was inserted compared with `before` (a drop changes the field at one place): the range
// between the common beginning and the common end. Never splits a surrogate pair.
export function insertedRange(before, now) {
  const max = Math.min(before.length, now.length);
  let p = 0; while (p < max && before[p] === now[p]) p++;
  let s = 0; while (s < max - p && before[before.length - 1 - s] === now[now.length - 1 - s]) s++;
  const high = (c) => c >= 0xD800 && c <= 0xDBFF, low = (c) => c >= 0xDC00 && c <= 0xDFFF;
  if (p > 0 && p < now.length && high(now.charCodeAt(p - 1)) && low(now.charCodeAt(p))) p--;
  let end = now.length - s;
  if (end > 0 && end < now.length && high(now.charCodeAt(end - 1)) && low(now.charCodeAt(end))) end++;
  return { start: p, end: Math.max(p, end) };
}
