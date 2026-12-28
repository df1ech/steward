// The work of one turn as ONE folding block (#138): the actions, results, thinking and subagent text between the user's
// message and the final answer sit in <details class="work-fold"> inside <section class="work">. While the turn runs the
// header counts up and names the current tool; when the answer arrives it folds (unless the reader toggled it). Failed
// calls stay visible outside the fold. All text stays in the DOM, so find-in-page opens the fold by itself.
import { t } from './language.js';
import { duration, st } from './chat-core.js';
import { settleTools } from './chat-tools.js';
import { register } from './commands.js';
import { collapseTurns } from './collapse-pref.js';
import { make, renderTeams } from './chat-team.js';
import { EDIT_TOOLS } from './shared-values.js';

const WORK_ROLES = new Set(['action', 'result', 'thinking', 'subagent']);
const PHONE = '(max-width: 800px)';
const TICK_MS = 1000;
const FAIL_MAX = 60;
const KINDS = [
  ['edit', EDIT_TOOLS], ['command', ['Bash']], ['read', ['Read']],
  ['search', ['Grep', 'Glob', 'WebSearch', 'WebFetch']], ['subagent', ['Agent', 'Task']],
];
const COUNT_TEXT = {
  edit: [() => t('{n} edit', { n: 1 }), (n) => t('{n} edits', { n })],
  command: [() => t('{n} command', { n: 1 }), (n) => t('{n} commands', { n })],
  read: [() => t('{n} read', { n: 1 }), (n) => t('{n} reads', { n })],
  search: [() => t('{n} search', { n: 1 }), (n) => t('{n} searches', { n })],
  subagent: [() => t('{n} subagent', { n: 1 }), (n) => t('{n} subagents', { n })],
  other: [() => t('{n} other call', { n: 1 }), (n) => t('{n} other calls', { n })],
};
const kindOf = (tool) => KINDS.find(([, tools]) => tools.includes(tool))?.[0] || 'other';

const foldOf = (section) => /** @type {HTMLDetailsElement} */ (section.querySelector('.work-fold'));

// ---------- state the reader chose (per first message of the block, this tab) ----------
const storeKey = (id) => `steward-work:${st.conversation}:${id}`;
const savedState = (id) => { try { return sessionStorage.getItem(storeKey(id)); } catch { return null; } };
const saveState = (id, open) => { try { sessionStorage.setItem(storeKey(id), open ? '1' : '0'); } catch { /* no storage: the choice lasts until reload */ } };

// ---------- building the block ----------
function makeSection(first, b) {
  const section = make('section', 'work');
  section.dataset.live = '1'; section.dataset.actions = '0';
  section.dataset.t0 = String(b?.time || Date.now());
  const fold = make('details', 'work-fold');
  const head = make('summary', 'work-head');
  head.append(make('span', 'work-state'), make('span', 'work-title'), make('span', 'work-meta'), make('span', 'work-time'), fullButton(section, () => fold));
  const body = make('div', 'work-body');
  fold.append(head, body);
  section.append(fold, make('div', 'work-failed'));
  section.firstId = String(b?.id ?? first?.dataset.id ?? '');
  const saved = savedState(section.firstId);
  fold.open = saved ? saved === '1' : !matchMedia(PHONE).matches; // live: open on a desktop, shut on a phone
  keepBottom(body);
  head.addEventListener('click', () => saveState(section.firstId, !fold.open)); // runs before the toggle, so the new state is the opposite
  refresh(section);
  return section;
}

// The button at the right of the header: show the whole block at its full length instead of the ~15 line window.
// A deliberate choice per block; it also opens a shut block. Clicking it never toggles the fold itself.
function fullButton(section, foldFn) {
  const btn = make('button', 'work-full', '⤢');
  btn.type = 'button';
  const label = () => { const on = section.classList.contains('full'); btn.textContent = on ? '⤡' : '⤢'; btn.title = on ? t('Back to a scrolling window') : t('Show the whole block'); btn.setAttribute('aria-label', btn.title); btn.setAttribute('aria-pressed', String(on)); };
  btn.addEventListener('click', (e) => {
    e.preventDefault(); e.stopPropagation();
    const fold = foldFn(), on = !section.classList.contains('full') || !fold.open;
    section.classList.toggle('full', on);
    if (on && !fold.open) { fold.open = true; saveState(section.firstId, true); }
    label();
  });
  label();
  return btn;
}

