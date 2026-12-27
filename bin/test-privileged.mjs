#!/usr/bin/env node
// lib/privileged.js: as root a command runs directly; as any other user it goes through `sudo -n -- <cmd> …`, so
// sudo never prompts and an argument that starts with '-' can never be read as a sudo option. The three runners
// (sync, execFile, spawn) use the same command line. Real sudo is never called: PATH points to a fake one.
// Usage: node bin/test-privileged.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { counter } from './fixtures/harness.mjs';

const { ok, done } = counter();
const priv = await import('../lib/privileged.js');

const realUid = process.getuid;
const as = (uid, fn) => { process.getuid = () => uid; try { return fn(); } finally { process.getuid = realUid; } };

{
  const c = as(0, () => priv.privilegedCommand('/usr/local/sbin/helper', ['--check']));
  ok(c.cmd === '/usr/local/sbin/helper' && c.args.join(' ') === '--check', 'as root: the command itself, unchanged');
  ok(as(0, () => priv.isRoot()) && !as(997, () => priv.isRoot()), 'isRoot follows the uid');
}
{
  const c = as(997, () => priv.privilegedCommand('/usr/local/sbin/helper', ['-u', 'root', '--', 'x y']));
  ok(c.cmd === 'sudo', 'as another user: through sudo');
  ok(JSON.stringify(c.args) === JSON.stringify(['-n', '--', '/usr/local/sbin/helper', '-u', 'root', '--', 'x y']), 'sudo -n -- before the command: no prompt, later arguments are no sudo options', c.args.join(' '));
  const empty = as(997, () => priv.privilegedCommand('/usr/bin/true'));
  ok(JSON.stringify(empty.args) === JSON.stringify(['-n', '--', '/usr/bin/true']), 'no arguments: just the command');
}

// A fake sudo first in PATH records its argv, so the runners can be checked end to end without root.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'privileged-test-'));
const log = path.join(tmp, 'argv');
fs.writeFileSync(path.join(tmp, 'sudo'), `#!/bin/sh\nprintf '%s\\n' "$@" > '${log}'\necho fake-sudo\n`, { mode: 0o755 });
const oldPath = process.env.PATH;
process.env.PATH = `${tmp}:${oldPath}`;
const argv = () => fs.readFileSync(log, 'utf8').trimEnd().split('\n');
const expected = ['-n', '--', '/usr/local/sbin/helper', 'a b', '-x'];
{
  const r = as(997, () => priv.runPrivileged('/usr/local/sbin/helper', ['a b', '-x'], { encoding: 'utf8' }));
  ok(r.status === 0 && r.stdout.trim() === 'fake-sudo' && JSON.stringify(argv()) === JSON.stringify(expected), 'runPrivileged runs sudo with the same argv', argv().join('|'));
}
{
  fs.rmSync(log, { force: true });
  const out = await new Promise((res) => as(997, () => priv.execPrivileged('/usr/local/sbin/helper', ['a b', '-x'], {}, (e, stdout) => res(e ? `error ${e.message}` : stdout))));
  ok(out.trim() === 'fake-sudo' && JSON.stringify(argv()) === JSON.stringify(expected), 'execPrivileged runs sudo with the same argv', out);
}
{
  fs.rmSync(log, { force: true });
  const code = await new Promise((res) => as(997, () => priv.spawnPrivileged('/usr/local/sbin/helper', ['a b', '-x'], { stdio: 'ignore' })).on('close', res));
  ok(code === 0 && JSON.stringify(argv()) === JSON.stringify(expected), 'spawnPrivileged runs sudo with the same argv');
}
process.env.PATH = oldPath;
fs.rmSync(tmp, { recursive: true, force: true });

// Every privileged call in lib/ passes an absolute command: sudoers matches the full path.
{
  const LIB = path.join(path.dirname(path.dirname(new URL(import.meta.url).pathname)), 'lib');
  const files = fs.readdirSync(LIB, { recursive: true, encoding: 'utf8' }).filter((f) => /\.m?js$/.test(f)).map((f) => path.join(LIB, f));
  const bad = [];
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    for (const m of src.matchAll(/\b(?:run|exec|spawn)Privileged\(\s*(['"`])([^'"`]*)\1/g)) if (!m[2].startsWith('/')) bad.push(`${path.basename(f)}: ${m[2]}`);
  }
  ok(bad.length === 0, 'no privileged call in lib/ with a relative command literal', bad.join(', '));
}
done();
