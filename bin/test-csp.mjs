#!/usr/bin/env node
// Content-Security-Policy: one function (lib/csp.js) feeds the server and the browser-test fixture; only the terminal
// page may have inline styles, scripts are 'self' only. Also: the fixture and the server share the vendor list.
import './fixtures/env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cspFor } from '../lib/csp.js';
import { VENDOR } from '../lib/vendor.js';
import { staticResponse } from './fixtures/browser.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let good = 0, bad = 0;
const ok = (c, name) => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}`); };

ok(/script-src 'self';/.test(cspFor('/')) && !/script-src[^;]*unsafe/.test(cspFor('/terminal')), 'scripts are never inline');
ok(/style-src 'self';/.test(cspFor('/')) && /style-src 'self' 'unsafe-inline';/.test(cspFor('/terminal')), 'only /terminal gets inline styles');
ok(cspFor('/terminal').replace(" 'unsafe-inline'", '') === cspFor('/'), 'the policies differ in nothing else');
ok(/frame-ancestors 'self'; base-uri 'none'; form-action 'self'$/.test(cspFor('/')), 'framing, base and forms stay locked');
const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
ok(/cspFor\(req\.url\.split\('\?'\)\[0\]\)/.test(server) && !/default-src 'self'/.test(server), 'server.js builds the header with cspFor (query removed)');
ok(/import \{ VENDOR \} from '\.\/lib\/vendor\.js'/.test(server) && !/const VENDOR = \{/.test(server), 'server.js uses the shared vendor list');
const reply = (p, o) => /** @type {any} */ (staticResponse(p, o));
ok(reply('/')?.headers?.['Content-Security-Policy'] === cspFor('/'), 'the fixture sends the header with a page');
ok(!reply('/', { csp: false }).headers, 'the fixture can leave it out');
ok(reply('/static/vendor/xterm.mjs')?.status === 200 && reply('/static/vendor/xterm.css')?.contentType === 'text/css', 'the fixture serves the xterm vendor files');
ok(Object.keys(VENDOR).every((k) => fs.existsSync(path.join(ROOT, 'node_modules', VENDOR[k]))), 'every vendor file exists');

console.log(`${good} ok, ${bad} failed`);
process.exit(bad ? 1 : 0);
