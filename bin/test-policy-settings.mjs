#!/usr/bin/env node
// The policy values that are settings (#927, #1036-#1043): of every key the default (what the code had as a fixed value), another
// value, the ends of its range and values that must be refused (lib/config-schema.js, lib/config-types.js), and which code uses
// it. What the code then does is in bin/test-policy-effects.mjs.
// Usage: node bin/test-policy-settings.mjs   (temporary folders only)
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { counter, tempData } from './fixtures/harness.mjs';
import { appRoot as ROOT } from './fixtures/browser.mjs';

const { ok, done } = counter();
const tmp = tempData('steward-policy');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

// key: [default, another value, lowest, highest, the file that uses it].
/** @type {Record<string, [number, number, number, number, string]>} */
const NUMBERS = {
  'auth.session_max_days': [30, 7, 1, 90, 'lib/auth.js'], 'auth.login_attempts': [5, 3, 3, 20, 'lib/auth.js'],
  'auth.login_block_minutes': [15, 60, 5, 1440, 'lib/auth.js'], 'auth.password_min_length': [8, 14, 8, 128, 'lib/users-routes.js'],
  'auth.passkey_step_minutes': [5, 3, 2, 15, 'lib/auth.js'],
  'retention.checkpoint_days': [30, 10, 1, 365, 'lib/checkpoints.js'], 'retention.fallback_days': [30, 12, 1, 365, 'lib/fallback.js'],
  'retention.db_copies': [2, 1, 1, 10, 'lib/migrations.js'], 'retention.db_copy_days': [30, 5, 1, 365, 'lib/migrations.js'],
  'retention.claude_json_copies': [10, 4, 3, 100, 'lib/claude-json-snapshot.js'], 'retention.claude_json_days': [14, 6, 1, 90, 'lib/claude-json-snapshot.js'],
  'retention.send_later_days': [30, 9, 1, 365, 'lib/send-later.js'], 'retention.memory_versions': [50, 6, 5, 500, 'lib/memory.js'],
  'retention.file_versions': [20, 5, 5, 200, 'lib/versioned-file.js'],
  'fallback.snapshots_keep': [3, 5, 1, 20, 'lib/fallback.js'], 'fallback.storage_max_percent': [85, 70, 50, 95, 'lib/fallback.js'],
  'fallback.max_copy_mb': [200, 300, 10, 10_000, 'lib/fallback.js'], 'fallback.timeout_seconds': [180, 600, 30, 1800, 'lib/fallback.js'],
  'status.certificate_warn_days': [7, 21, 2, 60, 'lib/status.js'], 'status.certificate_error_days': [1, 3, 0, 14, 'lib/status.js'],
  'status.cleanup_min_days': [90, 60, 30, 3650, 'lib/claude-config-check.js'], 'status.cleanup_fix_days': [365, 400, 30, 3650, 'lib/claude-config-check.js'],
  'backup.queue_days': [7, 20, 1, 90, 'lib/backup-verdict.js'],
  'notify.hold_seconds': [120, 40, 0, 600, 'lib/push-presence.js'], 'notify.max_hold_seconds': [300, 700, 0, 3600, 'lib/push-presence.js'],
  'limits.subchat_compact_tokens': [155_000, 100_000, 40_000, 180_000, 'lib/agent/turn.js'],
  'limits.turn_tokens_warning': [10_000_000, 5000, 0, 100_000_000, 'lib/agent/turn-finish.js'],
  'limits.busy_silent_max_minutes': [240, 20, 10, 1440, 'lib/cli.js'], 'limits.restart_wait_minutes': [30, 45, 1, 240, 'lib/restart.js'],
  'limits.unattended_limit_resumes': [8, 2, 0, 50, 'lib/workplan/unattended.js'], 'limits.restart_resumes': [5, 1, 0, 20, 'lib/workplan/recover.js'],
  'limits.max_attachment_mb': [15, 2, 1, 30, 'lib/attachments.js'], 'limits.max_attachments': [10, 4, 1, 20, 'lib/attachments.js'],
  'voice.max_seconds': [120, 90, 10, 600, 'lib/voice.js'], 'local_llm.compact_window': [28_000, 20_000, 8000, 1_000_000, 'lib/agent/local.js'],
};
const NOT_A_MODEL = ['sonnet', 'sonnet/', 'sonnet/huge', 'gpt/low', 'sonnet/low/x', 'claude-sonnet-5-6/low', '', 5];
// key: [default, another value, values that are refused, the file that uses it]
/** @type {Record<string, [unknown, unknown, unknown[], string]>} */
const OTHERS = {
  'models.auto.light': ['sonnet/low', 'haiku/low', NOT_A_MODEL, 'lib/auto.js'], 'models.auto.medium': ['sonnet/medium', 'sonnet/high', NOT_A_MODEL, 'lib/auto.js'],
  'models.auto.heavy': ['opus/medium', 'fable/high', NOT_A_MODEL, 'lib/auto.js'], 'models.auto.item_small': ['sonnet/low', 'haiku/medium', NOT_A_MODEL, 'lib/auto.js'],
  'models.auto.item_medium': ['sonnet/medium', 'opus/high', NOT_A_MODEL, 'lib/auto.js'], 'models.auto.item_large': ['sonnet/medium', 'opus/max', NOT_A_MODEL, 'lib/auto.js'],
  'models.auto.estimator': ['sonnet/low', 'haiku/low', NOT_A_MODEL, 'lib/auto.js'],
  'models.auto.estimator_context': ['manages a home network and servers', 'looks after a web shop', ['x'.repeat(201), 'two\nlines', 5], 'lib/auto.js'],
  'local_llm.unreachable_hint': ['', 'off at night', ['x'.repeat(81), 'two\nlines', 5], 'lib/local.js'],
  'notify.push.extra_hosts': [[], ['push.example.com'], [['com'], ['*.example.com'], ['https://push.example.com'], ['192.0.2.1'], ['localhost'], 'push.example.com'], 'lib/notifications.js'],
};

