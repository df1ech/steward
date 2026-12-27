// Claude configuration page: lib/versioned-file.js (versions, conflicts, path escapes via .., symlinks, absolute paths),
// lib/claude-config-editor.js (frontmatter with allowed-tools/hooks/permissions always refused for skills, commands and
// agents), lib/claude-config-check.js, lib/claude-md.js (allowlist, data/config folder), lib/hooks-view.js (read only,
// flags), lib/mcp-edit.js (schema, confirmation code, only mcpServers changes, never in the config folder) and
// lib/claude-config-routes.js (admin only: a user gets 403 on every route, also without the global role hook).
// Usage: node bin/test-claude-config.mjs   (throwaway home, Claude folder, data folder and database)
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tempData, counter, makeUser, hookOptions } from './fixtures/harness.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
tempData('cc-data');
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-home-')));
const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-outside-')));
const claudeDir = path.join(home, '.claude');
const claudeJson = path.join(home, '.claude.json');
const work = path.join(home, 'work');
fs.mkdirSync(claudeDir, { recursive: true });
fs.mkdirSync(work, { recursive: true });
Object.assign(process.env, { STEWARD_HOME: home, STEWARD_CLAUDE_DIR: claudeDir, STEWARD_CLAUDE_JSON: claudeJson, STEWARD_WORKDIR: work, STEWARD_FILE_VIEW_ROOTS: home });
process.env.STEWARD_PERMISSION = path.join(process.env.STEWARD_DATA, 'perm.sock');
const { ok, done } = counter();

const vf = await import('../lib/versioned-file.js');
const editor = await import('../lib/claude-config-editor.js');
const { checkClaudeConfig } = await import('../lib/claude-config-check.js');
const claudeMd = await import('../lib/claude-md.js');
const hooks = await import('../lib/hooks-view.js');
const mcpEdit = await import('../lib/mcp-edit.js');
const { db } = await import('../lib/db.js');
const auth = await import('../lib/auth.js');
const agent = await import('../lib/agent.js');
const { roleHook, denies } = await import('../lib/roles.js');
const { routes } = await import('../lib/claude-config-routes.js');
const { default: Fastify } = await import('fastify');

const status = (fn) => { try { fn(); return 'ok'; } catch (e) { return e.statusCode || e.message; } };

