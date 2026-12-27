// "Gemini review" of a work plan (panel part): button, confirmation, progress, round cards (verdict, findings with the
// decision and reason, diff, tokens, restore), the cumulative diff of a series, the "discussion needed" note and the list of
// earlier rounds. The server (lib/gemini-review.js) does the work; this file only shows it. Admin only (the API says 403).
import { api } from './api.js';
import { me } from './me.js';
import { t } from './language.js';
import { lineDiff, compact } from './lines-diff.js';
import { $, $field, dateTime, makeEl as make, elapsedClock as clock, kTokens } from './util.js';
import { safeHtml } from './safe-html.js';
import { registerEscape } from './commands.js';

const POLL_MS = 3000;
let ctx = null; // { st, error, notify, reload } from workplans.js
let info = null; // last status from the server
let timer = null, ticker = null, planName = null;
let drawn = ''; // what the running card on screen was drawn from

const url = (name, rest = '') => `/api/workplan-panel/${encodeURIComponent(name)}/gemini-review${rest}`;

// result/reason of a series → [kind, text]; kind: ok (green), warn (consult), err
const RESULT = {
  'ready/verdict': ['ok', 'Gemini: plan can be carried out without errors (advice of a model, no guarantee).'],
  'adjusted/only-minor': ['ok', 'Only minor points are left; the series stopped. The plan was adjusted.'],
  'adjusted/only-repeats': ['ok', 'Only repeats of points that were rejected with a reason are left; the series stopped.'],
  'adjusted/already-in-plan': ['ok', 'What is left is already in the plan; the series stopped.'],
  'consult/all-rejected': ['warn', 'Discussion needed: Claude rejected all findings, so the plan did not change.'],
  'consult/oscillation': ['warn', 'Discussion needed: the plan returns to an earlier version or does not change (going back and forth).'],
  'consult/token-cap': ['warn', 'Discussion needed: the token limit for Claude in this series was reached.'],
  'consult/rounds-max': ['warn', 'Discussion needed: after the last round there are still real findings. Check them and adjust the plan.'],
  'refused/validation': ['err', 'The change of Claude was refused by the checks; the plan is unchanged. The review is kept.'],
  'refused/masked': ['err', 'The plan contains something that looks like a secret and is not sent.'],
  'stopped/changed-meanwhile': ['warn', 'The plan was changed in the meantime; nothing was saved. Only the review is kept.'],
  'stopped/stop-requested': ['ok', 'Stopped after the round you asked for.'],
  'error/quota': ['err', 'The Gemini quota is used up; try again later.'],
  'error/login': ['err', 'Gemini is not logged in on the server.'],
  'error/timeout': ['err', 'Gemini took too long.'],
  'error/lock-busy': ['err', 'The plan is locked by another action; try again.'],
  'error/no-review': ['err', 'Gemini gave no usable review.'],
  'error/input': ['err', 'The review input could not be made.'],
  'error/scrub-refused': ['err', 'The plan cleaner refused the plan (it looks like it holds a secret).'],
  'error/claude-timeout': ['err', 'Claude took too long to process the review.'],
  'error/claude-error': ['err', 'Claude could not process the review.'],
  'error/claude-invalid': ['err', 'Claude gave an unusable answer; the plan is unchanged.'],
  'error/plan-running': ['err', 'The work plan started running; the review stopped.'],
  'error/internal': ['err', 'Something went wrong in Steward; the plan is unchanged.'],
  'interrupted/restart': ['warn', 'The series was interrupted by a restart of Steward; the plan is as after the last finished round.'],
};
const DECISION_CLASS = { accepted: 'gr-accepted', rejected: 'gr-rejected', partial: 'gr-partial' };
const DECISION = { accepted: 'accepted', rejected: 'rejected', partial: 'partly accepted' };
const OUTCOME = { ready: 'ready', unchanged: 'no change', refused: 'refused', oscillation: 'back and forth', 'changed-meanwhile': 'plan changed meanwhile', skipped: 'not processed', error: 'error', applied: 'plan adjusted' };

