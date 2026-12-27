// Routes for push hygiene, notification channels and unseen markers (#86, #87, #88), and the hook that closes a
// permission notification on every device once the question is gone (answered here, in another window, denied
// automatically or aborted). Every POST also passes the global Origin check (CSRF) and the window lock in server.js;
// /api/push/* is admin only in lib/roles.js, /api/conversations/:id/* gets the owner check of the role hook.
import { db } from './db.js';
import { isAdmin } from './roles.js';
import * as agent from './agent.js';
import { subscribe as onEvent } from './agent/events.js';
import { permissions } from './agent/state.js';
import * as notifications from './notifications.js';
import * as channels from './push-channels.js';
import * as seen from './chat-seen.js';

const chatExists = (id) => Boolean(db.prepare('SELECT 1 FROM conversations WHERE id = ?').get(String(id)));

// #86: a question is gone: when no other question of that chat is open, close its permission/plan notification.
function closeResolved(e) {
  if (e?.kind !== 'permission-gone') return;
  const id = e.data?.conversation;
  if (!id || [...permissions.values()].some((t) => t.conversation === id)) return;
  for (const kind of ['permission', 'plan']) notifications.resolved(kind, id).catch(() => { /* best effort, logged in pushAll */ });
}
let hooked = false;
export function startPushHygiene() {
  if (hooked) return;
  hooked = true;
  onEvent(closeResolved);
}

export function routes(app, { signedIn, loggedIn, adminIn }) {
  startPushHygiene();
  app.post('/api/push/renew', adminIn((req, s) => { notifications.renew(req.body?.old, req.body?.subscription, s.token_hash); return { ok: true }; }));
  // #84: a page on a subscribed device binds that subscription to its session (Deny / Allow once in notifications).
  app.post('/api/push/bind', adminIn((req, s) => ({ ok: true, bound: notifications.bindSession(String(req.body?.endpoint || ''), s.token_hash) })));
  app.get('/api/push/channels', adminIn(() => ({ channels: channels.overview() })));
  app.post('/api/push/channels/test', adminIn((req) => channels.test(String(req.body?.id || ''), { dry: req.body?.dry === true })));
  // #88. Push notifications go to admin devices, so only an admin's look closes the "done"/"error" notification.
  app.post('/api/conversations/:id/seen', signedIn((req, s, reply) => {
    if (!chatExists(req.params.id)) return reply.code(404).send({ error: 'Unknown chat.' });
    seen.markSeen(s.user, req.params.id);
    if (isAdmin(s)) for (const kind of ['done', 'error']) notifications.resolved(kind, req.params.id).catch(() => { /* best effort */ });
    return { ok: true };
  }));
  app.get('/api/chat-seen', loggedIn((_req, s) => seen.unseenOf(s.user, isAdmin(s) ? agent.list() : agent.listFor(s.user))));
}
