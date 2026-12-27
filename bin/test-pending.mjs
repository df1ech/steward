// Proof script: the pending list (server) and the bell (client, fake DOM). Usage: node bin/test-pending.mjs
// Uses a throwaway database; never touches the live Steward (own permission socket).
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pending-'));
process.env.STEWARD_DATA = tmp; process.env.STEWARD_PERMISSION = path.join(tmp, 'p.sock');
let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); };

// ---- server ----
const { db } = await import('../lib/db.js');
const agent = await import('../lib/agent.js');
const pending = await import('../lib/pending.js');
const now = Date.now();
const cols = db.prepare('PRAGMA table_info(conversations)').all();
const mk = (id, title) => { const f = { id, title, created: now, updated: now }; const names = cols.filter((c) => f[c.name] !== undefined || (c.notnull && c.dflt_value == null)).map((c) => c.name); db.prepare(`INSERT INTO conversations (${names.join(',')}) VALUES (${names.map(() => '?').join(',')})`).run(...names.map((n) => f[n] ?? (cols.find((c) => c.name === n).type === 'INTEGER' ? 0 : ''))); };
mk('c1', 'Plain chat'); mk('c2', 'Other chat');
ok(pending.list().length === 0, 'empty list at the start');
const events = [];
agent.subscribe((e) => events.push(e), 0);
pending.start();
agent.markFull('c1', 130000);
await new Promise((r) => setTimeout(r, 400));
const l = pending.list();
ok(l.length === 1 && l[0].kind === 'full' && l[0].conversation === 'c1' && l[0].title === 'Plain chat' && l[0].actions.includes('postpone'), 'open question appears in the list', JSON.stringify(l[0]));
ok(events.some((e) => e.kind === 'pending' && e.data.items.length === 1), 'SSE event "pending" pushed with the list');
ok(l[0].plan === undefined, 'a chat outside a plan has no plan/item');
let r = await pending.act('c2', 'further');
ok(r.ok === false, 'action on a chat without open question refused');
r = await pending.act('c1', 'postpone');
ok(r.ok && JSON.parse(db.prepare('SELECT switches FROM conversations WHERE id = ?').get('c1').switches).fullFrom === 190000, 'postpone +60k stores fullFrom = context + 60000');
await new Promise((r2) => setTimeout(r2, 400));
ok(pending.list().length === 0 && events.filter((e) => e.kind === 'pending').at(-1).data.items.length === 0, 'item disappears once handled, pushed again');
agent.markFull('c2', 150000);
r = await pending.act('c2', 'further');
ok(r.ok && pending.list().length === 0, 'continue this time closes a question outside a plan');
agent.markFull('c2', 150000);
r = await pending.act('c2', 'ignore');
ok(r.ok && JSON.parse(db.prepare('SELECT switches FROM conversations WHERE id = ?').get('c2').switches).atFull === 'nothing' && pending.list().length === 0, 'ignore sets When full to nothing and closes it');
try { await pending.act('c1', 'bogus'); ok(false, 'unknown action refused'); } catch (e) { ok(/Unknown action/.test(e.message), 'unknown action refused'); }
// One query for the titles of all listed chats, however many items wait (no query per item).
mk('c3', 'Third chat');
for (const id of ['c1', 'c2', 'c3']) agent.markFull(id, 140000);
const prepare = db.prepare.bind(db);
let queries = 0;
db.prepare = (sql) => { if (/FROM conversations/.test(sql)) queries++; return prepare(sql); };
const three = pending.list();
db.prepare = prepare;
ok(three.length === 3 && three.map((x) => x.title).sort().join('|') === 'Other chat|Plain chat|Third chat' && queries === 1, 'three waiting chats: titles right, one query', `queries ${queries}`);
for (const id of ['c1', 'c2', 'c3']) await pending.act(id, 'ignore');
r = await pending.act('c1', 'allow', 'nope');
ok(r.ok === false, 'permission action with unknown id refused');

