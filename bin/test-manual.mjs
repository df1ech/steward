#!/usr/bin/env node
// The manual in docs/manual (bin/build-manual.mjs): every link points to a heading that exists, every image exists and is
// used, docs/manual/help/ and the PDF belong to the source, and the sizes stay within what a delivery and the git history
// can bear. The checks are proven on a small manual that breaks each rule.
// Usage: node bin/test-manual.mjs   (after a change of the text: node bin/build-manual.mjs --pdf)
// advisory
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { MANUAL, buildManual, imageSize, staleParts } from './build-manual.mjs';
import { counter, tempData } from './fixtures/harness.mjs';

const IMAGES_MAX = 15e6, PDF_MAX = 25e6;
const { ok, done } = counter();
const some = (list) => list.slice(0, 5).join(' | ');

const built = buildManual();
ok(built.counts.chapters >= 17 && built.counts.images > 200, 'the manual is read', JSON.stringify(built.counts));
ok(!built.problems.length, 'every link, anchor and image is right', some(built.problems));
ok(!staleParts(built).length, 'help/ and the PDF belong to the source (else: node bin/build-manual.mjs --pdf)', some(staleParts(built)));

// The built pages once more without the build script: each address of our own in them exists.
const index = JSON.parse(built.help.get('index.json'));
const idsOf = (html) => new Set([...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]));
const pages = new Map(index.chapters.map((c) => [c.slug, built.help.get(c.file)])), ids = new Map([...pages].map(([slug, html]) => [slug, idsOf(html)]));
const images = new Set(Object.entries(index.images).map(([name, i]) => `/help/img/${i.sha.slice(0, 16)}/${name}`));
const dead = [];
for (const [slug, html] of pages) {
  for (const [, url] of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
    const [, chapter = slug, anchor = ''] = /^(?:\/help\/([a-z0-9-]+))?(?:#(.+))?$/.exec(url) || [];
    if (/^https:\/\//.test(url) || images.has(url) || (/^(#|\/help\/)/.test(url) && ids.get(chapter) && (!anchor || ids.get(chapter).has(anchor)))) continue;
    dead.push(`${slug}: ${url}`);
  }
}
ok(!dead.length && pages.size === built.counts.chapters, 'every address in the built pages exists', some(dead));
const all = [...pages.values()].join('');
ok(!/<(script|style|iframe|form)\b|\sstyle=|\son[a-z]+=/i.test(all.replace(/<pre>.*?<\/pre>/gs, '')), 'no inline styles or scripts (Content-Security-Policy)');
const search = JSON.parse(built.help.get('search.json'));
ok(search.sections.every(([c, id]) => ids.get(search.chapters[c].slug)?.has(id) || id === ''), 'every search entry has an anchor that exists', `${search.sections.length} entries`);

const sizes = Object.entries(index.images).map(([name, i]) => [name, fs.statSync(path.join(MANUAL, 'img', name)).size, i.bytes]);
const total = sizes.reduce((n, [, size]) => n + size, 0), pdf = fs.statSync(path.join(MANUAL, 'steward-manual.pdf')).size;
ok(total <= IMAGES_MAX && sizes.every(([, size, bytes]) => size === bytes), 'the images stay below 15 MB', `${(total / 1e6).toFixed(1)} MB`);
ok(pdf <= PDF_MAX, 'the PDF stays below 25 MB', `${(pdf / 1e6).toFixed(1)} MB`);

// ---------- a small manual that breaks the rules ----------
const dir = tempData('manual');
const put = (name, text) => { fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); fs.writeFileSync(path.join(dir, name), text); };
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"></svg>';
const ONE = '# One\n\nIntro.\n\n## First part\n\nSee [two](02#second), [here](#first-part).\n\n![A **drawing**.](../img/a/one.svg)\n\n### Adding\n\n### On the phone\n\nText.\n\n## Other part\n\n### Adding\n\n### On the phone\n\nMore.\n';
const TWO = '# Two\n\n## Second\n\n> **Tip:** Back to [one](01-one.md#other-part-on-the-phone).\n';
for (const f of ['common.css', 'print.css']) put(`style/${f}`, fs.readFileSync(path.join(MANUAL, 'style', f), 'utf8'));
put('manual.json', JSON.stringify({ title: 'T', subtitle: 'S', language: 'en-GB', version: '1.0', date: 'today', parts: { '01': 'P' } }));
put('chapters/01-one.md', ONE); put('chapters/02-two.md', TWO); put('img/a/one.svg', SVG);
const write = (b) => { for (const [name, text] of b.help) put(`help/${name}`, text); };
const small = buildManual(dir);
write(small);
const one = small.help.get('01-one.html');
ok(!small.problems.length && ['first-part-adding', 'other-part-adding', 'first-part-on-the-phone', 'other-part-on-the-phone'].every((id) => one.includes(`id="${id}"`)), 'a heading that occurs twice gets the name of its section', some(small.problems));
ok(one.includes('href="/help/two#second"') && one.includes('href="#first-part"') && small.help.get('02-two.html').includes('class="box tip"'), 'links between and within chapters, and boxes');
ok(staleParts(small, dir).join() === 'steward-manual.pdf', 'a fresh Help is not stale, a missing PDF is', staleParts(small, dir).join());
put('chapters/02-two.md', TWO.replace('Back', 'Return')); put('help/09-old.html', 'x');
ok(staleParts(buildManual(dir), dir).join() === 'help/02-two.html,help/search.json,help/09-old.html (left over),steward-manual.pdf', 'a changed chapter and a left-over page are stale', staleParts(buildManual(dir), dir).join());
const before = buildManual(dir).printSource;
put('img/a/one.svg', SVG.replace('10', '11'));
ok(buildManual(dir).printSource !== before, 'a changed image asks for a new PDF');
const broken = (name, text, expected) => {
  put('chapters/02-two.md', text);
  const { problems } = buildManual(dir);
  ok(problems.some((p) => expected.test(p)), name, some(problems));
};
broken('a link to a heading that is gone', '# Two\n\n[x](01#gone)\n', /unknown 01#gone/);
broken('a link to a chapter that is gone', '# Two\n\n[x](07)\n', /unknown chapter 07/);
broken('a missing image', '# Two\n\n![x](../img/a/none.webp)\n', /no image/);
broken('an address that is not http(s)', '# Two\n\n[x](javascript:alert)\n', /neither a chapter nor http/);
broken('HTML with a style', '# Two\n\nA <span style="color:red">b</span>.\n', /HTML in the text/);
broken('the same heading twice in a section', '# Two\n\n## A\n\n### B\n\n### B\n', /twice/);
put('chapters/01-one.md', '# One\n');
broken('an image that nothing uses', '# Two\n', /img\/a\/one\.svg: not used/);
ok(imageSize('x.webp', fs.readFileSync(path.join(MANUAL, 'img', sizes.find(([n]) => n.endsWith('.webp'))[0])))?.width > 0 && imageSize('x.webp', Buffer.alloc(40)) === null, 'only a lossless WebP is accepted');
fs.rmSync(dir, { recursive: true, force: true });
done();
