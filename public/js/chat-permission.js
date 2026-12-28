// Permission dialog.
import { t, loc, shownTitle } from './language.js';
import { site } from './site.js';
import { api } from './api.js';
import { $, PANEL, ignoreEnterAndSpace, mouseButton, noButtonFocus, ofMe, realClick, showError, st, targetText, tvs } from './chat-core.js';
import { cancelHolds, holdButton } from './hold-button.js';
import { markdown } from './chat-markdown.js';
import { fillDiff } from './chat-diff.js';
import { prefixButton, prefixElement } from './permission-prefix.js';
import { ASK_TOOL, showAsk } from './ask-card.js';
import { arming } from './arming.js';
import { aimHelpMark } from './help-links.js';
import { answerFailed, takeRequest } from './permission-list.js';
import { rearmGo } from './chat-workplan-go.js';
// @ts-expect-error -- a URL that server.js maps onto lib/shown-text.js; tsc cannot resolve it (see globals.d.ts)
import { visibleText } from '/static/shared/shown-text.js';

if (PANEL) addEventListener('message', (e) => {
  if (e.origin === location.origin && e.source === parent && e.data?.kind === 'steward-panels' && Array.isArray(e.data.conversations)) { st.panels = e.data.conversations; showPermission(); }
});
const reasonField = /** @type {HTMLInputElement} */ ($('deny-reason'));
const SAYS_MAX = 200;
let drawn = ''; // what the dialog was last filled with: the same content is not rebuilt (#851)
let shown = null; // the request the dialog shows: every answer goes to this one (#331), as does a hold or a typed reason
let reasonFor = null; // the request the reason field belongs to
const arm = arming(); // the buttons answer a request only once it has been on screen for a moment (#334)
const armed = [...['deny', 'allow', 'allow-skill', 'allow-fixed', 'allow-fallback', 'plan-adjust', 'plan-execute'].map((id) => /** @type {HTMLButtonElement} */ ($(id))), prefixElement()];
for (const b of armed) arm.watch(b);
// In the main chat of a work plan a sub-chat's request also stands in the waiting list above the input, and the dialog
// lies over that list. "Later" puts the dialog away for what is listed; nothing is answered, and in the sub-chat itself
// the dialog shows as always.
const later = new Set();
const listed = (x) => x.conversation !== st.conversation && !!st.workplan?.go?.some((g) => g.id === x.id);
// Briefly gone during "Report this"; Claude's own questions have their card (ask-card.js).
const shownRequests = () => st.permissions.filter(ofMe).filter((x) => !st.reportDelay?.has(x.id) && x.tool !== ASK_TOOL && !(later.has(x.id) && listed(x)));
const offerLater = (a) => $('permission-later').classList.toggle('hidden', !a || !listed(a));
// The shell command of a request, null when it runs none: Monitor runs one like Bash does, unless it opens a WebSocket (#658).
const commandOf = ({ tool, input }) => (tool === 'Bash' || (tool === 'Monitor' && !input?.ws) ? String(input?.command ?? '') : null);
// The line under the machine. The command itself stands below it in full, so for a command this is Claude's own
// description, labelled as such (#313).
function describe(a) {
  const title = shownTitle(st.conversations.find((g) => g.id === a.conversation)?.title);
  const what = a.skill ? t('The skill {s} takes about {n} tokens of context, and every later turn of this chat carries them along.', { s: a.skill.name, n: a.skill.tokens.toLocaleString(loc()) })
    : commandOf(a) !== null && a.input?.description ? t('Claude says: {d}', { d: visibleText(a.input.description).slice(0, SAYS_MAX) }) : a.captionV ? tvs(a.captionV) : a.caption;
  return visibleText(what + (a.fork ? t(' — from fork: {d}', { d: a.fork.caption || '?' }) : '') + (a.conversation !== st.conversation && title ? t(' (chat: {t})', { t: title }) : ''));
}
const titleOf = (a) => {
  if (a.tool === 'ExitPlanMode') return 'Plan ready: do you want it carried out?';
  return a.skill ? 'Load this large skill?' : 'Permission requested';
};
export function showPermission() {
  const covered = showAsk(showPermission); // a question card lies on top: what is under it is not on screen
  const my = shownRequests();
  const a = covered ? null : my[0] ?? null;
  if (a?.id !== shown?.id) { // another request (or none): a running hold must not approve it
    cancelHolds();
    $('hold-hint').classList.add('hidden');
  }
  if (a && a.id !== reasonFor) { reasonFor = a.id; reasonField.value = ''; }
  shown = a;
  arm.show(a?.id ?? null, armed);
  $('permission').classList.toggle('hidden', !a);
  offerLater(a);
  if (!a) return;
  const plan = a.tool === 'ExitPlanMode';
  $('permission-counter').textContent = !plan && my.length > 1 ? t('{n} more request(s) after this.', { n: my.length - 1 }) : '';
  // Another request or another chat asking must not fold an opened diff up again: only the counter above changes.
  const key = JSON.stringify([a, describe(a), targetText(a.machine), t('Allow')]);
  if (key === drawn) { noButtonFocus(); return; }
  drawn = key;
  nameAllButtons(a);
  $('permission-title').textContent = t(titleOf(a));
  aimHelpMark($('permission').querySelector('.help-mark'), plan ? 'permission-plan' : 'permission');
  $('permission-machine').parentElement.classList.toggle('hidden', plan || !!a.skill);
  for (const id of ['permission-input', 'deny-reason', 'plain-buttons', 'more-buttons']) $(id).classList.toggle('hidden', plan);
  for (const id of ['permission-plan', 'plan-buttons']) $(id).classList.toggle('hidden', !plan);
  $('permission-machine').textContent = targetText(a.machine);
  $('permission-description').textContent = describe(a);
  if (plan) { markdown($('permission-plan'), visibleText(a.plan || a.input?.plan || t('(Claude sent no plan text.)'))); noButtonFocus(); return; }
  const count = fillDiff($('permission-input'), a.tool, a.input, a.formerly, a.context);
  $('permission-input').classList.toggle('diff', !!count);
  if (!count) $('permission-input').textContent = visibleText(commandOf(a) ?? `${a.tool}\n${JSON.stringify(a.input, null, 2)}`);
  // Just like in the terminal: also "always allow on this machine" and "full auto"; not for a target outside the list
  // (the server says so with a.uncertain; requests without that field count as uncertain, so no rule).
  const adjustable = a.uncertain === false && !a.skill;
  $('allow-machine').classList.toggle('hidden', !adjustable);
  $('allow-machine').textContent = t('Always allow on {m} (this chat)', { m: targetText(a.machine) });
  $('allow-fixed').classList.toggle('hidden', !adjustable);
  $('allow-fixed').textContent = t('Always allow on {m} (all chats)', { m: targetText(a.machine) });
  // For write actions for which Steward can first make a fallback (snapshot, config copy, copy of a local file).
  prefixButton(a, (prefix) => decide(true, 'prefix', { prefix, id: a.id }), arm.ok);
  $('allow-fallback').classList.toggle('hidden', !a.fallback);
  $('allow-fallback').textContent = a.fallback ? t('↩ Allow + rollback point first ({w})', { w: a.fallback.text }) : '';
  noButtonFocus();
}

