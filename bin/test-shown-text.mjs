// lib/shown-text.js: characters that draw nothing (controls, zero-width, bidirectional overrides) are written out where
// a person approves a text, and a text that has them never counts as fully shown (#313).
// Usage: node bin/test-shown-text.mjs
import { counter } from './fixtures/harness.mjs';
import { hasHiddenCharacters, visibleText } from '../lib/shown-text.js';

const { ok, done } = counter();
for (const s of ['', 'ls -l /etc', 'two\nlines\twith a tab', 'café — ünï ✓ 日本 😀', "awk '{print $1}' | sort"]) {
  ok(!hasHiddenCharacters(s) && visibleText(s) === s, `ordinary text stays as it is: ${JSON.stringify(s)}`);
}
for (const [what, code] of /** @type {[string, number][]} */ ([
  ['NUL', 0x00], ['backspace', 0x08], ['carriage return', 0x0d], ['escape', 0x1b], ['delete', 0x7f], ['next line', 0x85], ['soft hyphen', 0xad],
  ['zero-width space', 0x200b], ['right-to-left mark', 0x200f], ['line separator', 0x2028], ['left-to-right override', 0x202d], ['right-to-left override', 0x202e],
  ['word joiner', 0x2060], ['right-to-left isolate', 0x2067], ['Hangul filler', 0x3164], ['byte order mark', 0xfeff], ['tag character', 0xe0041],
])) {
  const s = `a${String.fromCodePoint(code)}b`;
  const written = `a⟨U+${code.toString(16).toUpperCase().padStart(4, '0')}⟩b`;
  ok(hasHiddenCharacters(s) && visibleText(s) === written, `${what} is written out`, visibleText(s));
}
ok(hasHiddenCharacters('a\u200bb') && hasHiddenCharacters('a\u200bb'), 'asking twice gives the same answer (no state in the pattern)');
ok(visibleText(undefined) === '' && !hasHiddenCharacters(null), 'no text: nothing to show');
done();
