#!/usr/bin/env node
// Static checks of the touch gestures and the lightbox: the permission dialog is excluded in every gesture path, the
// outer 16 px are left to the system, the pages' text goes in through textContent, the new UI text is translated and the
// lightbox is wired into Escape handling and the chat page. Behaviour is in test-touch-page.mjs (browser).
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NL_PART3 } from '../public/js/language-nl-3.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
let good = 0, bad = 0;
const ok = (c, name) => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}`); };

const gestures = read('public/js/gestures.js'), lightbox = read('public/js/lightbox.js'), chat = read('public/js/chat.js');
ok(/id === 'permission'/.test(gestures) && /closest\?\.\('#permission'\)/.test(gestures), 'gestures: the permission dialog is excluded twice (stroke start and grips)');
ok(/EDGE_FREE_PX = 16/.test(gestures) && /clientX < EDGE_FREE_PX/.test(gestures), 'gestures: the outer 16 px are left to the system');
ok(/pointerType !== 'touch'/.test(gestures), 'gestures: touch only');
ok(!/innerHTML|insertAdjacentHTML/.test(gestures + lightbox), 'gestures and lightbox never build markup from text');
ok(/import '\.\/gestures\.js'/.test(chat) && /import '\.\/lightbox\.js'/.test(chat), 'both modules are loaded by the chat page');
ok(/registerEscape\('lightbox'/.test(lightbox), 'the lightbox is the top Escape layer');
const keys = [...lightbox.matchAll(/\bt\('([^']+)'\)/g)].map((m) => m[1]);
ok(keys.length >= 5 && keys.every((k) => k === 'Close' || NL_PART3[k]), `all lightbox texts have a Dutch translation (${keys.length})`);
console.log(`${good} ok, ${bad} failed`);
process.exit(bad ? 1 : 0);
