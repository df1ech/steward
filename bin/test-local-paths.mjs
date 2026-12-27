#!/usr/bin/env node
// The local model's read lock (lib/local-paths.js): Read/Grep/Glob only inside the allowlist, judged on the resolved
// path (symlinks and '..' do not count), never a secret file or folder, Grep never over a folder with a secret or an
// outward symlink below it, and Glob/Grep patterns cannot climb out. Other tools are left to the normal permission route.
// Usage: node bin/test-local-paths.mjs   (throwaway home folder, no network)
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { counter } from './fixtures/harness.mjs';

const { ok, done } = counter();
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'local-paths-test-')));
process.env.STEWARD_HOME = home;
process.env.STEWARD_WORKDIR = home;
const mk = (rel, text = 'x\n') => { const f = path.join(home, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
const plans = path.join(home, 'werkplannen');
const backups = path.join(home, 'backups');
mk('werkplannen/plan.md');
mk('werkplannen/clean/a.md');
mk('werkplannen/dirty/a.md');
mk('werkplannen/dirty/deeper/server.key');
mk('werkplannen/linked/a.md');
fs.symlinkSync('/etc', path.join(plans, 'linked', 'to-etc'));
fs.symlinkSync(path.join(plans, 'plan.md'), path.join(plans, 'clean', 'to-plan'));
mk('backups/notes.md');
mk('backups/ACCESS-DATA.md');
mk('backups/pfsense-config-2026.xml');
mk('backups/.ssh/config');
mk('backups/chat-copy.db');
mk('backups/archive.tar.gz');
mk('outside/notes.md');
mk('werkplannen/packages/node_modules/pkg/id_rsa');
mk('werkplannen/packages-env/node_modules/@scope/pkg/.env.local');
mk('werkplannen/packages-link/node_modules/pkg/a.js');
fs.symlinkSync('/etc/passwd', path.join(plans, 'packages-link', 'node_modules', 'pkg', 'to-etc'));
for (const name of ['test/server.pem', 'token.json', 'lib/secret-key.js', 'fixture.tar.gz', 'cache.db', 'credentials.js']) mk(`werkplannen/packages-clean/node_modules/pkg/${name}`);
fs.symlinkSync(path.join(home, 'outside', 'notes.md'), path.join(plans, 'sneaky.md'));
fs.symlinkSync(path.join(backups, 'ACCESS-DATA.md'), path.join(plans, 'innocent.md'));

const lp = await import('../lib/local-paths.js');
const { PLANS_DIR, BACKUPS_DIR } = await import('../lib/paths.js');
ok(PLANS_DIR === plans && BACKUPS_DIR === backups, 'the allowlisted folders follow the configured home');

/** @type {Array<[string, any]>} */
const allowed = [
  ['Read', { file_path: path.join(plans, 'plan.md') }], ['Read', { file_path: path.join(backups, 'notes.md') }],
  ['Read', { file_path: path.join(plans, 'clean', 'to-plan') }], ['Read', { file_path: '~/werkplannen/plan.md' }],
  ['Grep', { path: path.join(plans, 'clean'), pattern: 'x' }], ['Grep', { path: path.join(plans, 'dirty', 'a.md'), pattern: 'x' }],
  ['Grep', { path: path.join(plans, 'packages-clean'), pattern: 'x' }], ['Glob', { path: plans, pattern: '**/*.md' }], ['Read', { file_path: path.join(plans, 'does-not-exist-yet.md') }],
];
for (const [tool, input] of allowed) {
  const r = lp.check(tool, input, home);
  ok(r === null, `allowed: ${tool} ${input.file_path || input.path}`, r || '');
}
/** @type {Array<[string, any, string]>} */
const refused = [
  ['Read', { file_path: path.join(home, 'outside', 'notes.md') }, 'outside the read permissions'],
  ['Read', { file_path: '/etc/passwd' }, 'outside the read permissions'],
  ['Read', { file_path: `${plans}/../outside/notes.md` }, 'outside the read permissions'],
  ['Read', { file_path: path.join(plans, 'sneaky.md') }, 'outside the read permissions'],
  ['Read', { file_path: path.join(plans, 'innocent.md') }, 'secret'],
  ['Read', { file_path: path.join(backups, 'ACCESS-DATA.md') }, 'secret'],
  ['Read', { file_path: path.join(backups, 'pfsense-config-2026.xml') }, 'secret'],
  ['Read', { file_path: path.join(backups, '.ssh', 'config') }, 'secret'],
  ['Read', { file_path: path.join(backups, 'chat-copy.db') }, 'secret'],
  ['Read', { file_path: path.join(backups, 'archive.tar.gz') }, 'secret'],
  ['Read', { file_path: path.join(plans, 'dirty', 'deeper', 'server.key') }, 'secret'],
  ['Read', { file_path: 'plan.md' }, 'outside the read permissions'], // relative = from the working folder (home), not allowlisted
  ['Read', {}, 'without file_path'],
  ['Grep', { path: path.join(plans, 'dirty'), pattern: 'x' }, 'secret files'],
  ['Grep', { path: path.join(plans, 'linked'), pattern: 'x' }, 'secret files'],
  // Below node_modules only the names that always hold a real secret count, but they do count (steward #496).
  ['Grep', { path: path.join(plans, 'packages'), pattern: 'x' }, 'id_rsa'],
  ['Grep', { path: path.join(plans, 'packages', 'node_modules', 'pkg'), pattern: 'x' }, 'id_rsa'],
  ['Grep', { path: path.join(plans, 'packages-env'), pattern: 'x' }, '.env.local'],
  ['Grep', { path: path.join(plans, 'packages-link'), pattern: 'x' }, 'to-etc'],
  ['Grep', { path: plans, pattern: 'x', glob: '../*' }, "'..'"],
  ['Grep', { path: plans, pattern: 'x', glob: '/etc/*' }, 'absolute'],
  ['Glob', { path: plans, pattern: '../../**' }, "'..'"],
  ['Glob', { path: plans, pattern: '~/.ssh/*' }, 'absolute'],
  ['Glob', { path: '/etc', pattern: '*' }, 'outside the read permissions'],
];
for (const [tool, input, why] of refused) {
  const r = lp.check(tool, input, home);
  ok(typeof r === 'string' && r.includes(why), `refused (${why}): ${tool} ${input.file_path || input.path || ''} ${input.glob || input.pattern || ''}`.trim(), r || 'allowed');
}
ok(lp.check('Bash', { command: 'cat /etc/shadow' }, home) === null, 'other tools are not judged here (normal permission route)');
ok(lp.realPath(`${plans}/clean/to-plan`, home) === path.join(plans, 'plan.md'), 'realPath follows a symlink');
ok(lp.realPath(`${plans}/new/sub/file.md`, home) === path.join(plans, 'new', 'sub', 'file.md'), 'realPath of a missing path resolves its nearest existing parent');
ok(lp.isSecret('/x/.gnupg/pubring.kbx') && lp.isSecret('/x/secrets/a') && !lp.isSecret('/x/notes/a.md'), 'isSecret by folder name'); // nosemgrep: node_secret — test paths for the secret check, no secret values
ok(lp.firstSecretBelow(path.join(plans, 'clean')) === null && String(lp.firstSecretBelow(path.join(plans, 'dirty'))).endsWith('server.key'), 'firstSecretBelow finds a secret deeper down'); // nosemgrep: node_secret — a fixture file name, no secret value
// The walk is capped: a folder with more entries than the cap counts as too large to check.
const big = path.join(plans, 'big');
fs.mkdirSync(big);
for (let i = 0; i < 20_050; i++) fs.writeFileSync(path.join(big, `n${i}.md`), '');
const t0 = Date.now();
ok(String(lp.firstSecretBelow(big)).endsWith('(too large to check)') && Date.now() - t0 < 1000, 'a folder above 20 000 entries is too large to check, quickly', `${Date.now() - t0} ms`);
const small = path.join(plans, 'small');
fs.mkdirSync(small);
for (let i = 0; i < 150; i++) fs.writeFileSync(path.join(small, `n${i}.md`), '');
// nosemgrep: node_secret — test paths for the secret check, no secret values
ok(lp.firstSecretBelow(small) === null && String(lp.firstSecretBelow(small, { max: 100 })).endsWith('(too large to check)'), 'entry cap is a parameter; below it a clean folder passes');
// Site-specific secret names come from the config (paths.secret_patterns), not from the code.
const { secret } = await import('../lib/file.js');
// nosemgrep: node_secret — test paths for the secret check, no secret values
ok(lp.isSecret(path.join(plans, 'ACCESS-DATA-2.md')) && lp.isSecret('/x/router-api.sh') && !lp.isSecret('/x/router-api.sh.md'), 'secret_patterns from the config count for the local model');
// nosemgrep: node_secret — test paths for the secret check, no secret values
ok(secret('/x/notes/ACCESS-DATA.html') && secret('/home/u/router-api.sh') && !secret('/x/notes/plain.md'), 'secret_patterns from the config count for the file viewer');
fs.rmSync(home, { recursive: true, force: true });
done();
