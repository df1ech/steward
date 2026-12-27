// Tests of lib/config.js: layers, validation, masking, credentials, features that are off when not configured.
// Usage: node bin/test-config.mjs   (temporary config folders only; reads nothing from /etc/steward)
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { loadConfig, check, show, mask, credentialState, readCredential, isInstructionFile } = await import('../lib/config.js');
const { packageRepository, repositoryUrl } = await import('../lib/config-rules.js');

let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); };
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'steward-config-'));
let n = 0;
// A config folder with the given files (name → content).
function dir(files, required = true) {
  if (required && files['steward.toml']) files = { ...REQ, ...files };
  const d = path.join(root, `c${n++}`);
  fs.mkdirSync(path.join(d, 'conf.d'), { recursive: true });
  for (const [f, s] of Object.entries(files)) fs.writeFileSync(path.join(d, f), s);
  return d;
}
const load = (files, env = {}) => loadConfig({ dir: dir(files), env });
const errors = (r) => r.problems.filter((p) => p.level === 'error');
const has = (r, key, re) => r.problems.some((p) => p.key === key && re.test(p.msg));
// The required keys as a drop-in, so a test's steward.toml can still open its own [server] and [auth] tables.
const BASE = 'schema = 1\n';
const REQ = { 'conf.d/00-required.toml': '[auth]\nrp_id = "steward.example.lan"\n[server]\ntls.cert_dir = "/nonexistent"\n' };

// 1. Defaults: generic, nothing site specific, optional features off.
{
  const r = load({}, { STEWARD_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'cfg-home-')) }); // a fresh home: the path defaults must not depend on this host's old folder names
  const c = r.config;
  ok(r.files.length === 0, 'empty folder: no files read');
  ok(c.server.port === 443 && c.server.bind === '0.0.0.0' && c.paths.data_dir === '/var/lib/steward', 'generic defaults');
  ok(Object.keys(c.target).length === 0 && c.network.lan_cidrs.length === 0 && c.self.name === 'local', 'no targets, no networks, self = local');
  ok(!c.backup.active && !c.local_llm.active && !c.web.active && !c.memory.active && !c.playground.active && !c.notify.ha.active, 'missing optional sections = feature off');
  ok(c.notify.push.active, 'web push is on by default');
  ok(has(r, 'auth.rp_id', /required/) && has(r, 'server.tls.cert_dir', /required/), 'required keys are reported');
  ok(c.limits.session_stop === 0.95 && c.limits.session_serial === 0.6 && c.limits.week_stop === 0.96 && c.limits.week_serial === 0.95 && c.limits.week_ahead === 0.1 && c.limits.since === null, 'limit keys have defaults');
  ok(c.limits.tool_hang_minutes === 180, 'tool_hang_minutes has a default');
  ok(c.paths.reports === path.join(c.paths.workplans, 'reports') && c.paths.memory.startsWith(c.paths.claude.dir), 'derived paths follow their base');
  ok(r.sources['server.port'] === 'default', 'source of a default value is "default"');
}

// 2. Layers: steward.toml < targets.toml < conf.d (alphabetical) < env; tables merge, arrays are replaced.
{
  const r = load({
    'steward.toml': `${BASE}[server]\nport = 8443\n[self]\nname = "main"\naddresses = ["192.0.2.1", "192.0.2.2"]\n[limits]\nworkplan_parallel = 4\n`,
    'targets.toml': '[target.fw]\nname = "Firewall"\naddresses = ["192.0.2.254"]\nssh_user = "admin"\n',
    'conf.d/10-a.toml': '[self]\naddresses = ["192.0.2.9"]\n[target.fw]\nenabled = false\n',
    'conf.d/20-b.toml': '[server]\nport = 9443\n',
  }, { STEWARD_PORT: '10443', STEWARD_WORKPLAN_PARALLEL: '2' });
  const c = r.config;
  ok(errors(r).length === 0, 'layered config without errors', JSON.stringify(errors(r)));
  ok(c.server.port === 10443 && r.sources['server.port'] === 'env STEWARD_PORT', 'env wins over every file');
  ok(c.self.name === 'main' && c.self.addresses.join() === '192.0.2.9', 'drop-in replaces an array as a whole, keeps the other keys');
  ok(c.target.fw.enabled === false && c.target.fw.name === 'Firewall' && c.target.fw.addresses[0] === '192.0.2.254', 'drop-in changes one field of one target');
  ok(r.sources['target.fw.enabled'] === 'conf.d/10-a.toml' && r.sources['target.fw.name'] === 'targets.toml', 'source per value');
  ok(c.limits.workplan_parallel === 2, 'env number override');
}
{
  const r = load({ 'steward.toml': BASE, 'conf.d/20-b.toml': '[server]\nport = 2\n', 'conf.d/10-a.toml': '[server]\nport = 1\n' });
  ok(r.config.server.port === 2, 'drop-ins are applied in alphabetical order');
}

