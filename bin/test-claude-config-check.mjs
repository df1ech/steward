// Claude configuration check: lib/claude-config-check.js (checkClaudeConfig(text, kind), the function the settings editor
// reuses) finds a missing/low cleanupPeriodDays and every rule that approves a tool outside Steward's dialog; the file
// scan in lib/claude-config-files.js lets the winning settings file decide cleanupPeriodDays, reads skills, commands
// and agents, and the admin fix writes the value without breaking the file, a symlink or the managed settings.
// Usage: node bin/test-claude-config-check.mjs   (temporary folders only; never the real ~/.claude)
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempData, counter, makeUser, routeApp } from './fixtures/harness.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const tmp = tempData('claude-config-check');
const home = path.join(tmp, 'home');
const claudeDir = path.join(home, '.claude');
const workdir = path.join(tmp, 'work');
fs.mkdirSync(claudeDir, { recursive: true });
fs.mkdirSync(workdir, { recursive: true });
Object.assign(process.env, { STEWARD_HOME: home, STEWARD_CLAUDE_DIR: claudeDir, STEWARD_WORKDIR: workdir });
const { ok, done } = counter();

const { checkClaudeConfig, frontmatter, HARMLESS_TOOLS, MIN_CLEANUP_DAYS, FIX_CLEANUP_DAYS } = await import('../lib/claude-config-check.js');
const files = await import('../lib/claude-config-files.js');

const rules = (text, kind) => checkClaudeConfig(text, kind).map((f) => f.rule).sort();
const has = (text, kind, rule) => checkClaudeConfig(text, kind).some((f) => f.rule === rule);

// ---- settings ----
ok(rules('{"cleanupPeriodDays": 365}', 'settings').length === 0, 'clean settings: no findings');
ok(has('{}', 'settings', 'cleanup-period'), 'cleanupPeriodDays missing → finding (Claude default 30 days)');
ok(has(`{"cleanupPeriodDays": ${MIN_CLEANUP_DAYS - 1}}`, 'settings', 'cleanup-period'), 'cleanupPeriodDays below the minimum → finding');
ok(!has(`{"cleanupPeriodDays": ${MIN_CLEANUP_DAYS}}`, 'settings', 'cleanup-period'), 'cleanupPeriodDays at the minimum → fine');
ok(checkClaudeConfig('{"cleanupPeriodDays": 0}', 'settings')[0].level === 'error', 'cleanupPeriodDays 0 is an error');
ok(has('{"cleanupPeriodDays": "lots"}', 'settings', 'cleanup-period'), 'cleanupPeriodDays not a number → finding');
const allow = checkClaudeConfig('{"cleanupPeriodDays": 365, "permissions": {"allow": ["Bash(ssh *)", "Read", "TodoWrite", "mcp__steward__workplan_status"], "deny": ["Bash(rm *)"], "ask": ["Write"]}}', 'settings');
ok(allow.length === 1 && allow[0].rule === 'allow-rule', 'allow rules → one finding; deny/ask rules are not findings', JSON.stringify(allow));
ok(/2 rule\(s\)/.test(allow[0].message) && allow[0].message.includes('Bash(ssh *)') && allow[0].message.includes('Read') && !allow[0].message.includes('TodoWrite'), 'the message counts and names the risky rules, not the harmless ones', allow[0].message);
ok(!has('{"cleanupPeriodDays": 365, "permissions": {"allow": ["TodoWrite", "TaskList"]}}', 'settings', 'allow-rule'), 'only harmless tools allowed → no finding');
const many = checkClaudeConfig(JSON.stringify({ cleanupPeriodDays: 365, permissions: { allow: Array.from({ length: 9 }, (_, i) => `Bash(c${i} *)`) } }), 'settings')[0];
ok(/and 4 more/.test(many.message), 'a long list is cut with a count', many.message);
for (const mode of ['bypassPermissions', 'acceptEdits']) ok(has(`{"cleanupPeriodDays": 365, "permissions": {"defaultMode": "${mode}"}}`, 'settings', 'bypass-mode'), `defaultMode ${mode} → finding`);
ok(!has('{"cleanupPeriodDays": 365, "permissions": {"defaultMode": "default"}}', 'settings', 'bypass-mode'), 'defaultMode default → fine');
ok(has('{"cleanupPeriodDays": 365, "disableAllHooks": true}', 'settings', 'hooks-off'), 'disableAllHooks → finding');
ok(has('{"cleanupPeriodDays": 365, "allowManagedHooksOnly": true}', 'settings', 'hooks-off'), 'allowManagedHooksOnly → finding');
ok(has('{"cleanupPeriodDays": 365, "hooks": {"PreToolUse": [{"matcher": "*", "hooks": []}]}}', 'settings', 'approving-hook'), 'a PreToolUse hook → finding');
ok(has('{"cleanupPeriodDays": 365, "hooks": {"PermissionRequest": [{}]}}', 'settings', 'approving-hook'), 'a PermissionRequest hook → finding');
ok(!has('{"cleanupPeriodDays": 365, "hooks": {"Stop": [{}], "PreToolUse": []}}', 'settings', 'approving-hook'), 'other hooks or an empty PreToolUse list → fine');
const bad = checkClaudeConfig('{"cleanupPeriodDays": 3, "x": "CONTENT-MARKER"', 'settings');
ok(bad.length === 1 && bad[0].rule === 'parse', 'invalid JSON → one parse finding');
ok(rules('[1, 2]', 'settings').join() === 'parse', 'a JSON array is not settings');
ok(rules(null, 'settings').join() === 'parse', 'no text → parse finding');
let threw = false;
try { checkClaudeConfig('{}', 'plugin'); } catch { threw = true; }
ok(threw, 'an unknown kind is refused');

