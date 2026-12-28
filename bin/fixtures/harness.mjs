// Shared by bin/test-*.mjs: a throwaway data folder, the OK/FAIL counter with its summary, and a test user with a
// full session. Import after ./env.mjs and before anything from lib/ (lib/ reads STEWARD_DATA when it loads).
import { allowFreedoms } from './freedoms.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

// { freedoms: false } = the defaults of a new installation (bin/test-freedoms.mjs).
export function tempData(prefix, { freedoms = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-`));
  process.env.STEWARD_DATA = dir;
  if (freedoms) allowFreedoms(dir);
  return dir;
}

// Throwaway folders for a test that runs work plans; call it before the first import of lib/. → { tmp, plans }
export function planData(prefix, { parallel = 3 } = {}) {
  const tmp = tempData(prefix), plans = path.join(tmp, 'plans');
  fs.mkdirSync(plans);
  Object.assign(process.env, { STEWARD_PERMISSION: path.join(tmp, 'p.sock'), STEWARD_WORKPLANS: plans, STEWARD_REPORTS: path.join(tmp, 'reports'),
    STEWARD_MEASUREMENTS: path.join(tmp, 'metingen.csv'), STEWARD_WORKPLAN_PARALLEL: String(parallel) });
  for (const k of ['STEWARD_SESSION_STOP', 'STEWARD_SESSION_SERIAL', 'STEWARD_LIMIT_SINCE']) delete process.env[k];
  return { tmp, plans };
}

export function counter() {
  let good = 0, bad = 0;
  return {
    ok(cond, name, extra = '') {
      if (cond) good++; else bad++;
      console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`);
    },
    done() {
      console.log(`\n${good} OK, ${bad} FAIL`);
      if (!good && !bad) console.log('FAIL no check ran');
      process.exit(bad || !good ? 1 : 0);
    },
  };
}

// Waits until fn() is true (checked every 25 ms) → true, or false after ms.
export async function until(fn, ms = 8000) {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 25))) if (fn()) return true;
  return false;
}

export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

// A user with a full (MFA) session from 127.0.0.1. → { id, token, cookie }
export function makeUser(db, name, role, { browser = 'test' } = {}) {
  const id = Number(db.prepare('INSERT INTO users (name, password, created, role) VALUES (?, ?, ?, ?)').run(name, 'x', Date.now(), role).lastInsertRowid);
  const token = crypto.randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO sessions (token_hash, user, created, expires, ip, network, mfa, browser) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(sha256(token), id, Date.now(), Date.now() + 3600e3, '127.0.0.1', 'local', 1, browser);
  return { id, token, cookie: `__Host-steward=${token}` };
}

// The options server.js gives roleHook(): sessions from lib/auth.js, chat ownership from lib/agent.js.
export const hookOptions = (auth, agent) => ({
  session: auth.session, full: auth.full, openChat: agent.isOpen, canSee: (s, id) => agent.ownedBy(id, s.user), permissionChat: agent.permissionChat,
});

// A Fastify app with the role hook and the chat routes as the server sets them up, for app.inject().
// → { app, db, agent }. Call after tempData() (lib/ is imported here).
export async function chatApp() {
  const { db } = await import('../../lib/db.js');
  const auth = await import('../../lib/auth.js');
  const { roleHook } = await import('../../lib/roles.js');
  const agent = await import('../../lib/agent.js');
  const { routes } = await import('../../lib/chat-routes.js');
  const { default: Fastify } = await import('fastify');
  const app = Fastify();
  app.addHook('preHandler', roleHook(hookOptions(auth, agent)));
  routes(app);
  await app.ready();
  return { app, db, agent };
}

// A Fastify app with the role hook and one route module (register(app) adds its routes), for app.inject(). → { app, db }.
// Call after tempData() (lib/ is imported here).
export async function routeApp(register) {
  const { db } = await import('../../lib/db.js');
  const auth = await import('../../lib/auth.js');
  const { roleHook } = await import('../../lib/roles.js');
  const agent = await import('../../lib/agent.js');
  const { default: Fastify } = await import('fastify');
  const app = Fastify();
  app.addHook('preHandler', roleHook(hookOptions(auth, agent)));
  register(app);
  await app.ready();
  return { app, db };
}
