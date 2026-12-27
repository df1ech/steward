// @ts-nocheck — the fake DOM is deliberately not a real HTMLElement
// The page side of Report bug / Request feature (public/js/issue.js) on a small fake DOM: the dialog opens with the
// bug context filled in, a failed send keeps everything typed, a good send shows the issue link and can start the
// investigation chat, an error toast offers "Report bug", and the menu buttons only appear when the server has it set up.
// Usage: node bin/test-issue-dialog.mjs
import './fixtures/env.mjs';
import { counter } from './fixtures/harness.mjs';
const { ok, done } = counter();

class El {
  constructor(tag) { this.tag = tag; this.children = []; this.handlers = {}; this.attrs = {}; this.className = ''; this._text = ''; this.value = ''; this.checked = false; this.files = []; this.disabled = false; this.id = ''; this.href = ''; this.parent = null; const set = new Set(); this.classList = { add: (c) => { set.add(c); this.sync(set); }, remove: (c) => { set.delete(c); this.sync(set); }, contains: (c) => set.has(c), toggle: (c, on) => { (on ?? !set.has(c)) ? set.add(c) : set.delete(c); this.sync(set); } }; this.set = set; }
  sync(set) { this.className = [...set].join(' '); }
  set textContent(v) { this._text = String(v); this.children = []; }
  get textContent() { return this._text + this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join(''); }
  appendChild(c) { this.append(c); return c; }
  append(...k) { for (const c of k) { if (c instanceof El) c.parent = this; this.children.push(c); } }
  replaceChildren(...k) { this._text = ''; this.children = []; this.append(...k); }
  insertBefore(n, ref) { const i = this.children.indexOf(ref); this.children.splice(i < 0 ? this.children.length : i, 0, n); n.parent = this; }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); }
  // biome-ignore lint/suspicious/noAssignInExpressions: get-or-create of a list in one step
  addEventListener(n, f) { (this.handlers[n] ||= []).push(f); }
  focus() {} setAttribute() {}
  click() { for (const f of this.handlers.click || []) f({ preventDefault() {}, stopPropagation() {} }); }
  all(test, out = []) { for (const c of this.children) if (c instanceof El) { if (test(c)) out.push(c); c.all(test, out); } return out; }
  // .class and #id, and a list of them: the first match in document order.
  querySelector(sel) {
    const tests = sel.split(',').map((x) => x.trim()).map((x) => (x.startsWith('#') ? (e) => e.id === x.slice(1) : (e) => e.className.split(' ').includes(x.replace('.', ''))));
    return this.all((e) => tests.some((t) => t(e)))[0] || null;
  }
}
const body = new El('body');
globalThis.document = { body, createElement: (t) => new El(t), getElementById: (id) => body.all((e) => e.id === id)[0] || null };
globalThis.window = {};
globalThis.location = { hash: '#g=chat-1', pathname: '/' };
Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'TestAgent/1', language: 'en', onLine: true }, configurable: true });
globalThis.innerWidth = 800; globalThis.innerHeight = 600;
globalThis.btoa = (s) => Buffer.from(s, 'binary').toString('base64');

const calls = [];
let enabled = true, failCreate = false;
globalThis.fetch = async (u, o = {}) => {
  const b = o.body ? JSON.parse(o.body) : undefined;
  calls.push({ u, method: o.method, body: b });
  const json = (status, j) => ({ ok: status < 400, status, json: async () => j });
  if (u === '/api/issues/config') return json(200, { enabled, repos: ['projecten/steward', 'projecten/homelab-tools'], defaultRepo: 'projecten/steward' });
  if (u === '/api/issues/context') return json(200, { text: `## Context\n\n- ua: TestAgent/1\n- errors: ${(b.errors || []).join(',')}` });
  if (u === '/api/issues') return failCreate ? json(502, { error: 'Forgejo not reachable: ECONNREFUSED' }) : json(200, { number: 7, url: 'https://git.test/p/r/issues/7', repo: 'p/r', prompt: b.investigate ? 'Investigate p/r#7' : undefined });
  if (u === '/api/conversations') return json(200, { id: 'new-chat' });
  return json(200, {});
};
const issue = await import('../public/js/issue.js');
const byId = (id) => body.all((e) => e.id === id)[0];
const toasts = () => body.all((e) => e.className === 'toast').map((e) => e.textContent);
const tick = () => new Promise((r) => setTimeout(r, 20));