// ---- frontmatter: skills, commands, agents ----
const skill = (fm, body = 'Body text.') => `---\n${fm}\n---\n${body}\n`;
ok(rules(skill('name: x\ndescription: y'), 'skill').length === 0, 'skill without allowed-tools → fine');
ok(rules('No frontmatter at all', 'command').length === 0, 'no frontmatter → fine');
ok(has(skill('name: x\nallowed-tools: Bash(git add:*), Bash(git commit -m *), Read'), 'skill', 'allowed-tools'), 'allowed-tools as a string → finding');
const fm = frontmatter(skill('allowed-tools: Bash(git add:*), Bash(git commit -m *), Read'));
ok(JSON.stringify(fm['allowed-tools']) === '["Bash(git add:*)","Bash(git commit -m *)","Read"]', 'a rule with spaces inside parentheses stays one rule', JSON.stringify(fm['allowed-tools']));
ok(has(skill('allowed-tools: [Bash, "Write"]'), 'command', 'allowed-tools'), 'allowed-tools as a flow list → finding');
ok(has(skill('allowed-tools:\n  - Bash(ls *)\n  - Edit'), 'command', 'allowed-tools'), 'allowed-tools as a block list → finding');
ok(JSON.stringify(frontmatter(skill('allowed-tools:\n- Edit\n- Glob'))['allowed-tools']) === '["Edit","Glob"]', 'a block list at column 0 is read too');
ok(!has(skill('allowed-tools: TodoWrite ToolSearch'), 'skill', 'allowed-tools'), 'only harmless allowed-tools → fine');
ok(!has(skill('tools: Bash, Write'), 'agent', 'allowed-tools'), 'agent tools only narrow: not a finding');
ok(has(skill('tools: Read\npermissionMode: bypassPermissions'), 'agent', 'bypass-mode'), 'agent permissionMode bypassPermissions → finding');
ok(has(skill('name: x\nhooks:\n  PreToolUse:\n    - matcher: "*"'), 'skill', 'approving-hook'), 'hooks in the frontmatter → finding');
ok(rules('---\nname: x\nno end', 'skill').join() === 'parse', 'unclosed frontmatter → parse finding');
ok(rules(skill('this is: fine\n%% not yaml'), 'skill').join() === 'parse', 'a line that is not key: value → parse finding');
ok(rules(skill('# comment\n\nname: "quoted"'), 'skill').length === 0, 'comments, blank lines and quotes are fine');

// The harmless list must stay the same as Steward's own free tools (lib/agent/approvals.js).
const src = fs.readFileSync(path.join(ROOT, 'lib/agent/approvals.js'), 'utf8');
const m = /const FREE_TOOLS = new Set\(\[([^\]]*)\]\)/.exec(src);
const free = m ? [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]).sort() : [];
ok(free.length > 0 && JSON.stringify(free) === JSON.stringify([...HARMLESS_TOOLS].sort()), 'HARMLESS_TOOLS equals FREE_TOOLS in lib/agent/approvals.js', JSON.stringify(free));