function resultOf(s) {
  if (!s || s.state === 'running') return null;
  return RESULT[`${s.result}/${s.reason}`] || (s.result === 'error' ? ['err', 'The review stopped because of an error.'] : ['warn', 'The series stopped.']);
}

// ---------- availability / button ----------
function why(plan) {
  if (!info) return t('Loading...');
  if (info.forbidden) return t('Only an admin can start a Gemini review.');
  if (!info.available) return t('Gemini review is not set up on this server (the gemini-review tool is missing).');
  if (plan.masked) return t('This plan contains something that looks like a secret; it is not sent for review.');
  if (info.running) return t('A review series is running on this plan.');
  if (info.busy) return t('Another plan is being reviewed; one series at a time.');
  if (info.planRunning || plan.status === 'busy') return t('This work plan is running; a review can start when it has ended.');
  if ((plan.lint || []).length) return t('Fix the plan errors first');
  return '';
}
function paintButton(plan) {
  const b = $field('gemini'), reason = why(plan);
  b.disabled = !!reason;
  b.title = reason;
  b.textContent = info?.series && !info.running ? t('🔍 Gemini Review again') : t('🔍 Gemini Review');
  const note = $('gemini-note');
  note.textContent = reason && info ? reason : '';
  note.classList.toggle('hidden', !reason || !info || info.running);
}

// ---------- confirmation ----------
function confirmStart(plan) {
  return new Promise((resolve) => {
    const box = $('gemini-confirm');
    const ok = $('gemini-confirm-ok'), no = $('gemini-confirm-cancel');
    const max = info?.roundsMax || 5;
    // The question names its plan and closes when another one is shown (#854).
    $('gemini-confirm-text').textContent = `${plan} — ` + t('Steward sends a cleaned copy of this plan to Gemini (an external service) and lets Claude adjust the plan on the findings: at most {n} rounds of about 3 minutes, without questions in between. Every change is kept as a version and can be undone. The result is an advice of a model, no guarantee.', { n: max });
    box.classList.remove('hidden'); ok.focus();
    const end = (v) => { box.classList.add('hidden'); ok.onclick = no.onclick = null; resolve(v); };
    ok.onclick = () => end(true); no.onclick = () => end(false);
  });
}
const confirmed = (name) => { try { return localStorage.getItem(`gemini-ok-${name}`) === '1'; } catch { return false; } };

async function start() {
  const plan = ctx.st.plan;
  if (!plan) return;
  if (!confirmed(plan.name)) {
    if (!(await confirmStart(plan.name))) return;
    try { localStorage.setItem(`gemini-ok-${plan.name}`, '1'); } catch { /* no storage */ }
  }
  $field('gemini').disabled = true;
  try { await api('POST', url(plan.name), {}); } catch (e) { ctx.error(e); await refresh(); return; }
  await refresh();
}

// ---------- rendering ----------
function md(target, text) {
  safeHtml(target, text);
  for (const a of target.querySelectorAll('a[href]')) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
}
function diffNode(oldText, newText) {
  const wrap = make('div');
  const d = lineDiff(oldText, newText);
  const away = d.filter((x) => x.s === '-').length, at = d.filter((x) => x.s === '+').length;
  wrap.append(make('p', 'explanation', away || at ? t('{b} line(s) added, {w} removed.', { b: at, w: away }) : t('No difference.')));
  if (!away && !at) return wrap;
  const pre = make('pre', 'wp-diff');
  for (const x of compact(d)) {
    const r = document.createElement('span');
    if (x.s === '…') { r.className = 'wp-d-away-left'; r.textContent = t('… {n} unchanged line(s) …', { n: x.n }); }
    else { r.className = x.s === '+' ? 'wp-d-at' : x.s === '-' ? 'wp-d-away' : 'wp-d-equal'; r.textContent = `${x.s} ${x.r}`; }
    pre.append(r, '\n');
  }
  wrap.append(pre);
  return wrap;
}
function badge(verdict, noVerdict) {
  const ready = verdict === 'READY';
  const b = make('span', `gr-badge ${ready ? 'ok' : 'warn'}`, ready ? t('READY') : t('CHANGES-NEEDED'));
  if (noVerdict) b.title = t('Gemini gave no verdict line; treated as CHANGES-NEEDED.');
  return b;
}
function findings(decisions) {
  if (!decisions?.length) return null;
  const ul = make('ul', 'gr-findings');
  for (const d of decisions) {
    const li = make('li', DECISION_CLASS[d.decision] || '');
    li.append(make('b', null, `${t(DECISION[d.decision] || d.decision)}: `), document.createTextNode(`${d.finding}`));
    if (d.reason) li.append(make('small', 'explanation gr-reason', `${t('Reason')}: ${d.reason}`));
    ul.append(li);
  }
  return ul;
}

