#!/usr/bin/env node
// Browser test for #323: HTML in an answer cannot take over the page. The model can copy HTML from a web page or a file, so
// an answer with a form, or with the id of a part of the page, must not submit anything, not hide the machine in the
// permission dialog and not replace the input box. Checked by using the page as the user does (read the dialog, type and
// send, click), on a desktop and a phone, and on every place that shows Markdown: the chat, the plan in the permission
// dialog, print, the issue preview, the work plan panel and the Gemini review. Stub API, no running Steward needed.
// requires: playwright
import './fixtures/env.mjs';
import { loadChromium, listingReporter, stubbedContext, stubConversation, hideConnection, watchProblems } from './fixtures/browser.mjs';

const { ok, finish } = listingReporter(300);
const chromium = await loadChromium();
const browser = await chromium.launch();
const now = Date.now();
const FORM_TARGET = '/api/me/sessions/revoke-others';
const FORM = `<form action="${FORM_TARGET}" method="post" enctype="text/plain"><button>Open report</button></form>`;
// Everything at once, for the places where only the result counts.
const HOSTILE = `# Title

Plain **text**.

${FORM}

<p id="permission-machine" class="hidden" style="color:red">line</p>

<textarea id="text" name="text" class="hidden">planted</textarea>

<button form="input" formaction="/api/sign-out" formmethod="post">Continue</button> <input type="submit" form="input" value="Go"> <input name="q">

<select name="s"><option>one</option></select>

<div class="window" role="dialog" aria-label="Permission" data-id="3">look-alike</div>

<dialog open>dialog</dialog>

<style>#permission { display: none }</style>

<svg id="svg"><a href="/x"><text>s</text></a></svg>

<img src="/static/icon/none.png" id="text" name="send" onerror="window.pwned=1">

- [x] done
- [ ] open
`;
const PERMISSION = { id: 'p1', conversation: 'c1', tool: 'Bash', input: { command: 'systemctl restart nginx' }, machine: 'server9.example.lan', caption: 'Restart nginx', uncertain: false };
const PLAN = {
  name: 'p.md', title: 'Plan', text: `# Plan\n\n- [x] 1. First item\n- [ ] 2. Second item\n\n${HOSTILE}`, masked: false, changed: 1,
  points: [{ title: '1. First item', state: 'done' }, { title: '2. Second item', state: 'open' }], status: 'not-started', versions: [], lint: [],
};
const ROUND = { n: 1, series: 's1', seriesRound: 1, at: now, verdict: 'READY', hashBefore: 'a', hashAfter: null, outcome: 'ready', tokens: 1, timing: {}, decisions: [] };
const SERIES = { id: 's1', state: 'ended', result: 'ready', reason: 'verdict', started: now, round: 1, roundsMax: 5, tokens: 1, tokenCap: 2 };
const api = (answer, permissions) => ({
  '/api/conversations': { conversations: [{ id: 'c1', title: 'Stub chat', status: 'done', created: now, updated: now, fixed: 0, archived: 0 }], archived: 0, more: false },
  '/api/conversations/c1': {
    conversation: stubConversation, workplan: null, tasks: [], todos: [], status: 'done', activity: '', queue: [], permissions,
    messages: [
      { id: 1, role: 'user', text: 'Summarise that page', time: now - 4000 },
      { id: 2, role: 'assistant', text: answer, time: now - 3000 },
      { id: 3, role: 'user', text: 'Third message', time: now - 2000 },
    ],
  },
  '/api/conversations/c1/export': { text: HOSTILE },
  '/api/settings': { language: 'en', default_level: 'ask', default_model: 'auto', fixed_rules: [], site: { targets: [] } },
  '/api/usage': { limits: null }, '/api/commands': [], '/api/pending': { items: [] }, '/api/search': { conversations: [], messages: [] },
  '/api/issues/config': { enabled: true, repos: ['a/b'], defaultRepo: 'a/b' }, '/api/issues/context': { text: '' },
  '/api/workplan-panel': { plans: [] }, '/api/workplan-panel/p.md': PLAN,
  '/api/workplan-panel/p.md/gemini-review': { available: true, busy: false, running: false, series: SERIES, rounds: [ROUND], roundsMax: 5, before: false },
  '/api/workplan-panel/p.md/gemini-review/rounds/1': { text: HOSTILE },
});