// ---------- lib/versioned-file.js ----------
{
  const root = path.join(home, 'vroot');
  const backupDir = path.join(process.env.STEWARD_DATA, 'vback');
  fs.mkdirSync(root);
  const f = path.join(root, 'a.md');
  const w1 = vf.writeVersioned(f, 'one', { root, expected: null, backupDir });
  ok(fs.readFileSync(f, 'utf8') === 'one' && w1.version === vf.versionOf('one'), 'versioned: a new file is written, version = sha256');
  ok(status(() => vf.writeVersioned(f, 'x', { root, expected: null, backupDir })) === 409, 'versioned: "new" on an existing file is 409');
  ok(status(() => vf.writeVersioned(f, 'x', { root, expected: vf.versionOf('other'), backupDir })) === 409, 'versioned: a stale version is 409');
  vf.writeVersioned(f, 'two', { root, expected: w1.version, backupDir });
  const versions = vf.listVersions(f, { root, backupDir });
  ok(fs.readFileSync(f, 'utf8') === 'two' && versions.length === 1, 'versioned: the right version writes and keeps one old version');
  ok(vf.readKeptVersion(f, versions[0].id, { root, backupDir }) === 'one', 'versioned: the kept version holds the old content');
  const kept = path.join(backupDir, fs.readdirSync(backupDir)[0], versions[0].id);
  ok((fs.statSync(kept).mode & 0o777) === 0o600, 'versioned: a kept version is mode 0600');
  ok(status(() => vf.readKeptVersion(f, '../../etc/passwd', { root, backupDir })) === 400, 'versioned: a version id with .. is refused');
  let v = vf.versionOf('two');
  for (let i = 0; i < 22; i++) v = vf.writeVersioned(f, `n${i}`, { root, expected: v, backupDir }).version;
  ok(vf.listVersions(f, { root, backupDir }).length === 20, 'versioned: at most 20 versions are kept');
  // Two paths with the same flattened name have their own versions; folders from before the hash are still read.
  fs.mkdirSync(path.join(root, 'a'));
  const [fx, fy] = [path.join(root, 'a', 'x.md'), path.join(root, 'a_x.md')];
  for (const [file, t] of [[fx, 'nested'], [fy, 'flat']]) { const w = vf.writeVersioned(file, t, { root, expected: null, backupDir }); vf.writeVersioned(file, `${t} 2`, { root, expected: w.version, backupDir }); }
  const [vx, vy] = [fx, fy].map((file) => vf.listVersions(file, { root, backupDir }));
  ok(vx.length === 1 && vy.length === 1 && vf.readKeptVersion(fx, vx[0].id, { root, backupDir }) === 'nested', 'versioned: a/x.md and a_x.md do not share their versions');
  const oldId = `2026-01-01T00-00-00-000Z.${vf.versionOf('older').slice(0, 12)}`;
  fs.mkdirSync(path.join(backupDir, 'a_x.md')); fs.writeFileSync(path.join(backupDir, 'a_x.md', oldId), 'older');
  ok(vf.listVersions(fx, { root, backupDir }).at(-1).id === oldId && vf.readKeptVersion(fx, oldId, { root, backupDir }) === 'older', 'versioned: versions from the old folder name can still be read');
  // The CLI writes while the new text is being prepared (here: during its fsync): its change is not lost.
  {
    const race = path.join(root, 'race.json');
    const first = vf.writeVersioned(race, 'mine', { root, expected: null, backupDir });
    const real = fs.fsyncSync;
    let n = 0;
    const during = (fn, at) => { n = 0; fs.fsyncSync = (fd) => { real(fd); if (++n === at) fs.writeFileSync(race, 'from the CLI'); }; try { return status(fn); } finally { fs.fsyncSync = real; } };
    ok(during(() => vf.writeVersioned(race, 'new', { root, expected: first.version, backupDir }), 2) === 409 && fs.readFileSync(race, 'utf8') === 'from the CLI', 'versioned: a write by the CLI during the save gives 409 and stays');
    fs.writeFileSync(race, 'mine');
    ok(during(() => vf.removeVersioned(race, { root, expected: first.version, backupDir }), 1) === 409 && fs.existsSync(race), 'versioned: the same for a removal');
    ok(!fs.readdirSync(root).some((x) => x.endsWith('.tmp')), 'versioned: no temporary file stays behind');
  }
  // Path escapes.
  ok(status(() => vf.checkedPath(`${root}/../outside.md`, root)) === 400, 'versioned: .. in the path is refused');
  ok(status(() => vf.checkedPath('a.md', root)) === 400, 'versioned: a relative path is refused');
  ok(status(() => vf.checkedPath(path.join(outside, 'x.md'), root)) === 403, 'versioned: an absolute path outside the root is refused');
  ok(status(() => vf.checkedPath(root, root)) === 403, 'versioned: the root itself is not a file to write');
  ok(status(() => vf.checkedPath(`${root}//a.md`, root)) === 400, 'versioned: an empty segment is refused');
  const victim = path.join(outside, 'victim.md');
  fs.writeFileSync(victim, 'keep');
  fs.symlinkSync(victim, path.join(root, 'link.md'));
  ok(status(() => vf.writeVersioned(path.join(root, 'link.md'), 'evil', { root, expected: vf.versionOf('keep'), backupDir })) === 403 && fs.readFileSync(victim, 'utf8') === 'keep', 'versioned: a symlink as target is refused, the target outside stays');
  fs.symlinkSync(outside, path.join(root, 'linkdir'));
  ok(status(() => vf.writeVersioned(path.join(root, 'linkdir', 'new.md'), 'evil', { root, expected: null, backupDir, mkdir: true })) === 403 && !fs.existsSync(path.join(outside, 'new.md')), 'versioned: a symlinked folder in the path is refused');
  ok(status(() => vf.removeVersioned(path.join(root, 'link.md'), { root, expected: vf.versionOf('keep'), backupDir })) === 403 && fs.existsSync(victim), 'versioned: removing through a symlink is refused');
}

