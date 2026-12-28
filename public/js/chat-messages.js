// Rendering of one message (user, assistant, tool, system).
import { loc, t } from './language.js';
import { localControls } from './menu.js';
import { api } from './api.js';
import { act, barButton, showError, st, targetText, tvs } from './chat-core.js';
import { openFile } from './chat-viewer.js';
import { copyButton, markdown } from './chat-markdown.js';
import { countEl, fillDiff } from './chat-diff.js';
import { foldUserText } from './fold-user.js';
import { bashEditDiffView } from './bash-edit-diff.js';
import { addDiffNotes } from './diff-notes.js';
import { shownAttachments } from './chat-attachments.js';
import { branch, handoff, rewindWindow } from './chat-actions.js';
import { accessWindow } from './chat-access.js';
import { fullActions } from './chat-fullq.js';
import { modelName } from './chat-model.js';
import { EFFORT_NAMES } from './shared-values.js';
import { reportThis } from './chat-head.js';
import { messageButton } from './issue.js';
import { toolRow } from './chat-tools.js';
import { thinkingSummary } from './chat-think.js';
import { turnFoot } from './chat-foot.js';
import { proposalCard } from './task-proposal.js';
import { offeredFileCard } from './offered-file.js';
import { checkButton } from './answer-check.js'; // feat-12
import { rememberUser } from './chat-resend.js';

const COPIED_LABEL_MS = 1600;
const MENU_GAP = 6;

// Subtle timestamp per line; date added if it is not today, full date+time as tooltip.
function timeEl(b) {
  if (!b.time) return null;
  const dt = new Date(b.time), today = dt.toDateString() === new Date().toDateString();
  const el = document.createElement('time'); el.className = 'time'; el.dateTime = dt.toISOString();
  // Hours:minutes Steward yellow, seconds pastel red, date grey.
  const part = (className, text) => Object.assign(document.createElement('span'), { className, textContent: text });
  if (!today) el.append(part('time-gray', dt.toLocaleDateString(loc(), { day: 'numeric', month: 'numeric' }) + ' '));
  el.append(part('time-hm', dt.toLocaleTimeString(loc(), { hour: '2-digit', minute: '2-digit' })), part('time-s', ':' + String(dt.getSeconds()).padStart(2, '0')));
  el.title = dt.toLocaleString(loc(), { dateStyle: 'full', timeStyle: 'medium' });
  return el;
}

export function messageEl(b) {
  const d = messageElWithoutTime(b);
  const time = timeEl(b);
  if (!time) return d;
  const summary = d.querySelector(':scope > details > summary');
  const bar = d.querySelector(':scope > .bar');
  if (summary) summary.append(time);
  else if (bar) { if (b.role === 'user') bar.append(time); else bar.prepend(time); }
  else { const r = document.createElement('div'); r.className = 'bar'; r.append(time); d.append(r); }
  return d;
}

const div = (className) => Object.assign(document.createElement('div'), { className });
const small = (className, text) => Object.assign(document.createElement('small'), { className, textContent: text });
const detailsOf = (summary, body) => { const det = document.createElement('details'); det.append(summary, body); return det; };

function userMessage(b, d) {
  rememberUser(d, b);
  if (b.details?.forkAssignment) d.append(small('fork-assignment', t('Task from the main chat')));
  let i0 = null;
  if (b.text) { i0 = div('content'); d.append(i0); foldUserText(i0, b); }
  if (b.details?.attachments?.length) d.append(shownAttachments(b.details.attachments));
  // Rewinding and forking is possible from every message with a uuid. A long (foldable) message also gets Copy here (#219).
  const collapsible = i0?.dataset.collapsible !== undefined;
  if (!b.details?.uuid && !b.details?.adjusted && !collapsible) return;
  const bar = div('bar');
  if (collapsible) bar.append(copyButton(b.text));
  if (b.details?.adjusted) bar.append(Object.assign(document.createElement('span'), { className: 'label-at', textContent: t('⚡ steered while working') }));
  if (b.details?.uuid) {
    bar.append(barButton(t('⟲ Rewind'), t('Rewind the chat to before this message'), () => rewindWindow(b)),
      barButton(t('↳ Fork'), t('New chat with everything before this message; this message goes into the input box'), () => branch(b.id)));
  }
  d.append(bar);
}

