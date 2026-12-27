// Catches leftovers of renames and splits: functions/variables used but never declared in the code (a
// ReferenceError at runtime), CSS ids/classes/attribute values that nothing in the HTML or JS can ever match, select
// values the JS expects but the HTML does not offer, client calls to API routes that do not exist, client maps and
// comparisons on server enums (state/kind/source) with values the server never sends, classes the JS sets without a
// CSS rule, and Dutch words left in protocol values and server texts. Every check works on names it reads from the
// tree, so a later rename is checked the same way; each one is proven on a small probe tree that must fail.
// optional: devtools
// Usage: node bin/test-leftovers.mjs [--dir <tree>]   (--dir: check another app tree, e.g. an older release)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { findTool } from './fixtures/devtools.mjs';

const DIR_ARG = process.argv.indexOf('--dir');
const ROOT = DIR_ARG > 0 ? path.resolve(process.argv[DIR_ARG + 1]) : path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); };

// A tree to check: the app, or a probe tree written by the self-tests below.
function tree(root) {
  const has = (p) => fs.existsSync(path.join(root, p));
  const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
  const files = (dir, ext) => (has(dir) ? fs.readdirSync(path.join(root, dir), { recursive: true }) : [])
    .map(String).filter((f) => f.endsWith(ext) && !f.includes('vendor')).map((f) => path.join(dir, f));
  return { root, has, read, files };
}
const LANGUAGE_FILE = /language-nl-\d+\.js$/;
const clientFiles = (t) => t.files('public/js', '.js').filter((f) => !LANGUAGE_FILE.test(f));
// The old names live on deliberately in the migrations (old → new), so they are not part of the server's vocabulary.
// Server code is every .js and .mjs under lib/ (the web MCP is an .mjs), server.js, and the bin/ programs the server or
// the CLI runs (the hooks, the permission MCP and the steward command); tests and build tools are not.
const RUNTIME_BIN = /^bin\/(?:[^/]+-(?:hook|mcp)\.mjs|steward\.js)$/;
const serverFiles = (t) => [
  ...[...t.files('lib', '.js'), ...t.files('lib', '.mjs')].filter((f) => !f.endsWith('migrations.js')),
  ...(t.has('server.js') ? ['server.js'] : []),
  ...[...t.files('bin', '.js'), ...t.files('bin', '.mjs')].filter((f) => RUNTIME_BIN.test(f)),
];
const htmlOf = (t) => t.files('public', '.html').map(t.read).join('\n');
const cssFiles = (t) => t.files('public', '.css');
const reEscape = (s) => s.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');