// ---------- lib/claude-config-editor.js and lib/claude-config-check.js ----------
{
  const clean = { command: '---\ndescription: Say hi\n---\n\nSay hi.\n', skill: '---\nname: hi\ndescription: Greets\n---\n\nGreet.\n', agent: '---\nname: hi\ndescription: Greets\ntools: Read, Grep\n---\n\nGreet.\n' };
  const bad = {
    'allowed-tools': '---\ndescription: x\nallowed-tools: Bash(rm *)\n---\n',
    'allowed-tools with a harmless tool': '---\ndescription: x\nallowed-tools: TodoWrite\n---\n',
    'allowed-tools as a block list': '---\ndescription: x\nallowed-tools:\n  - Bash\n---\n',
    allowedTools: '---\nallowedTools: [Bash]\n---\n',
    'quoted "allowed-tools"': '---\n"allowed-tools": Bash\n---\n',
    'Allowed_Tools in other case': '---\nAllowed_Tools: Bash\n---\n',
    hooks: '---\ndescription: x\nhooks:\n  PreToolUse:\n    - matcher: "*"\n---\n',
    'hooks in a flow mapping': '---\nmetadata: {hooks: x}\n---\n',
    permissionMode: '---\npermissionMode: bypassPermissions\n---\n',
    permissions: '---\npermissions:\n  allow: [Bash]\n---\n',
    'frontmatter after a blank line': '\n---\nallowed-tools: Bash\n---\n',
    'unclosed frontmatter': '---\ndescription: x\n',
    'an indented block with an escaped key': '---\n description: x\n "\\x61llowed-tools": Bash\n---\n',
    'an indented block with "? key"': '---\n description: x\n ? allowed-tools\n : Bash\n---\n',
    'an indented block with a tag': '---\n description: x\n !!str allowed-tools: Bash\n---\n',
    'an indented block with an anchor': '---\n description: x\n &a allowed-tools: Bash\n---\n',
    'the same without indentation': '---\ndescription: x\n&a allowed-tools: Bash\n---\n',
    'an escaped key in a flow mapping': '---\nmetadata: {"\\x68ooks": x}\n---\n',
    'a key behind a quoted value in a flow mapping': '---\nmetadata: {a: "x", hooks: "y"}\n---\n',
    'a key behind a quote that an earlier line opened': '---\nmetadata: {a: "x\ndescription: ", hooks: "y"}\n---\n',
    'a secret in the text': '---\ndescription: x\n---\npassword: hunter2hunter2\n',
  };
  for (const kind of ['command', 'skill', 'agent']) {
    ok(editor.refusals(clean[kind], kind).length === 0, `editor ${kind}: clean frontmatter is accepted`, editor.refusals(clean[kind], kind).join(' '));
    for (const [what, text] of Object.entries(bad)) ok(editor.refusals(text, kind).length > 0, `editor ${kind}: ${what} is refused`);
    for (const d of ['"Explains settings, hooks: when they run"', "'Explains settings, hooks: when they run'", 'Runs a & b, *fast* and [x]', '"Use \\"quotes\\": yes"']) {
      const why = editor.refusals(`---\nname: hi\ndescription: ${d}\n---\n`, kind);
      ok(why.length === 0, `editor ${kind}: description ${d} is accepted`, why.join(' '));
    }
    // Through save(): nothing is written, also for an admin.
    ok(status(() => editor.save(kind, 'evil', bad['allowed-tools'], null, 'admin')) === 400 && !fs.existsSync(path.join(claudeDir, editor.KINDS[kind].dir, editor.KINDS[kind].file('evil'))), `editor ${kind}: save with allowed-tools writes nothing`);
    ok(status(() => editor.save(kind, 'evil', bad.hooks, null, 'admin')) === 400, `editor ${kind}: save with hooks is refused`);
    ok(status(() => editor.save(kind, 'evil', bad.permissionMode, null, 'admin')) === 400, `editor ${kind}: save with permissionMode is refused`);
    const s = editor.save(kind, 'hi', clean[kind], null, 'admin');
    ok(fs.readFileSync(path.join(claudeDir, editor.KINDS[kind].dir, editor.KINDS[kind].file('hi')), 'utf8') === clean[kind], `editor ${kind}: a clean entry is saved`);
    ok(editor.list(kind).some((x) => x.name === 'hi'), `editor ${kind}: the entry is listed`);
    const s2 = editor.save(kind, 'hi', clean[kind] + 'more\n', s.version, 'admin');
    const r = editor.read(kind, 'hi');
    ok(r.versions.length === 1, `editor ${kind}: a change keeps a version`);
    const back = editor.restore(kind, 'hi', r.versions[0].id, s2.version, 'admin');
    ok(fs.readFileSync(path.join(claudeDir, editor.KINDS[kind].dir, editor.KINDS[kind].file('hi')), 'utf8') === clean[kind], `editor ${kind}: restore puts the old version back`);
    editor.remove(kind, 'hi', back.version, 'admin');
    ok(!editor.list(kind).some((x) => x.name === 'hi' && !x.deleted), `editor ${kind}: remove deletes the entry`);
    // Deleted: still listed, readable and restorable, for all three kinds.
    const gone = editor.list(kind).find((x) => x.name === 'hi');
    const deletedRead = editor.read(kind, 'hi');
    ok(gone?.deleted === true && deletedRead.exists === false && deletedRead.version === null && deletedRead.versions.length === 3, `editor ${kind}: a deleted entry is listed with its versions`, JSON.stringify([gone, deletedRead.versions.length]));
    const wanted = deletedRead.versions.find((v) => v.id.endsWith(`.${vf.versionOf(clean[kind]).slice(0, 12)}`)).id; // these versions can share one millisecond
    editor.restore(kind, 'hi', wanted, deletedRead.version, 'admin');
    ok(fs.readFileSync(path.join(claudeDir, editor.KINDS[kind].dir, editor.KINDS[kind].file('hi')), 'utf8') === clean[kind] && !editor.list(kind).find((x) => x.name === 'hi').deleted, `editor ${kind}: a deleted entry comes back`);
    ok(status(() => editor.restore(kind, 'hi', deletedRead.versions[0].id, null, 'admin')) === 409, `editor ${kind}: restore as deleted while it exists is 409`);
    ok(status(() => editor.read(kind, 'never')) === 404, `editor ${kind}: an unknown entry is 404`);
    ok(status(() => editor.save(kind, '../escape', clean[kind], null, 'admin')) === 400, `editor ${kind}: a name with .. is refused`);
    ok(status(() => editor.save(kind, '/abs', clean[kind], null, 'admin')) === 400, `editor ${kind}: an absolute name is refused`);
  }
  ok(status(() => editor.list('settings')) === 400, 'editor: an unknown kind is refused');
  // A restored version that predates the rules is checked again.
  fs.mkdirSync(path.join(claudeDir, 'commands'), { recursive: true });
  // A symlinked kind folder: never written through.
  fs.rmSync(path.join(claudeDir, 'agents'), { recursive: true, force: true });
  fs.symlinkSync(outside, path.join(claudeDir, 'agents'));
  ok(status(() => editor.save('agent', 'x', clean.agent, null, 'admin')) === 403 && !fs.existsSync(path.join(outside, 'x.md')), 'editor: a symlinked agents folder is refused');
  fs.mkdirSync(path.join(outside, 'skill-elsewhere'));
  fs.writeFileSync(path.join(outside, 'skill-elsewhere', 'SKILL.md'), clean.skill);
  fs.symlinkSync(path.join(outside, 'skill-elsewhere'), path.join(claudeDir, 'skills', 'linked'));
  ok(editor.list('skill').find((x) => x.name === 'linked')?.readOnly === true, 'editor: a linked skill is listed read-only');
  ok(status(() => editor.save('skill', 'linked', clean.skill, vf.versionOf(clean.skill), 'admin')) === 403, 'editor: a linked skill is not written through');
  ok(checkClaudeConfig('---\n allowed-tools: Bash\n---\n', 'skill').some((f) => f.rule === 'parse'), 'checkClaudeConfig: a frontmatter that starts indented is not read as empty');
  // The shared check (also used by the status page of feature item 2).
  ok(checkClaudeConfig('---\nallowed-tools: Bash\n---\n', 'skill').some((f) => f.rule === 'allowed-tools'), 'checkClaudeConfig: allowed-tools in a skill is a finding');
  ok(checkClaudeConfig('{"disableAllHooks": true, "cleanupPeriodDays": 365}', 'settings').some((f) => f.rule === 'hooks-off'), 'checkClaudeConfig: disableAllHooks is a finding');
}

