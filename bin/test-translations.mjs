// The Dutch dictionary (public/js/language-nl-*.js): no key twice (the last one would win unseen, #625), the same
// {placeholders} on both sides, no key that nothing uses any more (#627, #872), and every fixed text of httpError() (#615),
// of t(), tt(), tk() and of the error of a reply (#871) is in it. Every check is proven on a small example that must fail. Usage: node bin/test-translations.mjs
import './fixtures/env.mjs';
import path from 'node:path';
import fs from 'node:fs';
import { counter } from './fixtures/harness.mjs';
import { appRoot as ROOT } from './fixtures/browser.mjs';

const { ok, done } = counter();
const JS = path.join(ROOT, 'public', 'js');
const read = (f) => fs.readFileSync(f, 'utf8');
const some = (l) => l.slice(0, 6).map((x) => JSON.stringify(x).slice(0, 90)).join(', ');

// Escapes in a string literal → the characters.
const ESCAPE = { n: '\n', t: '\t' };
const plain = (s) => s.replace(/\\(?:u\{([0-9a-f]+)\}|u([0-9a-f]{4})|(.))/gi, (_, a, b, c) => (a || b ? String.fromCodePoint(Number.parseInt(a || b, 16)) : ESCAPE[c] ?? c));
const SINGLE = String.raw`'((?:[^'\\\n]|\\.)*)'`, DOUBLE = String.raw`"((?:[^"\\\n]|\\.)*)"`, TEMPLATE = '`((?:[^`\\\\]|\\\\.)*)`';
// 'key': 'value' pairs of a dictionary file as written, so a key that is there twice shows up twice.
const PAIR = new RegExp(`(?:${SINGLE}|${DOUBLE}|([A-Za-z_]\\w*))\\s*:\\s*(?:${SINGLE}|${DOUBLE}|${TEMPLATE})`, 'g');
const pairs = (source) => [...source.replace(/^\s*\/\/.*$/gm, '').matchAll(PAIR)].map((m) => [plain(m[1] ?? m[2] ?? m[3]), plain(m[4] ?? m[5] ?? m[6])]);
const duplicates = (l) => { const seen = new Set(); return l.map(([k]) => k).filter((k) => seen.has(k) || !seen.add(k)); };
const holes = (s) => [...new Set(s.match(/\{\w+\}/g) || [])].sort().join();
const uneven = (l) => l.filter(([k, v]) => holes(k) !== holes(v)).map(([k]) => k);

const files = fs.readdirSync(JS).filter((f) => /^language-nl-\d+\.js$/.test(f));
/** @type {any[]} */
const all = [];
let parsed = true;
for (const f of files) {
  const l = pairs(read(path.join(JS, f)));
  /** @type {Record<string, string>} */
  const real = Object.assign({}, ...Object.values(await import(path.join(JS, f))));
  if (Object.keys(real).length !== new Set(l.map(([k]) => k)).size || l.some(([k, v]) => real[k] !== v && l.filter(([x]) => x === k).length === 1)) parsed = false;
  all.push(...l);
}
const NL = new Map(all);
const imported = read(path.join(JS, 'language.js'));
ok(parsed && all.length > 1500, 'the dictionary files are read as JavaScript reads them', `${all.length} texts in ${files.length} files`);
ok(files.every((f) => imported.includes(`'./${f}'`) && new RegExp(`\\.\\.\\.NL_PART${/\d+/.exec(f)[0]}\\b`).test(imported)), 'language.js uses every file');
ok(!duplicates(all).length, 'no key twice', some(duplicates(all)));
ok(!uneven(all).length, 'the same {placeholders} in key and translation', some(uneven(all)));
ok(duplicates(pairs("'a': 'x', b: 'y', 'a': 'z'")).join() === 'a' && uneven(pairs("'{n} left': 'nog {m}'")).length === 1, 'both checks fail on an example');

