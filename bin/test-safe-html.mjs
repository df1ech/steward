#!/usr/bin/env node
// Text that Steward did not write becomes HTML in one place only, public/js/safe-html.js (#323): a page script that sets
// HTML itself, or calls marked or DOMPurify, would bring back forms and ids from an answer. What the function lets through
// is tested in a real browser: bin/test-answer-html-browser.mjs.
// Usage: node bin/test-safe-html.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const JS = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'public/js');
const HTML_FROM_TEXT = /\.(inner|outer)HTML\s*\+?=|insertAdjacentHTML|createContextualFragment|setHTML|parseHTML|DOMParser|document\.write|DOMPurify|marked\.(parse|marked)|\bsrcdoc\b/;
let failed = 0;
const ok = (c, name, extra = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${c ? '' : ` — ${extra}`}`); if (!c) failed++; };

const scripts = fs.readdirSync(JS).filter((f) => f.endsWith('.js'));
const source = (f) => fs.readFileSync(path.join(JS, f), 'utf8');
const hits = [];
for (const f of scripts) {
  if (f === 'safe-html.js') continue;
  source(f).split('\n').forEach((line, i) => {
    if (!/^\s*(\/\/|\*|\/\*)/.test(line) && HTML_FROM_TEXT.test(line)) hits.push(`${f}:${i + 1} ${line.trim().slice(0, 100)}`);
  });
}
ok(scripts.length > 50, 'the page scripts are found', String(scripts.length));
ok(!hits.length, 'no page script makes HTML from text itself', hits.join(' | '));
const users = scripts.filter((f) => f !== 'safe-html.js' && /\bsafeHtml\(/.test(source(f)));
const PAGES = ['chat-head.js', 'chat-markdown.js', 'code-review.js', 'gemini-review.js', 'issue.js', 'workplans.js'];
ok(PAGES.every((f) => users.includes(f)), 'every page that shows Markdown uses safeHtml', users.join(' '));

console.log(failed ? `${failed} FAIL` : 'all OK');
process.exit(failed ? 1 : 0);
