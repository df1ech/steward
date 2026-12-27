// Side questions (/aside, short /btw).
import { t } from './language.js';
import { api } from './api.js';
import { $, showError, st } from './chat-core.js';
import { copyButton, markdown } from './chat-markdown.js';

// Side question (/aside): the answer comes in a card, not in the conversation. → false when it was not asked.
export async function sideQuestion(question) {
  if (!st.conversation) { alert(t('A side question is about a chat: open or start a chat first.')); return false; }
  try { await api('POST', `/api/conversations/${st.conversation}/side-question`, { question }); return true; } catch (e) { showError(e); return false; }
}
export function showSideQuestions() {
  const el = $('side-questions'); el.replaceChildren();
  const list = st.sideQuestions.filter((z) => z.conversation === st.conversation);
  el.classList.toggle('hidden', !list.length);
  for (const z of list) {
    const card = document.createElement('div'); card.className = 'side-question';
    const head = document.createElement('div'); head.className = 'panel-head';
    const title = document.createElement('strong'); title.textContent = t('Side question: {v}', { v: z.question });
    const away = document.createElement('button'); away.type = 'button'; away.className = 'icon'; away.textContent = '✕'; away.title = t('Close');
    away.addEventListener('click', () => { st.sideQuestions = st.sideQuestions.filter((x) => x !== z); showSideQuestions(); });
    head.append(title, away);
    const i = document.createElement('div'); i.className = 'content';
    if (z.ready && z.text) markdown(i, z.text); else i.textContent = z.text || t('Claude is thinking...');
    card.append(head, i);
    if (z.error) card.append(Object.assign(document.createElement('p'), { className: 'sub error', textContent: z.error }));
    if (z.ready && z.text) card.append(copyButton(z.text));
    el.append(card);
  }
}
export function sideQuestionInside(d) {
  let z = st.sideQuestions.find((x) => x.id === d.id);
  if (!z) { z = { id: d.id, conversation: d.conversation }; st.sideQuestions.push(z); st.sideQuestions = st.sideQuestions.slice(-5); }
  Object.assign(z, { question: d.question, text: d.text, ready: d.ready, error: d.error });
  if (d.conversation === st.conversation) showSideQuestions();
}
