#!/usr/bin/env node
// Static checks for the theme switch: every page loads theme-boot.js synchronously in the <head> (before any
// stylesheet or module, so there is no flash), no page carries an inline script (the CSP forbids it), and the status
// dots have shapes and a reduced-motion rule.
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { publicRoot } from './fixtures/browser.mjs';

let good = 0, bad = 0;
const ok = (c, n, x = '') => { c ? good++ : bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${n}${x ? ` — ${x}` : ''}`); };
for (const f of fs.readdirSync(publicRoot).filter((n) => n.endsWith('.html'))) {
  const s = fs.readFileSync(path.join(publicRoot, f), 'utf8');
  const head = s.slice(s.indexOf('<head>'), s.indexOf('</head>'));
  const boot = head.indexOf('<script src="/static/js/theme-boot.js"></script>');
  ok(boot > 0, `${f}: theme-boot.js is a plain (no defer/module) script in the head`);
  const firstOther = Math.min(...['<link rel="stylesheet"', 'type="module"'].map((k) => (head.indexOf(k) < 0 ? Infinity : head.indexOf(k))));
  ok(boot > 0 && boot < firstOther, `${f}: it comes before every stylesheet and module`);
  ok(!/<script(?![^>]*\bsrc=)[^>]*>/.test(s), `${f}: no inline script`);
}
const boot = fs.readFileSync(path.join(publicRoot, 'js/theme-boot.js'), 'utf8');
ok(/prefers-color-scheme: light/.test(boot) && /steward-theme/.test(boot), 'theme-boot.js handles system and the stored choice');
const chat = fs.readFileSync(path.join(publicRoot, 'chat.css'), 'utf8');
ok(/\.dot\.busy[^{]*\{[^}]*dot-spin/.test(chat) && /\.dot\.waiting::after[^{]*\{[^}]*"!"/.test(chat) && /\.dot\.error::after[^{]*\{[^}]*✕/.test(chat), 'dots differ by shape: ring, "!", ✕');
ok(/prefers-reduced-motion: reduce\)\s*\{[^}]*\.dot[^}]*animation: none/.test(chat), 'reduced motion stops the dot animation');
const dot = fs.readFileSync(path.join(publicRoot, 'js/status-dot.js'), 'utf8');
ok(/aria-label/.test(dot), 'setDot sets an aria-label');
console.log(`${good} ok, ${bad} failed`);
process.exit(bad ? 1 : 0);
