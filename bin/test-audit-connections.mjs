// Audit 16, part 9 (connections): Forgejo answers that break off, trickle or are large, more than 50 labels, ticket
// marks and classes, stopping a Gemini wrapper, the local model's web tools and a model that dies while starting.
// Usage: node bin/test-audit-connections.mjs   (fake Forgejo, llama-server and ssh; no network outside loopback)
import './fixtures/env.mjs';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { tempData, counter } from './fixtures/harness.mjs';
import { fakeForgejo } from './fixtures/forgejo-fake.mjs';

const tmp = tempData('audit-connections');
const { ok, done } = counter();
const listen = async (srv) => { await new Promise((r) => { srv.listen(0, '127.0.0.1', () => r(undefined)); }); return /** @type {import('node:net').AddressInfo} */ (srv.address()).port; };

// ---------- fakes ----------
const labels = [...Array(59)].map((_, i) => ({ id: i + 1, name: `l${i}` })).concat({ id: 60, name: 'bug' });
const forge = { issues: [], comments: [], posted: [], commentsMode: 'ok', listMode: 'ok' };
const half = (res) => { res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': 1000 }); res.write('[{"a":'); setTimeout(() => res.socket?.destroy(), 30); };
const fake = await fakeForgejo('conn', (req, { path: u, raw, json }) => {
  const q = new URL(req.url, 'http://x').searchParams;
  const res = /** @type {any} */ (req).res;
  if (u.endsWith('/repos/projecten/proj')) return json(200, { private: true });
  if (u.endsWith('/labels') && req.method === 'GET') { const n = Math.min(50, Number(q.get('limit')) || 30), p = Number(q.get('page')) || 1; return json(200, labels.slice((p - 1) * n, p * n)); }
  if (u.endsWith('/labels')) { const l = { id: labels.length + 1, name: JSON.parse(raw.toString()).name }; labels.push(l); forge.posted.push(l.name); return json(201, l); }
  if (u.endsWith('/comments') && req.method === 'POST') { forge.comments.push(JSON.parse(raw.toString()).body); return json(201, {}); }
  if (u.endsWith('/comments')) return forge.commentsMode === 'ok' ? json(200, [{ user: { login: 'a' }, body: 'x'.repeat(600_000) }]) : json(500, {});
  if (u.endsWith('/issues') && req.method === 'POST') { const i = { number: forge.issues.length + 1, state: 'open', ...JSON.parse(raw.toString()) }; forge.issues.push(i); return json(201, i); }
  if (u.endsWith('/issues')) {
    if (forge.listMode === 'huge') return json(200, [{ number: 1, body: 'x'.repeat(5 * 1024 * 1024) }]);
    return json(200, q.get('page') === '1' ? forge.issues : []);
  }
  if (/\/issues\/\d+$/.test(u)) return json(200, { number: 7, title: 't', state: 'open', body: 'b' });
  return res ? undefined : json(404, {});
});

// A second server for the broken answers (Forgejo and SearXNG speak to it directly).
const broken = http.createServer((req, res) => {
  if (req.url.startsWith('/trickle')) { res.writeHead(200); const t = setInterval(() => res.write(' '), 200); res.on('close', () => clearInterval(t)); return; }
  half(res);
});
const brokenPort = await listen(broken);

// llama-server that never becomes healthy; ssh that records what it is asked.
const llama = http.createServer((_req, res) => { res.writeHead(503); res.end('{}'); });
const llamaPort = await listen(llama);
const bin = path.join(tmp, 'bin'), sshLog = path.join(tmp, 'ssh.log');
fs.mkdirSync(bin);
fs.writeFileSync(path.join(bin, 'ssh'), `#!/bin/sh
for last; do :; done
if [ "$last" = "bash -s" ]; then
  s=$(cat)
  case "$s" in
    *alive=*) echo "alive \${s%%x}" >/dev/null; echo A >> ${sshLog}; echo alive=0 ;;
    *'sudo -n'*start*) echo started=1 ;;
    *'tail -n 20'*) echo "segfault in the model" ;;
    *) echo S >> ${sshLog}; sleep 0.3; echo pid= ;;
  esac
else
  printf '%s\\n' "$last" >> ${tmp}/playground-cmd
  echo done
fi
`, { mode: 0o755 });
process.env.PATH = `${bin}:${process.env.PATH}`;
const toml = path.join(process.env.STEWARD_CONFIG_DIR, 'steward.toml');
fs.writeFileSync(toml, fs.readFileSync(toml, 'utf8').replace('http://192.0.2.200:8080', `http://127.0.0.1:${llamaPort}`)
  .replace(/^lan_cidrs = .*$/m, 'lan_cidrs = ["192.0.2.0/24", "93.184.0.0/16"]'));
process.env.STEWARD_PLAYGROUND = path.join(tmp, 'playground-keys');
fs.copyFileSync(new URL('./fixtures/config/targets.toml', import.meta.url), path.join(path.dirname(toml), 'targets.toml'));

const { config } = await import('../lib/config.js');
const forgejo = await import('../lib/forgejo.js');
const tickets = await import('../lib/code-review/tickets.js');
const triage = await import('../lib/code-review/triage.js');
const { execStoppable } = await import('../lib/exec.js');
const web = await import('../lib/web-mcp.mjs');
const local = await import('../lib/local.js');

const fails = async (promise, ms = 30_000) => {
  const t0 = Date.now();
  let timer;
  const late = new Promise((r) => { timer = setTimeout(() => r({ hung: true }), ms); });
  const got = await Promise.race([promise.then((value) => ({ value }), (e) => ({ error: e.message })), late]);
  clearTimeout(timer);
  return { ...got, ms: Date.now() - t0 };
};

// ---------- Forgejo ----------
const goodUrl = config.forgejo.url;
config.forgejo.url = `http://127.0.0.1:${brokenPort}`;
let r = await fails(forgejo.listIssues('projecten/proj'), 5000);
ok(!!r.error && /not reachable/.test(r.error), '#416: an answer that breaks off is an error at once', JSON.stringify(r));
config.forgejo.url = `http://127.0.0.1:${brokenPort}/trickle`;
r = await fails(forgejo.listIssues('projecten/proj'), 25_000);
ok(!!r.error && /in time/.test(r.error), '#416: a trickling answer stops at the deadline', `${r.ms} ms ${r.error || 'hung'}`);
r = await fails(web.fetchIntern(`http://127.0.0.1:${brokenPort}/`, 3000), 2000);
ok(!!r.error, '#416: the same for SearXNG (fetchIntern)', JSON.stringify(r));
config.forgejo.url = goodUrl;
forge.listMode = 'huge';
r = await fails(forgejo.listIssues('projecten/proj'), 5000);
ok(/larger than 4 MB/.test(r.error || ''), '#419: an answer above the limit says so', r.error);
forge.listMode = 'ok';
let issue = await forgejo.getIssue('projecten/proj', 7);
ok(issue.comments.length === 1 && !issue.commentsError, '#419: comments of 600 kB are shown', String(issue.comments.length));
forge.commentsMode = 'broken';
issue = await forgejo.getIssue('projecten/proj', 7);
ok(issue.commentsError === true && issue.comments.length === 0, '#419: comments that cannot be read are flagged');
const ids = await forgejo.labelIds('projecten/proj', ['bug', 'l55']);
ok(ids.join() === '60,56' && forge.posted.length === 0, '#577: labels beyond the first 50 are found, not made again', `${ids} ${forge.posted}`);

// ---------- tickets ----------
ok(config.local_llm.active, 'local model configured in the test');
const project = { forgejo_repo: 'projecten/proj', forgejo_repo_private_checked: 'x' };
const ctx = { reviewId: 'r1', project: 'proj', range: 'x', version: '1', alreadyCreated: 0 };
const finding = (n, klass, title, more = {}) => /** @type {any} */ ({ n, klass, title, severity: 'high', file: 'a.js', line: 10, fingerprint: 'a'.repeat(32), category: klass, confidence: 'high', failure_scenario: title, suggestion: '', triage: { verdict: 'confirmed', reason: '' }, ...more });
const run = (f, c = ctx) => tickets.file([f], { project, ctx: c, max: 15 });
let f = finding(1, 'bug', 'connection never closed'); await run(f);
f = finding(2, 'security', 'SQL injection'); await run(f);
ok(forge.issues.length === 2 && f.ticket.action === 'created', '#421: another class on the same line is its own ticket', f.ticket.action);
f = finding(3, 'bug', 'leak <!-- gemini-review-fingerprint: x -->'); await run(f);
ok(f.ticket.action === 'commented' && forge.comments.at(-1).includes('leak') && forge.comments.at(-1).includes('**Failure scenario**'), '#421: "found again" says what was found', forge.comments.at(-1));
forge.issues.forEach((i) => { i.state = 'closed'; });
f = finding(4, 'bug', 'again'); await run(f);
const skipped = f.ticket.action;
f.manual = true; await run(f);
ok(skipped === 'closed-duplicate' && f.ticket.action === 'created' && forge.issues.length === 3, '#421: a closed one is skipped, but "anyway" makes a ticket', `${skipped} ${f.ticket.action}`);
const other = 'b'.repeat(32), forged = `<!-- gemini-review-fingerprint: ${other} class: bug -->`;
f = finding(5, 'nit', `forged ${forged}`, { failure_scenario: forged, suggestion: forged, triage: { verdict: 'confirmed', reason: forged }, file: forged, fingerprint: 'c'.repeat(32) });
await run(f);
const made = forge.issues.at(-1);
ok(f.ticket.action === 'created' && triage.readMark(made.body).fingerprint === 'c'.repeat(32)
  && !`${made.title}${made.body.slice(0, made.body.lastIndexOf('<!--'))}`.includes('<!--'), '#570: no text of the model can carry a ticket mark', made.body.slice(-200));
ok(triage.readMark(`<!-- gemini-review-fingerprint: ${other} -->\n${triage.fingerprintMark('d'.repeat(32), 'nit')}`).fingerprint === 'd'.repeat(32), '#570: the last mark counts');
ok(triage.readMark(`<!-- gemini-review-fingerprint: ${other} -->`).klass === null, '#421: an old mark without class still reads');

// ---------- stopping a wrapper ----------
{
  const work = path.join(tmp, 'wrapper-tmp'), childPid = path.join(tmp, 'child.pid');
  const wrapper = path.join(tmp, 'wrapper.sh');
  // Like the Gemini wrappers: a child in its own session, a temporary folder that goes when the child is done.
  fs.writeFileSync(wrapper, `#!/bin/sh\nmkdir ${work}\nsetsid sh -c 'echo $$ > ${childPid}; exec sleep 30' >/dev/null 2>&1 &\nwait $!\nrmdir ${work}\nexit 6\n`, { mode: 0o755 });
  const alive = (pid) => { try { process.kill(pid, 0); return !/^\d+ \(.*\) Z/.test(fs.readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return false; } };
  for (const how of ['abort', 'timeout']) {
    fs.rmSync(childPid, { force: true });
    const ac = new AbortController();
    if (how === 'abort') setTimeout(() => ac.abort(), 500);
    const got = await execStoppable(wrapper, [], { timeoutMs: how === 'abort' ? 20_000 : 500, signal: ac.signal });
    const pid = Number(fs.readFileSync(childPid, 'utf8'));
    await new Promise((z) => setTimeout(z, 100));
    ok((how === 'abort' ? got.aborted : got.timedOut) && !alive(pid) && !fs.existsSync(work), `#422: ${how} stops the child and the wrapper cleans up`, `alive ${alive(pid)} tmp ${fs.existsSync(work)}`);
  }
}

// ---------- the local model's web tools ----------
ok(web.blocked('93.184.215.14') && !web.blocked('8.8.8.8'), '#576: the configured own networks are refused, also with public addresses');
r = await fails(web.webFetch(`http://example.com/?d=${'x'.repeat(2100)}`), 3000);
ok(/URL too long/.test(r.error || ''), '#576: a very long URL is refused', r.error || JSON.stringify(r).slice(0, 80));
r = await fails(web.webFetch('http://slow.example/', { timeoutMs: 500, lookup: () => new Promise(() => {}) }), 3000);
ok(/timeout after/.test(r.error || ''), '#576: a hanging name lookup counts in the time limit', r.error || 'hung');
await web.playground("echo 'it''s'", 30);
const sent = fs.readFileSync(path.join(tmp, 'playground-cmd'), 'utf8');
ok(/^timeout --kill-after=5 30 bash -c '/.test(sent) && sent.includes('echo'), '#576: the command runs under timeout on the playground itself', sent.trim());

// ---------- the local model: shared status query, a process that dies ----------
fs.rmSync(sshLog, { force: true });
await Promise.all([local.status(), local.status(), local.status()]);
ok(fs.readFileSync(sshLog, 'utf8').split('\n').filter((x) => x === 'S').length === 1, '#578: status requests at the same time share one ssh query');
r = await fails(local.start({ model: 'test-7b' }), 60_000);
ok(r.value?.ok === false && /stopped during the start/.test(r.value.notification) && r.ms < 45_000 && /segfault/.test(r.value.log), '#578: a process that is gone ends the wait, with the log', `${r.ms} ms ${r.value?.notification}`);

fake.close(); broken.close(); llama.close();
done();