// 3. Validation: unknown keys, wrong types, bad addresses, wrong file for a table, schema version.
{
  const r = load({
    'steward.toml': `${BASE}[server]\nprot = 1\n[network]\nlan_cidrs = ["192.0.2.0/33"]\n[web]\nsearxng_url = "ftp://192.0.2.65"\n[self]\naddresses = ["300.1.1.1"]\nct_id = "x"\n[paths]\ndata_dir = "relative/dir"\n[limits]\nsession_stop = 1.5\n`,
    'targets.toml': '[backup]\npath = "/srv"\n[target.Bad_Id]\nname = "x"\n',
  });
  ok(has(r, 'server.prot', /unknown key.*port/), 'unknown key with a suggestion');
  ok(has(r, 'network.lan_cidrs', /IPv4 network/), 'invalid CIDR');
  ok(has(r, 'web.searxng_url', /http or https/), 'URL must be http(s)');
  ok(has(r, 'self.addresses', /item 1: expected an IP/), 'invalid IP in a list');
  ok(has(r, 'self.ct_id', /integer/), 'wrong type');
  ok(has(r, 'paths.data_dir', /absolute path/), 'relative path refused');
  ok(has(r, 'limits.session_stop', /at most 1/), 'fraction above 1 refused');
  ok(has(r, 'backup', /only \[target/), 'settings table in targets.toml refused');
  ok(has(r, 'target.Bad_Id', /invalid id/), 'invalid target id');
  ok(r.problems.every((p) => p.source), 'every problem names its file');
}
{
  const r = load({ 'steward.toml': 'schema = 2\n' });
  ok(has(r, 'schema', /schema 1/), 'other schema version refused');
  const s = load({ 'steward.toml': 'schema = 1\n[server\n' });
  ok(s.problems.some((p) => /TOML syntax/.test(p.msg)), 'TOML syntax error reported');
  const e = load({ 'steward.toml': BASE }, { STEWARD_PORT: 'abc', STEWARD_LIMIT_USAGE: 'uit', STEWARD_NOT_A_SETTING: '1' });
  ok(has(e, 'server.port', /port number/) && e.problems.find((p) => p.key === 'server.port').source === 'env STEWARD_PORT', 'invalid env value names the variable');
  ok(e.config.limits.usage_fetch === false, 'env boolean accepts "uit"');
  ok(e.problems.some((p) => p.level === 'warning' && /STEWARD_NOT_A_SETTING/.test(p.source)), 'unknown STEWARD_ variable is a warning');
}

// 4. Cross checks and service resolution.
{
  const r = load({
    'steward.toml': `${BASE}[backup]\ntarget = "nas"\npath = "/srv/b"\n[local_llm]\ntarget = "ws"\nmodels_dir = "/srv/llm"\n[local_llm.model.m1]\nlabel = "M1"\nscript = "s.sh"\nlog = "s.log"\n[limits]\nsession_serial = 0.97\n[memory]\ntarget = "pg"\n`,
    'targets.toml': '[target.ws]\nname = "Workstation"\naddresses = ["192.0.2.200"]\nssh_user = "steward"\n[target.pg]\nname = "Playground"\naddresses = ["192.0.2.200"]\nssh_user = "qwen"\n',
  });
  ok(has(r, 'backup.target', /does not exist/), 'service pointing to an unknown target');
  ok(has(r, 'target.pg', /also belongs to ws/), 'same address at two targets');
  ok(has(r, 'limits.session_serial', /below limits.session_stop/), 'session_serial must stay below session_stop');
  ok(r.config.local_llm.active && r.config.local_llm.url === 'http://192.0.2.200:8080' && r.config.local_llm.ssh_user === 'steward', 'local model resolved from its target');
  ok(r.config.memory.host === 'qwen@192.0.2.200', 'memory host = ssh_user@address of its target');
}
{
  const r = load({ 'steward.toml': `${BASE}[backup]\ntarget = "nas"\npath = "/srv/b"\nenabled = false\n`, 'targets.toml': '[target.nas]\nname = "NAS"\naddresses = ["192.0.2.20"]\nssh_user = "backup"\n' });
  ok(!r.config.backup.active && r.config.backup.host === 'backup@192.0.2.20', 'enabled = false switches a configured service off');
}
{
  const r = load({ 'steward.toml': `${BASE}[limits]\nsince = 2026-12-01T00:00:00Z\nsession_stop = 0.95\nsession_serial = 0.6\nweek_stop = 0.96\n` });
  ok(errors(r).length === 0 && r.config.limits.since === '2026-12-01T00:00:00.000Z' && r.config.limits.session_stop === 0.95, 'future limit keys are accepted (rollback stays clean)');
}

// limits.week_ahead (#926): a margin from 0 to 1; 0 is allowed, anything else is refused and the default stays.
for (const [text, want, bad] of [['0.25', 0.25, false], ['0', 0, false], ['1', 1, false], ['-0.1', 0.1, true], ['1.5', 0.1, true], ['"0.2"', 0.1, true], ['true', 0.1, true]]) {
  const r = load({ 'steward.toml': `${BASE}[limits]\nweek_ahead = ${text}\n` });
  ok(r.config.limits.week_ahead === want && has(r, 'limits.week_ahead', /./) === bad, `limits.week_ahead = ${text}: ${bad ? 'refused' : 'accepted'}`);
}

// 5. Masking, show and check.
ok(mask('notify.ha.token', 'abc') === '***' && mask('x.password', 'p') === '***', 'secret-looking keys are masked');
ok(mask('notify.ha.token_credential', 'ha-token') === 'ha-token' && mask('notify.ha.token_file', '/x') === '/x', 'names of secrets are not masked');
{
  const d = dir({ 'steward.toml': `${BASE}[notify.ha]\nurl = "http://192.0.2.70:8123"\nscript = "s"\ntoken_file = "/nonexistent/token"\n` });
  const r = loadConfig({ dir: d, env: {} });
  const rows = show(r);
  ok(rows.some(([k, v, s]) => k === 'notify.ha.url' && v === 'http://192.0.2.70:8123' && s === 'steward.toml'), 'show: value and source');
  ok(rows.some(([k, v]) => k === 'credential.ha-token' && v === 'missing'), 'show: credential only by name and state');
  const c = check(r);
  ok(!c.ok && c.lines.some((l) => /credential ha-token: missing \(needed by notify.ha\)/.test(l)), 'check: missing credential of an enabled feature is an error');
  fs.mkdirSync(path.join(d, 'credentials'));
  fs.writeFileSync(path.join(d, 'credentials', 'ha-token'), 'secret-value\n', { mode: 0o600 });
  // nosemgrep: node_secret — test value
  ok(credentialState('ha-token', { dir: d, env: {} }) === 'present' && readCredential('ha-token', { dir: d, env: {} }) === 'secret-value', 'credential present and read from <dir>/credentials');
  ok(check(r).ok, 'check: OK once the credential exists');
  // nosemgrep: node_secret — test value
  ok(!JSON.stringify(show(r)).includes('secret-value'), 'show never prints the credential content');
  if (process.getuid() !== 0) {
    fs.chmodSync(path.join(d, 'credentials', 'ha-token'), 0o000);
    ok(credentialState('ha-token', { dir: d, env: {} }) === 'unreadable', 'EACCES = present but not readable');
    ok(check(r).lines.some((l) => /present, not readable as/.test(l)) && check(r).ok, 'check: unreadable credential is information, not an error');
    fs.chmodSync(path.join(d, 'credentials', 'ha-token'), 0o600);
  } else console.log('SKIP unreadable credential (running as root)');
  const cd = path.join(root, 'creddir');
  fs.mkdirSync(cd);
  fs.writeFileSync(path.join(cd, 'ha-token'), 'from-systemd');
  ok(readCredential('ha-token', { dir: d, env: { CREDENTIALS_DIRECTORY: cd } }) === 'from-systemd', '$CREDENTIALS_DIRECTORY wins under systemd');
  ok(credentialState('../etc/passwd', { dir: d, env: {} }) === 'missing', 'credential names cannot leave the folder');
}

// 6. A config folder this user cannot enter (before installation: /etc/steward 0700 root) = defaults + env, a warning.
if (process.getuid() !== 0) {
  const d = dir({ 'steward.toml': `${BASE}[server]\nport = 1\n` });
  fs.chmodSync(d, 0o000);
  const r = loadConfig({ dir: d, env: { STEWARD_RP_ID: 'steward.example.lan', STEWARD_CERT: '/nonexistent' } });
  fs.chmodSync(d, 0o700);
  ok(r.files.length === 0 && r.config.server.port === 443 && r.config.auth.rp_id === 'steward.example.lan', 'inaccessible folder: defaults + env');
  ok(r.problems.length === 1 && r.problems[0].level === 'warning' && /not accessible/.test(r.problems[0].msg), 'inaccessible folder is a warning, not an error');
} else console.log('SKIP inaccessible folder (running as root)');

// 7. The fixture used by the other tests is valid.
{
  const r = loadConfig({ env: process.env });
  ok(r.problems.filter((p) => p.level === 'error').length === 0, 'fixture config (bin/fixtures/config) without errors', JSON.stringify(r.problems.slice(0, 3)));
}

// 8. The link to the source code: ui.source_url, else the repository field of package.json, else none.
{
  const source = (toml) => load({ 'steward.toml': `${BASE}[ui]\nsource_url = ${toml}\n` });
  ok(load({}).config.ui.source_url === packageRepository(), 'ui.source_url defaults to the repository of package.json', JSON.stringify(packageRepository()));
  ok(source('"https://git.example.lan/a/b/"').config.ui.source_url === 'https://git.example.lan/a/b', 'ui.source_url from steward.toml wins');
  const off = source('""');
  ok(off.config.ui.source_url === '' && !errors(off).length, 'an empty ui.source_url switches the link off');
  ok(has(source('"javascript:alert(1)"'), 'ui.source_url', /http/) && has(source('"git.example.lan"'), 'ui.source_url', /URL/), 'only an http(s) address is accepted');
  const web = 'https://github.com/a/b';
  const forms = ['a/b', 'github:a/b', web, `${web}.git`, `git+${web}.git`, { type: 'git', url: `git+${web}.git` }];
  ok(forms.every((f) => repositoryUrl(f) === web), 'every usual form of the repository field gives the web address', forms.map(repositoryUrl).join(' '));
  ok([undefined, null, '', {}, { url: 7 }, 'git@github.com:a/b.git', 'javascript:alert(1)', 'file:///etc'].every((f) => repositoryUrl(f) === ''), 'anything that is no web address gives no link');
}

// Every option the example file names (also the ones behind a #) and every environment variable is known to the schema:
// an option that drops out of it makes a documented setting an "unknown key".
{
  const app = path.dirname(import.meta.dirname);
  const unknown = (r) => r.problems.filter((p) => /unknown key/.test(p.msg)).map((p) => p.key);
  const wrong = [], names = [];
  let section = '';
  for (const line of fs.readFileSync(path.join(app, 'deploy/config/steward.example.toml'), 'utf8').split('\n')) {
    const head = line.match(/^(?:# ?)?\[([a-z_.0-9-]+)\]/);
    if (head) { section = head[1]; continue; }
    const key = line.match(/^(?:# ?)?([a-z_]+(?:\.[a-z_]+)*) = (?!true\|)["\d[tf{]/)?.[1];
    if (!key || !section) continue;
    names.push(`${section}.${key}`);
    if (unknown(load({ 'steward.toml': `${BASE}${section}.${key} = "x"\n`, 'conf.d/00-required.toml': '' })).length) wrong.push(`${section}.${key}`);
  }
  ok(names.length > 40 && names.includes('limits.wait_watch') && names.includes('limits.tool_hang_minutes'), 'the example file is read', String(names.length));
  ok(wrong.length === 0, 'every option of the example file is known', wrong.join(', '));
  const env = [...fs.readFileSync(path.join(app, 'lib/config.js'), 'utf8').matchAll(/\b(STEWARD_[A-Z_]+): \['([a-z_.]+)'/g)];
  const lost = env.filter(([, name, key]) => { const r = load({}, { [name]: '1' }); return unknown(r).length || !(key in r.sources); }).map(([, name]) => name);
  ok(env.length > 40 && lost.length === 0, 'every environment variable sets a known option', `${env.length}: ${lost.join(', ')}`);
  ok(load({}, { STEWARD_WAIT_WATCH: 'load=1' }).config.limits.wait_watch === 'load=1', 'limits.wait_watch comes from its variable');
}

// Instruction files: only NN-*.md (Claude) and local-NN-*.md (local model) are prompt text.
ok(isInstructionFile('10-site.md', false) && !isInstructionFile('10-site.md', true), 'NN-*.md goes to Claude only');
ok(isInstructionFile('local-20-user.md', true) && !isInstructionFile('local-20-user.md', false), 'local-NN-*.md goes to the local model only');
ok(!isInstructionFile('health-report.md', false) && !isInstructionFile('health-report.md', true), 'health-report.md is never prompt text');
ok(!isInstructionFile('10-site.md.bak', false) && !isInstructionFile('notes.md', false), 'other names are ignored');

fs.rmSync(root, { recursive: true, force: true });
console.log(`${good} OK, ${bad} FAIL`);
process.exit(bad ? 1 : 0);
