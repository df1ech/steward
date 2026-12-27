#!/usr/bin/env node
// Config findings of audit 16 point 15: limits on integers (#471), two folders with the old and the new name (#472),
// memory on a disabled target (#628), channels without address or key (#629), masking in `config show` (#630), IPv6
// target, reserved ids and a relative entry in STEWARD_FILE_VIEW_ROOTS (#637).
// Usage: node bin/test-config-limits.mjs   (temporary folders only)
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { counter } from './fixtures/harness.mjs';
import { loadConfig, check, show, mask, credentialState } from '../lib/config.js';

const { ok, done } = counter();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'steward-config-limits-'));
let n = 0;
function load(toml, env = {}) {
  const dir = path.join(tmp, `c${n++}`);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'steward.toml'), `schema = 1\n${toml}`);
  return loadConfig({ dir, env });
}
const errors = (r) => r.problems.filter((p) => p.level === 'error').map((p) => `${p.key}: ${p.msg}`);
const warnings = (r) => r.problems.filter((p) => p.level === 'warning').map((p) => `${p.key}: ${p.msg}`);

for (const [table, key, low, high] of [
  ['limits', 'workplan_parallel', 0, 51], ['limits', 'fork_poll_ms', 0, 60_001], ['limits', 'max_message_mb', -1, 4097],
  ['limits', 'tool_hang_minutes', -1, 10_081], ['backup', 'keep', 0, 1001], ['dep_scan', 'interval_hours', 0, 720],
]) {
  for (const v of [low, high]) ok(errors(load(`[${table}]\n${key} = ${v}\n`)).some((e) => e.startsWith(`${table}.${key}: expected an integer from`)), `${table}.${key} = ${v} is refused`);
}
ok(!errors(load('[limits]\nworkplan_parallel = 14\nmcp_auto_off_after = 0\n')).length, 'values inside the limits are accepted');

const home = path.join(tmp, 'home');
fs.mkdirSync(path.join(home, 'werkplannen'), { recursive: true });
fs.writeFileSync(path.join(home, 'werkplannen', 'plan.md'), 'x');
const homeEnv = { STEWARD_HOME: home };
ok(load('', homeEnv).config.paths.workplans === path.join(home, 'werkplannen'), 'only the old folder: the old one');
fs.mkdirSync(path.join(home, 'workplans'));
const both = load('', homeEnv);
ok(both.config.paths.workplans === path.join(home, 'werkplannen'), 'a new empty folder does not move the plans');
ok(warnings(both).some((w) => w.startsWith('paths.workplans: both ')), 'and there is a warning', warnings(both).join(' | '));
fs.rmSync(path.join(home, 'werkplannen', 'plan.md'));
fs.writeFileSync(path.join(home, 'workplans', 'plan.md'), 'x');
ok(load('', homeEnv).config.paths.workplans === path.join(home, 'workplans'), 'an emptied old folder gives way to the new one');

const target = (extra) => `[target.box]\nname = "box"\n${extra}\n`;
ok(load(`${target('addresses = ["192.0.2.5"]\nenabled = false')}[memory]\ntarget = "box"\n`).config.memory.active === false, 'memory is off when its target is off');
ok(load(`${target('addresses = ["2001:db8::5"]')}[local_llm]\ntarget = "box"\n`).config.local_llm.url === 'http://[2001:db8::5]:8080', 'IPv6 address in brackets');
ok(errors(load('[target.constructor]\nname = "x"\n')).some((e) => e === 'target.constructor: reserved id'), 'a reserved id is refused');
ok(errors(load('', { STEWARD_FILE_VIEW_ROOTS: '~/docs:/tmp' })).length === 0, '~/ in STEWARD_FILE_VIEW_ROOTS is kept');
ok(load('', { STEWARD_FILE_VIEW_ROOTS: '~/docs:/tmp', STEWARD_HOME: home }).config.paths.file_view_roots[0] === path.join(home, 'docs'), 'and expanded');
ok(errors(load('', { STEWARD_FILE_VIEW_ROOTS: 'docs:/tmp' })).length === 1, 'a relative entry is reported, not dropped');

