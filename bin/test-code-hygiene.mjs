#!/usr/bin/env node
// Steward's own code conventions (docs/CODE-STYLE.md) that codecheck does not cover. No dependencies.
// Usage: node bin/test-code-hygiene.mjs [<app-dir>] [--allowlist file.json] [--write-allowlist file.json] [--list]
// Default: this app with bin/code-hygiene-allowlist.json. The allowlist only shrinks: more hits than allowed = new
// problem, fewer = stale entry (lower it in the same commit as the cleanup).
// Rules complement codecheck with Steward's own conventions (docs/CODE-STYLE.md).
import fs from 'node:fs';
import path from 'node:path';

const MAX_BYTES = 40 * 1024;
const SIMILAR = 0.5;
const jaccard = (a, b) => { let n = 0; for (const x of a) if (b.has(x)) n++; return n / (a.size + b.size - n || 1); };
const ROOTS = ['server.js', 'lib', 'bin', 'public/js', 'public/sw.js', 'deploy'];
// Stylesheets and shell/unit/sudoers files: only their comments are checked (history-comment, todo-without-ref).
const COMMENT_ROOTS = ['public', 'deploy', 'bin'];
const CSS_FILE = /\.css$/;
// nosemgrep: regex_dos — anchored constant patterns on a file name and the first line of an own source file
const HASH_FILE = (rel, src) => /\.(sh|service|timer|toml|example)$|(^|\/)sudoers[^/]*$/.test(rel) || (!/\.[a-z]+$/.test(path.basename(rel)) && /^#!\/bin\/(ba)?sh/.test(src));
const LOGGER = 'lib/log.js';
const RULES = ['history-comment', 'console-in-lib', 'commented-code', 'file-size', 'todo-without-ref', 'duplicate-helper', 'vacuous-assertion', 'network-in-test'];
// An assertion that can never fail (#631, #889): "or true", "or the variable is unset" and a count of at least nothing.
const VACUOUS = /^\s*(?!\/\/).*\bok\(.*(\|\|\s*true\b\s*\)?\s*[,)]|\|\|\s*process\.env\.\w+ === undefined|\.(n|length|size)\s*>=\s*0\s*\)?\s*[,)])/;
function scanAssertions(f, src, add) {
  if (!/^bin\/test-.*\.mjs$/.test(f)) return;
  src.split('\n').forEach((line, i) => { if (VACUOUS.test(line)) add('vacuous-assertion', f, i + 1, line.trim().slice(0, 100)); });
}

