// Generic notification channels next to Web Push (#87): ntfy, Telegram, Gotify and a signed JSON webhook.
// Configured in steward.toml under [notify.channels.<id>]; every channel is off until enabled = true. The secret
// (ntfy/Gotify token, Telegram bot token, webhook signing key) comes only from a credential file (`credential` = its
// name, see config.readCredential), never from the config itself, and never ends up in a log, an error text or the
// message. A message carries only the kind, a fixed text, the machine name and a link, never prompt, answer or command
// text: these services are often run by third parties. The chat title only with include_title = true.
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { config, readCredential, credentialState } from './config.js';
import { siteOrigin } from './site-origin.js';
import { channelProblem } from './config-rules.js';
import { event } from './db.js';

export const KINDS = ['permission', 'plan', 'error', 'done'];
const TELEGRAM_API = 'https://api.telegram.org';
const TIMEOUT_MS = 15_000;
export const RETRY_MS = [10_000, 60_000]; // after the first try; 3 tries in total
const LABEL = {
  permission: 'Permission needed', plan: 'Plan ready for approval', error: 'Error in a chat', done: 'Chat done', test: 'Test notification',
};

// ---------- address policy ----------
// Link-local (incl. the cloud metadata address 169.254.169.254), unspecified and multicast addresses are refused, also
// after DNS resolution. Loopback and private networks are allowed: a self-hosted ntfy or Gotify on the LAN is the
// normal case. Redirects are never followed (a 3xx counts as failure).
// The eight 16-bit groups of an IPv6 address (net.isIPv6 said it is one), a dotted tail included.
function groups(a) {
  const tail = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(a);
  if (tail) a = `${a.slice(0, tail.index)}${((+tail[1] << 8) | +tail[2]).toString(16)}:${((+tail[3] << 8) | +tail[4]).toString(16)}`;
  const [head, rest] = a.split('%')[0].split('::');
  const left = head ? head.split(':') : [], right = rest ? rest.split(':') : [];
  const fill = rest === undefined ? [] : Array(8 - left.length - right.length).fill('0');
  return [...left, ...fill, ...right].map((x) => parseInt(x, 16));
}
// The IPv4 address an IPv6 address stands for (compatible ::a.b.c.d, translated ::ffff:0:, NAT64 64:ff9b::, 6to4 2002:),
// or null. ::1 and :: are addresses of their own.
function embeddedIPv4(a) {
  const g = groups(a);
  const zero = (from, to) => g.slice(from, to).every((x) => x === 0);
  const dotted = (hi, lo) => [hi >> 8, hi & 255, lo >> 8, lo & 255].join('.');
  if (g[0] === 0x2002) return dotted(g[1], g[2]);
  if (g[0] === 0x64 && g[1] === 0xff9b && zero(2, 6)) return dotted(g[6], g[7]);
  if (zero(0, 4) && ((g[4] === 0 && g[5] === 0xffff) || (g[4] === 0xffff && g[5] === 0) || (zero(4, 6) && g[6] > 0))) return dotted(g[6], g[7]);
  return null;
}
function blockedIp(ip) {
  const a = ip;
  if (net.isIPv4(a)) {
    const [x, y] = a.split('.').map(Number);
    return x === 0 || (x === 169 && y === 254) || x >= 224;
  }
  if (net.isIPv6(a)) {
    const h = a.toLowerCase();
    const inner = embeddedIPv4(h);
    if (inner) return blockedIp(inner);
    return h === '::' || /^fe[89ab]/.test(h) || h.startsWith('ff') || h === 'fd00:ec2::254' || h.startsWith('64:ff9b:1:');
  }
  return true;
}
/** @param {string} url @param {{ lookup?: (host: string, o: object) => Promise<Array<{ address: string }>>, allowInsecure?: boolean }} [o] */
export async function checkAddress(url, o = {}) {
  return (await checkedTarget(url, o)).u;
}
// The URL and the first address that passed the check: the request connects to exactly that address (#246), so a
// second DNS answer (rebinding) between the check and the connection cannot point it elsewhere.
/** @param {string} url @param {{ lookup?: (host: string, o: object) => Promise<Array<{ address: string }>>, allowInsecure?: boolean }} [o] */
async function checkedTarget(url, { lookup = /** @type {any} */ (dns.lookup), allowInsecure = false } = {}) {
  let u;
  try { u = new URL(url); } catch { throw new Error('invalid URL'); }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && allowInsecure)) throw new Error('only https:// (or http:// with allow_insecure = true)');
  if (u.username || u.password) throw new Error('no user or password in the URL: use the credential');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  // A name that does not resolve may resolve a moment later: that failure is retried (#568), a refused address is not.
  const addresses = net.isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => { throw Object.assign(new Error('host name does not resolve'), { transient: true }); });
  if (!addresses.length || addresses.some((x) => blockedIp(x.address))) throw new Error('address not allowed (link-local, metadata, multicast or unspecified)');
  return { u, address: addresses[0].address };
}

