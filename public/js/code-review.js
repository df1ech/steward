// Code review page: choose a project and a range, see exactly what would be sent (confirmation, first-time permission per
// project), follow the progress per Gemini call, read the result (verdict, findings by severity, triage with reason,
// ticket links, "Make a ticket anyway") and the history per project. The server (lib/code-review.js) does the work; this
// file only shows it. Everything that comes from Gemini or from the code is untrusted: it is only ever shown as text or
// through safe-html.js with its shortest allowlist. Admin only (the API answers 403 for others).
import { api, notification, notLoggedIn } from './api.js';
import { t, translatePage } from './language.js';
import { linkNavigation } from './back.js';
import { linkMenu } from './menu.js';
import { $, $field, dateTime, makeEl as make, elapsedClock as clock, kTokens, latest, safeDecode } from './util.js';
import { safeHtml, TEXT_ONLY } from './safe-html.js';
import { siteReady } from './page-start.js';

const POLL_MS = 3000;
const listing = latest();
const st = { info: null, project: '', versions: null, preview: null, review: null, timer: null, ticker: null, busy: false, asked: 0 };
const q = (project, rest = '') => `/api/code-review/projects/${encodeURIComponent(project)}${rest}`;
const num = (n) => (Number.isFinite(Number(n)) ? Number(n) : 0);

function showError(e) {
  if (notLoggedIn(e)) { location.href = '/login'; return; }
  notification($('notification'), 'error', e.message);
}

// Text from the model or from the code: sanitised markdown with a short allowlist (no links, no images, no attributes).
function safe(el, text) {
  safeHtml(el, text, TEXT_ONLY);
  el.classList.add('cr-md');
  return el;
}
// A ticket link only when it is a plain http(s) address.
function safeUrl(u) {
  try { const x = new URL(String(u)); return x.protocol === 'https:' || x.protocol === 'http:' ? x.href : null; } catch { return null; }
}

// ---------- reasons and states ----------
const SKIP = { extension: 'file type not allowed', symlink: 'symbolic link', 'opt-out': 'file opted out', 'long-lines': 'minified or very long lines', 'not-utf8': 'not UTF-8',
  binary: 'binary file', 'too-large': 'too large', submodule: 'submodule', 'bad-path': 'unsafe path', 'no-diff': 'no readable diff (unusual file name or only the mode changed)', 'outside-project': 'outside the project', excluded: 'excluded by the rules',
  'not-readable': 'not readable', unreadable: 'not readable', 'not-a-file': 'not a regular file' };
const BLOCK = { 'no-repo': 'No Forgejo repository is set for this project: no tickets will be made.', 'forgejo-off': 'Forgejo is not switched on in Steward: no tickets will be made.',
  'privacy-unchecked': 'It has not been confirmed that the repository is private: no tickets will be made.', 'repo-public': 'The repository is public: no tickets will be made.' };
const PART_REASON = { quota: 'quota used up', login: 'Gemini is not logged in', timeout: 'took too long', 'no-review': 'no usable answer', input: 'input could not be made',
  'scrub-refused': 'refused by the cleaner (looks like a secret)', 'lock-busy': 'busy', error: 'error' };
