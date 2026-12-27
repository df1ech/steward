// A Fastify app with only the routes of one module, with or without the global role hook (lib/roles.js), for checks that
// an admin-only or owner-only route holds both behind the hook and in its own handler. Import after the test set its
// STEWARD_* paths (lib/ is imported here).
import { hookOptions } from './harness.mjs';

// register(app, { required }) = the routes() of the module under test. → the ready app.
export async function routeApp(register, { hook = true } = {}) {
  const auth = await import('../../lib/auth.js');
  const agent = await import('../../lib/agent.js');
  const { roleHook } = await import('../../lib/roles.js');
  const { default: Fastify } = await import('fastify');
  const app = Fastify();
  if (hook) app.addHook('preHandler', roleHook(hookOptions(auth, agent)));
  register(app, { required: auth.required });
  await app.ready();
  return app;
}

// One request as a user made with makeUser() (cookie), from the local address the fixture sessions belong to.
export const as = (app, who, method, url) => app.inject({ method, url, headers: { cookie: who.cookie }, remoteAddress: '127.0.0.1' });