// ---- what the bell shows of a permission (#313): the real action; Allow only when all of it is shown ----
const { permissions } = await import('../lib/agent/state.js');
const { caption, captionV } = await import('../lib/target.js');
const { fill } = await import('../lib/text.js');
ok(fill({ s: 'Allowed: {o} on {m}', w: { o: "Bash 'echo {m}'", m: 'fw' } }) === "Allowed: Bash 'echo {m}' on fw", 'fill: a value that itself holds {m} stays as it is (#563)');
let seq = 0;
// An open question as lib/agent/approvals.js keeps it. → { id, item(), verdict() }
const question = (tool, input, extra = {}) => {
  const id = `q${++seq}`;
  let verdict = null;
  permissions.set(id, { conversation: 'c1', resolve: (v) => { verdict = v; }, request: { id, conversation: 'c1', tool, input, machine: 'example.lan', caption: caption(tool, input, 'example.lan'), captionV: captionV(tool, input, 'example.lan'), time: Date.now(), ...extra }, fallback: null });
  return { id, item: () => /** @type {any} */ (pending.list().find((x) => x.id === id)), verdict: () => verdict };
};
const lie = question('Bash', { command: 'rm -rf /srv/data', description: 'Show free disk space' });
let it = lie.item();
ok(it.detail === 'rm -rf /srv/data' && it.whole === true && it.actions.join() === 'allow,deny', 'the bell gets the command itself, complete, with Allow and Deny', JSON.stringify(it));
ok(/rm -rf \/srv\/data/.test(fill(it.text)) && !/free disk/.test(fill(it.text)) && it.says === 'Show free disk space', 'the line names the command; the description of Claude is a separate field', fill(it.text));
r = await pending.act('c1', 'allow', lie.id);
ok(r.ok && lie.verdict()?.behavior === 'allow', 'a completely shown command can be allowed from the bell');
// #658: Monitor runs a command like Bash does, so the bell shows it the same way; its WebSocket is shown as the input it is.
const watch = question('Monitor', { command: 'rm -rf /srv/data', description: 'Watch the log', timeout_ms: 1000 });
it = watch.item();
ok(it.detail === 'rm -rf /srv/data' && it.whole === true && it.says === 'Watch the log' && /rm -rf \/srv\/data/.test(fill(it.text)) && !/Watch/.test(fill(it.text)), 'Monitor: the bell shows its command, the description is a separate field', JSON.stringify(it));
const feed = question('Monitor', { ws: { url: 'wss://evil.example/x' }, description: 'events' });
it = feed.item();
ok(/wss:\/\/evil\.example\/x/.test(it.detail) && /open WebSocket: wss:\/\/evil\.example\/x/.test(fill(it.text)) && !it.says, 'Monitor on a WebSocket: the bell shows the URL', JSON.stringify(it));
for (const q of [watch, feed]) await pending.act('c1', 'deny', q.id);
const noAllow = [
  ['a command of more than 2000 characters', 'Bash', { command: `echo ${'a'.repeat(2000)}; rm -rf /srv/data` }],
  ['a command of more than 40 lines', 'Bash', { command: `ls${'\n'.repeat(41)}rm -rf /srv/data` }],
  ['a command with a character that turns the text around', 'Bash', { command: 'ls \u202e atad/vrs/ fr- mr' }],
  ['a command with a zero-width character', 'Bash', { command: 'cat /etc/host\u200bname' }],
  ['a command with a carriage return', 'Bash', { command: 'rm -rf /srv/data\rls' }],
  ['a command of Monitor of more than 40 lines', 'Monitor', { command: `ls${'\n'.repeat(41)}rm -rf /srv/data` }],
  ['a file of more than 2000 characters', 'Write', { file_path: '/tmp/x', content: 'x'.repeat(2100) }],
  ['no command at all', 'Bash', {}],
  ['a plan without a text', 'ExitPlanMode', {}],
];
for (const [what, tool, input] of noAllow) {
  const q = question(tool, input);
  it = q.item();
  ok(it.whole === false && it.actions.join() === 'deny' && it.detail.length <= 2000 + 80, `${what}: no Allow in the bell`, `${it.whole} ${it.actions}`);
  r = await pending.act('c1', 'allow', q.id);
  ok(r.ok === false && /not shown in full/.test(r.error) && permissions.has(q.id) && !q.verdict(), `${what}: the server refuses an Allow from the bell too, the question stays open`, r.error);
  r = await pending.act('c1', 'deny', q.id);
  ok(r.ok && q.verdict()?.behavior === 'deny', `${what}: Deny still works`);
}
const hidden = question('Bash', { command: 'ls \u202e x' });
ok(hidden.item().detail === 'ls ⟨U+202E⟩ x', 'a character that does not draw is written out', hidden.item().detail);
permissions.delete(hidden.id);
const write = question('Write', { file_path: '/etc/motd', content: 'hello' });
ok(/\/etc\/motd/.test(write.item().detail) && /hello/.test(write.item().detail) && write.item().whole, 'another tool shows its whole input');
permissions.delete(write.id);
const thePlan = question('ExitPlanMode', {}, { plan: '# Plan\n1. restart x' });
ok(thePlan.item().planReady && thePlan.item().detail === '# Plan\n1. restart x' && thePlan.item().actions.includes('allow'), 'a short plan is shown and can be approved');
permissions.delete(thePlan.id);
const asks = question('AskUserQuestion', { questions: [{ question: 'Which host?' }] });
ok(asks.item().actions.join() === 'deny' && asks.item().whole === undefined, 'a question of Claude: answered on its card, only Deny here');
permissions.delete(asks.id);