const PART_STATUS = { pending: 'waiting', running: 'busy', done: 'done', failed: 'failed', 'not-reviewed': 'not reviewed' };
const PHASE = { select: 'Selecting files', scan: 'Checking the code locally before anything is sent', review: 'Gemini is reading', triage: 'Claude is judging the findings', tickets: 'Making tickets' };
const VERDICT = { clean: ['ok', 'Clean: nothing worth a ticket was found.'], security: ['err', 'Security problem found.'], bug: ['warn', 'Bug found.'], nit: ['ok', 'Only small points found.'] };
const RESULT = {
  'cancelled/cancelled': ['warn', 'Stopped. Nothing further was done; tickets that already existed stay.'],
  'interrupted/restart': ['warn', 'The review was interrupted by a restart of Steward.'],
  'error/internal': ['err', 'Something went wrong in Steward; the review stopped.'],
  'partial/quota': ['warn', 'The Gemini quota ran out part-way: the finished parts are shown, the rest was not reviewed.'],
  'partial/login': ['warn', 'Gemini is not logged in on the server; the rest was not reviewed.'],
  'partial/timeout': ['warn', 'Gemini took too long on one part; the rest was not reviewed.'],
  'partial/no-review': ['warn', 'Gemini gave no usable answer for one part; the rest was not reviewed.'],
  'partial/input': ['warn', 'The input of one part could not be made; the rest was not reviewed.'],
  'partial/lock-busy': ['warn', 'Gemini was busy; the rest was not reviewed.'],
  'partial/error': ['warn', 'One part failed; the rest was not reviewed.'],
  'partial/scrub-refused': ['err', 'The cleaner refused the code (it looks like a secret); nothing was sent for the refused part.'],
};
const REFUSED_MSG = 'The cleaner refused these files; nothing was sent:';
const reviewResult = (r) => RESULT[`${r.result}/${r.reason}`] || (r.result === 'partial' ? ['warn', 'Some parts were not reviewed.'] : r.result === 'done' ? null : ['warn', 'The review stopped.']);
const VERDICT_BADGE = { confirmed: ['ok', 'confirmed'], unsure: ['warn', 'unsure'], 'false-positive': ['', 'false positive'] };
const SEVERITY = ['critical', 'high', 'medium', 'low'];
const SEV_CLASS = { critical: 'sev-critical', high: 'sev-high', medium: 'sev-medium', low: 'sev-low' };
const SEVERITY_TEXT = { critical: 'Critical', high: 'High', medium: 'Medium', low: 'Low' };
const KLASS = { security: 'security', bug: 'bug', nit: 'small point' };
const TICKET_TEXT = { created: 'Ticket made', commented: 'Known ticket: a comment was added', 'closed-duplicate': 'Known ticket (already closed): nothing made', limit: 'No ticket: limit per review reached',
  secret: 'No ticket: the text looks like a secret' };

// ---------- project and consent ----------
const projectById = (id) => (st.info?.projects || []).find((p) => p.id === id);
function paintProject({ scope = true } = {}) {
  const p = projectById(st.project);
  const info = $('project-info');
  info.replaceChildren();
  if (!p) return;
  const lines = [p.source === 'git' ? t('Source: git history') : t('Source: previous copies of the program')];
  lines.push(p.repo ? t('Tickets go to: {repo}', { repo: p.repo }) : t('No ticket repository'));
  if (p.tickets) lines.push(t(BLOCK[p.tickets] || 'No tickets will be made.'));
  if (!p.present) lines.push(t('The project folder does not exist on this server.'));
  info.textContent = lines.join(' · ');
  const on = !!p.consent;
  $('consent-allow').classList.toggle('hidden', on);
  $('consent-withdraw').classList.toggle('hidden', !on);
  if (on) info.textContent += ` · ${t('Allowed by {who} on {when}', { who: p.consent.by || '?', when: p.consent.at ? dateTime(p.consent.at) : '?' })}`;
  if (scope) paintScope();
  paintLimit();
}
function paintLimit() {
  const i = st.info;
  const full = i && i.usedToday >= i.perDay;
  $field('preview').disabled = !!(st.info?.busy) || !projectById(st.project)?.present;
  $('preview').title = st.info?.busy ? t('A code review is running; one at a time.') : full ? t('The daily limit of code reviews is reached.') : '';
}
async function consent(allow) {
  const p = projectById(st.project);
  if (!p) return;
  if (allow && !confirm(t('Allow the code of "{p}" (after cleaning) to be sent to Google Gemini for a review? You can withdraw this at any time.', { p: p.label }))) return;
  try { const r = await api('POST', q(st.project, '/consent'), { allow }); p.consent = r.consent; paintProject({ scope: false }); hideConfirm(); } catch (e) { showError(e); }
}

