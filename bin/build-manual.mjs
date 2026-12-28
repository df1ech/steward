#!/usr/bin/env node
// Builds the manual from docs/manual: the Help pages that lib/help.js serves, and the printed manual (PDF).
// Source: docs/manual/manual.json (title, version, licence, parts), chapters/NN-name.md and img/. Result: docs/manual/help/ and
// docs/manual/steward-manual.pdf, both in the repository, so an installation needs no build step.
// Usage: node bin/build-manual.mjs [--check] [--pdf] [--print FILE] [--import FOLDER] [--dir FOLDER]
//   (nothing)        write docs/manual/help/; exit 1 on a broken link, a missing or unused image or forbidden HTML
//   --check          write nothing; also exit 1 when help/ or the PDF does not belong to the source
//   --pdf            also make the PDF, only when its content changed (every version stays in the git history);
//                    needs weasyprint, python3-pil, python3-fonttools and the DejaVu and Noto Color Emoji fonts
//   --print FILE     write the HTML the PDF is made from
//   --import FOLDER  first replace chapters/ and img/ by those of FOLDER; screenshots become lossless WebP with 256
//                    colours (needs python3-pil)
//   --dir FOLDER     another folder than docs/manual
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Marked } from 'marked';
import { escapeHtml } from '../lib/text.js';
import { HASH_IN_URL } from '../lib/static-cache.js';

