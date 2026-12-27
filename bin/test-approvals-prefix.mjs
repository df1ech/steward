#!/usr/bin/env node
// Prefix rules (#83, lib/agent/approvals-prefix.js): "always allow commands that start with …" in one chat. A prefix
// rule only frees a command that the read-only analysis already calls reading, on one certain machine, and never
// through chaining, substitution, redirection, here-docs, assignments, env or a re-entering command. Every case below
// is tested twice: with a stored rule whose prefix matches the command (it must still ask), and as a new rule for that
// very request (it must be refused). Then the same over the real permission socket.
// Usage: node bin/test-approvals-prefix.mjs   (throwaway database, own permission socket, no network)
import './fixtures/env.mjs';
import path from 'node:path';
import net from 'node:net';
import { tempData, counter } from './fixtures/harness.mjs';

const { ok, done } = counter();
const SOCKET = path.join(tempData('approvals-prefix'), 'run', 'perm.sock');
process.env.STEWARD_PERMISSION = SOCKET; // before lib/ is imported: never the live socket
const [{ db }, agent, rules, px, { targetMachine }, { denies, isStandingRule }] = await Promise.all(
  ['../lib/db.js', '../lib/agent.js', '../lib/agent/rules.js', '../lib/agent/approvals-prefix.js', '../lib/target.js', '../lib/roles.js'].map((m) => import(m)));
const server = await agent.startPermission({ socket: SOCKET });

let seq = 0;
const denyDialog = (q) => agent.decision(q.id, false, null, 'test');
/**
 * One request over the permission socket. The dialog (if one opens for this chat) is answered by answer(request);
 * → the behavior ('allow' | 'deny') when decided at once, or { asked: request, behavior } after a dialog.
 * @param {string} conversation @param {string} toolName @param {object} input @param {(q: any) => unknown} [answer]
 * @returns {Promise<any>}
 */
function verdict(conversation, toolName, input, answer = denyDialog) {
  let dialog = null;
  const stop = agent.subscribe((e) => {
    if (e.kind !== 'permission' || e.data.conversation !== conversation || dialog) return;
    dialog = e.data;
    setImmediate(() => answer(dialog));
  });
  const socket = net.connect(SOCKET);
  socket.write(JSON.stringify({ id: ++seq, conversation, tool_name: toolName, input }) + '\n');
  return new Promise((resolve, reject) => {
    let text = '';
    socket.on('error', (err) => { stop(); reject(err); });
    socket.on('data', (chunk) => {
      text += chunk;
      const end = text.indexOf('\n');
      if (end < 0) return;
      stop();
      socket.end();
      const { behavior } = JSON.parse(text.slice(0, end)).answer;
      resolve(dialog ? { asked: dialog, behavior } : behavior);
    });
  });
}
const plainVerdict = async (conversation, toolName, input) => { const v = await verdict(conversation, toolName, input); return typeof v === 'string' ? v : 'ask'; };

const bash = (command) => ({ command });
const machineOf = (command) => targetMachine('Bash', bash(command));
const LOCAL_M = machineOf('git status');
const chat = agent.fresh('ask', '');
const store = (prefix, machine = LOCAL_M, conversation = chat) => db.prepare('INSERT OR IGNORE INTO approval_prefix_rules (conversation, machine, prefix, created) VALUES (?, ?, ?, ?)').run(conversation, machine, prefix, Date.now());
const toolRequest = (tool, input) => ({ tool, input, machine: targetMachine(tool, input) });
const request = (command) => toolRequest('Bash', bash(command));
const refusedAsRule = (command, prefix) => { try { px.addPrefixRule(chat, request(command), prefix); return false; } catch { return true; } };

ok(rules.adjustable(LOCAL_M), 'the local machine is a certain target', LOCAL_M);

// ---------- what may match ----------
store('git status');
store('ls');
ok(!!px.allowedByPrefix(chat, 'Bash', bash('git status -s'), LOCAL_M), 'rule "git status" frees "git status -s"');
ok(!!px.allowedByPrefix(chat, 'Bash', bash('ls -la /etc'), LOCAL_M), 'rule "ls" frees "ls -la /etc"');
ok(!px.allowedByPrefix(chat, 'Bash', bash('git statusx'), LOCAL_M), 'token boundary: "git status" does not match "git statusx"');
ok(!px.allowedByPrefix(chat, 'Bash', bash('lsblk'), LOCAL_M), 'token boundary: "ls" does not match "lsblk"');
store('ls -l');
db.prepare("DELETE FROM approval_prefix_rules WHERE prefix = 'ls'").run();
ok(!px.allowedByPrefix(chat, 'Bash', bash('ls -la'), LOCAL_M), 'token boundary: "ls -l" does not match "ls -la"');
ok(!px.allowedByPrefix(chat, 'Bash', bash('git log'), LOCAL_M), 'a prefix only frees what starts with it ("git status" ≠ "git log")');