// ---------- range ----------
function scopeOptions(p) {
  const kinds = [['last', 'Last change'], ['path', 'A file or folder']];
  if (p?.source === 'git') kinds.splice(1, 0, ['range', 'Choose a range of commits']);
  else kinds.splice(1, 0, ['version', 'Choose a version']);
  return kinds;
}
function paintScope() {
  const p = projectById(st.project);
  const sel = /** @type {HTMLSelectElement} */ ($('scope-kind')), keep = sel.value;
  sel.replaceChildren(...scopeOptions(p).map(([v, label]) => Object.assign(make('option', '', t(label)), { value: v })));
  if ([...sel.options].some((o) => o.value === keep)) sel.value = keep;
  paintScopeDetail();
}
const scoping = latest(); // a slow list of versions of another project must not end up here (#853)
async function paintScopeDetail() {
  const box = $('scope-detail'), kind = $field('scope-kind').value, current = scoping(), project = st.project;
  box.replaceChildren();
  hideConfirm();
  if (kind === 'path') {
    const l = make('label', '', t('Path inside the project (empty = everything)')); l.htmlFor = 'scope-path';
    const i = Object.assign(make('input'), { id: 'scope-path', type: 'text', autocomplete: 'off', spellcheck: false, placeholder: 'lib/' });
    i.setAttribute('aria-label', t('Path inside the project (empty = everything)'));
    box.append(l, i);
  } else if (kind === 'range' || kind === 'version') {
    if (st.versions?.project !== st.project) {
      box.append(make('p', 'explanation', t('Loading...')));
      let versions;
      try { versions = await api('GET', q(project, '/versions')); } catch (e) { if (current()) { box.replaceChildren(); showError(e); } return; }
      if (!current()) return;
      st.versions = { project, ...versions };
      box.replaceChildren();
    }
    kind === 'range' ? rangePickers(box) : versionPicker(box);
  }
}
function picker(id, label, options) {
  const l = make('label', '', label); l.htmlFor = `scope-${id}`;
  const s = Object.assign(make('select', 'large'), { id: `scope-${id}` });
  s.append(...options);
  return [l, s];
}
function rangePickers(box) {
  const commits = st.versions?.commits || [];
  if (commits.length < 2) { box.append(make('p', 'explanation', t('There are not enough commits to compare.'))); return; }
  const opt = (c) => Object.assign(make('option', '', `${String(c.id).slice(0, 8)} · ${c.date || ''} · ${c.subject || ''}`), { value: c.id });
  const [lf, from] = picker('from', t('From (older)'), commits.map(opt));
  const [lt, to] = picker('to', t('To (newer)'), commits.map(opt));
  from.selectedIndex = Math.min(1, commits.length - 1);
  to.selectedIndex = 0;
  box.append(lf, from, lt, to);
}
function versionPicker(box) {
  const list = st.versions?.versions || [];
  if (!list.length) { box.append(make('p', 'explanation', t('There is no earlier copy to compare with.'))); return; }
  const [l, s] = picker('version', t('Compare the previous copy with version'), list.map((v) => Object.assign(make('option', '', String(v.version || v)), { value: v.version || v })));
  box.append(l, s);
}
const pick = (k) => $field(`scope-${k}`)?.value;
function scope() {
  const kind = $field('scope-kind').value;
  if (kind === 'path') return { kind, path: ($field('scope-path')?.value || '').trim() };
  if (kind === 'range') return { kind, from: pick('from'), to: pick('to') };
  if (kind === 'version') return { kind, version: pick('version') };
  return { kind: 'last' };
}

