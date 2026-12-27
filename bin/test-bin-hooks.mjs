#!/usr/bin/env node
// The two scripts Steward runs as their own process: the database check of the status page (bin/db-check.mjs) and the
// PreToolUse hook of the local model (bin/local-path-hook.mjs) (#729).
// Usage: node bin/test-bin-hooks.mjs   (temporary folders only)
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { counter, tempData } from './fixtures/harness.mjs';

const BIN = path.dirname(fileURLToPath(import.meta.url));
const tmp = tempData('steward-hooks-test');
const { default: Database } = await import('better-sqlite3');
const { WORKDIR } = await import('../lib/paths.js');
const { ok, done } = counter();
const run = (script, args = [], input = '') => spawnSync(process.execPath, [path.join(BIN, script), ...args], { input, encoding: 'utf8', env: process.env, timeout: 30_000 });

const file = path.join(tmp, 'check.db');
const db = new Database(file);
db.exec('CREATE TABLE t (x TEXT)');
const insert = db.prepare('INSERT INTO t VALUES (?)');
for (let i = 0; i < 2000; i++) insert.run(`row ${i} ${'x'.repeat(100)}`);
db.close();
ok(run('db-check.mjs', [file]).stdout === 'ok', 'db-check: a healthy database says ok');
const bytes = fs.readFileSync(file);
bytes.fill(0xAB, 8192, 16_384);
fs.writeFileSync(file, bytes);
const broken = run('db-check.mjs', [file]);
ok(broken.status !== 0 || broken.stdout !== 'ok', 'db-check: a damaged database does not', `${broken.status} ${broken.stdout.slice(0, 80)}`);
ok(run('db-check.mjs', [path.join(tmp, 'none.db')]).status !== 0 && !fs.existsSync(path.join(tmp, 'none.db')), 'db-check: a missing database is an error and is not made');

const decide = (input) => {
  const r = run('local-path-hook.mjs', [], input);
  try { return JSON.parse(r.stdout).hookSpecificOutput.permissionDecision; } catch { return `no answer (${r.status}) ${r.stderr.slice(0, 200)}`; }
};
const call = (tool_name, tool_input, cwd = WORKDIR) => decide(JSON.stringify({ tool_name, tool_input, cwd }));
for (const [tool, input] of [['Read', { file_path: '/etc/shadow' }], ['Grep', { pattern: 'x', path: '/etc' }], ['Glob', { pattern: '/etc/*' }], ['Read', { file_path: '../../etc/passwd' }]]) {
  ok(call(tool, input) === 'deny', `hook: ${tool} ${JSON.stringify(input)} is refused`, call(tool, input));
}
ok(call('Bash', { command: 'ls' }) === 'ask', 'hook: any other tool goes to the permission dialog');
for (const bad of ['not json', '', '{"tool_name":"Read","tool_input":{"file_path":5}}', 'null']) ok(decide(bad) === 'deny', `hook: unreadable input ${JSON.stringify(bad)} is refused`, decide(bad));
done();
