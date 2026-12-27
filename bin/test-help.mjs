#!/usr/bin/env node
// The Help (lib/help.js): nothing without a login, everything for role user, only names from the index (404 for the rest,
// also for ../), no mixed content while a delivery is waiting for its restart, and the search (public/js/help-search.js).
// Usage: node bin/test-help.mjs
import './fixtures/env.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { counter, makeUser, tempData } from './fixtures/harness.mjs';
import { as, routeApp } from './fixtures/route-app.mjs';
import { rankSections, snippetParts } from '../public/js/help-search.js';

const { ok, done } = counter();
const tmp = tempData('help');
process.env.STEWARD_PERMISSION = path.join(tmp, 'perm.sock');
const { routes, loadHelp } = await import('../lib/help.js');
const { db } = await import('../lib/db.js');
const ROOT = path.dirname(path.dirname(new URL(import.meta.url).pathname)), MANUAL = path.join(ROOT, 'docs', 'manual');
const app = await routeApp(routes);
const boss = makeUser(db, 'boss', 'admin'), ann = makeUser(db, 'ann', 'user'), nobody = { cookie: '' };
const sha = (data) => crypto.createHash('sha256').update(data).digest('hex');
const get = (who, url, a = app) => as(a, who, 'GET', url);

const index = JSON.parse(fs.readFileSync(path.join(MANUAL, 'help', 'index.json'), 'utf8'));
const [name, image] = Object.entries(index.images).find(([n]) => n.endsWith('.webp'));
const imageUrl = `/help/img/${image.sha.slice(0, 16)}/${name}`;
const PAGES = ['/help', '/help/', ...index.chapters.map((c) => `/help/${c.slug}`)];
const FILES = ['/help/search.json', '/help/steward-manual.pdf', imageUrl];

// ---------- who ----------
for (const url of PAGES) {
  const r = await get(nobody, url);
  if (r.statusCode !== 302 || r.headers.location !== `/login?back=${encodeURIComponent(url.replace(/\/$/, ''))}` || r.body) ok(false, `without a login ${url} → the login page`, `${r.statusCode} ${r.headers.location}`);
}
ok(true, `without a login the ${PAGES.length} pages lead to the login page`);
for (const url of [...FILES, '/help/img/x']) {
  for (const method of ['GET', 'HEAD']) {
    const r = await as(app, nobody, method, url);
    ok(r.statusCode === 401 && r.body.length < 100, `without a login ${method} ${url.slice(0, 40)} → nothing`, String(r.statusCode));
  }
}
ok((await get(nobody, '/help/%22%3E%3Cscript%3E')).headers.location === '/login?back=%2Fhelp', 'a strange chapter name does not come back in the login address');
for (const [who, role] of [[ann, 'user'], [boss, 'admin']]) {
  const pages = await Promise.all(PAGES.map((url) => get(who, url)));
  ok(pages.every((r) => r.statusCode === 200 && r.headers['content-type'] === 'text/html; charset=utf-8'), `role ${role} reads every chapter`, pages.map((r) => r.statusCode).join());
  const [search, pdf, picture] = await Promise.all(FILES.map((url) => get(who, url)));
  ok(search.statusCode === 200 && search.json().sections.length > 300, `role ${role}: the search index`, String(search.statusCode));
  ok(pdf.statusCode === 200 && pdf.rawPayload.subarray(0, 5).toString() === '%PDF-' && /attachment; filename="steward-manual\.pdf"/.test(pdf.headers['content-disposition']), `role ${role}: the PDF as a download`, String(pdf.statusCode));
  ok(picture.statusCode === 200 && picture.headers['content-type'] === 'image/webp' && sha(picture.rawPayload) === image.sha && /private.*immutable/.test(picture.headers['cache-control']), `role ${role}: an image`, String(picture.statusCode));
}
// ---------- what ----------
const ODD = ['/help/unknown', '/help/06-permissions-and-safety.html', '/help/index.json', '/help/..%2f..%2f..%2fserver.js', '/help/%2e%2e', '/help/__proto__', '/help/constructor', '/help/img/', '/help/img/constructor',
  `/help/img/${name}`, `/help/img/0000000000000000/${name}`, `${imageUrl}/..`, `/help/img/${image.sha.slice(0, 16)}/../${name}`, `/help/img/${image.sha.slice(0, 16)}/..%2f..%2fmanual.json`, '/help/img/..%2f..%2f..%2fpackage.json', '/help/img/%2fetc%2fpasswd', '/help/search.json/x'];