const channels = load('[notify.channels.a]\nenabled = true\n[notify.channels.b]\nenabled = true\npreset = "telegram"\nchat_id = "1"\n[notify.channels.c]\nenabled = true\npreset = "ntfy"\nurl = "https://ntfy.example/x"\n');
const lines = check(channels).lines.join('\n');
ok(/notify\.channels\.a: no preset/.test(lines) && /notify\.channels\.b: credential missing/.test(lines) && !/notify\.channels\.c:/.test(lines), 'config check names the channels that cannot send', lines);

ok(mask('web.searxng_url', 'https://u:pw@s.example/x?token=abc&q=1') === 'https://***@s.example/x?token=***&q=***', 'user part and query values of a URL are hidden');
ok(mask('code_review.claude_token_cap', 300000) === 300000 && mask('paths.secret_globs', ['a*'])[0] === 'a*', 'limits and path patterns stay visible');
ok(mask('x.password', 'abc') === '***' && mask('notify.ha.token_credential', 'ha-token') === 'ha-token', 'secrets stay masked, credential names visible');
const shown = show(load('[web]\nsearxng_url = "http://me:hunter2@192.0.2.9/"\n'));
ok(!JSON.stringify(shown).includes('hunter2'), 'config show never prints the password');

// Every place a secret can stand in a configuration (#890): [key, value, what may be shown]. Nothing of FAKE may be left.
const FAKE = 'plainFAKE'; // letters only: the name or the place says enough
/** @type {[string, any, any][]} */
const PLACES = [
  ['browser_tool.args', [`--proxy-server=http://user:${FAKE}@proxy.example:3128`], ['--proxy-server=http://***@proxy.example:3128']],
  ['browser_tool.args', [`--api-token=${FAKE}`, '--headless'], ['--api-token=***', '--headless']],
  ['browser_tool.args', ['--api-token', FAKE, '--password', FAKE, '--port', '8080'], ['--api-token', '***', '--password', '***', '--port', '8080']],
  ['browser_tool.args', [`--secret=${FAKE}`, `--key=${FAKE}`, `--header=Authorization: Bearer ${FAKE}${FAKE}`], ['--secret=***', '--key=***', '--header=Authorization: Bearer ***']],
  ['browser_tool.args', ['--endpoint', `wss://h.example/x?token=${FAKE}&v=1`], ['--endpoint', 'wss://h.example/x?token=***&v=***']],
  ['browser_tool.args', [`${FAKE}:x@h`.slice(99), 'plain', '--viewport=1280x720'], ['', 'plain', '--viewport=1280x720']],
  ['memory.command', `/usr/local/bin/memory --json --api-token=${FAKE} --password ${FAKE} -v`, '/usr/local/bin/memory --json --api-token=*** --password *** -v'],
  ['memory.command', `memory --db postgres://me:${FAKE}@db.example/x`, 'memory --db postgres://***@db.example/x'],
  ['memory.command', '/usr/local/bin/memory --json', '/usr/local/bin/memory --json'],
  ['notify.channels.a.url', `https://hooks.example/services/T1/${FAKE}`, 'https://hooks.example/***'], ['notify.channels.a.url', `https://ntfy.example:8443/${FAKE}`, 'https://ntfy.example:8443/***'],
  ['notify.channels.a.url', `https://u:${FAKE}@h.example/`, 'https://h.example'], ['notify.channels.a.url', `https://h.example/?x=${FAKE}`, 'https://h.example/***'], ['notify.channels.a.url', 'https://gotify.example', 'https://gotify.example'],
  ['web.searxng_url', `http://${FAKE}@s.example/search`, 'http://***@s.example/search'], ['notify.ha.url', 'https://ha.example:8123', 'https://ha.example:8123'],
  ['paths.secret_globs', ['**/*token*', '~/.ssh/*'], ['**/*token*', '~/.ssh/*']], ['offer_file.roots', ['/srv/a', '/srv/key'], ['/srv/a', '/srv/key']],
];
const wrong = PLACES.filter(([k, v, want]) => JSON.stringify(mask(k, v)) !== JSON.stringify(want));
ok(!wrong.length, `config show: ${PLACES.length} places of a secret`, wrong.map(([k, v]) => `${k}: ${JSON.stringify(mask(k, v))}`).join(' | '));
const whole = JSON.stringify(show(load(`[browser_tool]\nargs = ["--proxy-server=http://user:${FAKE}@p.example", "--api-token=${FAKE}", "--password", "${FAKE}"]\n[notify.channels.a]\npreset = "json-webhook"\nurl = "https://h.example/hook/${FAKE}"\n`)));
ok(!whole.includes(FAKE) && whole.includes('https://h.example/***') && whole.includes('p.example'), 'config show prints none of them, but where they go');

