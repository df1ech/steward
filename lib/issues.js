// "Report bug" / "Request feature": the page asks for the pre-filled bug context, the user edits it, and this module
// creates the issue in Forgejo. Everything that goes out passes the secret masking first, whoever typed it.
import { required } from './auth.js';
import { config } from './config.js';
import { mask } from './file.js';
import { VERSION } from './version.js';
import { MINUTE } from './time.js';
import { isAdmin } from './roles.js';
import * as agent from './agent.js';
import * as forgejo from './forgejo.js';
import { logged } from './forgejo-log.js';
import { journalErrors, short } from './report.js';
import { SCREENSHOT_MAX_MB } from '../public/js/shared-values.js';

const TYPES = { bug: ['bug'], feature: ['feature'] };
const MAX_TITLE = 200;
const MAX_BODY = 60 * 1024;
const MAX_CONTEXT = 24 * 1024;
const MAX_SHOT = SCREENSHOT_MAX_MB * 1024 * 1024;
const SHOT_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const RATE_COUNT = 10;
const RATE_WINDOW_MS = 10 * MINUTE;
const BODY_LIMIT = 8 * 1024 * 1024;

const sent = new Map(); // user → times of the issues they created in the window
export function rateLimited(user, now = Date.now()) {
  const recent = (sent.get(user) || []).filter((t) => now - t < RATE_WINDOW_MS);
  if (recent.length >= RATE_COUNT) { sent.set(user, recent); return true; }
  sent.set(user, [...recent, now]);
  return false;
}
export const resetRate = () => sent.clear();

const fail = (status, message) => Object.assign(new Error(message), { status });

export const settings = () => ({
  enabled: forgejo.enabled(),
  repos: config.forgejo.repos,
  defaultRepo: config.forgejo.default_repo,
});

// The context of a bug: version, time, browser, the chat and the last errors. Masked as a whole; the user can still edit it.
export async function bugContext(input, { admin = false, journalLines = journalErrors } = {}) {
  const { conversation, errors, browser, journal } = input;
  const r = ['## Context', '', `- Steward version: ${VERSION}`, `- Time: ${new Date().toISOString()}`];
  const b = browser && typeof browser === 'object' && !Array.isArray(browser) ? browser : {};
  for (const [k, v] of Object.entries(b).slice(0, 10)) r.push(`- ${short(k, 30)}: ${short(v, 300)}`);
  const g = typeof conversation === 'string' && conversation ? agent.reportData(conversation).g : null;
  if (g) r.push(`- Chat: ${g.id}, model ${g.model || g.model_choice || '?'}`);
  const seen = Array.isArray(errors) ? errors.slice(-5).map((e) => short(e, 500)) : [];
  if (seen.length) r.push('', '### Last errors in the page', '', ...seen.map((e) => `- ${e}`));
  if (journal && admin) {
    const lines = await journalLines(20);
    r.push('', '### Journal (errors and warnings)', '', '```', ...lines.map((l) => short(l, 400)), '```');
  }
  return short(r.join('\n'), MAX_CONTEXT); // short() masks, per line above and here as a whole
}

// The checked parts of a request, or an Error with `status`.
function validate(input) {
  const types = Object.hasOwn(TYPES, input.type) ? TYPES[input.type] : null;
  if (!types) throw fail(400, 'The type must be bug or feature.');
  const repo = typeof input.repo === 'string' ? input.repo : config.forgejo.default_repo;
  if (!config.forgejo.repos.includes(repo)) throw fail(400, 'That repository is not in the list.');
  const title = mask(String(input.title ?? '')).replace(/\s+/g, ' ').trim();
  if (!title) throw fail(400, 'A title is required.');
  if (title.length > MAX_TITLE) throw fail(400, `The title is longer than ${MAX_TITLE} characters.`);
  const text = String(input.body ?? '');
  if (text.length > MAX_BODY) throw fail(400, 'The description is too long.');
  return { types, repo, title, text, shot: screenshotOf(input.screenshot) };
}

function screenshotOf(s) {
  if (!s) return null;
  if (!SHOT_TYPES.has(s.type) || typeof s.data !== 'string') throw fail(400, 'The screenshot must be a PNG, JPEG, GIF or WebP image.');
  const shot = { name: s.name, type: s.type, data: Buffer.from(s.data, 'base64') };
  if (!shot.data.length || shot.data.length > MAX_SHOT) throw fail(400, `The screenshot is empty or larger than ${SCREENSHOT_MAX_MB} MB.`);
  return shot;
}

// → { number, url, prompt?, attachment? }; throws an Error with `status`.
export async function create(input, { user, by = '?' }) {
  if (!forgejo.enabled()) throw fail(503, 'Issue reporting is not set up.');
  const { types, repo, title, text, shot } = validate(input);
  if (rateLimited(user)) throw fail(429, 'Too many issues in a short time; try again in a few minutes.');
  const investigate = input.investigate === true;
  const labels = investigate ? [...types, 'onderzoek'] : types;
  let issue;
  try {
    issue = await logged({ by, action: 'create', repo }, () => forgejo.createIssue(repo, { title, body: `${mask(text)}\n\n---\n_Created from Steward ${VERSION}._\n`, labels }));
  } catch (e) { throw fail(502, e.message); }
  const answer = { number: issue.number, url: issue.url, repo };
  if (shot) {
    try { await logged({ by, action: 'attach', repo, number: issue.number }, () => forgejo.attach(repo, issue.number, shot)); answer.attachment = true; } catch (e) { answer.attachment = false; answer.attachmentError = e.message; }
  }
  if (investigate) {
    answer.prompt = `Investigate ${repo}#${issue.number} (${issue.url}): read the issue, find the root cause, report it here and update the issue with what you found. Do not change code or systems before I agree.`;
  }
  return answer;
}

export function routes(app) {
  const guarded = (fn) => async (req, reply) => {
    const s = required(req, reply);
    if (!s) return undefined;
    try { return await fn(req, s); } catch (e) { return reply.code(e.status || 500).send({ error: e.status ? e.message : 'Could not create the issue.' }); }
  };
  app.get('/api/issues/config', guarded(() => settings()));
  app.post('/api/issues/context', guarded((req, s) => bugContext(req.body || {}, { admin: isAdmin(s) }).then((text) => ({ text }))));
  app.post('/api/issues', { bodyLimit: BODY_LIMIT }, guarded((req, s) => create(req.body || {}, { user: s.user, by: s.name })));
}
