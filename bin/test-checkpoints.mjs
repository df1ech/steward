// File checkpoints (#108), net diff (#109) and fork tree (#110): capture before a write, restore on rewind through the
// level and machine-rule gate, no copy of secrets, only files of this chat; routes with the 403/404 cases.
// Usage: node bin/test-checkpoints.mjs   (throwaway database and folders)
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { tempData, counter, makeUser } from './fixtures/harness.mjs';
tempData('ckpt');
const { ok, done } = counter();

const { chatApp } = await import('./fixtures/harness.mjs');
const { app, db, agent } = await chatApp();
const { config } = await import('../lib/config.js');
const ck = await import('../lib/checkpoints.js');
const { netDiff } = await import('../lib/net-diff.js');
const ft = await import('../lib/fork-tree.js');
await import('../lib/checkpoint-routes.js'); // registered through chat-routes; named here for the coverage map
const { setRules } = await import('../lib/agent/rules.js');

const LOCAL = config.self.name;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ckptfiles-'));
const file = (n, text) => { const p = path.join(dir, n); if (text !== undefined) fs.writeFileSync(p, text); return p; };
const admin = makeUser(db, 'boss', 'admin');
const alice = makeUser(db, 'alice', 'user');
const bob = makeUser(db, 'bob', 'user');
const chat = agent.fresh('ask', 'sonnet', 'low', { owner: alice.id });
const other = agent.fresh('ask', 'sonnet', 'low', { owner: alice.id });
const say = (c, text) => Number(db.prepare("INSERT INTO messages (conversation, time, role, text) VALUES (?, ?, 'user', ?)").run(c, Date.now(), text).lastInsertRowid);
const call = (who, method, url, payload = method === 'GET' ? undefined : {}) => app.inject({ method, url, payload, headers: { cookie: who.cookie, 'content-type': 'application/json' } });

// --- capture: pre-image once per turn, absent files, tools and machines that do not count
const a = file('a.txt', 'one\ntwo\n');
const m1 = say(chat, 'turn 1');
ok(ck.capture(chat, 'Write', { file_path: a, content: 'x' }, LOCAL), 'Write on a local file is captured');
fs.writeFileSync(a, 'x');
ok(!ck.capture(chat, 'Edit', { file_path: a }, LOCAL), 'a second write in the same turn keeps the first pre-image');
const created = file('new.txt');
ok(ck.capture(chat, 'Write', { file_path: created, content: 'n' }, LOCAL), 'a file that does not exist yet is captured as absent');
fs.writeFileSync(created, 'n');
ok(!ck.capture(chat, 'Bash', { file_path: a }, LOCAL), 'Bash is not captured');
ok(!ck.capture(chat, 'Write', { file_path: a }, 'some-other-host'), 'a remote machine is not captured');
ok(!ck.capture(chat, 'Write', { file_path: 'relative.txt' }, LOCAL), 'a relative path is not captured');
// A second turn changes the same file again
const m2 = say(chat, 'turn 2');
ok(ck.capture(chat, 'Write', { file_path: a, content: 'y' }, LOCAL), 'the next turn gets its own pre-image');
fs.writeFileSync(a, 'y');
// A file of another chat is not part of this chat's restore
const foreign = file('foreign.txt', 'mine');
say(other, 'other turn'); ck.capture(other, 'Write', { file_path: foreign, content: 'z' }, LOCAL); fs.writeFileSync(foreign, 'z');

