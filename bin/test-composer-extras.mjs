// Test: composer extras (#96 quote text, #97 history, #98 mention parsing and the path completion route). Usage: node bin/test-composer-extras.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { quoteBlock, insertAt, createHistory, historyWanted, mentionAt, applyMention, isPathQuery } from '../public/js/composer-logic.js';
let good = 0, bad = 0;
const ok = (c, n, x = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); };

// #96
ok(quoteBlock('a\n\nb') === '> a\n>\n> b', 'quote: every line prefixed, empty line keeps the block');
ok(quoteBlock('  \n ') === '', 'quote: empty selection gives nothing');
ok(quoteBlock('x'.repeat(9000)).length < 4100, 'quote: capped');
ok(insertAt('hello', 5, '> q').value === 'hello\n\n> q\n\n', 'insert: separated from existing text');
ok(insertAt('', 0, '> q').value === '> q\n\n', 'insert: into an empty field no leading blank lines');
const mid = insertAt('ab', 1, '> q'); ok(mid.value.startsWith('a\n\n> q\n\n') && mid.value.endsWith('b') && mid.caret === mid.value.length - 1, 'insert: at the caret, caret after the quote');

// #97
const list = ['one', 'two', 'three'];
const h = createHistory();
ok(h.up('draft', list) === 'three' && h.up('x', list) === 'two' && h.up('x', list) === 'one' && h.up('x', list) === 'one', 'history: up walks back and stops at the oldest');
ok(h.down(list) === 'two' && h.down(list) === 'three' && h.down(list) === 'draft' && !h.active(), 'history: down returns and restores the draft');
ok(h.down(list) === null, 'history: down when not browsing does nothing');
ok(createHistory().up('', []) === null, 'history: no earlier prompts');
const key = (o) => ({ key: 'ArrowUp', ...o });
ok(historyWanted(key({}), '', 0, 0, false), 'wanted: empty field');
ok(!historyWanted(key({}), 'text', 0, 0, false), 'not wanted: field with text');
ok(!historyWanted(key({ altKey: true }), '', 0, 0, false) && !historyWanted(key({ ctrlKey: true }), '', 0, 0, false) && !historyWanted(key({ shiftKey: true }), '', 0, 0, false), 'not wanted: with modifiers (UI shortcuts)');
ok(!historyWanted(key({ isComposing: true }), '', 0, 0, false), 'not wanted: during IME composition');
ok(!historyWanted(key({}), 'a\nb', 3, 3, true), 'browsing: caret on the second line of a multi-line prompt moves the caret instead');
ok(historyWanted({ key: 'ArrowDown' }, 'a\nb', 3, 3, true), 'browsing: ArrowDown on the last line goes forward');

// #98
ok(JSON.stringify(mentionAt('hi @pro', 7)) === '{"start":3,"query":"pro"}', 'mention: after a space');
ok(mentionAt('@', 1)?.query === '' && mentionAt('mail me@x', 9) === null, 'mention: bare @ yes, e-mail address no');
ok(mentionAt('@a b', 4) === null, 'mention: not after a space in the query');
const ap = applyMention('see @pro now', 8, { start: 4, query: 'pro' }, 'proxmox:/');
ok(ap.value === 'see proxmox:/ now' && ap.caret === 13, 'apply: machine path, no extra space after a slash', JSON.stringify(ap));
ok(applyMention('@m', 2, { start: 0, query: 'm' }, 'note.md').value === 'note.md ', 'apply: space after a name');
ok(isPathQuery('/etc') && isPathQuery('~/x') && !isPathQuery('etc') && !isPathQuery('proxmox:/x'), 'path query detection');

// Path route: allowlist only, no secrets, no escapes, admin only.
const root = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'ment-'));
const mem = path.join(root, 'memory'); fs.mkdirSync(mem);
process.env.STEWARD_MEMORY = mem;
fs.writeFileSync(path.join(mem, 'note.md'), 'x'); fs.writeFileSync(path.join(mem, 'id_rsa'), 'x'); fs.writeFileSync(path.join(mem, 'password.txt'), 'x');
fs.mkdirSync(path.join(mem, '.ssh')); fs.writeFileSync(path.join(mem, '.ssh', 'a'), 'x');
fs.writeFileSync(path.join(root, 'outside.txt'), 'x'); fs.symlinkSync(path.join(root, 'outside.txt'), path.join(mem, 'link.md'));
const { listPaths, routes } = await import('../lib/mention-paths.js');
const { ALLOWED } = await import('../lib/local-paths.js');
const m = ALLOWED[0];
ok(listPaths('').length >= 1 && listPaths('').every((x) => x.dir && ALLOWED.some((a) => x.path === `${a}/`)), 'roots: only allowlist folders');
const names = listPaths(`${m}/`).map((x) => path.basename(x.path));
ok(names.includes('note.md'), 'lists a note inside the allowlist', names.join(','));
ok(!names.includes('id_rsa') && !names.includes('password.txt') && !names.includes('.ssh'), 'secret names never listed', names.join(','));
ok(!names.includes('link.md'), 'symlink pointing outside the allowlist not listed');
ok(listPaths('/etc/').length === 0 && listPaths(`${m}/../`).length === 0, 'outside the allowlist: nothing (also via ..)');
ok(listPaths(`${m}/.ssh/`).length === 0, 'secret folder: nothing');
ok(listPaths(`${m}/no`).map((x) => path.basename(x.path)).join() === 'note.md', 'prefix filter, case-insensitive');
ok(listPaths('/\0x').length === 0, 'NUL byte refused');

// Route: second barrier for a non-admin.
const { default: Fastify } = await import('fastify');
const asUser = (role) => (_req, reply) => {
  if (role) return { role, name: 'u' };
  reply.code(401).send({ error: 'Not logged in.' });
  return null;
};
for (const [role, want] of [['admin', 200], ['user', 403], [null, 401]]) {
  const a = Fastify(); routes(a, asUser(role));
  const r = await a.inject({ url: '/api/mention/paths?q=' + encodeURIComponent(`${m}/`) });
  ok(r.statusCode === want, `route as ${role ?? 'anonymous'}: ${want}`, String(r.statusCode));
}
fs.rmSync(root, { recursive: true, force: true });
console.log(`${good} OK, ${bad} FAIL`);
process.exit(bad ? 1 : 0);
