#!/usr/bin/env node
// Unit test of the freeze point of the live Markdown (public/js/live-split.js, #142).
import './fixtures/env.mjs';
import assert from 'node:assert/strict';
import { frozenEnd } from '../public/js/live-split.js';

const cut = (t) => t.slice(0, frozenEnd(t));
assert.equal(frozenEnd(''), 0);
assert.equal(cut('one\n\ntwo'), 'one\n\n', 'freezes up to the last blank line');
assert.equal(cut('one\n\ntwo\n\nthree'), 'one\n\ntwo\n\n');
assert.equal(cut('para\n\n```bash\nls\n\necho hi\n'), 'para\n\n', 'a blank line inside an open fence does not freeze');
assert.equal(cut('para\n\n```bash\nls\n\necho hi\n```\n\nafter'), 'para\n\n```bash\nls\n\necho hi\n```\n\n', 'a closed fence freezes');
assert.equal(cut('~~~\na\n\nb\n~~~\n\nx'), '~~~\na\n\nb\n~~~\n\n', 'tilde fences');
assert.equal(cut('````\n```\n\n```\n````\n\nz'), '````\n```\n\n```\n````\n\n', 'a shorter fence inside a longer one does not close it');
assert.equal(cut('| a | b |\n|---|---|\n| 1 | 2 |\n'), '', 'a table without a blank line stays in the tail');
assert.equal(cut('text\n  \nmore'), 'text\n  \n', 'whitespace-only line counts as blank');
assert.equal(cut('line\n'), '', 'no blank line yet');
// Property: the freeze point never moves back as text is appended.
const full = 'intro\n\n```js\nlet a = 1;\n\nlet b = 2;\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nend\n\n```py\nunclosed\n\n';
let last = 0;
for (let i = 0; i <= full.length; i++) { const e = frozenEnd(full.slice(0, i)); assert.ok(e >= last, `monotonic at ${i}`); last = e; }
console.log('ok live-split');