// A lookup for http(s).request that always answers the checked address (as lib/web-mcp.mjs does).
const pinnedLookup = (address) => {
  const family = net.isIP(address) || 4;
  return (_host, o, cb) => (o?.all ? cb(null, [{ address, family }]) : cb(null, address, family));
};

// The default transport: node:http(s) with the pinned lookup (global fetch has no lookup option). TLS still checks the
// certificate against the host name of the URL. Never follows a redirect; the body of the answer is discarded.
/** @param {string} url @param {{ method?: string, headers?: Record<string, string>, body?: string, lookup?: any, signal?: AbortSignal }} init @returns {Promise<{ status: number }>} */
function pinnedFetch(url, init) {
  const u = new URL(url);
  const client = u.protocol === 'https:' ? https : http;
  const body = init.body ?? null;
  const headers = { ...(init.headers || {}), ...(body != null ? { 'Content-Length': String(Buffer.byteLength(body)) } : {}) };
  return new Promise((resolve, reject) => {
    const req = client.request(u, { method: init.method || 'GET', headers, lookup: init.lookup, signal: init.signal, agent: false }, (res) => {
      res.resume();
      resolve({ status: res.statusCode || 0 });
    });
    req.on('error', (/** @type {NodeJS.ErrnoException} */ e) => reject(Object.assign(new Error('request failed'), { cause: { code: e.code || e.name } })));
    req.end(body ?? undefined);
  });
}

// ---------- building the request per preset ----------
function messageOf(kind, { title, conversation, machine }, ch) {
  const head = `Steward: ${LABEL[kind] || kind}`;
  const parts = [machine ? `[${machine}]` : '', ch.include_title && title ? String(title).slice(0, 120) : ''].filter(Boolean);
  const origin = siteOrigin();
  const link = origin && conversation ? `${origin}/#g=${encodeURIComponent(conversation)}` : '';
  return { head, body: parts.join(' ') || head, link };
}
const whsecKey = (s) => (s.startsWith('whsec_') ? Buffer.from(s.slice(6), 'base64') : Buffer.from(s, 'utf8'));
// Standard Webhooks: signature over "<id>.<timestamp>.<body>", header "v1,<base64 HMAC-SHA256>".
export function signWebhook(secret, id, timestamp, body) {
  return `v1,${crypto.createHmac('sha256', whsecKey(secret)).update(`${id}.${timestamp}.${body}`).digest('base64')}`;
}

// → { url, init } for fetch. secret may be null (ntfy without a token).
/** @param {any} ch @param {string} kind @param {any} info @param {string | null} secret @param {number} [now] @returns {{ url: string, init: { method: string, headers: Record<string, string>, body: string } }} */
export function buildRequest(ch, kind, info, secret, now = Date.now()) {
  const m = messageOf(kind, info, ch);
  const json = { 'Content-Type': 'application/json' };
  if (ch.preset === 'ntfy') {
    const headers = { Title: m.head, Priority: info.urgent ? 'high' : 'default', Tags: kind };
    if (m.link) headers.Click = m.link;
    if (secret) headers.Authorization = `Bearer ${secret}`;
    return { url: ch.url, init: { method: 'POST', headers, body: m.body } };
  }
  if (ch.preset === 'telegram') {
    const text = [m.head, m.body !== m.head ? m.body : '', m.link].filter(Boolean).join('\n');
    return { url: `${ch.url || TELEGRAM_API}/bot${secret}/sendMessage`, init: { method: 'POST', headers: json, body: JSON.stringify({ chat_id: ch.chat_id, text, disable_web_page_preview: true }) } };
  }
  if (ch.preset === 'gotify') {
    return { url: `${ch.url}/message`, init: { method: 'POST', headers: { ...json, 'X-Gotify-Key': secret }, body: JSON.stringify({ title: m.head, message: [m.body, m.link].filter(Boolean).join('\n'), priority: info.urgent ? 8 : 4 }) } };
  }
  // json-webhook: a fixed, small body; the receiver checks the signature (Standard Webhooks headers).
  const id = `msg_${crypto.randomUUID()}`;
  const ts = Math.floor(now / 1000);
  const body = JSON.stringify({ type: `steward.${kind}`, timestamp: new Date(now).toISOString(), data: { kind, machine: info.machine || null, conversation: info.conversation || null, link: m.link || null, ...(ch.include_title && info.title ? { title: String(info.title).slice(0, 120) } : {}) } });
  return { url: ch.url, init: { method: 'POST', headers: { ...json, 'webhook-id': id, 'webhook-timestamp': String(ts), 'webhook-signature': signWebhook(secret, id, ts, body) }, body } };
}

// ---------- state per channel (for Settings) ----------
const states = new Map(); // id -> { lastOk, lastError, lastErrorAt }
const stateOf = (id) => { if (!states.has(id)) states.set(id, { lastOk: null, lastError: null, lastErrorAt: null }); return states.get(id); };

export const channelsFromConfig = () => Object.entries(config.notify?.channels || {});

