// Tickets from triaged code review findings, in the project's own Forgejo repository (from the code review config,
// never forgejo.repos), only when that repository is known to be private. Order security → bug → nit, at most
// tickets_max new ones per review; a finding whose fingerprint and class already have an OPEN ticket gets one comment
// "found again", a CLOSED one is skipped (won't fix / false stays closed) unless asked by hand. Every text goes through
// containsSecret.
// All model text is data: it goes into a code fence (no Markdown, no mentions, no issue links) and @ is neutralised.
import * as forgejo from '../forgejo.js';
import * as extra from '../forgejo-extra.js';
import { logged } from '../forgejo-log.js';
import { containsSecret } from '../file.js';
import { readMark, fingerprintMark, byClass } from './triage.js';

export const LABEL = 'gemini-review';
export const LABELS = [LABEL, 'security', 'bug', 'nit'];
const TITLE_MAX = 110;

// Model text never opens an HTML comment, so it cannot carry a ticket mark of its own (#570).
const noComment = (s) => String(s ?? '').replace(/<!--/g, '<!\u200b--');
// Plain text for a title: no @mentions, no #123 cross references, no control characters, one line.
export function safeTitle(t) {
  return Array.from(noComment(t), (ch) => (ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127 ? ' ' : ch)).join('').replace(/@/g, '').replace(/#(?=\d)/g, '# ').replace(/\s+/g, ' ').trim().slice(0, TITLE_MAX) || 'finding';
}
// Untrusted text as a fenced block: a fence longer than any backtick run inside, @ followed by a zero-width space.
export function fenced(text) {
  const t = noComment(text).replace(/@/g, '@\u200b').replace(/\r/g, '');
  const longest = Math.max(2, ...[...t.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}text\n${t}\n${fence}`;
}
const codePath = (p) => `\`${noComment(p).replace(/`/g, "'").replace(/@/g, '@\u200b')}\``;

export function title(f) { return `[gemini-review] ${safeTitle(f.title)}`; }

export function body(f, ctx) {
  const t = f.triage || {};
  return [
    `**File:** ${codePath(f.file)} line ${Number(f.line)}${f.end_line ? `-${Number(f.end_line)}` : ''}`,
    `**Class:** ${f.klass} (Gemini: ${f.severity}, ${f.category}, confidence ${f.confidence})`,
    `**Triage (Claude):** ${t.verdict || 'none'}${f.manual ? ' — ticket made by hand from the review' : ''}`,
    '',
    '**Failure scenario**', fenced(f.failure_scenario), '',
    '**Suggestion**', fenced(f.suggestion), '',
    '**Triage reason**', fenced(t.reason || '-'), '',
    '---',
    `_Gemini code review ${codePath(ctx.reviewId)} of ${codePath(ctx.project)}, ${ctx.range}. Created by Steward ${ctx.version}._`,
    fingerprintMark(f.fingerprint, f.klass),
    '',
  ].join('\n');
}

// Can tickets go to this project's repository at all? → null (yes) or a short reason code.
export async function blocked(project) {
  if (!project.forgejo_repo) return 'no-repo';
  if (!forgejo.enabled()) return 'forgejo-off';
  if (!project.forgejo_repo_private_checked) return 'privacy-unchecked';
  if ((await extra.isPrivate(project.forgejo_repo)) === false) return 'repo-public';
  return null;
}

// The existing gemini-review tickets of the repo by fingerprint (open and closed): fingerprint → [issue with klass].
async function existing(repo) {
  const map = new Map();
  for (const i of await extra.issuesWithLabel(repo, LABEL)) {
    const m = readMark(i.body);
    if (!m) continue;
    const list = map.get(m.fingerprint) || [];
    list.push({ number: i.number, state: i.state, url: i.url, klass: m.klass });
    map.set(m.fingerprint, list);
  }
  return map;
}
// The ticket of the same class (an old mark without class matches every class); an open one goes before a closed one.
const sameTicket = (list = [], klass) => {
  const fit = list.filter((i) => !i.klass || i.klass === klass);
  return fit.find((i) => i.state !== 'closed') || fit[0];
};
const foundAgain = (f, ctx) => [
  `Found again by Gemini code review ${codePath(ctx.reviewId)} (${ctx.range}, Steward ${ctx.version}).`, '',
  `**Class:** ${f.klass}`, '**Title**', fenced(f.title), '**Failure scenario**', fenced(f.failure_scenario), '',
  fingerprintMark(f.fingerprint, f.klass), '',
].join('\n');

// In the history: the user who started the review or asked for the ticket, and the review that wrote it.
const writer = (ctx) => `${ctx.by || '?'} (code review ${ctx.reviewId})`;

// A finding that already has a ticket: a closed one is skipped, an open one gets a comment.
async function again(f, known, { repo, ctx, out, save }) {
  if (known.state === 'closed') { f.ticket = { action: 'closed-duplicate', number: known.number, url: known.url }; out.skipped++; save(); return; }
  const text = foundAgain(f, ctx);
  if (containsSecret(text)) { f.ticket = { action: 'secret' }; out.skipped++; return; }
  await logged({ by: writer(ctx), action: 'comment', repo, number: known.number }, () => extra.comment(repo, known.number, text));
  f.ticket = { action: 'commented', number: known.number, url: known.url }; out.commented++; save();
}
// → true when a ticket was made.
async function create(f, { repo, ctx, out, save, have }) {
  const text = body(f, ctx);
  if (containsSecret(text) || containsSecret(f.title)) { f.ticket = { action: 'secret' }; out.skipped++; return false; }
  const issue = await logged({ by: writer(ctx), action: 'create', repo }, () => forgejo.createIssue(repo, { title: title(f), body: text, labels: [LABEL, f.klass] }));
  f.ticket = { action: 'created', number: issue.number, url: issue.url };
  have.set(f.fingerprint, [...(have.get(f.fingerprint) || []), { number: issue.number, state: 'open', url: issue.url, klass: f.klass }]);
  out.created++; save();
  return true;
}

// Process the given findings in class order. Each finding's `ticket` is set as soon as it is decided, and `save()` is
// called after every Forgejo write, so a retry after a failure only does the rest (idempotent through the fingerprint).
// → { created, commented, skipped, error }
export async function file(findings, { project, ctx, max, save = () => {} }) {
  const out = { created: 0, commented: 0, skipped: 0, error: null };
  const why = await blocked(project);
  if (why) { out.error = why; return out; }
  const repo = project.forgejo_repo;
  let have;
  try { await extra.ensureLabels(repo, LABELS); have = await existing(repo); } catch (e) { out.error = 'forgejo'; out.message = e.message; return out; }
  let budget = max - ctx.alreadyCreated;
  for (const f of [...findings].sort(byClass)) {
    // "by hand" also goes past a closed ticket (#421).
    if (f.ticket && ['created', 'commented'].includes(f.ticket.action)) continue;
    if (f.ticket?.action === 'closed-duplicate' && !f.manual) continue;
    let known = sameTicket(have.get(f.fingerprint), f.klass);
    if (known?.state === 'closed' && f.manual) known = undefined;
    try {
      if (known) await again(f, known, { repo, ctx, out, save });
      else if (budget <= 0) { f.ticket = { action: 'limit' }; out.skipped++; }
      else if (await create(f, { repo, ctx, out, save, have })) budget--;
    } catch (e) {
      out.error = 'forgejo'; out.message = e.message; save();
      return out;
    }
  }
  return out;
}
