// Proof script for lib/util.js: tolerant JSON reading, atomic writes (mode, symlink, no temp left), JSON lines,
// the stdio MCP loop and the column migration. Usage: node bin/test-util.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import Database from 'better-sqlite3';
const { parseOr, readJsonOr, writeAtomic, onJsonLines, serveMcpStdio, hasColumn, addColumn } = await import('../lib/util.js');
let good = 0, bad = 0;
const ok = (c, name) => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}`); };

// parseOr / readJsonOr
ok(parseOr('{"a":1}', {}).a === 1, 'parseOr: valid JSON');
ok(parseOr('{broken', 'fb') === 'fb' && parseOr('', 'fb') === 'fb' && parseOr(null, 'fb') === 'fb' && parseOr(undefined, 'fb') === 'fb', 'parseOr: broken, empty, null, undefined → fallback');
ok(parseOr('null', 7) === 7 && parseOr('0', 7) === 0, 'parseOr: JSON null → fallback, 0 stays 0');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'steward-util-'));
fs.writeFileSync(path.join(dir, 'x.json'), '{"b":2}');
ok(readJsonOr(path.join(dir, 'x.json'), null).b === 2 && readJsonOr(path.join(dir, 'missing.json'), 'm') === 'm', 'readJsonOr: file, missing file');

// writeAtomic
const f = path.join(dir, 'plan.md');
writeAtomic(f, 'one');
ok(fs.readFileSync(f, 'utf8') === 'one' && (fs.statSync(f).mode & 0o777) === 0o600, 'writeAtomic: new file gets 0600');
fs.chmodSync(f, 0o640);
const old = process.umask(0o077);
writeAtomic(f, 'two');
process.umask(old);
ok(fs.readFileSync(f, 'utf8') === 'two' && (fs.statSync(f).mode & 0o777) === 0o640, 'writeAtomic: keeps the mode of the existing file, umask does not narrow it');
writeAtomic(f, Buffer.from('three'), { mode: 0o644 });
ok(fs.readFileSync(f, 'utf8') === 'three' && (fs.statSync(f).mode & 0o777) === 0o644, 'writeAtomic: Buffer and explicit mode');
const outside = path.join(dir, 'outside.txt');
fs.writeFileSync(outside, 'keep');
const link = path.join(dir, 'link.txt');
fs.symlinkSync(outside, link);
writeAtomic(link, 'new');
ok(fs.readFileSync(outside, 'utf8') === 'keep' && !fs.lstatSync(link).isSymbolicLink() && fs.readFileSync(link, 'utf8') === 'new', 'writeAtomic: a symlink at the target is replaced, its target untouched');
let threw = false;
try { writeAtomic(path.join(dir, 'no-such-dir', 'x'), 'y'); } catch { threw = true; }
ok(threw, 'writeAtomic: missing folder throws');
ok(fs.readdirSync(dir).every((n) => !n.endsWith('.tmp')), 'writeAtomic: no temp files left behind');

// onJsonLines: split chunks, empty lines, bad lines
const s = new PassThrough();
const got = [], badLines = [];
onJsonLines(s, (m) => got.push(m), (l) => badLines.push(l));
s.write('{"a":1}\n\n{"b"'); s.write(':2}\nnot json\n{"c":3}');
await new Promise((r) => setImmediate(r));
ok(got.length === 2 && got[1].b === 2 && badLines.length === 1 && badLines[0] === 'not json', 'onJsonLines: chunks joined, empty skipped, bad line reported, partial line waits');
s.write('\n'); await new Promise((r) => setImmediate(r));
ok(got.length === 3 && got[2].c === 3, 'onJsonLines: the rest of a partial line completes it');

// onJsonLines with a line limit: the rest of an over-long line is never parsed
{
  const { EventEmitter } = await import('node:events');
  const fake = () => Object.assign(new EventEmitter(), { destroyedWith: undefined, destroy(...a) { this.destroyedWith = a; } });
  const run = (chunks, options, handleBad) => {
    const st = fake(), seen = [];
    onJsonLines(st, (m) => seen.push(m), handleBad, options);
    for (const c of chunks) st.emit('data', c);
    return { st, seen };
  };
  const a = run(['{"a":"' + 'x'.repeat(30), '"}\n{"evil":1}\n'], { maxLine: 20 });
  ok(a.seen.length === 0 && a.st.destroyedWith?.length === 0, 'onJsonLines maxLine: an over-long unfinished line destroys the stream (no Error) and its rest is never parsed');
  const b = run(['{"a":"' + 'x'.repeat(30) + '"}\n{"evil":1}\n'], { maxLine: 20 });
  ok(b.seen.length === 0 && b.st.destroyedWith?.length === 0, 'onJsonLines maxLine: an over-long finished line is refused with the lines behind it');
  const c = run(['{"ok":1}\n{"a":"' + 'x'.repeat(30) + '"}\n{"later":1}\n'], { maxLine: 20 });
  ok(c.seen.length === 1 && c.seen[0].ok === 1 && c.st.destroyedWith, 'onJsonLines maxLine: lines before the long one are handled, nothing after it');
  let overflowed = 0;
  const d = run(['x'.repeat(30), '\n{"evil":1}\n'], { maxLine: 20, onOverflow: () => { overflowed++; } });
  ok(overflowed === 1 && d.seen.length === 0 && d.st.destroyedWith === undefined, 'onJsonLines maxLine: onOverflow is called once, instead of destroy, and later chunks are ignored');
  const e = run(['{"a":"' + 'y'.repeat(1024 * 1024) + '"}\n'], { maxLine: 16 * 1024 * 1024 });
  ok(e.seen.length === 1 && e.seen[0].a.length === 1024 * 1024, 'onJsonLines maxLine: a 1 MB line under the limit comes through');
  const f = run(['{"a":"' + 'y'.repeat(1024 * 1024) + '"}\n'], undefined);
  ok(f.seen.length === 1 && !f.st.destroyedWith, 'onJsonLines without options: unchanged, no limit');
  const real = new PassThrough();
  serveMcpStdio({ name: 'lim', tools: [], input: real, output: { write: () => {} }, call: () => {}, maxLine: 50 });
  real.write('{"jsonrpc":"2.0","id":1,"method":"x","p":"' + 'z'.repeat(100));
  await new Promise((r) => setImmediate(r));
  ok(real.destroyed, 'serveMcpStdio: an over-long line closes the input without an unhandled error');
}

// serveMcpStdio
const input = new PassThrough(), out = [];
const calls = [];
serveMcpStdio({ name: 'demo', tools: [{ name: 't' }], input, output: { write: (t) => out.push(JSON.parse(t)) }, call: (m, send) => { calls.push(m.params.name); send({ jsonrpc: '2.0', id: m.id, result: { done: true } }); } });
input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 'x' } })}\n`);
input.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })}\n`);
input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 't' } })}\n${JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'ping' })}\n`);
await new Promise((r) => setImmediate(r));
ok(out[0]?.id === 1 && out[0].result.serverInfo.name === 'demo' && out[0].result.protocolVersion === 'x', 'serveMcpStdio: initialize with name and protocol version');
ok(out.length === 4 && out[1].id === 2 && out[1].result.tools[0].name === 't', 'serveMcpStdio: notification gets no answer, tools/list lists the tools');
ok(calls[0] === 't' && out[2].result.done && out[3].id === 4 && Object.keys(out[3].result).length === 0, 'serveMcpStdio: tools/call to the handler, other requests an empty result');

// hasColumn / addColumn
const db = new Database(':memory:');
db.exec('CREATE TABLE t (a INTEGER)');
ok(addColumn(db, 't', "b TEXT NOT NULL DEFAULT ''") === true && hasColumn(db, 't', 'b'), 'addColumn: adds a missing column');
ok(addColumn(db, 't', 'b TEXT') === false, 'addColumn: existing column → no change, no error');
threw = false;
try { addColumn(db, 'nope', 'c TEXT'); } catch { threw = true; }
ok(threw, 'addColumn: other errors (missing table) still throw');

fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n${good} OK, ${bad} FAIL`);
process.exit(bad ? 1 : 0);
