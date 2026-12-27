// The one logger for diagnostics: pino-compatible JSON lines on stdout, like Fastify's own logger, so the journal has one format.
// Texts are masked (lib/mask.js), also in error messages: those repeat the command, address or header that failed.
// event() in lib/db.js stays the persistent, user-visible audit trail; an error the user must see goes to both.
import { mask } from './mask.js';

const LEVELS = { debug: 20, info: 30, warn: 40, error: 50 };
const SECRET_KEY = /token|secret|password|passwd|authorization|cookie|credential/i;
const MAX_VALUE_CHARS = 500;

let threshold = LEVELS.info;
let write = (line) => process.stdout.write(`${line}\n`);

export function setLogLevel(level) {
  if (!Object.hasOwn(LEVELS, level)) throw new Error(`Unknown log level '${level}'.`);
  threshold = LEVELS[level];
}

// Tests only: capture the lines instead of writing them to stdout; null restores stdout.
export function setLogSink(fn) {
  write = fn || ((line) => process.stdout.write(`${line}\n`));
}

function plainError(err, withStack) {
  const out = { message: mask(err.message) };
  if (err.code) out.code = err.code;
  if (err.cause) out.cause = mask(err.cause instanceof Error ? err.cause.message : String(err.cause));
  if (withStack && err.stack) out.stack = mask(err.stack);
  return out;
}

function plainValue(key, value) {
  if (SECRET_KEY.test(key)) return '***'; // nosemgrep: regex_dos — literal words on a key name
  if (value instanceof Error) return plainError(value, threshold <= LEVELS.debug);
  if (value !== null && typeof value === 'object') return JSON.parse(JSON.stringify(value, (k, v) => (k && SECRET_KEY.test(k) ? '***' : typeof v === 'string' ? mask(v) : v instanceof Error ? plainError(v, false) : v))); // nosemgrep: regex_dos — literal words on a key name
  if (typeof value !== 'string') return value;
  const text = mask(value);
  return text.length > MAX_VALUE_CHARS ? `${text.slice(0, MAX_VALUE_CHARS)}…` : text;
}

function emitLine(level, scope, msg, fields) {
  const line = { level: LEVELS[level], time: Date.now(), scope, msg: mask(msg) };
  for (const [key, value] of Object.entries(fields || {})) line[key] = plainValue(key, value);
  write(JSON.stringify(line));
}

export function logger(scope) {
  const at = (level) => (msg, fields) => { if (LEVELS[level] >= threshold) emitLine(level, scope, msg, fields); };
  return { debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error') };
}