// --- secrets: no copy, never restorable
const sec = file('plain.cfg', 'password: hunter2hunter2\n');
const m3 = say(chat, 'turn 3');
ok(ck.capture(chat, 'Write', { file_path: sec, content: 'new' }, LOCAL), 'a secret file still gets a (masked) row');
const secRow = db.prepare('SELECT * FROM ckpt_files WHERE path = ?').get(sec);
ok(secRow.masked === 1 && secRow.hash === null, 'content with a secret is masked and has no stored blob');
ok(!db.prepare('SELECT 1 FROM ckpt_blobs WHERE content LIKE ?').get('%hunter2%'), 'the secret text is nowhere in the blob table');
const pw = path.join(dir, 'password.txt'); fs.writeFileSync(pw, 'plain');
ck.capture(chat, 'Write', { file_path: pw, content: 'q' }, LOCAL);
ok(db.prepare('SELECT masked FROM ckpt_files WHERE path = ?').get(pw).masked === 1, 'a secret-looking path is masked');
fs.writeFileSync(sec, 'new');

// --- plan and restore
const planAll = ck.plan(chat, m1);
ok(planAll.length === 4 && planAll.find((f) => f.path === a).allowed, 'plan from turn 1 lists the files of this chat', JSON.stringify(planAll.map((f) => f.path.split('/').pop())));
ok(!planAll.some((f) => f.path === foreign), "a file of another chat is not in this chat's plan");
ok(planAll.find((f) => f.path === sec).allowed === false, 'the masked file is not restorable');
let threw = false; try { ck.restoreFiles(chat, m1, {}); } catch { threw = true; }
ok(threw && fs.readFileSync(a, 'utf8') === 'y', 'restoring without confirmation does nothing');
// level plan and a read rule on this machine refuse
db.prepare("UPDATE conversations SET level = 'plan' WHERE id = ?").run(chat);
let r = ck.restoreFiles(chat, m1, { confirm: true });
ok(r.restored.length === 0 && fs.readFileSync(a, 'utf8') === 'y', 'plan level: nothing restored');
db.prepare("UPDATE conversations SET level = 'ask' WHERE id = ?").run(chat);
setRules(chat, { [LOCAL]: 'read' });
r = ck.restoreFiles(chat, m1, { confirm: true });
ok(r.restored.length === 0 && /read-only/.test(r.skipped[0].reason) && fs.readFileSync(a, 'utf8') === 'y', 'a machine on a read rule: restore refused');
setRules(chat, {});
// restoring from turn 2 only touches turn-2 changes
r = ck.restoreFiles(chat, m2, { confirm: true });
ok(fs.readFileSync(a, 'utf8') === 'x' && fs.existsSync(created), 'restore from turn 2: a.txt back to its turn-2 start, the file of turn 1 stays');
// full restore from turn 1
r = ck.restoreFiles(chat, m1, { confirm: true });
ok(fs.readFileSync(a, 'utf8') === 'one\ntwo\n', 'restore from turn 1: original content back');
ok(!fs.existsSync(created), 'a file Claude created is deleted');
ok(fs.readFileSync(sec, 'utf8') === 'new' && r.skipped.some((s) => s.path === sec && s.masked), 'the masked file is left alone and reported');
ok(fs.readFileSync(foreign, 'utf8') === 'z', "another chat's file untouched");
ok(db.prepare("SELECT COUNT(*) n FROM messages WHERE conversation = ? AND role = 'system'").get(chat).n >= 3, 'every restore is noted in the chat');
// path outside the viewable folders is refused even when stored
db.prepare("INSERT INTO ckpt_files (conversation, turn, time, machine, path, hash, absent, masked) VALUES (?, ?, ?, ?, '/etc/hostname-ckpt-test', NULL, 1, 0)").run(chat, m3 + 1, Date.now(), LOCAL);
ok(ck.plan(chat, m3 + 1)[0].allowed === false, 'a path outside the allowed folders is not restorable');
ck.forget(chat, m2);
ok(JSON.stringify(ck.plan(chat, m1).map((f) => f.path).sort()) === JSON.stringify([a, created].sort()), 'forget drops the points from the rewind on, the earlier ones stay', JSON.stringify(ck.plan(chat, m1).map((f) => f.path)));
ok(!db.prepare('SELECT 1 FROM ckpt_files WHERE conversation = ? AND turn >= ?').get(chat, m2), 'no rows left from the rewound turn');

