// Forgejo calls the code review needs on top of lib/forgejo.js: all issues with a label (open and closed, paginated),
// a comment on an issue, the repository's own data (is it private?) and labels with fixed colours.
// Same client, same token handling: the token is never part of an answer, an error or a log line.
import { request, repoPath, allLabels } from './forgejo.js';

const PAGE = 25; // bodies can be long; the client refuses an answer above its size limit
const PAGES_MAX = 80;
const LABEL_COLOR = { 'gemini-review': '1d76db', security: 'b60205', bug: 'd73a4a', nit: 'c5def5' };

const refused = (r, what) => new Error(`Forgejo refused ${what} (HTTP ${r.status}).`);

// → [{ number, state, body, url }] of every issue (not pull request) with this label.
export async function issuesWithLabel(repo, label) {
  const out = [];
  for (let page = 1; page <= PAGES_MAX; page++) {
    const r = await request('GET', `/repos/${repoPath(repo)}/issues?state=all&type=issues&labels=${encodeURIComponent(label)}&limit=${PAGE}&page=${page}`);
    if (r.status !== 200 || !Array.isArray(r.json)) throw refused(r, 'the issue list');
    for (const i of r.json) out.push({ number: Number(i.number), state: String(i.state || ''), body: String(i.body || ''), url: String(i.html_url || '') });
    if (r.json.length < PAGE) return out;
  }
  throw new Error('Forgejo: too many issues with this label to compare.');
}

export async function comment(repo, number, body) {
  const r = await request('POST', `/repos/${repoPath(repo)}/issues/${Number(number)}/comments`, { json: { body } });
  if (r.status !== 201) throw refused(r, 'the comment');
}

// → true (private), false (public) or null (unknown). A token with write:issue only may not read repository data; what
// anyone can read without a token is public, whatever the date in the configuration says.
export async function isPrivate(repo) {
  try {
    const r = await request('GET', `/repos/${repoPath(repo)}`);
    if (r.status === 200 && r.json && typeof r.json.private === 'boolean') return r.json.private;
    const open = await request('GET', `/repos/${repoPath(repo)}`, { anonymous: true });
    if (open.status === 200 && typeof open.json?.private === 'boolean') return open.json.private;
  } catch { /* unknown */ }
  return null;
}

// Create the labels that are missing, with their own colours, before any issue; → the names that exist afterwards.
export async function ensureLabels(repo, names) {
  const { status, labels } = await allLabels(repo);
  if (!labels) throw refused({ status }, 'the label list');
  const have = new Set(labels.map((l) => l.name));
  for (const name of names) {
    if (have.has(name)) continue;
    const c = await request('POST', `/repos/${repoPath(repo)}/labels`, { json: { name, color: `#${LABEL_COLOR[name] || 'ededed'}` } });
    if (c.status === 201) have.add(name);
  }
  return names.filter((n) => have.has(n));
}
