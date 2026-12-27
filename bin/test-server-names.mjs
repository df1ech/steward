// Small server-side name tables that must match the values the code really uses: the network name of the container
// itself, the "already running" text of the local model and the limit status after a /usage answer.
// Usage: node bin/test-server-names.mjs   (fixture config, fake ssh on PATH, injected fetcher; no network)
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let failed = 0;
const ok = (c, name, extra = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${c ? '' : ` — ${extra}`}`); if (!c) failed++; };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'steward-names-'));
// A fake ssh that answers slowly and fails, so a start of the local model stays busy for a moment.
const bin = path.join(tmp, 'bin');
fs.mkdirSync(bin);
fs.writeFileSync(path.join(bin, 'ssh'), '#!/bin/sh\ncat >/dev/null\nsleep 1\nexit 255\n', { mode: 0o755 });
process.env.PATH = `${bin}:${process.env.PATH}`;
// A placeholder login so the /usage fetch reaches the injected fetcher (the value is no real token).
const cred = path.join(tmp, 'credentials.json');
fs.writeFileSync(cred, JSON.stringify({ claudeAiOauth: { accessToken: 'placeholder' } }), { mode: 0o600 });
process.env.STEWARD_CREDENTIALS = cred;

// The network of a login from the container itself has a name (origin() says 'local').
const { origin, NETWORKNAME } = await import('../lib/network.js');
ok(origin('127.0.0.1') === 'local' && NETWORKNAME[origin('127.0.0.1')] === 'the container itself', 'a login from the container itself has a network name', String(NETWORKNAME[origin('127.0.0.1')]));
ok(NETWORKNAME[origin('192.0.2.5')] === 'test LAN', 'the LAN keeps its name');

// A second action while the local model is busy names the action that is running.
const local = await import('../lib/local.js');
const starting = local.start({ model: 'test-7b' });
const second = await local.stop();
ok(second.ok === false && second.notification === 'A start is already running.', 'a stop during a start names the start', second.notification);
await starting;
const switching = local.toggle({ model: 'test-coder' });
const third = await local.start();
ok(third.notification === 'A switch is already running.', 'a start during a switch names the switch', third.notification);
await switching;

// Limits from /usage alone (no stream event yet) count as allowed, so /status does not show an error.
const limit = await import('../lib/limit.js');
const reset = new Date(Date.now() + 3600e3).toISOString();
const fetcher = async () => ({ ok: true, status: 200, json: async () => ({ five_hour: { utilization: 12, resets_at: reset }, seven_day: { utilization: 30, resets_at: reset } }) });
let stored = /** @type {{ status?: string, unifiedWindows?: Record<string, { utilization?: number }> } | null} */ (null);
await limit.tap({ fetcher, current: () => ({}), set: (l) => { stored = l; } });
ok(stored?.status === 'allowed' && stored?.unifiedWindows?.five_hour?.utilization === 0.12, 'a /usage answer without an earlier status is allowed', JSON.stringify(stored));
// A status that a stream event already set wins (an hour later, so tap() fetches again).
stored = null;
await limit.tap({ now: Date.now() + 3600e3, fetcher, current: () => ({ status: 'rejected' }), set: (l) => { stored = l; } });
ok(stored?.status === 'rejected', 'a status from the stream events is kept', JSON.stringify(stored));

fs.rmSync(tmp, { recursive: true, force: true });
console.log(failed ? `${failed} FAIL` : 'all OK');
process.exit(failed ? 1 : 0);