// --- gc
db.prepare('UPDATE ckpt_files SET time = 1').run();
ck.gc();
ok(db.prepare('SELECT COUNT(*) n FROM ckpt_files WHERE hash IS NOT NULL').get().n === 0 && db.prepare('SELECT COUNT(*) n FROM ckpt_blobs').get().n === 0, 'gc removes the content of old rows');
ok(db.prepare('SELECT COUNT(*) n FROM (SELECT 1 FROM ckpt_files WHERE masked = 2 GROUP BY conversation, path HAVING COUNT(*) > 1)').get().n === 0, 'one expired row per file stays');
db.prepare('DELETE FROM ckpt_files').run();
// A file changed in turn 1 (40 days ago) and turn 2 (5 days ago): after the cleaning turn 1 has no state, instead of that of turn 2.
{
  const old = file('old.txt', 'ORIGINAL');
  const o1 = say(chat, 'old 1'); ck.capture(chat, 'Write', { file_path: old, content: 'x' }, LOCAL); fs.writeFileSync(old, 'AFTER TURN 1');
  const o2 = say(chat, 'old 2'); ck.capture(chat, 'Write', { file_path: old, content: 'x' }, LOCAL); fs.writeFileSync(old, 'AFTER TURN 2');
  const made = path.join(path.dirname(old), 'made.txt');
  const age = db.prepare('UPDATE ckpt_files SET time = ? WHERE conversation = ? AND turn = ?');
  ck.capture(chat, 'Write', { file_path: made, content: 'x' }, LOCAL);
  age.run(Date.now() - 40 * 86400e3, chat, o1); age.run(Date.now() - 5 * 86400e3, chat, o2);
  ok(netDiff(chat, o1).files.find((f) => f.path === old).before === 'ORIGINAL' && netDiff(chat, o1).incomplete === false, 'before the cleaning: the original state');
  ck.gc();
  const n = netDiff(chat, o1), f = n.files.find((x) => x.path === old);
  ok(n.incomplete === true && f.expired && !f.beforeKnown && f.before === null && !f.masked, 'after it: the diff says that it is incomplete', JSON.stringify(f));
  const p = ck.plan(chat, o1).find((x) => x.path === old);
  ok(!p.allowed && /30 days/.test(p.reason), 'a rewind to that point does not offer the later state', JSON.stringify(p));
  const r = ck.restoreFiles(chat, o1, { confirm: true });
  ok(fs.readFileSync(old, 'utf8') === 'AFTER TURN 2' && r.skipped.some((x) => x.path === old), 'and does not write it');
  ok(ck.plan(chat, o2).find((x) => x.path === old).allowed && netDiff(chat, o2).incomplete === false, 'a point within the 30 days still works');
}

// --- net diff
const nd = file('nd.txt', 'v0\n');
const n1 = say(chat, 'net 1'); ck.capture(chat, 'Write', { file_path: nd, content: 'v1' }, LOCAL); fs.writeFileSync(nd, 'v1\n');
const n2 = say(chat, 'net 2'); ck.capture(chat, 'Write', { file_path: nd, content: 'v2' }, LOCAL); fs.writeFileSync(nd, 'v2\n');
const n3 = say(chat, 'net 3');
db.prepare('INSERT INTO cost_log (time, conversation, amount) VALUES (?, ?, ?)').run(Date.now(), chat, 0.5);
let d = netDiff(chat, n1, n3);
ok(d.files.length === 1 && d.files[0].before === 'v0\n' && d.files[0].after === 'v2\n', 'net diff: earliest pre-image against the state at the end point', JSON.stringify(d.files[0]));
d = netDiff(chat, n1, n2);
ok(d.files[0].after === 'v1\n', 'net diff to a middle point uses the later pre-image as its end state');
d = netDiff(chat, n1);
ok(d.files[0].after === 'v2\n' && d.cost >= 0.5, 'open end = current file, with the cost in the range', String(d.cost));
let bad = null; try { netDiff(chat, n3, n1); } catch (e) { bad = e.message; }
ok(/after the start/.test(bad || ''), 'reversed points are refused');
bad = null; try { netDiff(chat, 999999); } catch (e) { bad = e.message; }
ok(!!bad, 'an unknown point is refused');
const same = file('same.txt', 's\n');
ck.capture(chat, 'Write', { file_path: same, content: 's' }, LOCAL); fs.writeFileSync(same, 'changed'); fs.writeFileSync(same, 's\n');
ok(netDiff(chat, n3).files.find((f) => f.path === same)?.same === true, 'a file changed and changed back has no net change');
ok(netDiff(chat, n1).files.find((f) => f.path === nd) && netDiff(chat, n1, n3).files.every((f) => f.masked === false), 'unmasked files are plain');

