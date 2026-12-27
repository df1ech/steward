#!/usr/bin/env node
// Guards that no test saw when they were broken on purpose (#468): /api/me and a half session, the session length per
// network, rules for a target outside the machine list, the chat filter when open questions are released, and setting
// the clock as a read.
// Usage: node bin/test-guard-gaps.mjs   (throwaway database, own permission socket, fastify.inject)
import './fixtures/env.mjs';
import path from 'node:path';
import net from 'node:net';
import { tempData, counter, makeUser } from './fixtures/harness.mjs';

const tmp = tempData('guard-gaps');
const SOCKET = path.join(tmp, 'run', 'perm.sock');
process.env.STEWARD_PERMISSION = SOCKET;
const { ok, done } = counter();

const { db, setSetting } = await import('../lib/db.js');
const auth = await import('../lib/auth.js');
const agent = await import('../lib/agent.js');
const t = await import('../lib/target.js');
const { default: Fastify } = await import('fastify');

// ---- /api/me: only a full session (password and second factor) gets an answer
const app = Fastify();
auth.routes(app);
await app.ready();
const me = (cookie) => app.inject({ method: 'GET', url: '/api/me', headers: cookie ? { cookie } : {}, remoteAddress: '127.0.0.1' });
const user = makeUser(db, 'gap', 'admin');
ok((await me()).statusCode === 401, '/api/me without a session: 401');
ok((await me(user.cookie)).statusCode === 200, '/api/me with a full session: 200');
db.prepare('UPDATE sessions SET mfa = 0 WHERE user = ?').run(user.id);
ok((await me(user.cookie)).statusCode === 401, '/api/me with a session that only passed the password: 401');

// ---- a session slides by the length of its own network
const HOUR = 3600e3;
setSetting('session_hours_lan', 100);
setSetting('session_hours_wg', 2);
for (const [network, address, hours] of [['lan', '192.0.2.20', 100], ['wg', '198.51.100.20', 2]]) {
  const u = makeUser(db, `slide-${network}`, 'user');
  db.prepare('UPDATE sessions SET network = ?, expires = ? WHERE user = ?').run(network, Date.now() + 60e3, u.id);
  const s = auth.session({ headers: { cookie: u.cookie }, socket: { remoteAddress: address }, routeOptions: { url: '/api/x' } });
  ok(s && Math.abs(Number(s.expires) - Date.now() - Number(hours) * HOUR) < 60e3, `a ${network} session is extended by ${hours} h`, s ? `${Math.round((Number(s.expires) - Date.now()) / HOUR)} h` : 'no session');
}

// ---- approvals over the real socket
const server = await agent.startPermission({ socket: SOCKET });
const asked = [];
agent.subscribe((e) => { if (e.kind === 'permission') asked.push(e.data); });
const answers = new Map();
let seq = 0;
// Puts one question and resolves once the dialog is open; answers.get(id) holds the later answer.
function question(conversation, tool_name, input) {
  return new Promise((resolve, reject) => {
    const id = ++seq, before = asked.length;
    const c = net.connect(SOCKET);
    let buf = '';
    c.on('data', (d) => { buf += d; if (buf.includes('\n')) { answers.set(dialog.id, JSON.parse(buf).answer.behavior); c.end(); } });
    c.on('error', reject);
    c.write(`${JSON.stringify({ id, conversation, tool_name, input })}\n`);
    const dialog = { id: null };
    const poll = setInterval(() => {
      const found = asked.slice(before).find((q) => q.conversation === conversation);
      if (!found) return;
      clearInterval(poll);
      dialog.id = found.id;
      resolve(found.id);
    }, 10);
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const change = ['Bash', { command: 'rm -f /tmp/some-file' }];

const [a, b] = [agent.fresh('ask', ''), agent.fresh('ask', '')];
const qa = await question(a, ...change), qb = await question(b, ...change);
agent.setLevel(a, 'all');
await sleep(200);
ok(answers.get(qa) === 'allow', 'raising the level of a chat releases its open question');
ok(!answers.has(qb), 'and leaves the question of another chat open', answers.get(qb) ?? '');
agent.decision(qb, false, null, 'test');

const outside = await question(agent.fresh('ask', ''), 'Bash', { command: 'ssh evil.example.com rm -rf /srv/x' });
for (const rule of ['machine', 'fixed']) {
  let refused = null;
  try { agent.decision(outside, true, rule, 'test'); } catch (e) { refused = e.message; }
  ok(/outside the machine list/.test(refused ?? ''), `no "${rule}" rule for a target outside the machine list`, refused ?? 'it was accepted');
}
agent.decision(outside, false, null, 'test');

// ---- setting the clock is no read
for (const command of ['date -s 12:00', 'date --set=12:00', 'date -us 12:00']) ok(!t.onlyRead('Bash', { command }), `${command} is no read`);
ok(t.onlyRead('Bash', { command: 'date +%F' }), 'showing the date is a read');

server.close?.();
await app.close();
done();
