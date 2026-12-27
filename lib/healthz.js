// GET /healthz without a login, for a liveness probe (Checkmk HTTP check, a container HEALTHCHECK, a watchdog script):
// { ok, version } and nothing else, 200 when the database answers, otherwise 503. The network check of server.js still
// applies (management network and WireGuard only). No details on purpose: an unauthenticated caller learns no paths,
// users, chats or error texts.
import { db } from './db.js';
import { VERSION } from './version.js';

const probeDatabase = () => db.prepare('SELECT 1 AS one').get()?.one === 1;

export function routes(app, { probe = probeDatabase, version = VERSION } = {}) {
  app.get('/healthz', async (_req, reply) => {
    let ok = false;
    try { ok = probe() === true; } catch { ok = false; }
    reply.code(ok ? 200 : 503).header('Cache-Control', 'no-store');
    return { ok, version };
  });
}
