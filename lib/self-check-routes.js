// Admin actions behind the self-check lines on the status page: set cleanupPeriodDays (lib/claude-config-files.js) and
// restore the last good copy of ~/.claude.json (lib/claude-json-snapshot.js); plus the start-up alert for writable
// trust anchors (lib/self-check.js). Admin only; the origin check of server.js is the CSRF guard (write requests only
// from Steward's own page) and the window lock applies as for every /api/ route.
import { required } from './auth.js';
import { adminOnly } from './roles.js';
import { event } from './db.js';
import { currentTrust } from './self-check.js';
import { fixCleanupPeriod } from './claude-config-files.js';
import { notifyHA } from './agent/notify.js';
import { restore } from './claude-json-snapshot.js';

export function routes(app, { fix = fixCleanupPeriod, restoreCopy = restore } = {}) {
  app.post('/api/self-check/cleanup-period', async (req, reply) => {
    const s = adminOnly(required)(req, reply);
    if (!s) return undefined;
    try {
      const r = fix();
      if (r.changed) event('settings', `${s.name} set cleanupPeriodDays to ${r.days} in ${r.file}`, { ip: s.ip });
      return { ok: true, ...r };
    } catch (e) { return reply.code(409).send({ error: e.message }); }
  });

  app.post('/api/self-check/claude-json-restore', async (req, reply) => {
    const s = adminOnly(required)(req, reply);
    if (!s) return undefined;
    try {
      const r = restoreCopy();
      event('settings', `${s.name} restored ~/.claude.json from ${r.restored}`, { ip: s.ip });
      return { ok: true, ...r };
    } catch (e) { return reply.code(409).send({ error: e.message }); }
  });
}

// Once at the start: writable trust anchors go to the history and to the phone (Home Assistant, when configured).
export function alertOnStart({ state = currentTrust(), notify = notifyHA } = {}) {
  if (state.root || !state.writable.length) return null;
  const text = `${state.writable.length} trust anchor(s) changeable by ${state.user}: ${state.writable.slice(0, 4).map((x) => x.path).join(', ')}`;
  event('security', text);
  notify('Steward', text);
  return text;
}