// ---------- confirmation ----------
// Also makes the answer to a check that is still under way worthless: it was about something else.
function hideConfirm() { st.asked++; st.preview = null; $('confirm-box').classList.add('hidden'); }
function list(items, cls) {
  const ul = make('ul', cls || 'cr-list');
  for (const x of items) ul.append(typeof x === 'string' ? make('li', '', x) : x);
  return ul;
}
function fileLine(f) {
  const li = make('li', 'cr-file');
  li.append(make('code', '', f.path), make('span', 'explanation', ` ${t(f.status === 'deleted' ? 'deleted' : f.status === 'added' ? 'new' : 'changed')}${f.lines != null ? ` · ${t('{n} lines', { n: num(f.lines) })}` : ''}`));
  return li;
}
function skippedLine(s) {
  const li = make('li', 'cr-file');
  li.append(make('code', '', s.path), make('span', 'explanation', ` ${t(SKIP[s.reason] || 'skipped')}`));
  return li;
}
function paintConfirm(p) {
  const body = $('confirm-body'), e = p.estimate || {};
  body.replaceChildren();
  body.append(make('p', 'cr-range', `${t('Range')}: ${p.range}`));
  body.append(make('p', '', t('{n} file(s) would be reviewed in {c} Gemini call(s), about {k} tokens, roughly {q}% of the 5-hour quota.', { n: p.files.length, c: num(e.calls), k: kTokens(num(e.tokens)), q: num(e.quotaPercent) })));
  if (p.tooLarge) body.append(make('p', 'cr-note err', t('This needs {c} calls; at most {m} are allowed. Pick a smaller range or folder.', { c: num(e.calls), m: num(p.callsMax) })));
  if (p.files.length) { const d = make('details', 'cr-details'); d.append(make('summary', '', t('Files that would be sent ({n})', { n: p.files.length })), list(p.files.map(fileLine))); body.append(d); }
  if (p.skipped?.length) { const d = make('details', 'cr-details'); d.append(make('summary', '', t('Files that are not sent ({n})', { n: p.skipped.length })), list(p.skipped.map(skippedLine))); body.append(d); }
  const nev = make('div', 'cr-never');
  nev.append(make('h3', '', t('What is never sent')), list((p.neverSent || []).map((x) => t(x))));
  body.append(nev);
  body.append(make('p', 'cr-note warn', t('The code is cleaned locally and then sent to Google (Gemini). Findings are judged by Claude on this server.')));
  body.append(make('p', p.tickets ? 'cr-note warn' : 'cr-note ok', p.tickets ? t(BLOCK[p.tickets] || 'No tickets will be made.') : t('Confirmed findings become bug tickets in {repo} (label gemini-review).', { repo: p.repo })));
  body.append(make('p', 'explanation', t('{u} of {d} reviews used in the last 24 hours.', { u: num(p.usedToday), d: num(p.perDay) })));
  const allowed = !!p.consent;
  if (!allowed) body.append(make('p', 'cr-note err', t('This project has not been allowed for Gemini yet. Use "Allow this project to go to Gemini" first.')));
  // At the daily limit the server refuses: say so here and keep the button off (#861).
  const full = num(p.usedToday) >= num(p.perDay);
  if (full) body.append(make('p', 'cr-note err', t('The daily limit of code reviews is reached.')));
  $field('start').disabled = !allowed || full || p.tooLarge || !p.files.length || !!st.info?.busy;
  $('confirm-box').classList.remove('hidden');
  $('confirm-box').scrollIntoView?.({ block: 'nearest' });
}
async function doPreview() {
  hideConfirm();
  const asked = st.asked, project = st.project, chosen = scope();
  let p;
  const button = $field('preview'), label = button.textContent;
  button.disabled = true; button.textContent = t('Loading...');
  try { p = await api('POST', '/api/code-review/preview', { project, scope: chosen }); } catch (e) { if (asked === st.asked) showError(e); return; } finally { button.textContent = label; paintLimit(); }
  if (asked !== st.asked) return;
  st.preview = { ...p, project, scope: chosen }; // starting sends this, not what the form says by then
  paintConfirm(st.preview);
}
async function doStart() {
  if (st.busy || !st.preview) return;
  st.busy = true; $field('start').disabled = true;
  try {
    const { project, scope: chosen, digest } = st.preview;
    const r = await api('POST', '/api/code-review/start', { project, scope: chosen, digest, confirm: true });
    hideConfirm();
    st.info.busy = { project, id: r.id };
    openReview(project, r.id);
  } catch (e) { showError(e); if (e.status === 409) hideConfirm(); else $field('start').disabled = false; } finally { st.busy = false; }
}

