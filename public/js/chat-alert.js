// Alert link: a new chat with the alert filled in.
import { t } from './language.js';
import { api } from './api.js';
import { readNotification } from './notification.js';
import { PANEL, st } from './chat-core.js';
import { saveDraft, setComposer } from './chat-draft.js';
import { open } from './chat-open.js';

// /nieuw?melding=… (the alert link of the monitoring) redirects to /#m=<base64url>. Remove it from the address bar right away and keep it in sessionStorage
// (survives unlocking this window); then a new chat (level read, model auto) with the
// input field filled in. Never send automatically: the user taps send.
const NOTIFICATION_KEY = 'steward-melding';
if (!PANEL) {
  const m = location.hash.match(/^#m=([\w-]+)$/)?.[1];
  if (m) { try { sessionStorage.setItem(NOTIFICATION_KEY, m); } catch { /* no storage */ } history.replaceState(null, '', `/${location.search}`); }
}
export async function notificationChat() {
  let b64 = null;
  try { b64 = sessionStorage.getItem(NOTIFICATION_KEY); } catch { return; }
  if (!b64) return;
  const m = readNotification(b64);
  if (!m) { sessionStorage.removeItem(NOTIFICATION_KEY); alert(t('Invalid or too long alert.')); return; }
  const { id } = await api('POST', '/api/conversations', { level: 'read', model: 'auto', effort: '' });
  sessionStorage.removeItem(NOTIFICATION_KEY);
  await api('PATCH', `/api/conversations/${id}`, { title: `${t('Alert:')} ${m.host} ${m.service}`.trim() });
  await open(id);
  const what = m.service ? `${m.host} / ${m.service}` : m.host;
  // As a draft (#844), and only into the box of this new chat: the user may have moved on meanwhile.
  const text = m.output
    ? t('Alert from {bron}: {wat} is {toestand}: {uitvoer}. Do the read-only checks yourself (logs, status) and tell me what is going on.', { bron: m.source, wat: what, toestand: m.state, uitvoer: m.output })
    : t('Alert from {bron}: {wat} is {toestand}. Do the read-only checks yourself (logs, status) and tell me what is going on.', { bron: m.source, wat: what, toestand: m.state });
  if (st.conversation === id) setComposer(text); else saveDraft(id, text);
}
