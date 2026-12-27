// Small helpers that several modules need in exactly the same form: tolerant JSON reading and atomic file writes.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isUtf8 } from 'node:buffer';
import { httpError } from './http-error.js';
import { StringDecoder } from 'node:string_decoder';

// Does this process exist? (EPERM = yes, of another user.)
export function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code !== 'ESRCH'; }
}

// Text as a literal part of a regular expression.
export const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// JSON text → value; empty, null or unreadable text → fallback (stored JSON columns may be empty or damaged).
export function parseOr(text, fallback) {
  if (text === null || text === undefined || text === '') return fallback;
  try { return JSON.parse(text) ?? fallback; } catch { return fallback; }
}

// A JSON file → value; missing or unreadable file → fallback.
export function readJsonOr(file, fallback) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return fallback; }
  return parseOr(text, fallback);
}

// The text of a file that is going to be written back. Bytes that are not UTF-8 would come back as U+FFFD, also in the
// copy that is kept of them, so such a file is refused instead (#811).
export function utf8Of(raw) {
  if (!isUtf8(raw)) throw httpError('This file is not valid UTF-8; change it in the terminal.', 415);
  return raw.toString('utf8');
}

// Replaces a file as a whole: temp file in the same folder (O_EXCL, never through a symlink), fsync, rename.
// Readers see the old or the new content, never a torn one, and a symlink at the target name is replaced, not followed.
// mode: the given one, else that of the existing file, else 0600; set explicitly so the umask cannot narrow it.
// check: runs after the slow part (fsync), right before the rename; when it throws, the file stays as it was.
/** @param {string} file @param {string | Buffer} data @param {{ mode?: number, check?: () => void }} [options] */
export function writeAtomic(file, data, { mode, check = () => {} } = {}) {
  if (mode === undefined) { try { mode = fs.statSync(file).mode & 0o777; } catch { mode = 0o600; } }
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}-${crypto.randomBytes(6).toString('hex')}.tmp`);
  const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, mode);
  try {
    fs.fchmodSync(fd, mode);
    fs.writeFileSync(fd, data); // on a descriptor this writes everything, unlike a single writeSync
    fs.fsyncSync(fd);
  } catch (e) { fs.closeSync(fd); fs.rmSync(tmp, { force: true }); throw e; }
  fs.closeSync(fd);
  try { check(); fs.renameSync(tmp, file); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
}

// The longest JSON line (in characters) the permission socket and the MCP stdio loops accept. The full tool input
// travels over them, also a Write with a large file: the largest tool input in about 76,000 calls in the transcripts is
// 65 kB, so 16 MB leaves a wide margin and still stops a runaway or hostile sender.
export const LINE_MAX = 16 * 1024 * 1024;

// Splits text chunks into lines on \n only. node:readline also splits on U+2028 and U+2029, which are ordinary characters
// inside a JSON string: a line holding one would be torn in two and the message lost.
export function lineSplitter() {
  let parts = [];
  const join = () => { const line = parts.join(''); parts = []; return line.endsWith('\r') ? line.slice(0, -1) : line; };
  return {
    *push(chunk) {
      let from = 0;
      for (let i = chunk.indexOf('\n'); i >= 0; i = chunk.indexOf('\n', from)) {
        parts.push(chunk.slice(from, i));
        from = i + 1;
        yield join();
      }
      if (from < chunk.length) parts.push(chunk.slice(from));
    },
    *end() { if (parts.length) yield join(); }, // a last line without a newline
  };
}

// Newline-delimited JSON on a stream (MCP stdio, the permission socket): handle(message) per complete line; empty lines
// are skipped, a line that is not JSON goes to bad(line) (default: ignored). A partial last line waits for its rest.
// message can be any JSON value, also null or a number. When handle throws, the line goes to bad(line, error) and the next
// one is read: one odd line from another process must not stop the server (#666).
// maxLine (default: no limit): a line longer than that, finished or not, ends the whole stream, because the rest of it
// would otherwise be parsed as a new message: onOverflow() when given (the caller closes what it needs), else the
// stream is destroyed (without an Error, which would crash a stream like process.stdin that has no 'error' listener).
// After that nothing more is parsed.
/** @param {string} _line @param {Error} [error] */
const reportThrown = (_line, error) => { if (error) process.stderr.write(`a JSON line could not be handled: ${error.stack || error.message}\n`); };
// A value that is made when it is first asked for and kept until the event loop goes on: one decision looks once, the next
// one looks again.
/** @template T @param {() => T} make @returns {() => T} */
export function perTurn(make) {
  /** @type {{ value: T } | null} */
  let made = null;
  return () => {
    if (!made) {
      made = { value: make() };
      setImmediate(() => { made = null; }).unref();
    }
    return made.value;
  };
}
export const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
/**
 * @param {import('node:events').EventEmitter & { destroy(): void }} stream @param {(message: any) => void} handle @param {(line: string, error?: Error) => void} [bad]
 * @param {{ maxLine?: number, onOverflow?: (() => void) | null }} [limits]
 */
export function onJsonLines(stream, handle, bad = reportThrown, { maxLine = Infinity, onOverflow = null } = {}) {
  let buf = '', aborted = false;
  // A chunk boundary can fall inside a multi-byte character; decoding each chunk on its own would damage it.
  const utf8 = new StringDecoder('utf8');
  const overflow = () => { aborted = true; buf = ''; if (onOverflow) onOverflow(); else stream.destroy(); };
  const take = (line) => {
    let m;
    try { m = JSON.parse(line); } catch { bad(line); return; }
    try { handle(m); } catch (e) { bad(line, e instanceof Error ? e : new Error(String(e))); }
  };
  stream.on('data', (d) => {
    if (aborted) return;
    buf += typeof d === 'string' ? d : utf8.write(d);
    for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
      if (i > maxLine) return overflow();
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      if (line.trim()) take(line);
    }
    if (buf.length > maxLine) overflow();
  });
}

// A stdio MCP server: initialize and tools/list are answered here, tools/call goes to call(message, send), any other
// request gets an empty result and notifications get nothing. Returns send() for answers the caller sends later.
/**
 * @typedef {{ jsonrpc?: string, id?: number | string, method?: string, params?: { name?: string, arguments?: object } & Record<string, unknown> }} McpMessage
 * @typedef {object} McpStdioServer
 * @property {string} name
 * @property {object[]} tools
 * @property {(message: McpMessage, send: (m: object) => void) => void} call
 * @property {import('node:events').EventEmitter & { destroy(): void }} [input]
 * @property {{ write(text: string): unknown }} [output]
 * @property {number} [maxLine]
 * @property {(() => void) | null} [onOverflow]
 */
/** @param {McpStdioServer} server */
export function serveMcpStdio({ name, tools, call, input = process.stdin, output = process.stdout, maxLine = LINE_MAX, onOverflow = null }) {
  const send = (m) => output.write(JSON.stringify(m) + '\n');
  onJsonLines(input, (m) => {
    if (!isObject(m)) return; // no JSON-RPC message
    if (m.method === 'initialize') send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params?.protocolVersion || '2024-11-05', capabilities: { tools: {} }, serverInfo: { name, version: '1' } } });
    else if (m.method === 'tools/list') send({ jsonrpc: '2.0', id: m.id, result: { tools } });
    else if (m.method === 'tools/call') call(m, send);
    else if (m.id !== undefined) send({ jsonrpc: '2.0', id: m.id, result: {} });
  }, undefined, { maxLine, onOverflow });
  return send;
}

export const hasTable = (db, name) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
// SQLite column migration: adds the column when the table does not have it yet (PRAGMA, so other errors still throw).
export const hasColumn = (db, table, name) => db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === name);
export function addColumn(db, table, definition) {
  const name = definition.trim().split(/\s+/)[0];
  if (hasColumn(db, table, name)) return false;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${definition}`);
  return true;
}
