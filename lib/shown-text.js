// Text a person decides on (a command to approve) must show every character it has. Control characters, zero-width
// characters and the bidirectional overrides do not draw anything themselves but can hide or reorder what stands
// around them, so they are written out (⟨U+202E⟩) and a text that has them never counts as "fully shown".
// No imports on purpose: the browser loads this same file (/static/shared/shown-text.js).

// Everything that draws nothing, except a tab and a line feed.
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are exactly what this looks for
const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u115f\u1160\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufeff\uffa0\ufff9-\ufffb]|[\u{e0000}-\u{e007f}]/gu;

/** @param {unknown} s */
export const hasHiddenCharacters = (s) => String(s ?? '').search(HIDDEN) >= 0;
/** @param {unknown} s */
export const visibleText = (s) => String(s ?? '').replace(HIDDEN, (c) => `⟨U+${(c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}⟩`);
