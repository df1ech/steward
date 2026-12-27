// Service worker of steward. Needed to install the site as an app.
// Deliberately NO cache of pages, API or live stream: everything always comes fresh from the server.
// Only if a page cannot be reached (not at home and no WireGuard) does it show an explanation page.
const CACHE = 'steward-offline-1.99';
const OFFLINE = '/static/offline.html';
// Everything the offline page needs: cached at install and answered from the cache when the network fails (#452).
const ASSETS = [OFFLINE, '/static/style.css', '/static/js/theme-boot.js', '/static/icon/icon-192.png'];

self.addEventListener('install', (/** @type {ExtendableEvent} */ e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => sw.skipWaiting()));
});

self.addEventListener('activate', (/** @type {ExtendableEvent} */ e) => {
  e.waitUntil(caches.keys().then((k) => Promise.all(k.filter((n) => n !== CACHE).map((n) => caches.delete(n)))).then(() => sw.clients.claim()));
});

self.addEventListener('fetch', (/** @type {FetchEvent} */ e) => {
  const page = e.request.mode === 'navigate';
  const { origin, pathname } = page ? sw.location : new URL(e.request.url);
  if (!page && (origin !== sw.location.origin || !ASSETS.includes(pathname))) return; // everything else goes untouched to the network
  e.respondWith(fetch(e.request).catch(async () => (await caches.match(page ? OFFLINE : pathname)) || Response.error()));
});

// The service worker scope. tsc checks this file with the DOM library only (no webworker library), so the parts
// that are used here are spelled out.
/**
 * @typedef {Event & { waitUntil(work: Promise<unknown>): void }} ExtendableEvent
 * @typedef {ExtendableEvent & { request: Request, respondWith(answer: Response | Promise<Response>): void }} FetchEvent
 * @typedef {ExtendableEvent & { data: { json(): object, text(): string } | null }} PushEvent
 * @typedef {ExtendableEvent & { oldSubscription: PushSubscription | null, newSubscription: PushSubscription | null }} SubscriptionChangeEvent
 * @typedef {ExtendableEvent & { notification: Notification, action?: string }} NotificationClickEvent
 * @typedef {{ id: string, deny?: string, allow?: string, allowed?: string, denied?: string, gone?: string, failed?: string }} Answer #84, from lib/push-labels.js
 * @typedef {{ url: string, frameType?: string, focus(): Promise<unknown>, navigate?(url: string): Promise<unknown>, postMessage(message: unknown): void }} WindowClient
 * @typedef {{ setAppBadge?(n: number): Promise<void>, clearAppBadge?(): Promise<void> }} BadgeNavigator
 * @typedef {NotificationOptions & { renotify?: boolean, actions?: { action: string, title: string }[] }} ShownOptions renotify and actions are honoured by browsers, not in the DOM types
 * @typedef {object} WorkerScope
 * @property {ServiceWorkerRegistration} registration
 * @property {{ claim(): Promise<void>, matchAll(options: object): Promise<WindowClient[]>, openWindow(url: string): Promise<unknown> }} clients
 * @property {() => Promise<void>} skipWaiting
 * @property {BadgeNavigator} navigator
 * @property {Location} location
 */
const sw = /** @type {WorkerScope} */ (/** @type {unknown} */ (self));

// #88: the app-icon badge = the number of Steward notifications on this device (where the Badging API exists).
async function drawBadge() {
  if (!sw.navigator?.setAppBadge) return;
  // The follow-up after a button ("Allowed") waits for nobody, so it does not count (#610).
  const n = (await sw.registration.getNotifications()).filter((x) => x.data?.kind !== 'answer').length;
  await (n ? sw.navigator.setAppBadge(n) : sw.navigator.clearAppBadge()).catch(() => {});
}

// #86: "resolved" = the question was answered or the chat seen elsewhere: close that notification here too. A push
// must show something (userVisibleOnly, also when the old one was already swiped away), so a silent one with the
// same tag replaces it and is closed right away.
/** @param {{ tag?: string, conversation?: string }} d */
async function closeResolved(d) {
  const tag = String(d.tag || 'steward-resolved');
  await sw.registration.showNotification('Steward', /** @type {ShownOptions} */ ({ tag, silent: true, renotify: false, body: '', data: { conversation: d.conversation || null } }));
  for (const n of await sw.registration.getNotifications({ tag })) n.close();
  await drawBadge();
}

// #84: the buttons of a permission notification. Only when the server sent a question id (a low-risk question, a
// device whose session may post); never "always allow". Without support for actions the tap simply opens the app.
/** @param {{ kind?: string, answer?: Answer }} d @returns {Answer | null} */
function answerOf(d) {
  const a = d.kind === 'permission' ? d.answer : null;
  return a && typeof a.id === 'string' && a.id ? a : null;
}

