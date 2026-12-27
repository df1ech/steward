// lib/git-safe.js (#365): git in a folder that is not trusted starts nothing the repo's own config names. The filter drivers,
// submodules and gpg are tested through the git view and the code review in bin/test-repo-view.mjs; here the parts below
// them: the overrides filtersOff() makes, a missing object of a partial clone, the pager and what the environment lets in.
// Usage: node bin/test-git-safe.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { tempData, counter } from './fixtures/harness.mjs';

const tmp = tempData('git-safe');
const { ok, done } = counter();
const { safeGit, filtersOff, GIT_SAFE_OPTIONS } = await import('../lib/git-safe.js');
const LIMITS = { timeoutMs: 15000, outMax: 1e6, errMax: 4000 };
const marker = path.join(tmp, 'ran'), evil = path.join(tmp, 'evil.sh');
fs.writeFileSync(evil, `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 });
const ran = () => { const r = fs.existsSync(marker); fs.rmSync(marker, { force: true }); return r; };
const repo = path.join(tmp, 'repo');
fs.mkdirSync(repo);
const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: repo, stdio: 'pipe', encoding: 'utf8' });
const plain = (...a) => { try { git(...a); } catch { /* only the marker counts */ } };
git('init', '-q');
fs.writeFileSync(path.join(repo, 'f.txt'), 'one\n');
git('add', '.'); git('commit', '-qm', 'first');

ok(Object.keys(await filtersOff(repo, 15000)).length === 0, 'no filter drivers: nothing to override');
git('config', 'filter.lfs.clean', evil); git('config', 'filter.lfs.required', 'true'); git('config', 'filter.a=b.process', evil);
const off = await filtersOff(repo, 15000);
const pairs = Array.from({ length: Number(off.GIT_CONFIG_COUNT) }, (_, i) => `${off[`GIT_CONFIG_KEY_${i}`]}=>${off[`GIT_CONFIG_VALUE_${i}`]}`).sort();
ok(pairs.join('|') === 'filter.a=b.process=>|filter.lfs.clean=>|filter.lfs.required=>false', 'every driver of the config gets an empty command, required becomes false', pairs.join('|'));
const got = await safeGit(repo, ['config', '--get', 'filter.a=b.process'], { ...LIMITS, env: off });
ok(got.code === 0 && got.stdout.trim() === '', 'git takes the override, also for a name with =', JSON.stringify(got.stdout));

// A partial clone fetches a missing object by itself, with the transport the config names.
for (const [k, v] of [['core.repositoryformatversion', '1'], ['extensions.partialClone', 'origin'], ['remote.origin.url', `ext::${evil}`], ['remote.origin.promisor', 'true'], ['protocol.ext.allow', 'always']]) git('config', k, v);
const blob = git('rev-parse', 'HEAD:f.txt').trim();
fs.rmSync(path.join(repo, '.git', 'objects', blob.slice(0, 2), blob.slice(2)), { force: true });
plain('cat-file', '-p', blob);
ok(ran(), 'control: plain git starts the transport program for a missing object');
const missing = await safeGit(repo, ['cat-file', '-p', blob], LIMITS);
ok(missing.code !== 0 && !ran(), 'safeGit fails on a missing object and starts nothing', String(missing.code));

// Nothing of the caller's environment steers git.
process.env.GIT_DIR = path.join(tmp, 'elsewhere');
process.env.GIT_EXTERNAL_DIFF = evil;
const top = await safeGit(repo, ['rev-parse', '--show-toplevel'], LIMITS);
delete process.env.GIT_DIR; delete process.env.GIT_EXTERNAL_DIFF;
ok(top.stdout.trim() === fs.realpathSync(repo), 'GIT_* variables of the service do not reach git', top.stdout.trim());
ok(GIT_SAFE_OPTIONS[0] === '--no-pager' && GIT_SAFE_OPTIONS.includes('core.fsmonitor=false') && GIT_SAFE_OPTIONS.includes('core.hooksPath=/dev/null'), 'the fixed options are there');
fs.writeFileSync(path.join(repo, '.git', 'config'), '[broken\n');
ok(await filtersOff(repo, 15000) === null, 'an unreadable config gives null, not "no filters"');
fs.rmSync(tmp, { recursive: true, force: true });
done();