// ---------- progress ----------
function stopTimers() { clearInterval(st.timer); clearInterval(st.ticker); st.timer = st.ticker = null; }
function paintRun(r) {
  const body = $('run-body');
  body.replaceChildren();
  const started = num(r.started);
  const head = make('p', 'cr-progress', `${t(PHASE[r.phase] || 'Working')} · ${r.range || ''}`);
  const tick = make('span', 'cr-clock', ` · ${clock(Date.now() - started)}`);
  head.append(tick);
  body.append(head);
  st.ticker = setInterval(() => { tick.textContent = ` · ${clock(Date.now() - started)}`; }, 1000);
  const parts = r.parts || [];
  if (parts.length) {
    const ul = make('ul', 'cr-parts');
    for (const p of parts) ul.append(make('li', `cr-part ${p.status}`, `${t('Call {n}', { n: p.n })} · ${t(PART_STATUS[p.status] || p.status)}`));
    body.append(ul);
  }
  body.append(make('p', 'explanation', t('{f} finding(s) so far.', { f: (r.findings || []).length })));
}
async function poll(project, id) {
  let r;
  try { r = await api('GET', q(project, `/reviews/${encodeURIComponent(id)}`)); } catch (e) {
    // A restart or a dropped network: the timer asks again. Only a refusal of this request ends the following.
    if (e.status >= 400 && e.status < 500 && st.review?.id === id) { stopTimers(); showError(e); }
    return;
  }
  // Another review or project was chosen while this answer was under way.
  if (st.review?.id !== id || st.project !== project) return;
  st.review = r;
  if (r.state === 'running') { clearInterval(st.ticker); paintRun(r); return; }
  stopTimers();
  if (st.info.busy?.id === id) st.info.busy = null;
  paintLimit();
  showResult(r);
  loadHistory();
}
// The address follows the open review, so Back and Forward work; replace = opened by the page itself, no history step.
function openReview(project, id, { replace = false } = {}) {
  stopTimers();
  st.review = { id };
  $('result-box').classList.add('hidden');
  $('run-box').classList.remove('hidden');
  $('run-body').replaceChildren(make('p', 'explanation', t('Loading...')));
  $field('cancel-run').disabled = false;
  poll(project, id);
  st.timer = setInterval(() => poll(project, id), POLL_MS);
  const hash = `#${encodeURIComponent(project)}/${encodeURIComponent(id)}`;
  if (location.hash === hash) return;
  if (replace) history.replaceState(null, '', hash); else location.hash = hash;
}
// Back, Forward or a typed address: show what the address says.
function followAddress() {
  if (!st.info?.projects) return;
  const [project, id] = safeDecode(location.hash.slice(1)).split('/');
  if (id && projectById(project)) {
    if (st.project === project && st.review?.id === id) return;
    if (st.project !== project) chooseProject(project);
    openReview(project, id);
  } else if (st.review) chooseProject(st.project);
}
async function cancelRun() {
  if (!st.review?.id) return;
  $field('cancel-run').disabled = true;
  try { await api('POST', q(st.project, `/reviews/${encodeURIComponent(st.review.id)}/cancel`)); } catch (e) { showError(e); $field('cancel-run').disabled = false; }
}