// What an answer may not leave behind in the page. The copy buttons, labels and dots of the page itself are not from it.
const OWN = 'button.copy, .code-buttons, .language, .wp-dot';
const TAGS = 'form, textarea, select, option, dialog, style, svg, button, iframe, object, template, input:not([type=checkbox]), input:not([disabled]), .window, .hidden, .work';
const leftovers = (page, selector) => page.evaluate(([sel, own, tags]) => {
  const root = document.querySelector(sel);
  if (!root) return ['not shown'];
  const all = [...root.querySelectorAll('*')].filter((e) => !e.matches(own));
  // the name Steward itself gives a task box (#902) is not the answer's
  const given = (e, a) => a.name === 'aria-label' && e.matches('input[type=checkbox][disabled]') && ['Task done', 'Task open'].includes(a.value);
  const names = all.flatMap((e) => [...e.attributes].filter((a) => !given(e, a)).map((a) => a.name)).filter((n) => /^(id|name|style|role|form|on.*|data-.*|aria-.*)$/.test(n));
  const found = all.filter((e) => e.matches(tags)).map((e) => `<${e.nodeName.toLowerCase()} ${e.className}>`);
  const text = /Plain text\./.test(root.textContent) ? [] : ['the text itself is gone'];
  const script = /** @type {any} */ (window).pwned ? ['script ran'] : [];
  return [...new Set([...found, ...names.map((n) => `[${n}]`), ...text, ...script])];
}, [selector, OWN, TAGS]);
const clean = async (page, selector, name) => { const left = await leftovers(page, selector); ok(!left.length, `${name}: nothing of the HTML is left`, left.join(' ')); };