// A default computed from another path sees that path without its ~ (#728): every row and then every path key.
const workHome = path.join(tmp, 'tilde');
fs.mkdirSync(path.join(workHome, 'plans', 'verslagen'), { recursive: true });
fs.writeFileSync(path.join(workHome, 'plans', 'verslagen', 'r.md'), 'x');
fs.mkdirSync(path.join(workHome, 'data', 'bijlagen'), { recursive: true });
fs.writeFileSync(path.join(workHome, 'data', 'bijlagen', 'a'), 'x');
// os.homedir() follows HOME, so "~" is the throwaway folder here.
const realHome = process.env.HOME;
process.env.HOME = workHome;
const tilde = (toml) => load(`[paths]\n${toml}\n`).config.paths;
ok(tilde('home = "~"').claude.bin === path.join(workHome, '.local', 'bin', 'claude'), 'home = "~": the programs below it');
ok(tilde('workdir = "~/work"').projects.endsWith(path.join('projects', path.join(workHome, 'work').replace(/[/.]/g, '-'))), 'workdir = "~/work": the project folder of the full path');
ok(tilde('workplans = "~/plans"').reports === path.join(workHome, 'plans', 'verslagen'), 'workplans = "~/plans": the filled old report folder');
ok(tilde('data_dir = "~/data"').attachments === path.join(workHome, 'data', 'bijlagen'), 'data_dir = "~/data": the filled old attachment folder');
const all = tilde(['home = "~/h"', 'workdir = "~/w"', 'data_dir = "~/data"', 'workplans = "~/plans"', 'ssh_dir = "~/s"', '[paths.claude]', 'dir = "~/c"'].join('\n'));
const flat = (o) => Object.values(o).flatMap((v) => (Array.isArray(v) ? v : v && typeof v === 'object' ? flat(v) : [v]));
ok(flat(all).every((v) => typeof v !== 'string' || !v.includes('~')), 'no path value keeps a ~', flat(all).filter((v) => String(v).includes('~')).join(' '));
process.env.HOME = realHome;

// An unreadable conf.d is an error, a missing one is not (#730).
const closed = path.join(tmp, 'closed');
fs.mkdirSync(path.join(closed, 'conf.d'), { recursive: true });
fs.writeFileSync(path.join(closed, 'steward.toml'), 'schema = 1\n');
fs.writeFileSync(path.join(closed, 'conf.d', 'x.toml'), '[backup]\nenabled = false\n');
const confd = () => errors(loadConfig({ dir: closed, env: {} })).filter((e) => e.includes('cannot read'));
ok(!confd().length, 'a readable conf.d: no error');
if (process.getuid?.() !== 0) {
  fs.chmodSync(path.join(closed, 'conf.d'), 0o000);
  ok(confd().length === 1, 'an unreadable conf.d is an error', confd().join(' | '));
  fs.chmodSync(path.join(closed, 'conf.d'), 0o700);
}
fs.rmSync(path.join(closed, 'conf.d'), { recursive: true });
ok(!confd().length, 'no conf.d: no error');
fs.writeFileSync(path.join(closed, 'conf.d'), 'a file');
ok(confd().length === 1, 'conf.d that is a file is an error');

