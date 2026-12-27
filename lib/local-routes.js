// State, start and stop of the local test model (on the local_llm target) by hand. Admin only; the user presses the
// button, so no permission dialog.
import * as local from './local.js';
import { required } from './auth.js';
import { adminOnly } from './roles.js';
import { event } from './db.js';

// Optional body { model }: a key of the local model registry, otherwise 400.
const knownModel = (req, reply) => {
  const m = req.body?.model;
  if (m === undefined || m === null || m === '' || local.isLocalModel(m)) return true;
  reply.code(400).send({ error: 'Unknown local model.' });
  return false;
};

export function routes(app) {
  const admin = adminOnly(required);
  app.get('/api/local', async (req, reply) => { if (admin(req, reply)) return local.status(); });
  app.post('/api/local/start', async (req, reply) => {
    if (!admin(req, reply) || !knownModel(req, reply)) return;
    const toggle = req.body?.toggle;
    const r = await (toggle ? local.toggle : local.start)({ model: req.body?.model });
    event('local', `${toggle ? 'Switching' : 'Starting'} local model (${local.labelOf(local.chosen())}): ${r.notification}`);
    return r;
  });
  app.post('/api/local/switch', async (req, reply) => {
    if (!admin(req, reply) || !knownModel(req, reply)) return;
    const r = await local.toggle({ model: req.body?.model });
    event('local', `Switching local model to ${local.labelOf(local.chosen())}: ${r.notification}`);
    return r;
  });
  app.post('/api/local/stop', async (req, reply) => {
    if (!admin(req, reply)) return;
    const r = await local.stop();
    event('local', `Stopping local model: ${r.notification}`);
    return r;
  });
}
