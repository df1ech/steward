// The "context is full" question.
import { t, loc } from './language.js';
import { api } from './api.js';
import { pendingFor, onPending } from './bell.js';
import { $, PANEL, barButton, blockedWhileBusy, errorText, noButtonFocus, seenList, showError, st } from './chat-core.js';
import { sendText } from './chat-send.js';
import { setSwitch } from './chat-options.js';
import { handoff } from './chat-actions.js';

const POSTPONE_TOKENS = 60_000;
const POSTPONE_LIMIT = 2_000_000;
const CLOSE_AFTER_REPORT_MS = 1800;

// The choices of the question; also used by the notice in the message list.
export function fullActions(b, close, report) {
  const ctx = b.details?.context || st.usage?.context || 0;
  return [
    { text: t('🤝 Make handoff'), title: t('Summary for a fresh chat'), fn: () => { close(); handoff(); } },
    { text: t('🗜 Compact'), title: t('Summarise the chat and continue'), fn: () => { close(); if (!blockedWhileBusy()) sendText('/compact').catch(showError); } },
    // In a work plan subchat, continuing also lets the chain continue (otherwise the server does nothing).
    { text: t('➡ Continue this time'), title: t('Do nothing and just continue'), fn: () => { close(); api('POST', `/api/conversations/${st.conversation}/workplan/further`, {}).catch(showError); } },
    { text: t('⏱ Postpone +60k'), title: t('Ask again only once the context has grown by 60,000 tokens'), fn: async () => {
      const until = Math.min(POSTPONE_LIMIT, Math.round(ctx) + POSTPONE_TOKENS);
      try {
        await setSwitch({ fullFrom: until });
        report(t('Question postponed until {n} tokens', { n: until.toLocaleString(loc()) }), true);
      } catch (x) { report(errorText(x)); }
    } },
    { text: t('🚫 Ignore'), title: t('Stop asking this question in this chat'), fn: () => showFullQuestion(b, true) },
  ];
}
let fullMessage = null, fullConversation = null, fullWait = null;
const seen = seenList('steward-full-question');
// The When-full question as a popup (mobile and desktop), once per question message.
// Not in a split panel that is not active: there the question waits until the panel gets the focus.
export function fullQuestionMay(b) {
  if (!b?.details?.fullChoice || seen.has(b.id)) return;
  if (PANEL && !document.hasFocus()) { fullWait = { b, g: st.conversation }; return; }
  seen.add(b.id);
  showFullQuestion(b);
}
// The popup also names the work plan and the item it belongs to (from the bell list; it follows when the list changes).
function showFullPlan() {
  const item = pendingFor(st.conversation).find((x) => x.kind === 'full' && x.conversation === st.conversation);
  const p = $('full-question-plan');
  p.textContent = item?.plan ? t('📋 {plan} · item {n}', { plan: item.plan, n: item.point }) : '';
  p.classList.toggle('hidden', !item?.plan);
}
onPending(() => { if (!$('full-question').classList.contains('hidden')) showFullPlan(); });
function closeFullQuestion() { $('full-question').classList.add('hidden'); fullMessage = null; }
function showFullQuestion(b, ignore = false) {
  fullMessage = b; fullConversation = st.conversation; fullWait = null;
  const threshold = st.usage?.threshold || Math.max(st.cfg?.compact_threshold || 0, st.switches.fullFrom || 0); // A threshold set for this conversation wins
  const ctx = b.details?.context || st.usage?.context || 0;
  $('full-question-info').textContent = t('Context: {a} tokens · threshold: {b} tokens', { a: ctx.toLocaleString(loc()), b: threshold ? threshold.toLocaleString(loc()) : '?' });
  const buttons = $('full-question-buttons'), notification = $('full-question-notification');
  notification.textContent = ''; buttons.replaceChildren();
  const button = (text, title, fn, className = '') => { const k = barButton(text, title, fn); if (className) k.className = className; buttons.append(k); };
  if (ignore) {
    notification.textContent = t('Sure? Steward will then stop asking this in this chat. You can undo this via When full.');
    button(t('Yes, ignore'), t('Set When full to nothing'), async () => {
      try { await setSwitch({ atFull: 'nothing' }); closeFullQuestion(); }
      catch (x) { notification.textContent = errorText(x); }
    }, 'danger');
    button(t('Cancel choice'), t('Back to the choices'), () => showFullQuestion(b));
  } else {
    for (const a of fullActions(b, closeFullQuestion, (text, ready) => {
      notification.textContent = text;
      if (ready) { buttons.replaceChildren(); setTimeout(() => { if (fullMessage === b) closeFullQuestion(); }, CLOSE_AFTER_REPORT_MS); }
    })) button(a.text, a.title, a.fn);
  }
  showFullPlan();
  $('full-question').classList.remove('hidden');
  noButtonFocus();
}
// Opening another conversation: its question is gone, and a waiting one no longer applies.
export function forgetFullQuestion(id) {
  if (fullMessage && fullConversation !== id) closeFullQuestion();
  fullWait = null;
}
// After opening a conversation: the last question, if no user message came after it.
export function fullQuestionAfterOpen(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user') return;
    if (messages[i].details?.fullChoice) return fullQuestionMay(messages[i]);
  }
}
if (PANEL) addEventListener('focus', () => { const w = fullWait; fullWait = null; if (w && w.g === st.conversation) fullQuestionMay(w.b); });
