// Notifications on your devices via Web Push: done, permission needed, plan done, error.
// Also works when the app is closed (the browser receives the push via the push service of Google or Mozilla).
// By default only if no Steward window is visibly open ("absent").
import fs from 'node:fs';
import crypto from 'node:crypto';
import webpush from 'web-push';
import { db, setting, setSetting, event } from './db.js';
import { config, readCredential } from './config.js';
import { mask } from './mask.js';
import { addColumn } from './util.js';
import * as presence from './push-presence.js';
import { serviceWorkerMayPost } from './auth.js';
import { answerLabels } from './push-labels.js';
import { dispatch as dispatchChannels } from './push-channels.js';

db.exec(`CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint TEXT PRIMARY KEY, keys TEXT NOT NULL, name TEXT, created INTEGER NOT NULL, last INTEGER)`);
// #86: the last failure per device, shown in Settings (status code and a short reason, never the endpoint or keys).
addColumn(db, 'push_subscriptions', 'last_failure TEXT');
addColumn(db, 'push_subscriptions', 'last_failure_at INTEGER');
// #84: the token hash of the session that subscribed or last opened a page on this device. Only with a session whose
// service worker may post (lib/auth.js serviceWorkerMayPost) does a permission notification get Deny / Allow once.
addColumn(db, 'push_subscriptions', 'session TEXT');

// The VAPID key pair is created once and stays in the database (the secret half never goes to the page).
function vapid() {
  let v = setting('vapid');
  // A database restored from an archive has no private key (archives never carry it): make a new pair; the old
  // subscriptions were made for the old key, so they go.
  if (!v?.publicKey || !v?.privateKey) {
    v = webpush.generateVAPIDKeys();
    setSetting('vapid', v);
    db.prepare('DELETE FROM push_subscriptions').run();
  }
  return v;
}
export const publicKey = () => vapid().publicKey;