// The list can arrive after the question, or change while the dialog is open: only then draw the dialog again.
document.addEventListener('steward:go-list', () => { if ((shownRequests()[0]?.id ?? null) !== (shown?.id ?? null)) showPermission(); else offerLater(shown); });
$('permission-later').addEventListener('click', () => {
  for (const g of st.workplan?.go || []) later.add(g.id);
  showPermission();
  rearmGo();
});
const ALL_WARNING = 'WARNING: with "Everything free" Claude runs EVERYTHING in this chat without asking, with root on {m} and the rest. Only for this chat. Continue?';
const targetNames = () => site.targets.slice(0, 4).join(', ') || t('every machine');
// In the main chat of a running work plan the level reaches its items too: the warning names them and what is released.
const ALL_WARNING_PLAN = 'WARNING: with "Everything free" Claude runs EVERYTHING without asking, with root on {m} and the rest: in this chat, in the running items ({i}) of work plan {n} and in every item that starts later.';
export function allWarning() {
  const w = st.workplan;
  if (!w) return t(ALL_WARNING, { m: targetNames() });
  const lines = [t(ALL_WARNING_PLAN, { m: targetNames(), i: (w.active || []).map((a) => a.point).join(', ') || '–', n: w.name })];
  if (w.go?.length) lines.push(t('{q} open question(s) of these items are allowed at once.', { q: w.go.length }));
  return [...lines, t('Continue?')].join('\n\n');
}
export const planWarning = (name) => t('WARNING: with "Everything free" Claude runs EVERYTHING without asking, with root on {m} and the rest: in this chat and in every item of work plan {n}.', { m: targetNames(), n: name });
// "Allow everything" in the main chat or an item of a running plan counts for the whole plan (#308): the button says so.
const ALL_BUTTONS = [['allow-all', 'Allow everything in this chat (full auto)', 'Allow everything in the whole work plan (every item, full auto)'],
  ['plan-execute-all', 'Run, everything allowed', 'Run, everything allowed (also in every item of the work plan)']];
