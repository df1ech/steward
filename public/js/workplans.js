// Work plan panel: read plans from the work plans folder (formatted,
// with a status dot per item and a link to the subchat), edit them, show the difference with a previous version and
// start them via the existing flow (new work plan chat with the 🔐 access popup). Address: #<name>, #<name>/edit, #<name>/difference.
import { api, notification, notLoggedIn } from './api.js';
import { t, tv, translatePage } from './language.js';
import { linkNavigation } from './back.js';
import { linkMenu } from './menu.js';
import { lineDiff, compact } from './lines-diff.js';
import { initGemini, showGemini, hideGemini } from './gemini-review.js';
import { $, $field, dateTime, fillList, latest, listEntry, safeDecode } from './util.js';
import { guardEdits, leaveOk } from './edit-guard.js';
import { stepper } from './stepper.js';
import { renderBoard, watchBoard } from './wp-board.js';
import { pendingNow } from './bell.js';
import { safeHtml } from './safe-html.js';
import { siteReady } from './page-start.js';

// editing: which plan (and which state of it) the text in the editor was taken from.
const st = { plans: [], plan: null, dirty: false, board: false, editing: null, keepNotice: false };
const opening = latest(), comparing = latest();
const STATE = { 'not-started': 'not started', busy: 'busy', done: 'ready', error: '✗' };
const POINT_STATE = { done: 'ready', busy: 'busy', error: 'failed or stopped', open: 'open' };
const OUTCOME = { failed: 'did not work', stopped: 'stopped', aborted: 'aborted' };

function stateText(p) {
  if (p.status === 'error') return `✗ ${t(OUTCOME[p.runStatus] || 'did not work')}`;
  return t(STATE[p.status] || 'not started');
}
function error(e) {
  if (notLoggedIn(e)) { location.href = '/login'; return; }
  notification($('notification'), 'error', e.message);
}

// ---------- list ----------
async function loadList() {
  try { st.plans = (await api('GET', '/api/workplan-panel'))?.plans || []; } catch (e) { error(e); return; }
  showList();
}
function showList() {
  fillList(st.plans, (p) => {
    const dot = document.createElement('span'); dot.className = `wp-dot ${p.status}`; dot.title = stateText(p);
    const detail = [p.name, stateText(p), t('{k} of {n} points ✓', { k: p.ready, n: p.points }), dateTime(p.changed)].join(' · ');
    const li = listEntry([dot, p.title], detail, p.name);
    if (p.points) li.querySelector('button').append(stepper(p.points, [], p.readyNumbers || [], []));
    return li;
  });
}

// ---------- one plan ----------
function showPart(box) { // 'list' | 'plan' | 'edit' | 'difference'
  $('list-box').classList.toggle('hidden', box !== 'list');
  $('plan-box').classList.toggle('hidden', box === 'list');
  $('format').classList.toggle('hidden', box !== 'plan' || st.board);
  $('board').classList.toggle('hidden', box !== 'plan' || !st.board);
  $('edit-box').classList.toggle('hidden', box !== 'edit');
  $('difference-box').classList.toggle('hidden', box !== 'difference');
  $('gemini-area').classList.toggle('hidden', box !== 'plan');
  for (const id of ['edit', 'difference']) $(id).classList.toggle('active', box === id);
  globalThis.scrollTo?.(0, 0);
}