const APP = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const MANUAL = path.join(APP, 'docs', 'manual');
const CHAPTER_FILE = /^(\d\d)-([a-z0-9-]+)\.md$/;
const CHAPTER_LINK = /^(\d\d)(?:-[a-z0-9-]+\.md)?(?:#(.+))?$/;
const BOXES = { Tip: 'tip', Note: 'note', Warning: 'warning', 'Administrators only': 'admin' };
const BOX_START = /^<p><strong>(Tip|Note|Warning|Administrators only):?<\/strong>:?\s*/;
const PHONE_HEADING = 'on-the-phone';
const PHONE_TEXT_MAX = 1400; // a longer phone section does not fit next to its image on a page
const SMALL_IMAGE_PX = 1000; // a crop narrower than this is not blown up to the full width
const RAW_HTML = /^<\/?(kbd|br|sup|sub)>$/;
const KEY_CELL = /^<code>[^<]{1,30}<\/code>$/; // a setting or file name in the first column stays on one line
const NOWRAP = /<span style="white-space:nowrap">([^<]*)<\/span>/g; // how the manuscript asks for that
const IMAGE_TYPES = { '.webp': 'image/webp', '.png': 'image/png', '.svg': 'image/svg+xml' };

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const ENTITIES = { '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&amp;': '&' };
const plainText = (html) => html.replace(/<[^>]+>/g, '').replace(/&(?:lt|gt|quot|#39|amp);/g, (e) => ENTITIES[e]);
const slugOf = (html) => plainText(html).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// Two characters that few fonts have, drawn.
const SYMBOLS = {
  '⧉': '<path d="M5 5V2h9v9h-3M2 5h9v9H2z"/>', '⛶': '<path d="M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4"/>',
  '⤡': '<path d="M3 3l10 10M3 8V3h5M13 8v5H8"/>', '⤢': '<path d="M13 3L3 13M8 3h5v5M3 8v5h5"/>',
};
const drawSymbols = (html) => html.replace(/[⧉⛶⤡⤢]/gu, (c) => `<svg class="sym" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" role="img" aria-label="${c}">${SYMBOLS[c]}</svg>`);

// ---------- images ----------
// → { width, height } of a lossless WebP, PNG or SVG file; null for anything else.
export function imageSize(name, data) {
  if (name.endsWith('.webp') && data.toString('latin1', 12, 16) === 'VP8L') {
    const bits = data.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  if (name.endsWith('.png')) return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
  const svg = name.endsWith('.svg') && /<svg[^>]* width="(\d+)" height="(\d+)"/.exec(data.toString('utf8'));
  return svg ? { width: Number(svg[1]), height: Number(svg[2]) } : null;
}
// Every image below img/ → Map: 'folder/name.webp' → { sha, bytes, type, width, height }
function readImages(dir, problems) {
  const root = path.join(dir, 'img'), images = new Map();
  for (const e of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!e.isFile()) continue;
    const file = path.join(e.parentPath, e.name), name = path.relative(root, file).split(path.sep).join('/');
    const data = fs.readFileSync(file), size = imageSize(name, data);
    if (!size) { problems.push(`img/${name}: not a lossless WebP, PNG or SVG with a size`); continue; }
    images.set(name, { sha: sha256(data), bytes: data.length, type: IMAGE_TYPES[path.extname(name)], ...size });
  }
  return new Map([...images].sort(([a], [b]) => (a < b ? -1 : 1)));
}

// ---------- chapters ----------
// Where the addresses in the text point to: the Help has a page per chapter, the printed manual is one document.
const HELP_TARGET = {
  id: (_nn, slug) => slug,
  chapter: (c) => `/help/${c.slug}`,
  section: (c, slug, from) => (c === from ? `#${slug}` : `/help/${c.slug}#${slug}`),
  image: (name, image) => `/help/img/${image.sha.slice(0, HASH_IN_URL)}/${name}`,
  picture: (src, tag) => `<a class="zoom" href="${src}">${tag}</a>`,
};
const PRINT_TARGET = {
  id: (nn, slug) => `${nn}-${slug}`,
  chapter: (c) => `#ch-${c.nn}`,
  section: (c, slug) => `#${c.nn}-${slug}`,
  image: (name, image) => `img:${image.sha.slice(0, HASH_IN_URL)}/${name}`,
  picture: (_src, tag) => tag,
};

function figure(ctx, href, caption) {
  const name = href.replace(/^(\.\.\/)?img\//, ''), image = ctx.images.get(name);
  ctx.figures++;
  if (!image) { ctx.problem(`no image ${href}`); return ''; }
  ctx.used.add(name);
  const kind = /phone/.test(path.basename(name)) ? 'phone' : image.width < SMALL_IMAGE_PX ? 'desk small' : 'desk';
  const src = ctx.target.image(name, image), n = `${ctx.chapter.n}-${ctx.figures}`;
  const tag = `<img src="${src}" alt="${escapeHtml(plainText(caption))}" width="${image.width}" height="${image.height}" loading="lazy">`;
  return `<figure class="${kind}" id="${ctx.target.id(ctx.chapter.nn, `figure-${n}`)}">${ctx.target.picture(src, tag)}<figcaption><b>Figure ${n.replace('-', '.')}</b> ${caption}</figcaption></figure>`;
}
// The anchor of a heading: its text; a text that occurs more than once in the chapter gets the text of its section in
// front, so an anchor does not change when a section is added before it.
function anchorOf(ctx, html, depth) {
  let slug = slugOf(html);
  if (depth === 2) ctx.section = slug;
  else if (slug === PHONE_HEADING || ctx.repeated.has(slug)) slug = `${ctx.section}-${slug}`;
  if (ctx.chapter.anchors.has(slug)) ctx.problem(`heading "${plainText(html)}" gives the anchor #${slug} twice`);
  ctx.chapter.anchors.add(slug);
  return slug;
}
function heading(ctx, html, depth) {
  if (depth === 1) { ctx.chapter.title = html; return ''; }
  const slug = anchorOf(ctx, html, depth), id = ctx.target.id(ctx.chapter.nn, slug), { sections } = ctx.chapter;
  if (depth === 2) {
    const num = `${ctx.chapter.n}.${sections.filter((s) => s.depth === 2).length + 1}`;
    sections.push({ slug, title: html, depth, num });
    return `<h2 id="${id}"><span class="num">${num}</span> ${html}</h2>\n`;
  }
  if (depth === 3) sections.push({ slug, title: html, depth, num: '' });
  return `<h${depth} id="${id}"${slug.endsWith(PHONE_HEADING) ? ' class="phone-head"' : ''}>${html}</h${depth}>\n`;
}
function link(ctx, href, html) {
  const m = CHAPTER_LINK.exec(href), slug = m ? m[2] : href.startsWith('#') && href.slice(1);
  if (m || slug) {
    const chapter = m ? ctx.chapters.find((c) => c.nn === m[1]) : ctx.chapter;
    if (!chapter) { ctx.problem(`link to unknown chapter ${href}`); return html; }
    if (slug) ctx.links.push({ from: ctx.chapter, chapter, slug });
    return `<a class="ref" href="${slug ? ctx.target.section(chapter, slug, ctx.chapter) : ctx.target.chapter(chapter)}">${html}</a>`;
  }
  if (!/^https?:\/\//.test(href)) ctx.problem(`link that is neither a chapter nor http(s): ${href}`);
  return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${html}</a>`;
}
const onlyImages = (tokens) => tokens.some((t) => t.type === 'image') && tokens.every((t) => t.type === 'image' || t.type === 'br' || (t.type === 'text' && !t.text.trim()));

// The renderer of one chapter for one target; ctx holds the numbering and collects anchors, links and problems.
function rendererOf(ctx) {
  return {
    heading({ tokens, depth }) { return heading(ctx, this.parser.parseInline(tokens), depth); },
    paragraph({ tokens }) {
      if (!onlyImages(tokens)) return `<p>${this.parser.parseInline(tokens)}</p>\n`;
      const figures = tokens.filter((t) => t.type === 'image').map((t) => figure(ctx, t.href, this.parser.parseInline(t.tokens)));
      return figures.length > 1 ? `<div class="images n${figures.length}">${figures.join('')}</div>\n` : `${figures[0]}\n`;
    },
    image({ href }) { ctx.problem(`image ${href} is not on a line of its own`); return ''; },
    blockquote({ tokens }) {
      const body = this.parser.parse(tokens), m = BOX_START.exec(body);
      return m ? `<aside class="box ${BOXES[m[1]]}"><p class="box-title">${m[1]}</p><p>${body.slice(m[0].length)}</aside>\n` : `<blockquote>${body}</blockquote>\n`;
    },
    link({ href, tokens }) { return link(ctx, href, this.parser.parseInline(tokens)); },
    code({ text, lang }) {
      if (lang === 'mermaid') ctx.problem('mermaid block');
      return `<pre><code class="lang-${escapeHtml(lang || 'text')}">${escapeHtml(text)}</code></pre>\n`;
    },
    table(token) {
      const cell = (c, i, tag) => {
        const html = this.parser.parseInline(c.tokens);
        return `<${tag}${i === 0 && KEY_CELL.test(html) ? ' class="key"' : ''}>${html}</${tag}>`;
      };
      const row = (cells, tag) => `<tr>${cells.map((c, i) => cell(c, i, tag)).join('')}</tr>`;
      return `<div class="table c${token.header.length}"><table><thead>${row(token.header, 'th')}</thead><tbody>${token.rows.map((r) => row(r, 'td')).join('')}</tbody></table></div>\n`;
    },
    html({ text }) { // the pages may hold no styles and scripts of their own (Content-Security-Policy), so no free HTML
      if (!RAW_HTML.test(text.trim())) ctx.problem(`HTML in the text: ${text.trim().slice(0, 60)}`);
      return text;
    },
  };
}
// A phone section with exactly one phone image: the image goes next to the text.
const besideText = (html) => html.replace(/<h3 id="[^"]*" class="phone-head">.*?(?=<h[23] |$)/gs, (section) => {
  const figures = section.match(/<figure .*?<\/figure>/gs) || [];
  if (figures.length !== 1 || !figures[0].startsWith('<figure class="phone"') || /class="table c[4-9]/.test(section)) return section;
  const text = section.replace(figures[0], '');
  return plainText(text).length > PHONE_TEXT_MAX ? section : `<div class="phone-sec"><div class="phone-text">${text}</div>${figures[0]}</div>\n`;
});
// Headings below a section that occur more than once in the chapter.
function repeatedHeadings(markdown) {
  const seen = new Set(), repeated = new Set();
  for (const t of new Marked({ gfm: true }).lexer(markdown)) {
    if (t.type !== 'heading') continue;
    const slug = slugOf(escapeHtml(t.text));
    if (seen.has(slug)) repeated.add(slug);
    seen.add(slug);
  }
  return repeated;
}

// All chapters for one target → [{ nn, n, slug, title, html, sections, anchors }]
function renderChapters(source, target) {
  const chapters = source.files.map((f) => ({ nn: f.nn, n: Number(f.nn), slug: f.slug, title: '', html: '', sections: [], anchors: new Set() }));
  const links = [];
  chapters.forEach((chapter, i) => {
    const problem = (text) => source.problems.add(`${source.files[i].name}: ${text}`);
    const { markdown } = source.files[i];
    const ctx = { target, chapter, chapters, links, images: source.images, used: source.used, repeated: repeatedHeadings(markdown), section: '', figures: 0, problem };
    const md = new Marked({ gfm: true });
    md.use({ renderer: /** @type {any} */ (rendererOf(ctx)) });
    chapter.html = drawSymbols(besideText(/** @type {string} */ (md.parse(markdown))));
    if (!chapter.title) problem('no title');
  });
  for (const l of links) if (!l.chapter.anchors.has(l.slug)) source.problems.add(`${l.from.nn}-${l.from.slug}.md: link to unknown ${l.chapter.nn}#${l.slug}`);
  return chapters;
}

// ---------- the Help ----------
// The text of a chapter per heading, for the search: [chapter number in the list, anchor, title, title of the section above, text]
function searchEntries(chapter, index) {
  const entries = [];
  let above = '';
  for (const part of chapter.html.split(/(?=<h[23] id=")/)) {
    const m = /^<h([23]) id="([^"]+)"[^>]*>(?:<span class="num">[^<]*<\/span> )?(.*?)<\/h\1>/s.exec(part);
    const title = m ? plainText(m[3]) : plainText(chapter.title);
    if (m?.[1] === '2') above = '';
    const text = plainText((m ? part.slice(m[0].length) : part).replace(/<svg.*?<\/svg>/gs, ' ').replace(/<\/(p|li|td|th|h4|pre|figcaption|b)>/g, ' $&')).replace(/\s+/g, ' ').trim();
    entries.push([index, m ? m[2] : '', title, above, text]);
    if (m?.[1] === '2') above = title;
  }
  return entries;
}
const json = (value) => `${JSON.stringify(value, null, 1)}\n`;

// ---------- the printed manual ----------
function printHtml(source, chapters) {
  const { manual, dir } = source;
  const css = ['common', 'print'].map((f) => fs.readFileSync(path.join(dir, 'style', `${f}.css`), 'utf8')).join('');
  const logo = `data:image/png;base64,${fs.readFileSync(path.join(APP, 'public', 'icon', 'icon-512.png')).toString('base64')}`;
  const partName = (c) => manual.parts[c.nn];
  const partNumber = (c) => ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'][Object.keys(manual.parts).sort().indexOf(c.nn)];
  const entry = (cls, href, num, title) => `<a href="${href}"><span class="num">${num}</span><span class="tt">${title}</span></a>${cls}`;
  const toc = chapters.map((c) => `${partName(c) ? `<li class="part">Part ${partNumber(c)} · ${partName(c)}</li>` : ''}<li class="t1">${entry('', `#ch-${c.nn}`, c.n, c.title)}<ul>${c.sections.filter((s) => s.depth === 2)
    .map((s) => `<li class="t2">${entry('', `#${c.nn}-${s.slug}`, s.num, s.title)}</li>`).join('')}</ul></li>`).join('\n');
  const body = chapters.map((c) => `${partName(c) ? `<div class="part-page"><p>Part ${partNumber(c)}</p><h1 class="part-title">${partName(c)}</h1></div>` : ''}<section class="chapter"><header><p class="ch-num">Chapter ${c.n}</p><h1 id="ch-${c.nn}">${c.title}</h1></header>\n${c.html}</section>`).join('\n');
  const cover = `<section class="cover"><img src="${logo}" alt=""><h1>${manual.title}</h1><p class="sub">${manual.subtitle}</p><p class="ver">For Steward ${manual.version} · ${manual.date}</p><p class="licence">${manual.licence || ''}</p></section>`;
  return `<!doctype html><html lang="${manual.language}"><head><meta charset="utf-8"><title>${manual.title} – ${manual.subtitle}</title><meta name="author" content="Steward"><meta name="description" content="Manual for Steward ${manual.version}"><style>${css}</style></head><body>${cover}<nav class="toc"><h1>Contents</h1><ol>${toc}</ol></nav>${body}</body></html>`;
}

// ---------- everything ----------
function readSource(dir) {
  const problems = new Set();
  const list = [];
  const images = readImages(dir, list);
  for (const p of list) problems.add(p);
  const files = fs.readdirSync(path.join(dir, 'chapters')).sort().flatMap((name) => {
    const m = CHAPTER_FILE.exec(name);
    if (!m) { problems.add(`chapters/${name}: not a chapter name`); return []; }
    return [{ name, nn: m[1], slug: m[2], markdown: fs.readFileSync(path.join(dir, 'chapters', name), 'utf8') }];
  });
  return { dir, problems, images, files, used: new Set(), manual: JSON.parse(fs.readFileSync(path.join(dir, 'manual.json'), 'utf8')) };
}
// Reads the source and makes everything in memory. → { help: Map name → text, print, printSource, problems, counts };
// printSource names the content of the PDF: chapters, images, style, version and date.
export function buildManual(dir = MANUAL) {
  const source = readSource(dir);
  const chapters = renderChapters(source, HELP_TARGET);
  const print = printHtml(source, renderChapters(source, PRINT_TARGET));
  for (const name of source.images.keys()) if (!source.used.has(name)) source.problems.add(`img/${name}: not used`);
  const help = new Map(chapters.map((c) => [`${c.nn}-${c.slug}.html`, c.html]));
  help.set('index.json', json({
    title: source.manual.title, subtitle: source.manual.subtitle, version: source.manual.version, date: source.manual.date,
    chapters: chapters.map((c) => ({
      n: c.n, slug: c.slug, file: `${c.nn}-${c.slug}.html`, title: c.title, part: source.manual.parts[c.nn] || '',
      sections: c.sections.filter((s) => s.depth === 2).map((s) => ({ id: s.slug, num: s.num, title: s.title })),
    })),
    images: Object.fromEntries([...source.images].map(([name, i]) => [name, { sha: i.sha, bytes: i.bytes, type: i.type }])),
  }));
  help.set('search.json', `${JSON.stringify({ chapters: chapters.map((c) => ({ n: c.n, slug: c.slug, title: plainText(c.title) })), sections: chapters.flatMap(searchEntries) }).replaceAll('],[', '],\n[')}\n`);
  return { help, print, printSource: sha256(print), problems: [...source.problems], counts: { chapters: chapters.length, images: source.images.size } };
}

// What in help/ and the PDF does not belong to the source. pdf.json records which content the PDF was made from.
export function staleParts(built, dir = MANUAL) {
  const stale = [], helpDir = path.join(dir, 'help');
  const read = (file) => { try { return fs.readFileSync(file); } catch { return null; } }; // null = not there
  const present = fs.existsSync(helpDir) ? fs.readdirSync(helpDir) : [];
  for (const [name, text] of built.help) if (read(path.join(helpDir, name))?.toString('utf8') !== text) stale.push(`help/${name}`);
  for (const name of present) if (!built.help.has(name)) stale.push(`help/${name} (left over)`);
  const pdf = read(path.join(dir, 'steward-manual.pdf')), record = JSON.parse(read(path.join(dir, 'pdf.json'))?.toString('utf8') || '{}');
  if (!pdf || record.source !== built.printSource || record.sha !== sha256(pdf)) stale.push('steward-manual.pdf');
  return stale;
}

function writeHelp(built, dir) {
  const helpDir = path.join(dir, 'help');
  fs.rmSync(helpDir, { recursive: true, force: true });
  fs.mkdirSync(helpDir);
  for (const [name, text] of built.help) fs.writeFileSync(path.join(helpDir, name), text);
}
const python = (dir, script, args, options = {}) => execFileSync('python3', [path.join(dir, 'style', script), ...args], { maxBuffer: 1e8, ...options });

// The print HTML with the images as files and with the characters that the text font lacks marked for the emoji font.
function finalPrintHtml(built, dir) {
  const html = built.print.replace(/src="img:[0-9a-f]+\/([^"]+)"/g, (_, name) => `src="file://${path.join(path.resolve(dir), 'img', name)}"`).replace(/\uFE0F/g, '');
  const lacks = new Set(JSON.parse(python(dir, 'glyphs.py', [], { input: html }).toString()));
  return html.replace(/>[^<]+</g, (text) => [...text].map((c) => (lacks.has(c) ? `<span class="em">${c}</span>` : c)).join(''));
}
function writePdf(built, dir) {
  if (!staleParts(built, dir).includes('steward-manual.pdf')) { console.log('steward-manual.pdf: unchanged'); return; }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'manual-')), file = path.join(dir, 'steward-manual.pdf');
  try {
    fs.writeFileSync(path.join(tmp, 'print.html'), finalPrintHtml(built, dir));
    python(dir, 'pdf.py', [path.join(tmp, 'print.html'), path.join(tmp, 'manual.pdf')], { stdio: 'inherit' });
    fs.copyFileSync(path.join(tmp, 'manual.pdf'), file);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  const pdf = fs.readFileSync(file);
  fs.writeFileSync(path.join(dir, 'pdf.json'), json({ sha: sha256(pdf), bytes: pdf.length, source: built.printSource }));
  console.log(`steward-manual.pdf: ${(pdf.length / 1e6).toFixed(1)} MB`);
}

// Chapters and images of another folder, with the image names and chapter links as they are in the repository (they also
// work where the Markdown is shown as it is).
function importManuscript(from, dir) {
  const names = fs.readdirSync(path.join(from, 'chapters')).filter((f) => CHAPTER_FILE.test(f)).sort();
  if (!names.length) throw new Error(`no chapters in ${from}`);
  const fileOf = Object.fromEntries(names.map((f) => [f.slice(0, 2), f]));
  const used = new Set();
  for (const f of ['chapters', 'img']) { fs.rmSync(path.join(dir, f), { recursive: true, force: true }); fs.mkdirSync(path.join(dir, f)); }
  for (const name of names) {
    const text = fs.readFileSync(path.join(from, 'chapters', name), 'utf8')
      .replace(/\]\((?:\.\.\/)?img\/([^)\s]+)\)/g, (_, src) => { used.add(src); return `](../img/${src.replace(/\.png$/, '.webp')})`; })
      .replace(NOWRAP, '$1')
      .replace(/\]\((\d\d)(#[^)\s]+)?\)/g, (all, nn, hash) => (fileOf[nn] ? `](${fileOf[nn]}${hash || ''})` : all));
    fs.writeFileSync(path.join(dir, 'chapters', name), text);
  }
  python(dir, 'images.py', [path.join(from, 'img'), path.join(dir, 'img')], { input: [...used].join('\n'), stdio: ['pipe', 'inherit', 'inherit'] });
}

function main(argv) {
  const value = (name) => { const i = argv.indexOf(name); return i < 0 ? '' : path.resolve(argv[i + 1]); };
  const dir = value('--dir') || MANUAL, from = value('--import'), print = value('--print');
  if (from) importManuscript(from, dir);
  const built = buildManual(dir);
  for (const p of built.problems) console.log(`PROBLEM ${p}`);
  if (built.problems.length) return 1;
  console.log(`${built.counts.chapters} chapters, ${built.counts.images} images`);
  if (print) fs.writeFileSync(print, finalPrintHtml(built, dir));
  if (argv.includes('--check')) {
    const stale = staleParts(built, dir);
    for (const s of stale) console.log(`STALE ${s}`);
    return stale.length ? 1 : 0;
  }
  writeHelp(built, dir);
  if (argv.includes('--pdf')) writePdf(built, dir);
  return 0;
}
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