// The buttons under an answer. On a wide screen they sit in the bar, on a phone behind one "⋯" button (chat.css).
function answerActions(buttons) {
  const wrap = div('answer-actions'), menu = div('answer-menu');
  const more = barButton('⋯', t('Actions'), () => {
    const open = !wrap.classList.contains('open');
    closeAnswerActions();
    if (!open) return;
    wrap.classList.add('open'); more.setAttribute('aria-expanded', 'true');
    // Upwards, unless the top of the log would cut the menu off.
    const top = wrap.closest('#messages')?.getBoundingClientRect().top ?? 0;
    wrap.classList.toggle('below', more.getBoundingClientRect().top - menu.offsetHeight - MENU_GAP < top);
  });
  more.className = 'answer-more'; more.setAttribute('aria-label', t('Actions')); more.setAttribute('aria-expanded', 'false');
  menu.append(...buttons);
  // Capture: the buttons stop the click themselves. Copy stays open long enough to read "Copied".
  menu.addEventListener('click', (e) => {
    const copied = /** @type {Element} */ (e.target).closest('button.copy');
    setTimeout(closeAnswerActions, copied ? COPIED_LABEL_MS : 0);
  }, true);
  wrap.append(more, menu);
  return wrap;
}

function closeAnswerActions() {
  for (const wrap of document.querySelectorAll('.answer-actions.open')) {
    wrap.classList.remove('open');
    wrap.querySelector('.answer-more')?.setAttribute('aria-expanded', 'false');
  }
}
globalThis.document?.addEventListener?.('pointerdown', (e) => { if (!/** @type {Element} */ (e.target).closest?.('.answer-actions')) closeAnswerActions(); });
globalThis.document?.addEventListener?.('keydown', (e) => {
  if (e.key !== 'Escape' || !document.querySelector('.answer-actions.open')) return;
  e.stopPropagation(); closeAnswerActions();
}, true);

function claudeMessage(b, d) {
  d.classList.add('assistant');
  const i = div('content'); markdown(i, b.text); d.append(i);
  const bar = div('bar'), actions = [];
  const copy = copyButton(b.text); copy.textContent = t('Copy the whole answer');
  copy.addEventListener('click', () => setTimeout(() => { copy.textContent = t('Copy the whole answer'); }, COPIED_LABEL_MS));
  if (b.role === 'assistant' && b.model) bar.append(modelLabel(b.model, b.effort));
  if (b.details?.uuid) actions.push(barButton(t('↳ Fork'), t('New chat with the conversation up to and including this answer'), () => branch(b.id)));
  if (b.role === 'assistant' && b.id) actions.push(checkButton(b, st.conversation, (el) => (bar.parentNode === d ? d.insertBefore(el, bar) : d.append(el)))); // feat-12
  actions.push(messageButton(b, st.conversation), copy);
  bar.append(answerActions(actions)); d.append(bar);
  const foot = turnFoot(b.details?.turn); if (foot) d.append(foot);
}

function actionMessage(b, d) {
  const s = document.createElement('summary');
  const m = document.createElement('span'); m.className = 'machine'; m.textContent = `[${b.details?.machine ? targetText(b.details.machine) : '?'}] `;
  const cap = document.createElement('span'); cap.className = 'tool-cap'; cap.textContent = b.details?.translate ? tvs(b.details.translate) : b.text; cap.title = cap.textContent;
  s.append(m, cap);
  const pre = document.createElement('pre');
  const count = fillDiff(pre, b.details?.tool, b.details?.input, b.details?.formerly, b.details?.context);
  if (count) { pre.className = 'diff'; s.append(countEl(count)); }
  else pre.textContent = b.details?.tool === 'Bash' ? b.details.input?.command : JSON.stringify(b.details?.input, null, 2);
  const det = detailsOf(s, pre); d.append(det);
  if (count) addDiffNotes(det, pre, { file: b.details.input.file_path, id: b.id });
  const filePath = b.details?.input?.file_path || b.details?.input?.notebook_path || (b.details?.tool === 'Read' ? b.details?.input?.path : null);
  if (typeof filePath === 'string' && filePath.startsWith('/')) {
    const open = document.createElement('button'); open.type = 'button'; open.className = 'copy inline open-bestand'; open.textContent = '📄'; open.title = t('Open in the file viewer');
    open.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); openFile(filePath); });
    s.append(open);
  }
  toolRow(b, d, s);
}

