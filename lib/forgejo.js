// Forgejo client for the issue buttons: create an issue, make sure its labels exist, attach a screenshot.
// The token is a systemd credential scoped to write:issue; it is read per call, only ever sent in the
// Authorization header, and never part of an error message, a log line or an answer to the browser.
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import crypto from 'node:crypto';
import { config, readCredential } from './config.js';

const TIMEOUT_MS = 15000;
const MAX_ANSWER = 4 * 1024 * 1024;
const LABEL_COLOR = { bug: 'd73a4a', feature: '0e8a16', onderzoek: '5319e7' };

export const enabled = () => config.forgejo.active && Boolean(readCredential(config.forgejo.token_credential));

let cachedCa = null;
function trusted() {
  const file = config.forgejo.ca_file;
  if (!file) return undefined;
  cachedCa ??= [...tls.rootCertificates, fs.readFileSync(file, 'utf8')];
  return cachedCa;
}

class AnswerTooLarge extends Error {
  constructor() { super(`Forgejo sent an answer larger than ${MAX_ANSWER / 1024 / 1024} MB.`); }
}

// → { status, json }. `body` is a Buffer with its content type, or an object that goes out as JSON.
/** @param {string} method @param {string} apiPath @param {{ json?: object, raw?: Buffer, type?: string, anonymous?: boolean }} [body] */
export function request(method, apiPath, { json, raw, type, anonymous = false } = {}) {
  const token = readCredential(config.forgejo.token_credential);
  if (!token) return Promise.reject(new Error('The Forgejo token is not available.'));
  const url = new URL(`${config.forgejo.url}/api/v1${apiPath}`);
  const body = raw ?? (json === undefined ? null : Buffer.from(JSON.stringify(json)));
  const headers = { ...(anonymous ? {} : { Authorization: `token ${token}` }), Accept: 'application/json' };
  if (body) Object.assign(headers, { 'Content-Type': type || 'application/json', 'Content-Length': body.length });
  const lib = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    let ca;
    try { ca = trusted(); } catch (e) { reject(new Error(`Cannot read forgejo.ca_file: ${e.code || e.message}`)); return; }
    // One deadline for the whole exchange: the socket idle timeout never fires on an answer that trickles in (#416).
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    const fail = (/** @type {NodeJS.ErrnoException} */ e) => {
      if (signal.aborted) reject(new Error('Forgejo did not answer in time.'));
      else if (e instanceof AnswerTooLarge) reject(e);
      else reject(new Error(e.message.includes(token) ? 'Forgejo request failed.' : `Forgejo not reachable: ${e.code || e.message}`));
    };
    const req = lib.request(url, { method, headers, ca, signal }, (res) => {
      const parts = []; let size = 0;
      res.on('data', (b) => {
        size += b.length;
        if (size > MAX_ANSWER) res.destroy(new AnswerTooLarge()); else parts.push(b);
      });
      res.on('error', fail);
      res.on('end', () => {
        let parsed = null;
        try { parsed = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { /* no JSON */ }
        resolve({ status: res.statusCode, json: parsed });
      });
    });
    req.on('error', fail);
    req.end(body);
  });
}

const failure = (r, what) => new Error(`Forgejo refused ${what} (HTTP ${r.status}${r.json?.message ? `: ${String(r.json.message).slice(0, 200)}` : ''}).`);
export const repoPath = (repo) => repo.split('/').map(encodeURIComponent).join('/');

const LABEL_PAGE = 50; // Forgejo's largest page; asking for more silently gives this many (#577)
const LABEL_PAGES_MAX = 40;

// → { status, labels } of all labels of the repository; labels is null when a page could not be read.
export async function allLabels(repo) {
  const labels = [];
  for (let page = 1; page <= LABEL_PAGES_MAX; page++) {
    const r = await request('GET', `/repos/${repoPath(repo)}/labels?limit=${LABEL_PAGE}&page=${page}`);
    if (r.status !== 200 || !Array.isArray(r.json)) return { status: r.status, labels: null };
    labels.push(...r.json);
    if (r.json.length < LABEL_PAGE) break;
  }
  return { status: 200, labels };
}

// Label ids by name; a missing label is created. A label that cannot be had is left out: the issue is worth more than its label.
export async function labelIds(repo, names) {
  let have;
  try {
    const { labels } = await allLabels(repo);
    if (!labels) return []; // unknown which labels exist: creating one now could make a duplicate
    have = new Map(labels.map((l) => [l.name, l.id]));
  } catch { return []; }
  const ids = [];
  for (const name of names) {
    if (!have.has(name)) {
      try {
        const r = await request('POST', `/repos/${repoPath(repo)}/labels`, { json: { name, color: `#${LABEL_COLOR[name] || 'ededed'}` } });
        if (r.status === 201 && r.json?.id) have.set(name, r.json.id);
      } catch { /* label stays out */ }
    }
    if (have.has(name)) ids.push(have.get(name));
  }
  return ids;
}

