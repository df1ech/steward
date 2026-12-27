// #12 (rest): the main chat sees and answers the permission questions of its work plan sub-chats.
// Real permission socket + real decide() (tool outside FREE_TOOLS, level ask), real routes with owner checks, simulated chat engine.
// Covers lib/workplan/child-go.js (and its wiring in lib/workplan.js, lib/workplan/supervise-routes.js).
// Usage: node bin/test-workplan-go.mjs   (throwaway database, own socket, no network)
import './fixtures/env.mjs';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { tempData, counter, makeUser, chatApp } from './fixtures/harness.mjs';
const tmp = tempData('wp-go');
const plans = path.join(tmp, 'plans');
fs.mkdirSync(plans);
const SOCKET = path.join(tmp, 'run', 'perm.sock');
const env = { STEWARD_WORKPLAN_PARALLEL: '2', STEWARD_PERMISSION: SOCKET, STEWARD_WORKPLANS: plans };
Object.assign(env, { STEWARD_MEASUREMENTS: path.join(tmp, 'metingen.csv'), STEWARD_REPORTS: path.join(tmp, 'reports') });
Object.assign(process.env, env);
delete process.env.STEWARD_SESSION_STOP; delete process.env.STEWARD_SESSION_SERIAL; delete process.env.STEWARD_LIMIT_SINCE;
const { ok, done } = counter();
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

const { db } = await import('../lib/db.js');
const agent = await import('../lib/agent.js');
const W = await import('../lib/workplan.js');
const { config } = await import('../lib/config.js');
const { permissions } = await import('../lib/agent/state.js');
const { default: Fastify } = await import('fastify');
const { routes } = await import('../lib/chat-routes.js');
const SELF = config.self.name;

W.inject({ send: () => {}, stop: async () => true, notifyHA: () => {} });
W.init();
const server = await agent.startPermission({ socket: SOCKET });

const writePlan = (name, header) => fs.writeFileSync(path.join(plans, `${name}.md`), `# Werkplan: ${name}\n\n${header}\n\n- [ ] one\n  Na: geen\n  Last: klein (~0,1 M) · subchat\n  Machines: ${SELF}\n`);
const start = (name, owner) => { const parent = agent.fresh('ask', 'main', '', { owner }); W.start(parent, name); return parent; };
const subOf = (parent) => (W.state(parent)?.active || [])[0]?.sub;
const textsOf = (id) => db.prepare('SELECT text FROM messages WHERE conversation = ?').all(id).map((r) => r.text).join('\n');
// One frame over the permission socket (as bin/permission-mcp.mjs sends it) → promise of the verdict.
let seq = 0;
const askOverSocket = (conversation, tool_name, input) => new Promise((resolve, reject) => {
  const c = net.connect(SOCKET); let buf = '';
  c.on('data', (d) => { buf += d; if (buf.includes('\n')) { c.end(); resolve(JSON.parse(buf).answer); } });
  c.on('error', reject);
  c.write(`${JSON.stringify({ id: ++seq, conversation, tool_name, input, tool_use_id: `tu${seq}` })}\n`);
});
const openOf = (sub) => [...permissions].filter(([, t]) => t.conversation === sub).map(([id]) => id);
const settle = () => sleep(60);

const alice = makeUser(db, 'alice', 'user'), bob = makeUser(db, 'bob', 'user'), boss = makeUser(db, 'boss', 'admin');
const { app: hooked } = await chatApp(); // with the role hook
const plain = Fastify(); // without it: the handlers' own owner check
routes(plain);
await plain.ready();
const req = (app, who, method, url, payload = method === 'GET' ? undefined : {}) => app.inject({ method, url, payload, headers: { origin: 'x', cookie: who.cookie, 'content-type': 'application/json' } });

writePlan('go-a', 'Onbewaakt: nee');
const parent = start('go-a', alice.id);
const sub = subOf(parent);
db.prepare("UPDATE conversations SET level = 'ask' WHERE id = ?").run(sub); // the sub-chat asks for everything
const go = (p = parent) => W.state(p)?.go || [];
const waitingUrl = `/api/conversations/${parent}/workplan/waiting`;
const answerUrl = (s = sub, p = parent) => `/api/conversations/${p}/workplan/sub/${s}/answer`;
const TOOL = 'mcp__other__write_thing'; // not in FREE_TOOLS: only the dialog may allow it

