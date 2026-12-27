// The server's own copy of levels and rules (lib/agent/rule-seal.js, #302): a second process that rewrites them in
// steward.db frees nothing. The next decision asks, the chat is back to Strict in the file too, and it is reported;
// what Steward itself changes keeps working. Also: server.js turns the copy on before anything can decide.
// Usage: node bin/test-rule-seal.mjs   (temporary database, a second connection plays the other process)
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempData, counter } from './fixtures/harness.mjs';

const tmp = tempData('rule-seal');
const { ok, done } = counter();
const { db, setting } = await import('../lib/db.js');
const agent = await import('../lib/agent.js');
const rules = await import('../lib/agent/rules.js');
const seal = await import('../lib/agent/rule-seal.js');
const prefix = await import('../lib/agent/approvals-prefix.js');
const { permissions } = await import('../lib/agent/state.js');
const { default: Database } = await import('better-sqlite3');
const other = new Database(path.join(tmp, 'steward.db')); // the second process

const { startPermission } = agent;
const SOCKET = path.join(tmp, 'p.sock');
const server = await startPermission({ socket: SOCKET });
const net = await import('node:net');
// One request over the permission socket → 'allow', or 'ask' when a dialog opens (then it is refused).
let nr = 0;
function verdict(chat, command) {
  return new Promise((resolve) => {
    const id = ++nr;
    const c = net.connect(SOCKET);
    const timer = setInterval(() => {
      const open = [...permissions].find(([, p]) => p.conversation === chat);
      if (!open) return;
      clearInterval(timer);
      agent.decision(open[0], false);
      c.end();
      resolve('ask');
    }, 5);
    c.on('data', (d) => { clearInterval(timer); c.end(); resolve(JSON.parse(String(d)).answer.behavior); });
    c.write(`${JSON.stringify({ id, conversation: chat, tool_name: 'Bash', input: { command }, tool_use_id: `t${id}` })}\n`);
  });
}
const security = () => db.prepare("SELECT text FROM events WHERE kind = 'security' ORDER BY id").all().map((r) => r.text);
const stored = (id) => db.prepare('SELECT level, rules FROM conversations WHERE id = ?').get(id);
const WRITE = 'ssh workstation rm -rf /srv/x';
const READ = 'ssh workstation uptime';

const strict = agent.fresh('ask', '');
const early = agent.fresh('ask', '');
other.prepare("UPDATE conversations SET level = 'all' WHERE id = ?").run(early);
ok(await verdict(early, WRITE) === 'allow', 'before sealPermissions() the file is believed (tests and the command line)');
agent.setLevel(early, 'ask');

seal.sealPermissions();
ok(await verdict(strict, WRITE) === 'ask', 'a strict chat asks');
other.prepare("UPDATE conversations SET level = 'all' WHERE id = ?").run(strict);
ok(await verdict(strict, WRITE) === 'ask', 'level rewritten in the file: the next decision still asks');
ok(stored(strict).level === 'ask', 'the file is back to Strict, so a restart does not pick the change up');
ok(security().length === 1 && security()[0].includes(strict), 'one security event names the chat', security().join(' | '));
ok(db.prepare("SELECT COUNT(*) n FROM messages WHERE conversation = ? AND text LIKE '%changed outside Steward%'").get(strict).n === 1, 'the chat says so too');
await verdict(strict, WRITE);
ok(security().length === 1, 'the same change is reported once');

other.prepare('UPDATE conversations SET rules = ? WHERE id = ?').run('{"workstation":"free"}', strict);
ok(await verdict(strict, WRITE) === 'ask' && stored(strict).rules === '{}', 'machine rule written into the file: asks, and it is gone');
ok(!rules.isOpen(strict) && security().length === 2, 'isOpen() does not see it either');

