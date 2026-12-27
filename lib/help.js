// The built-in Help (/help, /help/<chapter>): the manual of docs/manual, for every signed-in user and for nobody else.
// bin/build-manual.mjs makes docs/manual/help/ from the chapters. Text and search index are read at startup; images and the
// PDF stay on disk and are served only while their content is what the index named at the start, because a delivery
// replaces the files up to an hour before the restart. A name from the URL is only ever looked up in the list of the index.
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { logger } from './log.js';
import { full, session } from './auth.js';
import { pageHandler, signedIn } from './roles.js';
import { keep, sendCached } from './static-cache.js';
import { escapeHtml } from './text.js';

const APP = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const log = logger('help');
const HASH_IN_URL = 16; // as in bin/build-manual.mjs
const PRIVATE = 'private, no-cache';
const PRIVATE_FOR_GOOD = 'private, max-age=31536000, immutable'; // the address holds the hash of the content
const OVERVIEW = '';
const PDF_NAME = 'steward-manual.pdf';
const NOT_FOUND = 'Not found.';
const REPLACED = 'This file belongs to a newer version of Steward and is shown after its restart.';

const plainTitle = (html) => html.replace(/<[^>]+>/g, '');
const chapterUrl = (c) => `/help/${c.slug}`;

// ---------- the pages ----------
const sectionList = (c, base) => `<ul>${c.sections.map((s) => `<li><a href="${base}#${s.id}"><span class="num">${s.num}</span> ${s.title}</a></li>`).join('')}</ul>`;
// The contents next to a chapter: every chapter, and the sections of the one that is open.
function contents(chapters, current) {
  const items = chapters.map((c) => {
    const part = c.part ? `<li class="help-part">${escapeHtml(c.part)}</li>` : '';
    const here = c === current;
    return `${part}<li><a href="${chapterUrl(c)}"${here ? ' aria-current="page"' : ''}><span class="num">${c.n}</span> ${c.title}</a>${here ? sectionList(c, '') : ''}</li>`;
  });
  return `<ol>${items.join('')}</ol>`;
}
function overview({ title, subtitle, version, date, chapters }) {
  const list = chapters.map((c) => `${c.part ? `<h2>${escapeHtml(c.part)}</h2>` : ''}<h3><a href="${chapterUrl(c)}"><span class="num">${c.n}</span> ${c.title}</a></h3>${sectionList(c, chapterUrl(c))}`).join('');
  return `<h1>${escapeHtml(title)}</h1><p class="sub">${escapeHtml(subtitle)} · For Steward ${escapeHtml(version)} · ${escapeHtml(date)}</p><div class="help-overview">${list}</div>`;
}
function around(chapters, current) {
  const at = chapters.indexOf(current), previous = chapters[at - 1], next = current ? chapters[at + 1] : chapters[0];
  const link = (c, rel, label) => (c ? `<a rel="${rel}" href="${chapterUrl(c)}"><span class="explanation" data-t>${label}</span><span lang="en">${c.n}. ${c.title}</span></a>` : '');
  return link(previous, 'prev', 'Previous chapter') + link(next, 'next', 'Next chapter');
}
// Fills public/help.html; a function as replacement, so a $ in the text stays a $.
function compose(template, parts) {
  return template.replace(/<!--help:(\w+)-->/g, (_, name) => parts[name] ?? '').replace('<title>Help · Steward</title>', () => `<title>${parts.title}</title>`);
}