async function restore(body, question) {
  if (!confirm(question)) return;
  const name = ctx.st.plan.name;
  try { await api('POST', url(name, '/restore'), body); } catch (e) {
    if (e.status === 409 && /confirm to restore/i.test(e.original) && confirm(t('The plan was changed after the review. Restore anyway? The current version is kept in the versions.'))) {
      try { await api('POST', url(name, '/restore'), { ...body, force: true }); } catch (e2) { ctx.error(e2); return; }
    } else { ctx.error(e); return; }
  }
  ctx.notify('ok', t('Restored; the version from before is kept.'));
  ctx.reload({ keepNotice: true });
}

// One round as a collapsible block; the body (review text, diff) is loaded when it is opened.
function roundBlock(r, { open = false, canRestore = true } = {}) {
  const d = make('details', 'gr-round');
  const sum = make('summary');
  const tm = r.timing;
  sum.append(make('span', null, `${t('Round')} ${r.n} `), badge(r.verdict, r.noVerdict), make('small', 'explanation', ` ${t(OUTCOME[r.outcome] || r.outcome || '')} · ${dateTime(r.at)}${tm?.round_ms != null ? ` · ⏱ ${clock(tm.round_ms)}` : ''}${r.tokens ? ` · ${kTokens(r.tokens)} ${t('tokens')}` : ''}`));
  d.append(sum);
  const body = make('div', 'gr-body');
  d.append(body);
  // #214: where the time of the round went, as text (a tooltip is not visible on a phone). Rounds from before 1.70 have no timing.
  if (tm?.round_ms != null) body.append(make('p', 'explanation gr-timing', tm.claude_ms != null
    ? t('Time: {total} (Gemini {g}, Claude {c})', { total: clock(tm.round_ms), g: clock(tm.gemini_ms), c: clock(tm.claude_ms) })
    : t('Time: {total} (Gemini {g}, no Claude step)', { total: clock(tm.round_ms), g: clock(tm.gemini_ms) })));
  let loaded = false;
  const load = async () => {
    if (loaded) return; loaded = true;
    const f = findings(r.decisions);
    if (f) body.append(make('h4', null, t('Findings and decisions')), f);
    else if (r.verdict === 'READY') body.append(make('p', 'explanation', t('No findings.')));
    if (r.problems?.length) { const p = make('div', 'wp-lint'); p.append(make('b', null, `⚠ ${t('Refused by the checks')}`)); const ul = make('ul'); for (const x of r.problems) ul.append(make('li', null, x)); p.append(ul); body.append(p); }
    if (r.hashAfter) {
      const diffBox = make('div'); body.append(make('h4', null, t('Change in the plan')), diffBox);
      try {
        const [a, b] = await Promise.all([api('GET', url(planName, `/rounds/${r.n}/plan/before`)), api('GET', url(planName, `/rounds/${r.n}/plan/after`))]);
        diffBox.append(diffNode(a.text, b.text));
      } catch (e) { diffBox.append(make('p', 'explanation', e.message)); }
      if (canRestore) {
        const btn = make('button', 'small', t('↶ Restore'));
        btn.type = 'button';
        btn.title = t('Put the plan back as it was before this round');
        btn.addEventListener('click', () => restore({ round: r.n }, t('Restore the plan to before round {n}? The current version is kept in the versions.', { n: r.n })));
        body.append(btn);
      }
    }
    const rev = make('details', 'gr-review'); rev.append(make('summary', null, t('Review of Gemini')));
    const rb = make('div', 'gr-md', t('Loading...')); rev.append(rb); body.append(rev);
    rev.addEventListener('toggle', async () => {
      if (!rev.open || rev.dataset.done) return; rev.dataset.done = '1';
      try { md(rb, (await api('GET', url(planName, `/rounds/${r.n}`))).text); } catch (e) { rb.textContent = e.message; }
    });
  };
  d.addEventListener('toggle', () => { if (d.open) load(); });
  if (open) { d.open = true; load(); }
  return d;
}