// ---- plan started → status visible in the main chat ----
ok(!!sub && W.state(parent).status === 'running' && go().length === 0, 'plan started: state of the main chat shows a running item and an empty go list');

// ---- the sub-chat waits → the main chat is told, with the full description ----
let verdict1 = /** @type {{ behavior: string, updatedInput?: { target?: string, answers?: Record<string, string> }, message?: string } | null} */ (null);
askOverSocket(sub, TOOL, { target: 'x', secret: 'hunter2', note: 'N'.repeat(50) }).then((v) => { verdict1 = v; });
await settle();
const id1 = openOf(sub)[0];
ok(!!id1 && verdict1 === null, 'a tool outside FREE_TOOLS reaches the dialog (question open in the sub-chat)');
ok(go().length === 1 && go()[0].id === id1 && go()[0].sub === sub && go()[0].point === 1 && /write thing/.test(go()[0].caption), 'the state (SSE workplan event) lists the waiting sub-chat with its action', JSON.stringify(go()[0] || {}).slice(0, 160));
ok(W.state(parent).status === 'waiting_permission', 'the status line of the main chat says waiting (permission)');
ok(/⏸ item 1 is waiting for you: the sub-chat asks permission: \[.*write thing/.test(textsOf(parent)), 'the main chat got a visible system line naming the action', textsOf(parent).split('\n').find((l) => /is waiting for you/.test(l)) || '');
const w1 = (await req(plain, alice, 'GET', waitingUrl)).json();
ok(w1.ok && w1.waiting.length === 1 && /"note"/.test(w1.waiting[0].input) && w1.waiting[0].digest === go()[0].digest, 'the owner reads the full description (input) and gets the digest of the exact action');

// ---- owner checks ----
ok((await req(plain, bob, 'GET', waitingUrl)).statusCode === 403, 'a stranger cannot read the waiting list (403)');
ok((await req(hooked, bob, 'GET', waitingUrl)).statusCode === 404, 'with the role hook a stranger does not even see the chat (404)');
const strange = await req(plain, bob, 'POST', answerUrl(), { id: id1, action: 'allow', expect: go()[0].digest });
ok(strange.statusCode === 403 && openOf(sub).length === 1 && verdict1 === null, 'a stranger cannot answer: 403 and the question is still open');
ok((await req(plain, alice, 'GET', waitingUrl)).statusCode === 200 && (await req(plain, boss, 'GET', waitingUrl)).statusCode === 200, 'owner and admin may read it');
// another chat: a sub-chat that is not an item of this run, and a permission of another chat
writePlan('go-b', 'Onbewaakt: nee');
const parentB = start('go-b', bob.id);
const subB = subOf(parentB);
db.prepare("UPDATE conversations SET level = 'ask' WHERE id = ?").run(subB);
let verdictB = /** @type {{ behavior: string, updatedInput?: { target?: string, answers?: Record<string, string> }, message?: string } | null} */ (null);
askOverSocket(subB, TOOL, { target: 'b' }).then((v) => { verdictB = v; });
await settle();
const idB = openOf(subB)[0];
const cross1 = await req(plain, alice, 'POST', answerUrl(subB, parent), { id: idB, action: 'allow', expect: go(parentB)[0].digest });
const cross2 = await req(plain, alice, 'POST', answerUrl(sub, parent), { id: idB, action: 'allow', expect: go(parentB)[0].digest });
const cross3 = await req(plain, alice, 'POST', answerUrl(subB, parentB), { id: idB, action: 'allow', expect: go(parentB)[0].digest });
ok(cross1.statusCode === 404 && cross2.statusCode === 409 && cross3.statusCode === 403 && verdictB === null, 'a question of another chat cannot be answered through my main chat or by another owner', `${cross1.statusCode}/${cross2.statusCode}/${cross3.statusCode}`);

// ---- a go applies only to the exact action shown ----
const stale = await req(plain, alice, 'POST', answerUrl(), { id: id1, action: 'allow', expect: 'not-the-digest' });
const noExpect = await req(plain, alice, 'POST', answerUrl(), { id: id1, action: 'allow' });
ok(stale.statusCode === 409 && noExpect.statusCode === 409 && openOf(sub).length === 1 && verdict1 === null, 'a go without the digest of the shown action (or with another) is refused; nothing changes');
ok((await req(plain, alice, 'POST', answerUrl(), { id: id1, action: 'maybe', expect: go()[0].digest })).statusCode === 400, 'an unknown answer is a 400');

// ---- go from the main chat → the same path → the sub-chat continues ----
const given = await req(plain, alice, 'POST', answerUrl(), { id: id1, action: 'allow', expect: go()[0].digest });
await settle();
ok(given.statusCode === 200 && verdict1?.behavior === 'allow' && verdict1.updatedInput?.target === 'x', 'allow from the main chat resolves the waiting call of the sub-chat with the original input', JSON.stringify(verdict1).slice(0, 100));
ok(openOf(sub).length === 0 && go().length === 0 && W.state(parent).status === 'running', 'the sub-chat runs on: no question open, go list empty, status running');
const subLine = textsOf(sub);
ok(/Allowed: .*write thing/.test(subLine), 'the sub-chat shows the usual "Allowed:" line (decision path of the dialog)', subLine.split('\n').find((l) => /Allowed/.test(l)) || '');
const sysRow = db.prepare("SELECT details FROM messages WHERE conversation = ? AND text LIKE 'Allowed:%'").get(sub);
ok(!!sysRow && /alice \(from main chat/.test(String(sysRow.details)) && String(sysRow.details).includes(parent), 'audit in the sub-chat line: who, and from which chat', String(sysRow?.details).slice(0, 160));
const ev = db.prepare("SELECT text FROM events WHERE kind = 'permission' AND text LIKE ?").all(`%${sub}%`).map((r) => r.text).join('\n');
ok(/alice \(from main chat .*allowed/.test(ev), 'audit in the events (kind permission)', ev.slice(0, 160));
ok(db.prepare("SELECT 1 FROM events WHERE kind = 'workplan' AND text LIKE '%allowed from the main chat%'").get() !== undefined, 'audit event of the work plan layer');
const log = (await req(plain, alice, 'GET', `/api/conversations/${parent}/workplan/supervisor-log`)).json().log;
ok(log.some((l) => l.action === 'answer-allow' && l.actor === 'user:alice' && l.sub === sub && l.outcome === 'done' && l.ts > 0), 'supervisor log: answer-allow by alice for this sub-chat');
ok(/✓ go given from this chat for item 1 \(alice\)/.test(textsOf(parent)), 'the main chat shows that the go was given');

// ---- the same action through the sub-chat's own route gives the same result (same path) ----
let verdict2 = /** @type {{ behavior: string, updatedInput?: { target?: string, answers?: Record<string, string> }, message?: string } | null} */ (null);
askOverSocket(sub, TOOL, { target: 'y' }).then((v) => { verdict2 = v; });
await settle();
const id2 = openOf(sub)[0];
const own = await req(plain, alice, 'POST', `/api/permission/${id2}`, { allow: true });
await settle();
ok(own.statusCode === 200 && verdict2?.behavior === 'allow' && verdict2.updatedInput?.target === 'y', 'control: the dialog route of the sub-chat resolves the same way');
ok((textsOf(sub).match(/Allowed: .*write thing/g) || []).length === 2, 'both routes write the same "Allowed:" line');

// ---- deny from the main chat, with a reason ----
let verdict3 = /** @type {{ behavior: string, updatedInput?: { target?: string, answers?: Record<string, string> }, message?: string } | null} */ (null);
askOverSocket(sub, TOOL, { target: 'z' }).then((v) => { verdict3 = v; });
await settle();
const id3 = openOf(sub)[0];
const denied = await req(plain, alice, 'POST', answerUrl(), { id: id3, action: 'deny', expect: go()[0].digest, reason: 'use the other host' });
await settle();
ok(denied.statusCode === 200 && verdict3?.behavior === 'deny' && /use the other host/.test(verdict3.message), 'deny from the main chat gives the sub-chat the refusal with the reason', JSON.stringify(verdict3).slice(0, 120));
ok(/Denied: .*write thing/.test(textsOf(sub)) && go().length === 0 && W.state(parent).status === 'running', 'the sub-chat shows "Denied:" and continues');
ok(db.prepare("SELECT 1 FROM wp_supervisor_log WHERE parent = ? AND action = 'answer-deny'").get(parent) !== undefined, 'supervisor log: answer-deny');

// ---- answering twice (main chat and sub-chat at the same time): only one is processed ----
let verdict4 = /** @type {{ behavior: string, updatedInput?: { target?: string, answers?: Record<string, string> }, message?: string } | null} */ (null), count4 = 0;
askOverSocket(sub, TOOL, { target: 'dup' }).then((v) => { verdict4 = v; count4++; });
await settle();
const id4 = openOf(sub)[0], digest4 = go()[0].digest;
const [r1, r2, r3] = await Promise.all([
  req(plain, alice, 'POST', answerUrl(), { id: id4, action: 'allow', expect: digest4 }),
  req(plain, alice, 'POST', `/api/permission/${id4}`, { allow: false }),
  req(plain, alice, 'POST', answerUrl(), { id: id4, action: 'deny', expect: digest4 }),
]);
await settle();
const codes = [r1, r3].map((r) => r.statusCode);
ok(count4 === 1 && verdict4 !== null, 'double answer: the waiting call was resolved exactly once');
ok(codes.filter((c) => c === 200).length + (r2.statusCode === 200 ? 1 : 0) === 1 && codes.every((c) => [200, 409].includes(c)), 'double answer: exactly one 200, the rest are refused (409)', `${codes} / ${r2.statusCode}`);
ok(db.prepare("SELECT COUNT(*) AS n FROM wp_supervisor_log WHERE parent = ? AND action LIKE 'answer-%' AND outcome = 'done' AND detail LIKE '%dup%'").get(parent).n <= 1, 'double answer: at most one done entry in the log');
const late = await req(plain, alice, 'POST', answerUrl(), { id: id4, action: 'allow', expect: digest4 });
ok(late.statusCode === 409 && /no longer exists/.test(late.json().message), 'a late answer to an answered question: 409, "no longer exists"');

// ---- a question of Claude (AskUserQuestion): a go without answers is refused; skipping works ----
// (a plan sub-chat can never ask AskUserQuestion itself; the entry is put in by hand to test the layer)
let verdict5 = /** @type {{ behavior: string, updatedInput?: { target?: string, answers?: Record<string, string> }, message?: string } | null} */ (null);
const id5 = 'q-ask-1';
permissions.set(id5, { conversation: sub, resolve: (a) => { verdict5 = a; }, request: { id: id5, tool: 'AskUserQuestion', caption: 'Question', machine: 'lokaal', time: Date.now(), input: { questions: [{ question: 'Which host?', header: 'Host', multiSelect: false, options: [{ label: 'a', description: '' }, { label: 'b', description: '' }] }] } } });
agent.emit('permission', permissions.get(id5).request);
await settle();
ok(go().some((g) => g.tool === 'AskUserQuestion'), 'a question of Claude is listed as waiting too');
const full5 = (await req(plain, alice, 'GET', waitingUrl)).json().waiting.find((w) => w.id === id5);
ok(full5?.questions?.[0]?.question === 'Which host?', 'the full description of a question carries the questions');
ok((await req(plain, alice, 'POST', answerUrl(), { id: id5, action: 'allow', expect: full5.digest })).statusCode === 400 && verdict5 === null, 'allowing a question without answers is refused');
const answered = await req(plain, alice, 'POST', answerUrl(), { id: id5, action: 'allow', expect: full5.digest, answers: { 'Which host?': 'b' } });
await settle();
ok(answered.statusCode === 200 && verdict5?.behavior === 'allow' && verdict5.updatedInput?.answers?.['Which host?'] === 'b', 'the question is answered from the main chat through the same path');

// ---- an item that is finished / a plan that is not running: nothing to answer ----
await W.stop(parent);
const afterStop = await req(plain, alice, 'POST', answerUrl(), { id: id4, action: 'allow', expect: digest4 });
ok([404, 409].includes(afterStop.statusCode), 'after the plan has stopped nothing can be answered (404/409)', String(afterStop.statusCode));
// ---- unattended: nobody answers, permissions are denied automatically and the main chat is told ----
writePlan('go-u', 'Onbewaakt: ja');
const parentU = start('go-u', alice.id);
const subU = subOf(parentU);
db.prepare("UPDATE conversations SET level = 'ask' WHERE id = ?").run(subU);
const verdictU = await askOverSocket(subU, TOOL, { target: 'u' });
await settle();
ok(verdictU?.behavior === 'deny' && /unattended/.test(verdictU.message), 'unattended plan: the permission is still denied automatically');
ok(go(parentU).length === 0 && /denied automatically \(nobody to answer in an unattended run\)/.test(textsOf(parentU)), 'unattended plan: nothing waits for a go and the main chat is told about the denial');
await W.stop(parentU); await W.stop(parentB);
// ---- the whole action or no "Allow" (#703): the list says so, and the server refuses all the same ----
{
  writePlan('go-w', 'Onbewaakt: nee');
  const main = start('go-w', alice.id), item = subOf(main);
  db.prepare("UPDATE conversations SET level = 'ask' WHERE id = ?").run(item);
  const RLO = '\u202e';
  const CASES = [
    ['a short command', 'Bash', { command: 'rm /tmp/x' }, true],
    ['a command cut off behind 8000 characters', 'Bash', { command: `echo ${'a'.repeat(9000)}; rm -rf /srv/data` }, false],
    ['a right-to-left override', 'Bash', { command: `ls ${RLO}x` }, false],
    ['a zero-width space', TOOL, { note: 'a\u200bb' }, false],
    ['a tag character', TOOL, { note: 'a\u{e0041}b' }, false],
    ['a C1 control character', TOOL, { note: 'a\u0085b' }, false],
    ['a masked secret: the value is left out on purpose', 'Bash', { command: 'sshpass -p Sup3rSecretPw9 ssh host true' }, true],
    ['a masked secret in quotes', 'Bash', { command: 'sshpass -p "Sup3rSecretPw9" ssh host true' }, true],
    ['a second command inside the masked value', 'Bash', { command: 'TOKEN="Sup3rSecretPw9 $(rm -rf /srv/data)" true' }, false],
    ['a second command behind a quote that is none', 'Bash', { command: 'TOKEN=\\"Sup3rSecretPw9 rm -rf /srv/data\\"' }, false],
    ['a masked value without a blank that runs something', 'Bash', { command: `TOKEN=Sup3rSecretPw9$(rm\${IFS}-rf\${IFS}/srv/data) true` }, false],
    ['a private key that is never closed', 'Bash', { command: 'echo "-----BEGIN PRIVATE KEY-----"\nrm -rf /srv/data' }, false],
    ['a plan longer than the input limit but shown whole', 'ExitPlanMode', { plan: 'step\n'.repeat(2500) }, true],
    ['a plan cut off behind 20000 characters', 'ExitPlanMode', { plan: 'x'.repeat(21000) }, false],
    ['a plan with a hidden character', 'ExitPlanMode', { plan: `step ${RLO}one` }, false],
  ];
  for (const [name, tool, input, whole] of CASES) {
    let verdict = /** @type {any} */ (null);
    db.prepare('UPDATE conversations SET level = ? WHERE id = ?').run(tool === 'ExitPlanMode' ? 'plan' : 'ask', item);
    askOverSocket(item, tool, input).then((v) => { verdict = v; });
    await settle();
    const id = openOf(item)[0];
    const w = (await req(plain, alice, 'GET', `/api/conversations/${main}/workplan/waiting`)).json().waiting?.find((x) => x.id === id);
    ok(!!w && w.whole === whole, `${name}: the list says ${whole ? 'whole' : 'not whole'}`, JSON.stringify(w ?? {}).slice(0, 160));
    const shown = `${w?.input}${w?.plan ?? ''}${w?.caption}`;
    ok(!/[\u202e\u200b\u0085\u{e0041}]/u.test(shown) && !shown.includes('Sup3rSecretPw9'), `${name}: no hidden character or secret in the list`);
    const a = await req(plain, alice, 'POST', answerUrl(item, main), { id, action: 'allow', expect: w?.digest });
    ok(a.statusCode === (whole ? 200 : 409) && (whole || (openOf(item).includes(id) && verdict === null)), `${name}: allowing from the main chat is ${whole ? 'accepted' : 'refused and the question stays'}`, a.body.slice(0, 160));
    if (!whole) {
      const d = await req(plain, alice, 'POST', answerUrl(item, main), { id, action: 'deny', expect: w?.digest });
      await settle();
      ok(d.statusCode === 200 && verdict?.behavior === 'deny', `${name}: denying works`, d.body.slice(0, 160));
    }
    await settle();
  }
}

server.close?.();
done();
