#!/usr/bin/env node
// #189: a too-old node must give a clear message (exit 2) instead of a segfault in better-sqlite3 (139).
import './fixtures/env.mjs';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { nodeProblem, minMajor } from './fixtures/node-guard.mjs';

const results = [];
const ok = (cond, name, extra = '') => { results.push(cond); console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}${cond ? '' : ` — ${extra}`}`); };

ok(minMajor('>=24') === 24 && minMajor(undefined) === 0, 'minMajor reads the major from the range');
ok(nodeProblem('v20.19.2', '>=24')?.includes('segfaults') === true, 'node 20 is rejected with an explanation');
ok(nodeProblem('v24.21.0', '>=24') === null && nodeProblem('v25.0.0', '>=24') === null, 'node 24 and newer pass');
ok(nodeProblem('v20.0.0', undefined) === null, 'no engines range: nothing to enforce');
const engines = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).engines?.node;
ok(nodeProblem(process.version, engines) === null, 'the running node satisfies engines (env.mjs would have exited otherwise)', process.version);
// env.mjs really stops a run: a fake old version via a preloaded process.version override
const r = spawnSync(process.execPath, ['--import', 'data:text/javascript,Object.defineProperty(process,"version",{value:"v20.1.0"})', new URL('./fixtures/env.mjs', import.meta.url).pathname], { encoding: 'utf8' });
ok(r.status === 2 && /too old/.test(r.stderr), 'env.mjs exits 2 with a message on an old node', `${r.status} ${r.stderr.slice(0, 120)}`);

const bad = results.filter((r) => !r).length;
console.log(`\n${results.length - bad} ok, ${bad} failed`);
process.exit(bad ? 1 : 0);
