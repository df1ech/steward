// Test for the Gemini code review: what does not go along is said. Files a rule leaves out are listed, also between two
// versions, and code about backups is code (#697, lib/code-review/source.js); a refused file is found by its name (#695).
// Usage: node bin/test-code-review-left-out.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { tempData, counter } from './fixtures/harness.mjs';

const tmp = tempData('code-review-left-out');
const { ok, done } = counter();
const src = await import('../lib/code-review/source.js');
const { refusedFiles } = await import('../lib/code-review.js');

for (const [name, files] of [['b (copy).js', 1], ['a,b.js', 1], ['x (1), y (2).js', 1], ['naïef 日本.js', 1], ['plain.js', 1], ['other.js', 0]])
  ok(refusedFiles(`plan-opschonen: refused: 1 finding(s); nothing written\n  line 12 (file ${name}, line 3 in its block): token value\n`, ['b (copy).js', 'a,b.js', 'x (1), y (2).js', 'naïef 日本.js', 'plain.js', 'b.js', 'copy).js']).length === files, `the refused file is found by its name: ${name}`);
const a = path.join(tmp, 'left-old'), b = path.join(tmp, 'left-new');
const both = { 'lib/same-token.js': 'x', 'lib/plain.js': 'const p = 1;\n', 'lib/backup.js': 'const b = 1;\n', 'lib/changed-secret.js': 'x', 'big-same.js': 'x'.repeat(src.FILE_MAX + 5), 'big-changed.js': 'x'.repeat(src.FILE_MAX + 5), 'node_modules/m/i.js': 'x', 'vendor/v.js': 'x' };
const fresh = { ...both, 'lib/changed-secret.js': 'y', 'big-changed.js': `${'x'.repeat(src.FILE_MAX + 4)}y`, 'lib/backup.js': 'const b = 2;\n', 'lib/api-keys-store.js': 'k', 'public/js/api-keys.js': 'k', 'lib/new-token.js': 'x', 'big-new.js': 'x'.repeat(src.FILE_MAX + 5), 'long-new.js': 'y'.repeat(src.LINE_MAX + 1), 'lib/backup-verdict.js': 'const v = 1;\n', 'data/backup.json': '{}', 'notes-secret.txt': 'x', 'lib/token-store/index.js': 'x', 'node_modules/new/i.js': 'x', 'tests/fixtures/f.js': 'x', 'bin/db-backup.sh': '#!/bin/sh\n', 'db/site-backup.sql': 'x' };
for (const [root, files] of /** @type {[string, Record<string, string>][]} */ ([[a, both], [b, fresh]])) for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), text); }
fs.symlinkSync('plain.js', path.join(b, 'lib/new-link.js'));
const said = (x) => x.skipped.map((s) => `${s.path}:${s.reason}`).sort().join(' ');
const t2 = fs.mkdtempSync(path.join(tmp, 'left-'));
const diff = await src.selectCopy(fs.realpathSync(a), fs.realpathSync(b), t2, src.excluder([]), src.DEFAULT_EXTENSIONS);
const wantSkipped = ['big-changed.js:too-large', 'big-new.js:too-large', 'db/site-backup.sql:excluded', 'lib/api-keys-store.js:excluded', 'lib/changed-secret.js:excluded', 'lib/new-link.js:symlink', 'lib/new-token.js:excluded', 'lib/token-store/:excluded', 'long-new.js:long-lines', 'notes-secret.txt:x', 'public/js/api-keys.js:excluded'].filter((x) => !x.endsWith(':x'));
ok(said(diff) === wantSkipped.join(' ') && [...diff.blocks.keys()].sort().join() === 'bin/db-backup.sh,lib/backup-verdict.js,lib/backup.js', 'two versions: every new or changed file that is left out is listed, code about backups goes along', `${said(diff)} || ${[...diff.blocks.keys()].join()}`);
const folder = src.selectPath(fs.realpathSync(b), 'lib', src.excluder([]), src.DEFAULT_EXTENSIONS);
ok(folder.blocks.has('lib/backup.js') && ['lib/api-keys-store.js', 'lib/new-token.js', 'lib/same-token.js', 'lib/token-store/'].every((f) => folder.skipped.some((s) => s.path === f && s.reason === 'excluded')), 'a folder: the same', said(folder));
ok(!/node_modules|vendor|fixtures|data\//.test(said(src.selectPath(fs.realpathSync(b), '', src.excluder([]), src.DEFAULT_EXTENSIONS))), 'the folders nobody expects in a review are not listed');
const wide = [...src.DEFAULT_EXTENSIONS, '.json', '.xml', '.yaml', '.txt'];
ok(['config-backup.xml', 'backup-2026.json', 'site.backup.yaml', 'backups.txt', 'backup.sql.gz', 'x/Backup.TAR'].every((p) => src.wanted(p, src.excluder([]), wide) === 'excluded') && ['lib/backup.js', 'bin/backup.sh', 'backup_job.py'].every((p) => src.wanted(p, src.excluder([]), wide) === null), 'backup data stays out, also with more extensions');
done();