// ---------- unused keys ----------
// Keys put together in the code: `🔀 {s} ${…}: {d}` in lib/fork.js, `Forked from …${…}` in lib/agent/history.js.
const COMPOSED = [/^🔀 \{s\} (done|stopped|failed|interrupted): \{d\}$/u, /^Forked from "\{t\}"/];
const ENTITY = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"' };
const flat = (s) => plain(s).replace(/&(amp|lt|gt|quot);/g, (e) => ENTITY[e]).replace(/\s+/g, ' ');
const below = (dir, ext) => fs.readdirSync(path.join(ROOT, dir), { recursive: true, encoding: 'utf8' }).filter((f) => ext.test(f)).map((f) => path.join(ROOT, dir, f));
const code = [...below('public', /^(?!vendor).*\.(js|html)$/).filter((f) => !/language-nl-/.test(f)), ...below('lib', /\.m?js$/), ...below('bin', /^(?!test-|fixtures).*\.m?js$/), path.join(ROOT, 'server.js')];
const corpus = flat(code.map(read).join('\n'));
// A key counts only as a whole text: a literal ('…', "…", `…`, which covers an attribute too) or all that stands between
// two tags. As a part of a longer text ("Up" in "Updates") it is not used (#627, #872).
const unused = (keys, text) => {
  const whole = `${text}\n${text.replace(/> /g, '>').replace(/ </g, '<')}`;
  return keys.filter((key) => {
    const k = key.replace(/\s+/g, ' ');
    return !["'", '"', '`'].some((q) => whole.includes(q + k + q)) && !whole.includes(`>${k}<`) && !COMPOSED.some((r) => r.test(key));
  });
};
const dead = unused([...NL.keys()], corpus);
ok(!dead.length, 'every key occurs in the code or the pages', some(dead));
const sample = `t('Save'); t("It's on"); x = \`Back\`; <b title="Tip">Head line</b><i>\n Own row \n</i> 'Updates' 'go Back to it' // Down, then up`;
const probeUnused = unused(['Save', "It's on", 'Back', 'Tip', 'Head line', 'Own row', 'No longer here', 'Up', 'Down', 'Back to', 'Head'], flat(sample));
ok(probeUnused.join('|') === 'No longer here|Up|Down|Back to|Head', 'only a whole text counts: not a part of a word, of a sentence or a word in a comment', probeUnused.join('|'));

