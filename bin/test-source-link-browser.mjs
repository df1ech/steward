// requires: playwright
// The link "Source code" next to the version in the ☰ menu (AGPL, section 13): on a phone and on a desktop, for an admin and
// for a user, in both languages, and no link without an address. Usage: node bin/test-source-link-browser.mjs
import './fixtures/env.mjs';
import { counter } from './fixtures/harness.mjs';
import { loadChromium, stubbedContext, stubConversation } from './fixtures/browser.mjs';

const chromium = await loadChromium();
const { ok, done } = counter();
const SOURCE = 'https://git.example.lan/homelab/steward', TAP_MIN = 24;
const api = (role, language, source) => ({
  '/api/me': { name: 'u', role, window_ok: true }, '/api/version': { version: '9.99', source }, '/api/usage': { limits: null }, '/api/commands': [],
  '/api/settings': { language, default_level: 'ask', default_model: 'auto', fixed_rules: [], site: { targets: [] }, role },
  '/api/conversations': [stubConversation], '/api/conversations/c1': { ...stubConversation, messages: [] }, '/api/workplans': [],
});
const browser = await chromium.launch();
async function menu(width, role, language, source, url) {
  const ctx = await stubbedContext(browser, api(role, language, source), [], { width, height: 800 });
  const page = await ctx.newPage();
  await page.goto(`http://stub.test${url}`);
  await page.waitForSelector('.menu-version', { state: 'attached' });
  await page.waitForFunction((l) => document.documentElement.lang === l, language);
  await page.click('#menu-button');
  const found = await page.evaluate(() => {
    const line = document.querySelector('.menu-version'), a = line.querySelector('a'), list = document.getElementById('menu-list');
    const box = a?.getBoundingClientRect();
    return { text: line.textContent, links: list.querySelectorAll('.menu-version a').length, href: a?.href, target: a?.target, rel: a?.rel, height: box?.height ?? 0, inside: !box || (box.left >= 0 && box.right <= innerWidth), wide: list.scrollWidth > list.clientWidth };
  });
  if (process.env.STEWARD_SHOTS) await page.screenshot({ path: `${process.env.STEWARD_SHOTS}/source-link-${width}-${role}.png` });
  await ctx.close();
  return found;
}
for (const [width, role, language, label] of [[360, 'user', 'nl', 'Broncode'], [360, 'admin', 'en', 'Source code'], [1000, 'user', 'en', 'Source code'], [1000, 'admin', 'nl', 'Broncode']]) {
  for (const url of ['/', '/status']) {
    const m = await menu(width, role, language, SOURCE, url), name = `w${width} ${role} ${url}`;
    ok(m.text === `Steward 9.99 · ${label}` && m.links === 1 && m.href === SOURCE, `${name}: the link stands next to the version`, JSON.stringify(m));
    ok(m.target === '_blank' && /noopener/.test(m.rel) && m.height >= TAP_MIN && m.inside && !m.wide, `${name}: opens in a new tab, fits and can be tapped`, JSON.stringify(m));
  }
}
for (const source of ['', undefined]) {
  const m = await menu(1000, 'user', 'en', source, '/status');
  ok(m.text === 'Steward 9.99' && m.links === 0, `no address (${JSON.stringify(source)}): only the version`, JSON.stringify(m));
}
await browser.close();
done();
