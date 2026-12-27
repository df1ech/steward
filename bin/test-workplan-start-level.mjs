// The permission level a work plan starts with (#309, #308): the choice of the start popup goes through the same routes
// as in the browser and reaches the first sub-chats; who may choose what; the "Level:" header of a plan file, which can
// lower the level but never raise it. On a temporary database with a simulated chat engine (no CLI).
// Usage: node bin/test-workplan-start-level.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { chatApp, counter, makeUser, tempData } from './fixtures/harness.mjs';

const tmp = tempData('wp-start-level');
const plans = path.join(tmp, 'plans');
fs.mkdirSync(plans);
Object.assign(process.env, { STEWARD_PERMISSION: path.join(tmp, 'p.sock'), STEWARD_WORKPLANS: plans, STEWARD_REPORTS: path.join(tmp, 'reports'),
  STEWARD_MEASUREMENTS: path.join(tmp, 'measurements.csv'), STEWARD_WORKPLAN_PARALLEL: '2' });
for (const k of ['STEWARD_SESSION_STOP', 'STEWARD_SESSION_SERIAL', 'STEWARD_LIMIT_SINCE']) delete process.env[k];
const { ok, done } = counter();

const { app, db, agent } = await chatApp();
const W = await import('../lib/workplan.js');
const { lintText, parsePlan } = await import('../lib/workplan/plan.js');
const { fixedRules, levelOf, rulesOf, setFixedRules, setRules } = await import('../lib/agent/rules.js');
const { call, turnListeners } = await import('../lib/agent/state.js');
const { keep } = await import('../lib/agent/messages.js');
(await import('../lib/agent/rule-seal.js')).sealPermissions(); // as server.js does: a write past the seal would show up here as Strict
W.inject({ send: () => {}, stop: async () => true, notifyHA: () => {} });
W.init();

const boss = makeUser(db, 'boss', 'admin'), eva = makeUser(db, 'eva', 'user');
const req = async (u, method, url, payload = undefined) => { const r = await app.inject({ method, url, payload, headers: { cookie: u.cookie } }); return { code: r.statusCode, body: JSON.parse(r.body || '{}') }; };
const planFile = (name, header = '', machines = 'Proxmox-host') => fs.writeFileSync(path.join(plans, `${name}.md`),
  `# Work plan: ${name}\n\n${header}\n\n${['one', 'two', 'three'].map((t, i) => `- [ ] ${t}\n  After: ${i === 2 ? '1' : 'none'}\n  Load: medium (~1 M) · subchat\n  Machines: ${machines}\n`).join('')}`);
const subOf = (parent, n) => W.state(parent)?.active.find((a) => a.point === n)?.sub;
const lines = (id) => db.prepare("SELECT text FROM messages WHERE conversation = ? AND role = 'system' ORDER BY id").pluck().all(id);
// Opened from the work plan panel, then the choice of the popup: PATCH with the level and the rules, POST that starts.
async function fromPanel(user, name, choice) {
  const { body } = await req(user, 'POST', `/api/workplan-panel/${name}.md/start`);
  const before = levelOf(body.id);
  const access = await req(user, 'PATCH', `/api/conversations/${body.id}`, choice);
  const start = access.code === 200 ? await req(user, 'POST', `/api/conversations/${body.id}/workplan`, { name }) : { code: 0 };
  return { id: body.id, before, access, start };
}

{
  planFile('free');
  const p = await fromPanel(boss, 'free', { level: 'all', rules: {}, workplanAccess: 'step' });
  ok(p.before === 'read' && p.start.code === 200, 'a plan from the panel opens on the default level and starts after the popup', `${p.before} ${p.start.code}`);
  ok(levelOf(p.id) === 'all' && [1, 2].every((n) => levelOf(subOf(p.id, n)) === 'all'), '#309 Everything free from the popup: the first items start on it');
  keep(subOf(p.id, 1), 'assistant', 'RESULT: done ok');
  call(turnListeners, subOf(p.id, 1), { status: 'done', stopped: false, intern: false, full: null });
  ok(levelOf(subOf(p.id, 3)) === 'all', '#308 the next item starts on it as well, without a question');
  ok(lines(p.id).some((t) => /Access for this work plan: EVERYTHING FREE/.test(t)), '#309 a line in the main chat names the level', lines(p.id).filter((t) => /Access/.test(t)).join('|'));
}
{
  planFile('strict');
  const p = await fromPanel(boss, 'strict', { level: 'ask', rules: { 'Proxmox-host': 'free' }, workplanAccess: 'all' });
  ok(levelOf(p.id) === 'ask' && rulesOf(p.id)['Proxmox-host'] === 'free' && levelOf(subOf(p.id, 1)) === 'ask' && rulesOf(subOf(p.id, 1))['Proxmox-host'] === 'free', '#309 Strict with a free machine: both reach the items', JSON.stringify(rulesOf(p.id)));
  ok(lines(p.id).some((t) => /\(everything the plan needs\): level strict.*free: Proxmox-host/.test(t)), '#309 the line names the level and the machines', lines(p.id).filter((t) => /Access/.test(t)).join('|'));
}
{
  const chat = agent.fresh('ask', '', '', { owner: boss.id });
  setRules(chat, { workstation: 'read' });
  await req(boss, 'PATCH', `/api/conversations/${chat}`, { level: 'ask', rules: { 'Proxmox-host': 'read' }, workplanAccess: 'tuned' });
  ok(JSON.stringify(rulesOf(chat)) === '{"workstation":"read","Proxmox-host":"read"}', 'the level the chat already has changes nothing: its other rules stay', JSON.stringify(rulesOf(chat)));
  const bad = [[{ level: 'plan', rules: {}, workplanAccess: 'step' }, 'plan mode'], [{ level: 'nonsense', rules: {}, workplanAccess: 'step' }, 'an unknown level'], [{ level: 'all', rules: {}, workplanAccess: 'nonsense' }, 'an unknown choice'], [{ level: 'all', rules: { nosuchbox: 'free' }, workplanAccess: 'all' }, 'an unknown machine']];
  for (const [body, name] of bad) {
    const r = await req(boss, 'PATCH', `/api/conversations/${chat}`, body);
    ok(r.code === 400 && levelOf(chat) === 'ask', `the popup cannot send ${name}, and then nothing changes`, `${r.code} ${levelOf(chat)}`);
  }
}
{
  planFile('user');
  const p = await fromPanel(eva, 'user', { level: 'all', rules: {}, workplanAccess: 'step' });
  ok(p.access.code === 403 && levelOf(p.id) !== 'all', '#309 Everything free needs the admin role', `${p.access.code} ${levelOf(p.id)}`);
  const q = await fromPanel(eva, 'user', { level: 'ask', rules: { 'Proxmox-host': 'read' }, workplanAccess: 'tuned' });
  ok(q.start.code === 200 && levelOf(subOf(q.id, 1)) === 'ask', '#309 a user can choose Strict', `${q.start.code}`);
}
{
  setFixedRules(['Proxmox-host']);
  planFile('info', 'Level: everything free\nUnattended: yes');
  const { body } = await req(boss, 'GET', '/api/workplans/info');
  ok(body.level === 'all' && body.unattended === true && body.machines.machines[0].fixed === true, 'the popup hears the level the plan asks for, that it runs unattended and which machine a fixed rule frees', JSON.stringify(body.machines));
  setFixedRules([]);
  ok(fixedRules().length === 0, 'fixed rules restored');
}