const { loadConfig } = await import('../lib/config.js');
const { SCHEMA } = await import('../lib/config-schema.js');
const { checkValue } = await import('../lib/config-types.js');
let n = 0;
/** @param {Record<string, unknown>} values */
function load(values) {
  const dir = path.join(tmp, `c${n++}`);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'steward.toml'), `schema = 1\n${Object.entries(values).map(([k, v]) => `${k} = ${JSON.stringify(v)}\n`).join('')}`);
  const { config, problems } = loadConfig({ dir, env: {} });
  return { dir, get: (key) => key.split('.').reduce((o, k) => o?.[k], /** @type {any} */ (config)), errors: problems.filter((p) => p.level === 'error').map((p) => `${p.key}: ${p.msg}`) };
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const refused = (key, v) => load({ [key]: v }).errors.some((e) => e.replace(/: item \d+: /, ': ').startsWith(`${key}: expected`));
// A value of which the partner must move along, so that only the range decides.
const PARTNER = { 'notify.hold_seconds': { 'notify.max_hold_seconds': 3600 }, 'notify.max_hold_seconds': { 'notify.hold_seconds': 0 },
  'status.cleanup_min_days': { 'status.cleanup_fix_days': 3650 }, 'status.cleanup_fix_days': { 'status.cleanup_min_days': 30 },
  'status.certificate_warn_days': { 'status.certificate_error_days': 0 }, 'status.certificate_error_days': { 'status.certificate_warn_days': 60 } };
const taken = (key, v) => { const r = load({ ...PARTNER[key], [key]: v }); return !r.errors.length && same(r.get(key), v); };

const plain = load({});
const uses = (key, file) => read(file).includes(key.startsWith('models.auto.') ? `AUTO.${key.split('.').pop()}` : key.startsWith('voice.') ? `voiceConfig().${key.split('.').pop()}`
  : key === 'local_llm.unreachable_hint' ? 'L.unreachable_hint' : `config.${key}`);
for (const [key, [def, other, low, high, file]] of Object.entries(NUMBERS)) {
  ok(plain.get(key) === def, `${key}: default ${def}`, String(plain.get(key)));
  ok(other !== def && taken(key, other) && taken(key, low) && taken(key, high), `${key}: ${other}, ${low} and ${high} are accepted`);
  ok(refused(key, low - 1) && refused(key, high + 1) && refused(key, low + 0.5) && refused(key, String(def)) && refused(key, true), `${key}: below ${low}, above ${high}, a fraction and a text are refused`);
  ok(uses(key, file), `${key}: used by ${file}`);
}
for (const [key, [def, other, wrong, file]] of Object.entries(OTHERS)) {
  ok(same(plain.get(key), def), `${key}: default ${JSON.stringify(def)}`, JSON.stringify(plain.get(key)));
  ok(taken(key, other), `${key}: ${JSON.stringify(other)} is accepted`);
  const passed = wrong.filter((v) => !refused(key, v));
  ok(!passed.length, `${key}: wrong values are refused`, JSON.stringify(passed));
  ok(uses(key, file), `${key}: used by ${file}`);
}
ok(Object.keys(NUMBERS).filter((k) => k.startsWith('auth.')).every((k) => refused(k, 0) && refused(k, -1)), 'no login limit can be switched off with 0 or a negative number');
for (const [values, key] of /** @type {[Record<string, number>, string][]} */ ([
  [{ 'notify.hold_seconds': 400 }, 'notify.hold_seconds'], [{ 'status.cleanup_min_days': 400 }, 'status.cleanup_min_days'], [{ 'status.certificate_warn_days': 5, 'status.certificate_error_days': 5 }, 'status.certificate_error_days'],
])) ok(load(values).errors.some((e) => e.startsWith(`${key}: must be`)), `${JSON.stringify(values)}: the two values must fit together`);

