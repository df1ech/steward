// Steward web server: HTTPS, access checks (network, origin, window lock, role), page routes and the start-up of the background jobs.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import { db, event } from './lib/db.js';
import { origin } from './lib/network.js';
import { routes as authRoutes, init as initAuth, session, full, required, windowOk, ORIGIN } from './lib/auth.js';
import { routes as loginSessionRoutes } from './lib/login-sessions.js';
import { routes as cliVersionRoutes } from './lib/cli-version.js';
import { routes as depScanRoutes, start as startDepScan } from './lib/dep-scan.js';
import { routes as chatRoutes } from './lib/chat-routes.js';
import { restore as restoreSendQueues } from './lib/send-queue.js';
import { start as startSendLater } from './lib/send-later.js';
import { init as initWorkplans } from './lib/workplan.js';
import { routes as userRoutes } from './lib/users-routes.js';
import { stopWorkOf } from './lib/disabled-work.js';
import { roleHook, routePattern, pageHandler } from './lib/roles.js';
import { renameOldBody } from './lib/migrations.js';
import {
  isOpen, ownedBy, permissionChat, startPermission, ampleRemainderOn, interrupted, finish, reportInConversation, reportLostTasks, recoverForks,
  protectedConversations, emit as sendToWindows, limitState,
} from './lib/agent.js';
import { notifyHA } from './lib/agent/notify.js';
import { CHECK_MS, checkAll, sealPermissions } from './lib/agent/rule-seal.js';
import { removeOrphans } from './lib/agent/chat-data.js';
import { startIntern } from './lib/restart.js';
import { routes as settingsRoutes } from './lib/settings.js';
import { routes as statusRoutes } from './lib/status.js';
import { routes as healthzRoutes } from './lib/healthz.js';
import { routes as helpRoutes } from './lib/help.js';
import { routes as selfCheckRoutes, alertOnStart as selfCheckAlert } from './lib/self-check-routes.js';
import { start as startClaudeJsonSnapshots } from './lib/claude-json-snapshot.js';
import { link as linkTerminal, closeAll as closeTerminals } from './lib/terminal.js';
import { cleanup as cleanupExec } from './lib/exec.js';
import { start as startBackups } from './lib/backup.js';
import { start as startPlanning } from './lib/planning.js';
import { start as startArchive } from './lib/archive.js';
import * as limit from './lib/limit.js';
import { setting, setSetting } from './lib/db.js';
import { VERSION } from './lib/version.js';
import { routes as localRoutes } from './lib/local-routes.js';
import { routes as apiKeyRoutes, originFree } from './lib/api-hooks.js';
import { routes as proposalRoutes } from './lib/task-proposals.js';
import './lib/offered-files.js'; // #225: registers the offer_file tool
import { routes as usageRoutes } from './lib/usage-report.js';
import { routes as profileRoutes } from './lib/chat-profiles.js';
import { routes as claudeConfigRoutes } from './lib/claude-config-routes.js';
import { readNotification } from './public/js/notification.js';
import { config, configErrors, configWarnings, formatProblem } from './lib/config.js';
import { logger } from './lib/log.js';
import { cached, loadPublic, sendCached, sendPublic, setPageLanguage, SHARED_WITH_BROWSER } from './lib/static-cache.js';
import { cspFor } from './lib/csp.js';
import { VENDOR } from './lib/vendor.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const log = logger('server');
// By default this signal opens Node's debugger, and the CLI runs as the same user: one kill would give it the memory of
// the server, with the levels and rules in it (lib/agent/rule-seal.js).
process.on('SIGUSR1', () => log.warn('SIGUSR1 ignored: no debugger in the server'));
if (configErrors.length) {
  console.error(`steward: configuration not usable (steward config check):\n${configErrors.map((p) => `  ${formatProblem(p)}`).join('\n')}`);
  process.exit(1);
}
for (const p of configWarnings) console.warn(`steward: config warning: ${formatProblem(p)}`);
const CERT = config.server.tls.cert_dir;
const PLAIN_HTTP = config.server.tls.mode === 'none'; // only on 127.0.0.1: loadConfig refuses every other address
const PORT = config.server.port;
const ADDRESS = config.server.bind;

