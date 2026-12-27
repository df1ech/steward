// Static scan of the keyboard handlers in public/js: every addEventListener('keydown'|'keyup'|'keypress', …) (any kind
// of quotes), every .onkeydown/.onkeyup/.onkeypress = …, and xterm's attachCustomKeyEventHandler. Per handler it collects
// the key names its body compares against, so a test can hold them next to SHORTCUTS_ALLOWED (bin/test-key-handlers.mjs).
import fs from 'node:fs';
import path from 'node:path';

const SITE = /addEventListener\(\s*(['"`])key(down|up|press)\1\s*,\s*([\w$.]+)?|\.onkey(down|up|press)\s*=|attachCustomKeyEventHandler\(\s*([\w$]+)?/g;

// Index after the comment or string literal that starts at i (or i itself when none starts there).
function skipLiteral(src, i) {
  const c = src[i];
  if (c === '/' && src[i + 1] === '/') return src.indexOf('\n', i);
  if (c === '/' && src[i + 1] === '*') return src.indexOf('*/', i) + 1;
  if (c !== '"' && c !== "'" && c !== '`') return i;
  let j = i + 1;
  while (j < src.length && src[j] !== c) j += src[j] === '\\' ? 2 : 1;
  return j;
}
// The text between the brace at `open` and its partner; strings, template literals and comments are skipped.
function block(src, open) {
  let depth = 0;
  for (let i = open; i < src.length && i >= 0; i++) {
    i = skipLiteral(src, i);
    if (src[i] === '{') depth++;
    if (src[i] === '}' && --depth === 0) return src.slice(open, i + 1);
  }
  return src.slice(open);
}
// Body of a handler: an inline arrow/function right after the site, or a named function declared in the same file.
function bodyAt(src, at, name) {
  if (name && !/^(e|ev|event)$/.test(name)) {
    // Plain text search for the declaration (no pattern built from source text).
    const at2 = [`function ${name}(`, `const ${name} =`, `let ${name} =`].map((d) => src.indexOf(d)).find((i) => i >= 0);
    if (at2 !== undefined) return block(src, src.indexOf('{', at2));
  }
  const brace = src.indexOf('{', at);
  const line = src.indexOf('\n', at);
  // A one-line arrow without braces: up to the end of the line.
  return brace < 0 || (line > 0 && brace > line && !src.slice(at, line).trimEnd().endsWith('=>')) ? src.slice(at, line) : block(src, brace);
}
const MOD = { ctrlKey: 'Ctrl', metaKey: 'Ctrl', altKey: 'Alt', shiftKey: 'Shift' };
// Key names a body compares against: e.key === 'X' (also via .toLowerCase() or a local `key`/`k`), e.code === 'KeyX',
// case 'X':, ['a','b'].includes(e.key), a lookup table { ArrowLeft: …, '+': … }[e.key], /^[1-3]$/.test(e.key), and
// "any printable character" (e.key.length !== 1). Lower case, so 's' and 'S' compare equal.
export function keysOf(body) {
  const keys = new Set();
  const q = `(['"\`])((?:\\\\.|(?!\\1).)+?)\\1`;
  const lhs = `\\b(?:key|code|k)(?:\\.toLowerCase\\(\\))?`;
  for (const m of body.matchAll(new RegExp(`${lhs}\\s*[!=]==?\\s*${q}`, 'g'))) keys.add(m[2]);
  for (const m of body.matchAll(new RegExp(`${q}\\s*[!=]==?\\s*\\w+\\.(?:key|code)\\b`, 'g'))) keys.add(m[2]);
  for (const m of body.matchAll(new RegExp(`\\bcase\\s+${q}\\s*:`, 'g'))) keys.add(m[2]);
  for (const m of body.matchAll(/\[([^\]]*)\]\.includes\(\s*\w+\.(?:key|code)\b/g)) for (const s of m[1].matchAll(/(['"`])(.+?)\1/g)) keys.add(s[2]);
  for (const m of body.matchAll(/\{([^{}]*)\}\[\s*\w+\.key\s*\]/g)) for (const s of m[1].matchAll(/(?:^|,)\s*(?:(['"`])(.+?)\1|([\w$]+))\s*:/g)) keys.add(s[2] ?? s[3]);
  for (const m of body.matchAll(/\/\^\[(\w)-(\w)\]\$\/\.test\(\s*\w+\.key\s*\)/g)) for (let c = m[1].charCodeAt(0); c <= m[2].charCodeAt(0); c++) keys.add(String.fromCharCode(c));
  if (/\.key\.length\s*!==?\s*1\b/.test(body)) keys.add('printable');
  const mods = Object.entries(MOD).filter(([k]) => new RegExp(`\\b${k}\\b`).test(body)).map(([, v]) => v);
  return { keys: [...new Set([...keys].map((k) => (k.length === 1 ? k.toLowerCase() : k)))].sort(), mods: [...new Set(mods)].sort() };
}
export function scanHandlers(jsDir) {
  const out = [];
  for (const f of fs.readdirSync(jsDir).filter((x) => x.endsWith('.js')).sort()) {
    const src = fs.readFileSync(path.join(jsDir, f), 'utf8');
    let n = 0;
    for (const m of src.matchAll(SITE)) {
      const kind = m[2] || m[4] || 'xterm';
      const { keys, mods } = keysOf(bodyAt(src, m.index + m[0].length, m[3] || m[5]));
      out.push({ site: `${f}#${++n}`, line: src.slice(0, m.index).split('\n').length, kind, keys, mods });
    }
  }
  return out;
}
