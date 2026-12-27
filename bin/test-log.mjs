// Proof script for lib/log.js: level filter, JSON shape, masking, error formatting, sink. Usage: node bin/test-log.mjs
import './fixtures/env.mjs';
import { tempData } from './fixtures/harness.mjs';

tempData('log');
const { logger, setLogLevel, setLogSink } = await import('../lib/log.js');
let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); };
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
// A secret in the text itself, not only under a telling name (#822): message, cause, stack, string, nested, long value.
const TOK = 'aB3dE5fG7hJ9'.repeat(3), PW = 'FAKEpw123';
lines.length = 0; setLogLevel('debug');
const failed = new Error(`GET https://u:${PW}@h.example/ failed: Authorization: Bearer ${TOK}`, { cause: new Error(`token=${TOK}`) });
log.error(`cannot reach https://u:${PW}@h.example/`, { err: failed, url: `https://u:${PW}@h.example/x`, header: `Bearer ${TOK}`, list: [`password: ${PW}`, { deep: `https://u:${PW}@h/` }], inner: { err: failed }, long: `${'x'.repeat(490)} token=${TOK}`, tokens: 12 });
log.warn('cause as text', { err: Object.assign(new Error('x'), { cause: `password=${PW}` }) });
ok(!JSON.stringify(lines).includes(PW) && !JSON.stringify(lines).includes(TOK.slice(0, 8)) && lines[0].err.stack.includes('test-log.mjs'), 'a secret inside a text is masked everywhere', JSON.stringify(lines).slice(0, 300));
ok(lines[0].msg === 'cannot reach https://u:***@h.example/' && lines[0].url === 'https://u:***@h.example/x' && lines[0].inner.err.message.includes('failed') && lines[0].tokens === '***', 'and the rest of the line stays readable', JSON.stringify(lines[0].inner));
let threw = false; try { setLogLevel('loud'); } catch { threw = true; }
ok(threw, 'unknown level is refused');
setLogSink(null);
// The same text in the event history, which goes into every backup.
const { db, event } = await import('../lib/db.js');
event('error', `Backup: ssh failed: ${failed.message}`, { code: 5 });
const kept = db.prepare('SELECT text, details FROM events ORDER BY id DESC LIMIT 1').get();
ok(kept.text === 'Backup: ssh failed: GET https://u:***@h.example/ failed: Authorization: Bearer ***' && kept.details === '{"code":5}', 'an event keeps the error text without the secret', kept.text);
console.log(`${good} OK, ${bad} FAIL`);
process.exit(bad ? 1 : 0);