// Code without comments; a // inside a string after a colon (a URL) stays.
const noComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\'"`])\/\/.*$/gm, '$1');
// A small tokenizer for the string literals of a piece of code: comments, regex literals and nested template
// expressions are skipped properly. State s = { code, i, out }.
const REGEX_BEFORE = /(?:^|[(,=:[!&|?{};+\-*%<>~^]|\breturn|\btypeof|\bcase)\s*$/;
// One string literal from s.i (its opening quote); each ${expr} is kept as \0expr\0, the strings inside count too.
function readString(s, q) {
  const at = s.i;
  let text = '';
  for (s.i++; s.i < s.code.length && s.code[s.i] !== q; s.i++) {
    const c = s.code[s.i];
    if (c === '\\') { text += s.code[++s.i] ?? ''; continue; }
    if (q !== '`' && c === '\n') break;
    if (q === '`' && c === '$' && s.code[s.i + 1] === '{') {
      const from = s.i + 2;
      s.i = from; scan(s, true);
      text += `\0${s.code.slice(from, s.i - 1)}\0`;
      s.i--; // scan stopped after the closing brace; the loop steps over it
      continue;
    }
    text += c;
  }
  s.i++;
  s.out.push({ at, text });
}
function skipRegex(s) {
  let inClass = false;
  for (s.i++; s.i < s.code.length && s.code[s.i] !== '\n'; s.i++) {
    const c = s.code[s.i];
    if (c === '\\') s.i++;
    else if (c === '[') inClass = true;
    else if (c === ']') inClass = false;
    else if (c === '/' && !inClass) break;
  }
  s.i++;
}
// → true when a comment started at s.i (and was skipped).
function skipComment(s) {
  const two = s.code.slice(s.i, s.i + 2);
  if (two !== '//' && two !== '/*') return false;
  const end = two === '//' ? s.code.indexOf('\n', s.i) : s.code.indexOf('*/', s.i + 2);
  s.i = end < 0 ? s.code.length : end + (two === '//' ? 0 : 2);
  return true;
}
// Walks the code from s.i; inner = inside a ${…}: stops after its closing brace.
function scan(s, inner) {
  let depth = 0;
  while (s.i < s.code.length) {
    const c = s.code[s.i];
    if (inner && c === '}' && depth === 0) { s.i++; return; }
    if (skipComment(s)) continue;
    if (c === "'" || c === '"' || c === '`') { readString(s, c); continue; }
    if (c === '/' && REGEX_BEFORE.test(s.code.slice(Math.max(0, s.i - 12), s.i))) { skipRegex(s); continue; } // nosemgrep: regex_dos — fixed pattern on a 12-character slice
    depth += c === '{' ? 1 : c === '}' ? -1 : 0;
    s.i++;
  }
}
const stringCache = new Map();
// → [{ at (index of the opening quote), text }]
function strings(code) {
  if (!stringCache.has(code)) { const s = { code, i: 0, out: [] }; scan(s, false); stringCache.set(code, s.out); }
  return stringCache.get(code);
}
const literals = (code) => strings(code).map((x) => x.text.replace(/\0[^\0]*\0/g, '\0'));
const stringAt = (code, quoteAt) => strings(code).find((x) => x.at === quoteAt)?.text ?? '';
// The quoted values inside one expression (up to the end of the statement).
const valuesIn = (expr) => [...expr.matchAll(/'([^'\n]*)'|"([^"\n]*)"/g)].map((m) => m[1] ?? m[2]);

// ---- 1. Undeclared identifiers: node --check cannot see them, Biome's noUndeclaredVariables can. ----
// → the findings, or null without Biome. Biome that fails without a finding is a finding itself (#632).
function undeclared(t) {
  const biome = findTool('biome', 'BIOME');
  if (!biome) return null;
  let out = '', failed = false;
  try { execFileSync(biome, ['lint', '--only=correctness/noUndeclaredVariables', '--diagnostic-level=error', 'public', 'lib', 'bin', 'server.js'].filter((a) => !/^(public|lib|bin|server\.js)$/.test(a) || t.has(a)), { cwd: t.root, encoding: 'utf8', stdio: 'pipe' }); }
  catch (e) { failed = true; out = `${e.stdout || ''}${e.stderr || ''}`; }
  const hits = [...out.matchAll(/^(\S+:\d+:\d+) lint\/correctness\/noUndeclaredVariables[\s\S]*?The (\S+) variable is undeclared/gm)].map((m) => `${m[1]} ${m[2]}`);
  return failed && !hits.length ? [`Biome failed without a report: ${out.trim().split('\n').slice(0, 2).join(' ')}`] : hits;
}

// ---- 2. CSS ids, classes and [data-sw] against the HTML and JS. Words built at runtime appear as a prefix in a string. ----
// Built from a map at runtime (view-${...}) or deliberate (.zz only raises specificity of its rule).
const DYNAMIC = new Set(['view-concise', 'view-normal', 'zz']);
// Classes that libraries (highlight.js, xterm) put on what they draw; their rules live in style.css (.hljs-* with --hljs-* variables).
const GENERATED = /^(hljs(-[\w-]+)?|language_|class_|inherited__|function_|xterm-viewport)$/; // and xterm's own
const selectorText = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\{[^{}]*\}/g, (m) => (m.includes('{') ? m : '{}')).split('{}').join('\n');
// The HTML of the Help does not come from public/ but from these (the page around the text and the text itself).
const MADE_BY = { 'public/help.css': ['lib/help.js', 'bin/build-manual.mjs'] };
function cssSelectors(t) {
  // Not the translation files: a Dutch word there ('onbekend') would make a stale .onbekend rule look used.
  const pages = [...t.files('public', '.html'), ...clientFiles(t), 'public/sw.js'].filter(t.has);
  const shared = pages.map(t.read).join('\n'), html = htmlOf(t);
  const missing = [];
  for (const css of cssFiles(t)) {
    const code = [shared, ...(MADE_BY[css] || []).filter(t.has).map(t.read)].join('\n');
    const known = (word) => new RegExp(`(^|[^\\w-])${reEscape(word)}`).test(code);
    const selectors = selectorText(t.read(css));
    for (const m of selectors.matchAll(/#([a-zA-Z][\w-]*)/g)) if (!/^[0-9a-f]{3,8}$/i.test(m[1]) && !known(m[1])) missing.push(`${css} #${m[1]}`);
    for (const m of selectors.matchAll(/\.([a-zA-Z_][\w-]*)/g)) if (!/^\d/.test(m[1]) && !DYNAMIC.has(m[1]) && !GENERATED.test(m[1]) && !known(m[1].replace(/-?\d+$/, ''))) missing.push(`${css} .${m[1]}`);
    for (const m of selectors.matchAll(/\[data-sw="([^"]+)"\]/g)) if (!html.includes(`data-sw="${m[1]}"`)) missing.push(`${css} [data-sw="${m[1]}"]`);
  }
  return [...new Set(missing)];
}

// ---- 5. Select values: what the JS compares a select with, or puts in it, is one of its options. ----
// Selects that the JS fills itself (new Option, innerHTML, replaceChildren) are left out: their values are not in the HTML.
function selectValues(t) {
  const selects = new Map();
  for (const m of htmlOf(t).matchAll(/<select\b[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/select>/g)) {
    const values = [...m[2].matchAll(/<option\b[^>]*\bvalue="([^"]*)"/g)].map((o) => o[1]);
    if (values.length) selects.set(m[1], new Set(values));
  }
  const found = [];
  for (const f of clientFiles(t)) {
    const code = noComments(t.read(f));
    for (const [id, values] of selects) {
      const el = `(?:\\$|document\\.getElementById)\\('${reEscape(id)}'\\)`;
      if (new RegExp(`${el}\\.(?:append|add|replaceChildren)\\(|${el}\\.innerHTML\\s*=`).test(code)) continue;
      const used = [
        ...[...code.matchAll(new RegExp(`${el}\\.value\\s*[!=]==?\\s*'([^']*)'`, 'g'))].map((m) => m[1]),
        ...[...code.matchAll(new RegExp(`${el}\\.value\\s*=(?!=)([^;\\n]*)`, 'g'))].flatMap((m) => [...m[1].matchAll(/(?:^|=|\|\||\?\?|\?|:)\s*'([^']*)'/g)].map((v) => v[1])),
      ];
      for (const v of used) if (!values.has(v)) found.push(`${f}: #${id} has no option "${v}"`);
    }
  }
  return [...new Set(found)];
}

// ---- 6. CSS attribute values ([value="…"], [data-x="…"], …) against the HTML and the JS. ----
// value: an option or input in the HTML, or a value the JS sets. data-x: in the HTML, or set through dataset.x /
// setAttribute; when the JS fills dataset.x from a variable, any quoted value in the JS counts. Others: HTML or a JS string.
const camel = (s) => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
function cssAttributes(t) {
  const html = htmlOf(t);
  const code = clientFiles(t).map((f) => noComments(t.read(f))).join('\n');
  const jsStrings = new Set(literals(code));
  const found = [];
  for (const css of cssFiles(t)) {
    for (const m of selectorText(t.read(css)).matchAll(/\[([a-z][\w-]*)=(["'])([^"']*)\2\]/g)) {
      const [, attr, , value] = m;
      if (attr === 'data-sw') continue; // check 2
      if (html.includes(`${attr}="${value}"`)) continue;
      let set;
      if (attr === 'value') set = new RegExp(`\\.value\\s*=\\s*'${reEscape(value)}'|new Option\\([^)]*'${reEscape(value)}'\\s*\\)|\\bvalue:\\s*'${reEscape(value)}'`).test(code);
      else if (attr.startsWith('data-')) {
        const prop = camel(attr.slice(5));
        const assigns = [...code.matchAll(new RegExp(`\\.dataset\\.${prop}\\s*=(?!=)([^;\\n]*)|setAttribute\\('${reEscape(attr)}',([^;\\n]*)`, 'g'))].map((x) => x[1] ?? x[2]);
        set = assigns.some((e) => valuesIn(e).includes(value)) || (assigns.some((e) => !valuesIn(e).length) && jsStrings.has(value));
      } else set = jsStrings.has(value);
      if (!set) found.push(`${css} [${attr}="${value}"]`);
    }
  }
  return [...new Set(found)];
}

// ---- 7. Client API paths against the registered routes. ----
// The path of every api('METHOD', '…') and fetch('/api/…') call; ${…} parts become a wildcard segment. When a
// segment is exactly ${name}, the values that the file gives `name` (dataset.name = …, or literal arguments of the
// function that takes `name`) must each be a route as well.
function serverRoutes(t) {
  const routes = [];
  for (const f of serverFiles(t)) for (const m of noComments(t.read(f)).matchAll(/\bapp\.(get|post|put|patch|delete)\(\s*'([^']+)'/g)) routes.push({ method: m[1].toUpperCase(), url: m[2] });
  return routes;
}
const segmentsOf = (p) => p.split('?')[0].split('/').filter(Boolean);
const routeFits = (method, segs, routes) => routes.some((r) => {
  if (r.method !== method) return false;
  const rs = segmentsOf(r.url);
  return rs.length === segs.length && rs.every((s, i) => segs[i] === null || s.startsWith(':') || s === segs[i]);
});
const shown = (raw) => raw.replace(/\0[^\0]*\0/g, '*');
function apiCalls(code) {
  const calls = [];
  for (const m of code.matchAll(/\bapi\(\s*'([A-Z]+)',\s*['`]/g)) calls.push({ method: m[1], raw: stringAt(code, m.index + m[0].length - 1) });
  for (const m of code.matchAll(/\bfetch\(\s*['`](?=\/api\/)/g)) calls.push({ method: 'GET', raw: stringAt(code, m.index + m[0].length - 1) });
  return calls.filter((c) => c.raw.startsWith('/api/'));
}
function valuesOf(code, name) {
  const values = new Set();
  for (const a of code.matchAll(new RegExp(`\\.dataset\\.${reEscape(name)}\\s*=(?!=)([^;\\n]*)`, 'g'))) for (const v of valuesIn(a[1])) values.add(v);
  for (const fn of code.matchAll(new RegExp(`function\\s+([\\w$]+)\\s*\\([^)]*\\b${reEscape(name)}\\b[^)]*\\)`, 'g'))) {
    for (const c of code.matchAll(new RegExp(`\\b${reEscape(fn[1])}\\(\\s*'([^']*)'`, 'g'))) values.add(c[1]);
  }
  return values;
}
function checkCall(f, code, { method, raw }, routes, found) {
  // An expression with a '?' in it starts the query string (`${along ? '?along=1' : ''}`).
  const parts = raw.replace(/\0[^\0]*\?[^\0]*\0[\s\S]*$/, '').split('?')[0].split('/').filter(Boolean);
  const segs = parts.map((s) => (s.includes('\0') ? null : s));
  if (!routeFits(method, segs, routes)) { found.push(`${f}: ${method} ${shown(raw)} has no route`); return; }
  parts.forEach((s, i) => {
    const name = /^\0\s*([A-Za-z_$][\w$]*)\s*\0$/.exec(s)?.[1];
    if (!name) return;
    for (const v of valuesOf(code, name)) {
      if (!routeFits(method, segs.map((x, k) => (k === i ? v : x)), routes)) found.push(`${f}: ${method} ${shown(raw).replace('*', v)} (a value of ${name}) has no route`);
    }
  });
}
function apiPaths(t) {
  const routes = serverRoutes(t), found = [];
  for (const f of clientFiles(t)) { const code = t.read(f); for (const c of apiCalls(code)) checkCall(f, code, c, routes, found); }
  return [...new Set(found)];
}

// ---- 8. Client and server enums: maps and comparisons on .state / .kind / .source use values the server sends. ----
// The server's vocabulary is every string in lib/ and server.js (outside the migrations); a client value that is not
// one of them (or, for includes/startsWith, not part of one) is a name the server stopped sending.
const ENUM_FIELDS = ['state', 'kind', 'source'];
// Values the server passes through from the Claude CLI unchanged (task types, context categories): not in its code.
const CLI_VALUES = new Set(['local_bash', 'deferred']);
// One-line object literal body; braces inside its strings ('{h} unreachable') are allowed.
const MAP_BODY = "(?:'[^'\\n]*'|[^{}\\n'])*";
const constMaps = (code) => new Map([...code.matchAll(new RegExp(`\\bconst\\s+([A-Z][\\w$]*)\\s*=\\s*\\{(${MAP_BODY})\\};`, 'g'))].map((m) => [m[1], m[2]]));
const keysOf = (body) => [...body.matchAll(/(?:^|,)\s*(?:'([^']+)'|"([^"]+)"|([A-Za-z_$][\w$-]*))\s*:/g)].map((k) => k[1] ?? k[2] ?? k[3]);
function clientEnums(t) {
  // Values the browser sends itself (postMessage between panels: { kind: 'steward-panel' }) count as well.
  const clientMade = clientFiles(t).flatMap((f) => [...noComments(t.read(f)).matchAll(new RegExp(`\\b(?:${ENUM_FIELDS.join('|')}):\\s*'([^']+)'`, 'g'))].map((m) => m[1]));
  const vocabulary = new Set([...serverFiles(t).flatMap((f) => literals(t.read(f))), ...clientMade, ...CLI_VALUES]);
  const partOf = (v) => [...vocabulary].some((w) => w.includes(v));
  const fields = ENUM_FIELDS.join('|');
  const found = [];
  for (const f of clientFiles(t)) {
    const code = noComments(t.read(f));
    const maps = constMaps(code);
    const check = (v, part = false) => { if (!(part ? partOf(v) : vocabulary.has(v))) found.push(`${f}: "${v}"`); };
    for (const m of code.matchAll(new RegExp(`\\b([A-Z][\\w$]*)\\[[\\w$.?]+\\.(?:${fields})\\]`, 'g'))) if (maps.has(m[1])) for (const k of keysOf(maps.get(m[1]))) check(k);
    for (const m of code.matchAll(new RegExp(`\\{(${MAP_BODY})\\}\\[[\\w$.?]+\\.(?:${fields})\\]`, 'g'))) for (const k of keysOf(m[1])) check(k);
    for (const m of code.matchAll(new RegExp(`\\.(?:${fields})\\s*[!=]==?\\s*'([^']+)'|'([^']+)'\\s*[!=]==?\\s*[\\w$.?]+\\.(?:${fields})\\b`, 'g'))) check(m[1] ?? m[2]);
    for (const m of code.matchAll(new RegExp(`\\.(?:${fields})\\??\\.(?:includes|startsWith|endsWith)\\('([^']+)'\\)`, 'g'))) check(m[1], true);
  }
  return [...new Set(found)];
}

// ---- 8b. Labels: the values of a map that the JS passes through t() are keys of the Dutch translation. ----
function translatedMaps(t) {
  const keys = new Set(t.files('public/js', '.js').filter((f) => LANGUAGE_FILE.test(f))
    .flatMap((f) => [...t.read(f).matchAll(/(?:^|[{,])\s*'((?:\\.|[^'\\])*)'\s*:/gm)].map((m) => m[1].replace(/\\'/g, "'"))));
  const found = [];
  for (const f of clientFiles(t)) {
    const code = noComments(t.read(f));
    const maps = constMaps(code);
    for (const m of code.matchAll(/\bt\(\s*([A-Z][\w$]*)\[/g)) {
      if (!maps.has(m[1])) continue;
      for (const v of [...maps.get(m[1]).matchAll(/:\s*'([^'\n]*)'/g)].map((x) => x[1])) if (/\p{L}/u.test(v) && !keys.has(v)) found.push(`${f}: ${m[1]} "${v}"`); // a symbol needs no translation
    }
  }
  return [...new Set(found)];
}

// ---- 9. Classes the JS sets (className, classList) have a CSS rule, or the JS looks them up itself. ----
// Known classes without a rule of their own: they only mark an element (for the JS, the tests or a later style).
const CLASS_WITHOUT_RULE = new Set([
  'planning-head', 'other', 'wijzig-log', 'open-bestand', 'menu-local', 'keyboard-up', // markers only
  'grey', // the plain .local-dot colour is the grey one
  'language-', // prefix of the highlight.js language class, styled by its own stylesheet
]);
// The class names a file sets: className = '…' (with the choices inside ${a ? 'x' : 'y'}) and classList calls.
function classesSet(raw, code) {
  const names = [];
  for (const m of raw.matchAll(/\bclassName\s*=(?!=)\s*['"`]/g)) {
    const text = stringAt(raw, m.index + m[0].length - 1);
    names.push(...text.replace(/\0[^\0]*\0/g, ' ').split(/\s+/));
    for (const e of text.matchAll(/\0([^\0]*)\0/g)) for (const v of valuesIn(e[1])) names.push(...v.split(/\s+/));
  }
  for (const m of code.matchAll(/classList\.(add|remove|toggle|replace)\(([^)]*)\)/g)) {
    const args = m[2].split(',');
    for (const a of m[1] === 'toggle' ? args.slice(0, 1) : args) names.push(...(/^\s*'([^']+)'\s*$/.exec(a)?.[1] ?? '').split(/\s+/)); // toggle(name, force): the name only
  }
  return names.filter((n) => /^[a-zA-Z_][\w-]*$/.test(n));
}
function jsClasses(t) {
  const cssClasses = new Set(cssFiles(t).flatMap((c) => [...selectorText(t.read(c)).matchAll(/\.([a-zA-Z_][\w-]*)/g)].map((m) => m[1])));
  const code = clientFiles(t).map((f) => [f, noComments(t.read(f))]);
  const all = code.map(([, c]) => c).join('\n');
  // Looked up by the JS: a class inside a selector string, or classList.contains.
  const hooks = new Set([
    ...[...all.matchAll(/(?:querySelector(?:All)?|closest|matches)\(\s*['`]([^'`]+)['`]/g)].flatMap((m) => [...m[1].matchAll(/\.([a-zA-Z_][\w-]*)/g)].map((x) => x[1])),
    ...[...all.matchAll(/classList\.contains\(\s*'([^']+)'/g)].map((m) => m[1]),
  ]);
  const found = [];
  for (const [f, c] of code) for (const n of classesSet(t.read(f), c)) if (!cssClasses.has(n) && !hooks.has(n) && !CLASS_WITHOUT_RULE.has(n)) found.push(`${f}: .${n}`);
  return [...new Set(found)];
}

// ---- 10. Dutch words left in protocol values and server texts after the rename to English. ----
// Strings in lib/, server.js and public/js (not the translation files and the migrations, which hold the Dutch on
// purpose). Regexes that read old rows are no string literals and stay allowed.
const DUTCH_LEFTOVERS = [/^schatting$/, /^onbekend$/, /^verbonden$/, /^Nieuw\b/, /\bherstarten\b/, /\bresterende punten\b/,
  // target labels, sort values, event kinds, slash commands
  /niet in lijst/, /\bnetwerk via\b/, /\bandere\b/, /\bonbekend\b/, /^(bijgewerkt|gemaakt|naam)$/, /^(herstel|gebruikers)$/,
  /^(archiveer|sneltoetsen|vertak|sessies)$/, /\/(vertak|sneltoetsen|sessies|archiveer)\b/,
  // page titles and buttons, push titles, the export
  /\bNaast elkaar\b/, /\bGeheugen\b/, /\bWerkplannen\b/, /\bGeen verbinding\b/, /\bContext vol\b/, /\bHandoff voorstel\b/, /^Klaar\b/,
  /\bJij\b/, /privésleutel/, /\bweggelaten\b/,
  // backend errors, events and work plan texts
  /\bGestopt\b/, /\bVaste regels?\b/, /\bAfgebroken\b/, /\bzijvraag\b/i, /\bNaamloos\b/, /\bvolVanaf\b/, /\bmcpUit\b/, /▸ punt/,
  /\bBack-up gemaakt\b/, /\bmeegestuurd\b/, /\bTerminal (gesloten|geopend)\b/, /\bCommando in de terminal\b/, /\bOngeldige\b/, /\bTe groot\b/,
  /\bvolledig verslag\b/, /\bingekort\b/, /\b2e poging\b/, /^Gelukt\.$/, /^Geweigerd\.$/, /\bZoekwoorden\b/, /\bMeldingen aangezet\b/,
  /\bWachtrij\b/, /\bgebeurtenissen\b/, /\bmeld-dit\b/, /\bresultaten\b/, /\bnoodrem\b/,
  // c-leftovers: validation and event texts, web MCP texts, socket actions, remote script output
  /\bGeplande taak\b/, /\bKies minstens\b/, /\bdagelijks\b/, /\btussen \d+ en\b/, /\bstopte\b/, /\bgaf HTTP\b/, /\bonleesbaar\b/,
  /\bescalatie\b/, /\bzette\b/, /\bfaalt\b/, /\b(wijzigde|maakte|verwijderde)\b/, /geheugennotitie/, /\bopgeruimd\b/,
  /\bFork-(subchat|resultaat)\b/, /\bwaarom=/, /\bsloot\b/, /\bvraagt akkoord\b/, /\btekens\b/, /\blooptijd\b/, /\bVolledige\b/,
  /\bonderwerp\b/, /^geheugen-/, /\b(GEEN|FOUT) /, /\bmislukt\b/,
  // c-leftovers: protocol values, class names and box names
  /^(geen|handmatig|leeg|melding|beeld|binair|tekst|serieel|punten|totaal|verlopen|weiger|schijf|gast|paneel|bijlage|anders)$/,
  /^dienst-/, /^(gelijk|weg|sub-werk|lokaal-naam|lokaal-kop|planning-kop|lijst|bewerk|verschil)$/];
// file → the words still allowed there.
const DUTCH_ALLOWED = {
  'bin/steward.js': ['herstel'], // the Dutch command aliases (steward herstel) keep working for scripts that use them
};
function dutchWords(t) {
  const found = [];
  for (const f of [...serverFiles(t), ...clientFiles(t)]) {
    for (const s of literals(t.read(f))) if (!DUTCH_ALLOWED[f]?.includes(s) && DUTCH_LEFTOVERS.some((re) => re.test(s))) found.push(`${f}: "${s.replace(/\0/g, '…').slice(0, 60)}"`);
  }
  return [...new Set(found)];
}

// ---- the tree ----
const app = tree(ROOT);
console.log(`tree: ${ROOT}`);
const u = undeclared(app);
if (u === null) console.log('SKIP undeclared identifiers: biome not installed');
else {
  ok(u.length === 0, 'no function or variable is used without being declared', u.join('; '));
  // Self-test: a probe tree with an undeclared name, and one where Biome itself cannot run.
  const probe = fs.mkdtempSync(path.join(os.tmpdir(), 'steward-leftovers-undeclared-'));
  fs.mkdirSync(path.join(probe, 'lib'));
  fs.writeFileSync(path.join(probe, 'lib', 'a.js'), 'export const x = () => missingName;\n');
  ok(undeclared(tree(probe))?.some((h) => h.includes('missingName')), 'the check finds an undeclared name in a probe tree');
  fs.writeFileSync(path.join(probe, 'biome.json'), '{ broken');
  ok(undeclared(tree(probe))?.length > 0, 'a Biome that cannot run is reported, not OK');
  fs.rmSync(probe, { recursive: true, force: true });
}
const css = cssSelectors(app);
ok(css.length === 0, 'every CSS id, class and data-sw selector can match something', css.join('; '));

// 3. Every data-sw name in the HTML is a switch the server knows, and the code only tests names that exist.
const html = htmlOf(app);
const names = [...html.matchAll(/data-sw="([^"]+)"/g)].map((m) => m[1]);
const switches = app.read('lib/agent/switches.js');
ok(names.length > 0 && names.every((n) => switches.includes(n)), 'every data-sw name is a switch of the server', names.filter((n) => !switches.includes(n)).join(' '));
const tested = [...app.read('public/js/chat-workplan.js').matchAll(/name === '([^']+)'/g)].map((m) => m[1]);
ok(tested.every((n) => names.includes(n)), 'chat-workplan.js only tests switch names that exist in the HTML', tested.filter((n) => !names.includes(n)).join(' '));

// 4. Client and server agree on names: the history query, the login redirect and the aria-label key.
const queryNames = [...app.read('public/js/status.js').matchAll(/q\.set\('(\w+)'/g)].map((m) => m[1]);
ok(queryNames.every((n) => app.read('lib/status.js').includes(`req.query.${n}`)), 'status.js sends the query names lib/status.js reads', queryNames.join(' '));
ok(!app.files('public/js', '.js').some((f) => /\/\(?:401\|\)?ingelogd\/i/.test(app.read(f))), 'no page matches the login error by its text');
ok(!app.read('public/js/menu.js').includes('nlarialabel'), 'menu.js uses the English translation keys');
// Names that were literal translations of Dutch homonyms (waar, vragen, uit, regel) carry their meaning.
ok(/\bwhere: where\(c\)/.test(app.read('lib/mcp.js')) && app.read('public/js/settings.js').includes('s.where') && !/\btruth\b/.test(app.read('lib/mcp.js') + app.read('public/js/settings.js')), 'MCP overview field is where (not truth)');
ok(/STATE_TEXT = \{ ask: 'ask',/.test(app.read('public/js/chat-access.js')), 'the ask state reads "ask"');
ok(app.has('public/js/lines-diff.js') && !app.has('public/js/rules-diff.js') && app.read('public/js/workplans.js').includes("from './lines-diff.js'"), 'the line diff is lines-diff.js');
const lineNames = /\b(resultRule|logRule|searchRules|ruleDiff|lastRule|fallbackRule)\b/;
const ruleNamed = [...serverFiles(app), ...clientFiles(app), 'lib/web-mcp.mjs'].filter((f) => app.has(f) && lineNames.test(app.read(f)));
ok(ruleNamed.length === 0, 'a text line is called a line, not a rule', ruleNamed.join(' '));

// c-leftovers: the class the chat page starts with is one the level select can get (className = `level ${value}`),
// the log head reads the same as the text chat-status.js puts there, and the context card translates the labels of
// lib/agent/usage.js.
const levelValues = [...(/<select id="level"[^>]*>([\s\S]*?)<\/select>/.exec(html)?.[1] ?? '').matchAll(/value="([^"]+)"/g)].map((m) => m[1]);
const levelClass = /<select id="level"[^>]*\bclass="level ([^"]+)"/.exec(html)?.[1];
ok(levelValues.includes(levelClass), 'the initial class of the level select is one of its values', `${levelClass} not in ${levelValues.join(' ')}`);
const logKey = /t\('(Log: [^']+)'\)/.exec(app.read('public/js/chat-status.js'))?.[1];
ok(!!logKey && html.includes(`>▸ ${logKey}</button>`), 'the log head in app.html is the English text chat-status.js shows', logKey);
// A duration reads 1h05m (the unit letter of the English interface), and the Dutch texts name the real command and
// no folder name the user cannot see.
ok(/\}h\$\{String\(Math\.floor\(\(s % 3600\) \/ 60\)\)/.test(app.read('public/js/menu.js')), 'the menu shows a duration as 1h05m');
const nlText = app.files('public/js', '.js').filter((f) => LANGUAGE_FILE.test(f)).map(app.read).join('\n');
ok(!/steward herstart\b/.test(nlText) && !nlText.includes('.versies'), 'the Dutch texts say steward restart and no .versies', (nlText.match(/[^']*(?:steward herstart|\.versies)[^']*/g) || []).join(' | '));
const nlKeys = new Set(app.files('public/js', '.js').filter((f) => LANGUAGE_FILE.test(f)).flatMap((f) => [...app.read(f).matchAll(/'((?:\\.|[^'\\])*)'\s*:/g)].map((m) => m[1])));
const usageLabels = [...(/const share = \[(\[.*?\])\]\s*\n/.exec(app.read('lib/agent/usage.js'))?.[1] ?? '').matchAll(/\['([^']+)',/g)].map((m) => m[1]);
const contextCode = app.read('public/js/chat-context.js');
ok(usageLabels.length === 3 && usageLabels.every((l) => nlKeys.has(l)), 'the cache labels of the context card have a Dutch translation', usageLabels.filter((l) => !nlKeys.has(l)).join(', '));
const rawNames = contextCode.replace(/\bt\(d\.name\)|\.test\(d\.name\)/g, '').match(/\bd\.name\b/g) || []; // the /^messages$/ test keeps the raw name
ok(contextCode.includes('t(d.name)') && rawNames.length === 0, 'the context card shows every label through t()', `${rawNames.length} untranslated d.name`);

// #207: backup files of a patch/sed -i.orig run that rode along into a delivered tree (steward-lever copies everything).
function backupFiles(t) {
  return (t.has('public') ? fs.readdirSync(path.join(t.root, 'public'), { recursive: true }) : []).map(String).filter((f) => /\.(orig|bak|rej)$/.test(f)).map((f) => `public/${f}`);
}
/** @type {Array<[string, (t: ReturnType<typeof tree>) => string[]]>} */
const CHECKS = [
  ['no .orig/.bak/.rej file under public/', backupFiles],
  ['every value the JS compares a select with or puts in it is one of its options', selectValues],
  ['every CSS attribute value can be set by the HTML or the JS', cssAttributes],
  ['every client API path is a registered route', apiPaths],
  ['client maps and comparisons on state/kind/source use values the server sends', clientEnums],
  ['the labels of a map passed through t() have a Dutch translation', translatedMaps],
  ['every class the JS sets has a CSS rule (or is looked up by the JS)', jsClasses],
  ['no Dutch leftover words in protocol values and server texts', dutchWords],
];
for (const [name, fn] of CHECKS) { const r = fn(app); ok(r.length === 0, name, r.join('; ')); }

// ---- self-tests: each check on a probe tree with the mistake (must find it) and without it (must be quiet) ----
function probe(filesByPath) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leftovers-probe-'));
  for (const [p, text] of Object.entries(filesByPath)) { fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true }); fs.writeFileSync(path.join(dir, p), text); }
  return dir;
}
const ROUTES = "app.post('/api/local/start', h); app.post('/api/local/switch', h); app.post('/api/local/stop', h); app.get('/api/x/:id', h); app.get('/api/events', h);";
const js = (s) => s.replaceAll('#{', '${'); // probe code with template literals, written without a ${ in a plain string
const LOCAL_CALL = js("export async function localAction(what) { await api('POST', `/api/local/#{what}`, {}); }\nlocalAction('start'); api('GET', `/api/x/#{id}?a=1`);\n");
const SERVER_ENUMS = "const s = { state: 'ok' }; const w = 'warn'; event('role-denied', 'x'); const e = 'error'; const l = { state: h ? 'running' : 'unreachable' };";
/** @type {Array<[(t: ReturnType<typeof tree>) => string[], Record<string, string>, Record<string, string>]>} */
const SELF_TESTS = [
  [selectValues,
    { 'public/a.html': '<select id="p-kind"><option value="dagelijks">x</option><option value="interval">y</option></select>', 'public/js/a.js': "$('p-kind').value = p?.kind || 'daily';\nconst on = $('p-kind').value !== 'daily';" },
    { 'public/a.html': '<select id="p-kind"><option value="daily">x</option><option value="interval">y</option></select>', 'public/js/a.js': "$('p-kind').value = p?.kind || 'daily';\nconst on = $('p-kind').value !== 'daily';" }],
  [cssAttributes,
    { 'public/a.html': '<select id="level"><option value="all">x</option></select>', 'public/style.css': 'body[data-role="user"] option[value="alles"] { display: none; }', 'public/js/a.js': "document.body.dataset.role = me.role; const r = 'user';" },
    { 'public/a.html': '<select id="level"><option value="all">x</option></select>', 'public/style.css': 'body[data-role="user"] option[value="all"] { display: none; }', 'public/js/a.js': "document.body.dataset.role = me.role; const r = 'user';" }],
  [apiPaths,
    { 'lib/r.js': ROUTES, 'public/js/a.js': `${LOCAL_CALL}b.dataset.what = toggle ? 'wissel' : 'stop';\napi('GET', '/api/evenementen');` },
    { 'lib/r.js': ROUTES, 'public/js/a.js': `${LOCAL_CALL}b.dataset.what = toggle ? 'switch' : 'stop';\napi('GET', \`/api/events?\${q}\`);` }],
  [clientEnums,
    { 'lib/s.js': SERVER_ENUMS, 'public/js/a.js': "const CHAR = { goed: '✓', warn: '!', fout: '✗' };\nx(CHAR[c.state]);\nif (g.kind.includes('geweigerd')) y();\nconst tx = { draait: 'runs', onbereikbaar: '{h} unreachable' }[l.state];" },
    { 'lib/s.js': SERVER_ENUMS, 'public/js/a.js': "const CHAR = { ok: '✓', warn: '!', error: '✗' };\nx(CHAR[c.state]);\nif (g.kind.includes('denied')) y();\nconst tx = { running: 'runs', unreachable: '{h} unreachable' }[l.state];" }],
  [translatedMaps,
    { 'public/js/language-nl-1.js': "export default {\n  'good': 'goed', 'let op': 'let op',\n};", 'public/js/a.js': "const STATE_LABEL = { ok: 'good', warn: 'attention' };\nx.title = t(STATE_LABEL[c.state] || c.state);" },
    { 'public/js/language-nl-1.js': "export default {\n  'good': 'goed', 'attention': 'let op',\n};", 'public/js/a.js': "const STATE_LABEL = { ok: 'good', warn: 'attention' };\nx.title = t(STATE_LABEL[c.state] || c.state);" }],
  [jsClasses,
    { 'public/style.css': 'button.small { margin: 0; }', 'public/js/a.js': "b.className = 'klein';" },
    { 'public/style.css': 'button.small { margin: 0; }', 'public/js/a.js': "b.className = 'small'; c.classList.add('hook'); d.querySelector('.hook');" }],
  [backupFiles,
    { 'public/chat.css.orig': 'x', 'public/js/a.js.bak': 'x', 'public/b.css.rej': 'x' },
    { 'public/chat.css': 'x', 'public/js/a.js': 'x' }],
  [dutchWords,
    { 'lib/s.js': "const s = 'onbekend';", 'public/js/a.js': "if (x.source === 'schatting') y();" },
    { 'lib/s.js': "const s = 'unknown'; const old = /^schatting$/;", 'public/js/a.js': "if (x.source === 'estimate') y();" }],
  // c-leftovers: the .mjs server files and the bin/ hooks are server code too; tests are not
  [dutchWords,
    { 'lib/w.mjs': "const s = 'onbekend';", 'bin/x-hook.mjs': "off('ask', 'Steward: elke actie vraagt akkoord');", 'bin/test-x.mjs': "const s = 'onbekend';" },
    { 'lib/w.mjs': "const s = 'unknown';", 'bin/x-hook.mjs': "off('ask', 'Steward: every action asks for approval');", 'bin/test-x.mjs': "const s = 'onbekend';" }],
  // c-leftovers: a Dutch word in a translation file does not make a stale class look used
  [cssSelectors,
    { 'public/a.css': '.row.onbekend { opacity: .7; }', 'public/js/a.js': js("r.className = `row#{k ? '' : ' unknown'}`;"), 'public/js/language-nl-1.js': "export default { 'unknown': 'onbekend' };" },
    { 'public/a.css': '.row.unknown { opacity: .7; }', 'public/js/a.js': js("r.className = `row#{k ? '' : ' unknown'}`;"), 'public/js/language-nl-1.js': "export default { 'unknown': 'onbekend' };" }],
];
for (const [fn, broken, fixed] of SELF_TESTS) {
  const b = probe(broken), f = probe(fixed);
  const rb = fn(tree(b)), rf = fn(tree(f));
  ok(rb.length > 0, `${fn.name} finds the mistake in its probe tree`, rb.join('; '));
  ok(rf.length === 0, `${fn.name} is quiet on the fixed probe tree`, rf.join('; '));
  fs.rmSync(b, { recursive: true, force: true }); fs.rmSync(f, { recursive: true, force: true });
}

console.log(`${good} OK, ${bad} FAIL`);
process.exit(bad ? 1 : u === null ? 77 : 0); // without Biome the whole file counts as not run
