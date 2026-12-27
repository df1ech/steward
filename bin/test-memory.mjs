// Test for lib/memory.js: notes that are symbolic links (also dangling ones), folders named x.md and too large files never
// break the list, are never read or written through, and nothing appears outside the memory folder.
// Usage: node bin/test-memory.mjs   (works in a temp folder)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steward-memory-'));
const dir = path.join(root, 'memory'), outside = path.join(root, 'outside');
fs.mkdirSync(dir); fs.mkdirSync(outside);
await import('./fixtures/env.mjs');
process.env.STEWARD_MEMORY = dir;
const memory = await import('../lib/memory.js');

let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); };
const throws = (fn) => { try { fn(); return null; } catch (e) { return e; } };

fs.writeFileSync(path.join(dir, 'good.md'), '---\ndescription: fine\ntype: user\n---\nbody');
fs.writeFileSync(path.join(outside, 'secret.md'), 'private data outside');
fs.symlinkSync(path.join(outside, 'secret.md'), path.join(dir, 'link.md'));
fs.symlinkSync(path.join(outside, 'not-there.md'), path.join(dir, 'dangling.md'));
fs.mkdirSync(path.join(dir, 'x.md'));
fs.writeFileSync(path.join(dir, 'big.md'), 'a'.repeat(200 * 1024 + 1));

fs.writeFileSync(path.join(dir, 'titled.md'), '---\ndescription: "router, password: FAKEpw123"\ntype: token=FAKEpw123\n---\nbody');
const titled = memory.list().find((n) => n.name === 'titled.md');
ok(titled?.title === 'router, password: ***' && !JSON.stringify(titled).includes('FAKEpw') && memory.read('titled.md').masked, 'list: a secret in the description is masked there too (#822)', JSON.stringify(titled));
const names = memory.list().map((n) => n.name);
ok(names.includes('good.md'), 'list: the normal note is still listed', names.join(','));
ok(!names.includes('link.md') && !names.includes('dangling.md') && !names.includes('x.md'), 'list: link, dangling link and folder x.md are skipped, no error');
const big = memory.list().find((n) => n.name === 'big.md');
ok(!big || (big.title === '' && big.size > 200 * 1024), 'list: a too large file is not read for its title');

for (const n of ['link.md', 'dangling.md']) {
  const r = throws(() => memory.read(n));
  ok(r && r.statusCode === 400, `read: ${n} is refused`, r?.message);
}
ok(throws(() => memory.read('x.md'))?.statusCode === 400, 'read: a folder named x.md is refused');
ok(throws(() => memory.read('big.md'))?.statusCode === 400, 'read: a too large file is refused');
ok(memory.read('good.md').text.endsWith('body'), 'read: the normal note still reads');

// write through a link: new note (changed = null) and existing note (changed = mtime); nothing may appear outside
for (const n of ['link.md', 'dangling.md']) {
  const a = throws(() => memory.write(n, 'pwned', null, 'test'));
  const b = throws(() => memory.write(n, 'pwned', Date.now(), 'test'));
  ok(a && a.statusCode === 400 && b && b.statusCode === 400, `write: ${n} is refused (new and existing)`, `${a?.message} / ${b?.message}`);
}
ok(fs.readFileSync(path.join(outside, 'secret.md'), 'utf8') === 'private data outside', 'write: the target of the link is untouched');
ok(!fs.existsSync(path.join(outside, 'not-there.md')), 'write: nothing is created behind a dangling link');
ok(fs.lstatSync(path.join(dir, 'dangling.md')).isSymbolicLink(), 'write: the dangling link itself is unchanged');
ok(throws(() => memory.write('big.md', 'small', fs.statSync(path.join(dir, 'big.md')).mtimeMs, 'test'))?.statusCode === 400, 'write: a too large existing file is refused');
ok(throws(() => memory.write('new.md', 'a'.repeat(200 * 1024 + 1), null, 'test'))?.statusCode === 400, 'write: too large new text is refused');
const w = memory.write('new.md', 'hello', null, 'test');
ok(fs.readFileSync(path.join(dir, 'new.md'), 'utf8') === 'hello' && w.name === 'new.md', 'write: a normal new note works');
const w2 = memory.write('new.md', 'hello again', w.changed, 'test');
ok(fs.readFileSync(path.join(dir, 'new.md'), 'utf8') === 'hello again' && w2.changed > 0, 'write: a normal change works');

