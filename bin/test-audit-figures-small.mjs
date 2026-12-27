// Audit 1.95, wave 6: unread marks (#678), removed MCP server (#679), "0 = off" values (#721), long output lines
// (#699) and long runs of blank lines (#691).
import './fixtures/env.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

process.env.STEWARD_MEMORY = fs.mkdtempSync(path.join((await import('node:os')).tmpdir(), 'steward-memory-'));
process.env.STEWARD_CLAUDE_JSON = path.join(process.env.STEWARD_DATA, 'claude.json');
fs.writeFileSync(process.env.STEWARD_CLAUDE_JSON, JSON.stringify({ mcpServers: { pfsense: { command: 'x' }, unifi: { command: 'y' } } }));
const { db } = await import('../lib/db.js');
await import('../lib/agent/schema.js');
const { markSeen, unseenOf } = await import('../lib/chat-seen.js');
const { removeOrphans, PER_CHAT } = await import('../lib/agent/chat-data.js');

let failed = 0;
const test = async (name, fn) => {
  try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}: ${e.stack || e}`); }
};
const fast = (name, ms, fn) => test(name, () => { const t0 = performance.now(); fn(); const took = performance.now() - t0; assert.ok(took < ms, `${Math.round(took)} ms`); });

await test('#678 removeOrphans keeps the start row of every user, and unread chats stay unread', () => {
  db.prepare("INSERT INTO conversations (id, title, created, updated) VALUES ('c1', 't', 1, 1)").run();
  const rows = [{ id: 'c1', updated: 2000 }];
  for (const user of [1, 2]) assert.deepEqual(unseenOf(user, rows, 1000).unseen, ['c1']);
  markSeen(3, 'gone', 1000);
  assert.ok(removeOrphans() >= 1, 'the mark of the deleted chat goes');
  assert.equal(db.prepare("SELECT COUNT(*) n FROM chat_seen WHERE conversation = '*'").get().n, 3);
  for (const user of [1, 2]) assert.deepEqual(unseenOf(user, rows, 5000).unseen, ['c1']);
  assert.ok(PER_CHAT.some(([t]) => t === 'chat_seen'));
});

const { setSwitches, switchesOf, saveSwitches } = await import('../lib/agent/switches.js');
const mcp = await import('../lib/agent/mcp.js');
const { allServers } = await import('../lib/mcp.js');
await test('#679 a removed server never blocks switching the others', () => {
  const known = Object.keys(allServers());
  assert.ok(known.length >= 1, 'the fixture has servers');
  const real = known[0];
  const stored = () => { const s = switchesOf('c1'); s.mcpOff = [real, 'gone-server']; s.mcpAuto = {}; saveSwitches('c1', s); };
  const variants = {
    'turn on by name (mcpOn)': () => assert.deepEqual(mcp.mcpOn('c1', [real], 'test'), [real]),
    'turn off again (mcpAutoCleanUp)': () => {
      const s = switchesOf('c1'); s.mcpOff = ['gone-server']; s.mcpAuto = { [real]: 99 }; saveSwitches('c1', s);
      assert.deepEqual(mcp.mcpAutoCleanUp('c1', '', 1), [real]);
      assert.deepEqual(switchesOf('c1').mcpOff, [real]);
    },
    'button: one server': () => { setSwitches('c1', { mcp: { name: real, on: true } }); assert.deepEqual(switchesOf('c1').mcpOff || [], []); },
    'whole list from the page': () => { setSwitches('c1', { mcpOff: [real, 'gone-server'] }); assert.deepEqual(switchesOf('c1').mcpOff, [real]); },
  };
  for (const [name, run] of Object.entries(variants)) { stored(); try { run(); } catch (e) { throw new Error(`${name}: ${e.message}`); } }
  stored();
  assert.throws(() => setSwitches('c1', { mcpOff: ['never-there'] }), /existing MCP servers/, 'a new unknown name is still refused');
  assert.throws(() => setSwitches('c1', { mcpOff: [5] }), /existing MCP servers/);
});

await test('#721 every key the example calls "0 = off/never/no …" accepts 0, from the file and from the environment', async () => {
  const { spawnSync } = await import('node:child_process');
  const root = path.join(import.meta.dirname, '..');
  const example = fs.readFileSync(path.join(root, 'deploy/config/steward.example.toml'), 'utf8');
  const rows = [];
  let section = '';
  for (const line of example.split('\n')) {
    section = /^#?\s*\[([\w.]+)\]/.exec(line)?.[1] ?? section;
    const m = /^#?\s*(\w+)\s*=.*#.*\b0 = (?:off|never|not|no )/.exec(line);
    if (m) rows.push({ key: `${section}.${m[1]}`, env: /env (STEWARD_\w+)/.exec(line)?.[1] });
  }
  assert.ok(rows.some((r) => r.key === 'limits.tool_hang_minutes'), JSON.stringify(rows));
  for (const { key, env } of rows) {
    const [sec, name] = [key.slice(0, key.lastIndexOf('.')), key.slice(key.lastIndexOf('.') + 1)];
    const dir = fs.mkdtempSync(path.join(process.env.STEWARD_DATA, 'cfg-'));
    fs.writeFileSync(path.join(dir, 'steward.toml'), `[${sec}]\n${name} = 0\n`);
    const load = (extra) => spawnSync(process.execPath, ['-e', `import(${JSON.stringify(path.join(root, 'lib/config.js'))})`], { env: { ...process.env, ...extra }, encoding: 'utf8' });
    const a = load({ STEWARD_CONFIG_DIR: dir });
    assert.equal(a.status, 0, `${key} = 0: ${a.stderr.slice(0, 300)}`);
    if (env) assert.equal(load({ [env]: '0' }).status, 0, `${env}=0`);
  }
});

const { stripAnsi } = await import('../public/js/ansi.js');
const oldOverwritten = (text) => text.replace(/\r+\n/g, '\n').replace(/[^\n]*\r(?=[^\r\n])/g, '').replace(/\r/g, '');
const SHAPES = {
  'one long line': 'x'.repeat(200_000),
  'JSON on one line': JSON.stringify(Array.from({ length: 20_000 }, (_, i) => i)),
  'long run of \\r inside a line': `a${'\r'.repeat(100_000)}b`,
  'long run of \\r before the end': `${'\r'.repeat(100_000)}\n${'\r'.repeat(100_000)}`,
  'progress bar': '10%\r'.repeat(30_000),
  'many unclosed escapes': '\u001b]'.repeat(50_000),
  'long spaces': ' '.repeat(200_000),
};
for (const [name, text] of Object.entries(SHAPES)) await fast(`#699 ${name} is quick`, 250, () => stripAnsi(text));
await test('#699 same text as before', () => {
  const bits = ['a', 'b', '\r', '\n', ' '];
  let seed = 7;
  const next = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  for (let i = 0; i < 20_000; i++) {
    const s = Array.from({ length: next(14) }, () => bits[next(bits.length)]).join('');
    assert.equal(stripAnsi(s), oldOverwritten(s), JSON.stringify(s));
  }
});

