#!/usr/bin/env node
// The /api/file allowlist + secret lock, on a throwaway home folder and throwaway viewable roots, so the result does
// not depend on what this host has in its home, /opt or /usr/local.
// Prints only paths and status codes, never file contents.
// Usage: node bin/test-file-view.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'file-view-test-')));
const home = path.join(base, 'home');
const tmp = path.join(base, 'scratch');
const outside = path.join(base, 'outside');
for (const d of [home, tmp, outside, path.join(home, '.ssh'), path.join(home, 'werkplannen'), path.join(home, '.claude')]) fs.mkdirSync(d, { recursive: true });
for (const f of ['config', 'known_hosts', 'id_ed25519', 'some-random-key']) fs.writeFileSync(path.join(home, '.ssh', f), 'x\n');
fs.writeFileSync(path.join(home, 'werkplannen', 'plan.md'), '# plan\n');
fs.writeFileSync(path.join(home, '.claude', '.credentials.json'), '{}\n');
fs.writeFileSync(path.join(home, '.claude.json'), '{}\n');
fs.writeFileSync(path.join(home, '.bash_history'), 'x\n');
fs.writeFileSync(path.join(outside, 'note.md'), '# outside\n');
const own = path.join(tmp, 'note.md');
fs.writeFileSync(own, '# test\n');
fs.writeFileSync(path.join(tmp, 'shot.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
for (const f of ['.env', 'server.key', 'api_key.txt', 'cert.pem']) fs.writeFileSync(path.join(tmp, f), 'x\n');
fs.symlinkSync('/etc/passwd', path.join(tmp, 'link-out'));
fs.symlinkSync(path.join(home, '.ssh'), path.join(tmp, 'link-ssh'));
fs.symlinkSync(path.join(outside, 'note.md'), path.join(tmp, 'link-outside'));
fs.symlinkSync(own, path.join(tmp, 'link-in'));

// Before lib/ loads: lib/config.js reads these once.
process.env.STEWARD_HOME = home;
// The data folder inside a viewable root: it must stay hidden because it is the data folder, not by luck of the roots.
process.env.STEWARD_DATA = path.join(home, 'steward-data');
fs.mkdirSync(path.join(home, 'steward-data', 'lever', 'lib'), { recursive: true });
fs.writeFileSync(path.join(home, 'steward-data', 'steward.db'), 'x');
fs.writeFileSync(path.join(home, 'steward-data', 'lever', 'lib', 'file.js'), 'x');
process.env.STEWARD_FILE_VIEW_ROOTS = [home, tmp, APP].join(':');
const { routes, secret, VIEW_ROOTS } = await import('../lib/file.js');
const { STEWARD_HOME, CLAUDE_JSON, CREDENTIALS } = await import('../lib/paths.js');

let handler;
// The viewer is admin only; `role` is the role of the logged-in session the auth stub hands out.
let role = 'admin';
routes({ get: (url, h) => { if (url === '/api/file') handler = h; } }, () => ({ user: 1, role }));

async function call(filePath, raw) {
  let code = 200, body;
  const reply = { code(c) { code = c; return this; }, send(b) { body = b; return this; }, type() { return this; }, header() { return this; } };
  const out = await handler({ query: { filePath, ...(raw ? { raw: '1' } : {}) } }, reply);
  return { code, body: body ?? out };
}

const ssh = path.join(STEWARD_HOME, '.ssh');
const allow = [
  [own], [path.join(tmp, 'shot.png'), true], [path.join(tmp, 'link-in')], [tmp],
  [path.join(APP, 'lib', 'file.js')], [STEWARD_HOME], ['~/werkplannen'], ['~/werkplannen/plan.md'],
];
const deny = [
  '~/.ssh', '~/.ssh/config', '~/.ssh/known_hosts', '~/.ssh/some-random-key', '~/.ssh/id_ed25519', ...fs.readdirSync(ssh).map((n) => path.join(ssh, n)),
  '/etc/shadow', '/etc/passwd', '/etc/ssh/ssh_host_ed25519_key', '/var/lib/steward', '/var/lib/steward/steward.db',
  '~/steward-data', '~/steward-data/steward.db', '~/steward-data/lever/lib/file.js', '~/steward-data/missing',
  '/proc/self/environ', '/root/.ssh/config', '/no/such/file', path.join(outside, 'note.md'), path.join(outside, 'missing.md'),
  path.join(tmp, 'link-out'), path.join(tmp, 'link-ssh'), path.join(tmp, 'link-ssh/config'), path.join(tmp, 'link-outside'), `${tmp}/../outside/note.md`, `${tmp}/../../etc/passwd`,
  path.join(tmp, '.env'), path.join(tmp, 'server.key'), path.join(tmp, 'api_key.txt'), path.join(tmp, 'cert.pem'), '~/.bash_history',
  CLAUDE_JSON, CREDENTIALS, `${STEWARD_HOME}/../../etc/hostname`,
];

let fail = 0;
const check = (good, line) => { if (!good) fail++; console.log(`${good ? 'ok  ' : 'FAIL'}  ${line}`); };
check(VIEW_ROOTS.length === 3 && VIEW_ROOTS.includes(home), `roots come from paths.file_view_roots: ${VIEW_ROOTS.join(', ')}`);
check(CLAUDE_JSON.startsWith(home) && CREDENTIALS.startsWith(home), 'the Claude files are those of the throwaway home');
for (const [p, raw] of allow) {
  const r = await call(p, raw);
  check(r.code === 200, `allow ${r.code} ${p}${raw ? ' (raw)' : ''}${r.code === 200 ? '' : ` ${r.body?.error}`}`);
}
for (const p of deny) {
  const r = await call(p);
  check(r.code === 403, `deny  ${r.code} ${p}`);
}
{
  const r = await call(path.join(tmp, 'missing.md'));
  check(r.code === 404, `404   ${r.code} ${path.join(tmp, 'missing.md')} (missing inside a root)`);
}
{
  const r = await call('relative/path.md');
  check(r.code === 400, `400   ${r.code} relative/path.md (only full paths)`);
}
// #363: files in which programs keep a login, whatever folder they are in.
for (const p of ['.git-credentials', '.netrc', '.pgpass', '.my.cnf', '.npmrc', '.pypirc', '.aws/credentials', '.docker/config.json', '.kube/config', '.config/rclone/rclone.conf', 'wg0.conf', 'id_ed25519', 'backup/id_rsa', '.zsh_history', '.psql_history', '.viminfo']) check(secret(path.join(home, p)), `secret path: ~/${p}`);
for (const p of ['notes.md', 'config.json', 'wgsl.config.js', 'history.md', 'lib/mask.js', '.config/app/config', 'package.json']) check(!secret(path.join(home, p)), `no secret path: ~/${p}`);
// #763: Claude's own folder: raw tool output, prompts, pastes and copies of the configuration are not shown; notes, plans and skills are.
{
  const SESSION = '8b7a5a50-1c1c-4a8e-9c55-0a1b2c3d4e5f', project = '.claude/projects/-home-x';
  const raw = [`${project}/${SESSION}.jsonl`, `${project}/${SESSION}/tool-results/bux6s3cxv.txt`, `${project}/${SESSION}/tool-results/report.pdf`, `${project}/${SESSION}/tool-results`, `${project}/${SESSION}/subagents/agent-1.jsonl`, `${project}/${SESSION}/subagents/agent-1.meta.json`,
    `${project}/${SESSION}/something-new/x.txt`, `${project}/abc/tool-results/x.txt`, '.claude/history.jsonl', '.claude/history.jsonl.1', '.claude/paste-cache/1a2b.txt', '.claude/image-cache/x/1.png', '.claude/file-history/abc/0f3e@v2', '.claude/shell-snapshots/snapshot-bash-1.sh',
    '.claude/session-env/abc/env.sh', '.claude/sessions/1.json', '.claude/debug/abc.txt', '.claude/backups/.claude.json.backup.1', '.claude/jobs/a/output.txt', '.claude/tasks/a/1.json', '.claude/todos/a.json', '.claude/daemon.log'];
  const open = [`${project}/memory/note.md`, `${project}/memory`, `${project}/memory/history.md`, '.claude/plans/my-plan.md', '.claude/skills/x/SKILL.md', '.claude/CLAUDE.md', '.claude/settings.json', '.claude/agents/a.md', '.claude/projects', project, 'work/debug/x.txt', 'work/tasks/x.md', 'work/tool-results/x.txt', '.claude/plugins/x/debug/README.md'];
  for (const p of raw) check(secret(path.join(home, p)), `raw output of Claude: ~/${p}`);
  for (const p of open) check(!secret(path.join(home, p)), `still shown: ~/${p}`);
  for (const p of [raw[1], '.claude/paste-cache/1a2b.txt']) { fs.mkdirSync(path.dirname(path.join(home, p)), { recursive: true }); fs.writeFileSync(path.join(home, p), 'x\n'); }
  fs.symlinkSync(path.join(home, raw[1]), path.join(tmp, 'innocent.txt'));
  for (const p of [`~/${raw[1]}`, '~/.claude/paste-cache/1a2b.txt', path.join(tmp, 'innocent.txt')]) { const r = await call(p); check(r.code === 403, `viewer: ${r.code} ${p}`); }
}
{ // A text cut at the limit ends at a whole line, so no half token is left at the end.
  const big = path.join(tmp, 'big.log');
  fs.writeFileSync(big, `password: hunter2secret1\n${'line\n'.repeat(209_710)}token=${'aB3dE5fG7h'.repeat(9)}\n${'line\n'.repeat(20)}`);
  const r = await call(big);
  check(r.code === 200 && r.body.shortened && r.body.text.startsWith('password: ***') && r.body.text.endsWith('line\n'), `viewer: masked, and cut on a line end (${JSON.stringify(r.body.text?.slice(-12))})`);
}
role = 'user';
for (const [p] of allow) {
  const r = await call(p);
  check(r.code === 403 && !r.body?.text, `user  ${r.code} ${p} (the viewer is admin only)`);
}
fs.rmSync(base, { recursive: true, force: true });
console.log(fail ? `${fail} FAILED` : 'all passed');
process.exit(fail ? 1 : 0);