const tls = () => ({ key: fs.readFileSync(`${CERT}/privkey.pem`), cert: fs.readFileSync(`${CERT}/fullchain.pem`) });

// Reachable without a window key (login, log out, version); the rest of /api/ falls under the window lock.
const FREE = new Set(['/api/login', '/api/login-state', '/api/sign-out', '/api/version']);

// Every write under /api/ needs a full session before its body is read, except signing in and out, the passkey steps
// (a half-open session) and the API-key hooks (their own Bearer key, no cookie).
const NO_SESSION_WRITES = new Set(['/api/login', '/api/sign-out']);
function refusedUnread(req, pattern) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || !pattern.startsWith('/api/') || pattern.startsWith('/api/passkey/')) return false;
  return !NO_SESSION_WRITES.has(pattern) && !originFree(pattern) && !full(session(req));
}

const app = Fastify({ https: PLAIN_HTTP ? null : tls(), logger: { level: 'warn' }, bodyLimit: 1024 * 1024, trustProxy: false });
// Bodies are JSON (lib/voice.js adds its own audio types). Fastify also reads text/plain, which an HTML form can send.
app.removeContentTypeParser('text/plain');

// Without a certificate only the names of this computer itself: a page of another site whose name points to 127.0.0.1, or a
// proxy that would let others in, gets nothing. Cookie and passkey belong to localhost, so 127.0.0.1 is sent there.
const LOCAL_HOSTS = PLAIN_HTTP ? [new URL(ORIGIN).host, new URL(`http://127.0.0.1:${PORT}`).host] : null;
app.addHook('onRequest', async (req, reply) => {
  const host = req.headers.host || '';
  if (!LOCAL_HOSTS || host === LOCAL_HOSTS[0]) return undefined;
  if (host !== LOCAL_HOSTS[1]) return reply.code(403).header('Connection', 'close').send(`Open Steward on this computer as ${ORIGIN}`);
  return req.method === 'GET' && ['/', '/login'].includes(routePattern(req)) ? reply.redirect(`${ORIGIN}${req.url}`) : undefined;
});

// 1. Only the management network, WireGuard and the container itself. The rest gets nothing (nftables normally already stops them).
app.addHook('onRequest', async (req, reply) => {
  if (!origin(req.socket.remoteAddress)) {
    reply.code(403).header('Connection', 'close').send('No access from this network.');
    return reply;
  }
  // 2. Write actions only from the own page (in addition to SameSite=Strict on the cookie).
  // The API-key hooks (lib/api-hooks.js) authenticate with a Bearer key only and never with the cookie, so CSRF does not apply.
  if (!['GET', 'HEAD'].includes(req.method) && req.headers.origin !== ORIGIN && !originFree(routePattern(req))) {
    reply.code(403).send({ error: 'Invalid origin of the request.' });
    return reply;
  }
  // The pages write with fetch only. A navigation that writes is a submitted <form>: its origin is ours when the form got
  // into one of our own pages (#323). The answers cannot hold one (public/js/safe-html.js); this is the second lock.
  if (!['GET', 'HEAD'].includes(req.method) && req.headers['sec-fetch-mode'] === 'navigate') {
    reply.code(403).send({ error: 'Write actions only from the page itself, not from a form.' });
    return reply;
  }
  // 4. Window lock: API requests from a window without a window key get 401 with locked: true (the page then asks for the passkey).
  // The route pattern, not the raw URL: the router decodes the path, so '/%61pi/...' would otherwise skip this lock.
  const filePath = routePattern(req);
  // 3. A body is only read for someone who is logged in: the message route takes 81 MB, and every handler checks the
  // login only after the body has been received and parsed.
  if (refusedUnread(req, filePath)) {
    reply.code(401).header('Connection', 'close').send({ error: 'Not logged in.' });
    return reply;
  }
  if (filePath.startsWith('/api/') && !FREE.has(filePath) && !filePath.startsWith('/api/passkey/sign-in/')) {
    const s = session(req);
    if (full(s) && !windowOk(req, s)) {
      reply.code(401).send({ error: 'This window is locked: confirm with your passkey.', locked: true });
      return reply;
    }
  }
});

