#!/usr/bin/env node
// A new fixed value in the code needs a verdict (#927): is it policy (a limit, a period, a number of copies, a list that an
// administrator may want otherwise)? Then it becomes a key in lib/config-schema.js. Or does it belong to the code? Then its name
// goes into bin/policy-values-allowlist.json. This test names every constant with a literal number, duration or list that is in
// neither, and every name in the list that is gone. It sees constants only, not a number in the middle of a line.
// Usage: node bin/test-policy-values.mjs [--write]   (--write: put what is there now into the list; look at the diff)
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { counter } from './fixtures/harness.mjs';
import { appRoot as ROOT } from './fixtures/browser.mjs';

const { ok, done } = counter();
const LIST = path.join(ROOT, 'bin', 'policy-values-allowlist.json');
const CONFIG = /^lib\/config(-[a-z]+)?\.js$/; // the place for them
const NOT_CODE = /^public\/js\/language-nl-|^bin\/(test-|fixtures\/)/;

const below = (dir) => fs.readdirSync(path.join(ROOT, dir), { recursive: true, encoding: 'utf8' }).map((f) => path.join(dir, f));
const files = ['server.js', ...['lib', 'bin', 'public/js'].flatMap(below)].filter((f) => /\.m?js$/.test(f) && !CONFIG.test(f) && !NOT_CODE.test(f)).sort();

// NAME = 5, 5 * MINUTE, 1024 ** 2, [1, 2], ['a'], new Set(['a']); not a value that comes from somewhere else.
const UNIT = '(?:MINUTE|HOUR|DAY|SECOND|KB|MB|GB)(?:_MS)?';
const NUMBER = String.raw`[-(\s]*(?:\d[\d_.a-fxn]*|${UNIT})(?:[\s()]*(?:\*\*|[-+*/])[\s()]*(?:\d[\d_.a-fxn]*|${UNIT}))*[\s)]*`;
const VALUE = new RegExp(String.raw`(?<![\w.])([A-Z][A-Z0-9_]+)\s*=\s*(?:${NUMBER}(?=[,;\n]|\/\/|$)|(?:new Set\()?\[\s*['"\d-])`, 'g');
const STATEMENT = /^[ \t]*(?:export )?const [A-Z][\s\S]*?;[ \t]*(?:\/\/.*)?$/gm;
export const constants = (source) => [...new Set([...source.replace(/^\s*\/\/.*$/gm, '').matchAll(STATEMENT)].flatMap((s) => [...s[0].matchAll(VALUE)].map((m) => m[1])))].sort();

const found = Object.fromEntries(files.map((f) => [f, constants(fs.readFileSync(path.join(ROOT, f), 'utf8'))]).filter(([, l]) => l.length));
if (process.argv.includes('--write')) {
  const old = fs.existsSync(LIST) ? JSON.parse(fs.readFileSync(LIST, 'utf8')) : {};
  fs.writeFileSync(LIST, `${JSON.stringify({ _: old._ ?? '', ...found }, null, 1).replace(/\[\n\s+([^\]]*?)\n\s+\]/g, (_, l) => `[${l.replace(/\n\s+/g, ' ')}]`)}\n`);
}
const { _: why, ...allowed } = JSON.parse(fs.readFileSync(LIST, 'utf8'));
const beyond = (a, b) => Object.entries(a).flatMap(([f, names]) => names.filter((x) => !b[f]?.includes(x)).map((x) => `${f}: ${x}`));
const fresh = beyond(found, allowed), gone = beyond(allowed, found);
ok(why.length > 50 && Object.keys(found).length > 80, 'the list says what it is for and the code was read', `${Object.values(found).flat().length} constants in ${Object.keys(found).length} files`);
ok(!fresh.length, 'no new fixed value without a verdict: policy goes to lib/config-schema.js, the rest into bin/policy-values-allowlist.json', fresh.slice(0, 20).join(', '));
ok(!gone.length, 'the list names nothing that is gone', gone.slice(0, 20).join(', '));

// The check itself, on an example.
const sample = `const KEEP_DAYS = 30;
export const WAIT_MS = 5 * MINUTE, NAME = config.x.y, SIZE = 15 * 1024 * 1024; // why
const HOSTS = new Set(['a.example', 'b.example']);
  const STEPS = [
    1, 2,
  ];
const FROM_CONFIG = config.retention.checkpoint_days * DAY;
const OTHER = KEEP_DAYS * 2, small = 5;
// const OLD_LIMIT = 5;
const TEXT = 'LIMIT = 5';
let COUNT = 5;`;
ok(constants(sample).join() === 'HOSTS,KEEP_DAYS,SIZE,STEPS,WAIT_MS', 'numbers, durations and lists are found, values from the configuration are not', constants(sample).join());
ok(beyond({ 'lib/a.js': ['NEW_LIMIT'] }, { 'lib/a.js': ['OTHER'] }).join() === 'lib/a.js: NEW_LIMIT', 'a constant that is not in the list is reported');
// What became a setting must not come back as a fixed value.
const SETTINGS = { 'lib/auth.js': ['SESSION_MAX_MS', 'ATTEMPTS_BEFORE_BLOCK', 'ATTEMPT_WINDOW_MS', 'HALF_OPEN_MS'], 'lib/users-routes.js': ['MIN_PASSWORD'], 'lib/checkpoints.js': ['RETAIN_DAYS'],
  'lib/fallback.js': ['KEEP_DAYS', 'TAR_MAX_KB', 'SNAPSHOT_MS', 'TAR_MS', 'COPY_MS'], 'lib/attachments.js': ['MAX_COUNT', 'MAX_SIZE'], 'lib/notifications.js': ['HOLD_MS'] };
ok(!Object.entries(SETTINGS).some(([f, l]) => l.some((x) => found[f]?.includes(x) || allowed[f]?.includes(x))), 'the values that are settings now are not in the list');
done();
