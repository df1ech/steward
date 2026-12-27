// Presence of the chat page (#85) and push hygiene in the page (#86).
// The server holds a push only while this page is visible, shows that chat and had real input recently; so the page
// reports how long ago the last input was (its own clock, no time comparison with the server) and which chat it shows.
import { api } from './api.js';
import { isAdmin } from './me.js';
import { st } from './chat-core.js';

const PRESENCE_MS = 45_000;
const INPUT_REPORT_MS = 15_000; // while you keep using the page, at most one extra report per 15 s

// pageId only tells the server which tab reports; no secret.
const pageId = crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2); // nosemgrep: node_insecure_random_generator
let lastInput = Date.now();
let lastReport = 0;
let lastChat = null;

// A hidden tab says so once: the server only counts visible pages and forgets one that is silent (#616).
let saidHidden = false;
const report = () => {
  if (document.hidden && saidHidden) return Promise.resolve();
  saidHidden = document.hidden;
  lastReport = Date.now();
  lastChat = st.conversation;
  return api('POST', '/api/present', { id: pageId, visible: !document.hidden, idleMs: Math.max(0, Date.now() - lastInput), conversation: st.conversation || null }).catch(() => {});
};
// Real input only: keys, pointer, wheel, touch. Focus or a visible tab alone do not count.
const onInput = (e) => {
  if (e.isTrusted === false) return;
  lastInput = Date.now();
  if (Date.now() - lastReport > INPUT_REPORT_MS || st.conversation !== lastChat) report();
};
for (const name of ['keydown', 'pointerdown', 'wheel', 'touchstart']) addEventListener(name, onInput, { passive: true, capture: true });

// #86: a notification about the chat you are now looking at is stale: close it on this device.
export async function closeShownNotifications(conversation = st.conversation) {
  if (!conversation || document.hidden || !navigator.serviceWorker?.getRegistration) return;
  const reg = await navigator.serviceWorker.getRegistration().catch(() => null);
  const list = reg?.getNotifications ? await reg.getNotifications().catch(() => []) : [];
  for (const n of list) if (n.data?.conversation === conversation) n.close();
}

document.addEventListener('visibilitychange', () => { report(); closeShownNotifications(); });
addEventListener('hashchange', () => setTimeout(() => { report(); closeShownNotifications(); }, 0));
setInterval(report, PRESENCE_MS);
report();

// #86: the service worker got a new subscription (pushsubscriptionchange) but could not register it itself (window
// lock: only a page has the window key). It hands it to the page, which sends it with the normal login.
navigator.serviceWorker?.addEventListener?.('message', async (e) => {
  const d = e.data;
  if (d?.type !== 'steward-push-renew' || !d.subscription || !(await isAdmin())) return;
  api('POST', '/api/push/renew', { old: d.old || null, subscription: d.subscription }).catch(() => { /* offline: Settings shows the state */ });
});

// #84: bind this device's push subscription to the current session, so its permission notifications can carry
// Deny / Allow once after a new login too. Best effort: a user without notifications or a non-admin simply gets nothing.
(async () => {
  const reg = await navigator.serviceWorker?.getRegistration?.().catch(() => null);
  const sub = reg?.pushManager ? await reg.pushManager.getSubscription().catch(() => null) : null;
  if (sub?.endpoint && await isAdmin()) await api('POST', '/api/push/bind', { endpoint: sub.endpoint }).catch(() => { /* offline */ });
})();
