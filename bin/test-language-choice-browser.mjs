// requires: playwright
// The language menu in the pages (#460): a user keeps the own choice after a reload, on another page and when the settings
// of the site change; an admin follows the setting. On a phone and on a desktop. Usage: node bin/test-language-choice-browser.mjs
import './fixtures/env.mjs';
import { counter } from './fixtures/harness.mjs';
import { loadChromium, stubbedContext, stubConversation } from './fixtures/browser.mjs';

const chromium = await loadChromium();
const { ok, done } = counter();
const settings = (role) => ({ language: 'nl', default_level: 'ask', default_model: 'auto', fixed_rules: [], site: { targets: [] }, ...(role ? { role } : {}) });
const api = (role) => ({
  '/api/me': { name: 'u', role, window_ok: true }, '/api/version': { version: 'x' }, '/api/usage': { limits: null }, '/api/commands': [], '/api/settings': settings(role),
  '/api/conversations': [stubConversation], '/api/conversations/c1': { ...stubConversation, messages: [] }, '/api/workplans': [],
});
const browser = await chromium.launch();
for (const width of [360, 1000]) {
  for (const role of ['user', 'admin']) {
    const ctx = await stubbedContext(browser, api(role), [], { width, height: 800 }, `event: settings\ndata: ${JSON.stringify(settings(null))}\n\n`);
    const page = await ctx.newPage();
    const lang = () => page.evaluate(() => document.documentElement.lang);
    await page.goto('http://stub.test/');
    // The language is stored once the settings of the site are applied; the page itself starts with lang="nl", so that says nothing.
    await page.waitForFunction(() => localStorage.getItem('steward-taal') === 'nl', null, { timeout: 15_000 });
    // Read at once: for an admin the next event with the settings of the site (here always nl) takes over again.
    const chosen = await page.evaluate((r) => { document.body.dataset.role = r; const s = /** @type {HTMLSelectElement} */ (document.getElementById('language-choice')); s.value = 'en'; s.dispatchEvent(new Event('change', { bubbles: true })); return document.documentElement.lang; }, role);
    ok(chosen === 'en', `w${width} ${role}: the menu switches to English`, chosen);
    for (const url of ['/', '/workplans', '/']) {
      const answered = page.waitForResponse('**/api/settings');
      await page.goto(`http://stub.test${url}`);
      await answered;
      await page.waitForTimeout(300);
      const want = role === 'user' ? 'en' : 'nl';
      ok(await lang() === want, `w${width} ${role}: ${url} is in ${want === 'en' ? 'the own language' : 'the language of the site'}`, await lang());
    }
    await ctx.close();
  }
}
await browser.close();
done();
