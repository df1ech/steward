#!/usr/bin/env node
// Config findings of audit 16 point 15: limits on integers (#471), two folders with the old and the new name (#472),
// memory on a disabled target (#628), channels without address or key (#629), masking in `config show` (#630), IPv6
// target, reserved ids and a relative entry in STEWARD_FILE_VIEW_ROOTS (#637).
// Usage: node bin/test-config-limits.mjs   (temporary folders only)
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { counter } from './fixtures/harness.mjs';
import { loadConfig, check, show, mask } from '../lib/config.js';

const { ok, done } = counter();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'steward-config-limits-'));
let n = 0;
function load(toml, env = {}) {
  const dir = path.join(tmp, `c${n++}`);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'steward.toml'), `schema = 1\n${toml}`);
  return loadConfig({ dir, env });
}
const errors = (r) => r.problems.filter((p) => p.level === 'error').map((p) => `${p.key}: ${p.msg}`);
const warnings = (r) => r.problems.filter((p) => p.level === 'warning').map((p) => `${p.key}: ${p.msg}`);

for (const [table, key, low, high] of [
  ['limits', 'workplan_parallel', 0, 51], ['limits', 'fork_poll_ms', 0, 60_001], ['limits', 'max_message_mb', -1, 4097],
  ['limits', 'tool_hang_minutes', 0, 10_081], ['backup', 'keep', 0, 1001], ['dep_scan', 'interval_hours', 0, 720],
]) {
  for (const v of [low, high]) ok(errors(load(`[${table}]\n${key} = ${v}\n`)).some((e) => e.startsWith(`${table}.${key}: expected an integer from`)), `${table}.${key} = ${v} is refused`);
}
ok(!errors(load('[limits]\nworkplan_parallel = 14\nmcp_auto_off_after = 0\n')).length, 'values inside the limits are accepted');

const home = path.join(tmp, 'home');
fs.mkdirSync(path.join(home, 'werkplannen'), { recursive: true });
fs.writeFileSync(path.join(home, 'werkplannen', 'plan.md'), 'x');
const homeEnv = { STEWARD_HOME: home };
ok(load('', homeEnv).config.paths.workplans === path.join(home, 'werkplannen'), 'only the old folder: the old one');
fs.mkdirSync(path.join(home, 'workplans'));
const both = load('', homeEnv);
ok(both.config.paths.workplans === path.join(home, 'werkplannen'), 'a new empty folder does not move the plans');
ok(warnings(both).some((w) => w.startsWith('paths.workplans: both ')), 'and there is a warning', warnings(both).join(' | '));
fs.rmSync(path.join(home, 'werkplannen', 'plan.md'));
fs.writeFileSync(path.join(home, 'workplans', 'plan.md'), 'x');
ok(load('', homeEnv).config.paths.workplans === path.join(home, 'workplans'), 'an emptied old folder gives way to the new one');

const target = (extra) => `[target.box]\nname = "box"\n${extra}\n`;
ok(load(`${target('addresses = ["192.0.2.5"]\nenabled = false')}[memory]\ntarget = "box"\n`).config.memory.active === false, 'memory is off when its target is off');
ok(load(`${target('addresses = ["2001:db8::5"]')}[local_llm]\ntarget = "box"\n`).config.local_llm.url === 'http://[2001:db8::5]:8080', 'IPv6 address in brackets');
ok(errors(load('[target.constructor]\nname = "x"\n')).some((e) => e === 'target.constructor: reserved id'), 'a reserved id is refused');
ok(errors(load('', { STEWARD_FILE_VIEW_ROOTS: '~/docs:/tmp' })).length === 0, '~/ in STEWARD_FILE_VIEW_ROOTS is kept');
ok(load('', { STEWARD_FILE_VIEW_ROOTS: '~/docs:/tmp', STEWARD_HOME: home }).config.paths.file_view_roots[0] === path.join(home, 'docs'), 'and expanded');
ok(errors(load('', { STEWARD_FILE_VIEW_ROOTS: 'docs:/tmp' })).length === 1, 'a relative entry is reported, not dropped');

const channels = load('[notify.channels.a]\nenabled = true\n[notify.channels.b]\nenabled = true\npreset = "telegram"\nchat_id = "1"\n[notify.channels.c]\nenabled = true\npreset = "ntfy"\nurl = "https://ntfy.example/x"\n');
const lines = check(channels).lines.join('\n');
ok(/notify\.channels\.a: no preset/.test(lines) && /notify\.channels\.b: credential missing/.test(lines) && !/notify\.channels\.c:/.test(lines), 'config check names the channels that cannot send', lines);

ok(mask('web.searxng_url', 'https://u:pw@s.example/x?token=abc&q=1') === 'https://***@s.example/x?token=***&q=***', 'user part and query values of a URL are hidden');
ok(mask('code_review.claude_token_cap', 300000) === 300000 && mask('paths.secret_globs', ['a*'])[0] === 'a*', 'limits and path patterns stay visible');
ok(mask('x.password', 'abc') === '***' && mask('notify.ha.token_credential', 'ha-token') === 'ha-token', 'secrets stay masked, credential names visible');
const shown = show(load('[web]\nsearxng_url = "http://me:hunter2@192.0.2.9/"\n'));
ok(!JSON.stringify(shown).includes('hunter2'), 'config show never prints the password');

fs.rmSync(tmp, { recursive: true, force: true });
done();