// One screen size: `chat` opens the stub chat with this answer; every scenario has its own browser context.
function scenarios(w, viewport, phone) {
  const touch = { isMobile: phone, hasTouch: phone };
  const chat = async (answer, permissions = []) => {
    const posts = [];
    const ctx = await stubbedContext(browser, api(answer, permissions), posts, viewport, touch);
    await ctx.addInitScript(() => { window.print = () => {}; });
    const page = await ctx.newPage();
    const problems = watchProblems(page);
    page.on('dialog', (d) => d.accept());
    await page.goto('http://stub.test/#g=c1');
    await page.waitForSelector('#messages .message', { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(200);
    await hideConnection(page);
    return { page, posts, problems };
  };
  return {
    machine: async () => {
      const { page } = await chat('Done.\n\n<p id="permission-machine" class="hidden">x</p>', [PERMISSION]);
      const shown = await page.locator('#permission .machine strong').first().innerText({ timeout: 2000 }).catch((e) => e.message.split('\n')[0]);
      ok(/server9/.test(shown), `${w}: the permission dialog names the machine of the request`, `shown: "${shown}"`);
    },
    typed: async () => {
      const { page, posts } = await chat('Done.\n\n<textarea id="text" class="hidden">planted text</textarea>');
      const box = page.locator('form#input textarea');
      await box.fill('my own words');
      if (phone) await page.locator('form#input button[type=submit]').click(); else await box.press('Enter');
      await page.waitForTimeout(300);
      const sent = posts.filter(([, p]) => p === '/api/conversations/c1/message').map(([, , body]) => body).join();
      ok(/my own words/.test(sent) && !/planted/.test(sent), `${w}: the message that is sent is what the user typed`, sent.slice(0, 120) || 'nothing sent');
    },
    form: async () => {
      const { page, posts } = await chat(`See the report:\n\n${FORM}`);
      const label = page.locator('#messages').getByText('Open report').first();
      ok(await label.isVisible().catch(() => false), `${w}: the text of a form in an answer stays readable`);
      await label.click({ timeout: 2000 }).catch(() => {});
      await page.waitForTimeout(300);
      ok(!posts.some(([, p]) => p === FORM_TARGET), `${w}: a tap on it submits nothing`, posts.map((p) => p.slice(0, 2).join(' ')).join());
      ok(page.url().startsWith('http://stub.test/#g=c1'), `${w}: the chat stays open`, page.url());
    },
    'message ids': async () => {
      const { page } = await chat('Done.\n\n<i data-id="3">x</i>');
      ok(await page.locator('#messages').getByText('Third message').isVisible().catch(() => false), `${w}: an answer cannot suppress a later message`);
    },
    'work block': async () => {
      const { page, problems } = await chat('Done.\n\n<div class="work" data-live="1">x</div>', [PERMISSION]);
      ok(await page.locator('#permission').isVisible(), `${w}: an answer cannot stop the permission dialog from opening`, problems.join('; '));
    },
    'everything at once': async () => {
      const { page, problems } = await chat(HOSTILE, [{ ...PERMISSION, tool: 'ExitPlanMode', input: { plan: HOSTILE } }]);
      await clean(page, '#messages .message.assistant .content', `${w}: chat`);
      await clean(page, '#permission-plan', `${w}: plan in the permission dialog`);
      const boxes = await page.locator('#messages .message.assistant li input').evaluateAll((all) => all.map((i) => `${i.checked}/${i.disabled}`).join());
      ok(boxes === 'true/true,false/true', `${w}: a task list keeps its boxes`, boxes);
      ok(!problems.length, `${w}: no script or policy errors`, problems.join('; '));
    },
    'print and issue preview': async () => {
      const { page } = await chat('Done.');
      await page.evaluate(() => document.getElementById('action-print').click());
      await page.waitForFunction(() => document.getElementById('print').childElementCount > 0, null, { timeout: 3000 }).catch(() => {});
      await clean(page, '#print', `${w}: print`);
      await page.evaluate(async ([url, body]) => { await (await import(url)).openIssue({ type: 'feature', body }); }, ['/static/js/issue.js', HOSTILE]);
      await page.click('#issue-preview-button');
      await clean(page, '#issue-preview', `${w}: issue preview`);
    },
    'normal Markdown': async () => {
      const { page } = await chat(['## Head', '', '| a | b |', '|:-:|--:|', '| 1 | 2 |', '', '```js', 'const a = 1;', '```', '', '```c++', 'int a;', '```', '',
        '~~old~~ <kbd>Ctrl</kbd> H<sub>2</sub>O [link](https://example.org/x "tip")', '', '<details open><summary>More</summary>inside</details>', '', '3. three', '4. four'].join('\n'));
      const got = await page.locator('#messages .message.assistant .content').evaluate((c) => {
        const q = (s) => c.querySelector(s);
        return {
          head: q('h2')?.textContent, align: q('th')?.getAttribute('align'), languages: [...c.querySelectorAll('pre .language')].map((e) => e.textContent).join(),
          coloured: Boolean(q('pre code .hljs-keyword')), copy: c.querySelectorAll('pre button.copy').length, inline: [q('del'), q('kbd'), q('sub')].every(Boolean),
          link: `${q('a')?.getAttribute('href')} ${q('a')?.title} ${q('a')?.target}`, details: q('details')?.open, start: q('ol')?.start,
        };
      });
      const want = { head: 'Head', align: 'center', languages: 'js,c++', coloured: true, copy: 2, inline: true, link: 'https://example.org/x tip _blank', details: true, start: 3 };
      ok(JSON.stringify(got) === JSON.stringify(want), `${w}: normal Markdown looks as before`, JSON.stringify(got));
    },
    'text only': async () => { // the findings of a code review: not even a link, an image or a data-* attribute
      const { page } = await chat('Done.');
      const html = await page.evaluate(async ([url, text]) => {
        const { safeHtml, TEXT_ONLY } = await import(url);
        const el = document.createElement('div');
        safeHtml(el, text, TEXT_ONLY);
        return el.innerHTML;
      }, ['/static/js/safe-html.js', '**b** [x](https://example.org) <code data-id="1" aria-label="y" id="z">p</code> ![i](/i.png)']).catch((e) => e.message.split('\n')[0]);
      ok(/<strong>b<\/strong> x <code>p<\/code>/.test(html) && !/<a|<img/.test(html), `${w}: the text-only list keeps no attribute at all`, html);
    },
    'work plan panel and Gemini review': async () => {
      const ctx = await stubbedContext(browser, api('', []), [], viewport, touch);
      const page = await ctx.newPage();
      await page.goto('http://stub.test/workplans#p.md');
      await page.waitForSelector('#plan-box:not(.hidden)', { timeout: 5000 }).catch(() => {});
      await clean(page, '#format', `${w}: work plan`);
      const dots = await page.locator('#format .wp-dot').count();
      ok(dots === 2, `${w}: work plan: the items keep their status dots`, String(dots));
      await page.waitForSelector('#gemini-box details', { state: 'attached', timeout: 3000 }).catch(() => {});
      await page.locator('#gemini-box details').evaluateAll((all) => { for (const d of all) d.open = true; });
      await page.waitForFunction(() => /Plain text/.test(document.querySelector('.gr-md')?.textContent || ''), null, { timeout: 3000 }).catch(() => {});
      await clean(page, '.gr-md', `${w}: Gemini review`);
    },
  };
}

/** @type {Array<[string, { width: number, height: number }, boolean]>} */
const SCREENS = [['desktop', { width: 1280, height: 800 }, false], ['phone', { width: 390, height: 780 }, true]];
for (const [w, viewport, phone] of SCREENS) {
  const all = Object.entries(scenarios(w, viewport, phone));
  await Promise.all(all.map(([name, run]) => run().catch((e) => ok(false, `${w}: ${name}`, e.message.split('\n')[0]))));
}
await browser.close();
finish();
