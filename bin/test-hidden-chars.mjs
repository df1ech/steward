#!/usr/bin/env node
// Hidden Unicode in pasted or dropped text (public/js/hidden-chars.js): tag characters, zero-width characters, bidi
// overrides and controls are removed and counted by kind; emoji sequences, ordinary text, tabs, newlines, plain
// direction marks and script joiners stay; the range of a dropped text is found from the old and the new value.
import './fixtures/env.mjs';
import { cleanHidden, insertedRange } from '../public/js/hidden-chars.js';

let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${!c && extra ? ` — ${extra}` : ''}`); };
const cp = (...n) => String.fromCodePoint(...n);

const tags = cp(0xE0041, 0xE0042, 0xE0043);
let r = cleanHidden(`a${tags}b`);
ok(r.text === 'ab' && r.removed === 3 && r.kinds.tag === 3, 'tag characters are removed and counted', JSON.stringify(r));
r = cleanHidden(`x\u200By\u2060z\uFEFF`);
ok(r.text === 'xyz' && r.kinds['zero-width'] === 3, 'zero-width characters are removed', JSON.stringify(r));
r = cleanHidden('a\u202Eb\u2066c\u2069');
ok(r.text === 'abc' && r.kinds.bidi === 3, 'bidi overrides and isolates are removed', JSON.stringify(r));
r = cleanHidden('a\u0000b\u0007c\u0085d\u007F');
ok(r.text === 'abcd' && r.kinds.control === 4, 'control characters are removed', JSON.stringify(r));
r = cleanHidden(`a${cp(0xE0100)}b`);
ok(r.text === 'ab' && r.kinds.selector === 1, 'supplementary variation selectors are removed');

const family = cp(0x1F468, 0x200D, 0x1F469, 0x200D, 0x1F467);
const heart = `${cp(0x2764, 0xFE0F, 0x200D, 0x1F525)}`;
r = cleanHidden(`${family} ${heart}`);
ok(r.removed === 0 && r.text === `${family} ${heart}`, 'an emoji ZWJ sequence stays whole');
r = cleanHidden(`${family}${tags}`);
ok(r.text === family && r.removed === 3, 'hidden tags after an emoji go, the emoji stays');
r = cleanHidden('co\u200Dde and a\u200Cb');
ok(r.text === 'code and ab' && r.kinds['zero-width'] === 2, 'a joiner between Latin letters is hidden text and goes');
r = cleanHidden('\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645');
ok(r.removed === 0, 'the ZWNJ between Persian letters stays');
r = cleanHidden(`${cp(0x1F468)}\u200D\u200B\u200D${cp(0x1F469)}`);
ok(!r.text.includes('\u200D') && r.removed === 3, 'a run of joiners and zero-width characters is removed completely');
const code = 'if (a\t&&\r\n  b) {\n  return "\u00E9\u4E2D\u{1F600}";\n}\n\u200Elrm\u200F';
r = cleanHidden(code);
ok(r.removed === 0 && r.text === code, 'ordinary code, tabs, line breaks, accents, CJK, emoji and LRM/RLM stay');
ok(cleanHidden('').removed === 0 && cleanHidden(null).text === '', 'empty and null input');
r = cleanHidden(`${tags}${cp(0x200B)}`);
ok(r.text === '' && r.removed === 4, 'text that is entirely hidden becomes empty');

// Drop: the inserted piece is the difference between the old and the new value.
const range = (a, b) => { const x = insertedRange(a, b); return b.slice(x.start, x.end); };
ok(range('hello world', 'hello big world') === 'big ', 'insertedRange: a piece in the middle');
ok(range('', 'abc') === 'abc' && range('abc', 'abc') === '', 'insertedRange: into an empty field, and no change');
ok(range('ab', 'a\u{1F600}b') === '\u{1F600}', 'insertedRange: an emoji');
ok(range('a\u{1F600}', 'a\u{1F600}\u{1F600}') === '\u{1F600}', 'insertedRange: a surrogate pair is not split');
ok(range('aa', 'a\u200Ba') === '\u200B', 'insertedRange: a hidden character between equal ones');


console.log(`${good} ok, ${bad} failed`);
process.exit(bad ? 1 : 0);