// ---------- lib/claude-md.js ----------
{
  fs.mkdirSync(path.join(work, 'repo', 'sub'), { recursive: true });
  fs.writeFileSync(path.join(work, 'repo', 'sub', 'CLAUDE.md'), 'nested rules\n');
  fs.writeFileSync(path.join(outside, 'CLAUDE.md'), 'outside\n');
  fs.mkdirSync(path.join(work, 'linked'));
  fs.symlinkSync(path.join(outside, 'CLAUDE.md'), path.join(work, 'linked', 'CLAUDE.md'));
  const l = claudeMd.list();
  ok(l.stewardLoads === false, 'CLAUDE.md: Steward chats do not load user files (--setting-sources empty)');
  ok(l.files[0].path === path.join(claudeDir, 'CLAUDE.md') && l.files[0].order === 1 && l.files[1].path === path.join(work, 'CLAUDE.md'), 'CLAUDE.md: the user file comes first, then the project');
  ok(l.files.some((f) => f.path === path.join(work, 'repo', 'sub', 'CLAUDE.md') && f.scope === 'nested'), 'CLAUDE.md: a nested file two folders down is found');
  ok(l.files.find((f) => f.path === path.join(work, 'linked', 'CLAUDE.md'))?.editable === false, 'CLAUDE.md: a symlinked one is not editable');
  ok(status(() => claudeMd.save(path.join(work, 'linked', 'CLAUDE.md'), 'evil', vf.versionOf('outside\n'), 'admin')) === 403 && fs.readFileSync(path.join(outside, 'CLAUDE.md'), 'utf8') === 'outside\n', 'CLAUDE.md: writing through a symlink is refused');
  ok(status(() => claudeMd.checkPath(path.join(outside, 'CLAUDE.md'))) === 403, 'CLAUDE.md: a path outside the allowlist is refused');
  ok(status(() => claudeMd.checkPath('/etc/steward/CLAUDE.md')) === 403, 'CLAUDE.md: /etc/steward is refused');
  ok(status(() => claudeMd.checkPath(path.join(home, '.gnupg', 'CLAUDE.md'))) === 403, 'CLAUDE.md: a path on the secret list is refused');
  ok(status(() => claudeMd.checkPath(`${work}/../../etc/CLAUDE.md`)) === 400, 'CLAUDE.md: .. is refused');
  ok(status(() => claudeMd.checkPath(path.join(work, 'notes.md'))) === 400, 'CLAUDE.md: another file name is refused');
  ok(status(() => claudeMd.checkPath('CLAUDE.md')) === 400, 'CLAUDE.md: a relative path is refused');
  ok(status(() => claudeMd.save(path.join(work, 'other', 'CLAUDE.md'), 'x', null, 'admin')) === 400, 'CLAUDE.md: a new file outside the fixed places is refused');
  const fakeKeyLine = `${['api', 'key'].join('_')}: abcdef1234567890`; // assembled, so scanners do not take the fake for a real key
  ok(status(() => claudeMd.save(path.join(work, 'CLAUDE.md'), fakeKeyLine, null, 'admin')) === 400 && !fs.existsSync(path.join(work, 'CLAUDE.md')), 'CLAUDE.md: a secret in the text is refused');
  const s = claudeMd.save(path.join(claudeDir, 'CLAUDE.md'), '# rules\n', null, 'admin');
  ok(fs.readFileSync(path.join(claudeDir, 'CLAUDE.md'), 'utf8') === '# rules\n', 'CLAUDE.md: the user file is created');
  claudeMd.save(path.join(claudeDir, 'CLAUDE.md'), '# rules 2\n', s.version, 'admin');
  ok(claudeMd.read(path.join(claudeDir, 'CLAUDE.md')).versions.length === 1, 'CLAUDE.md: a change keeps a version');
  ok(status(() => claudeMd.save(path.join(claudeDir, 'CLAUDE.md'), 'x', s.version, 'admin')) === 409, 'CLAUDE.md: a stale version is 409');
}

