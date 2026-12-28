#!/usr/bin/env node
// The password prompt of the steward command in a real pseudo terminal (#463): nothing that is typed appears on screen,
// also not after backspace or an arrow key.
// Usage: node bin/test-password-prompt.mjs   (needs python3 for the pty; temporary database only)
import './fixtures/env.mjs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { counter } from './fixtures/harness.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
if (spawnSync('python3', ['-c', 'import pty']).status !== 0) { console.log('SKIP python3 not found'); process.exit(77); }
const { ok, done } = counter();

// Runs `steward user add` on a pty, types both passwords (with a backspace and a left arrow) and prints the screen.
const DRIVER = `
import os, pty, sys, time, select
pid, fd = pty.fork()
if pid == 0:
    os.execv(sys.argv[1], sys.argv[1:])
screen = b''
def read(wait):
    global screen
    end = time.time() + wait
    while time.time() < end:
        r, _, _ = select.select([fd], [], [], 0.1)
        if r:
            try: chunk = os.read(fd, 1024)
            except OSError: return False
            if not chunk: return False
            screen += chunk
    return True
def expect(text):
    global screen
    end = time.time() + 30
    while text not in screen and time.time() < end:
        if not read(0.2): break
for prompt in (b'New password: ', b'Once more: '):
    expect(prompt)
    for key in (b'Secret1Word', b'x', b'\\x7f', b'Tail', b'\\x1b[D', b'Q', b'\\r'):
        os.write(fd, key); read(0.05)
read(10)
sys.stdout.buffer.write(screen)
`;
process.env.STEWARD_MULTI_USER = '1'; // the second part adds another user
const r = spawnSync('python3', ['-I', '-c', DRIVER, process.execPath, path.join(ROOT, 'bin', 'steward.js'), 'user', 'add', 'pty-user', '--admin'], { encoding: 'utf8', env: process.env, timeout: 90_000 });
const screen = r.stdout || '';
ok(screen.includes('New password: ') && screen.includes('Once more: '), 'both prompts appear', screen.slice(-200));
ok(!/Secr|Word|Tai|lQ/.test(screen.replace('New password: ', '')), 'nothing typed is shown');
ok(!screen.includes('differ'), 'both entries were read the same');

// Two different entries: refused, and nobody is added (#729).
const DIFFER = DRIVER.replace("for prompt in (b'New password: ', b'Once more: '):\n    expect(prompt)\n", "for prompt, tail in ((b'New password: ', b'A'), (b'Once more: ', b'B')):\n    expect(prompt)\n    os.write(fd, tail); read(0.05)\n");
const d = spawnSync('python3', ['-I', '-c', DIFFER, process.execPath, path.join(ROOT, 'bin', 'steward.js'), 'user', 'add', 'pty-other'], { encoding: 'utf8', env: process.env, timeout: 90_000 });
const { db } = await import('../lib/db.js');
ok(DIFFER !== DRIVER && /differ/.test(d.stdout) && !db.prepare("SELECT 1 FROM users WHERE name = 'pty-other'").get(), 'two different passwords are refused', (d.stdout || '').slice(-200));
done();