// ---------- never: writing through options or non-reading commands ----------
const WRITING = [
  ['git diff --output=/tmp/x', 'git diff'], ['git log --output=/tmp/x', 'git'], ['git -c core.pager=less status', 'git'],
  ['git -c alias.x=!rm status', 'git'], ['find . -delete', 'find'], ['find . -fprint /tmp/x', 'find'],
  ['find . -fprintf /tmp/x %p', 'find'], ['find . -fprint0 /tmp/x', 'find'], ['find . -fls /tmp/x', 'find'],
  ['find . -exec rm +', 'find'], ['find . -execdir rm +', 'find'], ['find . -ok rm +', 'find'],
  ['sed -i s/a/b/ /etc/hosts', 'sed'], ['sort -o /tmp/out /etc/hosts', 'sort'], ['sort --output=/tmp/out /etc/hosts', 'sort'],
  ['curl -o /tmp/x http://example.com', 'curl'], ['curl http://example.com', 'curl'], ['tee /tmp/x', 'tee'],
  ['rm -rf /tmp/x', 'rm'], ['cp /etc/hosts /tmp/x', 'cp'], ['uniq in.txt out.txt', 'uniq'], ['date -s 2020-01-01', 'date'],
  ['systemctl restart steward', 'systemctl'], ['ip link set eth0 down', 'ip'],
];
for (const [cmd, prefix] of WRITING) {
  store(prefix);
  ok(!px.allowedByPrefix(chat, 'Bash', bash(cmd), LOCAL_M), `stored rule "${prefix}" does not free: ${cmd}`);
  ok(refusedAsRule(cmd, prefix), `no new rule "${prefix}" for: ${cmd}`);
}

// ---------- never: chaining, substitution, redirection, here-docs, assignments, env, re-entering ----------
const SHAPES = [
  ['git status\nrm -rf /tmp/x', 'git status', 'newline'], ['git status; rm -rf /tmp/x', 'git status', ';'],
  ['git status & rm -rf /tmp/x', 'git status', '&'], ['git status && rm -rf /tmp/x', 'git status', '&&'],
  ['git status || rm -rf /tmp/x', 'git status', '||'], ['git status | cat', 'git status', '| into a reader'],
  ['git status | tee /tmp/x', 'git status', '| into a writer'], ['git status `rm -rf /tmp/x`', 'git status', 'backticks'],
  ['git status $(rm -rf /tmp/x)', 'git status', '$('], ['git status \u0024{HOME}', 'git status', '\u0024{'],
  ['git status $HOME', 'git status', '$VAR'], ['diff <(ls) /etc/hosts', 'diff', '<('], ['ls >(cat)', 'ls', '>('],
  ['cat < /etc/hosts', 'cat', '<'], ['ls > /tmp/x', 'ls', '>'], ['ls >> /tmp/x', 'ls', '>>'], ['ls 2>/tmp/x', 'ls', '2>'],
  ['cat <<EOF\nx\nEOF', 'cat', 'here-doc'], ['cat <<<x', 'cat', 'here-string'],
  ['VAR=1 git status', 'VAR=1', 'leading VAR='], ['VAR=1 git status', 'git', 'leading VAR= (rule on git)'],
  ['env git status', 'env', 'env'], ['env PAGER=x git status', 'env', 'env with assignment'],
  ["sh -c 'git status'", 'sh', 'sh -c'], ["bash -c 'git status'", 'bash', 'bash -c'], ['eval git status', 'eval', 'eval'],
  ['xargs ls', 'xargs', 'xargs'], ['find . -exec ls +', 'find', '-exec'], ['sudo git status', 'sudo', 'sudo'],
  ['sudo -u root ls', 'sudo', 'sudo -u'], ['timeout 5 ls', 'timeout', 'timeout'], ['exec ls', 'exec', 'exec'],
  ['nohup ls', 'nohup', 'nohup'], ["python3 -c 'print(1)'", 'python3', 'interpreter'], ['git status \\\nrm', 'git status', 'line continuation'],
  ['(git status)', 'git status', 'subshell'], ['{ git status; }', 'git status', 'group'], ["git status 'a;b'", 'git status', 'quoted ;'],
];
for (const [cmd, prefix, what] of SHAPES) {
  store(prefix);
  ok(!px.allowedByPrefix(chat, 'Bash', bash(cmd), machineOf(cmd)) && !px.allowedByPrefix(chat, 'Bash', bash(cmd), LOCAL_M), `stored rule "${prefix}" does not free (${what}): ${JSON.stringify(cmd)}`);
  ok(refusedAsRule(cmd, prefix), `no new rule "${prefix}" (${what})`);
  ok(px.proposePrefix(chat, 'Bash', bash(cmd), machineOf(cmd)) === null, `no prefix proposed (${what})`);
}

