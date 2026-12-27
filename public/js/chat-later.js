// "Send later": a clock button next to Send. Choose a time or "when the limit resets"; scheduled messages are listed with cancel.
import { fixedText, t } from './language.js';
import { api } from './api.js';
import { $, showError, st } from './chat-core.js';
import { input, readDraft, saveDraft } from './chat-draft.js';
import { registerEscape } from './commands.js';
import { dateTime, latest } from './util.js';

const pop = Object.assign(document.createElement('div'), { id: 'later-pop', className: 'later-pop hidden' });
const clock = Object.assign(document.createElement('button'), { type: 'button', id: 'later', textContent: '🕐', className: 'later-button' });
fixedText(clock, '', { title: 'Send later', 'aria-label': 'Send later' });
$('send').before(clock);
$('input').append(pop);

const laterEl = (tag, props = {}) => Object.assign(document.createElement(tag), props);
const base = () => `/api/conversations/${st.conversation}/later`;

let planning = false; // one POST at a time: a second tap must not schedule the message twice (#432)
async function schedule(body) {
  if (planning) return;
  const chat = st.conversation, text = input().value.trim();
  const refuse = (why) => showError(new Error(why));
  if (!text) { refuse(t('Write the message first.')); return; }
  if (st.attachments.length) { refuse(t('Attachments cannot be scheduled: remove them or send the message now.')); return; }
  planning = true;
  const buttons = /** @type {NodeListOf<HTMLButtonElement>} */ (pop.querySelectorAll(':scope > button'));
  for (const b of buttons) b.disabled = true;
  try {
    await api('POST', `/api/conversations/${chat}/later`, { text, ...body });
    // Only what was scheduled is removed, from the chat it was typed in.
    if (st.conversation !== chat) { if (readDraft(chat).trim() === text) saveDraft(chat, ''); }
    else {
      if (input().value.trim() === text) { input().value = ''; input().dispatchEvent(new Event('input')); }
      await show();
    }
  } catch (e) { showError(e); }
  finally { planning = false; for (const b of buttons) b.disabled = false; }
}

const showing = latest(); // opened, closed and opened again: the earlier list must not be added as well (#852)
async function show() {
  const current = showing();
  pop.replaceChildren();
  const when = laterEl('input', { type: 'datetime-local' });
  when.setAttribute('aria-label', t('Time to send'));
  const at = laterEl('button', { type: 'button', textContent: t('Send at this time') });
  at.addEventListener('click', () => {
    const ms = Date.parse(when.value);
    if (Number.isFinite(ms)) schedule({ at: ms }); else showError(new Error(t('Choose a date and time first.')));
  });
  const reset = laterEl('button', { type: 'button', textContent: t('Send when the session limit resets') });
  reset.addEventListener('click', () => schedule({ reset: true }));
  pop.append(when, at, reset);
  const list = await api('GET', base()).catch(() => null);
  if (!current()) return;
  for (const x of list?.items || []) {
    const row = laterEl('div', { className: 'later-item' });
    const cancel = laterEl('button', { type: 'button', textContent: '✕' });
    cancel.title = t('Cancel');
    cancel.addEventListener('click', async () => { await api('DELETE', `${base()}/${x.id}`).catch(showError); show(); });
    row.append(laterEl('span', { textContent: `${dateTime(x.at)} — ${x.text.slice(0, 60)}` }), cancel);
    pop.append(row);
  }
}

clock.addEventListener('click', async () => {
  if (!st.conversation) { showError(new Error(t('Send the first message of this chat first; then you can schedule the next one.'))); return; }
  pop.classList.toggle('hidden');
  if (!pop.classList.contains('hidden')) await show();
});

// The popup closes on an outside click, on Escape (top layer, #259) and when another chat opens (#263).
const closePop = () => pop.classList.add('hidden');
registerEscape('popup', () => !pop.classList.contains('hidden'), closePop);
document.addEventListener('click', (e) => { if (!pop.classList.contains('hidden') && !pop.contains(/** @type {Node} */ (e.target)) && !clock.contains(/** @type {Node} */ (e.target))) closePop(); }, true); // capture: other popup buttons stop the click there (#852)
document.addEventListener('steward:chat-open', closePop);
