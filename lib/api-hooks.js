// Routes for external triggers with an API key (lib/api-keys-store.js) and the admin routes that manage the keys.
//   POST /api/hooks/run   {task, context}            start a scheduled task the key is scoped to (Checkmk, HA)
//   POST /api/hooks/ask   {prompt, level, model, effort} open a chat as the key's owner (bin/steward-ask.mjs)
//   GET  /api/hooks/chats/:id                         state and last answer of a chat this key opened
// The hook routes ignore cookies entirely: only the Bearer key counts, so a browser session can never be used through
// them and a cross-site page cannot call them (it cannot set the Authorization header without a CORS preflight, which
// Steward never answers). That is why server.js lets exactly these patterns past its Origin check (originFree).
// There is deliberately no hook route to approve a permission, change a level or change machine rules.
import { currentId } from './model-catalog.js';
import * as keys from './api-keys-store.js';
import * as planning from './planning.js';
import * as agent from './agent.js';
import { db, event } from './db.js';
import { required as sessionRequired } from './auth.js';
import { adminOnly, mayUseModel, LOCAL_MODEL_REFUSED } from './roles.js';
import { TIME_ZONE, LOCALE } from './time.js';

export const HOOK_ROUTES = Object.freeze(['/api/hooks/run', '/api/hooks/ask', '/api/hooks/chats/:id']);
// The registered route patterns that may be called without the Origin header (machine clients send none).
export const originFree = (pattern) => HOOK_ROUTES.includes(String(pattern || ''));
const PROMPT_MAX = 20000;

// The key of a request, or null after answering (404 when the feature is off, so a scan sees nothing; 401/429 otherwise).
function keyOf(req, reply) {
  if (!keys.enabled()) { reply.code(404).send({ error: 'Not found.' }); return null; }
  const address = req.socket?.remoteAddress || '';
  if (keys.failuresBlocked(address)) { reply.code(429).send({ error: 'Too many wrong keys; wait a minute.' }); return null; }
  const k = keys.verify(req.headers.authorization);
  if (!k) {
    keys.allowFailure(address);
    event('api-key', `Refused API call ${req.method} ${req.routeOptions?.url || ''} from ${address}: no valid key`, { address });
    reply.code(401).send({ error: 'Invalid or revoked API key.' });
    return null;
  }
  if (!keys.allowCall(k.id)) { reply.code(429).send({ error: 'Rate limit of this key reached; wait a minute.' }); return null; }
  return k;
}
const log = (k, what, extra = {}) => event('api-key', `API key '${k.name}' (${k.id}): ${what}`, { key: k.id, owner: k.owner, ...extra });

// The checked fields of an ask call → { prompt, level, model, effort } or { error, code }.
function askFields(b, k) {
  const prompt = String(b.prompt ?? '').trim();
  if (!prompt) return { error: 'Empty prompt.', code: 400 };
  if (prompt.length > PROMPT_MAX) return { error: `Prompt longer than ${PROMPT_MAX} characters.`, code: 400 };
  const level = b.level ?? k.scope.level;
  // Only Strict or Reading free, and never above what the key was given (ask < read).
  if (!keys.KEY_LEVELS.includes(level) || (level === 'read' && k.scope.level !== 'read')) return { error: 'This key may not use that level.', code: 403 };
  const model = typeof b.model === 'string' ? currentId(b.model) : '';
  const effort = typeof b.effort === 'string' ? b.effort : '';
  if ((model && !agent.MODELS.includes(model)) || !agent.EFFORTS.includes(effort)) return { error: 'Unknown model or effort.', code: 400 };
  if (!mayUseModel(k, model)) return { error: LOCAL_MODEL_REFUSED, code: 403 }; // k.role = the role of the key's owner
  return { prompt, level, model, effort };
}

