// Static files (pages, manifest, service worker, everything in public/, browser libraries) kept in memory with an ETag, so
// a request never reads from disk. If-None-Match → 304 without a body. server.js reads them all at startup
// (loadPublic): a delivery replaces the files on disk up to an hour before the restart, and until then the pages must
// keep getting the scripts that belong to the running server. Hence no @fastify/static, which reads per request; that
// package can go from package.json with the next change of the lock file.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';

// #457: the pages link their scripts and style sheets under /static/v-<build>/, where <build> names the content of
// public/. Those URLs may be kept for good; relative imports follow by themselves, so a next load asks nothing.
let build = '';
const VERSIONED = /^(v-[\w-]+)\//;
const PAGE_LINKS = /(src|href)="\/static\/((?:js\/)?[\w.-]+\.(?:js|css))"/g;
const IMMUTABLE = 'public, max-age=31536000, immutable';
const COMPRESS_FROM_BYTES = 1024;
const BROTLI = { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9 } };
// From this size on compressing takes long enough to be felt (mermaid: 0.4 s): off the main loop (#868).
const BACKGROUND_FROM_BYTES = 512 * 1024;
const PACK = { br: promisify(zlib.brotliCompress), gzip: promisify(zlib.gzip) };
const packing = new Set();
// Compresses in the background, once per file and encoding. → resolves when e[encoding] is there.
function pack(e, encoding) {
  e.packing ||= {};
  e.packing[encoding] ||= PACK[encoding](e.body, encoding === 'br' ? BROTLI : {})
    .then((out) => { e[encoding] = out; }, () => { delete e.packing[encoding]; }); // failed: served plain, tried again later
  packing.add(e.packing[encoding]);
  return e.packing[encoding];
}
// For tests: resolves when nothing is being compressed any more.
export const packed = () => Promise.all([...packing]);

// Server modules the browser imports as they are (no imports of their own), so both sides share one vocabulary.
export const HASH_IN_URL = 16; // characters of the hash of an image in its address in Help (bin/build-manual.mjs writes them)
export const SHARED_WITH_BROWSER = { '/static/shared/label-words.js': 'lib/target/label-words.js', '/static/shared/shown-text.js': 'lib/shown-text.js' };

const cache = new Map();
const etagOf = (body) => `"${crypto.createHash('sha256').update(body).digest('base64url').slice(0, 27)}"`;
export function cached(file) {
  let e = cache.get(file);
  if (!e) {
    const body = fs.readFileSync(file);
    e = { body, etag: etagOf(body) };
    cache.set(file, e);
  }
  return e;
}
// Puts text that is made at startup (lib/help.js) in the cache under a key of its own, to be sent like a file.
export function keep(key, text) {
  const body = Buffer.from(text);
  cache.set(key, { body, etag: etagOf(body) });
}
const TEXT_TYPE = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html', '.webmanifest': 'application/manifest+json' };
const BINARY_TYPE = { '.png': 'image/png' };
// Reads every file below root now. → Map: path below root (with /) → file
export function loadPublic(root) {
  const files = new Map();
  for (const e of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!e.isFile()) continue;
    const file = path.join(e.parentPath, e.name);
    const c = cached(file);
    if (TEXT_TYPE[path.extname(file)] && c.body.length >= BACKGROUND_FROM_BYTES) pack(c, 'br'); // ready before the first request
    files.set(path.relative(root, file).split(path.sep).join('/'), file);
  }
  const all = crypto.createHash('sha256');
  for (const name of [...files.keys()].sort()) all.update(`${name}:${cached(files.get(name)).etag};`);
  build = `v-${all.digest('base64url').slice(0, 12)}`;
  return files;
}
// Serves one of those files; name = the decoded rest of the URL, only looked up in the map. Under the current build it
// may be kept for good; a page from before a restart asks an older build and gets today's file, to be checked each time.
export function sendPublic(req, reply, files, name) {
  const asked = VERSIONED.exec(name);
  const file = files.get(asked ? name.slice(asked[0].length) : name);
  if (!file) return reply.code(404).send('Not found.');
  const ext = path.extname(file);
  const keep = asked && asked[1] === build ? IMMUTABLE : 'no-cache';
  if (TEXT_TYPE[ext]) return send(req, reply, cached(file), `${TEXT_TYPE[ext]}; charset=utf-8`, keep, true);
  return send(req, reply, cached(file), BINARY_TYPE[ext] || 'application/octet-stream', keep);
}
// Compressed once, on the first request that accepts it; a large file meanwhile goes out as it is. → { body, etag, encoding }
function encoded(e, accept) {
  const encoding = /\bbr\b/.test(accept) ? 'br' : /\bgzip\b/.test(accept) ? 'gzip' : '';
  if (!encoding || e.body.length < COMPRESS_FROM_BYTES) return { body: e.body, etag: e.etag, encoding: '' };
  if (!e[encoding] && e.body.length >= BACKGROUND_FROM_BYTES) {
    pack(e, encoding);
    return { body: e.body, etag: e.etag, encoding: '' };
  }
  e[encoding] ||= encoding === 'br' ? zlib.brotliCompressSync(e.body, BROTLI) : zlib.gzipSync(e.body);
  return { body: e[encoding], etag: `${e.etag.slice(0, -1)}-${encoding}"`, encoding };
}
function send(req, reply, e, contentType, cacheControl, text = false) {
  const out = text ? encoded(e, String(req.headers['accept-encoding'] || '')) : { body: e.body, etag: e.etag, encoding: '' };
  reply.type(contentType).header('ETag', out.etag).header('Cache-Control', cacheControl);
  if (text) reply.header('Vary', 'Accept-Encoding');
  if (req.headers['if-none-match'] === out.etag) return reply.code(304).send();
  if (out.encoding) reply.header('Content-Encoding', out.encoding);
  return reply.send(out.body);
}
// The language of the site goes along as <html lang>: a browser that has not stored one yet starts in it (#881). The
// server says where to read it; a setting, so it can change while the server runs.
let siteLanguage = () => 'nl';
export const setPageLanguage = (read) => { siteLanguage = read; };
// A page with that language, and its own scripts and style sheets under the current build.
function page(file) {
  const e = cached(file), lang = siteLanguage() === 'en' ? 'en' : 'nl';
  if (e.pageBuild !== build) Object.assign(e, { pageBuild: build, pages: {} });
  if (!e.pages[lang]) {
    let text = e.body.toString('utf8').replace('<html lang="nl">', `<html lang="${lang}">`);
    if (build) text = text.replace(PAGE_LINKS, `$1="/static/${build}/$2"`);
    const body = Buffer.from(text);
    e.pages[lang] = { body, etag: etagOf(body) };
  }
  return e.pages[lang];
}
// type = a text type without a charset: all files served this way are UTF-8 and the header says so.
export function sendCached(req, reply, file, type, cacheControl = 'no-cache') {
  return send(req, reply, type === 'text/html' ? page(file) : cached(file), `${type}; charset=utf-8`, cacheControl, true);
}