for (const url of ODD) { const r = await get(boss, url); ok(r.statusCode === 404 && r.body.length < 200, `${url} → 404`, `${r.statusCode} ${r.body.slice(0, 60)}`); }
const chapter = (await get(ann, '/help/permissions-and-safety')).body;
ok(/<title>Permissions and safety · Help · Steward<\/title>/.test(chapter) && /aria-current="page"[^>]*><span class="num">6</.test(chapter) && /rel="prev" href="\/help\/reading-answers-and-results"/.test(chapter) && /rel="next" href="\/help\/work-plans"/.test(chapter), 'a chapter has its title, its place in the contents and its neighbours');
ok(!/<!--help:/.test(chapter) && !/ style=| on\w+=|<script>/.test(chapter), 'everything is filled in; no inline style or script');
const etag = (await get(ann, '/help')).headers.etag;
ok(!!etag && (await app.inject({ url: '/help', headers: { cookie: ann.cookie, 'if-none-match': etag }, remoteAddress: '127.0.0.1' })).statusCode === 304, 'an unchanged page is a 304');

// ---------- a delivery that waits for its restart ----------
const copy = path.join(tmp, 'manual');
fs.cpSync(path.join(MANUAL, 'help'), path.join(copy, 'help'), { recursive: true });
fs.mkdirSync(path.dirname(path.join(copy, 'img', name)), { recursive: true });
fs.copyFileSync(path.join(MANUAL, 'img', name), path.join(copy, 'img', name));
const PDF = Buffer.from('%PDF-1.7 small');
fs.writeFileSync(path.join(copy, 'steward-manual.pdf'), PDF); fs.writeFileSync(path.join(copy, 'pdf.json'), JSON.stringify({ sha: sha(PDF), bytes: PDF.length }));
const waiting = await routeApp((a) => routes(a, { load: () => loadHelp(copy) }));
const old = (await get(ann, '/help/introduction', waiting)).body;
ok((await get(ann, imageUrl, waiting)).statusCode === 200 && (await get(ann, '/help/steward-manual.pdf', waiting)).body === String(PDF), 'before the delivery the image and the PDF are there');
const same = fs.readFileSync(path.join(copy, 'img', name)); same[same.length - 1] ^= 1; // the same size, other content
fs.writeFileSync(path.join(copy, 'img', name), same); fs.writeFileSync(path.join(copy, 'steward-manual.pdf'), '%PDF-1.7 other');
for (const f of fs.readdirSync(path.join(copy, 'help'))) fs.writeFileSync(path.join(copy, 'help', f), '{}');
ok((await get(ann, '/help/introduction', waiting)).body === old && (await get(ann, '/help/search.json', waiting)).json().sections.length > 300, 'pages and search index stay those of the running version');
for (const url of [imageUrl, '/help/steward-manual.pdf']) { const r = await get(ann, url, waiting); ok(r.statusCode === 503 && r.headers['cache-control'] === 'no-store' && !r.headers.etag && /restart/.test(r.body), `${url.slice(0, 30)}: a file of the next version is not shown`, `${r.statusCode} ${r.body.slice(0, 40)}`); }
fs.rmSync(path.join(copy, 'img'), { recursive: true });
ok((await get(ann, imageUrl, waiting)).statusCode === 503, 'nor a file that is gone');
const without = await routeApp((a) => routes(a, { load: () => loadHelp(path.join(tmp, 'none')) }));
ok((await get(ann, '/help', without)).statusCode === 404 && (await get(ann, '/help/steward-manual.pdf', without)).statusCode === 404, 'without a built manual Steward still starts and the Help is a 404');
ok(/^helpRoutes\(app\);/m.test(fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8')) && !fs.existsSync(path.join(ROOT, 'public', 'manual')), 'server.js has the routes; the manual is not in public/, which asks for no login');

// ---------- search ----------
const data = JSON.parse(fs.readFileSync(path.join(MANUAL, 'help', 'search.json'), 'utf8'));
const first = (query) => { const h = rankSections(data, query).hits[0]; return h && `${h.chapter.slug}#${h.id}`; };
ok(first('Permission levels') === 'permissions-and-safety#permission-levels' && first('  permission   LEVELS ') === first('permission levels'), 'a heading is found by its name', first('Permission levels'));
ok(rankSections(data, 'passkey').hits.length > 3 && rankSections(data, 'zzzqqq').hits.length === 0 && rankSections(data, ' ').hits.length === 0, 'a word in the text, and nothing for nonsense');
ok(rankSections(data, 'passkey fingerprint').hits.every((h) => /passkey/i.test(h.title + h.above + h.text) && /fingerprint/i.test(h.title + h.above + h.text)), 'every word must be there');
const parts = snippetParts(`${'word '.repeat(40)}the Passkey is <b>here</b> ${'end '.repeat(60)}`, ['passkey']);
ok(parts.some((p) => p.hit && p.text === 'Passkey') && parts[0].text === '… ' && parts.at(-1).text === ' …' && parts.map((p) => p.text).join('').length < 170, 'a snippet around the word', JSON.stringify(parts).slice(0, 120));
fs.rmSync(tmp, { recursive: true, force: true });
done();
