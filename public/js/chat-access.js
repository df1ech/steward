// Access popup at work plan start and when the limit plan applies.
import { api } from './api.js';
import { t, tv, loc } from './language.js';
import { $, $field, DEFAULT_LEVEL, PANEL, errorText, hourMin, k, noButtonFocus, onlyMouse, seenList, showError, st } from './chat-core.js';
import { planWarning } from './chat-permission.js';
import { site } from './site.js';
import { EFFORT_NAMES } from './shared-values.js';

// Access popup at "▶ Start work plan" and after WERKPLAN-START (rules per machine before the start).
const STATES = ['ask', 'read', 'free'];
const STATE_TEXT = { ask: 'ask', read: 'read-only', free: 'free' };
const ACCESS_CHOICES = [['step', '🙋 Ask per step', 'As now: the permission dialog for every action'],
  ['all', '✅ Everything the plan needs', 'Every machine in the plan on allowed'],
  ['tuned', '🎚 Fine-tune', 'Choose per machine: ask, read-only or allowed']];
// The permission level of the main chat, which every item takes over (#309): always shown, preset to what the chat has. A
// plan file can ask for a level ("Level:" header): a stricter one is preset, a looser one is only named.
const LEVELS = [['ask', 'Strict'], ['read', 'Reading free'], ['all', 'Everything free']];
const LEVEL_NOTE = { ask: 'Every action asks, except on machines you free below.', read: 'Actions that only read run without asking; the rest asks, except on machines you free below.' };
const levelRank = (l) => LEVELS.findIndex(([k]) => k === l); // plan mode (-1) counts as Strict
const levelName = (l) => t(LEVELS[Math.max(0, levelRank(l))][1]);
let access = null;
const isUser = () => document.body.dataset.role === 'user'; // a user gets read at most, never free (#63)
export async function accessWindow(name, notice = '') {
  if ($('access').dataset.busy) return; // a start is under way: its window stays
  const conversation = st.conversation;
  let info;
  try { info = await api('GET', `/api/workplans/${encodeURIComponent(name)}`); } catch (x) { showError(x); return; }
  if (st.conversation !== conversation) return;
  const m = info.machines || { machines: [], estimated: false };
  const own = Math.max(0, levelRank(st.level)), asked = levelRank(info.level);
  const level = LEVELS[asked >= 0 && asked < own ? asked : own][0];
  access = { name, conversation, hash: info.hash, m, level, asks: asked > own ? info.level : null, unattended: info.unattended === true, choice: 'step', states: new Map(m.machines.filter((x) => x.known).map((x) => [x.name, isUser() ? 'read' : 'free'])) };
  $('access-notification').textContent = notice; setStarting(false);
  /** @type {HTMLInputElement} */ ($('access-rem')).checked = false; // Stop at 2× the estimate is off by default
  showLimitPlan(info.limit);
  showModels(info.points || []);
  showAccess();
  $('access').classList.remove('hidden');
  behind(true);
  noButtonFocus();
}
// What is still left next to the plan's estimate (Totaal × measured factor). Only a warning.
function showLimitPlan(l) {
  const el = $('access-limit');
  el.classList.toggle('hidden', !l); el.classList.toggle('warning', !!l?.warning);
  if (!l) { el.textContent = ''; return; }
  const share = [t('Plan: ~{s} × factor {f} ({n} measurements) ≈ {d} needed.', { s: k(l.estimate), f: l.factor.toLocaleString(loc()), n: l.measurements, d: k(l.needed) })];
  for (const v of l.windows || []) {
    const name = t(v.win === 'five_hour' ? '5-hour limit' : 'weekly limit');
    if (v.pct == null) { share.push(t('{v}: unknown.', { v: name })); continue; }
    const reset = v.reset ? (v.win === 'five_hour' ? hourMin(v.reset) : new Date(v.reset).toLocaleString(loc(), { weekday: 'short', hour: '2-digit', minute: '2-digit' })) : '?';
    share.push(v.over == null
      ? t('{v}: {p}% used (resets {r}); Steward does not yet know how many tokens that is.', { v: name, p: v.pct.toLocaleString(loc()), r: reset })
      : t('{v}: {p}% used, ≈ {o} left (resets {r}).', { v: name, p: v.pct.toLocaleString(loc()), o: k(v.over), r: reset }));
  }
  if (l.warning) share.unshift(t('⚠ Probably not enough left: points may hit the limit halfway.'));
  el.textContent = share.join(' ');
}
// Model and effort per open item (#307): default = the plan's approved Model/Effort line, otherwise auto ('' = auto). A
// line that is not approved (#923) is only shown as text.
const option = (value, text, chosen) => Object.assign(document.createElement('option'), { value, textContent: text, selected: value === chosen });
// The model of the plan stays visible (and is what is sent) also when the list of models did not come in (#598).
const unlisted = (now) => (!now || site.models.some((m) => m.selectable && m.id === now) ? [] : [option(now, now, now)]);
function modelSelect(p, now, set) {
  const sel = document.createElement('select'); sel.setAttribute('aria-label', t('Model for item {p}', { p: p.number })); sel.dataset.item = String(p.number); sel.dataset.kind = 'model';
  sel.append(option('', t('auto'), now), ...site.models.filter((m) => m.selectable).map((m) => option(m.id, m.label, now)), ...unlisted(now));
  sel.addEventListener('change', () => set(sel.value));
  return sel;
}
function effortSelect(p, now, set) {
  const sel = document.createElement('select'); sel.setAttribute('aria-label', t('Effort for item {p}', { p: p.number })); sel.dataset.item = String(p.number); sel.dataset.kind = 'effort';
  sel.append(option('', t('auto'), now), ...Object.entries(EFFORT_NAMES).map(([v, text]) => option(v, t(text), now)));
  sel.addEventListener('change', () => set(sel.value));
  return sel;
}
// The third column (#1034): what auto chooses, computed by the server with the same function as the runner. The rules are
// not repeated here; a changed list asks the server what would then run.
const choiceName = (k) => [k.label, k.effort && effortName(k.effort)].filter(Boolean).join(' · ');
// The reasons come from the server in English; fixed ones are translated, also with a remark behind them. Those that
// lib/auto.js puts together are listed here, so that their translation has a key in the code.
const COMPOSED_REASONS = ['load line: small', 'load line: medium', 'load line: large', '(week ahead of schedule: Sonnet instead of Opus)'];
void COMPOSED_REASONS; // only there for the translation keys
const whyText = (why) => String(why || '').split(/ (?=\(week ahead)/).map((part) => t(part)).join(' ');
function choiceCells(p, choice) {
  const cell = Object.assign(document.createElement('div'), { className: 'access-auto' });
  const runs = Object.assign(document.createElement('small'), { className: 'access-runs hidden' });
  runs.setAttribute('role', 'status');
  cell.append(Object.assign(document.createElement('span'), { className: 'access-auto-label', textContent: `${t('Auto chooses')}: ` }),
    Object.assign(document.createElement('strong'), { textContent: p.auto ? choiceName(p.auto) : t('unknown') }),
    Object.assign(document.createElement('small'), { textContent: whyText(p.auto?.why) }));
  let asked = 0;
  const show = (text) => { runs.textContent = text; runs.classList.toggle('hidden', !text); };
  const update = async () => {
    const mine = ++asked, own = !!(choice.model || choice.effort);
    cell.classList.toggle('muted', own);
    if (!own) return show('');
    let k = `${choice.model}|${choice.effort}` === choice.was ? p.planned : null;
    if (!k) {
      show(`${t('Will run')}: …`);
      try { k = (await api('POST', `/api/workplans/${encodeURIComponent(access.name)}/preview`, { item: p.number, model: choice.model, effort: choice.effort })).runs; } catch { k = null; }
    }
    if (mine === asked) show(`${t('Will run')}: ${k?.label ? choiceName(k) : t('unknown')}`);
  };
  return { cell, runs, update };
}
const TITLE_CHARS = 90;
function shortTitle(text) {
  const line = String(text || '').split('\n')[0].replace(/^\s*\d+[.)]\s+/, '');
  return line.length <= TITLE_CHARS ? line : `${line.slice(0, TITLE_CHARS).replace(/\s+\S*$/, '')}…`;
}
const modelName = (id) => site.models.find((m) => m.id === id)?.label || id;
const effortName = (e) => t(EFFORT_NAMES[e] || e);
function proposalText(f) {
  const what = [f.model ? modelName(f.model) : t('auto'), f.effort && effortName(f.effort)].filter(Boolean).join(' · ');
  return `💡 ${t('proposal: {m}', { m: what })}${f.why ? ` – ${f.why}` : ''} (${t('Not approved: this item runs on auto')})`;
}
function showModels(points) {
  const open = points.map((p, i) => ({ ...p, number: i + 1 })).filter((p) => !p.ready);
  access.models = new Map(open.map((p) => { const model = p.force?.model || '', effort = p.force?.effort || ''; return [p.number, { model, effort, was: `${model}|${effort}` }]; }));
  const box = /** @type {HTMLDetailsElement} */ ($('access-models'));
  box.classList.toggle('hidden', !open.length);
  box.open = open.some((p) => p.force || p.proposal || p.forceWarnings?.length);
  const head = Object.assign(document.createElement('div'), { className: 'access-model-head' });
  head.setAttribute('aria-hidden', 'true'); // every list and cell names itself
  head.append(...['Auto chooses', 'Model', 'Effort'].map((x) => Object.assign(document.createElement('span'), { textContent: t(x) })));
  const note = Object.assign(document.createElement('p'), { className: 'sub access-preview-note', textContent: t('Auto is a preview: a usage limit or a failed attempt during the run can still change it.') });
  $('access-model-rows').replaceChildren(note, head, ...open.map((p) => {
    const r = document.createElement('div'); r.className = 'access-model-row'; r.dataset.item = String(p.number);
    const choice = access.models.get(p.number);
    const name = Object.assign(document.createElement('div'), { className: 'name', textContent: `${t('Item {p}', { p: p.number })}: ${shortTitle(p.text)}` });
    const { cell, runs, update } = choiceCells(p, choice);
    r.append(name, cell, modelSelect(p, choice.model, (v) => { choice.model = v; update(); }), effortSelect(p, choice.effort, (v) => { choice.effort = v; update(); }), runs);
    if (p.force?.why) r.append(Object.assign(document.createElement('small'), { textContent: t('plan: {m}', { m: p.force.why }) }));
    if (p.proposal) r.append(Object.assign(document.createElement('small'), { className: 'access-proposal', textContent: proposalText(p.proposal) }));
    for (const w of p.forceWarnings || []) r.append(Object.assign(document.createElement('small'), { className: 'warning', textContent: `⚠ ${tv(w)}` }));
    update();
    return r;
  }));
}
// The page behind the start popup takes no focus (#641); the permission window and the toasts lie outside these two.
const behind = (on) => { for (const id of ['sidebar', 'main']) $(id).inert = on; };
function closeAccess() { setStarting(false); $('access').classList.add('hidden'); access = null; behind(false); }
// While the start runs the window cannot be closed: closing it would not stop the start (#597).
function setStarting(on) {
  if (on) $('access').dataset.busy = '1'; else delete $('access').dataset.busy;
  $field('access-start').disabled = on; $field('access-cancel').disabled = on;
}
const clampState = (s) => (isUser() && s === 'free' ? 'read' : s);
const stateOf = (x) => (!x.known || access.choice === 'step' ? 'ask' : access.choice === 'all' ? 'free' : clampState(access.states.get(x.name) || 'free'));
function pointsText(points) {
  const n = points.filter(Boolean);
  if (!n.length) return t('general (top of the plan)');
  return t(n.length > 1 ? 'items {l}' : 'item {l}', { l: n.join(', ') });
}
function chooseLevel(level) {
  if (level === 'all' && access.level !== 'all' && !confirm(`${planWarning(access.name)}\n\n${t('Continue?')}`)) return;
  access.level = level;
  showAccess();
}
function showLevels() {
  const { level, asks, name } = access;
  $('access-levels').replaceChildren(...LEVELS.filter(([k]) => !((isUser() || st.settings?.everything_free === false) && k === 'all')).map(([k, text]) => {
    const b = Object.assign(document.createElement('button'), { type: 'button', textContent: t(text) });
    b.dataset.level = k; b.setAttribute('aria-pressed', String(k === level));
    onlyMouse(b, () => chooseLevel(k));
    return b;
  }));
  const note = [level === 'all' ? planWarning(name) : t(LEVEL_NOTE[level])];
  if (asks && levelRank(asks) > levelRank(level)) note.push(t('The plan file asks for "{l}"; you decide.', { l: levelName(asks) }));
  $('access-level-note').textContent = note.join(' ');
  $('access-level-note').classList.toggle('warning', level === 'all');
}
// Where the items will still ask with this level and these machines, so nobody finds out from an item that waits (#308).
function asksOn(x) {
  const { level } = access;
  if (level === 'all' || x.fixed) return false;
  if (!x.known) return true; // no rule can fit it, the same as accessGap() on the server
  const state = stateOf(x);
  return !(state === 'free' || (x.needed === 'read' && (level === 'read' || state === 'read')));
}
function showGap() {
  const waits = access.m.machines.filter(asksOn).map((x) => t(!x.known ? '{n} (unknown machine name)' : x.needed === 'read' ? '{n} (read)' : '{n} (write)', { n: x.name }));
  $('access-gap').classList.toggle('hidden', !waits.length);
  $('access-gap').textContent = waits.length ? t(access.unattended
    ? '⚠ This plan runs unattended: with this choice every question of its items is denied on {m}.'
    : '⏳ With this choice the items wait for your answer on {m}.', { m: waits.join(', ') }) : '';
}
function showAccess() {
  const { m, choice, level } = access;
  showLevels();
  for (const id of ['access-choices', 'access-rows']) $(id).classList.toggle('hidden', level === 'all'); // nothing left to choose per machine
  const known = m.machines.filter((x) => x.known);
  $('access-info').textContent = level === 'all' ? t('Work plan {n}: every item works on every machine without asking.', { n: access.name }) : m.estimated && m.machines.length
    ? t('Work plan {n}: the open items touch these machines. Machines not in the plan simply ask per step. The subchats take over your choice.', { n: access.name })
    : t('Work plan {n}: no estimate in this plan (no Machines lines). Every action asks for permission per step.', { n: access.name });
  const kz = $('access-choices'); kz.replaceChildren();
  for (const [k, text, title] of ACCESS_CHOICES.filter(([key]) => !(isUser() && key === 'all'))) {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = t(text); b.title = t(title);
    b.setAttribute('aria-pressed', String(k === choice)); b.disabled = k !== 'step' && !known.length;
    onlyMouse(b, () => { access.choice = k; showAccess(); });
    kz.append(b);
  }
  showGap();
  const rows = $('access-rows'); rows.replaceChildren();
  for (const x of m.machines) {
    const r = document.createElement('div'); r.className = `access-row${x.known ? '' : ' unknown'}`;
    const n = Object.assign(document.createElement('div'), { className: 'name', textContent: x.name });
    if (x.needed === 'read') n.append(' ', Object.assign(document.createElement('em'), { textContent: t('(plan: read-only)') }));
    const s = document.createElement('div'); s.className = 'state';
    if (!x.known) s.textContent = t('unknown name: keeps asking');
    else {
      const state = stateOf(x);
      const rangeInput = /** @type {HTMLInputElement} */ (Object.assign(document.createElement('input'), { type: 'range', min: 0, max: isUser() ? 1 : 2, step: 1, value: STATES.indexOf(state), disabled: choice !== 'tuned' }));
      rangeInput.setAttribute('aria-label', t('Access on {m}', { m: x.name })); rangeInput.setAttribute('aria-valuetext', t(STATE_TEXT[state]));
      const lab = document.createElement('div'); lab.className = 'access-states';
      const set = (i) => { i = Math.min(Number(i), isUser() ? 1 : 2); access.states.set(x.name, STATES[i]); rangeInput.value = String(i); rangeInput.setAttribute('aria-valuetext', t(STATE_TEXT[STATES[i]])); [...lab.children].forEach((c, j) => { c.classList.toggle('on', j === Number(i)); }); showGap(); };
      STATES.forEach((w, i) => {
        const sp = Object.assign(document.createElement('span'), { textContent: t(STATE_TEXT[w]) });
        sp.classList.toggle('on', w === state);
        sp.addEventListener('click', () => { if (access?.choice === 'tuned') set(i); });
        lab.append(sp);
      });
      rangeInput.addEventListener('input', () => set(rangeInput.value));
      s.append(rangeInput, lab);
    }
    r.append(n, s, Object.assign(document.createElement('small'), { textContent: pointsText(x.points || []) }));
    rows.append(r);
  }
}
// Only the choices that differ from the plan go along: an untouched one must never overrule a line in the plan.
const changedModels = (models) => Object.fromEntries([...models || []].filter(([, c]) => `${c.model}|${c.effort}` !== c.was).map(([n, { model, effort }]) => [n, { model, effort }]));
const planChanged = (name) => {
  setStarting(false);
  return accessWindow(name, t('⚠ The work plan changed since this window opened. It shows the new plan now: check the choices and start again.'));
};
async function accessStart() {
  if (!access || $('access').dataset.busy) return;
  const { name, conversation, hash, m, choice, models, level } = access;
  setStarting(true); $('access-notification').textContent = t('Setting access and starting the work plan…');
  let before = null; // what the chat had, to put back when the start fails after the access was set (#597)
  try {
    // First look whether the plan is still the one shown: the access and the item numbers below belong to it.
    if ((await api('GET', `/api/workplans/${encodeURIComponent(name)}`)).hash !== hash) { await planChanged(name); return; }
    // On Everything free the rules per machine stay what they are: they only count again when the level goes down.
    const rules = level === 'all' ? {} : Object.fromEntries(m.machines.filter((x) => x.known).map((x) => [x.name, stateOf(x)]));
    const had = await accessOfChat(conversation);
    await api('PATCH', `/api/conversations/${conversation}`, { level, rules, workplanAccess: choice });
    before = had;
    await api('POST', `/api/conversations/${conversation}/workplan`, { name, rem: /** @type {HTMLInputElement} */ ($('access-rem')).checked, models: changedModels(models), expect: hash });
    closeAccess();
  } catch (x) {
    const undone = before ? await restoreAccess(conversation, before) : true;
    if (x.status === 409 && undone) { await planChanged(name); return; }
    setStarting(false);
    $('access-notification').textContent = [errorText(x), undone ? '' : t('The access of this chat could not be put back: check its level and rules.')].filter(Boolean).join(' ');
  }
}
async function accessOfChat(id) {
  const c = (await api('GET', `/api/conversations/${id}?limit=1`))?.conversation;
  if (!c) return null; // unknown: nothing to put back
  let rules = {};
  try { rules = JSON.parse(c.rules || '[]'); } catch { /* unreadable: no rules */ }
  // An old list of machines counts as free (chat-model.js showRules).
  if (Array.isArray(rules)) rules = Object.fromEntries(rules.map((x) => [x, 'free']));
  return { level: c.level || DEFAULT_LEVEL, rules };
}
const restoreAccess = (id, before) => api('PATCH', `/api/conversations/${id}`, before).then(() => true, () => false);
onlyMouse($('access-start'), accessStart);
onlyMouse($('access-cancel'), closeAccess);
$('access').addEventListener('steward:window-closed', closeAccess); // ✕, a tap next to it, Escape and Back (#663)
// After WERKPLAN-START: the summary has accessQuestion; the popup appears once by itself as long as the plan has not started yet.
const seen = seenList('steward-access');
export function accessQuestionMay(b, messages = []) {
  if (!b?.details?.accessQuestion || !b.details.summary || seen.has(b.id) || st.workplan) return;
  if (messages.some((x) => x.details?.workplanStarted)) return;
  if (PANEL && !document.hasFocus()) return;
  seen.add(b.id);
  accessWindow(b.details.workplan);
}
export function accessAfterOpen(messages) {
  const b = messages.findLast((x) => x.details?.accessQuestion && x.details.summary);
  if (b) accessQuestionMay(b, messages);
}