// Menu buttons.
const menu = new El('div'); const lang = new El('label'); lang.className = 'menu-language'; menu.append(lang);
await issue.addMenuButtons(menu);
const buttons = menu.all((e) => e.className === 'menu-issue');
ok(buttons.length === 2 && /Report bug|Meld bug/.test(buttons[0].textContent) && /Request feature|Vraag functie aan/.test(buttons[1].textContent) && menu.children.indexOf(lang) === 3, 'both menu buttons appear before the language choice');
ok(/Forgejo/.test(menu.children[2]?.textContent || '') && menu.children[2].className === 'menu-issue menu-forgejo-issues', 'the Forgejo issues button follows them (feat-12)');
// A page without the language choice (settings, status, …): the buttons go before Log out, not after it.
const subMenu = new El('div'); const signOut = new El('button'); signOut.id = 'menu-sign-out'; const version = new El('span'); subMenu.append(signOut, version);
await issue.addMenuButtons(subMenu);
ok(subMenu.children.map((e) => (e === signOut ? 'out' : e === version ? 'version' : e.className)).join(' ') === 'menu-issue menu-issue menu-issue menu-forgejo-issues out version', 'on a page without the language choice the buttons come before Log out');

// Opening a bug fills the context (with the last page errors) and the repo list.
issue.noteError('Steward unreachable');
buttons[0].click(); await tick();
const d = byId('issue-dialog');
ok(d && !d.set.has('hidden') && byId('issue-type').value === 'bug' && byId('issue-repo').children.length === 2, 'dialog opens as bug with the repos from the server');
const ctx = calls.find((c) => c.u === '/api/issues/context');
ok(ctx?.body.conversation === 'chat-1' && ctx.body.errors.includes('Steward unreachable') && ctx.body.browser.ua === 'TestAgent/1', 'context asked for the open chat, the page errors and the browser');
ok(byId('issue-body').value.includes('## Context'), 'the context is in the description');

// A failed send keeps everything and shows the reason.
byId('issue-title').value = 'Crash on save'; byId('issue-body').value += '\nmy own words'; byId('issue-investigate').checked = true;
failCreate = true;
byId('issue-send').click(); await tick();
ok(byId('issue-status').textContent.includes('ECONNREFUSED') && byId('issue-title').value === 'Crash on save' && byId('issue-body').value.includes('my own words') && !byId('issue-send').disabled && !d.set.has('hidden'), 'failure: reason shown, title and text kept, dialog stays open');

// A good send: link toast and the investigation chat.
failCreate = false; calls.length = 0;
byId('issue-send').click(); await tick(); await tick();
const post = calls.find((c) => c.u === '/api/issues');
ok(post.body.type === 'bug' && post.body.title === 'Crash on save' && post.body.investigate === true && post.body.repo === 'projecten/steward', 'payload: type, title, repo, investigate');
ok(d.set.has('hidden') && toasts().some((t) => t.includes('#7')), 'dialog closes and a toast names the issue');
ok(body.all((e) => e.tag === 'a' && e.href === 'https://git.test/p/r/issues/7').length === 1, 'the toast links to the issue');
const chatCalls = calls.filter((c) => c.u.startsWith('/api/conversations'));
ok(chatCalls.length === 3 && chatCalls[0].body.level === 'read' && chatCalls[1].body.title === 'p/r#7' && chatCalls[2].u === '/api/conversations/new-chat/message' && chatCalls[2].body.text === 'Investigate p/r#7', 'investigate starts a read-only chat with the prompt');
ok(body.all((e) => e.tag === 'a' && e.href === '/#g=new-chat').length === 1, 'toast links to the investigation chat');

// An error toast offers "Report bug" that opens the dialog with the error.
issue.errorToast('Not logged in.');
const link = body.all((e) => e.tag === 'a' && /^(Report bug|Meld bug)$/.test(e.textContent))[0];
ok(!!link, 'error toast has a Report bug link');
link.click(); await tick();
ok(byId('issue-title').value === 'Not logged in.' && byId('issue-body').value.includes('Not logged in.'), 'the link opens a bug prefilled with the error');

// A feature has no context call; the per-answer button is only visible when enabled.
calls.length = 0; buttons[1].click(); await tick();
ok(byId('issue-type').value === 'feature' && !calls.some((c) => c.u === '/api/issues/context'), 'feature: no bug context');
const mb = issue.messageButton({ text: 'line1\nline2' }, 'chat-1'); await tick();
ok(!mb.set.has('hidden'), 'per-answer button is visible when enabled');

