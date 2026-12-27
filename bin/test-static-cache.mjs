// lib/static-cache.js and its use in server.js: a file is read once, served with an ETag, If-None-Match gives 304,
// and no route in server.js reads a file per request. Usage: node bin/test-static-cache.mjs
import './fixtures/env.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { counter } from './fixtures/harness.mjs';
const { ok, done } = counter();
const { cached, sendCached, loadPublic, sendPublic, packed } = await import('../lib/static-cache.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'static-cache-'));
const page = path.join(dir, 'page.html');
fs.writeFileSync(page, '<p>one</p>');
const read = fs.readFileSync;
let reads = 0;
fs.readFileSync = /** @type {typeof fs.readFileSync} */ ((p, ...a) => { if (p === page) reads++; return read(p, ...a); });
const reply = () => { const r = { headers: {}, status: 200, body: undefined }; r.type = (t) => { r.headers['content-type'] = t; return r; }; r.header = (k, v) => { r.headers[k] = v; return r; }; r.code = (c) => { r.status = c; return r; }; r.send = (b) => { r.body = b; return r; }; return r; };
const a = sendCached({ headers: {} }, reply(), page, 'text/html');
const b = sendCached({ headers: {} }, reply(), page, 'text/html');
ok(reads === 1 && String(a.body) === '<p>one</p>' && String(b.body) === '<p>one</p>', 'the file is read once for two requests', `reads ${reads}`);
ok(/^"[\w-]{27}"$/.test(a.headers.ETag) && a.headers.ETag === b.headers.ETag && a.headers['Cache-Control'] === 'no-cache' && a.headers['content-type'] === 'text/html; charset=utf-8', 'ETag, no-cache and the type with its charset are set (#508)');
const c = sendCached({ headers: { 'if-none-match': a.headers.ETag } }, reply(), page, 'text/html');
ok(c.status === 304 && c.body === undefined, 'If-None-Match with the ETag → 304 without a body');
const d = sendCached({ headers: { 'if-none-match': '"other"' } }, reply(), page, 'text/html', 'max-age=86400');
ok(d.status === 200 && String(d.body) === '<p>one</p>' && d.headers['Cache-Control'] === 'max-age=86400', 'another ETag → the body; the caller chooses Cache-Control');
fs.writeFileSync(page, '<p>two</p>');
ok(String(cached(page).body) === '<p>one</p>' && reads === 1, 'a changed file is not reread (a new version comes with a restart)');
// public/ as a whole: read at startup, so a delivery before the restart changes nothing for the browser (#461).
const pub = path.join(dir, 'public');
fs.mkdirSync(path.join(pub, 'js'), { recursive: true });
fs.writeFileSync(path.join(pub, 'js/a.js'), 'old'); fs.writeFileSync(path.join(pub, 'style.css'), 'old'); fs.writeFileSync(path.join(pub, 'i.png'), 'old');
const files = loadPublic(pub);
for (const f of ['js/a.js', 'style.css', 'i.png', 'js/new.js']) fs.writeFileSync(path.join(pub, f), 'new');
const get = (name, headers = {}) => sendPublic({ headers }, reply(), files, name);
ok(['js/a.js', 'style.css', 'i.png'].every((f) => String(get(f).body) === 'old'), 'files replaced after the start are still served as they were');
ok(get('js/new.js').status === 404 && ['', 'js', '../page.html', 'js/../../page.html', '/etc/passwd', 'constructor'].every((f) => get(f).status === 404), 'only files that were there at the start are served');
ok(get('js/a.js').headers['content-type'] === 'application/javascript; charset=utf-8' && get('style.css').headers['content-type'] === 'text/css; charset=utf-8' && get('i.png').headers['content-type'] === 'image/png', 'content types');
ok(get('i.png', { 'if-none-match': get('i.png').headers.ETag }).status === 304, 'a picture has an ETag too');
fs.readFileSync = read;

// #457: versioned URLs and compression.
fs.writeFileSync(path.join(pub, 'big.js'), 'const x = 1;\n'.repeat(500)); fs.writeFileSync(path.join(pub, 'page.html'), '<script src="/static/js/a.js"></script><link href="/static/style.css"><script src="/static/vendor/marked.js"></script>');
const all = loadPublic(pub);
const html = String(sendCached({ headers: {} }, reply(), path.join(pub, 'page.html'), 'text/html').body);
const build = /\/static\/(v-[\w-]+)\/js\/a\.js/.exec(html)?.[1];
ok(!!build && html.includes(`/static/${build}/style.css`) && html.includes('"/static/vendor/marked.js"'), 'a page links its own files under the build, libraries as before');
const take = (name, headers = {}) => sendPublic({ headers }, reply(), all, name);
ok(/immutable/.test(take(`${build}/js/a.js`).headers['Cache-Control']) && take('v-old/js/a.js').headers['Cache-Control'] === 'no-cache' && take('js/a.js').headers['Cache-Control'] === 'no-cache', 'only the current build may be kept for good');
const br = take('big.js', { 'accept-encoding': 'gzip, br' });
const gz = take('big.js', { 'accept-encoding': 'gzip' });
ok(br.headers['Content-Encoding'] === 'br' && String(zlib.brotliDecompressSync(br.body)).startsWith('const x') && gz.headers['Content-Encoding'] === 'gzip' && !take('big.js').headers['Content-Encoding'], 'brotli, gzip or plain, as the browser accepts');
ok(br.headers.ETag !== take('big.js').headers.ETag && take('big.js', { 'accept-encoding': 'br', 'if-none-match': br.headers.ETag }).status === 304 && br.headers.Vary === 'Accept-Encoding', 'each encoding has its own ETag');

// server.js: only the TLS files are read with readFileSync; pages, manifest, sw.js and vendor files go through the cache.
const server = read(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'server.js'), 'utf8');
const lines = server.split('\n').filter((l) => /readFileSync\(/.test(l));
ok(lines.length === 1 && /privkey\.pem/.test(lines[0]), 'server.js reads no file per request', lines.map((l) => l.trim().slice(0, 60)).join(' | '));
ok(!/fastifyStatic|createReadStream|sendFile/.test(server) && /loadPublic\(path\.join\(HERE, 'public'\)\)/.test(server), 'server.js loads public/ at startup and has no route that reads it from disk');
ok((server.match(/sendCached\(/g) || []).length >= 6, 'pages, login, app, manifest, sw.js and vendor files use sendCached');
// #868: compressing a large file must not hold up the server: it goes out plain until the packed copy is ready.
const large = fs.mkdtempSync(path.join(os.tmpdir(), 'static-large-'));
const text = Array.from({ length: 60_000 }, (_, i) => `export const v${i} = '${crypto.randomBytes(8).toString('hex')}';`).join('\n');
fs.writeFileSync(path.join(large, 'huge.js'), text);
const big = loadPublic(large);
const ask = (accept) => { const headers = {}; const out = { type() { return out; }, header(k, v) { headers[k] = v; return out; }, code() { return out; }, send(body) { out.body = body; return out; } }; sendPublic({ headers: { 'accept-encoding': accept } }, out, big, 'huge.js'); return { headers, body: out.body }; };
for (const accept of ['br', 'gzip']) {
  const t0 = performance.now();
  const first = ask(accept);
  const took = performance.now() - t0;
  ok(!first.headers['Content-Encoding'] && String(first.body) === text && took < 100, `${accept}: the first request of a large file is answered plain at once`, `${took.toFixed(0)} ms ${first.headers['Content-Encoding']}`);
  let ticks = 0;
  const timer = setInterval(() => { ticks++; }, 5);
  await packed();
  clearInterval(timer);
  const then = ask(accept);
  ok(then.headers['Content-Encoding'] === accept && String(accept === 'br' ? zlib.brotliDecompressSync(then.body) : zlib.gunzipSync(then.body)) === text, `${accept}: then the packed copy`, `${ticks} ticks`);
}
fs.rmSync(large, { recursive: true, force: true });

fs.rmSync(dir, { recursive: true, force: true });
done();
