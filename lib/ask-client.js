// The client side of `steward-ask` (bin/steward-ask.mjs, #120): asks Steward a question over the API-key hooks
// (lib/api-hooks.js), waits for the answer and prints it, optionally as JSON checked against a JSON schema. Plain
// built-in Node (fetch); no Steward modules, so it also runs on a machine that only has this file and the CLI.
// The level is Strict or Reading free only; the key decides what is allowed, this client cannot raise anything.

export const LEVELS = ['read', 'ask'];
export const EXIT = { ok: 0, usage: 64, failed: 1, invalid: 3, timeout: 4 };
const POLL_MS = 3000;
const REQUEST_MIN_MS = 1000, POLL_REQUEST_MS = 30_000; // one request: never longer than what is left of --timeout

export const USAGE = `Usage: steward-ask [--url URL] [--key-file FILE] [--level read|ask] [--model M] [--effort E]
                   [--schema FILE.json] [--timeout SECONDS] -p "question"
  Standard input, when it is not a terminal, is appended to the question.
  Environment: STEWARD_URL, STEWARD_API_KEY (or --key-file); NODE_EXTRA_CA_CERTS for a home CA.
  Exit: 0 answer, 1 error, 3 answer does not match the schema, 4 timeout, 64 usage.`;

// Flag → option name; every flag takes a value.
const FLAGS = { '-p': 'prompt', '--prompt': 'prompt', '--url': 'url', '--key-file': 'keyFile', '--level': 'level', '--model': 'model', '--effort': 'effort', '--schema': 'schema', '--timeout': 'timeoutS' };

// The key goes along with every request, so without TLS only to this machine itself.
const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/;
const keepsKeySafe = (url) => { const { protocol, hostname } = new URL(url); return protocol === 'https:' || LOOPBACK.test(hostname); };

/** @param {string[]} argv @param {Record<string, string | undefined>} [env] */
export function parseArgs(argv, env = {}) {
  /** @type {Record<string, any>} */
  const o = { url: env.STEWARD_URL || '', key: env.STEWARD_API_KEY || '', keyFile: '', level: 'read', model: '', effort: '', schema: '', timeoutS: 900, prompt: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') return { ...o, help: true };
    if (!Object.hasOwn(FLAGS, a)) throw new Error(`unknown argument ${a}`);
    if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
    o[FLAGS[a]] = argv[++i];
  }
  o.timeoutS = Number(o.timeoutS);
  if (!LEVELS.includes(o.level)) throw new Error('--level must be read or ask');
  if (!(o.timeoutS > 0)) throw new Error('--timeout must be a positive number');
  if (!URL.canParse(o.url) || !/^https?:$/.test(new URL(o.url).protocol)) throw new Error('set STEWARD_URL or --url (https://…)');
  if (!keepsKeySafe(o.url)) throw new Error('an http:// address sends the key readable over the network: use https:// (http:// only works for this machine itself)');
  return o;
}

// The question for Claude: the prompt, the piped input and, with a schema, the instruction to answer in JSON only.
export function buildPrompt(prompt, stdinText = '', schema = null) {
  let p = String(prompt || '').trim();
  const extra = String(stdinText || '').trim();
  if (extra) p += `${p ? '\n\n' : ''}${extra}`;
  if (schema) p += `\n\nAnswer with ONLY one JSON value that matches this JSON schema: no other text, no code fence.\n${JSON.stringify(schema)}`;
  return p;
}

