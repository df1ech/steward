// #692: the overview of the MCP servers shows names only. No value of an argument, address or header that is or can be a
// secret, and for role user nothing but the name and whether the server is on. Usage: node bin/test-mcp-overview.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { tempData, counter, makeUser, chatApp } from './fixtures/harness.mjs';

const { ok, done } = counter();
const file = path.join(tempData('mcp-overview'), 'claude.json');
process.env.STEWARD_CLAUDE_JSON = file;
const { app, db } = await chatApp();
const mcp = await import('../lib/mcp.js');
const servers = (mcpServers) => fs.writeFileSync(file, JSON.stringify({ mcpServers }));
const shown = (c) => { servers({ s: c }); return mcp.overview()[0].where; };
const line = (text) => { const [command, ...args] = text.split(' '); return { command, args }; };

// Every made-up secret starts with FAKE, so one check covers all rows.
for (const [text, want] of [
  ['npx srv --token FAKEsecret12345', 'npx srv ***'],
  ['npx srv --token=FAKEsecret12345', 'npx srv'],
  ['npx srv --pat FAKEabc', 'npx srv ***'],
  ['npx srv -k FAKEabc extra', 'npx srv *** extra'],
  ['npx srv FAKEsecret12345', 'npx srv ***'],
  ['npx mcp-remote https://h.example/mcp/FAKEkey0123456789abcd', 'npx mcp-remote h.example'],
  ['npx mcp-remote https://h.example/sse?key=FAKEkey0123', 'npx mcp-remote h.example'],
  ['npx mcp-remote https://FAKEuser:FAKEpw@h.example:8443/sse', 'npx mcp-remote h.example:8443'],
  ['npx mcp-remote https://h.example/sse --header Authorization:FAKEheader', 'npx mcp-remote h.example ***'],
  ['x postgres://u:FAKEpw123@dbhost', 'x dbhost'],
  ['x postgres://u:FAKEpw123@dbhost/base', 'x dbhost'],
  ['x DSN=postgres://u:FAKEpw@dbhost/FAKEpath', 'x dbhost'],
  ['x API_KEY=FAKEabc', 'x ***'],
  ['docker run -i --rm -e API_KEY=FAKEabc -e URL=https://h/FAKEpath image', 'docker run *** *** image'],
  ['sshpass -p FAKEpw ssh host', 'sshpass *** ssh host'],
  ['/opt/tools/srv /etc/app/config.json', 'srv config.json'],
  // names that have to stay readable
  ['npx -y @scope/server-postgres', 'npx server-postgres'],
  ['npx --yes @scope/server@1.2.3', 'npx server@1.2.3'],
  ['python3 -m mcp_server_fetch', 'python3 mcp_server_fetch'],
  ['node /srv/mcp/proxmox-server-2024.mjs', 'node proxmox-server-2024.mjs'],
  ['uvx mcp-server-sqlite3-v2', 'uvx mcp-server-sqlite3-v2'],
]) {
  const got = shown(line(text));
  ok(got === want && !got.includes('FAKE'), text, got);
}
for (const [name, c, want] of [
  ['a script as an argument', { command: 'sh', args: ['-c', 'TOKEN=FAKEabc exec srv'] }, 'sh ***'],
  ['a header with a space', { command: 'npx', args: ['mcp-remote', 'https://h.example/sse', '--header', 'Authorization: Bearer FAKEabc'] }, 'npx mcp-remote h.example ***'],
  ['a script without a flag', { command: 'srv', args: ['login FAKEabc'] }, 'srv ***'],
  ['env values', { command: 'srv', args: [], env: { TOKEN: 'FAKEabc' } }, 'srv'],
  ['an http server', { type: 'http', url: 'https://u:FAKEpw@h.example/mcp/FAKEkey?k=FAKE', headers: { 'X-Key': 'FAKEabc' } }, 'h.example'],
  ['an address that does not parse', { type: 'http', url: 'FAKE not a url' }, '?'],
  ['numbers as arguments', { command: 'srv', args: [8080] }, 'srv 8080'],
]) {
  const got = shown(c);
  ok(got === want && !JSON.stringify(mcp.overview()).includes('FAKE'), name, JSON.stringify(mcp.overview()));
}

// What each role gets from the route.
const admin = makeUser(db, 'boss', 'admin'), user = makeUser(db, 'pleb', 'user');
servers({ alpha: { command: 'npx', args: ['srv', 'private-name'] }, beta: { type: 'http', url: 'https://internal.example/mcp' } });
mcp.setOn('beta', false, 'test');
mcp.statusOffConversation([{ name: 'alpha', status: 'failed' }]);
const get = async (who) => (await app.inject({ method: 'GET', url: '/api/mcp', headers: who ? { cookie: who.cookie } : {} }));
ok(JSON.stringify((await get(user)).json()) === '[{"name":"alpha","on":true},{"name":"beta","on":false}]', 'role user: the name and on, nothing else', (await get(user)).body);
const full = (await get(admin)).json();
ok(full[0].where === 'npx srv private-name' && full[0].kind === 'stdio' && full[0].conversation?.status === 'failed' && full[1].where === 'internal.example', 'control: an admin sees where they run and their state', JSON.stringify(full));
ok((await get(null)).statusCode === 401, 'without a login: 401');
done();