// --- fork tree
const kid = agent.fresh('ask', 'sonnet', 'low', { owner: alice.id });
const kidOfBob = agent.fresh('ask', 'sonnet', 'low', { owner: bob.id });
ft.noteFork(kid, chat, n1); ft.noteFork(kidOfBob, chat, n2); ft.noteRewind(kid, n1, 3, 'back then');
let t = ft.tree(kid);
ok(t.root === chat && t.nodes.length === 3 && t.nodes.find((n) => n.id === kid).rewinds.length === 1, 'tree: root found from a fork, rewind listed');
ok(t.nodes.find((n) => n.id === kid).atText === 'net 1' && t.nodes.find((n) => n.id === kid).parent === chat, 'tree: fork point and parent recorded');
t = ft.tree(chat, (id) => id !== kidOfBob);
ok(!t.nodes.some((n) => n.id === kidOfBob) && t.nodes.length === 2, 'tree: a chat the user cannot see is left out');

// --- routes
const url = (c, s) => `/api/conversations/${c}/${s}`;
let res = await call(alice, 'GET', url(chat, `fork-tree`));
ok(res.statusCode === 200 && !res.json().nodes.some((n) => n.id === kidOfBob), 'route: owner sees the tree without the other user\'s fork');
res = await call(admin, 'GET', url(chat, 'fork-tree'));
ok(res.statusCode === 200 && res.json().nodes.some((n) => n.id === kidOfBob), 'route: admin sees every node');
res = await call(bob, 'GET', url(chat, 'fork-tree'));
ok(res.statusCode === 404, 'route: a stranger gets 404 on the tree', String(res.statusCode));
res = await call(bob, 'GET', url(chat, `changes/net?from=${n1}`));
ok(res.statusCode === 404, 'route: a stranger gets 404 on the net diff');
res = await call(alice, 'GET', url(chat, `changes/net?from=${n1}&to=${n3}`));
ok(res.statusCode === 200 && res.json().files.length >= 1, 'route: owner reads the net diff');
res = await call(alice, 'GET', url(chat, `checkpoints?message=${n1}`));
ok(res.statusCode === 200, 'route: owner reads the checkpoint plan');
res = await call(bob, 'GET', url(chat, `checkpoints?message=${n1}`));
ok(res.statusCode === 404, 'route: a stranger gets 404 on the plan');
res = await call(alice, 'POST', url(chat, 'checkpoints/restore'), { message: n1, confirm: true });
ok(res.statusCode === 403, 'route: a non-admin owner cannot restore files (403)', String(res.statusCode));
res = await call(bob, 'POST', url(chat, 'checkpoints/restore'), { message: n1, confirm: true });
ok(res.statusCode === 404 || res.statusCode === 403, 'route: a stranger cannot restore', String(res.statusCode));
res = await call(admin, 'POST', url(chat, 'checkpoints/restore'), { message: n1 });
ok(res.statusCode === 400 && fs.readFileSync(nd, 'utf8') === 'v2\n', 'route: admin without confirm = 400, nothing restored');
res = await call(admin, 'POST', url(chat, 'checkpoints/restore'), { message: n1, confirm: true });
ok(res.statusCode === 200 && fs.readFileSync(nd, 'utf8') === 'v0\n', 'route: admin with confirm restores', String(res.statusCode));

