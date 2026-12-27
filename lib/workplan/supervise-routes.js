// Routes of the supervisor layer (#12) and the stall signal (#11), registered from lib/workplan.js routes(); kept in their
// own module so the runner file stays small. The global role hook answers 404 for another user's chat; the handlers check
// owner/admin themselves too (403). Write actions are POST only, so the global origin check of server.js applies (CSRF).
import { adminOnly } from '../roles.js';
import { actionLog, mayControl } from './supervise-sub.js';
import { checkmkLines, withWaitFindings } from './stall.js';
import { waitFindings } from './wait-alert.js';

export function superviseRoutes(app, required, { subControl, childGo, stallOverview }) {
  const subCall = async (req, reply, run) => {
    const s = required(req, reply);
    if (!s) return;
    const r = await run(s);
    return reply.code(r.code).send(r.waiting ? { ok: r.ok, waiting: r.waiting, unattended: r.unattended } : { ok: r.ok, message: r.message, ...(r.hash ? { hash: r.hash } : {}) });
  };
  app.post('/api/conversations/:id/workplan/sub/:sub/:action', (req, reply) => subCall(req, reply, (s) => subControl.control(s, req.params.id, req.params.sub, req.params.action, req.body?.text)));
  // Change the running plan (#268): GET = view (items, state, hash); POST op = add | drop | reorder | rewrite.
  app.get('/api/conversations/:id/workplan/plan', (req, reply) => subCall(req, reply, (s) => subControl.edit(s, req.params.id, { op: 'view' })));
  app.post('/api/conversations/:id/workplan/plan/:op', (req, reply) => subCall(req, reply, (s) => subControl.edit(s, req.params.id, { ...(req.body || {}), op: req.params.op })));
  app.get('/api/conversations/:id/workplan/sub/:sub/report', (req, reply) => subCall(req, reply, (s) => subControl.subReport(s, req.params.id, req.params.sub)));
  // The permission questions of the sub-chats, answered from the main chat through the same decision path (lib/workplan/child-go.js).
  app.get('/api/conversations/:id/workplan/waiting', (req, reply) => subCall(req, reply, async (s) => { const r = childGo.waiting(s, req.params.id); return { ...r, message: r.message }; }));
  app.post('/api/conversations/:id/workplan/sub/:sub/answer', (req, reply) => subCall(req, reply, (s) => childGo.answer(s, req.params.id, req.params.sub, req.body || {})));
  app.get('/api/conversations/:id/workplan/supervisor-log', async (req, reply) => {
    const s = required(req, reply);
    if (!s) return;
    if (!mayControl(s, req.params.id)) return reply.code(403).send({ error: 'Not allowed: this is not your work plan.' });
    return { log: actionLog(req.params.id) };
  });
  app.get('/api/workplan-stall', async (req, reply) => {
    if (!adminOnly(required)(req, reply)) return;
    const report = withWaitFindings(stallOverview(), waitFindings());
    return req.query?.format === 'checkmk' ? reply.type('text/plain').send(`${checkmkLines(report).join('\n')}\n`) : { runs: report };
  });
}