function thinkingMessage(b, d) {
  const s = document.createElement('summary'); thinkingSummary(s, b);
  const i = div('content thinking'); i.textContent = b.text;
  if (!b.text) d.classList.add('no-text'); // no reasoning text came: the line with the time stays, there is nothing to unfold
  d.append(detailsOf(s, i));
}

function resultMessage(b, d) {
  const s = document.createElement('summary'); s.textContent = t(b.details?.error ? 'output (error)' : 'output');
  const pre = document.createElement('pre'); pre.textContent = b.text + (b.details?.shortened ? `\n${t('… (truncated)')}` : '');
  d.append(detailsOf(s, pre));
  if (b.details?.attachments?.length) d.append(shownAttachments(b.details.attachments)); // #129 browser screenshots
  const edits = bashEditDiffView(b.details?.bashEditDiff, b.details?.bashEditMore);
  // The normal view hides result rows; one with file edits stays visible, showing only the edits (style.css feat-20).
  if (edits) { d.classList.add('has-bash-edit'); d.append(edits); }
}

function noticeText(b) {
  if (b.details?.emergencyBrake) return t('⛔ Emergency brake: stopped, waiting for go');
  if (b.details?.translate) return b.details.translate.s ? tvs(b.details.translate) : b.text;
  return b.text;
}

// System notices and errors.
function noticeMessage(b, d) {
  const i = div('content');
  if (b.details?.summary) { markdown(i, noticeText(b)); d.classList.add('summary'); } else i.textContent = noticeText(b);
  d.append(i);
  if (b.details?.offeredFile) { i.textContent = t('File offered for download'); d.classList.add('offered'); d.append(offeredFileCard(b.details.offeredFile, copyButton)); } // #225
  if (b.role === 'system' && b.details?.lighter) lighterRule(b.details.lighter, d, i);
  if (b.role === 'system') systemButtons(b, d);
  // The local model was not running when sending → Start button (dot + button, same state as menu and header).
  if (b.role === 'error' && b.details?.localStart) { const bar = div('bar'); bar.append(localControls({ name: false })); d.append(bar); }
  if (b.role === 'error') {
    const report = Object.assign(document.createElement('button'), { type: 'button', className: 'report-small', textContent: t('🐞 Report this') });
    report.addEventListener('click', reportThis); d.append(report);
  }
}

const MESSAGE_BUILDERS = { user: userMessage, assistant: claudeMessage, subagent: claudeMessage, action: actionMessage, thinking: thinkingMessage, result: resultMessage };

function messageElWithoutTime(b) {
  const d = div(`message ${b.role}`);
  d.dataset.id = b.id;
  (MESSAGE_BUILDERS[b.role] || noticeMessage)(b, d);
  return d;
}