export function hookRoutes(app) {
  app.post('/api/hooks/run', async (req, reply) => {
    const k = keyOf(req, reply); if (!k) return reply;
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const task = String(b.task ?? '');
    // Not in scope and unknown answer alike, so a key cannot probe which task ids exist.
    if (!k.scope.tasks?.includes(task)) { log(k, `run refused for task ${task.slice(0, 60)}`); return reply.code(403).send({ error: 'This key may not start that task.' }); }
    const p = planning.get(task);
    if (!p) return reply.code(403).send({ error: 'This key may not start that task.' });
    // The task's level was set by an admin, but through a key it may still never exceed Strict / Reading free.
    if (!keys.KEY_LEVELS.includes(p.level)) return reply.code(403).send({ error: 'That task runs at a level an API key may not use.' });
    try {
      const conversation = planning.run(task, { owner: k.owner, viaKey: k.id, context: typeof b.context === 'string' ? b.context : '' });
      log(k, `started task '${p.name}'`, { conversation });
      return { conversation };
    } catch (e) { return reply.code(409).send({ error: e.message }); }
  });

  app.post('/api/hooks/ask', async (req, reply) => {
    const k = keyOf(req, reply); if (!k) return reply;
    if (!k.scope.chat) { log(k, 'ask refused: no chat scope'); return reply.code(403).send({ error: 'This key may not open a chat.' }); }
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const { prompt, level, model, effort, error, code } = askFields(b, k);
    if (error) { if (code === 403) log(k, `ask refused: ${error}`); return reply.code(code).send({ error }); }
    const conversation = agent.fresh(level, model, effort, { owner: k.owner, viaKey: k.id, noOpen: true });
    const stamp = new Date().toLocaleString(LOCALE, { timeZone: TIME_ZONE, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    agent.rename(conversation, `🔑 ${k.name} · ${stamp}`);
    try { agent.send(conversation, prompt); } catch (e) { return reply.code(400).send({ error: e.message }); }
    log(k, `opened chat ${conversation} at level ${level}`, { conversation });
    return { conversation };
  });

  app.get('/api/hooks/chats/:id', async (req, reply) => {
    const k = keyOf(req, reply); if (!k) return reply;
    const id = String(req.params.id || '');
    // Only chats this key opened (or a sub-chat of one); any other chat, also of the same owner, answers exactly like a
    // missing one.
    if (agent.keyOfChat(id) !== k.id || !agent.ownedBy(id, k.owner)) return reply.code(404).send({ error: 'Unknown chat.' });
    const busy = agent.isBusy(id);
    const status = !busy && failed(id) ? 'error' : agent.statusOf(id);
    // done also without an answer (stopped, or nothing came out): a caller must not wait for one that never comes.
    return { conversation: id, status, waiting: status === 'waiting', done: !busy, answer: busy ? '' : agent.lastAnswer(id) };
  });
}

// An error line after the last question: the turn broke off, also when some text came first (or Steward restarted since).
const failed = (id) => Boolean(db.prepare("SELECT 1 FROM messages WHERE conversation = ? AND role = 'error' AND id > COALESCE((SELECT MAX(id) FROM messages WHERE conversation = ? AND role = 'user'), 0)").get(id, id));

const userExists = (id) => Boolean(db.prepare('SELECT 1 FROM users WHERE id = ? AND COALESCE(disabled, 0) = 0').get(id));

export function adminRoutes(app, required = sessionRequired) {
  const admin = adminOnly(required);
  app.get('/api/api-keys', async (req, reply) => {
    if (!admin(req, reply)) return reply;
    return { enabled: keys.enabled(), levels: keys.KEY_LEVELS, keys: keys.listKeys(), tasks: planning.list().filter((p) => keys.KEY_LEVELS.includes(p.level)).map((p) => ({ id: p.id, name: p.name })) };
  });
  app.post('/api/api-keys', async (req, reply) => {
    const s = admin(req, reply); if (!s) return reply;
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    try {
      const taskExists = (id) => { const p = planning.get(id); return Boolean(p && keys.KEY_LEVELS.includes(p.level)); };
      return keys.createKey({ name: b.name, owner: b.owner ?? s.user, scope: b.scope }, { by: s.user, taskExists, userExists });
    } catch (e) { return reply.code(400).send({ error: e.message }); }
  });
  app.delete('/api/api-keys/:id', async (req, reply) => {
    if (!admin(req, reply)) return reply;
    return { ok: keys.revokeKey(req.params.id) };
  });
}

export function routes(app, required = sessionRequired) {
  hookRoutes(app);
  adminRoutes(app, required);
}