// The question about a large skill has its own answers; a level or a rule for a machine does not answer it.
const SKILL_BUTTONS = [['deny', 'Deny', 'Do not load'], ['allow', 'Allow', 'Load']];
function nameAllButtons(a) {
  for (const [id, action, skill] of SKILL_BUTTONS) { const b = $(id); b.dataset.t = a.skill ? skill : action; b.textContent = t(b.dataset.t); }
  $('allow-skill').classList.toggle('hidden', !a.skill);
  $('allow-all').classList.toggle('hidden', !!a.skill);
  for (const [id, chat, plan] of ALL_BUTTONS) { const b = $(id); b.dataset.t = a.workplan ? plan : chat; b.textContent = t(b.dataset.t); }
}
const FIXED_WARNING = 'Fixed rule: Claude may then do anything without asking on {m} in ALL chats (including new chats and scheduled tasks). You can remove it on the settings page. Continue?';
// decide(allow, rule, { reason, id, prefix }) answers the request on screen, never another one (#331): reason = deny message
// for Claude (#145); id = only decide if that request is still the one shown (a completed hold, #146); prefix = the
// command prefix for rule 'prefix' (#83).
export async function decide(allow, rule = null, { reason = null, id = null, prefix = null } = {}) {
  const a = shown;
  if (!a || (id && a.id !== id)) return;
  // A completed 1.5 s hold is the deliberate confirmation (#162): a confirm() on top was dismissed by unattended browsers,
  // so the hold then never approved. A hold only exists with id, so the id marks it.
  if (!id && (rule === 'all' || rule === 'run-all') && !confirm(allWarning())) return;
  if (rule === 'fixed' && !confirm(t(FIXED_WARNING, { m: targetText(a.machine) }))) return;
  takeRequest(a);
  showPermission();
  // When the call fails the question is usually still open on the server: put it back, otherwise the dialog is gone for good.
  await api('POST', `/api/permission/${a.id}`, { allow, rule, ...(reason ? { reason } : {}), ...(prefix ? { prefix } : {}) }).catch((e) => { answerFailed(a, e); showPermission(); showError(e); });
}
// Deny with a reason (#145). Capped in code points like the server (no half emoji); denying is safe, so the field may
// use the keyboard: Enter denies with the reason. Deny itself stays one tap.
const REASON_MAX = 500;
const reasonText = () => reasonField.value.trim() || null;
reasonField.addEventListener('input', () => {
  const chars = Array.from(reasonField.value);
  if (chars.length > REASON_MAX) reasonField.value = chars.slice(0, REASON_MAX).join('');
});
reasonField.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
  e.preventDefault();
  // A typed reason belongs to this request; an Enter without one may be the rest of the previous answer (#334).
  if (e.repeat || (!reasonText() && !arm.ready())) return;
  decide(false, null, { reason: reasonText() });
});
const answerButton = (id, fn) => mouseButton(id, (e) => { if (arm.ok(e)) fn(); });
answerButton('allow', () => decide(true));
answerButton('deny', () => decide(false, null, { reason: reasonText() }));
answerButton('allow-skill', () => decide(true, 'skill'));
answerButton('allow-fixed', () => decide(true, 'fixed'));
answerButton('allow-fallback', () => decide(true, 'fallback'));
answerButton('plan-execute', () => decide(true, 'run'));
// The wide grants need a 1.5 s hold with mouse or touch (#146); a tap only shows the hint, the keyboard does nothing.
const holdHint = () => { $('hold-hint').textContent = t('Hold the button for 1.5 seconds to confirm.'); $('hold-hint').classList.remove('hidden'); };
for (const [id, rule] of [['allow-machine', 'machine'], ['allow-all', 'all'], ['plan-execute-all', 'run-all']]) {
  ignoreEnterAndSpace($(id));
  holdButton($(id), {
    token: () => shown?.id ?? null,
    run: (request) => { $('hold-hint').classList.add('hidden'); if (request) decide(true, rule, { id: request }); },
    onShort: holdHint,
  });
}
$('plan-adjust').addEventListener('click', async (e) => { if (!realClick(e) || !arm.ok(e)) return; await decide(false); $('text').focus(); }); // Just type remarks about the plan in the chat