// Addresses (#891).
for (const [bind, good] of [['0.0.0.0', true], ['::', true], ['::1', true], ['2001:db8::5', true], ['::::', false], [':::', false], ['1:2', false], ['192.0.2.01', false], ['256.0.0.1', false], ['12345::', false], ['host', false]]) {
  ok(!errors(load(`[server]\nbind = "${bind}"\n`)).some((e) => e.startsWith('server.bind:')) === good, `server.bind = "${bind}" ${good ? 'is accepted' : 'is refused'}`);
}
for (const [net, good] of [['192.0.2.0/24', true], ['192.0.02.0/24', false], ['192.0.2.0/33', false], ['2001:db8::/32', false], ['192.0.2/24', false]]) {
  ok(!errors(load(`[network]\nlan_cidrs = ["${net}"]\n`)).some((e) => e.startsWith('network.lan_cidrs')) === good, `lan_cidrs ${net} ${good ? 'is accepted' : 'is refused'}`);
}
ok(warnings(load('[network]\nvpn_cidrs = ["0.0.0.0/0"]\n')).some((w) => w.startsWith('network.vpn_cidrs: a /0')), 'a /0 network gets a warning');

// The checks nothing watched (#729).
ok(errors(load('[paths]\nworkplans = "/srv/a/../b"\n')).some((e) => e.startsWith('paths.workplans: expected an absolute path')), 'a path with .. is refused');
ok(errors(load(`# ${'x'.repeat(1024 * 1024)}\n`)).some((e) => e.includes('larger than 1 MB')), 'a file larger than 1 MB is refused');
const foreign = path.join(tmp, 'foreign');
fs.mkdirSync(foreign);
fs.writeFileSync(path.join(foreign, 'targets.toml'), '[server]\nport = 1\n');
const other = loadConfig({ dir: foreign, env: {} });
ok(errors(other).some((e) => e.startsWith('server: only [target.*]')) && other.config.server.port === 443, 'another table in targets.toml is refused and ignored');
ok(errors(load('[limits]\nsession_serial = 0.9\nsession_stop = 0.9\n')).some((e) => e.startsWith('limits.session_serial: must be below')), 'session_serial equal to session_stop is refused');
const forge = (extra) => warnings(load(`[forgejo]\nurl = "http://git.example.lan"\nrepos = ["a/b"]\n${extra}`)).some((w) => w.startsWith('forgejo.url: http://'));
ok(forge('') && !forge('allow_insecure = true\n'), 'forgejo over http warns unless allow_insecure');
const llm = (extra) => load(`${target(`addresses = ["192.0.2.5"]\n${extra}`)}[local_llm]\ntarget = "box"\n[local_llm.model.m]\nlabel = "m"\nscript = "s"\nlog = "l"\n`).config.local_llm.active;
ok(llm('') === true && llm('enabled = false') === false, 'the local model is off when its target is off');
const cred = path.join(tmp, 'cred');
fs.mkdirSync(path.join(cred, 'credentials'), { recursive: true });
fs.writeFileSync(path.join(cred, 'credentials', 'token'), 'x');
fs.writeFileSync(path.join(cred, 'outside'), 'x');
ok(credentialState('token', { env: {}, dir: cred }) === 'present' && credentialState('../outside', { env: {}, dir: cred }) === 'missing', 'a credential name never leaves the credentials folder');
const bare = path.join(tmp, 'bare');
fs.mkdirSync(bare);
fs.writeFileSync(path.join(bare, 'steward.toml'), 'schema = 1\n');
ok(['auth.rp_id', 'server.tls.cert_dir'].every((k) => loadConfig({ dir: bare, env: {} }).problems.some((p) => p.level === 'required' && p.key === k)), 'missing required keys are reported');
const server = spawnSync(process.execPath, [new URL('../server.js', import.meta.url).pathname], { encoding: 'utf8', timeout: 20_000, env: { ...process.env, STEWARD_CONFIG_DIR: bare } });
ok(server.status === 1 && /configuration not usable/.test(server.stderr) && /auth\.rp_id/.test(server.stderr), 'and the server does not start without them', `${server.status} ${server.stderr.slice(0, 200)}`);

fs.rmSync(tmp, { recursive: true, force: true });
done();