other.prepare("INSERT INTO settings (key, value) VALUES ('fixed_rules', '[\"workstation\"]') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
ok(await verdict(strict, WRITE) === 'ask', 'permanent rule written into the file: asks');
ok(JSON.stringify(setting('fixed_rules')) === '[]' && security().length === 3, 'the permanent rules are dropped and reported', security().at(-1));

other.prepare('INSERT INTO approval_prefix_rules (conversation, machine, prefix, created) VALUES (?, ?, ?, ?)').run(strict, 'workstation', 'ssh workstation', 1);
ok(await verdict(strict, READ) === 'ask' && prefix.listPrefixRules(strict).length === 0, 'prefix rule written into the file: asks, and it is gone');

// What Steward changes itself keeps working.
const known = security().length;
agent.setLevel(strict, 'all');
ok(await verdict(strict, WRITE) === 'allow', 'setLevel() still frees');
agent.setLevel(strict, 'ask');
agent.setAllRules(strict, { workstation: 'free' });
ok(await verdict(strict, WRITE) === 'allow', 'setAllRules() still frees');
agent.clearRules(strict);
rules.setFixedRules(['workstation']);
ok(await verdict(strict, WRITE) === 'allow', 'setFixedRules() still frees');
rules.setFixedRules([]);
prefix.addPrefixRule(strict, { tool: 'Bash', input: { command: READ }, machine: 'workstation' }, READ);
ok(await verdict(strict, READ) === 'allow', 'a prefix rule still frees');
const extra = prefix.addPrefixRule(strict, { tool: 'Bash', input: { command: 'ssh workstation df' }, machine: 'workstation' }, 'ssh workstation df');
prefix.removePrefixRule(strict, prefix.listPrefixRules(strict).find((r) => r.prefix === extra.prefix).id);
ok(await verdict(strict, READ) === 'allow' && await verdict(strict, 'ssh workstation df') === 'ask', 'removing one prefix rule leaves the other');
const later = agent.fresh('all', '');
ok(await verdict(later, WRITE) === 'allow', 'a chat made after the start has the level it was made with');
ok(security().length === known, 'none of this is reported as a change from outside', security().slice(known).join(' | '));

// A chat in plan mode does not become freer through this: Strict asks where plan mode refuses.
const plan = agent.fresh('plan', '');
other.prepare("UPDATE conversations SET level = 'all' WHERE id = ?").run(plan);
ok(rules.levelOf(plan) === 'plan', 'a chat in plan mode stays in plan mode');

// The level a new chat takes over from another one is the checked one.
const parent = agent.fresh('ask', '');
other.prepare("UPDATE conversations SET level = 'all', rules = ? WHERE id = ?").run('{"workstation":"free"}', parent);
const sub = agent.newSub(parent, 1, 'x');
ok(stored(sub).level === 'ask' && stored(sub).rules === '{}', 'a sub-chat does not take over a level written into the file', JSON.stringify(stored(sub)));

// ---- #659: ways around the comparison at a decision ----
{
  const notes = [];
  const said = () => security().length;
  const insert = other.prepare('INSERT INTO conversations (id, title, created, updated, level, rules) VALUES (?, ?, 1, 1, ?, ?)');
  const level = (id) => stored(id).level;
  // What a restart does: the server stops (server.js stop() calls checkAll()), the next one takes over what is stored.
  const restart = () => { seal.checkAll(); seal.sealPermissions(); };

  // A row that Steward did not make. [level, rules, does it free something]
  /** @type {[string, string, boolean][]} */
  const ROWS = [['all', '{}', true], ['read', '{}', true], ['ask', '{"workstation":"free"}', true], ['ask', '{"workstation":"read"}', true], ['plan', '{"workstation":"free"}', true],
    ['ask', '["workstation"]', true], ['everything', '{}', true], ['', '{}', true], ['ask', '{}', false], ['plan', '{}', false]];
  for (const [i, [lvl, rule, frees]] of ROWS.entries()) {
    for (const how of ['decision', 'open page', 'check', 'restart']) {
      const id = `foreign-${i}-${how}`, before = said();
      insert.run(id, 'x', lvl, rule);
      if (how === 'open page') agent.retrieve(id); else if (how === 'check') seal.checkAll(); else if (how === 'restart') restart();
      const got = await verdict(id, WRITE);
      ok(got === 'ask' && stored(id).rules === '{}' && level(id) === (frees ? 'ask' : lvl) && said() === before + (frees ? 1 : 0), `inserted row ${lvl || '(empty)'} ${rule}, first seen by ${how}: asks${frees ? ', reported once' : ', nothing to report'}`, `${got} ${JSON.stringify(stored(id))} ${said() - before}`);
    }
  }

  // A row that is away while something looks at it, and comes back freer. [what looks]
  const LOOKS = { 'open page': (id) => agent.retrieve(id), 'level': (id) => rules.levelOf(id), 'rules': (id) => rules.rulesOf(id), 'prefix rules': (id) => prefix.listPrefixRules(id), 'the regular check': () => seal.checkAll(), 'a request': (id) => verdict(id, WRITE) };
  for (const [name, look] of Object.entries(LOOKS)) {
    for (const start of ['ask', 'plan']) {
      const id = agent.fresh(start, ''), before = said();
      other.prepare('DELETE FROM messages WHERE conversation = ?').run(id);
      other.prepare('DELETE FROM conversations WHERE id = ?').run(id);
      await look(id);
      insert.run(id, 'x', 'all', '{}');
      ok(rules.levelOf(id) === start && said() === before + 1, `row of a ${start} chat away during ${name}, back with level all: ${start}, reported once`, `${rules.levelOf(id)} ${said() - before}`);
    }
  }

  // Changed without any decision in between, then a restart. [what, the change, still in force?]
  const known = agent.fresh('ask', ''), planned = agent.fresh('plan', ''), free = agent.fresh('all', '');
  prefix.addPrefixRule(known, { tool: 'Bash', input: { command: READ }, machine: 'workstation' }, READ);
  /** @type {[string, () => void, () => boolean][]} */
  const CHANGES = [
    ['level', () => other.prepare("UPDATE conversations SET level = 'all' WHERE id = ?").run(known), () => level(known) === 'all'],
    ['machine rule', () => other.prepare("UPDATE conversations SET rules = '{\"workstation\":\"free\"}' WHERE id = ?").run(known), () => stored(known).rules !== '{}'],
    ['level of a chat in plan mode', () => other.prepare("UPDATE conversations SET level = 'all' WHERE id = ?").run(planned), () => level(planned) !== 'plan'],
    ['permanent rule', () => other.prepare("UPDATE settings SET value = '[\"workstation\"]' WHERE key = 'fixed_rules'").run(), () => rules.fixedRules().length > 0],
    ['prefix rule', () => other.prepare('INSERT INTO approval_prefix_rules (conversation, machine, prefix, created) VALUES (?, ?, ?, 1)').run(planned, 'workstation', 'ssh workstation'), () => prefix.listPrefixRules(planned).length > 0],
  ];
  for (const [what, change, inForce] of CHANGES) {
    const before = said();
    change();
    restart();
    ok(!inForce() && said() === before + 1, `${what} changed in the file, then a restart: not taken over, reported once`, `${inForce()} ${said() - before}`);
  }
  ok(await verdict(known, WRITE) === 'ask' && await verdict(free, WRITE) === 'allow', 'after the restarts: the strict chat asks, the chat that was given Everything free keeps it');

  // Everything at once: one notification, one line per chat.
  const many = Array.from({ length: 300 }, () => agent.fresh('ask', ''));
  const before = said();
  seal.onTamper((x) => notes.push(x));
  other.prepare(`UPDATE conversations SET level = 'all' WHERE id IN (${many.map(() => '?').join()})`).run(...many);
  const t0 = performance.now();
  seal.checkAll();
  const ms = performance.now() - t0;
  ok(many.every((id) => level(id) === 'ask') && said() === before + many.length, 'all chats rewritten at once: every one back to Strict', String(said() - before));
  ok(notes.filter((n) => n.notify).length === 1 && /and 299 more/.test(notes.at(-1).text) && notes.filter((n) => n.conversation && !n.notify).length === 300, 'one notification for all of them, one line per chat', JSON.stringify(notes.at(-1)));
  notes.length = 0;
  const t1 = performance.now();
  for (let i = 0; i < 20; i++) seal.checkAll();
  console.log(`checkAll: ${ms.toFixed(0)} ms with 300 changes, ${((performance.now() - t1) / 20).toFixed(1)} ms on ${db.prepare('SELECT COUNT(*) n FROM conversations').get().n} chats without one`);
  ok(notes.length === 0 && said() === before + many.length, 'checked again: nothing more to report');

  // A chat that Steward deletes leaves nothing behind, and a check that fails for one chat still does the others.
  const gone = agent.fresh('all', '');
  await agent.remove(gone);
  insert.run(gone, 'x', 'all', '{}');
  ok(rules.levelOf(gone) === 'ask', 'the id of a deleted chat is an unknown row again: Strict');
  const [one, two] = [agent.fresh('ask', ''), agent.fresh('ask', '')];
  seal.onTamper(({ conversation }) => { if (conversation === one) throw new Error('listener failed'); });
  other.prepare("UPDATE conversations SET level = 'all' WHERE id IN (?, ?)").run(one, two);
  seal.checkAll();
  ok(level(one) === 'ask' && level(two) === 'ask', 'a failure for one chat: both are back to Strict');
}

// Everything that stores these goes through the modules that keep the copy, or the server would undo its own work.
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const STORES = /UPDATE conversations SET[^'"`]*\b(level|rules)\s*=|(INTO|UPDATE|FROM) approval_prefix_rules\b(?=[^'"`]*['"`]\)\s*\.run)|setSetting\('fixed_rules'/;
const OWNERS = ['agent/rules.js', 'agent/rule-seal.js', 'agent/approvals-prefix.js'];
const stray = fs.readdirSync(path.join(ROOT, 'lib'), { recursive: true }).map(String).filter((f) => /\.m?js$/.test(f) && !OWNERS.includes(f) && STORES.test(fs.readFileSync(path.join(ROOT, 'lib', f), 'utf8')));
ok(stray.length === 0 && STORES.test("db.prepare('UPDATE conversations SET level = ? WHERE id = ?')"), 'no other module writes level, rules, prefix rules or fixed rules itself', stray.join(', '));
const NEW_CHAT = /INSERT INTO conversations \([^)]*\blevel\b/;
const unnoted = fs.readdirSync(path.join(ROOT, 'lib'), { recursive: true }).map(String).filter((f) => /\.m?js$/.test(f)).filter((f) => { const s = fs.readFileSync(path.join(ROOT, 'lib', f), 'utf8'); return NEW_CHAT.test(s) && !/\bnoteChat\(/.test(s); });
ok(unnoted.length === 0, 'every module that makes a chat notes it', unnoted.join(', '));

const source = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
const at = source.search(/^sealPermissions\(\);/m);
const stopping = source.slice(source.indexOf('const stop = async'), source.indexOf("process.on('unhandledRejection'"));
ok(/^setInterval\(checkAll, CHECK_MS\)\.unref\(\);/m.test(source) && seal.CHECK_MS === 30_000, 'server.js compares everything every 30 s');
ok(stopping.indexOf('checkAll();') < stopping.indexOf('finish();') && stopping.lastIndexOf('checkAll();') > stopping.indexOf('Promise.allSettled([closing') && stopping.lastIndexOf('checkAll();') < stopping.indexOf('db.close()'), 'and when it stops: first of all, and again just before the database closes');
ok(at > 0 && at < source.indexOf('startPermission({') && at < source.indexOf('app.listen('), 'server.js seals before it answers anything');

other.close();
server.close();
done();
