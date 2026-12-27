// Message actions: rewind, fork (branch) and handoff.
import { t } from './language.js';
import { api } from './api.js';
import { addCheckpointChoice } from './checkpoint-ui.js';
import { $, $field, act, blockedWhileBusy, errorText, paragraph, showError, st } from './chat-core.js';
import { setComposer } from './chat-draft.js';

// Rewind: first a dry run (what would change?), then choose and confirm.
export async function rewindWindow(b) {
  if (blockedWhileBusy()) return;
  const el = $('rewind-content'); el.replaceChildren();
  el.append(paragraph(t('Back to before: "{t}"', { t: b.text.replace(/\s+/g, ' ').slice(0, 120) }), ''), paragraph(t('Checking what would change...')));
  $('rewind').classList.remove('hidden');
  let r;
  try { r = await api('POST', `/api/conversations/${st.conversation}/rewind`, { message: b.id, test: true }); } catch (e) { el.lastChild.textContent = errorText(e); return; }
  el.lastChild.remove();
  // Only the conversation; restoring files has been dropped (Steward uses the Claude CLI).
  el.append(paragraph(r.conversation.can ? t('Rewind the chat: the {n} messages from here on disappear; your message goes back into the input box', { n: r.conversation.messages }) : t('Chat: not possible (message not in the transcript)'), ''));
  el.append(paragraph(t('Commands (Bash) are not restored; files only if you tick the box below.')));
  const files = await addCheckpointChoice(el, b.id);
  const k = document.createElement('div'); k.className = 'buttons';
  const no = Object.assign(document.createElement('button'), { type: 'button', className: 'deny', textContent: t('Cancel') });
  const yes = Object.assign(document.createElement('button'), { type: 'button', className: 'allow', textContent: t('Rewind') });
  yes.disabled = !r.conversation.can;
  no.addEventListener('click', () => $('rewind').classList.add('hidden'));
  yes.addEventListener('click', async () => {
    yes.disabled = true; yes.textContent = t('Working...');
    try {
      await files.restoreFirst();
      const x = await api('POST', `/api/conversations/${st.conversation}/rewind`, { message: b.id });
      $('rewind').classList.add('hidden');
      if (x.text) setComposer(x.text);
    } catch (e) { showError(e); yes.disabled = false; yes.textContent = t('Rewind'); }
  });
  k.append(no, yes); el.append(k);
}

// Fork: a new chat from this point.
let branchBusy = false;
export async function branch(bid = null) {
  if (!st.conversation || branchBusy) return;
  if (blockedWhileBusy()) return;
  branchBusy = true;
  try {
    const r = await api('POST', `/api/conversations/${st.conversation}/fork`, { message: bid });
    await act.open(r.id);
    if (r.text) setComposer(r.text);
    $('text').focus();
  } catch (e) { showError(e); } finally { branchBusy = false; }
}

// Handoff: Claude writes a handover note, which starts a new chat.
let handoffBusy = false;
export async function handoff() {
  if (!st.conversation || handoffBusy) return;
  if (blockedWhileBusy()) return;
  handoffBusy = true;
  // On both handoff buttons you can see that writing is in progress (moving bar plus seconds).
  const buttons = [$field('action-handoff'), $field('handoff-now')].filter(Boolean).map((k) => ({ k, label: k.textContent }));
  const start = Date.now();
  const tap = () => { const sec = Math.round((Date.now() - start) / 1000); for (const { k } of buttons) k.textContent = `${t('🤝 Writing handoff…')} ${sec}s`; };
  for (const { k } of buttons) { k.disabled = true; k.classList.add('writes'); }
  tap(); const timer = setInterval(tap, 1000);
  try {
    const r = await api('POST', `/api/conversations/${st.conversation}/handoff`, {});
    await act.open(r.id);
    setComposer(r.text);
  } catch (e) { showError(e); } finally {
    clearInterval(timer); handoffBusy = false;
    for (const { k, label } of buttons) { k.textContent = label; k.disabled = false; k.classList.remove('writes'); }
  }
}
// A handoff made from the bell: the text waits in sessionStorage for the new chat.
export function handoffText() {
  const key = `steward-handoff-${st.conversation}`;
  try { const x = sessionStorage.getItem(key); if (x) { sessionStorage.removeItem(key); setComposer(x); } } catch { /* no storage */ }
}
