// The question card (#89): Claude's AskUserQuestion as option buttons plus a free "Other" text, answered via
// POST /api/permission/:id { allow, answers }. Built as its own window (own element) so the permission dialog stays untouched.
import { t } from './language.js';
import { api } from './api.js';
import { $, noButtonFocus, ofMe, realClick, showError, st } from './chat-core.js';
import { arming } from './arming.js';
import { answerFailed, takeRequest } from './permission-list.js';

export const ASK_TOOL = 'AskUserQuestion';
const picks = new Map(); // request id -> [Set of chosen labels, "Other" text] per question
const arm = arming(); // a double tap on the previous card or window must not skip this question (#334)
let refresh = () => {}; // draws the card and the permission dialog under it again

function card() {
  let el = $('ask-card');
  if (el) return el;
  el = document.createElement('div');
  el.id = 'ask-card'; el.className = 'window hidden'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true');
  document.body.append(el);
  return el;
}

// off = an option was chosen after "Other" was typed: the text stays in the field but does not count until typed in again (#846).
const chosen = (a, i) => { const p = picks.get(a.id)?.[i]; return p ? [...p.set, ...(!p.off && p.other.trim() ? [p.other.trim()] : [])] : []; };
// The answers object of the request, or null while a question is still unanswered.
export function answersOf(a) {
  const out = {};
  for (const [i, q] of (a.questions || []).entries()) {
    const c = chosen(a, i);
    if (!c.length) return null;
    out[q.question] = q.multiSelect ? c : c[0];
  }
  return out;
}

// A choice only changes the marks in place: rebuilding the card would jump to the top and drop what was typed (#846).
function renderQuestion(a, q, i, changed) {
  const box = document.createElement('fieldset'); box.className = 'ask-question';
  const legend = document.createElement('legend');
  legend.textContent = (q.header ? `${q.header}: ` : '') + q.question;
  box.append(legend);
  const state = picks.get(a.id)[i];
  const buttons = new Map();
  const other = document.createElement('input'); other.type = 'text'; other.className = 'ask-other'; other.maxLength = 2000;
  const mark = () => {
    for (const [label, b] of buttons) { b.setAttribute('aria-pressed', String(state.set.has(label))); b.classList.toggle('on', state.set.has(label)); }
    other.classList.toggle('unused', !!state.off && !!state.other.trim());
  };
  const pick = (label) => {
    if (q.multiSelect) { if (!state.set.delete(label)) state.set.add(label); } else { state.set.clear(); state.set.add(label); state.off = true; }
    mark(); changed();
  };
  for (const o of q.options) {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'ask-option';
    buttons.set(o.label, b);
    const strong = document.createElement('strong'); strong.textContent = o.label; b.append(strong);
    if (o.description) { const d = document.createElement('span'); d.textContent = o.description; b.append(d); }
    b.addEventListener('click', (e) => { if (realClick(e)) pick(o.label); else e.preventDefault(); });
    box.append(b);
  }
  other.placeholder = t('Other…'); other.value = state.other; other.setAttribute('aria-label', t('Other…'));
  other.addEventListener('input', () => { state.other = other.value; state.off = false; if (!q.multiSelect && other.value.trim()) state.set.clear(); mark(); changed(); });
  box.append(other);
  mark();
  return box;
}

async function send(a, allow) {
  const answers = allow ? answersOf(a) : null;
  if (allow && !answers) return;
  takeRequest(a);
  refresh();
  // The question is usually still open on the server if this fails: put it back, with what was chosen and typed (#436).
  try { await api('POST', `/api/permission/${a.id}`, { allow, answers }); picks.delete(a.id); }
  catch (e) { answerFailed(a, e); refresh(); showError(e); }
}

// Called by showPermission() (= again): shows the first open question of this chat, or hides the card. → is a card shown?
export function showAsk(again) {
  refresh = again;
  const el = card();
  const a = st.permissions.filter(ofMe).find((x) => x.tool === ASK_TOOL);
  el.classList.toggle('hidden', !a);
  if (!a) { arm.show(null, []); el.replaceChildren(); delete el.dataset.request; return false; }
  // The same question is already on screen (another request arrived, here or in another chat): leave the card alone,
  // so typing in "Other" keeps its focus and keyboard (#436).
  const key = `${a.id} ${a.conversation === st.conversation} ${t('Skip')}`;
  if (el.dataset.request === key) return true;
  el.dataset.request = key;
  if (!picks.has(a.id)) picks.set(a.id, (a.questions || []).map(() => ({ set: new Set(), other: '' })));
  const changed = () => { const sub = /** @type {HTMLButtonElement | null} */ (el.querySelector('.ask-submit')); if (sub) sub.disabled = !answersOf(a); };
  const draw = () => {
    const inner = document.createElement('div'); inner.className = 'window-card';
    const h = document.createElement('h2'); h.textContent = t('Claude asks you'); inner.append(h);
    const title = st.conversations.find((g) => g.id === a.conversation)?.title;
    if (title && a.conversation !== st.conversation) { const p = document.createElement('p'); p.className = 'sub'; p.textContent = title; inner.append(p); }
    for (const [i, q] of (a.questions || []).entries()) inner.append(renderQuestion(a, q, i, changed));
    const row = document.createElement('div'); row.className = 'buttons';
    const skip = document.createElement('button'); skip.type = 'button'; skip.className = 'deny'; skip.textContent = t('Skip');
    skip.addEventListener('click', (e) => { if (realClick(e) && arm.ok(e)) send(a, false); else e.preventDefault(); });
    arm.watch(skip);
    const go = document.createElement('button'); go.type = 'button'; go.className = 'allow ask-submit'; go.textContent = t('Answer'); go.disabled = !answersOf(a);
    go.addEventListener('click', (e) => { if (realClick(e) && arm.ok(e)) send(a, true); else e.preventDefault(); });
    arm.watch(go);
    row.append(skip, go); inner.append(row);
    el.replaceChildren(inner);
    arm.show(a.id, [skip]); // Answer is off by itself until every question has one
  };
  draw();
  noButtonFocus();
  return true;
}