// ---------- never: other tools, uncertain targets, read-only machine rule ----------
store('/tmp/x.txt');
for (const [tool, input] of [['Write', { file_path: '/tmp/x.txt', content: 'x' }], ['Edit', { file_path: '/tmp/x.txt', old_string: 'a', new_string: 'b' }],
  ['Read', { file_path: '/tmp/x.txt' }], ['mcp__proxmox__run', { command: 'git status' }], ['NotebookEdit', { notebook_path: '/tmp/x.txt' }]]) {
  ok(!px.allowedByPrefix(chat, tool, input, targetMachine(tool, input)), `never for tool ${tool}`);
  ok(px.proposePrefix(chat, tool, input, targetMachine(tool, input)) === null, `no prefix proposed for tool ${tool}`);
  try { px.addPrefixRule(chat, toolRequest(tool, input), 'git'); ok(false, `no rule for tool ${tool}`); } catch { ok(true, `no rule for tool ${tool}`); }
}
const INTERNET = 'ssh evil.example.com uptime';
store('ssh evil.example.com uptime', machineOf(INTERNET));
ok(!rules.adjustable(machineOf(INTERNET)) && !px.allowedByPrefix(chat, 'Bash', bash(INTERNET), machineOf(INTERNET)), 'never for an uncertain target (internet host)');
ok(refusedAsRule(INTERNET, 'ssh evil.example.com uptime'), 'no new rule for an uncertain target');
const TWO = 'ssh workstation uptime; ssh pve uptime';
ok(refusedAsRule(TWO, 'ssh workstation uptime'), 'no rule for a command on two machines');

const REMOTE = 'ssh workstation uptime';
const WS = machineOf(REMOTE);
const readRuled = agent.fresh('ask', '');
rules.setRules(readRuled, { [WS]: 'read' });
store('ssh workstation uptime', WS, readRuled);
ok(!px.allowedByPrefix(readRuled, 'Bash', bash(REMOTE), WS), "never on a machine with rule 'read' (stored rule ignored)");
try { px.addPrefixRule(readRuled, request(REMOTE), 'ssh workstation uptime'); ok(false, "no new rule on a machine with rule 'read'"); } catch { ok(true, "no new rule on a machine with rule 'read'"); }
ok(px.proposePrefix(readRuled, 'Bash', bash(REMOTE), WS) === null, "no prefix proposed on a machine with rule 'read'");

// ---------- the prefix itself ----------
ok(refusedAsRule('git status -s', 'git log'), 'a new rule must be a word prefix of this command');
ok(refusedAsRule('git status -s', 'git stat'), 'a new rule must end on a word boundary');
ok(refusedAsRule('git status -s', 'git status;rm'), 'a prefix with a shell character is refused');
ok(refusedAsRule('git status -s', ''), 'an empty prefix is refused');
ok(px.proposePrefix(chat, 'Bash', bash('git status -s'), LOCAL_M) === 'git status', 'proposal: command + sub-command');
ok(px.proposePrefix(chat, 'Bash', bash('ls -la /etc'), LOCAL_M) === 'ls', 'proposal: just the command before an option');
ok(px.proposePrefix(chat, 'Bash', bash('ssh workstation systemctl status nginx'), WS) === 'ssh workstation systemctl status', 'proposal behind ssh: up to the remote sub-command');
ok(px.proposePrefix(chat, 'Bash', bash('ssh workstation sudo ls'), WS) === null, 'behind ssh: sudo in command position refuses');
ok(px.proposePrefix(chat, 'Bash', bash('ssh workstation bash -c ls'), WS) === null, 'behind ssh: a shell in command position refuses');

