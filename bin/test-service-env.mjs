// What systemd gives the server is not handed to the CLI and the commands it runs (lib/service-env.js, #302), and
// Steward's own helpers under the CLI still find the config folder.
// Usage: node bin/test-service-env.mjs   (a fake CLI that prints its environment)
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { tempData, counter } from './fixtures/harness.mjs';

const tmp = tempData('service-env');
process.env.STEWARD_CLAUDE_JSON = path.join(tmp, 'claude.json');
const { ok, done } = counter();
const SERVICE = { CREDENTIALS_DIRECTORY: '/run/credentials/steward.service', RUNTIME_DIRECTORY: '/run/steward', INVOCATION_ID: 'abc', JOURNAL_STREAM: '8:1' };
const { childEnv, once } = await import('../lib/cli.js');
const permission = await import('../lib/permission.js');

const env = childEnv({ ...SERVICE, STEWARD_CONFIG_DIR: '/etc/steward', PATH: '/usr/bin', TMUX_TMPDIR: '/var/lib/steward' }, { STEWARD_CONVERSATION: 'c1' });
ok(Object.keys(SERVICE).every((k) => !(k in env)) && !('STEWARD_CONFIG_DIR' in env), 'the service variables are left out', Object.keys(env).join(' '));
ok(env.PATH === '/usr/bin' && env.TMUX_TMPDIR === '/var/lib/steward' && env.STEWARD_CONVERSATION === 'c1', 'the rest and the variables of the turn stay');

// A real process: a fake CLI that answers with the names in its environment.
const fake = path.join(tmp, 'claude');
fs.writeFileSync(fake, `#!${process.execPath}
process.stdin.once('data', () => {
  console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's' }));
  console.log(JSON.stringify({ type: 'result', subtype: 'success', result: Object.keys(process.env).join(' ') }));
});
process.stdin.on('end', () => process.exit(0));
`, { mode: 0o755 });
Object.assign(process.env, SERVICE);
let names = '';
for await (const m of once('x', { bin: fake, cwd: tmp })) if (m.type === 'result') names = m.result;
for (const k of Object.keys(SERVICE)) delete process.env[k];
ok(names.includes('HOME') && !/CREDENTIALS_DIRECTORY|RUNTIME_DIRECTORY|INVOCATION_ID|JOURNAL_STREAM|STEWARD_CONFIG_DIR/.test(names), 'a CLI process does not get them', names);

// The helpers: the config folder goes along in the files Steward writes.
const DIR = process.env.STEWARD_CONFIG_DIR;
const mcpEnv = (o) => Object.values(JSON.parse(fs.readFileSync(o, 'utf8')).mcpServers)[0].env;
ok(mcpEnv(permission.cliOptions('c1').mcpConfig).STEWARD_CONFIG_DIR === DIR, 'the permission tool gets the config folder');
ok(mcpEnv(permission.cliOptions('c1', { deny: true }).mcpConfig).STEWARD_CONFIG_DIR === DIR, 'also the one that always refuses');
ok(mcpEnv(permission.webMcpConfig('c1')).STEWARD_CONFIG_DIR === DIR, 'and the web tools');
const hook = JSON.parse(fs.readFileSync(permission.localSettings(), 'utf8')).hooks.PreToolUse[0].hooks[0].command;
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'STEWARD_CONFIG_DIR'));
const answer = JSON.parse(execFileSync('/bin/sh', ['-c', hook], { encoding: 'utf8', env: clean, input: JSON.stringify({ tool_name: 'Read', tool_input: { file_path: '/etc/shadow' }, cwd: tmp }) })).hookSpecificOutput;
ok(hook.includes(`STEWARD_CONFIG_DIR='${DIR}'`) && answer.permissionDecision === 'deny', 'the path hook runs with it and refuses', answer.permissionDecisionReason);

// The connection test of an MCP server on the status page starts that server too.
const mcpServer = path.join(tmp, 'server.mjs');
const seen = path.join(tmp, 'seen');
fs.writeFileSync(mcpServer, `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(seen)}, Object.keys(process.env).join(' ')); process.exit(0);`);
fs.writeFileSync(process.env.STEWARD_CLAUDE_JSON, JSON.stringify({ mcpServers: { probe: { type: 'stdio', command: process.execPath, args: [mcpServer] } } }));
Object.assign(process.env, SERVICE);
await (await import('../lib/mcp.js')).test('probe').catch(() => {});
ok(!/CREDENTIALS_DIRECTORY|RUNTIME_DIRECTORY|INVOCATION_ID|JOURNAL_STREAM/.test(fs.readFileSync(seen, 'utf8')), 'an MCP server under test does not get them');
done();
