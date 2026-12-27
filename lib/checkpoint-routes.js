// Routes for file checkpoints (#108), the net diff (#109) and the fork tree (#110). The role hook already limits
// /api/conversations/:id/* to the chats the user may reach; the restore additionally needs the admin role (same as
// the restore of the change panel) and a body that confirms it.
import { required } from './auth.js';
import { isAdmin, ADMIN_REQUIRED } from './roles.js';
import { ownedBy } from './agent/chats.js';
import { isBusy } from './agent/state.js';
import * as checkpoints from './checkpoints.js';
import { netDiff } from './net-diff.js';
import { tree } from './fork-tree.js';

const guard = (fn, status = 400) => async (req, reply) => {
  const s = required(req, reply);
  if (!s) return undefined;
  try { return await fn(req, s, reply); } catch (e) { return reply.code(e.status || status).send({ error: e.message }); }
};

export function routes(app) {
  // What would a rewind to before this message do to the files? Nothing is touched.
  app.get('/api/conversations/:id/checkpoints', guard((req) => ({ files: checkpoints.plan(req.params.id, req.query?.message) })));
  app.post('/api/conversations/:id/checkpoints/restore', guard((req, s, reply) => {
    if (!isAdmin(s)) return reply.code(403).send({ error: ADMIN_REQUIRED });
    if (isBusy(req.params.id)) throw new Error('Claude is working in this chat; wait until it is done.');
    return checkpoints.restoreFiles(req.params.id, req.body?.message, { confirm: req.body?.confirm === true, by: s.name });
  }));
  app.get('/api/conversations/:id/changes/net', guard((req) => netDiff(req.params.id, req.query?.from, req.query?.to ?? null)));
  app.get('/api/conversations/:id/fork-tree', guard((req, s) => tree(req.params.id, (id) => isAdmin(s) || ownedBy(id, s.user)), 404));
}