// The body is a fixed-height window: while the turn runs it follows the newest text, unless the reader scrolled up.
const PIN_SLACK = 24;
function keepBottom(body) {
  let pinned = true;
  body.addEventListener('scroll', () => { pinned = body.scrollHeight - body.scrollTop - body.clientHeight < PIN_SLACK; }, { passive: true });
  const observer = new MutationObserver(() => { if (pinned && body.closest('.work')?.dataset.live) body.scrollTop = body.scrollHeight; });
  observer.observe(body, { childList: true, subtree: true, characterData: true });
  body.stopKeepingBottom = () => observer.disconnect(); // finish() calls this: a folded block has nothing left to follow (#209)
}

// The block the next work message goes into: the one at the end of the container, or a new one. Text between two runs
// of work stays where it is, visible: the block before it folded when the text came, the work after it starts a new
// block, so a block never folds and opens again and text never moves out of sight. The live answer that is still
// streaming stays below the work, so a new block goes in front of it.
function currentSection(container, b) {
  const live = container.lastElementChild?.matches('.message.assistant.live') ? container.lastElementChild : null;
  const last = live ? live.previousElementSibling : container.lastElementChild;
  if (last?.classList.contains('work') && last.dataset.live) return last;
  const section = makeSection(null, b);
  if (live) live.before(section); else container.append(section);
  return section;
}

// A system line that belongs to the running turn must not cut its block in two (#164): approval lines ("Allowed…",
// "Denied…"), a permission-level change ("Permission level: …", "Rule: …"), and the start/end lines of a subagent fork (🔀).
// The level and rule lines carry no flag in older data, so they are recognised by their translation key.
const INLINE_KEY = /^(Permission level:|Per-machine rules|Rule:)/;
const isPermissionLine = (b) => b.role === 'system' && !!b.details
  && (typeof b.details.permission === 'boolean' || !!b.details.automatic || b.details.fork != null || INLINE_KEY.test(b.details.translate?.s || ''));

export const isWork = (b) => collapseTurns() && WORK_ROLES.has(b.role);

// Whether the message goes into the block that ends the container: work, or an approval line while a block is open. Without
// a block (the line comes before the first call of the turn) it stays a plain line, so it never starts a block of its own.
// Only a running block takes the line, and a trailing live answer is skipped like in currentSection() (#197): otherwise a
// level change in a quiet chat starts an empty block that ticks until the next status event.
const endBlock = (container) => {
  const last = container.lastElementChild;
  return last?.matches?.('.message.assistant.live') ? last.previousElementSibling : last;
};
export const joinsWork = (container, b) => isWork(b) || (collapseTurns() && isPermissionLine(b) && !!endBlock(container)?.classList.contains('work') && !!endBlock(container).dataset.live);

// Appends a work message (already built) to the block of its turn.
export function addWork(container, b, messageNode) {
  const section = currentSection(container, b);
  section.querySelector('.work-body').append(messageNode);
  if (b.role === 'action') section.dataset.actions = String(Number(section.dataset.actions) + 1);
  noteTime(section, b.time);
  refresh(section);
  renderTeams(section);
}

function noteTime(section, time) { if (time) section.dataset.t1 = String(Math.max(Number(section.dataset.t1 || 0), time)); }

// The answer arrived: the block before it is done and folds, unless the reader chose.
export function closeWorkBefore(answerEl) {
  const section = answerEl.previousElementSibling;
  if (section?.classList.contains('work') && section.dataset.live) finish(section);
}

function finish(section) {
  delete section.dataset.live;
  settleTools(section); // a call without a result stops spinning with its block
  section.querySelector('.work-body')?.stopKeepingBottom?.();
  const saved = savedState(section.firstId);
  foldOf(section).open = saved === '1';
  refresh(section);
  renderTeams(section);
}