// → { number, url }
export async function createIssue(repo, { title, body, labels = [] }) {
  const ids = await labelIds(repo, labels);
  const r = await request('POST', `/repos/${repoPath(repo)}/issues`, { json: { title, body, labels: ids } });
  if (r.status !== 201 || !r.json?.number) throw failure(r, 'the issue');
  return { number: r.json.number, url: String(r.json.html_url || '') };
}

// A screenshot as an issue attachment (multipart). Failure is the caller's to report: the issue itself already exists.
export async function attach(repo, number, { name, type, data }) {
  const boundary = `----steward${crypto.randomBytes(12).toString('hex')}`;
  const safe = String(name || 'screenshot.png').replace(/[^\w.-]+/g, '_').slice(0, 80);
  const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="attachment"; filename="${safe}"\r\nContent-Type: ${type}\r\n\r\n`);
  const raw = Buffer.concat([head, data, Buffer.from(`\r\n--${boundary}--\r\n`)]);
  const r = await request('POST', `/repos/${repoPath(repo)}/issues/${Number(number)}/assets?name=${encodeURIComponent(safe)}`, { raw, type: `multipart/form-data; boundary=${boundary}` });
  if (r.status !== 201) throw failure(r, 'the attachment');
  return String(r.json?.browser_download_url || '');
}

// feat-12 (#116): read, comment on and close issues for the Issues panel. Answers are cut down to the fields the panel
// shows, so nothing else from the Forgejo API (emails, avatars, tokens of other features) reaches the browser.
const ISSUE_PAGE = 30;
const COMMENTS_KEPT = 20;
const issueSummary = (i) => ({
  number: Number(i.number), title: String(i.title || ''), state: i.state === 'closed' ? 'closed' : 'open',
  labels: Array.isArray(i.labels) ? i.labels.map((l) => String(l?.name || '')).filter(Boolean) : [],
  user: String(i.user?.login || ''), comments: Number(i.comments) || 0, created: String(i.created_at || ''), updated: String(i.updated_at || ''), url: String(i.html_url || ''),
});

// → [summary]; `state` open|closed|all, `q` a search text, `page` from 1.
export async function listIssues(repo, { state = 'open', q = '', page = 1 } = {}) {
  const query = new URLSearchParams({ type: 'issues', state, page: String(page), limit: String(ISSUE_PAGE) });
  if (q) query.set('q', q);
  const r = await request('GET', `/repos/${repoPath(repo)}/issues?${query}`);
  if (r.status !== 200 || !Array.isArray(r.json)) throw failure(r, 'the issue list');
  const issues = r.json.filter((i) => !i.pull_request).map(issueSummary);
  // A full page: there may be more (#608). Not enumerable, so the list itself stays a plain list.
  return Object.defineProperty(issues, 'more', { value: r.json.length >= ISSUE_PAGE });
}

// → summary + { body, comments: [{ user, body, created }], commentsError? } (the newest COMMENTS_KEPT comments).
export async function getIssue(repo, number) {
  const n = Number(number);
  const r = await request('GET', `/repos/${repoPath(repo)}/issues/${n}`);
  if (r.status !== 200 || !r.json?.number) throw failure(r, 'the issue');
  // The issue is still shown when the comments cannot be had, but it says so instead of showing none (#419).
  let c = null;
  try { c = await request('GET', `/repos/${repoPath(repo)}/issues/${n}/comments`); } catch { /* commentsError */ }
  const got = c?.status === 200 && Array.isArray(c.json);
  const comments = got
    ? c.json.slice(-COMMENTS_KEPT).map((x) => ({ user: String(x.user?.login || ''), body: String(x.body || ''), created: String(x.created_at || '') }))
    : [];
  return { ...issueSummary(r.json), body: String(r.json.body || ''), comments, ...(got ? {} : { commentsError: true }) };
}

// → { url } of the new comment.
export async function commentIssue(repo, number, body) {
  const r = await request('POST', `/repos/${repoPath(repo)}/issues/${Number(number)}/comments`, { json: { body } });
  if (r.status !== 201) throw failure(r, 'the comment');
  return { url: String(r.json?.html_url || '') };
}

// → { state }
export async function closeIssue(repo, number) {
  const r = await request('PATCH', `/repos/${repoPath(repo)}/issues/${Number(number)}`, { json: { state: 'closed' } });
  if (r.status !== 201 && r.status !== 200) throw failure(r, 'closing the issue');
  return { state: r.json?.state === 'closed' ? 'closed' : String(r.json?.state || '') };
}