// progress while running
function progressPart(card, s, mine, plan) {
  const prog = make('div', 'gr-progress'); prog.setAttribute('role', 'status');
  const inGemini = s.round > mine.length;
  const line = make('p'); line.dataset.start = String(s.started);
  prog.append(line);
  card.append(prog);
  const paint = () => { line.textContent = t('Round {n} of {m}: {step} · {time}', { n: s.round || 1, m: s.roundsMax, step: info.stopping ? t('stopping after this round') : inGemini ? t('Gemini is reviewing the plan') : t('Claude is processing the review'), time: clock(Date.now() - s.started) }); };
  paint(); clearInterval(ticker); ticker = setInterval(paint, 1000);
  const stop = make('button', 'small', info.stopping ? t('Stopping…') : t('Stop after this round')); stop.type = 'button'; stop.disabled = !!info.stopping;
  stop.addEventListener('click', async () => { try { await api('POST', url(plan.name, '/stop'), {}); } catch (e) { ctx.error(e); } refresh(); });
  card.append(stop);
  if (s.warning === 'may-be-stuck') card.append(make('p', 'gr-note warn', `⚠ ${t('From round 4 on: this may be going nowhere.')}`));
}

// the result line when done
function resultPart(card, s) {
  clearInterval(ticker);
  const res = resultOf(s);
  if (res) card.append(make('p', `gr-note ${res[0]}`, `${res[0] === 'ok' ? '✓' : res[0] === 'warn' ? '⚠' : '✗'} ${t(res[1])}${s.result === 'ready' ? ` (${t('round {n}', { n: s.round })}, ${dateTime(info.rounds.at(-1)?.at || s.ended)})` : ''}`));
  if (info.stale) card.append(make('p', 'gr-note warn', `⚠ ${t('The plan was changed after this review; a new review always looks at the current version.')}`));
}

function statusPart(card, s, mine, plan) {
  if (info.running) progressPart(card, s, mine, plan);
  else resultPart(card, s);
}

// overleg nodig: open findings of the last round
function consultPart(card, s, mine) {
  if (!info.running && s.result === 'consult') {
    const last = mine.at(-1);
    const open = (last?.decisions || []).filter((d) => d.decision !== 'accepted');
    const f = findings(open.length ? open : last?.decisions);
    if (f) card.append(make('h4', null, t('Open findings and my judgement')), f);
    card.append(make('p', 'explanation', t('Discuss this with Claude in the main chat, adjust the plan by hand, or start a new series.')));
  }
}

// cumulative diff + restore of the series
function cumulativePart(card, mine, plan) {
  if (info.before && mine.some((r) => r.hashAfter)) {
    const cum = make('details', 'gr-round'); cum.append(make('summary', null, t('All changes of this series (before ↔ now)')));
    const cb = make('div', 'gr-body'); cum.append(cb);
    cum.addEventListener('toggle', async () => {
      if (!cum.open || cum.dataset.done) return; cum.dataset.done = '1';
      try { const b = await api('GET', url(planName, '/before')); cb.append(diffNode(b.text, plan.text)); } catch (e) { cb.append(make('p', 'explanation', e.message)); return; }
      if (!info.running) {
        const btn = make('button', 'small', t('↶ Restore to before the series')); btn.type = 'button';
        btn.addEventListener('click', () => restore({}, t('Restore the plan to before this whole series? The current version is kept in the versions.')));
        cb.append(btn);
      }
    });
    card.append(cum);
  }
}

