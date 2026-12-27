// Guard: every element id that a browser script looks up by a fixed name exists in a page or is created by a script.
// A lookup of a missing id returns null; using that while a module loads stops the whole page.
// Usage: node bin/test-element-ids.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const read = (dir, ext) => fs.readdirSync(dir).filter((f) => f.endsWith(ext)).map((f) => ({ file: f, text: fs.readFileSync(path.join(dir, f), 'utf8') }));

const DEFINED = /\bid(?:="|\s*[=:]\s*['"`])([\w-]+)/g;
const LOOKUP = /(?:\$(?:field)?|getElementById)\(['"]([\w-]+)['"]\)/g;
const idsIn = (files) => new Set(files.flatMap(({ text }) => [...text.matchAll(DEFINED)].map((m) => m[1])));
const missingIds = (scripts, ids) => scripts.flatMap(({ file, text }) => [...text.matchAll(LOOKUP)].filter((m) => !ids.has(m[1])).map((m) => `${file}: ${m[1]}`));

const pages = read(PUBLIC, '.html');
const scripts = read(path.join(PUBLIC, 'js'), '.js');
let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` ${detail}`}`); if (!ok) failed++; };

const probe = missingIds([{ file: 'probe.js', text: "$('present'); $('absent').focus();" }], idsIn([{ file: 'probe.html', text: '<p id="present">' }]));
check('the guard sees a missing id', probe.length === 1 && probe[0] === 'probe.js: absent', probe.join(', '));
const probeField = missingIds([{ file: 'probe.js', text: "$field('gone').value;" }], new Set());
check('the guard also sees a lookup through $field', probeField.length === 1 && probeField[0] === 'probe.js: gone', probeField.join(', '));
const lookups = scripts.reduce((n, { text }) => n + [...text.matchAll(LOOKUP)].length, 0);
check('the scripts contain lookups', lookups > 100, `only ${lookups}`);
const missing = [...new Set(missingIds(scripts, idsIn([...pages, ...scripts])))];
check('every looked-up id exists', missing.length === 0, missing.join(', '));
process.exit(failed ? 1 : 0);