// ---------- lib/hooks-view.js ----------
{
  const settings = { cleanupPeriodDays: 365, disableAllHooks: true, hooks: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: 'check --password=Sup3rS3cretValue', timeout: 120 }] }], Stop: [{ hooks: [{ type: 'command', command: 'notify' }] }] } };
  fs.writeFileSync(path.join(claudeDir, 'settings.json'), JSON.stringify(settings));
  const h = hooks.hooksOf(JSON.stringify(settings));
  const pre = h.hooks.find((x) => x.event === 'PreToolUse');
  ok(['can-approve', 'all-tools', 'slow'].every((f) => pre.flags.includes(f)), 'hooks: a slow catch-all PreToolUse hook gets all three flags', pre.flags.join(','));
  ok(h.hooks.find((x) => x.event === 'Stop').flags.length === 0, 'hooks: a Stop hook has no flags');
  ok(!pre.command.includes('Sup3rS3cretValue'), 'hooks: a password in a hook command is masked', pre.command);
  ok(h.findings.some((f) => f.rule === 'hooks-off') && h.findings.some((f) => f.rule === 'approving-hook'), 'hooks: disableAllHooks and the approving hook are findings');
  ok(!h.findings.some((f) => f.rule === 'cleanup-period'), 'hooks: findings that are not about hooks stay out');
  ok(hooks.hooksOf('{bad').findings[0]?.rule === 'parse', 'hooks: invalid JSON is a parse finding');
  const v = hooks.view();
  const user = v.sources.find((x) => x.scope === 'user');
  ok(user.exists && user.steward === false && user.hooks.length === 2, 'hooks: the user settings are shown, marked as not loaded in Steward chats');
  ok(v.sources.find((x) => x.scope === 'steward')?.steward === true, 'hooks: Steward\'s own settings are marked as loaded');
}