// ---- file scan (lib/claude-config-files.js) ----
const managed = path.join(tmp, 'managed-settings.json');
const opt = { claudeDir, workdir, managed };
const write = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
let st = files.claudeConfigState(opt);
ok(st.files === 0 && st.findings.length === 0 && st.cleanup.finding, 'no files: only the cleanup finding (Claude default applies)');
write(path.join(claudeDir, 'settings.json'), '{"cleanupPeriodDays": 10, "permissions": {"allow": ["Bash(ssh *)"]}}');
write(path.join(workdir, '.claude', 'settings.local.json'), '{"cleanupPeriodDays": 400}');
write(path.join(claudeDir, 'skills', 'deploy', 'SKILL.md'), skill('name: deploy\nallowed-tools: Bash(scp *)'));
write(path.join(claudeDir, 'commands', 'sub', 'go.md'), skill('allowed-tools: Write'));
write(path.join(claudeDir, 'commands', 'notes.txt'), 'allowed-tools: Write');
write(path.join(workdir, '.claude', 'agents', 'helper.md'), skill('permissionMode: acceptEdits'));
st = files.claudeConfigState(opt);
ok(st.cleanup.days === 400 && st.cleanup.source === path.join(workdir, '.claude', 'settings.local.json') && !st.cleanup.finding, 'the project-local settings win for cleanupPeriodDays', JSON.stringify(st.cleanup));
const where = st.findings.map((f) => `${path.relative(tmp, f.file)}:${f.rule}`).sort();
ok(JSON.stringify(where) === JSON.stringify(['home/.claude/commands/sub/go.md:allowed-tools', 'home/.claude/settings.json:allow-rule', 'home/.claude/skills/deploy/SKILL.md:allowed-tools', 'work/.claude/agents/helper.md:bypass-mode']),
  'findings per file: settings, nested command, skill and agent (not a .txt file)', JSON.stringify(where));
write(managed, '{"cleanupPeriodDays": 5}');
st = files.claudeConfigState(opt);
ok(st.cleanup.days === 5 && st.cleanup.source === managed, 'the managed settings win over all others');
let checks = files.claudeConfigChecks({ admin: true, state: st });
ok(checks[0].state === 'warn' && !checks[0].action, 'managed settings decide: no fix button (only root can change them)');
fs.rmSync(managed);
fs.rmSync(path.join(workdir, '.claude', 'settings.local.json'));
st = files.claudeConfigState(opt);
checks = files.claudeConfigChecks({ admin: true, state: st });
ok(checks[0].id === 'claude-cleanup' && checks[0].state === 'warn' && checks[0].w.d === 10 && checks[0].action?.url === '/api/self-check/cleanup-period', 'low value: warning with a fix for the admin', JSON.stringify(checks[0]));
ok(!files.claudeConfigChecks({ admin: false, state: st })[0].action, 'no fix button for role user');
ok(checks[1].id === 'claude-rules' && checks[1].state === 'error' && checks[1].w.n === 4 && checks[1].w.l.includes('settings.json: allow-rule'), 'rules line: the worst level, count and file: rule for the admin', JSON.stringify(checks[1]));
const userRules = files.claudeConfigChecks({ admin: false, state: st })[1];
ok(userRules.w.l === '-' && !JSON.stringify(userRules).includes(tmp), 'role user sees the count, not paths or rules');
const cliLines = files.claudeConfigLines(st);
ok(cliLines.length === 5 && cliLines.every((l) => l.startsWith('warning: claude: ')), 'config check lines: one warning per finding plus cleanup', cliLines.join(' | '));
fs.writeFileSync(path.join(claudeDir, 'skills', 'deploy', 'SKILL.md'), 'x'.repeat(300 * 1024));
ok(files.claudeConfigState(opt).findings.filter((f) => f.file.endsWith('SKILL.md')).map((f) => f.rule).join() === 'too-large', 'a file above 256 kB is not read, and that is reported');
fs.rmSync(path.join(claudeDir, 'skills', 'deploy', 'SKILL.md'));

// ---- defaultMode auto, and the drop-in folder of the managed settings ----
ok(checkClaudeConfig('{"cleanupPeriodDays": 365, "permissions": {"defaultMode": "auto"}}', 'settings').map((f) => f.rule).join() === 'bypass-mode', 'defaultMode auto is a finding');
{
  const dropIns = managed.replace(/\.json$/, '.d');
  fs.mkdirSync(dropIns);
  write(managed, '{"cleanupPeriodDays": 400}');
  write(path.join(dropIns, '20-last.json'), '{"cleanupPeriodDays": 7, "disableAllHooks": true}');
  write(path.join(dropIns, '10-first.json'), '{"cleanupPeriodDays": 500}');
  write(path.join(dropIns, 'notes.txt'), 'x');
  ok(files.managedFiles(managed).map((f) => path.basename(f)).join() === 'managed-settings.json,10-first.json,20-last.json', 'managed-settings.d: the .json files in order, after the main file');
  const m = files.claudeConfigState(opt);
  ok(m.cleanup.days === 7 && m.cleanup.managed && m.findings.some((f) => f.file.endsWith('20-last.json') && f.rule === 'hooks-off'), 'managed-settings.d is judged too and wins');
  ok(!files.claudeConfigChecks({ admin: true, state: m })[0].action, 'no fix button when a drop-in decides');
  fs.rmSync(dropIns, { recursive: true }); fs.rmSync(managed);
}