// Names from tabs opened before the rename are translated first, so that the role check below sees the new ones.
app.addHook('preHandler', async (req) => { renameOldBody(req.body); });

// 5. Roles (lib/roles.js): role 'user' may chat and run work plans but not use Everything free, 'free' machine rules, settings, users, ...
// preHandler = the body is parsed, so the choice in the body can be judged too.
app.addHook('preHandler', roleHook({
  session, full, openChat: isOpen, canSee: (s, id) => ownedBy(id, s.user), permissionChat,
  onDenied: (s, req, pattern) => event('role-denied', `${s.name} (${s.role}): ${req.method} ${pattern} refused`, { user: s.name, role: s.role, method: req.method, path: pattern }),
}));

app.addHook('onSend', async (req, reply, body) => {
  if (!PLAIN_HTTP) reply.header('Strict-Transport-Security', 'max-age=31536000');
  reply.header('Content-Security-Policy', cspFor(req.url.split('?')[0]));
  reply.header('X-Content-Type-Options', 'nosniff');
  reply.header('Referrer-Policy', 'no-referrer');
  if (!reply.hasHeader('Cache-Control')) reply.header('Cache-Control', 'no-store');
  return body;
});

// The pages have their own routes, which check the login and the role first; the same HTML files under /static/ would skip
// that. Only the offline page is meant to be fetched there (the service worker caches it). The decoded wildcard of the
// matched route, not the raw URL, so an encoded dot or a query cannot slip past it.
const STATIC_HTML_ALLOWED = new Set(['offline.html']);
app.addHook('onRequest', async (req, reply) => {
  if (!routePattern(req).startsWith('/static/')) return undefined;
  const file = String(req.params?.['*'] || '').replace(/\/+$/, '').toLowerCase(); // the wildcard of the static route
  if (!/\.html?$/.test(file) || STATIC_HTML_ALLOWED.has(file)) return undefined;
  reply.code(404).send('Not found.');
  return reply;
});
// Read before the first request (lib/static-cache.js): the version on disk may already be the next one.
const PUBLIC_FILES = loadPublic(path.join(HERE, 'public'));
setPageLanguage(() => setting('language'));
for (const file of [...Object.values(SHARED_WITH_BROWSER), ...Object.values(VENDOR).map((f) => `node_modules/${f}`)]) cached(path.join(HERE, file));
app.get('/static/*', (req, reply) => sendPublic(req, reply, PUBLIC_FILES, /** @type {{ '*': string }} */ (req.params)['*']));

// Libraries for the browser, directly from node_modules (no CDN).
app.get('/static/vendor/:file', (req, reply) => {
  const { file } = /** @type {{ file: string }} */ (req.params);
  const rel = Object.hasOwn(VENDOR, file) ? VENDOR[file] : null;
  if (!rel) return reply.code(404).send('Not found.');
  return sendCached(req, reply, path.join(HERE, 'node_modules', rel), rel.endsWith('.css') ? 'text/css' : 'application/javascript', 'max-age=86400');
});

for (const [url, file] of Object.entries(SHARED_WITH_BROWSER)) {
  app.get(url, (req, reply) => sendCached(req, reply, path.join(HERE, file), 'application/javascript'));
}

for (const page of ['settings', 'terminal', 'status', 'memory', 'split', 'workplans', 'code-review', 'users', 'claude-config']) {
  app.get(`/${page}`, pageHandler(page, { session, full, send: (req, reply) => sendCached(req, reply, path.join(HERE, `public/${page}.html`), 'text/html') }));
}
// Version and the address of the source for the menu (nothing secret; origin check applies). Section 13 of the AGPL: whoever
// uses a changed Steward over the network must be offered its source, so every role gets the link.
app.get('/api/version', async () => ({ version: VERSION, source: config.ui.source_url }));
// Installable app (PWA): manifest and service worker must be fetchable without login (Chrome does not send a cookie with them).
// They contain nothing secret; the origin check (only management network and WireGuard) does apply.
app.get('/manifest.webmanifest', (req, reply) => sendCached(req, reply, path.join(HERE, 'public/manifest.webmanifest'), 'application/manifest+json'));
app.get('/sw.js', (req, reply) => sendCached(req, reply, path.join(HERE, 'public/sw.js'), 'application/javascript'));
app.get('/passkeys', (_req, reply) => reply.redirect('/settings#passkeys')); // bookmark of the former passkey page