// ---------- fixed error texts ----------
// The literals with a space in the first argument of httpError(), also in a choice (a ? 'x y' : 'z y') or in a constant of
// the same file. Texts with values in them (templates) stay English.
function firstArgument(source, from) {
  let depth = 0;
  for (let i = from; i < source.length; i++) {
    const c = source[i];
    if (c === "'" || c === '"' || c === '`') { for (i++; i < source.length && source[i] !== c; i++) if (source[i] === '\\') i++; }
    else if ('([{'.includes(c)) depth++;
    else if (depth === 0 && ',)}'.includes(c)) return source.slice(from, i);
    else if (')]}'.includes(c)) depth--;
  }
  return '';
}
function errorTexts(source) {
  const out = [];
  for (const m of source.matchAll(/\bhttpError\(/g)) {
    let arg = firstArgument(source, m.index + m[0].length).trim();
    if (/^[A-Z][A-Z_]+$/.test(arg)) arg = new RegExp(`const ${arg} = (.*);`).exec(source)?.[1] || arg;
    const literals = [...arg.replace(new RegExp(TEMPLATE, 'g'), '').matchAll(new RegExp(`${SINGLE}|${DOUBLE}`, 'g'))];
    out.push(...literals.map((x) => plain(x[1] ?? x[2])).filter((x) => /\S \S/.test(x)));
  }
  return [...new Set(out)];
}
const texts = [...new Set([...below('lib', /\.m?js$/), path.join(ROOT, 'server.js')].flatMap((f) => errorTexts(read(f))))];
const foreign = texts.filter((x) => !NL.has(x));
ok(texts.length > 80 && !foreign.length, 'every fixed error text of the server has a translation', `${texts.length} texts; missing: ${some(foreign)}`);
const probe = errorTexts("const NOT_IT = 'Not this one.';\nthrow httpError(NOT_IT, 403); throw httpError(a(1, 2) ? 'One (a, b).' : \"It's two.\", 409); httpError(`No \u0024{x} here`); httpError(list.join(' '));");
ok(probe.join('|') === "Not this one.|One (a, b).|It's two.", 'found in a constant and in a choice, not in a template', probe.join('|'));

// ---------- every fixed text the interface asks for ----------
// t(), tt() and tk() with a literal, and the error of a reply ({ error: … }, also in a choice): api.js passes that one
// through t() too (#871).
const calls = (source) => [...source.replace(/^\s*\/\/.*$/gm, '').matchAll(new RegExp(`(?<![\\w.])(?:t|tt|tk)\\(\\s*(?:${SINGLE}|${DOUBLE})\\s*(?=[,)])`, 'g'))].map((m) => plain(m[1] ?? m[2]));
function replyTexts(source) {
  const out = [];
  for (const m of source.matchAll(/(?:[{,]\s*|^\s*)error:\s*/gm)) {
    const value = firstArgument(source, m.index + m[0].length).replace(new RegExp(TEMPLATE, 'g'), '');
    out.push(...[...value.matchAll(new RegExp(`${SINGLE}|${DOUBLE}`, 'g'))].map((x) => plain(x[1] ?? x[2])).filter((x) => /\S \S/.test(x)));
  }
  return out;
}
const missing = (list) => [...new Set(list)].filter((x) => !NL.has(x));
const asked = missing(code.flatMap((f) => calls(read(f))));
ok(!asked.length, 'every fixed text of t(), tt() and tk() has a translation', some(asked));
const replies = [...below('lib', /\.m?js$/), path.join(ROOT, 'server.js')].flatMap((f) => replyTexts(read(f)));
ok(replies.length > 20 && !missing(replies).length, 'every fixed error text of a reply has a translation', `${replies.length} texts; missing: ${some(missing(replies))}`);
const p1 = calls("t('One'); tt(\"Two {n}\", { n }); tk('Three'); at('no'); x.t('no'); t(name); t(`no \u0024{x}`)").join('|');
const p2 = replyTexts("send({ error: 'Not there.' }); send({ ok: false, error: x ? 'A b' : \"C d\" }, 4); send({ error: e.message, hint: 'not this one' }); send({ error: `no \u0024{x} here` })").join('|');
ok(p1 === 'One|Two {n}|Three' && p2 === 'Not there.|A b|C d', 'both checks find what they should on an example', `${p1} / ${p2}`);

// ---------- where they are shown ----------
Object.assign(globalThis, { localStorage: { getItem: () => 'nl', setItem() {} }, sessionStorage: { getItem: () => null, setItem() {} },
  fetch: async () => ({ ok: false, status: 404, json: async () => ({ error: 'This work plan does not exist.' }) }) });
const { api } = await import('../public/js/api.js');
const e = await api('GET', '/api/x').then(() => null, (x) => x);
ok(e?.message === 'Dit werkplan bestaat niet.' && e.original === 'This work plan does not exist.' && e.status === 404, 'api() gives the error in the language of the page and keeps the original', e?.message);
const matched = below('public/js', /\.js$/).filter((f) => /\be\??\.message\s*(===|!==|\.includes|\.startsWith|\.match)|\.test\(e\??\.message\)/.test(read(f)));
ok(!matched.length, 'no page compares the translated message', matched.map((f) => path.basename(f)).join());
ok(!/t\('Dismiss'\)/.test(read(path.join(JS, 'paste-clean.js'))) && NL.get('Dismiss') === 'Afwijzen' && NL.get('Close') === 'Sluiten', 'the paste notice closes, a proposal is dismissed (#625)');
done();