// notifications (Web Push) from Steward. The server only sends title, short text, the conversation id and (#84) maybe
// the id of a question that may be answered right here.
self.addEventListener('push', (/** @type {PushEvent} */ e) => {
  /** @type {{ kind?: string, title?: string, text?: string, tag?: string, conversation?: string, answer?: Answer }} */
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { title: 'Steward', text: e.data?.text() || '' }; }
  if (d.kind === 'resolved') { e.waitUntil(closeResolved(d)); return; }
  const answer = answerOf(d);
  e.waitUntil(sw.registration.showNotification(d.title || 'Steward', /** @type {ShownOptions} */ ({
    body: d.text || '', tag: d.tag || 'steward', renotify: true,
    icon: '/static/icon/icon-192.png', badge: '/static/icon/favicon-48.png',
    requireInteraction: d.kind === 'permission' || d.kind === 'toestemming' || d.kind === 'plan',
    ...(answer ? { actions: [{ action: 'deny', title: answer.deny || 'Deny' }, { action: 'allow', title: answer.allow || 'Allow once' }] } : {}),
    data: { url: d.conversation ? `/#g=${d.conversation}` : '/', conversation: d.conversation || null, kind: d.kind || null, answer, tag: d.tag || 'steward' },
  })).then(drawBadge));
});

// #86: the browser rotated the subscription. Register the new one with the normal login; with a window lock (passkey
// per window) only a page can do that, so it also goes to every open page (presence.js sends it on).
self.addEventListener('pushsubscriptionchange', (/** @type {SubscriptionChangeEvent} */ e) => {
  e.waitUntil((async () => {
    const old = e.oldSubscription?.endpoint || null;
    let sub = e.newSubscription;
    if (!sub) {
      const key = e.oldSubscription?.options?.applicationServerKey;
      if (!key) return;
      sub = await sw.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    }
    const body = JSON.stringify({ old, subscription: sub.toJSON() });
    const r = await fetch('/api/push/renew', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body }).catch(() => null);
    if (r?.ok) return;
    for (const c of await sw.clients.matchAll({ type: 'window', includeUncontrolled: true })) c.postMessage({ type: 'steward-push-renew', old, subscription: sub.toJSON() });
  })());
});

// Bring an open Steward window to the front (and to the conversation), otherwise open a new one.
/** @param {string} url */
async function openApp(url) {
  const windows = await sw.clients.matchAll({ type: 'window', includeUncontrolled: true });
  // Whole windows only (not a panel of /split). The one that shows the conversation wins, then a chat page; a window with
  // Memory, Settings or Terminal is left where it is (#451).
  const own = windows.filter((c) => new URL(c.url).origin === sw.location.origin && c.frameType !== 'nested');
  const target = own.find((c) => c.url.endsWith(url)) || own.find((c) => new URL(c.url).pathname === '/');
  if (!target) { await sw.clients.openWindow(url); return; }
  await target.focus();
  if (!target.url.endsWith(url) && target.navigate) await target.navigate(url).catch(() => sw.clients.openWindow(url));
}

// A short follow-up notification after a button (#84): what happened, or why it did not work. Tapping it opens the app.
// quiet: the answer went through (no sound); a failure does make itself heard.
/** @param {string} tag @param {string} body @param {string} url @param {string | null} conversation @param {boolean} [quiet] */
function followUp(tag, body, url, conversation, quiet = false) {
  return sw.registration.showNotification('Steward', /** @type {ShownOptions} */ ({
    body, tag: `${tag}-answer`, renotify: !quiet, silent: quiet, requireInteraction: false,
    icon: '/static/icon/icon-192.png', badge: '/static/icon/favicon-48.png', data: { url, conversation, kind: 'answer' },
  }));
}

// #84: Deny / Allow once. Same origin, so the cookie and the Origin header go along (the server's CSRF check); the
// window lock is never bypassed (no buttons then). Never a silent failure: 409 says "already answered"; anything else
// (logged out, locked, offline, refused) shows a notification and opens the app at the question.
/** @param {{ url?: string, conversation?: string | null, answer: Answer, tag?: string }} data @param {boolean} allow */
async function answerHere(data, allow) {
  const a = data.answer;
  const url = data.url || '/';
  const tag = data.tag || 'steward';
  /** @type {Response | null} */
  let r = null;
  try {
    r = await fetch(`/api/permission/${encodeURIComponent(a.id)}`, {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ allow, via: 'notification' }),
    });
  } catch { r = null; }
  if (r?.ok) { await followUp(tag, (allow ? a.allowed : a.denied) || (allow ? 'Allowed' : 'Denied'), url, data.conversation || null, true); return; }
  if (r?.status === 409) { await followUp(tag, a.gone || 'This question was already answered.', url, data.conversation || null, true); return; }
  await followUp(tag, a.failed || 'Could not answer from the notification: tap to open Steward.', url, data.conversation || null).catch(() => {});
  await openApp(url).catch(() => {});
}

// Tapping the notification opens the app; a button of a permission notification (#84) answers the question instead.
self.addEventListener('notificationclick', (/** @type {NotificationClickEvent} */ e) => {
  e.notification.close();
  const data = e.notification.data || {};
  const url = data.url || '/';
  const answer = data.answer && (e.action === 'allow' || e.action === 'deny') ? e.action === 'allow' : null;
  e.waitUntil((async () => {
    if (answer !== null) await answerHere(data, answer);
    else await openApp(url);
    await drawBadge();
  })());
});