app.get('/', (req, reply) => {
  if (!full(session(req))) return reply.redirect('/login');
  return sendCached(req, reply, path.join(HERE, 'public/app.html'), 'text/html');
});

// /nieuw?melding=<base64url-JSON> is the link in alert notifications that were sent before the English route names; it forwards to /new.
app.get('/nieuw', (req, reply) => {
  // nosemgrep: express_open_redirect — fixed target /new, the parameter only goes encoded into the query
  const m = /** @type {{ melding?: unknown }} */ (req.query)?.melding;
  return reply.redirect(typeof m === 'string' ? `/new?notification=${encodeURIComponent(m)}` : '/new');
});

// Link from a Checkmk alert: only check and redirect; the browser creates the chat itself, with the input field filled in.
// Nothing is sent automatically (CSRF). Logging in is still required.
app.get('/new', (req, reply) => {
  const m = /** @type {{ notification?: unknown }} */ (req.query)?.notification;
  if (typeof m !== 'string' || !readNotification(m)) return reply.code(400).type('text/plain; charset=utf-8').send('Invalid or too long alert.');
  const target = `/#m=${m}`;
  if (!full(session(req))) return reply.redirect(`/login?back=${encodeURIComponent(target)}`);
  return reply.redirect(target);
});

app.get('/login', (req, reply) => {
  if (full(session(req)) && /** @type {{ unlock?: string }} */ (req.query).unlock === undefined) return reply.redirect('/');
  return sendCached(req, reply, path.join(HERE, 'public/login.html'), 'text/html');
});

// From here on the server's own copy decides about levels and rules, not a later write to the database by someone else.
sealPermissions();
setInterval(checkAll, CHECK_MS).unref();
initAuth();
initWorkplans();
authRoutes(app);
loginSessionRoutes(app, { required });
cliVersionRoutes(app, { required });
depScanRoutes(app, { required });
chatRoutes(app);
userRoutes(app);
settingsRoutes(app);
statusRoutes(app);
healthzRoutes(app); // GET /healthz without a login: only { ok, version }
selfCheckRoutes(app);
helpRoutes(app); // the manual, for every signed-in user

localRoutes(app);
apiKeyRoutes(app);
proposalRoutes(app);
usageRoutes(app); // #122 usage analytics
profileRoutes(app); // #125 chat profiles
claudeConfigRoutes(app);

linkTerminal(app.server);

// New certificate (certbot hook sends SIGHUP): reload without a restart.
process.on('SIGHUP', () => {
  if (PLAIN_HTTP) return;
  try {
    app.server.setSecureContext(tls());
    event('certificate', 'Certificate reloaded');
  } catch (e) {
    event('error', `Reading certificate failed: ${e.message}`);
  }
});

// Sockets: a second instance on the same paths refuses to start instead of taking the sockets over. Declared before the
// signal handlers, because a signal can arrive while the sockets are still being claimed.
const sockets = [];
const claim = async (start) => {
  try { sockets.push(await start()); } catch (e) { event('error', e.message); log.error(e.message); process.exit(1); }
};
const SOCKET_CLOSE_MS = 2000; // a Claude CLI that keeps its permission connection open must not hold up the stop
let stopping = false;
const stop = async (sig) => {
  if (stopping) return; // a second signal during the shutdown (systemd plus Ctrl-C) must not freeze the turns twice
  stopping = true;
  checkAll(); // the next start believes what is in the database: undo what another process wrote there (#659)
  finish(); // freeze the turn status in the DB; the next start resumes or reports what was interrupted
  event('restart', `steward stops (${sig})`);
  setTimeout(() => process.exit(0), 5000).unref();
  closeTerminals();
  cleanupExec(); // kill the process groups of programs run() still has going
  const closing = app.close();
  // Open live streams (SSE) and keep-alive connections would otherwise keep app.close() open; the browser reconnects by itself.
  app.server.closeAllConnections();
  const socketsClosed = Promise.allSettled(sockets.map((handle) => handle.close()));
  await Promise.allSettled([closing, Promise.race([socketsClosed, new Promise((done) => setTimeout(done, SOCKET_CLOSE_MS).unref())])]);
  checkAll(); // and what it wrote during the stop
  try { db.close(); } catch (e) { log.error('database not closed', { err: e }); } // moves the -wal file into the database
  process.exit(0);
};
// a forgotten await must not bring Steward down (Node stops on an unhandled rejection by default).
process.on('unhandledRejection', (e) => {
  log.error('unhandled rejection', { err: e instanceof Error ? e : new Error(String(e)) });
  try { event('error', `Unhandled error: ${String(/** @type {{ message?: unknown } | null | undefined} */ (e)?.message || e).slice(0, 300)}`); } catch { /* database gone */ }
});
process.on('SIGTERM', () => stop('SIGTERM'));
process.on('SIGINT', () => stop('SIGINT'));