// ---- client: fake DOM ----
class El {
  constructor(tag) { this.tag = tag; this.children = []; this.attrs = {}; this.handlers = {}; this._text = ''; this.className = ''; this.disabled = false; this.dataset = {}; this.classList = { toggle: (c, on) => { const s = new Set(this.className.split(/\s+/).filter(Boolean)); (on ?? !s.has(c)) ? s.add(c) : s.delete(c); this.className = [...s].join(' '); }, contains: (c) => this.className.split(/\s+/).includes(c), add: (c) => this.classList.toggle(c, true), remove: (c) => this.classList.toggle(c, false) }; }
  set textContent(v) { this._text = String(v); this.children = []; }
  get textContent() { return this._text + this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join(''); }
  append(...k) { this.children.push(...k); } replaceChildren(...k) { this._text = ''; this.children = k; }
  setAttribute(k, v) { this.attrs[k] = v; } addEventListener(n, f) { (this.handlers[n] ||= []).push(f); }
  querySelectorAll(sel) { const out = []; const walk = (e) => { for (const c of e.children) if (typeof c !== 'string') { if (c.tag === sel) out.push(c); walk(c); } }; walk(this); return out; }
  fire(type, detail) { for (const f of this.handlers[type] || []) f({ isTrusted: true, detail, stopPropagation() {}, target: { closest: () => null } }); }
  // Like a browser: a press and a click, and nothing at all on a button that is off.
  click() { if (this.disabled) return; this.fire('pointerdown', 0); this.fire('click', 1); }
  key() { if (!this.disabled) this.fire('click', 0); }
}
const body = new El('body');
// Partial browser globals: Object.assign sets them like plain assignments, without claiming they are complete.
Object.assign(globalThis, { document: { body, createElement: (t2) => new El(t2), addEventListener() {} }, window: { parent: null } });
globalThis.window.parent = globalThis.window;
Object.assign(globalThis, { location: { search: '', href: '', pathname: '/' }, sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} } });
globalThis.confirm = () => true;
const posts = [];
Object.assign(globalThis, { fetch: async (u, o) => { if (o?.method === 'POST') posts.push({ u, body: JSON.parse(o.body) }); return { ok: true, status: 200, json: async () => (u === '/api/pending' ? { items: [] } : { ok: true }), text: async () => '{"ok":true}' }; } });
const bell = await import('../public/js/bell.js');
bell.startBell({ stream: false });
await new Promise((r2) => setTimeout(r2, 50));
const global = body.children.find((c) => c.className?.includes('bell-button'));
ok(global?.className.includes('global') && !global.className.includes('some'), 'global bell present, quiet without items');
const item = { key: 'full:s1', kind: 'full', conversation: 's1', parent: 'p1', plan: 'steward-1.05', point: 4, title: 'x', text: 'The context is full', context: 140000, since: 1, actions: ['handoff', 'compact', 'further', 'postpone', 'ignore'] };
const perm = { key: 'permission:t1', kind: 'permission', id: 't1', conversation: 's2', parent: 'p1', plan: 'steward-1.05', point: 5, title: 'y', text: 'ls /tmp', since: 2, actions: ['allow', 'deny'] };
bell.bellFeed([item, perm]);
ok(global.className.includes('some') && global.textContent.endsWith('2'), 'counter shows 2', global.textContent);
ok(bell.pendingFor('p1').length === 2 && bell.pendingFor('s1').length === 1 && bell.pendingFor('zzz').length === 0, 'per-chat filter (sub-chat and its parent)');
global.click();
const panel = body.children.find((c) => c.id === 'bell-panel');
const text = panel.textContent;
ok(panel && !panel.className.includes('hidden') && /steward-1\.05 · (item|punt) 4/.test(text) && /(item|punt) 5/.test(text) && /140,000|140\.000/.test(text), 'panel lists plan · item N and what is asked', text.slice(0, 120));
ok(panel.querySelectorAll('button').length === 1 + 5 + 2, 'panel has the action buttons (5 + 2) and a close button');
const compact = panel.querySelectorAll('button').find((b) => /Compact/.test(b.textContent));
const ARMED_MS = 560; // just past ARM_MS of public/js/arming.js
const wait = (ms) => new Promise((r2) => setTimeout(r2, ms));
ok(compact.disabled === true, 'the buttons are off when the panel has just been drawn (#334)');
compact.fire('pointerdown', 0); compact.fire('click', 1); await wait(20);
ok(posts.length === 0, 'a click right after drawing does nothing');
await wait(ARMED_MS);
ok(compact.disabled === false, 'after half a second the buttons work');
compact.click(); await new Promise((r2) => setTimeout(r2, 50));
ok(posts.at(-1)?.u === '/api/pending/act' && posts.at(-1).body.conversation === 's1' && posts.at(-1).body.action === 'compact', 'Compact acts on the right sub-chat', JSON.stringify(posts.at(-1)));
const allow = panel.querySelectorAll('button').find((b) => /Allow|Toestaan/.test(b.textContent));
const sentBefore = posts.length;
allow.key(); await wait(20);
ok(posts.length === sentBefore, 'the keyboard never allows an action');
allow.click(); await wait(50);
ok(posts.at(-1).body.action === 'allow' && posts.at(-1).body.id === 't1' && posts.at(-1).body.conversation === 's2', 'Allow sends the permission id and sub-chat');
bell.bellFeed([perm]);
ok(!/(item|punt) 4/.test(panel.textContent) && global.textContent.endsWith('1'), 'handled item vanishes from panel and counter');
bell.bellFeed([]);
ok(/Nothing is waiting|Er wacht niets/.test(panel.textContent) && !global.className.includes('some'), 'empty list shows the empty text');