// Same formatting as the chat (safe-html.js + highlight.js); the checklist items get a status dot and a subchat link.
function format(el, plan) {
  safeHtml(el, plan.text, undefined, { breaks: true }); // Model:, Na:, Last: each on a line (#646)
  for (const code of el.querySelectorAll('pre > code')) { try { window.hljs.highlightElement(code); } catch { /* unknown language */ } }
  for (const a of el.querySelectorAll('a[href]')) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
  // The server counts items like the runner (lib/werkplan.js: "- [ ]" with at most 3 spaces of indentation); the formatting may
  // contain more deeply nested boxes. Therefore match on order and on the start of the text.
  const norm = (s) => String(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const ownText = (li) => { const k = li.cloneNode(true); k.querySelectorAll('ul, ol').forEach((x) => x.remove()); return norm(k.textContent); };
  const items = [...el.querySelectorAll('li')].filter((li) => li.querySelector(':scope > input[type=checkbox], :scope > p > input[type=checkbox]'));
  let i = 0;
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: recorded debt from before the lint gate (#469); only shrink
  items.forEach((li) => {
    const p = plan.points[i];
    if (!p) return;
    const a = ownText(li), b = norm(p.title), n = Math.min(16, a.length, b.length);
    if (!n || a.slice(0, n) !== b.slice(0, n)) return;
    i++;
    const box = li.querySelector('input[type=checkbox]');
    const dot = document.createElement('span');
    dot.className = `wp-dot ${p.state}`;
    dot.title = [t(POINT_STATE[p.state] || 'open'), p.rule].filter(Boolean).join(': ');
    dot.setAttribute('aria-label', t(POINT_STATE[p.state] || 'open'));
    box.replaceWith(dot);
    li.classList.add('wp-point');
    if (p.sub) {
      const a = document.createElement('a');
      a.href = `/#g=${encodeURIComponent(p.sub)}`; a.className = 'wp-sub'; a.textContent = t('↗ sub-chat');
      a.title = t('Open the sub-chat of this item');
      (li.querySelector(':scope > p') || li).append(' ', a);
    }
    if (p.rule && p.state !== 'open') {
      const r = document.createElement('small'); r.className = 'explanation wp-rule'; r.textContent = p.ruleV ? tv(p.ruleV) : p.rule;
      (li.querySelector(':scope > p') || li).append(r);
    }
    if (p.peak) (li.querySelector(':scope > p') || li).append(' ', contextLabel(p));
    // A forced model/effort (#307) and the warnings of an invalid Model/Effort line (the item then stays on auto).
    if (p.force) {
      const f = document.createElement('small'); f.className = 'explanation wp-force';
      f.textContent = `🧠 ${t('Model: {m}', { m: p.force })}${p.forceWhy ? ` – ${p.forceWhy}` : ''}`; f.title = t('Forced by the plan (Model/Effort line); never lowered');
      (li.querySelector(':scope > p') || li).append(f);
    }
    if (p.proposal) {
      const f = document.createElement('small'); f.className = 'explanation wp-force';
      f.textContent = `💡 ${t('proposal: {m}', { m: p.proposal })}${p.proposalWhy ? ` – ${p.proposalWhy}` : ''}`; f.title = t('Not approved: this item runs on auto');
      (li.querySelector(':scope > p') || li).append(f);
    }
    for (const w of p.forceWarnings || []) {
      const f = document.createElement('small'); f.className = 'explanation wp-force warning'; f.textContent = `⚠ ${tv(w)}`;
      (li.querySelector(':scope > p') || li).append(f);
    }
  });
}

// plan lint errors above the plan; starting is blocked until the plan is correct.
function showLint(el, lint) {
  if (!lint.length) return;
  const box = document.createElement('div'); box.className = 'wp-lint';
  const h = document.createElement('b'); h.textContent = `⚠ ${t('This plan has errors; it cannot be started until they are fixed')}`;
  const ul = document.createElement('ul');
  for (const e of lint) { const li = document.createElement('li'); li.textContent = e.point ? `${t('item')} ${e.point}: ${e.message}` : e.message; ul.append(li); }
  box.append(h, ul);
  el.prepend(box);
}

// Items whose result Steward will not verify itself: no "Check:" line, or one for another machine. A quiet line, no error.
const CHECK_TEXT = { none: 'Items without a "Check:" line, so Steward cannot verify their result itself: {l}', skipped: 'Items whose "Check:" will be skipped (another machine is not supported yet): {l}' };
function showChecks(el, checks = []) {
  for (const kind of ['none', 'skipped']) {
    const l = checks.filter((c) => c.kind === kind).map((c) => c.point).join(', ');
    if (!l) continue;
    const p = document.createElement('p'); p.className = 'explanation wp-checks'; p.textContent = `ℹ ${t(CHECK_TEXT[kind], { l })}`;
    el.prepend(p);
  }
}

// peak context and the number of compactions per item; above 200k the load estimate is too low.
const PEAK_TE_HIGH = 200_000;
function contextLabel(p) {
  const s = document.createElement('small'); s.className = 'wp-ctx';
  const share = [t('peak {k}k', { k: Math.round(p.peak / 1000) })];
  if (p.compacts) share.push(t('{n}× compacted', { n: p.compacts }));
  s.textContent = share.join(' · ');
  s.title = t('Highest context of this item (input + cache) and how often the sub-chat was compacted');
  if (p.peak > PEAK_TE_HIGH) {
    const w = document.createElement('b'); w.className = 'wp-te-low'; w.textContent = ` · ⚠ ${t('load estimate too low')}`;
    w.title = t('The context went above 200k: estimate this kind of item heavier next time or split it');
    s.append(w);
  }
  return s;
}

// Addresses bookmarked with the Dutch box names still open the same box.
const OLD_BOX = { bewerk: 'edit', verschil: 'difference' };
// A plan that could not be opened leaves nothing of the previous one behind that could still be started (#603).
function openFailed(e) {
  st.plan = null; hideGemini();
  $('info').textContent = ''; showPart('plan'); $('format').replaceChildren(); $('board').replaceChildren();
  for (const id of ['start', 'edit', 'difference', 'gemini']) $field(id).disabled = true;
  $('main-conversation').classList.add('hidden');
  error(e);
}
async function openPlan(address) {
  const current = opening();
  const keep = st.keepNotice; st.keepNotice = false; // the message of the action that led here stays (#445)
  const [namePart, part = ''] = address.split('/');
  const box = OLD_BOX[part] || part;
  const name = safeDecode(namePart || '');
  if (!keep) notification($('notification'), '', '');
  if (!name) { st.plan = null; hideGemini(); showPart('list'); loadList(); return; }
  if (!st.plan || st.plan.name !== name || !box) {
    $('title').textContent = name; $('info').textContent = t('Loading...');
    // Under the title of another plan nothing of the previous one can be started (#713).
    if (st.plan && st.plan.name !== name) { st.plan = null; hideGemini(); for (const id of ['start', 'edit', 'difference', 'gemini']) $field(id).disabled = true; }
    let got;
    try { got = await api('GET', `/api/workplan-panel/${encodeURIComponent(name)}`); } catch (e) { if (current()) openFailed(e); return; }
    if (!current()) return;
    st.plan = got;
  }
  showHead(st.plan);
  showGemini(st.plan, box);
  showBody(st.plan, box);
}
// Title, the line under it and which buttons work.
function showHead(p) {
  $('title').textContent = p.title;
  const ready = p.points.filter((x) => x.ready).length;
  $('info').textContent = [p.name, stateText(p), t('{k} of {n} points ✓', { k: ready, n: p.points.length }), t('modified {t}', { t: dateTime(p.changed) }),
    p.masked ? t('masked: contains something that looks like a secret, read only') : ''].filter(Boolean).join(' · ');
  $('main-conversation').classList.toggle('hidden', !p.parent);
  if (p.parent) /** @type {HTMLAnchorElement} */ ($('main-conversation')).href = `/#g=${encodeURIComponent(p.parent)}`;
  $field('edit').disabled = p.masked;
  $field('difference').disabled = !p.versions.length;
  $('difference').title = p.versions.length ? '' : t('No previous version yet (one is made the first time you save).');
  const lint = p.lint || [];
  $field('start').disabled = starting || !p.points.some((x) => !x.ready) || lint.length > 0 || p.status === 'busy';
  $('start').title = lint.length ? t('Fix the plan errors first') : '';
}
// The editor, the difference or the plan itself.
function showBody(p, box) {
  if (box === 'edit' && !p.masked) {
    if (!st.dirty || st.editing?.name !== p.name) {
      $field('text').value = p.text; st.dirty = false;
      st.editing = { name: p.name, changed: p.changed };
    }
    showPart('edit'); $('text').focus();
  } else if (box === 'difference' && p.versions.length) {
    showPart('difference'); fillVersions(); showDifference();
  } else {
    format($('format'), p); showChecks($('format'), p.checks); showLint($('format'), p.lint || []); showPart('plan'); showBoard();
  }
}

// ---------- difference ----------
function versionLabel(v) { // <ISO stamp with - for : and .>.md → local time
  const m = v.match(/^(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)-(\d+)Z\.md$/);
  return m ? dateTime(Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`)) : v;
}
function fillVersions() {
  const sel = /** @type {HTMLSelectElement} */ ($('version')), old = sel.value;
  sel.replaceChildren(...st.plan.versions.map((v, i) => Object.assign(document.createElement('option'), { value: v, textContent: i ? versionLabel(v) : `${versionLabel(v)} (${t('previous version')})` })));
  if (st.plan.versions.includes(old)) sel.value = old;
}
async function showDifference() {
  const current = comparing(), name = st.plan.name;
  const v = $field('version').value;
  const pre = $('diff'); pre.replaceChildren(); $('difference-info').textContent = t('Loading...');
  let r;
  try { r = await api('GET', `/api/workplan-panel/${encodeURIComponent(st.plan.name)}/versions/${encodeURIComponent(v)}`); } catch (e) { if (current()) { $('difference-info').textContent = ''; error(e); } return; }
  if (!current() || st.plan?.name !== name) return; // back to the list meanwhile (#861)
  pre.replaceChildren();
  const diff = lineDiff(r.text, st.plan.text);
  const away = diff.filter((d) => d.s === '-').length, at = diff.filter((d) => d.s === '+').length;
  $('difference-info').textContent = away || at ? t('{b} line(s) added, {w} removed compared with {v}.', { b: at, w: away, v: versionLabel(v) }) : t('No difference from this version.');
  for (const d of compact(diff)) {
    const rule = document.createElement('span');
    if (d.s === '…') { rule.className = 'wp-d-away-left'; rule.textContent = t('… {n} unchanged line(s) …', { n: d.n }); }
    else { rule.className = d.s === '+' ? 'wp-d-at' : d.s === '-' ? 'wp-d-away' : 'wp-d-equal'; rule.textContent = `${d.s} ${d.r}`; }
    pre.append(rule, '\n');
  }
}

// ---------- actions ----------
async function savePlan() {
  const editing = st.editing;
  if (!editing || $field('save').disabled) return; // also for Ctrl+S while a save is under way
  $field('save').disabled = true;
  const sent = $field('text').value, at = location.hash;
  try {
    // The name and the time of the text in the editor, not of a plan the board has fetched again since (#332).
    const r = await api('PUT', `/api/workplan-panel/${encodeURIComponent(editing.name)}`, { text: sent, changed: editing.changed });
    if (location.hash === at && st.editing === editing && $field('text').value !== sent) {
      // Typed on while saving (#709): stay in the editor, the next save builds on what was just written.
      editing.changed = r.changed; st.dirty = true; $field('save').disabled = false;
      notification($('notification'), 'ok', t('Saved; what you typed since is not saved yet.'));
      return;
    }
    st.dirty = false; st.editing = null;
    notification($('notification'), 'ok', r.unchanged ? t('Nothing changed.') : t('Saved; the previous version is kept.'));
    if (location.hash !== at) { $field('save').disabled = false; return; } // moved on meanwhile: stay there
    st.plan = null; st.keepNotice = true;
    location.hash = encodeURIComponent(r.name);
  } catch (e) { error(e); }
  $field('save').disabled = false;
}
let starting = false; // a board refresh must not open the Start button again while the start runs
async function start() {
  if (!st.plan || starting) return;
  if (st.plan.status === 'busy' && !confirm(t('This work plan is already running. Open a new work plan chat anyway?'))) return;
  $field('start').disabled = true; starting = true;
  try {
    const r = await api('POST', `/api/workplan-panel/${encodeURIComponent(st.plan.name)}/start`, {});
    st.dirty = false;
    location.href = `/#g=${encodeURIComponent(r.id)}`; // that is where the 🔐 access popup comes; only after that choice does the plan start
  } catch (e) { error(e); $field('start').disabled = false; }
  starting = false;
}
const to = (box) => { if (st.plan) location.hash = `${encodeURIComponent(st.plan.name)}${box ? `/${box}` : ''}`; };

initGemini({ st, error, notify: (kind, text) => notification($('notification'), kind, text), reload: ({ keepNotice = false } = {}) => { st.dirty = false; st.plan = null; st.keepNotice = keepNotice; openPlan(location.hash.slice(1)); } });
$('to-list').addEventListener('click', () => { if (leaveOk(st.dirty)) { st.dirty = false; location.hash = ''; } });
$('edit').addEventListener('click', () => to('edit'));
$('difference').addEventListener('click', () => { if (leaveOk(st.dirty)) { st.dirty = false; to('difference'); } });
$('reload').addEventListener('click', () => { if (leaveOk(st.dirty)) { st.dirty = false; st.plan = null; openPlan(location.hash.slice(1)); } });
$('cancel').addEventListener('click', () => { if (leaveOk(st.dirty)) { st.dirty = false; to(''); } });
$('save').addEventListener('click', savePlan);
$('start').addEventListener('click', start);
// Board (#157): the same plan as cards per state, kept current by the event stream of the bell.
function showBoard() { if (st.plan) renderBoard($('board'), st.plan, pendingNow()); }
// A refresh writes head and board together, and only for the plan that is still the open one (#713).
const boardTurn = latest();
async function refreshBoard() {
  const name = st.plan?.name;
  if (!name) return;
  const current = boardTurn();
  let got;
  try { got = await api('GET', `/api/workplan-panel/${encodeURIComponent(name)}`); } catch { return; }
  if (!current() || st.plan?.name !== name) return;
  st.plan = got;
  showHead(got); showBoard();
}
$('board-toggle').addEventListener('click', () => {
  st.board = !st.board; $('board-toggle').setAttribute('aria-pressed', String(st.board));
  if (!$('edit-box').classList.contains('hidden') || !$('difference-box').classList.contains('hidden')) return; // only in the plan view
  showPart('plan'); if (st.board) refreshBoard();
});
watchBoard(() => st.board && !$('board').classList.contains('hidden'), refreshBoard); // never while editing (#332)
$('version').addEventListener('change', showDifference);
$('filter').addEventListener('input', showList);
$('text').addEventListener('input', () => { st.dirty = true; });
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && !$('edit-box').classList.contains('hidden')) { e.preventDefault(); savePlan(); }
});
addEventListener('beforeunload', (e) => { if (st.dirty) e.preventDefault(); });
guardEdits(() => st.dirty, () => { st.dirty = false; });
addEventListener('hashchange', () => openPlan(location.hash.slice(1)));

translatePage();
linkNavigation();
linkMenu();
siteReady()
  .finally(() => openPlan(location.hash.slice(1)));
