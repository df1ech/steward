// Web user management for admins. The role check itself is done by the
// global hook in server.js (lib/roles.js); the checks here are a second barrier.
import { db, event } from './db.js';
import { session, full } from './auth.js';
import { makeHash } from './pwhash.js';
import * as users from './users.js';
import { isAdmin } from './roles.js';
import { stopWorkOf } from './disabled-work.js';
import { config } from './config.js';
import { fill, tk } from './text.js';

const MIN_PASSWORD = config.auth.password_min_length;
const tooShort = () => new Error(fill(tk('The password needs at least {n} characters.', { n: MIN_PASSWORD })));

function admin(req, reply) {
  const s = session(req);
  if (!full(s)) { reply.code(401).send({ error: 'Not logged in.' }); return null; }
  if (!isAdmin(s)) { reply.code(403).send({ error: 'This needs the admin role.' }); return null; }
  return s;
}

export function routes(app) {
  app.get('/api/users', async (req, reply) => {
    if (!admin(req, reply)) return;
    return { users: users.list(db), passwordMin: MIN_PASSWORD, multiUser: config.auth.multi_user };
  });

  app.post('/api/users', async (req, reply) => {
    const s = admin(req, reply);
    if (!s) return;
    const { name, password, role } = req.body || {};
    try {
      if (typeof password !== 'string' || password.length < MIN_PASSWORD) throw tooShort();
      users.add(db, name, await makeHash(password), role === 'admin' ? 'admin' : 'user');
    } catch (e) { return reply.code(400).send({ error: e.message }); }
    event('users', `${s.name} created user ${name} (${role === 'admin' ? 'admin' : 'user'})`, { by: s.name, user: name, role });
    return { ok: true, users: users.list(db) };
  });

  app.patch('/api/users/:name', async (req, reply) => {
    const s = admin(req, reply);
    if (!s) return;
    const name = req.params.name, b = req.body || {};
    try {
      if (!users.byName(db, name)) return reply.code(404).send({ error: `Unknown user: ${name}` });
      if (b.disabled !== undefined) {
        if (name === s.name && b.disabled === true) throw new Error('You cannot disable your own account.');
        users.setDisabled(db, name, b.disabled === true);
        event('users', `${s.name} ${b.disabled === true ? 'disabled' : 'enabled'} user ${name}`, { by: s.name, user: name });
        if (b.disabled === true) stopWorkOf(name);
      }
      if (b.role !== undefined) {
        users.setRole(db, name, b.role);
        event('users', `${s.name} set the role of ${name} to ${b.role}`, { by: s.name, user: name, role: b.role });
      }
      if (b.password !== undefined) {
        if (typeof b.password !== 'string' || b.password.length < MIN_PASSWORD) throw tooShort();
        users.setPassword(db, name, await makeHash(b.password));
        event('users', `${s.name} set a new password for ${name}`, { by: s.name, user: name });
      }
    } catch (e) { return reply.code(400).send({ error: e.message }); }
    return { ok: true, users: users.list(db) };
  });
}