// ---------- over the permission socket ----------
{
  const live = agent.fresh('ask', '');
  const first = await verdict(live, 'Bash', bash('git status -s'), (q) => agent.decision(q.id, true, 'prefix', 'test', { prefix: q.prefix }));
  ok(first.asked?.prefix === 'git status' && first.behavior === 'allow', 'the dialog proposes "git status" and allowing with rule prefix works', JSON.stringify(first.asked?.prefix));
  ok(px.listPrefixRules(live).length === 1 && px.listPrefixRules(live)[0].prefix === 'git status', 'the rule is stored for this chat');
  ok(await plainVerdict(live, 'Bash', bash('git status --short')) === 'allow', 'the next "git status …" runs without asking');
  ok(await plainVerdict(live, 'Bash', bash('git status; rm -rf /tmp/x')) === 'ask', 'chained after the prefix: asks again');
  ok(await plainVerdict(live, 'Bash', bash('git diff --output=/tmp/x')) === 'ask', 'another git command: asks');
  ok(await plainVerdict(agent.fresh('ask', ''), 'Bash', bash('git status')) === 'ask', 'the rule does not leak into another chat');
  let threw = false;
  const bad = await verdict(live, 'Bash', bash('git log -1'), (q) => {
    try { agent.decision(q.id, true, 'prefix', 'test', { prefix: 'git status' }); } catch { threw = true; }
    agent.decision(q.id, false, null, 'test');
  });
  ok(threw && bad.behavior === 'deny', 'a prefix that is not the start of the asked command throws and the question stays open');
  agent.setLevel(live, 'ask');
  ok(px.listPrefixRules(live).length === 0, 'back to Strict clears the prefix rules');
  px.addPrefixRule(live, request('git status'), 'git status');
  agent.clearRules(live);
  ok(px.listPrefixRules(live).length === 0, 'clearing the rules clears the prefix rules');
  px.addPrefixRule(live, request('git status'), 'git status');
  const id = px.listPrefixRules(live)[0].id;
  ok(!px.removePrefixRule(chat, id) && px.removePrefixRule(live, id), 'a prefix rule can only be removed through its own chat');
}
{
  // Level 'read' does not free ssh reads; a prefix rule on that machine does, a write behind it does not.
  const r = agent.fresh('read', '');
  ok(await plainVerdict(r, 'Bash', bash(REMOTE)) === 'ask', "level 'read': an ssh read still asks without a rule");
  px.addPrefixRule(r, request(REMOTE), 'ssh workstation uptime');
  ok(await plainVerdict(r, 'Bash', bash(REMOTE)) === 'allow', "level 'read' + prefix rule: that ssh read runs");
  ok(await plainVerdict(r, 'Bash', bash('ssh workstation uptime > /tmp/x')) === 'ask', 'a redirection behind the ssh prefix asks');
}

// ---------- roles ----------
ok(!isStandingRule('prefix'), 'a prefix rule is not a free rule (it only frees reading)');
ok(denies({ role: 'user' }, 'POST', '/api/permission/:id', { rule: 'prefix' }) === null, 'a user may make a prefix rule in their own chat');
ok(denies({ role: 'user' }, 'POST', '/api/permission/:id', { rule: 'machine' }) !== null, 'a machine rule still needs the admin role (unchanged)');

// ---------- routes: only the owner of the chat (or an admin) ----------
{
  const { makeUser, chatApp } = await import('./fixtures/harness.mjs');
  const { app } = await chatApp();
  const owner = makeUser(db, 'owner', 'user'), other = makeUser(db, 'other', 'user'), boss = makeUser(db, 'boss', 'admin');
  const own = agent.fresh('ask', '');
  agent.setOwner(own, owner.id);
  px.addPrefixRule(own, request('git status'), 'git status');
  const rid = px.listPrefixRules(own)[0].id;
  const call = (who, method, url) => app.inject({ method, url, headers: { cookie: who.cookie }, remoteAddress: '127.0.0.1' });
  let r = await call(owner, 'GET', `/api/conversations/${own}/prefix-rules`);
  ok(r.statusCode === 200 && JSON.parse(r.body).rules.length === 1, 'the owner lists the prefix rules of their chat', r.body);
  r = await call(other, 'GET', `/api/conversations/${own}/prefix-rules`);
  ok(r.statusCode === 404 && !r.body.includes('git status'), "another user cannot list them (404, like a chat that does not exist)", String(r.statusCode));
  r = await call(other, 'DELETE', `/api/conversations/${own}/prefix-rules/${rid}`);
  ok(r.statusCode === 404 && px.listPrefixRules(own).length === 1, 'another user cannot remove them', String(r.statusCode));
  r = await call(boss, 'GET', `/api/conversations/${own}/prefix-rules`);
  ok(r.statusCode === 200, 'an admin may list them');
  r = await call(owner, 'DELETE', `/api/conversations/${own}/prefix-rules/${rid}`);
  ok(r.statusCode === 200 && px.listPrefixRules(own).length === 0, 'the owner removes a rule');
  await app.close();
}

await server.close();
done();
