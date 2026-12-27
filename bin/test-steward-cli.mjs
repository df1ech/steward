#!/usr/bin/env node
// The management and recovery command (bin/steward.js) and bin/ssh-keys-per-target.sh: what is refused, what ends
// sessions, and that a mistyped word or option does nothing (#729, #894).
// Usage: node bin/test-steward-cli.mjs   (temporary database and folders only; nothing is restarted)
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { counter, makeUser, tempData } from './fixtures/harness.mjs';

const BIN = path.dirname(fileURLToPath(import.meta.url));
const tmp = tempData('steward-cli-test');
const { db, setting } = await import('../lib/db.js');
const users = await import('../lib/users.js');
const { ok, done } = counter();

const cli = (args, input = '') => spawnSync(process.execPath, [path.join(BIN, 'steward.js'), ...args], { input, encoding: 'utf8', env: process.env, timeout: 60_000 });
const all = () => JSON.stringify([db.prepare('SELECT name, role, disabled, password FROM users ORDER BY name').all(), db.prepare('SELECT user FROM sessions ORDER BY user').all(), setting('mfa_on')]);
const sessionsOf = (id) => db.prepare('SELECT COUNT(*) n FROM sessions WHERE user = ?').get(id).n;
const GOOD = 'a-long-password\n';

let r = cli(['user', 'add', 'short'], '1234567\n');
ok(r.status === 1 && !users.byName(db, 'short'), 'a password under 8 characters is refused', r.stderr);
ok(cli(['user', 'add', 'eight'], '12345678\n').status === 0 && Boolean(users.byName(db, 'eight')), '8 characters are enough');
const boss = makeUser(db, 'boss', 'admin'), bob = makeUser(db, 'bob', 'user');

// ---------- nothing happens on a word or option too many ----------
for (const args of [
  ['user', 'add', 'carl', '--adminn'], ['user', 'add', 'carl', '--admin', 'x'], ['user', 'list', '--all'], ['user', 'passwd', 'bob', '--force'],
  ['user', 'disable', 'bob', 'eight'], ['user', 'enable', 'bob', 'x'], ['user', 'role', 'bob', 'admin', 'x'], ['user', 'passkey-enroll', 'bob', 'ten'],
  ['user', 'passkey-enroll', 'bob', '5', 'x'], ['passkey-enroll', 'bob', 'ten'], ['passkey-enroll', 'bob', '5', 'x'], ['status', '--json'],
  ['sessions-clear', 'bob'], ['back-up', 'sned'], ['back-up', 'send', 'now'], ['recover', 'password', 'bob', 'x'], ['recover', 'mfa-off', 'bob'],
  ['recover', 'mfa-on', '--keep'], ['recover', 'passkeys-clear', 'bob', 'x'], ['config', 'show', '--jsn'], ['config', 'check', '--fix'], ['restart', '--sho'],
]) {
  const before = all();
  r = cli(args, GOOD);
  ok(r.status === 1 && all() === before, `steward ${args.join(' ')}: refused, nothing changed`, `${r.status} ${(r.stdout + r.stderr).trim().split('\n')[0]}`);
}
r = cli(['back-up', 'sned']);
ok(r.status === 1 && /Unknown back-up command "sned"/.test(r.stderr) && !/Created:/.test(r.stdout), 'a mistyped back-up makes no backup', (r.stdout + r.stderr).slice(0, 200));
// Names of every object's prototype are no commands.
for (const args of [['toString'], ['user', 'toString', 'bob'], ['user', 'constructor', 'bob'], ['recover', 'toString'], ['back-up', 'constructor']]) {
  const before = all();
  r = cli(args);
  ok(r.status === 1 && all() === before, `steward ${args.join(' ')}: exit 1`, String(r.status));
}

// ---------- what ends sessions ----------
ok(sessionsOf(bob.id) === 1 && cli(['user', 'role', 'bob', 'admin']).status === 0 && sessionsOf(bob.id) === 0 && sessionsOf(boss.id) === 1, 'a role change ends the sessions of that user');
ok(cli(['recover', 'mfa-off']).status === 0 && setting('mfa_on') === false && sessionsOf(boss.id) === 1, 'recover mfa-off');
ok(cli(['recover', 'mfa-on']).status === 0 && setting('mfa_on') === true && db.prepare('SELECT COUNT(*) n FROM sessions').get().n === 0, 'recover mfa-on ends every session');

// ---------- ssh-keys-per-target: an id with "_" in it ----------
const conf = path.join(tmp, 'conf'), ssh = path.join(tmp, 'ssh');
fs.mkdirSync(conf);
fs.writeFileSync(path.join(conf, 'steward.toml'), ['schema = 1', '[target.my_box]', 'name = "my box"', 'addresses = ["192.0.2.9"]', 'ssh_user = "root"', ''].join('\n'));
const keys = (...a) => spawnSync(path.join(BIN, 'ssh-keys-per-target.sh'), a, { encoding: 'utf8', env: { ...process.env, NODE: process.execPath, STEWARD_CONFIG_DIR: conf, STEWARD_SSH_DIR: ssh, STEWARD_FROM_IP: '192.0.2.1' } });
for (const [name, good] of [['my_box', true], ['my_box_backup', true], ['my_box_nope', false], ['my', false], ['box_backup', false], ['my_box_', false]]) {
  r = keys('generate', name);
  ok((r.status === 0) === good && fs.existsSync(path.join(ssh, `id_ed25519_${name}`)) === good, `ssh key for "${name}" ${good ? 'is made' : 'is refused'}`, r.stderr.trim());
}
ok(!/work plan|werkplan|item \d/i.test(keys('config').stdout + keys('help').stdout), 'no work plan numbers in the texts of the script');

done();