const memory = await import('../lib/memory.js');
const { parseVerdict } = await import('../lib/answer-check.js');
const BLANK = '\n'.repeat(190_000);
await test('#691 a note head of blank lines is listed quickly, and the fields are still read', () => {
  const MEMORY_DIR = memory.MAP;
  assert.ok(!MEMORY_DIR.startsWith('/home/'), MEMORY_DIR);
  fs.mkdirSync(MEMORY_DIR, { recursive: true });
  fs.writeFileSync(path.join(MEMORY_DIR, 'blank.md'), `---\n${BLANK}---\n`);
  fs.writeFileSync(path.join(MEMORY_DIR, 'spaces.md'), `---\ndescription: a${' '.repeat(100_000)}b\n---\n`);
  fs.writeFileSync(path.join(MEMORY_DIR, 'ok.md'), '---\nname: ok\ndescription: "A title"\nmetadata:\n  type: project\n---\nbody\n');
  const t0 = performance.now();
  const notes = memory.list();
  assert.ok(performance.now() - t0 < 250, `${Math.round(performance.now() - t0)} ms`);

  const ok = notes.find((n) => n.name === 'ok.md');
  assert.equal(ok.title, 'A title');
  assert.equal(ok.kind, 'project');
});
await fast('#691 verdict of an answer with many blank lines or spaces', 250, () => {
  assert.equal(parseVerdict(`${BLANK}x\n  **VERDICT:** true`), 'true');
  assert.equal(parseVerdict(`${' '.repeat(100_000)}x`), 'unsure');
});
const { rollbackInfo } = await import('../lib/workplan/conflict.js');
await fast('#691 work plan report with many blank lines', 250, () => {
  assert.equal(rollbackInfo('t', 'r', `${BLANK}x\n  undo: git revert`).undo, 'git revert');
  assert.equal(rollbackInfo('t', 'r', `${BLANK}x\n irreversible: sent`).irreversible, 'sent');
});

process.exit(failed ? 1 : 0);