// The push services of the browsers. Steward posts to the endpoint of a subscription, so any other host would turn
// it into a request to an address of the subscriber's choosing (an internal one too).
const PUSH_SERVICES = ['fcm.googleapis.com', 'android.googleapis.com', 'push.services.mozilla.com', 'push.apple.com', 'notify.windows.com'];
function knownPushService(endpoint) {
  let u;
  try { u = new URL(String(endpoint)); } catch { return false; }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return false;
  return PUSH_SERVICES.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`)) || config.notify.push.extra_hosts.includes(u.hostname);
}
export function subscribe(ab, name, session = null) {
  const endpoint = String(ab?.endpoint || '');
  if (!knownPushService(endpoint) || !ab?.keys?.p256dh || !ab?.keys?.auth) throw new Error('Invalid push subscription: unknown push service.');
  db.prepare(`INSERT INTO push_subscriptions (endpoint, keys, name, created, session) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(endpoint) DO UPDATE SET keys = excluded.keys, name = excluded.name, session = COALESCE(excluded.session, session)`)
    .run(endpoint, JSON.stringify({ p256dh: ab.keys.p256dh, auth: ab.keys.auth }), String(name || '').slice(0, 80), Date.now(), session ? String(session) : null);
  event('notifications', `Notifications turned on for ${name || 'a device'}`);
}
export function signOut(endpoint) { db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(String(endpoint || '')); }
export const subscriptions = () => db.prepare('SELECT endpoint, name, created, last, last_failure, last_failure_at FROM push_subscriptions ORDER BY created').all();

// #86: the browser rotated the subscription (pushsubscriptionchange). The new one replaces the old row and keeps its
// name; an old endpoint that is not ours is simply ignored (the new one is still checked like any subscription).
export function renew(oldEndpoint, ab, session = null) {
  const old = oldEndpoint ? db.prepare('SELECT name, session FROM push_subscriptions WHERE endpoint = ?').get(String(oldEndpoint)) : null;
  subscribe(ab, old?.name || 'renewed device', session || old?.session || null);
  if (old && String(oldEndpoint) !== String(ab?.endpoint)) signOut(oldEndpoint);
}

// ---------- is anyone watching? (lib/push-presence.js, #85) ----------
// visible: boolean; extra = { idleMs, conversation } from pages of this version.
export function setPresent(id, visible, extra = {}) { presence.setPresent(id, { ...extra, visible: visible === true }); }
export const someoneLooks = () => presence.someoneLooks();

// #86 Topic: the push service keeps only the newest undelivered message per topic, so a phone that was offline gets one
// "done" per chat instead of a pile, and a "resolved" replaces the permission push it resolves. A keyed hash, so the
// push service does not learn chat ids; at most 32 base64url characters (RFC 8030).
export function topicOf(tag, key = vapid().privateKey) {
  return crypto.createHmac('sha256', `steward-topic:${key}`).update(String(tag)).digest('base64url').slice(0, 32);
}
const tagOf = (kind, conversation) => (conversation ? `${kind}-${conversation}` : kind);

// Tags of pushes that were actually sent and may still be on a screen, so a "resolved" push is only sent when there is
// something to close.
// #84: a page of this device is open in this session: bind its subscription to the session (after a new login the
// device keeps its buttons). Only an existing subscription; → true when one was bound.
export function bindSession(endpoint, session) {
  if (!endpoint || !session) return false;
  return db.prepare('UPDATE push_subscriptions SET session = ? WHERE endpoint = ?').run(String(session), String(endpoint)).changes > 0;
}

const SENT_KEEP_MS = 3600_000;
const sent = new Map(); // tag -> time
const sending = new Map(); // tag -> promise of the pushes on their way
function rememberSent(tag) {
  const now = Date.now();
  for (const [t, at] of sent) if (at < now - SENT_KEEP_MS) sent.delete(t);
  sent.set(tag, now);
}

// answer (#84): a question id; only devices whose session may post get it (with the button labels).
async function pushAll(payload, { urgent, topic, answer = null }) {
  const list = db.prepare('SELECT endpoint, keys, session FROM push_subscriptions').all();
  if (!list.length) return 0;
  const v = vapid();
  const data = JSON.stringify(payload);
  const withAnswer = answer ? JSON.stringify({ ...payload, answer: { id: String(answer), ...answerLabels() } }) : data;
  let n = 0;
  await Promise.all(list.map(async (a) => {
    try {
      await webpush.sendNotification({ endpoint: a.endpoint, keys: JSON.parse(a.keys) }, answer && serviceWorkerMayPost(a.session) ? withAnswer : data, {
        vapidDetails: { subject: config.notify.push.vapid_subject, publicKey: v.publicKey, privateKey: v.privateKey },
        TTL: urgent ? 3600 : 600, urgency: urgent ? 'high' : 'normal', timeout: 15000, ...(topic ? { topic } : {}),
      });
      db.prepare('UPDATE push_subscriptions SET last = ? WHERE endpoint = ?').run(Date.now(), a.endpoint);
      n++;
    } catch (e) {
      // 404/410: the device has revoked the notifications; remove the subscription.
      if (e.statusCode === 404 || e.statusCode === 410) { signOut(a.endpoint); return; }
      const why = `${String(e.statusCode || '')} ${String(e.body || e.message).slice(0, 200)}`.trim();
      db.prepare('UPDATE push_subscriptions SET last_failure = ?, last_failure_at = ? WHERE endpoint = ?').run(why.slice(0, 200), Date.now(), a.endpoint);
      event('error', `Notification not sent: ${why}`);
    }
  }));
  return n;
}

// kind: done | permission | plan | error | test. always: true (test notification) bypasses the setting and the presence.
// stillOpen() (optional): false once the reason is dealt with; a held push (#85) is then dropped.
// machine (optional): the machine name of a permission question; the generic channels (#87) get that, not the text.
// answer (optional, #84): the id of a permission question that may be answered from the notification.
/**
 * @param {string} kind
 * @param {{ title: string, text?: string, conversation?: string | null, urgent?: boolean, always?: boolean, stillOpen?: () => boolean, machine?: string | null, answer?: string | null }} o
 */
export async function report(kind, { title, text = '', conversation = null, urgent = false, always = false, stillOpen = undefined, machine = null, answer = null }) {
  const state = setting('notifications') || 'absent';
  if (!always && state === 'off') return;
  const tag = tagOf(kind, conversation);
  const payload = { kind, title: mask(title).slice(0, 120), text: mask(text || '').slice(0, 300), conversation, tag }; // masked before cutting; it is shown on a lock screen
  const deliver = async () => {
    // A held push whose reason is gone by now is not sent (also checked right before sending).
    if (stillOpen && stillOpen() === false) return;
    const push = pushAll(payload, { urgent, topic: conversation && kind !== 'test' ? topicOf(tag) : null, answer: kind === 'permission' ? answer : null })
      .then((n) => { if (n) rememberSent(tag); });
    // resolved() waits for this: a slow push service must not let a quick answer overtake the notification itself.
    const all = Promise.allSettled([sending.get(tag), push]);
    sending.set(tag, all);
    all.then(() => { if (sending.get(tag) === all) sending.delete(tag); });
    await push;
    if (kind !== 'test') await dispatchChannels(kind, { title: payload.title, conversation, machine, urgent });
  };
  if (always || state !== 'absent') return deliver();
  let pending = null;
  presence.hold(() => { pending = deliver().catch((e) => event('error', `Notification not sent: ${e.message}`)); }, { conversation, stillOpen });
  return pending;
}

// #86: the reason of a notification is dealt with (permission answered, chat seen): a small push with the same tag
// lets the service worker close it on every device. Only if one was sent for that tag in the last hour.
export async function resolved(kind, conversation) {
  const tag = tagOf(kind, conversation);
  await sending.get(tag);
  if (!sent.has(tag)) return 0;
  sent.delete(tag);
  return pushAll({ kind: 'resolved', tag, conversation }, { urgent: false, topic: conversation ? topicOf(tag) : null });
}

// the report of a scheduled task also via Home Assistant (script.claude_melding: phone + Telegram), like Checkmk and zorgzoeker.
// The token is a credential (notify.ha.token_credential), during the move still also notify.ha.token_file; never logged.
function readTokenFile(file) { try { return fs.readFileSync(file, 'utf8').trim() || null; } catch { return null; } }
export async function reportHA(title, text, feature = 'steward-planning') {
  const ha = config.notify.ha;
  if (!ha.active) return;
  const token = readCredential(ha.token_credential) || readTokenFile(ha.token_file);
  if (!token) return;
  try {
    const r = await fetch(`${ha.url}/api/services/script/${encodeURIComponent(ha.script)}`, {
      method: 'POST', signal: AbortSignal.timeout(15000), redirect: 'error', // the text goes to the configured address only
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: mask(title).slice(0, 120), text: mask(text).slice(0, 900), feature }) /* leaves this machine: masked, then cut */,
    });
    if (!r.ok) event('error', `Notification via Home Assistant not sent: HTTP ${r.status}`);
  } catch (e) { event('error', `Notification via Home Assistant not sent: ${e.message}`); }
}
