// Guard: no site data (private addresses, site host and user names, site paths, guest numbers, site file names and
// helpers, the site's node path and locale) in the code. Site data belongs in
// /etc/steward (lib/config.js); examples and fixtures use documentation addresses (RFC 5737) and example.lan.
// Usage: node bin/test-no-site-data.mjs [--list] [--dir <tree>]   Allowed exceptions: bin/site-data-allowlist.json { file: { rule: reason } }.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// --dir <tree>: check another tree (used to prove the rules on a probe tree); default this app.
const DIR_ARG = process.argv.indexOf('--dir');
const APP = DIR_ARG > 0 ? path.resolve(process.argv[DIR_ARG + 1]) : path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOTS = ['server.js', 'lib', 'public', 'bin', 'deploy', 'docs', 'CHANGELOG.md', 'README.md', 'CONTRIBUTING.md', 'SECURITY.md', 'SUPPORT.md', 'CODE_OF_CONDUCT.md', 'THIRD_PARTY_NOTICES.md'];
const SKIP_FILE = /\.(png|jpg|jpeg|gif|webp|ico|woff2?|ttf)$/i;
const SELF = 'bin/test-no-site-data.mjs';
const ALLOWLIST = path.join(APP, 'bin', 'site-data-allowlist.json');
// Each rule: a name and a pattern. Terms are built from parts so this file does not match itself in other tools.
const term = (...parts) => parts.join('');
/** @type {Array<[string, RegExp, string?]>} */
const RULES = [
  ['private-ip', /(?<![\d.])(10\.\d{1,3}|172\.(1[6-9]|2\d|3[01])|192\.168)\.\d{1,3}\.\d{1,3}(?![\d.])/],
  ['site-path', /(?<![\w.])\/(mnt|root)\//],
  // Only for the code that ships (not the tests and their fixtures, which may name example sites):
  ['site-ct', /\bCT ?1\d\d\b/, 'code'],
  ['site-helper', new RegExp(`\\b(${term('afs', 'luit')}|${term('wl', 'og')}|${term('stem', 'pel')})\\b|\\/${term('terug', 'val')}\\b|\\b${term('terug', 'val')} (bestand|steward)\\b`), 'code'],
  ['site-node', new RegExp(`/opt/node/${term('hui', 'dig')}|\\b${term('hui', 'dig')}/bin\\b`), 'code'],
  ['site-locale', new RegExp(`\\b(${term('nl-', 'BE')}|${term('Europe/', 'Brussels')})\\b`), 'code'],
];
// Test files and their fixtures: example data, outside the 'code' rules.
const TEST_FILE = /^bin\/(test-[^/]+\.mjs|fixtures\/)/;

function walk(rel, out) {
  const p = path.join(APP, rel);
  let st;
  try { st = fs.statSync(p); } catch { return; }
  // nosemgrep: regex_dos — constant pattern on a file name
  if (st.isFile()) { if (!SKIP_FILE.test(rel)) out.push(rel); return; }
  for (const e of fs.readdirSync(p, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.') || e.name === 'vendor') continue;
    walk(path.join(rel, e.name), out);
  }
}

const allow = fs.existsSync(ALLOWLIST) ? JSON.parse(fs.readFileSync(ALLOWLIST, 'utf8')) : {};
const files = [];
for (const r of ROOTS) walk(r, files);
const hits = [];
for (const f of files) {
  if (f === SELF) continue;
  const lines = fs.readFileSync(path.join(APP, f), 'utf8').split('\n');
  lines.forEach((line, i) => {
    // nosemgrep: regex_dos — patterns of this test on a line of the own source tree
    for (const [rule, re, scope] of RULES) if ((scope !== 'code' || !TEST_FILE.test(f)) && re.test(line) && !allow[f]?.[rule]) hits.push(`${f}:${i + 1}: ${rule}: ${line.trim().slice(0, 120)}`);
  });
}
// An allowlist entry that no longer matches anything is stale: remove it.
const stale = [];
for (const [f, rules] of Object.entries(allow)) for (const rule of Object.keys(rules)) {
  const re = RULES.find(([n]) => n === rule)?.[1];
  const text = fs.existsSync(path.join(APP, f)) ? fs.readFileSync(path.join(APP, f), 'utf8') : '';
  if (!re || !text.split('\n').some((l) => re.test(l))) stale.push(`${f}: ${rule}`);
}
if (process.argv.includes('--list')) for (const h of hits) console.log(h);
for (const h of hits.slice(0, 30)) console.log(`FAIL ${h}`);
for (const s of stale) console.log(`FAIL stale allowlist entry (remove it): ${s}`);
console.log(hits.length || stale.length ? `${hits.length} site-data hits, ${stale.length} stale entries in ${files.length} files` : `OK: no site data in ${files.length} files`);
process.exit(hits.length || stale.length ? 1 : 0);
