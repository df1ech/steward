#!/usr/bin/env node
// Web users (lib/users.js): names are a safe charset only, roles are admin|user only, the last active admin can be
// neither disabled nor demoted, a new password or disabling ends that user's sessions (and nobody else's), the
// recovery route always ends as an enabled admin without old sessions, and the users migration runs once.
// Usage: node bin/test-users.mjs   (throwaway database)
import './fixtures/env.mjs';
import { tempData, counter, makeUser } from './fixtures/harness.mjs';

tempData('users');
process.env.STEWARD_MULTI_USER = '1';
const { ok, done } = counter();
const { db, setting, setSetting } = await import('../lib/db.js');
const users = await import('../lib/users.js');

const throws = (fn) => { try { fn(); return ''; } catch (e) { return e.message; } };
const sessionsOf = (id) => db.prepare('SELECT COUNT(*) n FROM sessions WHERE user = ?').get(id).n;

for (const bad of ['', 'Admin', '-x', '.x', '_x', 'a b', 'a/b', '../etc', 'a'.repeat(33), 'é', 'a\n', 'a;b', null]) ok(!users.validName(bad), `invalid name refused: ${JSON.stringify(bad)}`);
for (const good of ['a', 'admin', 'jan.de-vries_2', '0x', 'a'.repeat(32)]) ok(users.validName(good), `valid name accepted: ${good}`);

ok(/Invalid name/.test(throws(() => users.add(db, '../x', 'h'))), 'add() refuses an invalid name');
ok(/Unknown role/.test(throws(() => users.add(db, 'eve', 'h', 'root'))), 'add() refuses a role other than admin/user');
const firstId = Number(users.add(db, 'first', 'h', 'admin'));
ok(/already exists/.test(throws(() => users.add(db, 'first', 'h'))), 'add() refuses a duplicate name');
ok(users.byName(db, 'first')?.role === 'admin' && users.add(db, 'plain', 'h') && users.byName(db, 'plain').role === 'user', 'the default role is user');

ok(/last active admin/.test(throws(() => users.setDisabled(db, 'first', true))), 'the last active admin cannot be disabled');
ok(/last active admin/.test(throws(() => users.setRole(db, 'first', 'user'))), 'the last active admin cannot be demoted');
ok(/Unknown role/.test(throws(() => users.setRole(db, 'plain', 'superuser'))), 'setRole refuses an unknown role');
{
  const second = makeUser(db, 'second', 'admin');
  const bystander = makeUser(db, 'bystander', 'user');
  ok(throws(() => users.setDisabled(db, 'first', true)) === '' && users.byName(db, 'first').disabled === 1, 'with a second admin the first can be disabled');
  ok(/last active admin/.test(throws(() => users.setRole(db, 'second', 'user'))), 'a disabled admin does not count as the other active admin');
  users.setDisabled(db, 'first', false);
  ok(users.setPassword(db, 'second', 'h2') === 1 && sessionsOf(second.id) === 0, 'a new password ends the sessions of that user');
  ok(sessionsOf(bystander.id) === 1, '... and leaves the sessions of other users alone');
  const victim = makeUser(db, 'victim', 'user');
  ok(users.setDisabled(db, 'victim', true) === 1 && sessionsOf(victim.id) === 0, 'disabling ends the sessions of that user');
  ok(/Unknown user/.test(throws(() => users.setPassword(db, 'nobody', 'h'))), 'an unknown user is an error, not a silent no-op');
}
{
  const locked = makeUser(db, 'locked', 'user');
  db.prepare('UPDATE users SET disabled = 1 WHERE id = ?').run(locked.id);
  users.recoverAdmin(db, 'locked', 'new-hash');
  const u = users.byName(db, 'locked');
  ok(u.role === 'admin' && u.disabled === 0 && u.password === 'new-hash' && sessionsOf(locked.id) === 0, 'recoverAdmin: enabled admin with the new hash and no old sessions');
  users.recoverAdmin(db, 'fresh-admin', 'h3');
  ok(users.byName(db, 'fresh-admin')?.role === 'admin', 'recoverAdmin creates the admin when it does not exist');
}
{
  ok(users.migrateUsers(db).length === 0, 'the users migration has nothing to do a second time');
  ok(users.migrateUsers(db, { dryRun: true }).length === 0, '... also in a dry run');
  ok(users.activeAdmins(db) >= 2 && users.adminNames(db).includes('first'), 'activeAdmins/adminNames see the admins');
}
{
  const until = users.openEnroll(setting, setSetting, firstId, 10);
  ok(until > Date.now() && users.enrollUntil(setting, firstId) === until, 'a passkey enrolment window opens per user');
  ok(users.enrollUntil(setting, firstId + 1000) === 0, '... and not for another user');
  users.closeEnroll(setting, setSetting, firstId);
  ok(users.enrollUntil(setting, firstId) === 0, 'closeEnroll closes it');
}
done();
