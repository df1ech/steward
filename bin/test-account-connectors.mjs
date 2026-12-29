#!/usr/bin/env node
// [account_connectors]: off = strict as before; on = only the named addresses plus Steward's own servers.
// Usage: node bin/test-account-connectors.mjs   (throwaway folder, no network)
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { tempData, counter } from './fixtures/harness.mjs';

const tmp = tempData('account-connectors');
process.env.STEWARD_PERMISSION = path.join(tmp, 'run', 'perm.sock');
const { ok, done } = counter();
const { config } = await import('../lib/config.js');
const { cliOptions, connectorSettings } = await import('../lib/permission.js');
const { cliArgs, keyOf } = await import('../lib/cli.js');
const read = (o) => JSON.parse(fs.readFileSync(o.settings, 'utf8'));
const DRIVE = 'https://drivemcp.googleapis.com/*';
const urls = config.account_connectors.server_urls;
urls.length = 0;
const off = cliOptions('1');
ok(off.settings.startsWith(tmp), 'files stay in the throwaway folder');
ok(cliArgs(off).includes('--strict-mcp-config') && !read(off).allowedMcpServers, 'empty list: strict, no allow list');
urls.push(DRIVE);
const on = cliOptions('1');
ok(!cliArgs(on).includes('--strict-mcp-config') && read(on).allowedMcpServers[0].serverUrl === DRIVE, 'address set: the allow list replaces strict');
ok(read(on).permissions.ask[0] === '*' && read(on).hooks.PreToolUse.length === 1, 'every action still asks');
ok(keyOf(on) !== keyOf(off), 'a change restarts the process');
ok(cliArgs(cliOptions('1', { local: true })).includes('--strict-mcp-config'), 'the local model stays strict');
const list = connectorSettings([DRIVE], { proxmox: { command: 'node' }, remote: { type: 'http', url: 'https://mcp.example/x' } }).allowedMcpServers;
ok(JSON.stringify(list) === JSON.stringify([{ serverUrl: DRIVE }, { serverName: 'steward' }, { serverName: 'proxmox' }, { serverUrl: 'https://mcp.example/x' }]), 'own servers stay allowed');
done();