// A chat that is not busy has no running block: whatever is still live ended without an answer.
export function settleWork(container) {
  for (const s of container.querySelectorAll('.work[data-live]')) finish(s);
}

// A result joined its action row: update the failed list and the header.
export function workResult(action, b) {
  const section = action.closest('.work');
  if (!section) return;
  noteTime(section, b.time);
  if (action.classList.contains('tool-error') && !section.querySelector(`.work-fail[data-for="${action.dataset.id}"]`)) {
    const cap = action.querySelector('.tool-cap')?.textContent || '';
    const why = action.querySelector('.tool-sum')?.textContent || '';
    const btn = make('button', 'work-fail', `✗ ${cap}${why ? ` — ${why}` : ''}`.slice(0, FAIL_MAX * 2));
    btn.type = 'button'; btn.dataset.for = action.dataset.id;
    btn.addEventListener('click', () => { reveal(action); action.scrollIntoView({ block: 'center' }); action.classList.add('found'); setTimeout(() => action.classList.remove('found'), 2000); });
    section.querySelector('.work-failed').append(btn);
  }
  refresh(section);
}

// ---------- header ----------
function summaryText(section) {
  const actions = [...section.querySelectorAll('.work-body .message.action')];
  const counts = new Map();
  for (const a of actions) counts.set(kindOf(a.dataset.tool), (counts.get(kindOf(a.dataset.tool)) || 0) + 1);
  const parts = [...counts].map(([kind, n]) => COUNT_TEXT[kind][n === 1 ? 0 : 1](n));
  const failed = section.querySelectorAll('.work-body .message.action.tool-error').length;
  if (failed) parts.push(t('{n} failed', { n: failed }));
  return { actions, text: parts.join(', ') };
}

function refresh(section) {
  const live = !!section.dataset.live;
  const { actions, text } = summaryText(section);
  const t0 = Number(section.dataset.t0), end = live ? Date.now() : Number(section.dataset.t1 || t0);
  const elapsed = Math.max(0, end - t0);
  const q = (c) => section.querySelector(`.work-head .${c}`);
  q('work-state').textContent = live ? '⟳' : '▸';
  if (live) {
    // The call that runs now; between two calls (the model is thinking, or waiting for approval) the last one.
    const current = [...actions].reverse().find((a) => a.querySelector('.tool-state.running')) || actions[actions.length - 1];
    q('work-title').textContent = current ? `${t('Working…')} · ${current.querySelector('.tool-cap')?.textContent || current.dataset.tool || ''}` : t('Working…');
    q('work-meta').textContent = '';
  } else {
    q('work-title').textContent = `${t('Worked for {d}', { d: elapsed >= 1000 ? duration(elapsed) : t('a moment') })}`;
    q('work-meta').textContent = text ? ` · ${text}` : '';
  }
  q('work-time').textContent = live ? workClock(elapsed) : '';
  section.classList.toggle('running', live);
  section.querySelector('.work-fold').classList.toggle('has-failed', !!section.querySelector('.work-fail'));
}
const workClock = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;

// One ticker for every running block: the counter and the subagent timers.
setInterval(() => {
  for (const s of document.querySelectorAll('#messages .work[data-live]')) { refresh(s); renderTeams(s); }
}, TICK_MS);

// ---------- opening what hides a message (jump to, search) ----------
export function reveal(node) {
  for (let p = node.parentElement; p; p = p.parentElement) {
    if (p instanceof HTMLDetailsElement && !p.open) p.open = true;
    if (p.hasAttribute('data-collapsible')) p.dispatchEvent(new CustomEvent('steward:expand'));
  }
}

// ---------- all blocks at once ----------
export function toggleAllTurns() {
  const folds = /** @type {HTMLDetailsElement[]} */ ([...document.querySelectorAll('#messages .work-fold')]);
  const open = folds.some((f) => !f.open); // any shut → open all; all open → shut all
  for (const f of folds) f.open = open;
}
register({ id: 'chat.turns-toggle', title: 'Collapse/expand all turns', group: 'Chat', pages: ['chat'], run: toggleAllTurns });