// remove: a stray link is removed without copying its target into the backup
memory.remove('link.md', 'test');
ok(!fs.existsSync(path.join(dir, 'link.md')) && fs.existsSync(path.join(outside, 'secret.md')), 'remove: a link goes, its target stays');

// the kept versions have a limit per note, and another note with the same start keeps its own
{
  const { DATA } = await import('../lib/db.js');
  const kept = path.join(DATA, 'back-ups', 'memory');
  fs.mkdirSync(kept, { recursive: true });
  const stamps = (n) => fs.readdirSync(kept).filter((x) => new RegExp(`^${n}\\.md\\.\\d{4}-`).test(x)).length;
  for (let i = 0; i < 60; i++) for (const n of ['new.md', 'new.md.b.md']) fs.writeFileSync(path.join(kept, `${n}.2026-01-01T00-00-${String(i).padStart(2, '0')}-000Z`), 'x');
  memory.write('new.md', 'third', fs.statSync(path.join(dir, 'new.md')).mtimeMs, 'test');
  ok(stamps('new') === 50 && stamps('new\\.md\\.b') === 60, 'at most 50 kept versions per note', `${stamps('new')} ${stamps('new\\.md\\.b')}`);
}

// a file error is an answer with a status, without the path of the file
{
  const { default: Fastify } = await import('fastify');
  const app = Fastify();
  memory.routes(app, () => ({ name: 'test', role: 'admin' }));
  fs.writeFileSync(path.join(dir, 'locked.md'), 'x');
  const real = fs.readFileSync;
  fs.readFileSync = /** @type {any} */ ((p, ...rest) => { if (String(p).endsWith('locked.md')) throw Object.assign(new Error(`EACCES: permission denied, open '${p}'`), { code: 'EACCES' }); return real(p, ...rest); });
  const r = await app.inject({ method: 'GET', url: '/api/memory/locked.md' });
  fs.readFileSync = real;
  ok(r.statusCode === 500 && r.json().error === 'This note cannot be read or written.', 'a file error: a clean message, no path or status-code error', r.body);
  ok((await app.inject({ method: 'GET', url: '/api/memory/none.md' })).statusCode === 404, 'a missing note is still 404');
  await app.close();
}

// #446: an empty note (Ctrl+S after a failed reload) is refused; the file stays.
const empty = throws(() => memory.write('good.md', '  \n', memory.read('good.md').changed, 'test'));
ok(empty?.statusCode === 400 && fs.readFileSync(path.join(dir, 'good.md'), 'utf8').includes('body'), 'write: empty text is refused', String(empty?.message));

// #810: a write by someone else while the new text is being synced is not overwritten; a time that is no number is refused
{
  const p = path.join(dir, 'race.md');
  fs.writeFileSync(p, 'first');
  const seen = memory.read('race.md').changed;
  for (const changed of ['not-a-number', {}, Number.NaN, '', 0]) {
    ok(throws(() => memory.write('race.md', 'mine', changed, 'test'))?.statusCode === 409 && fs.readFileSync(p, 'utf8') === 'first', `#810: changed = ${JSON.stringify(changed)} is refused`);
  }
  const sync = fs.fsyncSync;
  fs.fsyncSync = (fd) => { sync(fd); fs.writeFileSync(p, 'by Claude'); fs.utimesSync(p, new Date(), new Date(seen + 5000)); };
  const e = throws(() => memory.write('race.md', 'mine', seen, 'test'));
  fs.fsyncSync = sync;
  ok(e?.statusCode === 409 && fs.readFileSync(p, 'utf8') === 'by Claude', '#810: the text written in between stays', e?.message);
}
// #811: bytes that are not UTF-8 are never read for editing or written over
{
  const p = path.join(dir, 'latin1.md');
  const bytes = Buffer.from('caf\xe9', 'latin1');
  fs.writeFileSync(p, bytes);
  ok(throws(() => memory.read('latin1.md'))?.statusCode === 415, '#811: reading is refused');
  ok(throws(() => memory.write('latin1.md', 'new', fs.statSync(p).mtimeMs, 'test'))?.statusCode === 415 && fs.readFileSync(p).equals(bytes), '#811: the file keeps its bytes');
}

console.log(`\n${good} OK, ${bad} FAIL`);
process.exit(bad ? 1 : 0);
