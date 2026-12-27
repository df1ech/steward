// Text a person decides on (a command to approve) must show every character it has. Control characters, zero-width
// characters, variation selectors and the bidirectional overrides do not draw anything themselves but can carry hidden
// text, or hide or reorder what stands around them, and a blank that is not the space bar looks like a word boundary the
// shell does not see. They are written out (⟨U+202E⟩) and a text that has them never counts as "fully shown".
// No imports on purpose: the browser loads this same file (/static/shared/shown-text.js).

// Everything that draws nothing or only a blank, except a space, a tab and a line feed: by Unicode property, so that a
// new selector or filler is covered too, plus the few blank signs without such a property (braille blank, object
// replacement, null notehead, hieroglyph and Khitan fillers).
// The one exception is what an emoji keyboard types: a single U+FE0F right behind a pictograph (⚠️).
const HIDDEN = /(\p{Extended_Pictographic}\ufe0f)|(?![\t\n ])[\p{Cc}\p{Cf}\p{Zs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800\ufffc\u{13441}\u{13442}\u{16fe4}\u{1d159}]/gu;

/** @param {unknown} s */
export const visibleText = (s) => String(s ?? '').replace(HIDDEN, (c, emoji) => emoji ?? `⟨U+${(c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}⟩`);
/** @param {unknown} s */
export const hasHiddenCharacters = (s) => visibleText(s) !== String(s ?? '');
// For text that others wrote and that a person or a model reads as ordinary text (an issue, a file name): without them. A
// line separator stays a line break and an odd blank a space, so nothing is glued together.
/** @param {unknown} s */
export const withoutHidden = (s) => String(s ?? '').replace(/\r\n?|[\v\f\u0085\u2028\u2029]/g, '\n').replace(HIDDEN, (c, emoji) => emoji ?? (/\p{Zs}/u.test(c) ? ' ' : ''));