// The JSON value in an answer: the whole text, or the content of one code fence. → { value } or { error }.
export function extractJson(text) {
  const s = String(text || '').trim();
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n```$/.exec(s);
  try { return { value: JSON.parse(fenced ? fenced[1] : s) }; } catch (e) { return { error: `not JSON: ${e.message}` }; }
}

const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);
const typeOk = (want, v) => (want === 'number' ? typeof v === 'number' : want === typeOf(v)); // an integer is also a number
const equalJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// Lower and upper bound of a length; `what` names the unit in the message.
function bounds(schema, n, where, [minKey, maxKey], [less, more]) {
  const out = [];
  if (schema[minKey] != null && n < schema[minKey]) out.push(`${where}: ${less} ${schema[minKey]}`);
  if (schema[maxKey] != null && n > schema[maxKey]) out.push(`${where}: ${more} ${schema[maxKey]}`);
  return out;
}
function objectProblems(schema, value, at, where) {
  const out = (schema.required || []).filter((k) => !Object.hasOwn(value, k)).map((k) => `${where}: missing ${k}`);
  const props = schema.properties || {};
  for (const [k, v] of Object.entries(value)) {
    if (Object.hasOwn(props, k)) out.push(...validate(props[k], v, `${at}/${k}`));
    else if (schema.additionalProperties === false) out.push(`${where}: unexpected ${k}`);
  }
  return out;
}
function arrayProblems(schema, value, at, where) {
  const out = bounds(schema, value.length, where, ['minItems', 'maxItems'], ['fewer items than', 'more items than']);
  if (schema.items) for (let i = 0; i < value.length; i++) out.push(...validate(schema.items, value[i], `${at}/${i}`));
  return out;
}
// A small JSON-schema check (type, enum, const, required, properties, additionalProperties: false, items, min/max
// length and items). Enough for a CLI contract; unsupported keywords are ignored. → list of problems ('' = root).
export function validate(schema, value, at = '') {
  if (!schema || typeof schema !== 'object') return [];
  const where = at || '(root)';
  const types = schema.type ? [schema.type].flat() : null;
  if (types && !types.some((w) => typeOk(w, value))) return [`${where}: expected ${types.join('|')}, got ${typeOf(value)}`];
  const out = [];
  if (Array.isArray(schema.enum) && !schema.enum.some((x) => equalJson(x, value))) out.push(`${where}: not one of ${JSON.stringify(schema.enum)}`);
  if ('const' in schema && !equalJson(schema.const, value)) out.push(`${where}: must be ${JSON.stringify(schema.const)}`);
  if (typeof value === 'string') out.push(...bounds(schema, value.length, where, ['minLength', 'maxLength'], ['shorter than', 'longer than']));
  if (typeOf(value) === 'object') out.push(...objectProblems(schema, value, at, where));
  if (Array.isArray(value)) out.push(...arrayProblems(schema, value, at, where));
  return out;
}

// The outcome of a finished chat: the plain answer, or the JSON checked against the schema.
function result(s, schema, conversation) {
  // An answer that broke off is no answer: it goes to stderr, never to stdout as if it were complete.
  if (s.status === 'error') return { code: EXIT.failed, err: `the chat ended with an error (chat ${conversation})${s.answer ? `; the answer so far:\n${s.answer}` : ''}` };
  if (!s.answer) return { code: EXIT.failed, err: `the chat stopped without an answer (chat ${conversation})` };
  if (!schema) return { code: EXIT.ok, out: s.answer };
  const j = extractJson(s.answer);
  if (j.error) return { code: EXIT.invalid, out: s.answer, err: j.error };
  const problems = validate(schema, j.value);
  const out = JSON.stringify(j.value, null, 2);
  return problems.length ? { code: EXIT.invalid, out, err: `answer does not match the schema: ${problems.slice(0, 10).join('; ')}` } : { code: EXIT.ok, out };
}

// ms: how long this request may take, the answer included; a server that accepts the connection and says nothing ends there.
async function call(fetchFn, o, method, path, { body = null, ms }) {
  const r = await fetchFn(new URL(path, o.url), {
    method, headers: { authorization: `Bearer ${o.key}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(Math.max(REQUEST_MIN_MS, ms)),
  });
  let j = {};
  try { j = await r.json(); } catch (e) { if (!(e instanceof SyntaxError)) throw e; /* no JSON body */ }
  if (!r.ok) throw Object.assign(new Error(j.error || `HTTP ${r.status}`), { status: r.status });
  return j;
}

// Why a poll that failed ends the run, or null to ask again: Steward restarting or a network gap leaves the chat running,
// a refusal (4xx) is final.
function pollEnd(e, late, o, conversation) {
  if (e.status && e.status < 500 && e.status !== 429) return { code: EXIT.failed, err: e.message };
  return late ? { code: EXIT.timeout, err: `no answer within ${o.timeoutS} s; last error: ${e.message} (chat ${conversation} keeps running in Steward)` } : null;
}
// Polls the chat until it has finished or the time is up.
async function follow({ fetchFn, o, sleep, now, log, pollMs, until }, conversation, schema) {
  let told = false;
  for (;;) {
    await sleep(pollMs);
    let s;
    try { s = await call(fetchFn, o, 'GET', `/api/hooks/chats/${encodeURIComponent(conversation)}`, { ms: Math.min(POLL_REQUEST_MS, until - now()) }); } catch (e) {
      const end = pollEnd(e, now() >= until, o, conversation);
      if (end) return end;
      continue;
    }
    if (s.waiting && !told) { log(`waiting for a permission in Steward (chat ${conversation})`); told = true; }
    if (s.done) return result(s, schema, conversation);
    if (now() >= until) return { code: EXIT.timeout, err: `no answer within ${o.timeoutS} s (chat ${conversation} keeps running in Steward)` };
  }
}

// The whole run. → { code, out, err }; deps: fetch, sleep, now, log (progress on stderr).
export async function ask(o, { prompt, schema = null }, deps = {}) {
  const fetchFn = deps.fetch || globalThis.fetch;
  const sleep = deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const now = deps.now || Date.now;
  const log = deps.log || (() => {});
  if (!o.key) return { code: EXIT.usage, err: 'no API key: set STEWARD_API_KEY or --key-file' };
  if (!prompt) return { code: EXIT.usage, err: 'empty question: give -p or pipe text in' };
  const until = now() + o.timeoutS * 1000;
  let chat;
  try { chat = await call(fetchFn, o, 'POST', '/api/hooks/ask', { ms: until - now(), body: { prompt, level: o.level, ...(o.model ? { model: o.model } : {}), ...(o.effort ? { effort: o.effort } : {}) } }); } catch (e) {
    return e.name === 'TimeoutError' ? { code: EXIT.timeout, err: `Steward did not answer within ${o.timeoutS} s; the chat may have been started` } : { code: EXIT.failed, err: e.message };
  }
  return follow({ fetchFn, o, sleep, now, log, pollMs: deps.pollMs ?? POLL_MS, until }, chat.conversation, schema);
}