// ---- the admin fix ----
let r = files.fixCleanupPeriod(opt);
const after = JSON.parse(fs.readFileSync(path.join(claudeDir, 'settings.json'), 'utf8'));
ok(r.changed && after.cleanupPeriodDays === FIX_CLEANUP_DAYS && after.permissions.allow[0] === 'Bash(ssh *)', 'fix: sets the value and keeps the other keys', JSON.stringify(after));
ok(files.fixCleanupPeriod(opt).changed === false, 'fix again: nothing to change');
write(path.join(workdir, '.claude', 'settings.json'), '{"cleanupPeriodDays": 7}');
r = files.fixCleanupPeriod(opt);
ok(r.file === path.join(workdir, '.claude', 'settings.json') && JSON.parse(fs.readFileSync(r.file, 'utf8')).cleanupPeriodDays === FIX_CLEANUP_DAYS, 'fix: writes the file that decides today (project settings)');
const linked = path.join(tmp, 'dotfiles-settings.json');
fs.writeFileSync(linked, '{"cleanupPeriodDays": 3}');
fs.rmSync(r.file);
fs.symlinkSync(linked, r.file);
threw = false;
try { files.fixCleanupPeriod(opt); } catch (e) { threw = /symlink/.test(e.message); }
ok(threw && fs.lstatSync(r.file).isSymbolicLink() && fs.readFileSync(linked, 'utf8').includes('3'), 'fix: refuses a symlinked settings file and leaves it alone');
fs.rmSync(r.file);
const userSettings = path.join(claudeDir, 'settings.json');
const good = fs.readFileSync(userSettings, 'utf8');
write(userSettings, '{"cleanupPeriodDays": 2, broken');
threw = false;
try { files.fixCleanupPeriod(opt); } catch (e) { threw = /not valid JSON/.test(e.message); }
ok(threw && fs.readFileSync(userSettings, 'utf8').includes('broken'), 'fix: refuses a file that is not valid JSON (no overwrite)');
write(userSettings, good);
write(managed, '{"cleanupPeriodDays": 1}');
threw = false;
try { files.fixCleanupPeriod(opt); } catch (e) { threw = /managed/.test(e.message); }
ok(threw, 'fix: refuses when the managed settings decide');
fs.rmSync(managed);
const fresh = path.join(tmp, 'fresh-claude');
r = files.fixCleanupPeriod({ claudeDir: fresh, workdir: path.join(tmp, 'nowork'), managed });
ok(r.changed && JSON.parse(fs.readFileSync(path.join(fresh, 'settings.json'), 'utf8')).cleanupPeriodDays === FIX_CLEANUP_DAYS && (fs.statSync(path.join(fresh, 'settings.json')).mode & 0o777) === 0o600, 'fix without any settings file: creates the user settings (0600)');
ok(os.homedir() !== home && !fs.existsSync(path.join(os.homedir(), '.claude', 'CONTENT-MARKER')), 'the test never used the real home folder');

// ---- the route: admin only (role user 403, no login 401); the origin check of server.js is the CSRF guard ----
{
  const { routes } = await import('../lib/self-check-routes.js');
  const { default: Fastify } = await import('fastify');
  let fixes = 0;
  const { app, db } = await routeApp((a) => routes(a, { fix: () => { fixes++; return { file: '/x/settings.json', days: 365, changed: true }; }, restoreCopy: () => ({ restored: 'none' }) }));
  const admin = makeUser(db, 'fixadmin', 'admin');
  const user = makeUser(db, 'fixuser', 'user');
  const post = (cookie) => app.inject({ method: 'POST', url: '/api/self-check/cleanup-period', headers: cookie ? { cookie } : {}, payload: {} });
  ok((await post(null)).statusCode === 401 && fixes === 0, 'cleanup fix without login → 401, nothing written');
  ok((await post(user.cookie)).statusCode === 403 && fixes === 0, 'cleanup fix by role user → 403, nothing written');
  const a = await post(admin.cookie);
  ok(a.statusCode === 200 && a.json().days === 365 && fixes === 1, 'cleanup fix by an admin → 200');
  ok(db.prepare("SELECT COUNT(*) n FROM events WHERE kind = 'settings' AND text LIKE '%cleanupPeriodDays%'").get().n === 1, 'the fix is in the history');
  const failing = Fastify();
  routes(failing, { fix: () => { throw new Error('the managed settings decide this'); } });
  await failing.ready();
  const f = await failing.inject({ method: 'POST', url: '/api/self-check/cleanup-period', headers: { cookie: admin.cookie }, payload: {} });
  ok(f.statusCode === 409 && /managed/.test(f.json().error), 'a refused fix → 409 with the reason');
  await app.close(); await failing.close();
}

done();