// A test that fetches a real site makes the gate depend on the network (#727). A file that asks STEWARD_TEST_INTERNET
// keeps such calls behind that switch; an expected refusal (denies, fails) needs no network.
const PUBLIC_FETCH = /\b(fetch|webFetch)\(\s*['"`]https?:\/\/([a-z0-9-]+\.)+(com|org|net|io|dev|nl|be)\b/i;
export const fetchesPublic = (src) => (src.includes('STEWARD_TEST_INTERNET') ? [] : src.split('\n')
  .map((line, i) => ({ line: i + 1, what: line.trim().slice(0, 100) })).filter((h) => PUBLIC_FETCH.test(h.what) && !/\b(denies|fails)\(|^\/\//.test(h.what)));
function scanNetwork(f, src, add) {
  if (/^bin\/test-(?!code-hygiene).*\.mjs$/.test(f)) for (const h of fetchesPublic(src)) add('network-in-test', f, h.line, h.what);
}

const HISTORY = [
  /(^|[\s(])\d+\.\d+[a-z]?(\s*\((item|punt|point)\s*\d+[a-z]?\))?:/i, // a version number with a colon, optionally with a work plan item, at the start of a comment
  /\bwas (first|eerst|previously)\b/i,
  /\bfix (for|voor)\b/i,
  /\b(old|oude) (page|name|path|version|option)\b.*\bnow\b/i,
  /\b20\d\d-[01]\d-[0-3]\d\b/, // a date: when something changed belongs in git, not in the code
  /\b(user|gebruiker) \d{4}\b/i, // a chat quote with the date the user said it
  /\((item|punt) \d+[a-z]?\)/i, // work plan item numbers
  /\b(since|from|until|sinds|vanaf) v?\d+\.\d{2}\b|[(,]\s*v?\d+\.\d{2}[,)]/i, // a version number after since/from/until, or as an item in parentheses
];
const TODO = /\b(TODO|FIXME|XXX|HACK)\b(?!\s*\((#\d+|[\w-]+ \d+[a-z]?|https?:\/\/[^)\s]+)\))/;
const CODE_LIKE = /^\s*(const|let|var|if|else|for|while|return|await|import|export|function|async|try|catch|switch|case)\b|[;{}]\s*$|^\s*[\w$.[\]]+\s*\(.*\)\s*;?\s*$|^\s*[\w$.[\]]+\s*=[^=]/;
const PROSE = /[A-Za-z]{2,} [a-z]{2,} [a-z]{2,} [a-z]{2,}/; // four words in a row: a sentence, not code
const looksLikeCode = (t) => CODE_LIKE.test(t) && !PROSE.test(t.replace(/(['"`]).*?\1/g, ""));

function walk(dir, rel, out) {
  const p = path.join(dir, rel);
  if (!fs.existsSync(p)) return;
  if (fs.statSync(p).isFile()) { if (/\.(m?js)$/.test(rel)) out.push(rel); return; }
  for (const e of fs.readdirSync(p, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    walk(dir, path.join(rel, e.name), out);
  }
}

// Splits source into comments with their start line. Handles strings, template literals (with ${} nesting)
// and regex literals well enough for linting our own code.
const REGEX_CAN_START = /^$|[(,=:[!&|?{};+\-*%<>~^]$|\b(return|typeof|case|in|of|new|delete|void|throw)$/;
function comments(src) {
  const s = { i: 0, line: 1, prev: '', stack: [], out: [] }; // stack: brace depth per open template literal
  while (s.i < src.length) step(src, s);
  return s.out;
}
function step(src, s) {
  const c = src[s.i], d = src[s.i + 1];
  if (c === '\n') { s.line++; s.i++; return; }
  if (s.stack.length && c === '}' && s.stack.at(-1) === 0) { s.stack.pop(); s.i = template(src, s, s.i + 1); return; }
  if (c === '/' && d === '/') { lineComment(src, s); return; }
  if (c === '/' && d === '*') { blockComment(src, s); return; }
  if (c === '"' || c === "'") { quoted(src, s, c); return; }
  if (c === '`') { s.i = template(src, s, s.i + 1); return; }
  if (c === '/' && REGEX_CAN_START.test(s.prev)) { regexLiteral(src, s); return; }
  if (s.stack.length && c === '{') s.stack[s.stack.length - 1]++;
  if (s.stack.length && c === '}') s.stack[s.stack.length - 1]--;
  if (!/\s/.test(c)) {
    const m = /^[\w$]+/.exec(src.slice(s.i, s.i + 40));
    if (m) { s.prev = m[0]; s.i += m[0].length; return; }
    s.prev = c;
  }
  s.i++;
}
function lineComment(src, s) {
  const j = src.indexOf('\n', s.i);
  const e = j < 0 ? src.length : j;
  s.out.push({ line: s.line, text: src.slice(s.i + 2, e), block: false });
  s.i = e;
}
function blockComment(src, s) {
  const j = src.indexOf('*/', s.i + 2);
  const e = j < 0 ? src.length : j + 2;
  const text = src.slice(s.i + 2, e - 2);
  s.out.push({ line: s.line, text, block: true });
  s.line += (text.match(/\n/g) || []).length;
  s.i = e;
}
function quoted(src, s, q) {
  let i = s.i + 1;
  while (i < src.length && src[i] !== q) {
    if (src[i] === '\\') i++;
    else if (src[i] === '\n') s.line++;
    i++;
  }
  s.i = i + 1;
  s.prev = 'x';
}
function regexLiteral(src, s) {
  let i = s.i + 1, cls = false;
  while (i < src.length && (cls || src[i] !== '/') && src[i] !== '\n') {
    if (src[i] === '\\') i++;
    else if (src[i] === '[') cls = true;
    else if (src[i] === ']') cls = false;
    i++;
  }
  i++;
  // nosemgrep: regex_dos — one character
  while (/[a-z]/i.test(src[i] || '')) i++;
  s.i = i;
  s.prev = 'x';
}
// Skips a template literal from j up to its end or to the next ${ (pushed on the stack); returns the new position.
function template(src, s, j) {
  while (j < src.length && src[j] !== '`') {
    if (src[j] === '\\') j++;
    else if (src[j] === '\n') s.line++;
    else if (src[j] === '$' && src[j + 1] === '{') { s.stack.push(0); return j + 2; }
    j++;
  }
  s.prev = 'x';
  return j + 1;
}

function scanComments(f, src, add) {
  let run = [];
  const flush = () => { if (run.length >= 3) add('commented-code', f, run[0].line, `${run.length} lines`); run = []; };
  for (const c of comments(src)) {
    if (HISTORY.some((re) => re.test(c.text))) add('history-comment', f, c.line, c.text.trim().slice(0, 60));
    if (TODO.test(c.text)) add('todo-without-ref', f, c.line, c.text.trim().slice(0, 60));
    const code = !c.block && looksLikeCode(c.text);
    if (code && (!run.length || run[run.length - 1].line === c.line - 1)) run.push(c);
    else { flush(); if (code) run.push(c); }
  }
  flush();
}
// Comments of stylesheets (/* … */) and of shell, unit and sudoers files (# …, not the #! line).
function otherComments(f, src) {
  // nosemgrep: regex_dos — lazy match of a comment in an own stylesheet, linear
  if (CSS_FILE.test(f)) return [...src.matchAll(/\/\*([\s\S]*?)\*\//g)].map((m) => ({ text: m[1], line: src.slice(0, m.index).split('\n').length }));
  if (!HASH_FILE(f, src)) return [];
  return src.split('\n').map((l, i) => ({ text: l, line: i + 1 })).filter((c) => /^\s*#(?!!)/.test(c.text)).map((c) => ({ ...c, text: c.text.replace(/^\s*#/, '') }));
}
function scanOtherComments(f, src, add) {
  for (const c of otherComments(f, src)) {
    if (HISTORY.some((re) => re.test(c.text))) add('history-comment', f, c.line, c.text.trim().slice(0, 60));
    if (TODO.test(c.text)) add('todo-without-ref', f, c.line, c.text.trim().slice(0, 60));
  }
}
function walkOther(dir, rel, out) {
  const p = path.join(dir, rel);
  if (!fs.existsSync(p)) return;
  if (fs.statSync(p).isFile()) { if (!/\.(m?js|json|md|html|png|svg|ico|webmanifest)$/.test(rel) && !rel.startsWith('bin/fixtures/')) out.push(rel); return; }
  for (const e of fs.readdirSync(p, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    walkOther(dir, path.join(rel, e.name), out);
  }
}
function scanConsole(f, src, add) {
  if (!f.startsWith('lib/') || f === LOGGER) return;
  const code = src.replace(/\/\/[^\n]*/g, '');
  for (const m of code.matchAll(/\bconsole\.(log|info|warn|error|debug)\s*\(/g)) add('console-in-lib', f, code.slice(0, m.index).split('\n').length, m[0]);
}
// Private (non-exported) top-level helpers: same name in two modules usually means a copied helper.
const HELPER_DEF = /^(?:async\s+)?function\s+([\w$]+)|^(?:const|let)\s+([\w$]+)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[\w$]+)\s*=>/;
function collectHelpers(f, src, helpers) {
  if (f.startsWith('bin/test-')) return;
  const lines = src.split('\n');
  lines.forEach((l, n) => {
    const m = HELPER_DEF.exec(l);
    if (!m) return;
    let end = n;
    // nosemgrep: regex_dos — one line of the own source tree, linear
    if (!/[;}]\s*(\/\/.*)?$/.test(l) || /\{\s*$/.test(l)) while (end < lines.length - 1 && !/^[}\]]/.test(lines[end])) end++;
    const body = lines.slice(n, end + 1).join('\n').replace(/^[^=(]*/, '');
    const name = m[1] || m[2];
    helpers[name] ??= [];
    helpers[name].push({ at: `${f}:${n + 1}`, tier: f.startsWith('public/') ? 'browser' : 'server', tokens: new Set(body.match(/[\w$]+|[^\s\w]/g) || []) });
  });
}
// Same name, same tier, other module, similar body (token Jaccard >= SIMILAR): a copied helper.
function reportDuplicates(helpers, add) {
  for (const [name, defs] of Object.entries(helpers)) {
    for (const a of defs) {
      const twins = defs.filter((b) => b !== a && b.tier === a.tier && b.at.split(':')[0] !== a.at.split(':')[0] && jaccard(a.tokens, b.tokens) >= SIMILAR);
      if (twins.length) add('duplicate-helper', a.at.split(':')[0], +a.at.split(':')[1], `${name} (also ${twins.map((t) => t.at).join(', ')})`);
    }
  }
}

export function scan(dir) {
  const files = [];
  for (const r of ROOTS) walk(dir, r, files);
  const hits = Object.fromEntries(RULES.map((r) => [r, {}]));
  const add = (rule, file, line, what) => { hits[rule][file] ??= []; hits[rule][file].push({ line, what }); };
  const helpers = {};
  for (const f of files) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    if (Buffer.byteLength(src) > MAX_BYTES) add('file-size', f, 0, `${Math.round(Buffer.byteLength(src) / 1024)} KB`);
    scanComments(f, src, add);
    scanConsole(f, src, add);
    scanAssertions(f, src, add);
    scanNetwork(f, src, add);
    collectHelpers(f, src, helpers);
  }
  reportDuplicates(helpers, add);
  const other = [];
  for (const r of COMMENT_ROOTS) walkOther(dir, r, other);
  for (const f of other) scanOtherComments(f, fs.readFileSync(path.join(dir, f), 'utf8'), add);
  return hits;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) {
  const args = process.argv.slice(2);
  const app = path.join(path.dirname(new URL(import.meta.url).pathname), '..');
  const valued = ['--allowlist', '--write-allowlist']; // --list takes no value: what follows it is the folder
  const dir = args.find((a, i) => !a.startsWith('--') && !valued.includes(args[i - 1])) || app;
  const given = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
  const opt = (n) => given(n) ?? (n === '--allowlist' && !args.includes('--write-allowlist') ? path.join(app, 'bin', 'code-hygiene-allowlist.json') : null);
  const hits = scan(dir);
  const counts = Object.fromEntries(RULES.map((r) => [r, Object.fromEntries(Object.entries(hits[r]).sort().map(([f, h]) => [f, h.length]))]));
  if (opt('--write-allowlist')) fs.writeFileSync(opt('--write-allowlist'), `${JSON.stringify(counts, null, 2)}\n`);
  const allow = opt('--allowlist') ? JSON.parse(fs.readFileSync(opt('--allowlist'), 'utf8')) : null;
  let fail = 0;
  for (const r of RULES) {
    const total = Object.values(counts[r]).reduce((a, b) => a + b, 0);
    console.log(`${r}: ${total} in ${Object.keys(counts[r]).length} files`);
    for (const [f, n] of Object.entries(counts[r])) {
      const max = allow?.[r]?.[f] ?? 0;
      if (allow && n > max) { fail++; console.log(`  FAIL ${f}: ${n} > allowed ${max}`); for (const h of hits[r][f]) console.log(`    ${f}:${h.line} ${h.what}`); }
      else if (allow && n < max) { fail++; console.log(`  FAIL ${f}: ${n} < allowed ${max} — lower the allowlist entry`); }
      if (args.includes('--list')) for (const h of hits[r][f]) console.log(`    ${f}:${h.line} ${h.what}`);
    }
    if (allow) for (const f of Object.keys(allow[r] || {})) if (!(f in counts[r])) { fail++; console.log(`  FAIL ${f}: 0 < allowed ${allow[r][f]} — remove the allowlist entry`); }
  }
  if (allow) console.log(fail ? `FAIL: ${fail}` : 'OK');
  process.exitCode = fail ? 1 : 0;
}