/** @param {Array<[string, any]>} [channels] */
export function overview(channels = channelsFromConfig()) {
  return channels.map(([id, ch]) => {
    const st = stateOf(id);
    return { id, preset: ch.preset || null, enabled: ch.enabled === true, kinds: ch.kinds || [], problem: channelProblem(ch, credentialState), lastOk: st.lastOk, lastError: st.lastError, lastErrorAt: st.lastErrorAt };
  });
}

// A short, safe reason for a failure: never the URL (the Telegram token is in its path), headers or a response body.
const reasonOf = (e) => (e?.status ? `HTTP ${e.status}` : String(e?.safe || e?.cause?.code || e?.name || 'failed').slice(0, 80));
const retryable = (e) => !e?.status || e.status === 429 || e.status >= 500;

/** @param {any} ch @param {{ url: string, init: object }} request @param {{ fetchImpl: any, lookup: any }} o */
async function sendOnce(ch, request, { fetchImpl, lookup }) {
  let target;
  try { target = await checkedTarget(request.url, { lookup, allowInsecure: ch.allow_insecure === true }); } catch (e) { throw Object.assign(new Error('address refused'), { safe: e.transient ? e.message : `address refused: ${e.message}`, final: !e.transient }); }
  const r = await fetchImpl(request.url, { ...request.init, redirect: 'manual', lookup: pinnedLookup(target.address), signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (r.status >= 300) throw Object.assign(new Error('HTTP'), { status: r.status, final: r.status < 500 && r.status !== 429 });
}

// One channel, with retries. → { ok, reason? }.
/**
 * @typedef {{ fetchImpl?: (url: string, init: any) => Promise<{ status: number }>, lookup?: any, wait?: (ms: number) => Promise<unknown>, retries?: number[] }} SendOptions
 * @param {string} id @param {any} ch @param {string} kind @param {any} info @param {SendOptions} [o]
 */
export async function sendChannel(id, ch, kind, info, { fetchImpl = pinnedFetch, lookup = /** @type {any} */ (dns.lookup), wait = defaultWait, retries = RETRY_MS } = {}) {
  const st = stateOf(id);
  const why = channelProblem(ch, credentialState);
  if (why) { st.lastError = why; st.lastErrorAt = Date.now(); return { ok: false, reason: why }; }
  const secret = ch.credential ? readCredential(ch.credential) : null;
  const request = buildRequest(ch, kind, info, secret);
  for (let i = 0; ; i++) {
    try {
      await sendOnce(ch, request, { fetchImpl, lookup });
      st.lastOk = Date.now();
      return { ok: true };
    } catch (e) {
      const reason = reasonOf(e);
      if (e.final || !retryable(e) || i >= retries.length) {
        st.lastError = reason; st.lastErrorAt = Date.now();
        event('error', `Notification channel ${id} (${ch.preset}): not sent: ${reason}`);
        return { ok: false, reason };
      }
      await wait(retries[i]);
    }
  }
}
function defaultWait(ms) { return new Promise((resolve) => { const t = setTimeout(resolve, ms); t.unref?.(); }); }

// All enabled channels that want this kind. Never throws, never waits for the retries of a slow channel to block
// the push (the caller does not await the retries: they run in the background).
/** @param {string} kind @param {any} info @param {SendOptions & { channels?: Array<[string, any]>, awaitAll?: boolean }} [o] */
export async function dispatch(kind, info, { channels = channelsFromConfig(), ...opts } = {}) {
  const chosen = channels.filter(([, ch]) => ch.enabled === true && (ch.kinds || KINDS).includes(kind));
  const runs = chosen.map(([id, ch]) => sendChannel(id, ch, kind, info, opts).catch(() => ({ ok: false })));
  return opts.awaitAll ? Promise.all(runs) : runs.length;
}

// Settings: test one channel (sends a test message) or a dry run (shows what would be sent, secrets masked).
/** @param {string} id @param {SendOptions & { dry?: boolean, channels?: Array<[string, any]> }} [o] @returns {Promise<any>} */
export async function test(id, { dry = false, channels = channelsFromConfig(), ...opts } = {}) {
  const found = channels.find(([x]) => x === id);
  if (!found) throw new Error('Unknown notification channel.');
  const [, ch] = found;
  const info = { title: 'Test', conversation: null, machine: null, urgent: false };
  if (!dry) return sendChannel(id, ch, 'test', info, { ...opts, retries: [] });
  const why = channelProblem(ch, credentialState);
  const request = buildRequest(ch, 'test', info, '***');
  let host = '';
  try { host = new URL(request.url).host; } catch { /* no url */ }
  const headers = Object.fromEntries(Object.entries(request.init.headers).map(([k, v]) => [k, /authorization|key|signature/i.test(k) ? '***' : v]));
  return { ok: !why, reason: why, dry: { method: request.init.method, host, headers, body: request.init.body } };
}

// Tests only.
export function resetChannelState() { states.clear(); }
