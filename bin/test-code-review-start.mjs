// Gemini code review: only the admin route can start a review. No timer, no startup hook and no work-plan hook may call
// start(); the only importer of lib/code-review.js is the route registration (chat-routes.js). The runtime side
// (startup recovery never resumes a review) is in test-code-review.mjs.
// Usage: node bin/test-code-review-start.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { counter } from './fixtures/harness.mjs';

const { ok, done } = counter();
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIB = path.join(ROOT, 'lib');
const code = (f) => fs.readFileSync(path.join(LIB, f), 'utf8');
const noComments = (s) => s.replace(/^\s*\/\/.*$/gm, '');

const libFiles = fs.readdirSync(LIB, { recursive: true }).map(String).filter((f) => f.endsWith('.js'));
const importers = libFiles.filter((f) => /from '\.{1,2}\/(lib\/)?code-review\.js'/.test(code(f)));
ok(importers.join() === 'chat-routes.js', 'lib/code-review.js is only imported by the route registration', importers.join());
const cr = noComments(code('code-review.js'));
ok((cr.match(/\bstart\(/g) || []).length === 2 && /reply\.code\(202\)/.test(cr), 'start() is defined once and called once, by the POST route (202)');
ok(!/set(Interval|Immediate)\(/.test(cr), 'no interval or immediate timers in lib/code-review.js');
ok(!/workplan|werkplan/i.test(cr), 'no work-plan hook in lib/code-review.js');
const workplanFiles = libFiles.filter((f) => /workplan|werkplan/i.test(f));
ok(workplanFiles.length > 0 && workplanFiles.every((f) => !/code-review/.test(code(f))), 'no work-plan module refers to the code review', workplanFiles.join());
done();
