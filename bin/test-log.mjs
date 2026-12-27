// Proof script for lib/log.js: level filter, JSON shape, masking, error formatting, sink. Usage: node bin/test-log.mjs
import './fixtures/env.mjs';
const { logger, setLogLevel, setLogSink } = await import('../lib/log.js');
let good = 0, bad = 0;
const ok = (c, name) => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}`); };
const lines = [];
setLogSink((l) => lines.push(JSON.parse(l)));
const log = logger('test');

setLogLevel('warn');
log.debug('d'); log.info('i'); log.warn('w', { target: 'pve' }); log.error('e');
ok(lines.length === 2 && lines[0].level === 40 && lines[1].level === 50, 'level filter: warn and error only');
ok(lines[0].scope === 'test' && lines[0].msg === 'w' && lines[0].target === 'pve' && typeof lines[0].time === 'number', 'shape: level, time, scope, msg, flat fields');

lines.length = 0; setLogLevel('debug');
log.info('x', { token: 'abc', Authorization: 'Bearer q', nested: { password: 'p', keep: 1 }, ok: 'yes' });
ok(lines[0].token === '***' && lines[0].Authorization === '***' && lines[0].nested.password === '***' && lines[0].nested.keep === 1 && lines[0].ok === 'yes', 'secret-like keys are masked, also nested');

lines.length = 0;
log.warn('f', { err: Object.assign(new Error('boom', { cause: new Error('inner') }), { code: 'ETIMEDOUT' }), long: 'x'.repeat(900) });
ok(lines[0].err.message === 'boom' && lines[0].err.code === 'ETIMEDOUT' && lines[0].err.cause === 'inner' && lines[0].err.stack, 'err: message, code, cause (stack at debug)');
ok(lines[0].long.length === 501, 'long values are cut at 500 characters');

lines.length = 0; setLogLevel('info');
log.warn('g', { err: new Error('plain') });
ok(lines[0].err.stack === undefined, 'no stack above debug');
let threw = false; try { setLogLevel('loud'); } catch { threw = true; }
ok(threw, 'unknown level is refused');
setLogSink(null);
console.log(`${good} OK, ${bad} FAIL`);
process.exit(bad ? 1 : 0);
