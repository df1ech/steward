#!/usr/bin/env node
// Every keyboard handler in public/js next to SHORTCUTS_ALLOWED of commands.js (#150, #154): the keys each handler
// takes are frozen here, so a new handler or a new key fails until it is added to the allowed table and to this list;
// no global shortcut has two owners on one page (registered command or loose handler); the Escape order is fixed and
// the layers leave Escape to commands.js.
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { scanHandlers } from './fixtures/key-scan.mjs';

const ROOT = path.resolve(new URL('..', import.meta.url).pathname);
const JS = path.join(ROOT, 'public', 'js');
let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${!c && extra ? ` — ${extra}` : ''}`); };

const { SHORTCUTS_ALLOWED, ESCAPE_ORDER } = await import(path.join(JS, 'commands.js'));

// The keys per handler, as "Mod+Key" (Space for ' ', Printable for "any character").
const TABLE = {
  'back.js#1': ['Escape'],
  'bell.js#1': ['Escape'],
  'chat-composer.js#1': ['Enter', 'Shift+Enter', 'Ctrl+Enter'],
  'chat-composer.js#2': ['Ctrl+C'],
  'chat-core.js#1': ['Enter', 'Space'],
  'chat-core.js#2': ['Enter', 'Space'],
  'chat-find.js#1': ['ArrowUp', 'ArrowDown', 'Enter', 'Shift+Enter'],
  'chat-head.js#1': ['Escape'],
  'chat-keys.js#1': ['Printable', 'Space'],
  'chat-keys.js#2': ['Alt+1', 'Alt+2', 'Alt+3', 'Ctrl+O', 'Ctrl+/', 'Escape'],
  'chat-messages.js#1': ['Enter', 'Space'],
  'chat-model.js#1': ['Enter', 'Space'],
  'chat-outline.js#1': ['Escape'], // feat-8: closes the outline panel
  'chat-permission.js#1': ['Enter'],
  'chat-search.js#1': ['Enter', 'Escape'],
  'chat-usage.js#1': ['Enter'],
  'commands.js#1': [], // the registry itself: registered commands and the Escape layers
  'chat-follow.js#1': ['PageUp', 'ArrowUp', 'Home'], // #183: stops following the chat when the reader scrolls up by key (never in a text field)
  'composer-big.js#1': ['Tab', 'Shift+Tab'],
  'diff-notes.js#1': ['Enter', 'Escape'], // feat-20: the note field of a diff line (Escape only closes the field)
  'lightbox.js#1': ['Tab', 'Shift+Tab', 'ArrowLeft', 'ArrowRight', '+', '=', '-', '0'],
  'memory.js#1': ['Ctrl+S'],
  'menu.js#1': ['Tab', 'Shift+Tab'],
  'menu.js#2': ['Escape'],
  'palette.js#1': ['ArrowUp', 'ArrowDown', 'Enter', 'Tab', 'Shift+Tab'],
  'settings.js#1': ['ArrowLeft', 'ArrowRight', 'Home', 'End'],
  'split.js#1': ['Alt+1', 'Alt+2', 'Alt+3', 'Printable', 'Space'],
  'terminal.js#1': ['Ctrl+C', 'Ctrl+Shift+C', 'Ctrl+Shift+V'],
  'workplans.js#1': ['Ctrl+S'],
};
const base = (combo) => { const k = combo.split('+').filter(Boolean).pop() || '+'; return k === 'Space' ? ' ' : k === 'Printable' ? 'printable' : k.length === 1 ? k.toLowerCase() : k; };
const norm = (combo) => combo.toLowerCase();

// 1. the scan matches the table
const found = scanHandlers(JS);
ok(found.length >= 25, 'the scan finds the keyboard handlers', String(found.length));
const sites = new Set(found.map((h) => h.site));
for (const h of found) {
  const want = TABLE[h.site];
  ok(want !== undefined, `${h.site} (line ${h.line}) is listed`, 'a new keyboard handler: add its keys to TABLE and, if new, to SHORTCUTS_ALLOWED');
  if (!want) continue;
  const expected = [...new Set(want.map(base))].sort();
  const raw = h.site === 'commands.js#1' ? [] : h.keys;
  ok(JSON.stringify(raw) === JSON.stringify(expected), `${h.site}: takes exactly the listed keys`, `scan ${JSON.stringify(raw)} vs table ${JSON.stringify(expected)}`);
}
for (const s of Object.keys(TABLE)) ok(sites.has(s), `${s} still exists`);

// 2. every key in the table is allowed (global shortcut or a documented local key)
const allowed = new Set([...SHORTCUTS_ALLOWED.global, ...SHORTCUTS_ALLOWED.local.map((l) => l.keys)].map(norm));
// Observers only listen: they never act on the key (no preventDefault), the browser keeps scrolling. They are not
// shortcuts, so their keys stay out of SHORTCUTS_ALLOWED (#183); the exemption is per site, not per key.
const OBSERVERS = new Set(['chat-follow.js#1']);
for (const [site, combos] of Object.entries(TABLE)) for (const c of combos) ok(OBSERVERS.has(site) || allowed.has(norm(c)), `${site}: ${c} is in SHORTCUTS_ALLOWED`);
ok(!/preventDefault|stopPropagation/.test(fs.readFileSync(path.join(JS, 'chat-follow.js'), 'utf8').split('\n').slice(39, 42).join('\n')), 'chat-follow.js#1 stays a pure observer (no preventDefault)');

// 3. registered commands, statically: keys per page
const registered = [];
for (const f of fs.readdirSync(JS).filter((x) => x.endsWith('.js') && x !== 'commands.js')) {
  const text = fs.readFileSync(path.join(JS, f), 'utf8');
  for (const line of text.split('\n').filter((l) => /\b(alt|register)\(/.test(l) && !/serviceWorker/.test(l))) {
    const keys = [...new Set([...line.matchAll(/'((?:Ctrl\+|Alt\+|Shift\+)+[^'\s]+)'/g)].map((m) => m[1]))]; // help: { keys } repeats the key
    if (!keys.length) continue;
    const pages = /pages:\s*CHAT\b/.test(line) || /\balt\(/.test(line) ? ['chat'] : /pages:\s*NOT_TERMINAL\b/.test(line) ? ['*-terminal'] : (line.match(/pages:\s*\[([^\]]*)\]/)?.[1].match(/'([^']+)'/g) || ["'*'"]).map((p) => p.slice(1, -1));
    registered.push({ file: f, keys, pages });
  }
}
ok(registered.some((r) => r.file === 'palette.js' && r.keys.includes('Ctrl+K')), 'Ctrl+K is the registered palette command');
ok(registered.some((r) => r.file === 'chat-find.js' && r.keys.includes('Ctrl+F') && r.pages.join() === 'chat'), 'Ctrl+F is registered for the chat page only');

// 4. modules per page (HTML script tags, then imports), to count owners of a global shortcut per page
function reach(entry, seen = new Set()) {
  if (seen.has(entry) || !fs.existsSync(path.join(JS, entry))) return seen;
  seen.add(entry);
  for (const m of fs.readFileSync(path.join(JS, entry), 'utf8').matchAll(/(?:from|import)\s*\(?\s*'\.\/([\w-]+\.js)'/g)) reach(m[1], seen);
  return seen;
}
const pageNames = { 'app.html': 'chat', 'split.html': 'split' };
const global = new Set(SHORTCUTS_ALLOWED.global.map(norm));
for (const html of fs.readdirSync(path.join(ROOT, 'public')).filter((x) => x.endsWith('.html'))) {
  const page = pageNames[html] || html.replace(/\.html$/, '');
  const mods = new Set();
  for (const m of fs.readFileSync(path.join(ROOT, 'public', html), 'utf8').matchAll(/src="\/static\/js\/([\w-]+\.js)"/g)) reach(m[1], mods);
  const owners = {};
  const own = (combo, who) => { const k = norm(combo); if (!owners[k]) owners[k] = []; owners[k].push(who); };
  for (const r of registered.filter((x) => mods.has(x.file))) {
    const here = r.pages.includes('*') || r.pages.includes(page) || (r.pages.includes('*-terminal') && page !== 'terminal');
    if (here) for (const k of r.keys) own(k, `${r.file} (registered)`);
  }
  for (const [site, combos] of Object.entries(TABLE)) if (mods.has(site.split('#')[0])) for (const c of combos) if (global.has(norm(c))) own(c, site);
  const double = Object.entries(owners).filter(([, w]) => w.length > 1);
  ok(double.length === 0, `${html}: every global shortcut has one owner`, double.map(([k, w]) => `${k}: ${w.join(', ')}`).join('; '));
}

// 5. Escape: fixed order, the layers register with commands.js and do not read Escape themselves
ok(ESCAPE_ORDER.join() === 'lightbox,palette,find,popup,big-editor,dialogs,windows', 'Escape order: lightbox > palette > find > popup > big editor > dialogs > windows');
for (const [file, layer] of [['lightbox.js', 'lightbox'], ['palette.js', 'palette'], ['chat-find.js', 'find'], ['composer-big.js', 'big-editor']]) {
  const text = fs.readFileSync(path.join(JS, file), 'utf8');
  ok(new RegExp(`registerEscape\\('${layer}'`).test(text), `${file}: registers the ${layer} layer`);
  ok(!found.filter((h) => h.site.startsWith(`${file}#`)).some((h) => h.keys.includes('Escape')), `${file}: no own Escape handling`);
}
for (const [file, layer] of [['fork-tree.js', 'dialogs'], ['net-diff.js', 'dialogs'], ['chat-profiles.js', 'dialogs'], ['repo-view.js', 'dialogs'], ['chat-later.js', 'popup'], ['chat-options.js', 'popup']]) {
  const text = fs.readFileSync(path.join(JS, file), 'utf8');
  ok(new RegExp(`registerEscape\\('${layer}'`).test(text) && !/e\.key === 'Escape'/.test(text), `${file}: registers the ${layer} layer and has no own Escape handler`);
}
// The loose Escape handlers of the chat page leave a key that commands.js already used alone.
for (const site of ['chat-keys.js#2', 'bell.js#1']) {
  const src = fs.readFileSync(path.join(JS, site.split('#')[0]), 'utf8');
  ok(/defaultPrevented/.test(src), `${site}: checks defaultPrevented, so a closed layer does not also close a window`);
}

console.log(`${good} ok, ${bad} failed`);
process.exit(bad ? 1 : 0);