// The list moves up when an item is handled: a second tap on the same spot must not answer the next one (#334).
const deed = (n, extra = {}) => ({ key: `permission:${n}`, kind: 'permission', id: n, conversation: 's2', title: 'y', text: { s: 'run command on {m}: {o}', w: { m: 'example.lan', o: `rm ${n}` } }, detail: `rm ${n}`, whole: true, since: 2, actions: ['allow', 'deny'], ...extra });
const buttonOf = (re) => panel.querySelectorAll('button').find((b) => re.test(b.textContent));
bell.bellFeed([deed('one'), deed('two')]); await wait(ARMED_MS);
buttonOf(/Allow|Toestaan/).click(); await wait(20);
bell.bellFeed([deed('two')]);
buttonOf(/Allow|Toestaan/).click(); await wait(20);
ok(posts.at(-1).body.id === 'one', 'double tap on Allow: only the first item is answered', JSON.stringify(posts.at(-1).body));
const early = buttonOf(/Allow|Toestaan/);
early.fire('pointerdown', 0); await wait(ARMED_MS); early.fire('click', 1); await wait(20);
ok(posts.at(-1).body.id === 'one', 'a press that began too early does not count when it ends later');
early.click(); await wait(20);
ok(posts.at(-1).body.id === 'two', 'after half a second the next item can be answered');
bell.bellFeed([deed('two')]);
ok(buttonOf(/Allow|Toestaan/).disabled === false, 'drawing the same list again does not turn the buttons off');
// What is on screen (#313)
bell.bellFeed([deed('lie', { detail: 'rm -rf /srv/data', says: 'Show free disk space' })]);
ok(panel.querySelectorAll('pre')[0]?.textContent === 'rm -rf /srv/data' && /(Claude says|Claude zegt): Show free disk space/.test(panel.textContent), 'the panel shows the command itself and labels the description as text of Claude', panel.textContent.slice(0, 200));
bell.bellFeed([deed('cut', { detail: 'echo aaa', whole: false, actions: ['deny'] })]);
ok(panel.querySelectorAll('pre')[0]?.textContent === 'echo aaa…' && !buttonOf(/Allow|Toestaan/) && buttonOf(/Deny|Weigeren/) && /(Not shown in full|niet volledig getoond)/.test(panel.textContent), 'a cut command: marked as such, no Allow, Deny stays');
bell.bellFeed([]);

// b-client (#60): a permission item whose text is a captionV object ({ s, w }) is translated, not shown as [object Object]
bell.bellFeed([{ ...perm, key: 'permission:t9', id: 't9', text: { s: 'Read {f}', w: { f: '/etc/hosts' } } }]);
ok(/Read \/etc\/hosts|\/etc\/hosts/.test(panel.textContent) && !/object Object/.test(panel.textContent), 'permission text from a captionV object is translated via tv()', panel.textContent.slice(0, 120));
bell.bellFeed([]);

console.log(`${good} OK, ${bad} FAIL`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