// ---------- the "Level:" header ----------
{
  const level = (line) => parsePlan(`# p\n${line}\n\n- [ ] x\n`).level;
  const known = [['Level: strict', 'ask'], ['Niveau: Streng', 'ask'], ['Level: read-only free', 'read'], ['Niveau: lezen vrij.', 'read'], ['Level: Everything free', 'all'], ['Niveau: alles vrij', 'all'], ['Total: ~1 M', null], ['Level: root', 'invalid'], ['Level: constructor', 'invalid']];
  for (const [line, want] of known) ok(level(line) === want, `"${line}" → ${want}`, String(level(line)));
  ok(lintText('# p\nLevel: root\n\n- [ ] x\n  After: none\n  Load: small (~1 M)\n  Machines: none\n').some((e) => /"Level:" header/.test(e.message)), 'an unknown level is an error of the plan');
}
{
  const openFrom = (level, name) => { const src = agent.fresh(level, 'auto', '', { owner: boss.id }); return W.openNew(src, name, { accessQuestion: true, owner: boss.id }).id; };
  const asks = (id) => db.prepare("SELECT COUNT(*) FROM messages WHERE conversation = ? AND details LIKE '%\"accessQuestion\":true%'").pluck().get(id) > 0;
  planFile('up', 'Unattended: yes\nLevel: everything free', 'none');
  const up = openFrom('read', 'up');
  ok(!W.state(up) && levelOf(up) === 'read' && asks(up), 'an unattended plan that asks for more than its chat has waits for the popup; the level stays', `${levelOf(up)} ${asks(up)}`);
  ok(lines(up).some((t) => /asks for the permission level "EVERYTHING FREE/.test(t)), '... with a line that says why');
  planFile('down', 'Unattended: yes\nLevel: read-only free', 'Proxmox-host (read)');
  const down = openFrom('all', 'down');
  ok(!!W.state(down) && levelOf(down) === 'read' && levelOf(subOf(down, 1)) === 'read', 'an unattended plan that asks for less starts by itself on that level', levelOf(down));
  planFile('same', 'Unattended: yes\nLevel: everything free');
  const equal = openFrom('all', 'same');
  ok(!!W.state(equal) && levelOf(subOf(equal, 1)) === 'all', 'the level the chat has: it starts by itself');
  planFile('narrow', 'Unattended: yes\nLevel: strict');
  const narrow = openFrom('all', 'narrow');
  ok(!W.state(narrow) && asks(narrow), 'a stricter level that its items cannot work with: the popup, not a row of refused questions');
}
{
  // The label of "allow everything" in the permission dialog (#308): in the main chat and an item of a running plan.
  planFile('label', '', 'none');
  const p = await fromPanel(boss, 'label', { level: 'ask', rules: {}, workplanAccess: 'step' });
  const { default: net } = await import('node:net');
  const server = await agent.startPermission({ socket: process.env.STEWARD_PERMISSION });
  const requests = [];
  agent.subscribe((e) => { if (e.kind === 'permission') requests.push(e.data); });
  const askIn = async (conversation) => {
    const n = requests.length, c = net.connect(process.env.STEWARD_PERMISSION);
    c.write(`${JSON.stringify({ id: n + 1, conversation, tool_name: 'Bash', input: { command: 'rm -f /srv/x' } })}\n`);
    for (let i = 0; i < 200 && requests.length === n; i++) await new Promise((r) => setTimeout(r, 10));
    const r = requests[n];
    agent.decision(r.id, false, null, 'test');
    c.end();
    return r.workplan;
  };
  const other = agent.fresh('ask', '');
  ok(JSON.stringify(await askIn(subOf(p.id, 1))) === '{"name":"label","point":1}', '#308 a question of an item names the plan', JSON.stringify(requests.at(-1)?.workplan));
  ok(JSON.stringify(await askIn(p.id)) === '{"name":"label"}' && await askIn(other) === undefined, '#308 so does one of the main chat; one of another chat does not');
  await server.close();
}
done();