// Reads the built Help below dir. → { pages: slug → cache key, search: cache key, images: 'hash/name' → file, pdf: file | null }
export function loadHelp(dir = path.join(APP, 'docs', 'manual'), template = path.join(APP, 'public', 'help.html')) {
  const read = (name) => fs.readFileSync(path.join(dir, 'help', name), 'utf8');
  const index = JSON.parse(read('index.json')), { chapters } = index, html = fs.readFileSync(template, 'utf8');
  const pages = new Map();
  const add = (slug, chapter, title, body) => {
    const key = path.join(dir, 'help', `page:${slug}`);
    keep(key, compose(html, { title, contents: contents(chapters, chapter), body, around: around(chapters, chapter) }));
    pages.set(slug, key);
  };
  add(OVERVIEW, null, 'Help · Steward', overview(index));
  for (const c of chapters) add(c.slug, c, `${plainTitle(c.title)} · Help · Steward`, `<p class="help-chapter">Chapter ${c.n}</p><h1>${c.title}</h1>\n${read(c.file)}`);
  const search = path.join(dir, 'help', 'search.json');
  keep(search, read('search.json'));
  const images = new Map(Object.entries(index.images).map(([name, i]) => [`${i.sha.slice(0, HASH_IN_URL)}/${name}`, { ...i, file: path.join(dir, 'img', name) }]));
  let pdf = null;
  try { pdf = { ...JSON.parse(fs.readFileSync(path.join(dir, 'pdf.json'), 'utf8')), type: 'application/pdf', file: path.join(dir, PDF_NAME) }; } catch (err) { log.warn('no manual PDF', { err }); }
  return { pages, search, images, pdf };
}

// ---------- files from disk ----------
// → a stream of the file if its content is still the one of the index, otherwise null. Checked and read through one open
// file, so a replacement in between changes nothing.
async function openUnchanged({ file, sha, bytes }) {
  const handle = await fsp.open(file).catch(() => null); // gone: the next version has no such file
  if (!handle) return null;
  try {
    const hash = crypto.createHash('sha256');
    if ((await handle.stat()).size === bytes) {
      for await (const chunk of handle.createReadStream({ start: 0, autoClose: false })) hash.update(chunk);
      if (hash.digest('hex') === sha) return handle.createReadStream({ start: 0 }); // closes the file at its end
    }
  } catch (err) { log.warn('manual file not readable', { file, err }); }
  await handle.close();
  return null;
}
async function sendFile(req, reply, entry, cacheControl) {
  if (!entry) return reply.code(404).send(NOT_FOUND);
  const etag = `"${entry.sha.slice(0, 27)}"`;
  reply.header('ETag', etag).header('Cache-Control', cacheControl);
  if (req.headers['if-none-match'] === etag) return reply.code(304).send();
  const stream = await openUnchanged(entry);
  if (!stream) return reply.removeHeader('ETag').header('Cache-Control', 'no-store').code(503).send(REPLACED);
  return reply.type(entry.type).header('Content-Length', entry.bytes).send(stream);
}

export function routes(app, { load = loadHelp } = {}) {
  let help = { pages: new Map(), search: '', images: new Map(), pdf: null };
  try { help = load(); } catch (err) { log.error('the Help cannot be shown', { err }); } // Steward itself must start
  const page = (slugOf) => pageHandler('help', {
    session, full,
    loginUrl: (req) => `/login?back=${encodeURIComponent(/^[a-z0-9-]*$/.test(slugOf(req)) ? `/help/${slugOf(req)}`.replace(/\/$/, '') : '/help')}`,
    send: (req, reply) => {
      const key = help.pages.get(slugOf(req));
      return key ? sendCached(req, reply, key, 'text/html', PRIVATE) : reply.code(404).send(NOT_FOUND);
    },
  });
  const file = (send) => signedIn({ session, full, send });
  app.get('/help', page(() => OVERVIEW));
  app.get('/help/:chapter', page((req) => req.params.chapter));
  app.get('/help/search.json', file((req, reply) => (help.search ? sendCached(req, reply, help.search, 'application/json', PRIVATE) : reply.code(404).send(NOT_FOUND))));
  app.get('/help/img/*', file((req, reply) => sendFile(req, reply, help.images.get(req.params['*']), PRIVATE_FOR_GOOD)));
  app.get(`/help/${PDF_NAME}`, file((req, reply) => sendFile(req, reply.header('Content-Disposition', `attachment; filename="${PDF_NAME}"`), help.pdf, PRIVATE)));
}