// --- #705: a message number of another chat selects nothing, neither for the plan nor for a restore
{
  const c1 = agent.fresh('ask', 'sonnet', 'low', { owner: alice.id }), c2 = agent.fresh('ask', 'sonnet', 'low', { owner: alice.id });
  const n = say(c1, 'first chat');
  const f = file('other-chat.txt', 'old');
  say(c2, 'second chat'); ck.capture(c2, 'Write', { file_path: f, content: 'new' }, LOCAL); fs.writeFileSync(f, 'new');
  for (const id of [n, 999999, 'x']) {
    const plan = await call(admin, 'GET', `/api/conversations/${c2}/checkpoints?message=${id}`);
    const back = await call(admin, 'POST', url(c2, 'checkpoints/restore'), { message: id, confirm: true });
    ok(plan.statusCode === 404 && back.statusCode === 404 && fs.readFileSync(f, 'utf8') === 'new', `#705: message ${id} is not of this chat`, `${plan.statusCode} ${back.statusCode}`);
  }
}
// --- #774: a change by hand (or by a command) after Claude's last write is reported, for every kind of change
{
  const c = agent.fresh('ask', 'sonnet', 'low', { owner: alice.id });
  const n = say(c, 'turn');
  const cases = [['left alone', (p) => p, false], ['a line added', (p) => fs.appendFileSync(p, 'by hand\n'), true], ['removed', (p) => fs.rmSync(p), true], ['rewritten', (p) => fs.writeFileSync(p, 'other'), true]];
  for (const [i, [name, hand, expected]] of /** @type {[string, (p: string) => unknown, boolean][]} */ (cases).entries()) {
    const p = file(`hand${i}.txt`, 'before\n');
    ck.capture(c, 'Write', { file_path: p, content: 'claude\n' }, LOCAL, `call-${i}`);
    fs.writeFileSync(p, 'claude\n'); ck.written(`call-${i}`);
    hand(p);
    const row = /** @type {any} */ (ck.plan(c, n).find((x) => x.path === p));
    ok(row.allowed && row.changed === expected, `#774: ${name}`, JSON.stringify(row));
  }
  // a second write in the same turn moves the state that is compared with; a failed one does not
  const p = file('twice.txt', 'before\n');
  ck.capture(c, 'Write', { file_path: p }, LOCAL, 'w1'); fs.writeFileSync(p, 'one'); ck.written('w1');
  ck.capture(c, 'Edit', { file_path: p }, LOCAL, 'w2'); fs.writeFileSync(p, 'two'); ck.written('w2');
  ok(/** @type {any} */ (ck.plan(c, n).find((x) => x.path === p)).changed === false, '#774: the last write of the turn counts');
  ck.capture(c, 'Edit', { file_path: p }, LOCAL, 'w3'); ck.written('w3', true);
  fs.writeFileSync(p, 'hand');
  ok(/** @type {any} */ (ck.plan(c, n).find((x) => x.path === p)).changed === true, '#774: a failed write is not Claude\'s state');
}
// --- #811: a file that is not UTF-8 gets no copy, so nothing can put damaged bytes back
{
  const c = agent.fresh('ask', 'sonnet', 'low', { owner: alice.id });
  const n = say(c, 'turn');
  const p = file('latin1.txt'); fs.writeFileSync(p, Buffer.from('caf\xe9\n', 'latin1'));
  ck.capture(c, 'Write', { file_path: p }, LOCAL);
  fs.writeFileSync(p, 'cafe\n');
  ok(ck.plan(c, n)[0].allowed === false, '#811: no restore of a file that was not UTF-8');
}

fs.rmSync(dir, { recursive: true, force: true });
done();
