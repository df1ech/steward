#!/usr/bin/env node
// Command registry (public/js/commands.js): registering, pages, the allowed-shortcut table, key dispatch and the Escape
// layers; plus static checks that every shortcut used in public/js is allowed and the pages load the registry first.
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${!c && extra ? ` — ${extra}` : ''}`); };
const throws = (fn) => { try { fn(); return false; } catch { return true; } };

const here = { pathname: '/' };
Object.defineProperty(globalThis, 'location', { value: here, writable: true });
const C = await import('../public/js/commands.js');
const { register, list, registerEscape, onKeydown, SHORTCUTS_ALLOWED, ESCAPE_ORDER, reset } = C;
const ev = (o) => { const e = { key: '', code: '', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, isComposing: false, prevented: false, stopped: false, ...o }; e.defaultPrevented = false; e.preventDefault = () => { e.prevented = e.defaultPrevented = true; }; e.stopImmediatePropagation = () => { e.stopped = true; }; return e; };

// Registering
const ran = [];
register({ id: 't.new', title: 'New', keys: 'Alt+N', pages: ['chat'], run: () => ran.push('new') });
register({ id: 't.all', title: 'Everywhere', keys: ['Alt+M'], pages: ['*'], run: () => ran.push('m') });
register({ id: 't.nokeys', title: 'Palette only', pages: ['status'], run: () => ran.push('x'), danger: true });
ok(list('chat').map((c) => c.id).join() === 't.new,t.all', 'list(page): the page and the "*" commands', list('chat').map((c) => c.id).join());
ok(list('status').map((c) => c.id).join() === 't.all,t.nokeys' && list('status')[1].danger === true, 'list(page): other page, danger flag kept');
ok(throws(() => register({ id: 't.new', title: 'again', run() {} })), 'a duplicate id is refused');
ok(throws(() => register({ id: 't.bad', title: 'x', keys: 'Alt+Q', run() {} })), 'a shortcut outside SHORTCUTS_ALLOWED is refused');
ok(throws(() => register({ id: 't.clash', title: 'x', keys: 'Alt+M', pages: ['chat'], run() {} })), 'the same shortcut on an overlapping page is refused');
ok(!throws(() => register({ id: 't.other', title: 'x', keys: 'Alt+T', pages: ['memory'], run() {} })) && !throws(() => register({ id: 't.other2', title: 'x', keys: 'Alt+T', pages: ['status'], run() {} })), 'the same shortcut on different pages is fine');
ok(throws(() => register({ id: 't.norun', title: 'x' })), 'a command needs run and title');
const off = register({ id: 't.temp', title: 'x', run() {} }); off();
ok(!list('chat').some((c) => c.id === 't.temp'), 'the returned function unregisters');

// Key dispatch
let e = ev({ key: 'n', code: 'KeyN', altKey: true }); onKeydown(e);
ok(ran.join() === 'new' && e.prevented, 'Alt+N runs the command and prevents the default');
e = ev({ key: 'ñ', code: 'KeyN', altKey: true }); onKeydown(e);
ok(ran.length === 2, 'the physical key counts (Alt+N is "ñ" on a Mac)');
e = ev({ key: 'N', code: 'KeyN', altKey: true, shiftKey: true }); onKeydown(e);
ok(ran.length === 3, 'Alt+Shift+N still matches Alt+N, as before');
e = ev({ key: 'n', code: 'KeyN', altKey: true, ctrlKey: true }); onKeydown(e);
ok(ran.length === 3 && !e.prevented, 'Ctrl+Alt+N is not Alt+N');
e = ev({ key: 'n', code: 'KeyN' }); onKeydown(e);
ok(ran.length === 3 && !e.prevented, 'a plain n is left alone');
e = ev({ key: 'n', code: 'KeyN', altKey: true, isComposing: true }); onKeydown(e);
ok(ran.length === 3, 'no shortcut while composing text');
here.pathname = '/status'; e = ev({ key: 'n', code: 'KeyN', altKey: true }); onKeydown(e);
ok(ran.length === 3 && !e.prevented, 'a command of another page does not run');
e = ev({ key: 'm', code: 'KeyM', altKey: true }); onKeydown(e);
ok(ran.at(-1) === 'm', 'a "*" command runs on every page');
here.pathname = '/';

// Escape layers
let lightbox = false, palette = false, find = false; const closed = [];
registerEscape('find', () => find, () => { find = false; closed.push('find'); });
registerEscape('palette', () => palette, () => { palette = false; closed.push('palette'); });
registerEscape('lightbox', () => lightbox, () => { lightbox = false; closed.push('lightbox'); });
e = ev({ key: 'Escape' }); onKeydown(e);
ok(closed.length === 0 && !e.prevented && !e.stopped, 'Escape with no open layer is left untouched (vim, less, the terminal keep it)');
find = true; palette = true; lightbox = true;
e = ev({ key: 'Escape' }); onKeydown(e);
ok(closed.join() === 'lightbox' && e.prevented && e.stopped, 'Escape closes only the top layer, and nobody else sees the key');
onKeydown(ev({ key: 'Escape' })); onKeydown(ev({ key: 'Escape' }));
ok(closed.join() === 'lightbox,palette,find', 'priority: lightbox > palette > find', closed.join());
ok(ESCAPE_ORDER.join() === 'lightbox,palette,find,popup,dialogs,windows,big-editor', 'the order is fixed: what lies on top closes first');
// Several windows share one layer (#259): the first open one closes; each can unregister alone.
{
  let one = true, two = true; const shut = [];
  const off1 = registerEscape('dialogs', () => one, () => { one = false; shut.push('one'); });
  registerEscape('dialogs', () => two, () => { two = false; shut.push('two'); });
  onKeydown(ev({ key: 'Escape' })); onKeydown(ev({ key: 'Escape' }));
  ok(shut.join() === 'one,two', 'two windows on one layer close one per Escape', shut.join());
  one = true; off1(); const e3 = ev({ key: 'Escape' }); onKeydown(e3);
  ok(shut.length === 2 && !e3.stopped, 'an unregistered window is no longer a layer');
}
ok(throws(() => registerEscape('nonsense', () => false, () => {})), 'an unknown layer is refused');

// The table itself
const key = (s) => s.toLowerCase();
ok(new Set(SHORTCUTS_ALLOWED.global.map(key)).size === SHORTCUTS_ALLOWED.global.length, 'SHORTCUTS_ALLOWED.global has no duplicates');
for (const k of ['Ctrl+K', 'Ctrl+F', 'Alt+M', 'Alt+N', 'Ctrl+/']) ok(SHORTCUTS_ALLOWED.global.includes(k), `${k} is allowed`);
ok(SHORTCUTS_ALLOWED.local.every((l) => l.keys && l.where && l.what) && SHORTCUTS_ALLOWED.local.length > 20, 'the local keys are described (key, where, what)');

// Static: every shortcut registered in public/js is allowed; every page but login/offline loads commands.js first.
reset();
const js = path.join(ROOT, 'public', 'js');
const used = [];
for (const f of fs.readdirSync(js).filter((x) => x.endsWith('.js') && x !== 'commands.js')) {
  const text = fs.readFileSync(path.join(js, f), 'utf8');
  if (!/from '\.\/commands\.js'/.test(text)) continue;
  for (const line of text.split('\n').filter((l) => /\b(alt|register)\(|keys:/.test(l))) for (const m of line.matchAll(/'((?:Ctrl\+|Alt\+|Shift\+)+[^'\s]+)'/g)) used.push([f, m[1]]);
}
ok(used.length >= 11, 'the Alt actions of chat-keys.js are registered', String(used.length));
const allowed = new Set(SHORTCUTS_ALLOWED.global.map(key));
ok(used.every(([, k]) => allowed.has(key(k))), 'every registered shortcut is in SHORTCUTS_ALLOWED', used.filter(([, k]) => !allowed.has(key(k))).join(';'));
const pageDir = path.join(ROOT, 'public');
for (const f of fs.readdirSync(pageDir).filter((x) => x.endsWith('.html'))) {
  const html = fs.readFileSync(path.join(pageDir, f), 'utf8');
  const pos = html.indexOf('/static/js/commands.js');
  const first = html.search(/<script type="module" src="\/static\/js\/(?!commands|pwa)/);
  if (f === 'login.html' || f === 'offline.html') ok(pos < 0, `${f}: does not load commands.js`);
  else ok(pos > 0 && pos < first, `${f}: loads commands.js before the page scripts`);
}

console.log(`${good} ok, ${bad} failed`);
process.exit(bad ? 1 : 0);