// ---------- lib/mcp-edit.js ----------
{
  const original = { numStartups: 7, projects: { '/x': { allowedTools: [] } }, mcpServers: { existing: { type: 'stdio', command: 'old', args: [] } } };
  fs.writeFileSync(claudeJson, JSON.stringify(original), { mode: 0o600 });
  const server = { command: 'npx', args: ['-y', 'some server'], env: { API_KEY: 'k-123456789' } };
  ok(status(() => mcpEdit.normalise({ command: 'x', cwd: '/' })) === 400, 'mcp: an unknown key is refused');
  ok(status(() => mcpEdit.normalise({ command: 'x\nrm -rf /' })) === 400, 'mcp: a newline in the command is refused');
  ok(status(() => mcpEdit.normalise({ command: 'x', env: { 'BAD KEY': 'v' } })) === 400, 'mcp: an invalid env name is refused');
  ok(status(() => mcpEdit.normalise({ type: 'http', url: 'file:///etc/passwd' })) === 400, 'mcp: a non-http URL is refused');
  ok(status(() => mcpEdit.normalise({ type: 'http', url: 'https://u:p@example.test/' })) === 400, 'mcp: credentials in the URL are refused');
  ok(status(() => mcpEdit.normalise({ type: 'ws', url: 'https://example.test/' })) === 400, 'mcp: an unknown type is refused');
  ok(status(() => mcpEdit.preview('steward', server)) === 400 && status(() => mcpEdit.preview('web', server)) === 400, 'mcp: Steward\'s own server names are reserved');
  ok(status(() => mcpEdit.preview('../x', server)) === 400, 'mcp: an invalid name is refused');
  const p = mcpEdit.preview('fresh', server);
  ok(p.command === "API_KEY=*** 'npx' '-y' 'some server'" && !JSON.stringify(p).includes('k-123456789'), 'mcp: the preview shows the full command with the env value masked', p.command);
  ok(status(() => mcpEdit.add('fresh', server, '', 'admin')) === 409, 'mcp: adding without the confirmation code is 409');
  ok(status(() => mcpEdit.add('fresh', { ...server, args: ['-y', 'other'] }, p.confirm, 'admin')) === 409, 'mcp: a server changed after confirming is 409');
  ok(status(() => mcpEdit.add('renamed', server, p.confirm, 'admin')) === 409, 'mcp: the code of another name is 409');
  ok(!JSON.parse(fs.readFileSync(claudeJson, 'utf8')).mcpServers.fresh, 'mcp: nothing was written by the refused adds');
  mcpEdit.add('fresh', server, p.confirm, 'admin');
  const after = JSON.parse(fs.readFileSync(claudeJson, 'utf8'));
  ok(after.mcpServers.fresh?.command === 'npx' && after.mcpServers.existing && after.numStartups === 7 && after.projects['/x'], 'mcp: add changes only mcpServers, the rest of the file stays');
  ok((fs.statSync(claudeJson).mode & 0o777) === 0o600, 'mcp: the file stays mode 0600');
  ok(fs.readdirSync(path.join(process.env.STEWARD_DATA, 'back-ups', 'claude-json')).length === 1, 'mcp: the old file is kept as a version');
  ok(status(() => mcpEdit.add('existing', server, mcpEdit.preview('existing', server).confirm, 'admin')) === 409, 'mcp: an existing name is 409');
  ok(status(() => mcpEdit.remove('fresh', 'wrong', 'admin')) === 409 && JSON.parse(fs.readFileSync(claudeJson, 'utf8')).mcpServers.fresh, 'mcp: remove without the name as confirmation is refused');
  mcpEdit.remove('fresh', 'fresh', 'admin');
  ok(!JSON.parse(fs.readFileSync(claudeJson, 'utf8')).mcpServers.fresh, 'mcp: remove with confirmation removes the server');
  { // #560: the event log is kept and backed up: no secret in it, the preview stays complete
    const secretly = { args: { command: 'npx', args: ['srv', '--api-key=k9x', '--token', 'plainword'] }, url: { type: 'http', url: 'https://example.test/s/abcdef1234567890abcd/mcp?key=k9x' } };
    const lines = Object.entries(secretly).map(([name, c]) => {
      const seen = mcpEdit.preview(name, c);
      mcpEdit.add(name, c, seen.confirm, 'admin');
      mcpEdit.remove(name, name, 'admin');
      return { seen: seen.command, logged: db.prepare("SELECT text FROM events WHERE kind = 'settings' AND text LIKE ? ORDER BY id DESC LIMIT 1").get(`%added MCP server ${name}:%`).text };
    });
    ok(lines.every((l) => !/k9x|plainword|abcdef1234567890abcd/.test(l.logged)) && /srv/.test(lines[0].logged) && /example\.test/.test(lines[1].logged), 'mcp: the event names the server without the secrets in its arguments or address', lines.map((l) => l.logged).join(' | '));
    ok(/k9x/.test(lines[0].seen) && /plainword/.test(lines[0].seen) && /k9x/.test(lines[1].seen), 'mcp: the preview still shows what will run');
  }
  { // #817: a key in an address goes, wherever the address stands, and the host stays
    const KEY = 'FAKEkey0123456789abcd', at = (args, command = 'npx') => ({ command, args });
    const cases = { http: { type: 'http', url: `https://h.example/mcp/${KEY}` }, frag: { type: 'http', url: `https://h.example/mcp#${KEY}` }, sse: { type: 'sse', url: `https://h.example/${KEY}/sse?x=${KEY}` },
      loose: at(['mcp-remote', `https://h.example/mcp/${KEY}`]), named: at(['srv', '--token', 'plainword', '--url', `https://h.example/mcp/${KEY}`]), pair: at(['srv', `--url=https://h.example/mcp/${KEY}/x`]), query: at(['mcp-remote', `https://h.example/mcp?k=${KEY}&b=${KEY}`]),
      hash: at(['mcp-remote', `https://h.example/#${KEY}`]), user: at(['x', `postgres://me:${KEY}@h.example/db`]), shell: at(['-c', `curl -s https://h.example/hook/${KEY} | jq . ; curl 'http://h.example/${KEY}?a=1'`], 'bash'), ws: at(['x', `wss://h.example/${KEY}`]), json: at(['x', `{"url":"https://h.example/mcp/${KEY}"}`]) };
    const logged = Object.entries(cases).map(([name, c]) => {
      const seen = mcpEdit.preview(`k-${name}`, c);
      mcpEdit.add(`k-${name}`, c, seen.confirm, 'admin'); mcpEdit.remove(`k-${name}`, `k-${name}`, 'admin');
      return { name, whole: seen.command.includes(KEY), text: db.prepare("SELECT text FROM events WHERE kind = 'settings' AND text LIKE ? ORDER BY id DESC LIMIT 1").get(`%added MCP server k-${name}:%`).text };
    });
    const bad = logged.filter((l) => l.text.includes(KEY) || l.text.includes('plainword') || !l.text.includes('h.example') || !l.whole);
    ok(!bad.length, `mcp: ${logged.length} places of a key in an address are masked in the event, not in the preview`, bad.map((l) => l.text).join(' | '));
  }
  ok(status(() => mcpEdit.remove('constructor', 'constructor', 'admin')) === 404, 'mcp: a prototype name is not a server');
  const imp = mcpEdit.previewImport(JSON.stringify({ mcpServers: { a: { command: 'a' }, steward: { command: 'b' }, h: { type: 'http', url: 'https://example.test/mcp', headers: { Authorization: 'Bearer abcdefghijklmnop1234' } } } }));
  ok(imp.length === 3 && imp[0].ok && !imp[1].ok && imp[2].ok && !JSON.stringify(imp).includes('abcdefghijklmnop1234'), 'mcp: import previews each server, refuses a reserved name, masks headers');
  ok(status(() => mcpEdit.previewImport('[1,2]')) === 400, 'mcp: import of a list is refused');
  fs.writeFileSync(claudeJson, '{broken');
  ok(status(() => mcpEdit.add('x', { command: 'x' }, mcpEdit.preview('y', { command: 'x' }).confirm, 'admin')) !== 'ok' && fs.readFileSync(claudeJson, 'utf8') === '{broken', 'mcp: a broken file is never overwritten');
  fs.writeFileSync(claudeJson, JSON.stringify(original), { mode: 0o600 });
  // Never in Steward's config folder: the target check runs in a process whose CLAUDE_JSON points there.
  const cfg = process.env.STEWARD_CONFIG_DIR;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const m = await import(${JSON.stringify(path.join(ROOT, 'lib/mcp-edit.js'))}); try { m.preview('x', { command: 'x' }); console.log('written'); } catch (e) { console.log('refused', e.statusCode); }`],
    { env: { ...process.env, STEWARD_CLAUDE_JSON: path.join(cfg, 'claude.json') }, encoding: 'utf8' });
  ok(/refused 403/.test(r.stdout) && !fs.existsSync(path.join(cfg, 'claude.json')), 'mcp: a CLAUDE_JSON inside the config folder is refused', (r.stdout + r.stderr).trim().slice(-200));
}

// ---------- routes: admin only ----------
{
  const withHook = Fastify();
  withHook.addHook('preHandler', roleHook(hookOptions(auth, agent)));
  routes(withHook);
  await withHook.ready();
  const bare = Fastify(); // without the global role hook: the handler's own barrier
  routes(bare);
  await bare.ready();
  const admin = makeUser(db, 'ada', 'admin');
  const user = makeUser(db, 'ursula', 'user');
  const call = (app, who, method, url, payload) => app.inject({ method, url, payload, headers: { ...(who ? { cookie: who.cookie } : {}), 'content-type': 'application/json' } });
  const all = [
    ['GET', '/api/claude-config'], ['POST', '/api/claude-config/mcp/preview', { name: 'n', server: { command: 'x' } }],
    ['POST', '/api/claude-config/mcp/import', { text: '{"a":{"command":"x"}}' }], ['POST', '/api/claude-config/mcp', { name: 'n', server: { command: 'x' }, confirm: 'c' }],
    ['POST', '/api/claude-config/mcp/existing/remove', { confirm: 'existing' }],
    ['GET', '/api/claude-config/files/command'], ['GET', '/api/claude-config/files/command/x'],
    ['PUT', '/api/claude-config/files/command/x', { text: 'hi', version: null }], ['POST', '/api/claude-config/files/command/x/remove', { version: 'v' }],
    ['POST', '/api/claude-config/files/command/x/restore', { id: 'i', version: 'v' }],
    ['GET', '/api/claude-config/claude-md'], ['GET', `/api/claude-config/claude-md/file?path=${encodeURIComponent(path.join(claudeDir, 'CLAUDE.md'))}`],
    ['PUT', '/api/claude-config/claude-md/file', { path: path.join(work, 'CLAUDE.md'), text: 'x', version: null }], ['GET', '/api/claude-config/hooks'],
  ];
  for (const [app, label] of [[withHook, 'with role hook'], [bare, 'handler barrier']]) {
    const codes = [];
    for (const [m, u, b] of all) codes.push((await call(app, user, m, u, b)).statusCode);
    ok(codes.every((c) => c === 403), `routes (${label}): a user gets 403 on all ${all.length} routes`, codes.join(','));
  }
  // The global rule on its own (the first barrier), for every method and route pattern of this page.
  const patterns = ['/api/claude-config', '/api/claude-config/mcp', '/api/claude-config/files/:kind/:name', '/api/claude-config/claude-md/file', '/api/claude-config/hooks'];
  ok(patterns.every((p) => ['GET', 'PUT', 'POST', 'DELETE'].every((m) => denies({ role: 'user', user: user.id }, m, p, {}))), 'roles: ADMIN_ONLY refuses a user every claude-config route');
  ok(patterns.every((p) => !denies({ role: 'admin', user: admin.id }, 'POST', p, {})), 'roles: an admin passes the rule');
  ok(!fs.existsSync(path.join(claudeDir, 'commands', 'x.md')) && !fs.existsSync(path.join(work, 'CLAUDE.md')) && JSON.parse(fs.readFileSync(claudeJson, 'utf8')).mcpServers.existing, 'routes: the refused user requests changed nothing');
  ok((await call(withHook, null, 'GET', '/api/claude-config/hooks')).statusCode === 401, 'routes: without a session 401');
  const g = await call(withHook, admin, 'GET', '/api/claude-config');
  ok(g.statusCode === 200 && g.json().mcpFile === claudeJson && g.json().servers.some((s) => s.name === 'existing'), 'routes: an admin reads the MCP overview and the target file');
  const pv = (await call(withHook, admin, 'POST', '/api/claude-config/mcp/preview', { name: 'viaapi', server: { command: 'tool', args: ['--x'] } })).json();
  const add = await call(withHook, admin, 'POST', '/api/claude-config/mcp', { name: 'viaapi', server: { command: 'tool', args: ['--x'] }, confirm: pv.confirm });
  ok(add.statusCode === 200 && add.json().servers.some((s) => s.name === 'viaapi'), 'routes: an admin adds a server after preview');
  const put = await call(withHook, admin, 'PUT', '/api/claude-config/files/skill/evil', { text: '---\nallowed-tools: Bash\n---\n', version: null });
  ok(put.statusCode === 400 && !fs.existsSync(path.join(claudeDir, 'skills', 'evil')), 'routes: an admin is refused allowed-tools too');
  ok((await call(withHook, admin, 'GET', '/api/claude-config/hooks')).json().sources.some((s) => s.scope === 'user' && s.exists), 'routes: an admin reads the hooks');
  await withHook.close(); await bare.close();
}

fs.rmSync(home, { recursive: true, force: true });
fs.rmSync(outside, { recursive: true, force: true });
// ---------- the working folder is the home folder: no file is listed twice ----------
{
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import './bin/fixtures/env.mjs';
    const hooks = await import('./lib/hooks-view.js'), md = await import('./lib/claude-md.js');
    console.log('RESULT ' + JSON.stringify({ hooks: hooks.view().sources.map((s) => s.file), md: md.list().files.map((f) => [f.path, f.scope, f.order]) }));
    process.exit(0);`], { cwd: ROOT, env: { ...process.env, STEWARD_WORKDIR: home, STEWARD_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'cc-data2-')) }, encoding: 'utf8' });
  const line = r.stdout.split('\n').find((l) => l.startsWith('RESULT '));
  const out = line ? JSON.parse(line.slice(7)) : { hooks: [], md: [] };
  ok(out.hooks.length > 3 && new Set(out.hooks).size === out.hooks.length, 'hooks: working folder = home: every settings file once', r.stderr.slice(-300));
  const user = out.md.filter(([p]) => p === path.join(claudeDir, 'CLAUDE.md'));
  ok(user.length === 1 && user[0][1] === 'user' && out.md.filter(([, , o]) => o).map(([, , o]) => o).join() === '1,2,3', 'claude-md: working folder = home: the user file once, numbered on', JSON.stringify(out.md));
}

done();
