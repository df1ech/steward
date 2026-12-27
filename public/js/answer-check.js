// "Check this answer" (#107): a button in the bar of an answer asks for a read-only second opinion. The verdict shows as
// a badge with the explanation behind it; a stored check (messages.details.check) shows again after a reload.
import { api } from './api.js';
import { t } from './language.js';
import { node } from './make-node.js';

const LABELS = { true: '✔ Correct', false: '✘ Wrong', partly: '◐ Partly correct', unsure: '? Unsure' };

// The verdict badge; the explanation is model text, so it goes in as text only.
export function checkBadge(check) {
  const verdict = Object.hasOwn(LABELS, check?.verdict) ? check.verdict : 'unsure';
  const det = node('details', { className: `answer-check verdict-${verdict}` },
    node('summary', { textContent: t(LABELS[verdict]) }), node('div', { className: 'answer-check-text', textContent: String(check?.text || '') }));
  return det;
}

// → { button, badge } for the bar and the place under the answer. `place(el)` puts the badge in the message.
export function checkButton(message, conversation, place) {
  let shown = message.details?.check ? checkBadge(message.details.check) : null;
  if (shown) place(shown);
  const b = node('button', { type: 'button', className: 'answer-check-button', textContent: t('✔ Check'), title: t('Second opinion on this answer (read-only, no actions)') });
  b.addEventListener('click', async (ev) => {
    ev.stopPropagation();
    if (!message.id || !conversation) return;
    b.disabled = true; b.textContent = t('Checking...');
    try {
      const check = await api('POST', `/api/conversations/${conversation}/messages/${message.id}/check`, {});
      const badge = checkBadge(check);
      if (shown) shown.replaceWith(badge); else place(badge);
      shown = badge; badge.open = true;
    } catch (e) {
      const err = node('p', { className: 'answer-check-error', role: 'alert', textContent: e.message });
      if (shown) shown.replaceWith(err); else place(err);
      shown = err;
    } finally { b.disabled = false; b.textContent = t('✔ Check'); }
  });
  return b;
}
