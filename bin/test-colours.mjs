#!/usr/bin/env node
// Colour variables (public/style.css): no literal colour outside the variable blocks, the light theme overrides only
// variables that exist, hex and -rgb variants agree, and every text/background pair of the light theme reaches the
// WCAG AA contrast (ratio 4.5 to 1; a colour with alpha is blended with the surface under it before measuring).
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${!c && extra ? ` — ${extra}` : ''}`); };

const style = fs.readFileSync(path.join(PUBLIC, 'style.css'), 'utf8');
const block = (selector) => {
  const a = style.indexOf(`${selector} {`);
  return a < 0 ? '' : style.slice(a, style.indexOf('\n}', a));
};
const vars = (text) => Object.fromEntries([...text.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
const dark = vars(block(':root'));
const lightOnly = vars(block('[data-theme=light]'));
const light = { ...dark, ...lightOnly };

// 1. No literal colour in the CSS outside the two variable blocks, and none in the inline styles of public/js.
const colourLiteral = /#[0-9a-fA-F]{3,8}\b|\brgba?\(\s*\d|\bhsla?\(/;
const stripped = style.replace(block(':root'), '').replace(block('[data-theme=light]'), '');
const cssFiles = fs.readdirSync(PUBLIC).filter((f) => f.endsWith('.css'));
for (const f of cssFiles) {
  const text = f === 'style.css' ? stripped : fs.readFileSync(path.join(PUBLIC, f), 'utf8');
  const hits = text.split('\n').filter((l) => colourLiteral.test(l.replace(/\/\*.*?\*\//g, '').replace(/^\s*\*.*$/, '')));
  ok(hits.length === 0, `${f}: no literal colours`, hits.slice(0, 2).join(' | ').slice(0, 160));
}
const jsHits = [];
for (const f of fs.readdirSync(path.join(PUBLIC, 'js')).filter((x) => x.endsWith('.js'))) {
  for (const l of fs.readFileSync(path.join(PUBLIC, 'js', f), 'utf8').split('\n')) if (/#[0-9a-fA-F]{6}\b|\brgba?\(\s*\d/.test(l) && !/^\s*\/\//.test(l)) jsHits.push(`${f}: ${l.trim().slice(0, 80)}`);
}
ok(jsHits.length === 0, 'public/js: no literal colours', jsHits.slice(0, 2).join(' | '));
for (const f of fs.readdirSync(PUBLIC).filter((x) => x.endsWith('.html'))) {
  const html = fs.readFileSync(path.join(PUBLIC, f), 'utf8').replace(/<meta name="theme-color"[^>]*>/g, '');
  ok(!/style="[^"]*(#[0-9a-fA-F]{3,8}|rgb)/.test(html), `${f}: no literal colour in inline styles`);
}

// 2. Structure of the two themes.
ok(Object.keys(lightOnly).length > 40 && Object.keys(dark).length > 80, 'both theme blocks are read', `${Object.keys(dark).length}/${Object.keys(lightOnly).length}`);
ok(Object.keys(lightOnly).every((k) => k in dark), 'the light theme overrides only variables that :root defines', Object.keys(lightOnly).filter((k) => !(k in dark)).join(','));
// Variables that legitimately stay as in dark (paper is white; overlays are black either way).
const SAME_IN_LIGHT = new Set(['--shade-rgb', '--print-bg', '--print-text', '--print-code-bg', '--print-rule', '--print-border', '--print-quote', '--diff-add-rgb', '--on-accent', '--on-shade']);
const missing = Object.keys(dark).filter((k) => !(k in lightOnly) && !SAME_IN_LIGHT.has(k) && k !== '--color-scheme');
ok(missing.length === 0, 'every dark variable has a light value (or is on the same-in-both list)', missing.join(','));
ok(/color-scheme: dark/.test(block(':root')) && /color-scheme: light/.test(block('[data-theme=light]')), 'color-scheme per theme');
const hex = (h) => { const s = h.replace('#', ''); const f = s.length === 3 ? [...s].map((c) => c + c).join('') : s; return [0, 2, 4].map((i) => parseInt(f.slice(i, i + 2), 16)); };
for (const [name, theme] of [['dark', dark], ['light', light]]) {
  const pairs = Object.keys(theme).filter((k) => k.endsWith('-rgb') && theme[k.replace('-rgb', '')]?.startsWith('#'));
  const wrong = pairs.filter((k) => hex(theme[k.replace('-rgb', '')]).join(' ') !== theme[k]);
  ok(wrong.length === 0, `${name}: --x-rgb agrees with --x`, wrong.join(','));
}
ok(Object.keys(dark).filter((k) => k.startsWith('--ansi-')).length === 16 && Object.keys(light).filter((k) => k.startsWith('--ansi-')).length === 16, '16 ANSI colours in both themes');
ok(/\.hljs-keyword/.test(style), 'highlight.js rules live in style.css');
for (const f of ['app.html', 'workplans.html']) ok(!/vendor\/highlight\.css/.test(fs.readFileSync(path.join(PUBLIC, f), 'utf8')), `${f}: no highlight.css link`);

// 3. Contrast of the light theme.
const lin = (c) => { const x = c / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const colour = (theme, name) => { const v = theme[`--${name}`]; if (!v?.startsWith('#')) throw new Error(`--${name} is not a hex colour: ${v}`); return hex(v); };
const channels = (theme, name) => theme[`--${name}`].split(/\s+/).map(Number);
// A surface is a variable name, or { rgb: 'good-rgb', alpha: .15, over: <surface> } for a tint as the CSS paints it.
const surface = (theme, s) => {
  if (typeof s === 'string') return colour(theme, s);
  const under = surface(theme, s.over); const c = channels(theme, s.rgb);
  return c.map((v, i) => Math.round(v * s.alpha + under[i] * (1 - s.alpha)));
};
const tint = (rgb, alpha, over) => ({ rgb, alpha, over });
const PAIRS = [
  ['text', 'background'], ['text', 'area'], ['text', 'area2'], ['soft', 'background'], ['soft', 'area'], ['soft', 'area2'],
  ['accent', 'background'], ['accent', 'area'], ['on-accent', 'accent'], ['accent-text', 'area2'], ['accent-text', 'area'], ['accent-text', 'background'], ['good-text', 'area2'], ['on-accent', 'error'], ['on-accent', 'stop-bg'], ['on-accent', 'stop-hover'],
  ['good', 'area'], ['error', 'area'], ['warning', 'area'], ['info', 'area'], ['info', 'background'], ['info-text', 'area'],
  ['text', tint('error-rgb', 0.25, 'area')], ['text', tint('good-rgb', 0.25, 'area')], ['text', tint('warning-rgb', 0.35, 'background')], ['text', tint('info-rgb', 0.25, 'area')],
  ['error-text', tint('error-rgb', 0.2, 'area')], ['error-text', 'area2'], ['error-soft', 'background'], ['warning', tint('warning-rgb', 0.18, 'area')],
  ['warning-strong', 'background'], ['warning-strong', 'code-bg'],
  ['on-warning', 'warning'], ['on-warning-strong', 'warning'], ['on-warning-deep', 'warning'], ['on-warning-deep', 'warning-hover'],
  ['code-muted', 'code-bg'], ['diff-same', 'code-bg'], ['diff-count-add', 'code-bg'], ['diff-count-del', 'code-bg'], ['text', 'code-bg'], ['soft', 'code-bg'],
  ['diff-add-text', tint('diff-add-rgb', 0.22, 'code-bg')], ['diff-del-text', tint('diff-del-rgb', 0.22, 'code-bg')],
  ['wp-add-text', tint('diff-add-rgb', 0.15, 'code-bg')], ['wp-del-text', tint('diff-del-rgb', 0.15, 'code-bg')],
  ['log-text', 'log-bg'], ['log-cmd', 'log-bg'], ['log-err', 'log-bg'], ['soft', 'log-bg'], ['text', 'terminal-bg'], ['accent', 'terminal-bg'],
  ['sub-handoff-text', 'area'], ['sub-workplan-text', 'area'], ['sub-fork-text', 'area'], ['sub-handoff-text', 'background'], ['sub-workplan-text', 'background'], ['sub-fork-text', 'background'],
  ['model-sonnet', tint('model-sonnet-rgb', 0.08, 'area')], ['model-haiku', tint('model-haiku-rgb', 0.09, 'area')],
  ...['text', 'keyword', 'title', 'attr', 'string', 'builtin', 'comment', 'name', 'section', 'bullet'].map((k) => [`hljs-${k}`, 'code-bg']),
  ['hljs-add', 'hljs-add-bg'], ['hljs-del', 'hljs-del-bg'],
  ...Array.from({ length: 16 }, (_, i) => [`ansi-${i}`, 'code-bg']), ...Array.from({ length: 16 }, (_, i) => [`ansi-${i}`, 'terminal-bg']),
];
const failing = [];
for (const [fg, bg] of PAIRS) {
  const r = ratio(colour(light, fg), surface(light, bg));
  if (r < 4.5) failing.push(`${fg} on ${typeof bg === 'string' ? bg : `${bg.rgb}@${bg.alpha}/${bg.over}`}: ${r.toFixed(2)}`);
}
ok(failing.length === 0, `light theme: ${PAIRS.length} text/background pairs reach 4.5:1`, failing.join('; '));
ok(ratio(colour(light, 'ansi-7'), colour(light, 'code-bg')) >= 4.5 && ratio(colour(light, 'ansi-15'), colour(light, 'terminal-bg')) >= 4.5, 'light ANSI white and bright white are dark grey and readable');
// The dark theme (the default): what the audit found below the norm (#453).
const DARK_PAIRS = [...['accent-fill', 'accent-fill-hover', 'good-fill', 'good-fill-hover', 'error-fill'].map((f) => ['on-accent', f]),
  ['error-text', 'area'], ['error-text', 'area2'], ['error-text', 'background'],
  ['accent-text', 'area'], ['accent-text', 'area2'], ['accent-text', 'background'], ['good-text', 'area2'], ['hljs-section', 'code-bg'], ['diff-same', 'code-bg'], ['code-muted', 'code-bg'], ['soft', 'area'], ['soft', 'area2']];
const low = DARK_PAIRS.filter(([fg, bg]) => ratio(colour(dark, fg), colour(dark, bg)) < 4.5).map((p) => p.join(' on '));
ok(low.length === 0, `dark theme: ${DARK_PAIRS.length} pairs reach 4.5:1`, low.join('; '));
// The checker itself: it must reject a low-contrast pair and composite alpha.
ok(ratio([119, 119, 119], [255, 255, 255]) < 4.5 && ratio([0, 0, 0], [255, 255, 255]) > 20.9, 'contrast formula: #777 on white fails, black on white is 21');
ok(surface({ '--x': '255 0 0', '--w': '#ffffff' }, { rgb: 'x', alpha: 0.5, over: 'w' }).join() === '255,128,128', 'alpha compositing');

console.log(`${good} ok, ${bad} failed`);
process.exit(bad ? 1 : 0);