// Small label under every answer with the model that gave it ("Sonnet · medium"). Colour (chat.css .model-label): Opus/Fable/local neutral, Sonnet muted yellow, Haiku pastel red.
const modelText = (model, effort) => modelName(model) + (effort ? ` · ${t(EFFORT_NAMES[effort] || effort)}` : '');
function modelLabel(model, effort) {
  const kind = /haiku/i.test(model) ? 'haiku' : /sonnet/i.test(model) ? 'sonnet' : 'neutraal'; // nosemgrep: regex_dos — literal words on a model id
  return Object.assign(document.createElement('span'), { className: `model-label ${kind}`, textContent: modelText(model, effort), title: t('Model that gave this answer') });
}
// Auto picked a lighter model than the previous answer. Text built up translated here; click (or Enter) = pin the previous
// model with the same PATCH as the model info line.
export const reasonText = (r) => { const m = /^(?:(\w+)'s estimate|inschatting van (Sonnet)): (\w+)$/.exec(r || ''); return m ? t('{m}\'s estimate: {s}', { m: m[1] || m[2], s: t(m[3]) }) : t(r || ''); };
function lighterRule(l, d, i) {
  d.classList.add('lighter');
  const prior = modelText(l.model, l.effort);
  i.textContent = t('Lighter model: {m} ({r}) — click to fix {v}', { m: modelText(l.now, l.nowEffort), r: reasonText(l.reason), v: prior });
  i.setAttribute('role', 'button'); i.tabIndex = 0; i.title = t('Click to fix {m} for this chat', { m: prior });
  let busy = false;
  const set = async () => {
    if (busy || !i.hasAttribute('role')) return;
    busy = true;
    try {
      await api('PATCH', `/api/conversations/${st.conversation}`, { model: l.model, ...(l.effort ? { effort: l.effort } : {}) });
      i.textContent = t('{m} fixed for this chat', { m: prior });
      i.removeAttribute('role'); i.removeAttribute('tabindex'); i.title = ''; d.classList.add('done');
    } catch (e) { showError(e); } finally { busy = false; }
  };
  i.addEventListener('click', set);
  i.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); set(); } });
}
function systemButtons(b, d) {
  const bar = document.createElement('div'); bar.className = 'bar';
  // First open the plan in a new chat (with summary); only there is the start button.
  if (b.details?.workplan && !b.details.summary) bar.append(barButton(t('📂 Open work plan in new chat'), t('New chat with a summary of the plan and the start button'), async () => {
    try { const r = await api('POST', `/api/workplans/${encodeURIComponent(b.details.workplan)}/open`, { source: st.conversation }); await act.open(r.id); } catch (x) { showError(x); }
  }));
  // First the access popup (🔐), which only starts the plan after the choice.
  if (b.details?.workplan && b.details.summary) bar.append(barButton(t('▶ Start work plan'), t('Choose the access first; then each item starts in its own subchat'), () => accessWindow(b.details.workplan)));
  if (b.details?.chat) bar.append(barButton(t('↗ Open chat'), t('Open the new chat with the work plan'), () => act.open(b.details.chat)));
  // The When-full question has the same five actions as the popup (fallback if the popup is closed).
  if (b.details?.fullChoice) for (const a of fullActions(b, () => bar.remove(), (text) => { bar.replaceChildren(Object.assign(document.createElement('small'), { textContent: text })); })) bar.append(barButton(a.text, a.title, a.fn));
  else if (b.details?.handoffNotification) bar.append(barButton(t('🤝 Make handoff'), t('Summary for a fresh chat'), () => handoff()));
  // On the message 'Deze chat is groot', × closes the bar; the choice is kept in the switches (largeClosed).
  if (b.details?.large) {
    if (st.switches?.largeClosed) return null;
    bar.append(barButton('×', t('Close this notice'), async () => { bar.remove(); try { await api('PATCH', `/api/conversations/${st.conversation}/switches`, { largeClosed: true }); } catch { /* the notice stays closed in this tab only */ } }));
  }
  if (b.details?.workplanFurther && b.details?.sub) bar.append(barButton(t('➡ Continue the work plan'), t('The item counts as done with the answer it already has'), async () => {
    try { const r = await api('POST', `/api/conversations/${b.details.sub}/workplan/further`, {}); if (!r.further) bar.replaceChildren(Object.assign(document.createElement('small'), { textContent: t('This item is no longer waiting.') })); } catch (x) { showError(x); }
  }));
  if (b.details?.taskProposal) proposalCard(b.details.taskProposal, bar); // feat-11 (#117)
  if (b.details?.sub) bar.append(barButton(t('↗ View sub-chat'), t('Open the sub-chat of this item'), () => act.open(b.details.sub)));
  if (b.details?.fork) bar.append(barButton(t('↗ Open subchat'), t('Open the subchat of this fork'), () => act.open(b.details.fork)));
  // Resume a turn that was interrupted by a restart of Steward with one tap.
  if (b.details?.restartFurther) bar.append(barButton(t('▶ Continue'), t('Resume the turn that the restart interrupted'), async () => {
    try {
      await api('POST', `/api/conversations/${b.conversation || st.conversation}/message`, { text: t('Continue. Steward was restarted during your previous turn: check what has already been done (do not blindly redo it).'), attachments: [] });
      bar.replaceChildren(Object.assign(document.createElement('small'), { textContent: t('Resumed.') }));
    } catch (x) { showError(x); }
  }));
  if (bar.childElementCount) d.append(bar);
}