// feat-12: the Forgejo issues dialog (public/js/issues-list.js) on the same fake DOM; the browser side is in
// bin/test-forgejo-issues-page.mjs. Issue text only as text, comment/close only for an admin, the chat draft handed over.
body.dataset = { role: 'admin' };
const store = new Map();
globalThis.sessionStorage = { setItem: (k, v) => store.set(k, v), getItem: (k) => store.get(k) ?? null, removeItem: (k) => store.delete(k) };
let reloaded = false;
globalThis.location.reload = () => { reloaded = true; };
const XSS = '<img src=x onerror=alert(1)>';
let fiFail = '';
const plainFetch = globalThis.fetch;
globalThis.fetch = async (u, o = {}) => {
  if (!String(u).startsWith('/api/forgejo-issues')) return plainFetch(u, o);
  calls.push({ u, method: o.method, body: o.body ? JSON.parse(o.body) : undefined });
  const json = (status, j) => ({ ok: status < 400, status, json: async () => j });
  if (fiFail && String(u).includes(fiFail)) return json(502, { error: 'Forgejo not reachable' });
  if (String(u).endsWith('/5/chat')) return json(200, { id: 'issue-chat', text: '> draft' });
  if (String(u).endsWith('/5/comment') || String(u).endsWith('/5/close')) return json(200, { ok: true });
  if (String(u).includes('/5?')) return json(200, { issue: { number: 5, title: XSS, state: 'open', url: 'http://f/5', body: `Body ${XSS}`, comments: [{ user: 'eve', body: 'c1' }] } });
  return json(200, { issues: [{ number: 5, title: XSS, state: 'closed', labels: ['bug'] }] });
};
const fiButton = menu.all((e) => e.className.includes('menu-forgejo-issues'))[0];
fiButton.click(); await tick();
const items = () => byId('fi-list').all((e) => e.className === 'fi-item');
ok(items().length === 1 && items()[0].textContent.includes(XSS) && items()[0].textContent.includes('bug'), 'issues dialog: list shows the issue title as text with its labels');
ok(calls.some((c) => c.u.startsWith('/api/forgejo-issues?repo=projecten%2Fsteward&state=open')), 'issues dialog: default repo, open issues', calls.filter((c) => c.u.startsWith('/api/forgejo')).map((c) => c.u).join());
items()[0].click(); await tick();
ok(byId('fi-detail').textContent.includes(`Body ${XSS}`) && byId('fi-detail').textContent.includes('c1'), 'issues dialog: body and comments as text');
ok(Boolean(byId('fi-comment')) && Boolean(byId('fi-shut')), 'issues dialog: admin sees comment and close');
byId('fi-comment-text').value = 'fixed'; byId('fi-shut').click(); await tick();
const closed = calls.filter((c) => c.u === '/api/forgejo-issues/5/close').pop();
ok(closed?.method === 'POST' && closed.body.body === 'fixed' && closed.body.repo === 'projecten/steward', 'issues dialog: close sends the comment and the repo');
ok(/closed|gesloten/i.test(byId('fi-status').textContent), 'issues dialog: the confirmation stays after the reload', byId('fi-status').textContent);
fiFail = '/comment'; byId('fi-comment-text').value = 'again'; byId('fi-comment').click(); await tick();
ok(/not reachable/.test(byId('fi-status').textContent) && !byId('fi-comment').disabled, 'issues dialog: a failed comment shows the reason and can be retried');
fiFail = '';
byId('fi-back').click();
byId('fi-search').value = 'login'; for (const f of byId('fi-search').handlers.input) f();
await new Promise((r) => setTimeout(r, 450));
ok(calls.some((c) => /q=login/.test(c.u)), 'issues dialog: typing searches');
byId('fi-repo').value = 'projecten/homelab-tools'; for (const f of byId('fi-repo').handlers.change) f(); await tick();
ok(calls.some((c) => /repo=projecten%2Fhomelab-tools/.test(c.u)), 'issues dialog: changing the repo reloads the list');
fiFail = '/api/forgejo-issues?'; byId('fi-state').value = 'all'; for (const f of byId('fi-state').handlers.change) f(); await tick();
ok(/not reachable/.test(byId('fi-status').textContent), 'issues dialog: a failed list shows the reason');
fiFail = ''; byId('fi-repo').value = 'projecten/steward'; for (const f of byId('fi-repo').handlers.change) f(); await tick();
body.dataset.role = 'user';
items()[0].click(); await tick();
ok(!byId('fi-comment') && Boolean(byId('fi-chat')), 'issues dialog: a user has no comment/close, only Start chat');
byId('fi-chat').click(); await tick();
ok(store.get('steward-handoff-issue-chat') === '> draft' && location.href === '/#g=issue-chat' && reloaded, 'issues dialog: Start chat hands the draft to the new chat and opens it');
const { onKeydown } = await import('../public/js/commands.js');
onKeydown({ key: 'Escape', target: body, preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} });
ok(byId('fi-dialog').classList.contains('hidden'), 'issues dialog: Escape closes it');
globalThis.fetch = plainFetch;

// Disabled server: no buttons at all. (A fresh import has its own state.)
enabled = false;
const off = await import('../public/js/issue.js?off');
const menu2 = new El('div'); menu2.append(new El('label'));
await off.addMenuButtons(menu2);
ok(menu2.all((e) => e.className === 'menu-issue').length === 0, 'server without issue reporting: no menu buttons');
// #606: one failed config request does not switch reporting off until the page is loaded again.
enabled = true;
const flaky = await import('../public/js/issue.js?flaky');
const plain = globalThis.fetch;
globalThis.fetch = async () => { throw new Error('offline'); };
const menu3 = new El('div'); menu3.append(new El('label'));
await flaky.addMenuButtons(menu3);
globalThis.fetch = plain;
await flaky.addMenuButtons(menu3);
ok(menu3.all((e) => e.className === 'menu-issue').length > 0, 'a failed config request is asked again');
done();
