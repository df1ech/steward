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
  // #754
  ['combining grapheme joiner', 0x034f], ['variation selector 1', 0xfe00], ['variation selector 16', 0xfe0f], ['variation selector 17', 0xe0100], ['variation selector 256', 0xe01ef],
  ['Mongolian selector', 0x180b], ['Mongolian vowel separator', 0x180e], ['Khmer inherent vowel', 0x17b4], ['braille blank', 0x2800], ['object replacement', 0xfffc], ['musical begin beam', 0x1d173],
  ['shorthand overlap', 0x1bca0], ['null notehead', 0x1d159], ['Khitan filler', 0x16fe4], ['hieroglyph blank', 0x13441], ['Hangul choseong filler', 0x115f], ['halfwidth filler', 0xffa0],
  ['no-break space', 0xa0], ['em space', 0x2003], ['ideographic space', 0x3000], ['narrow no-break space', 0x202f],
])) {
  const s = `a${String.fromCodePoint(code)}b`;
  const written = `a⟨U+${code.toString(16).toUpperCase().padStart(4, '0')}⟩b`;
  ok(hasHiddenCharacters(s) && visibleText(s) === written, `${what} is written out`, visibleText(s));
}
// The whole class: no character that Unicode calls ignorable, a control, a format sign or a blank is left out.
{
  const missed = [];
  for (let cp = 0; cp <= 0x10ffff; cp++) {
    const s = String.fromCodePoint(cp);
    if (/[\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}\p{Z}]/u.test(s) !== hasHiddenCharacters(s) && ![0x09, 0x0a, 0x20, 0x2800, 0xfffc, 0x13441, 0x13442, 0x16fe4, 0x1d159].includes(cp)) missed.push(cp.toString(16));
  }
  ok(missed.length === 0, 'every ignorable, control, format and blank character counts, and no other', missed.slice(0, 10).join(' '));
}
// What an emoji keyboard types stays; one selector more, or one behind a letter, does not.
for (const s of ['echo "⚠️ done ✔️"', '❤️', 'a ▶️ b']) ok(!hasHiddenCharacters(s) && visibleText(s) === s, `an emoji stays as it is: ${s}`);
for (const [s, written] of [['⚠\ufe0f\ufe0f', '⚠\ufe0f⟨U+FE0F⟩'], ['⚠\ufe0e', '⚠⟨U+FE0E⟩'], ['x\ufe0f', 'x⟨U+FE0F⟩'], ['1\ufe0f', '1⟨U+FE0F⟩'], ['cat /etc/hostname\u{e0101}\u{e0102}', 'cat /etc/hostname⟨U+E0101⟩⟨U+E0102⟩']]) {
  ok(hasHiddenCharacters(s) && visibleText(s) === written, `written out: ${JSON.stringify(written)}`, visibleText(s));
}
{
  const { shownLine } = await import('../lib/agent/push-answer.js');
  const request = (command) => ({ tool: 'Bash', input: { command }, machine: 'lokaal (CT 116)', caption: 'x', uncertain: false });
  ok(shownLine(request('cat /etc/hostname')) !== null && shownLine(request(`cat /etc/hostname${'\u{e0110}'.repeat(11)}`)) === null, 'a command with hidden selectors gets no Allow button in a notification');
}
ok(hasHiddenCharacters('a\u200bb') && hasHiddenCharacters('a\u200bb'), 'asking twice gives the same answer (no state in the pattern)');
ok(visibleText(undefined) === '' && !hasHiddenCharacters(null), 'no text: nothing to show');
done();