function render() {
  const box = $('gemini-box');
  const plan = ctx.st.plan;
  box.replaceChildren();
  paintButton(plan);
  if (!info || info.forbidden || !info.available) { box.classList.add('hidden'); return; }
  const s = info.series;
  if (!s) { box.classList.add('hidden'); return; }
  box.classList.remove('hidden');
  const card = make('div', 'gr-card');
  card.append(make('h3', null, t('Gemini Review')));
  const mine = (info.rounds || []).filter((r) => r.series === s.id);
  statusPart(card, s, mine, plan);
  const tokens = s.tokens ? `${kTokens(s.tokens)} / ${kTokens(s.tokenCap)} ${t('Claude tokens')}` : '';
  card.append(make('p', 'explanation', [t('{n} round(s)', { n: s.round }), tokens, dateTime(s.started)].filter(Boolean).join(' · ')));
  consultPart(card, s, mine);
  cumulativePart(card, mine, plan);
  box.append(card);
  // rounds
  const list = make('div', 'gr-rounds');
  mine.slice().reverse().forEach((r, i) => { list.append(roundBlock(r, { open: i === 0 && !info.running, canRestore: !info.running })); });
  box.append(list);
  const older = (info.rounds || []).filter((r) => r.series !== s.id);
  if (older.length) {
    const d = make('details', 'gr-older'); d.append(make('summary', null, t('Earlier rounds ({n})', { n: older.length })));
    for (const r of older.slice().reverse()) d.append(roundBlock(r, { canRestore: !info.running }));
    box.append(d);
  }
}

// ---------- loading ----------
// The status is for admins only: nobody else asks for it (#860).
const statusOf = async (name) => ((await me()).role === 'user' ? { forbidden: true, available: false } : api('GET', url(name)));
async function refresh() {
  clearTimeout(timer);
  const plan = ctx.st.plan;
  if (!plan || plan.name !== planName) return;
  const was = info?.running;
  let got;
  try { got = await statusOf(plan.name); } catch (e) {
    if (plan.name !== planName) return;
    // A restart or a dropped network is not the end of the series: keep what there is and ask again (#441).
    if (e.status !== 403 && e.status !== 404) {
      if (e.status === 401) ctx.error(e);
      timer = setTimeout(refresh, POLL_MS);
      return;
    }
    got = { forbidden: e.status === 403, available: false };
  }
  if (plan.name !== planName) return;
  info = got;
  if (was && !info.running) { // the plan was adjusted: show it like always, unless typed text would be lost
    if (!ctx.st.dirty) { ctx.reload(); return; }
    ctx.notify('info', t('The plan was changed by the review; your text is kept. Reload to see it.'));
  }
  // While a series runs only the clock moves: rebuilding would close the rounds opened by hand (#604).
  const now = info.running ? JSON.stringify([plan.name, info.stopping, info.rounds?.length, info.series?.id, info.series?.round, info.series?.tokens, info.series?.warning]) : '';
  if (!now || now !== drawn) render();
  drawn = now;
  if (info.running) timer = setTimeout(refresh, POLL_MS);
}

export function initGemini(context) {
  ctx = context;
  $('gemini').addEventListener('click', start);
  // Escape closes the question and nothing else (#444).
  registerEscape('dialogs', () => !$('gemini-confirm').classList.contains('hidden'), () => $('gemini-confirm-cancel').click());
}
export function showGemini(plan, box = '') {
  if (box && box !== 'edit' && box !== 'difference') return;
  clearTimeout(timer); clearInterval(ticker);
  if (plan.name !== planName) closeQuestion();
  planName = plan.name;
  info = null; drawn = '';
  $('gemini-box').classList.add('hidden');
  $field('gemini').disabled = true;
  refresh();
}
const closeQuestion = () => { if (!$('gemini-confirm').classList.contains('hidden')) $('gemini-confirm-cancel').click(); };
export function hideGemini() { clearTimeout(timer); clearInterval(ticker); closeQuestion(); planName = null; }