// The sockets first: a second instance stops here, before it touches the turn state of the running one or listens.
await claim(() => startPermission({ bind: true })); // socket for the permission tool of the Claude CLI; bind: only requests of a streamed tool call (#76)
// Internal socket (root only) for `steward herstart --calm`: messages in a chat and log lines.
const safeTranslate = (v) => {
  if (!v || typeof v.s !== 'string' || v.s.length > 600) return null;
  const w = {};
  for (const [k, x] of Object.entries(v.w && typeof v.w === 'object' ? v.w : {}).slice(0, 10)) if (['string', 'number'].includes(typeof x)) w[String(k).slice(0, 20)] = String(x).slice(0, 1000);
  return { s: v.s, w };
};
await claim(() => startIntern({
  notice: ({ conversation, text, translate }) => {
    if (typeof conversation !== 'string' || typeof text !== 'string') throw new Error('chat and text needed');
    const v = safeTranslate(translate);
    reportInConversation(conversation, text.slice(0, 2000), v ? { translate: v } : null);
    event('restart', `Restart message in ${conversation}: ${text.slice(0, 200)}`);
  },
  log: ({ text }) => { event('restart', String(text || '').slice(0, 500)); },
  'user-disabled': ({ name }) => { const { plans, chats } = stopWorkOf(String(name || '')); return { plans, chats }; }, // from `steward user disable`
  health: () => ({ version: VERSION, listening: app.server.listening }), // for restart.confirmStart
}, { log: (t) => event('error', t), onRebind: (t) => { event('error', t); notifyHA('Steward', t); } }));

// Which turns were running when Steward stopped (before new ones start); the work plan recovery uses this state.
try { interrupted(); } catch (e) { event('error', `Reading interrupted turns: ${e.message}`); }
try { reportLostTasks(); } catch (e) { event('error', `Reporting lost background tasks: ${e.message}`); }
// What a delete of before 1.90 left behind of chats that are gone.
try { const n = removeOrphans(); if (n) event('chat', `Removed ${n} row(s) left behind by deleted chats`); } catch (e) { event('error', `Removing leftovers of deleted chats: ${e.message}`); }
await app.listen({ port: PORT, host: ADDRESS });
event('restart', `steward ${VERSION} started on ${ADDRESS}:${PORT}`);
startBackups();
startClaudeJsonSnapshots();
try { selfCheckAlert(); } catch (e) { event('error', `Self check at startup: ${e.message}`); }
startPlanning();
startDepScan();
// Limit predictor: fetch /usage (5 min when something is running, otherwise 30 min) and send a new prediction to the windows.
limit.onNew(() => sendToWindows('limits', limitState()));
limit.startTicker({ current: () => setting('limits'), set: (l) => setSetting('limits', l) });
try { ampleRemainderOn(); } catch (e) { event('error', `Cleanup at startup: ${e.message}`); }
// Read up fork subchats from their JSONL; whatever was still running is marked interrupted (the CLI died with it).
try { recoverForks(); } catch (e) { event('error', `Recovering fork subchats: ${e.message}`); }
// Messages that were queued or scheduled before the restart (re-checked before they are sent).
try { restoreSendQueues(); } catch (e) { event('error', `Restoring the message queue: ${e.message}`); }
startSendLater();
// Automatic archiving, one minute after the start and then every 6 hours.
startArchive({ protectedIds: protectedConversations, emit: () => sendToWindows('conversations', {}) });