// The table above against the schema itself: the same range, so a changed one shows up here.
const leafOf = (key) => key.split('.').reduce((o, k) => o?.[k], /** @type {any} */ (SCHEMA));
const drift = Object.entries(NUMBERS).filter(([key, [, , low, high]]) => leafOf(key)?.type.int?.join() !== `${low},${high}`).map(([key]) => key);
ok(!drift.length, 'the ranges are those of the schema', drift.join());
let thrown = null;
try { checkValue(leafOf('auth.login_attempts').type, 1); } catch (e) { thrown = e; }
ok(thrown instanceof TypeError, 'checkValue refuses with a TypeError');

// ---------- the scripts, which cannot read the configuration ----------
// Their defaults are those of the configuration, and what they are given is checked.
const snapshot = read('bin/fallback-snapshot.sh');
ok(snapshot.includes(`MAX=\${3:-${NUMBERS['fallback.snapshots_keep'][0]}}; MAXFULL=\${4:-${NUMBERS['fallback.storage_max_percent'][0]}}`), 'fallback-snapshot.sh has the same defaults');
const sh = (script, ...args) => spawnSync('sh', [path.join(ROOT, script), ...args], { encoding: 'utf8' });
ok([['0'], ['x'], ['3', '0'], ['3', '9;id']].every((x) => sh('bin/fallback-snapshot.sh', '100', 'steward-20260101-1000', ...x).status === 2), 'fallback-snapshot.sh refuses a wrong limit');
ok([['0'], ['91'], ['x'], ['7', '0'], ['7', '21'], ['7', '3;id']].every((x) => sh('bin/snapshots-clean-up.sh', '20260201', ...x).status === 2), 'snapshots-clean-up.sh refuses a wrong limit');
const unit = read('deploy/examples/snapshot-clean-up/steward-snapshots.service');
ok(/^Environment=STEWARD_SNAPSHOT_KEEP_DAYS=7 STEWARD_SNAPSHOT_MAX=3$/m.test(unit) && unit.includes('sh -s today "$$STEWARD_SNAPSHOT_KEEP_DAYS" "$$STEWARD_SNAPSHOT_MAX" <'), 'the example unit passes its two limits on');
// steward-lever reads STEWARD_LEVER_KEEP from the root-owned env file: the lines that do so, run on their own.
const lever = /^KEEP_BACKUPS=\$[\s\S]*?^esac$/m.exec(read('deploy/steward-lever'))?.[0] ?? 'exit 9';
const keep = (v) => spawnSync('bash', ['-uc', `ENV_FILE=env; env_value() { printf '%s' '${v}'; }\n${lever}\necho "keep=$KEEP_BACKUPS"`], { encoding: 'utf8' });
ok(/keep=5\n/.test(keep('').stdout) && !keep('').stderr, 'steward-lever keeps 5 copies without STEWARD_LEVER_KEEP');
ok(['2', '9', '10', '49', '50'].every((v) => keep(v).stdout === `keep=${v}\n`), 'steward-lever takes 2 to 50');
ok(['0', '1', '51', '100', 'x', '-3', '5 6'].every((v) => keep(v).stdout === 'keep=5\n' && /not a number from 2 to 50/.test(keep(v).stderr)), 'anything else is reported and becomes 5');
const { problems } = loadConfig({ dir: path.join(tmp, 'c0'), env: { STEWARD_LEVER_KEEP: '9', STEWARD_USER: 'x' } });
ok(!problems.some((p) => /unknown STEWARD_/.test(p.msg)), 'the names of the env file are no unknown variables');
fs.rmSync(tmp, { recursive: true, force: true });
done();