// ---------- result ----------
function badge(kind, text) { return make('span', `cr-badge ${kind}`, text); }
function ticketLine(f, r) {
  const box = make('div', 'cr-ticket');
  const tk = f.ticket;
  if (tk?.action) {
    const url = safeUrl(tk.url);
    const label = `${t(TICKET_TEXT[tk.action] || 'Ticket')}${tk.number ? ` #${num(tk.number)}` : ''}`;
    if (url) { const a = make('a', '', label); a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer'; box.append(a); } else box.append(make('span', '', label));
  }
  const done = tk && ['created', 'commented'].includes(tk.action);
  const can = !done && tk?.action !== 'secret' && !!f.triage && (f.triage.verdict !== 'confirmed' || tk?.action === 'limit' || tk?.action === 'closed-duplicate');
  const blocked = projectById(r.project)?.tickets;
  if (can && !blocked && r.state !== 'running') {
    const b = Object.assign(make('button', 'small', t('Make a ticket anyway')), { type: 'button' });
    b.addEventListener('click', () => ticketAnyway(r, f, b));
    box.append(b);
  }
  return box;
}
async function ticketAnyway(r, f, button) {
  button.disabled = true;
  try {
    const out = await api('POST', q(r.project, `/reviews/${encodeURIComponent(r.id)}/findings/${f.n}/ticket`));
    f.ticket = out.ticket;
    if (st.review?.id === r.id && st.project === r.project) showResult(r); // another review may be open by now (#853)
    notification($('notification'), 'ok', t('The ticket was made.'));
  } catch (e) { button.disabled = false; showError(e); }
}
function findingCard(f, r) {
  const li = make('li', `cr-finding ${SEV_CLASS[f.severity] || ''} ${f.triage?.verdict === 'false-positive' ? 'triage-false-positive' : ''}`);
  const head = make('div', 'cr-fhead');
  const [bk, bt] = VERDICT_BADGE[f.triage?.verdict] || ['', 'not judged'];
  head.append(badge(bk, t(bt)), badge('', t(KLASS[f.klass] || String(f.category || ''))));
  const where = make('code', 'cr-where', `${f.file}:${num(f.line)}${f.end_line ? `-${num(f.end_line)}` : ''}`);
  const title = make('strong', 'cr-ftitle'); title.textContent = f.title || '';
  li.append(head, title, make('br'), where);
  if (f.failure_scenario) { li.append(make('h4', '', t('What goes wrong'))); li.append(safe(make('div'), f.failure_scenario)); }
  if (f.suggestion) { li.append(make('h4', '', t('Suggestion'))); li.append(safe(make('div'), f.suggestion)); }
  if (f.triage?.reason) { li.append(make('h4', '', t('Judgement of Claude'))); li.append(safe(make('div'), f.triage.reason)); }
  li.append(ticketLine(f, r));
  return li;
}
function paintParts(r) {
  const failed = (r.parts || []).filter((p) => p.status !== 'done');
  if (!failed.length) return null;
  const box = make('div', 'cr-note warn');
  box.append(make('strong', '', t('Not everything was reviewed')));
  box.append(list(failed.map((p) => `${t('Call {n}', { n: p.n })}: ${t(PART_STATUS[p.status] || p.status)}${p.reason ? ` (${t(PART_REASON[p.reason] || 'error')})` : ''} · ${(p.files || []).length} ${t('file(s)')}`)));
  return box;
}
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: recorded debt from before the lint gate (#469); only shrink
function showResult(r) {
  $('run-box').classList.add('hidden');
  const box = $('result-body');
  box.replaceChildren();
  const s = r.summary || r;
  const [vk, vt] = VERDICT[r.verdict] || ['', ''];
  const h = make('h2', '', t('Result'));
  box.append(h);
  const ended = reviewResult(r);
  if (vt) box.append(make('p', `cr-note ${vk}`, t(vt)));
  if (ended) box.append(make('p', `cr-note ${ended[0]}`, t(ended[1])));
  if (r.refused?.length) { const n = make('div', 'cr-note err'); n.append(make('strong', '', t(REFUSED_MSG)), list(r.refused.map((x) => make('li', '', String(x.path || x))))); box.append(n); }
  const parts = paintParts(r);
  if (parts) box.append(parts);
  const tk = r.tickets;
  box.append(make('p', 'explanation', [`${r.range || ''}`, dateTime(r.started),
    t('{a} confirmed, {b} unsure, {c} false positive', { a: num(s.confirmed), b: num(s.unsure), c: num(s.falsePositive) }),
    t('{n} ticket(s) made', { n: num(s.tickets) }), t('tokens: {g} Gemini, {c} Claude', { g: kTokens(num(r.tokens?.gemini)), c: kTokens(num(r.tokens?.claude)) })].filter(Boolean).join(' · ')));
  if (tk?.error) { box.append(make('p', 'cr-note warn', t(BLOCK[tk.error] || 'The tickets could not all be made; you can try again.'))); }
  if (tk?.error === 'forgejo' && r.findings.some((f) => f.triage?.verdict === 'confirmed')) {
    const b = Object.assign(make('button', 'small', t('Try the missing tickets again')), { type: 'button' });
    b.addEventListener('click', async () => { b.disabled = true; try { await api('POST', q(r.project, `/reviews/${encodeURIComponent(r.id)}/tickets`)); poll(r.project, r.id); } catch (e) { b.disabled = false; showError(e); } });
    box.append(b);
  }
  for (const sev of SEVERITY) {
    const items = (r.findings || []).filter((f) => f.severity === sev);
    if (!items.length) continue;
    box.append(make('h3', `cr-sev ${SEV_CLASS[sev]}`, `${t(SEVERITY_TEXT[sev])} (${items.length})`));
    const ul = make('ul', 'cr-findings');
    for (const f of items) ul.append(findingCard(f, r));
    box.append(ul);
  }
  const other = (r.findings || []).filter((f) => !SEVERITY.includes(f.severity));
  if (other.length) { const ul = make('ul', 'cr-findings'); for (const f of other) ul.append(findingCard(f, r)); box.append(ul); }
  if (!(r.findings || []).length && r.state !== 'running') box.append(make('p', 'explanation', t('No findings.')));
  if (r.files?.length) { const d = make('details', 'cr-details'); d.append(make('summary', '', t('Files in this review ({n})', { n: r.files.length })), list(r.files.map(fileLine))); box.append(d); }
  if (r.skipped?.length) { const d = make('details', 'cr-details'); d.append(make('summary', '', t('Files that were not sent ({n})', { n: r.skipped.length })), list(r.skipped.map(skippedLine))); box.append(d); }
  $('result-box').classList.remove('hidden');
}

// ---------- history ----------
async function loadHistory() {
  const ul = $('history'), current = listing();
  ul.replaceChildren();
  if (!st.project) return;
  let rows;
  try { rows = (await api('GET', q(st.project, '/reviews')))?.reviews || []; } catch (e) { if (current()) showError(e); return; }
  if (!current()) return;
  ul.replaceChildren();
  if (!rows.length) { ul.append(make('li', 'explanation', t('No reviews yet for this project.'))); return; }
  for (const r of rows) {
    const li = make('li');
    const b = Object.assign(make('button', 'link'), { type: 'button' });
    const verdict = r.state === 'running' ? t('busy') : VERDICT[r.verdict] ? t(VERDICT[r.verdict][1]) : r.result ? t('stopped') : '';
    b.append(make('span', 'name', `${dateTime(r.started)} · ${r.range || ''}`), make('span', 'explanation', [verdict, t('{n} finding(s)', { n: num(r.findings) }), t('{n} ticket(s) made', { n: num(r.tickets) })].filter(Boolean).join(' · ')));
    b.addEventListener('click', () => openReview(st.project, r.id));
    li.append(b);
    ul.append(li);
  }
}

// ---------- start-up ----------
function chooseProject(id) {
  st.project = id; st.versions = null; st.review = null;
  $field('project').value = id;
  stopTimers();
  $('run-box').classList.add('hidden'); $('result-box').classList.add('hidden');
  hideConfirm();
  paintProject();
  loadHistory();
}
async function load() {
  try { st.info = await api('GET', '/api/code-review'); } catch (e) { $('unavailable').textContent = e.status === 403 ? t('Only an admin can use the code review.') : $('unavailable').textContent; $('unavailable').classList.remove('hidden'); if (e.status !== 403) showError(e); return; }
  if (!st.info.available || !st.info.projects?.length) { $('unavailable').classList.remove('hidden'); return; }
  $('cr-main').classList.remove('hidden');
  const sel = $('project');
  sel.replaceChildren(...st.info.projects.map((p) => Object.assign(make('option', '', p.label), { value: p.id })));
  const [fromHash, id] = safeDecode(location.hash.slice(1)).split('/');
  const asked = id && projectById(fromHash) ? { project: fromHash, id } : null;
  const running = !asked && st.info.busy && projectById(st.info.busy.project) ? st.info.busy : null;
  const open = asked || running;
  chooseProject(open ? open.project : projectById(fromHash) ? fromHash : st.info.projects[0].id); // once: twice doubled the history
  if (open) openReview(open.project, open.id, { replace: true });
}

$('project').addEventListener('change', () => chooseProject($field('project').value));
$('scope-kind').addEventListener('change', paintScopeDetail);
for (const kind of ['input', 'change']) $('scope-detail').addEventListener(kind, hideConfirm);
$('consent-allow').addEventListener('click', () => consent(true));
$('consent-withdraw').addEventListener('click', () => consent(false));
$('preview').addEventListener('click', doPreview);
$('start').addEventListener('click', doStart);
$('confirm-cancel').addEventListener('click', hideConfirm);
$('cancel-run').addEventListener('click', cancelRun);
addEventListener('beforeunload', stopTimers);
addEventListener('hashchange', followAddress);

translatePage();
linkNavigation();
linkMenu();
siteReady().finally(load);
