// Roles of the web users. Enforced on the server (global preHandler hook in
// server.js, the terminal websocket and the permission decision), not only by hiding things in the UI.
//   admin: everything.
//   user:  may chat in their own chats (and the sub-chats below them), run work plans, answer questions per action
//          ("this time only"); may NOT see other people's chats, may NOT use "Everything free", per-machine
//          rules 'free' (only vragen/lezen), fixed rules, settings, users, MCP, planning, memory edits, terminal, backups, the local model,
//          the file viewer, Web Push.
import { isLocal } from './agent/models.js';

export const ROLE_ADMIN = 'admin';
export const isAdmin = (s) => Boolean(s && s.role === ROLE_ADMIN);
// The local model runs on a workstation and only an admin may start it, so only an admin may choose it.
export const mayUseModel = (s, model) => isAdmin(s) || !isLocal(model);
export const LOCAL_MODEL_REFUSED = 'The local model needs the admin role.';

// [method regex, route pattern regex]: user role gets 403. The patterns are matched against the registered route
// pattern (Fastify's routeOptions.url), never against the raw request URL: the router decodes the path
// (/api/%73ettings), so a regex on the raw URL can be walked around.
export const ADMIN_ONLY = [
  [/^(PATCH|PUT|DELETE|POST)$/, /^\/api\/users(\/|$)/],
  [/^GET$/, /^\/api\/users(\/|$)/],
  [/^PATCH$/, /^\/api\/settings$/],
  [/^POST$/, /^\/api\/settings\/mfa$/],
  [/^(PATCH|POST)$/, /^\/api\/mcp\//],
  [/^(GET|POST|PATCH|DELETE)$/, /^\/api\/plannings(\/|$)/], // the list holds the prompts and levels of every scheduled task
  [/^(PUT|DELETE|POST)$/, /^\/api\/memory(\/|$)/],
  [/^PUT$/, /^\/api\/workplan-panel\//],
  [/^POST$/, /^\/api\/back-up$/],
  [/^GET$/, /^\/api\/local$/], // state of the workstation (GPU, memory, load); each answer costs an SSH connection
  [/^POST$/, /^\/api\/local\//],
  [/^(GET|POST)$/, /^\/api\/terminal-sessions(\/|$)/],
  [/^GET$/, /^\/api\/events$/],
  [/^GET$/, /^\/api\/file$/],
  [/^GET$/, /^\/api\/git(\/|$)/], // read-only git view of the configured repo folders
  [/^(GET|POST|DELETE)$/, /^\/api\/push(\/|$)/],
  [/^(GET|POST)$/, /^\/api\/dep-scan(\/|$)/], // findings of the dependency scan and running it (lib/dep-scan.js)
  [/^(GET|POST)$/, /^\/api\/cli-version(\/|$)/], // CLI version history and the smoke test (lib/cli-version.js)
  [/^(GET|DELETE)$/, /^\/api\/sessions(\/|$)/], // every user's sessions (lib/login-sessions.js); own ones are /api/me/sessions
  [/^(GET|POST|DELETE)$/, /^\/api\/api-keys(\/|$)/], // feat-11: keys act without supervision
  [/^(GET|POST)$/, /^\/api\/task-proposals(\/|$)/], // feat-11: confirming creates a scheduled task
  [/^POST$/, /^\/api\/forgejo-issues\/:number\/(comment|close)$/], // feat-12: goes out to Forgejo under the Steward token
  [/^(GET|PUT|POST|PATCH|DELETE)$/, /^\/api\/claude-config(\/|$)/], // MCP servers, commands, skills, CLAUDE.md, hooks: steer every chat
  [/^(GET|POST)$/, /^\/api\/code-review(\/|$)/], // Gemini code review: sends project code out, creates tickets
  [/^(GET|POST)$/, /^\/api\/workplan-panel\/:name\/gemini-review(\/|$)/], // Gemini plan review: sends plans out
  [/^POST$/, /^\/api\/self-check(\/|$)/], // cleanup period and the ~/.claude.json restore
  [/^GET$/, /^\/api\/mention\/paths$/], // lists paths of the configured folders (the @-mention picker)
  [/^GET$/, /^\/api\/workplan-stall$/],
  [/^POST$/, /^\/api\/conversations\/:id\/(checkpoints\/restore|changes\/:action\/restore)$/], // writes files back on a machine
];

// A chat that an admin put on Everything free (or gave a 'free' machine rule) acts without asking. In such a chat a user may
// look, stop and tidy up; every other route that writes is refused, so a new route is closed until it is named here (#669).
// Some count only in the direction that stops: the function gets the route parameters and the body.
const always = () => true;
const noReason = (b) => b.reason == null || b.reason === ''; // the reason of a refusal is text for Claude
const SAFE_IN_OPEN = new Map(/** @type {[string, (params: Record<string, string>, body: any) => boolean][]} */ ([
  ['POST /api/conversations/:id/stop', always],
  ['POST /api/conversations/:id/tasks/:tid/stop', always],
  ['POST /api/conversations/:id/workplan/stop', always],
  ['POST /api/conversations/:id/workplan/sub/:sub/:action', (params) => ['stop', 'pause'].includes(params.action)],
  ['POST /api/conversations/:id/workplan/sub/:sub/answer', (_, b) => b.action === 'deny' && noReason(b)],
  ['POST /api/permission/:id', (_, b) => b.allow === false && noReason(b)],
  ['POST /api/pending/act', (_, b) => b.action === 'deny'],
  ['DELETE /api/conversations/:id/queue/:qid', always],
  ['DELETE /api/conversations/:id/later/:lid', always],
  ['DELETE /api/conversations/:id/prefix-rules/:rule', always],
  ['PATCH /api/conversations/:id', always], // title, archive, a lower level; more freedom is refused in denies()
  ['DELETE /api/conversations/:id', always],
  ['POST /api/conversations/:id/seen', always],
  ['PUT /api/conversations/:id/draft', always],
  ['PUT /api/conversations/:id/tags', always],
  ['POST /api/conversations/:id/fork', always], // the copy starts on Strict without rules
  ['POST /api/report', always], // these two only read
  ['POST /api/issues/context', always],
]));
export const OPEN_REFUSED = 'This chat is on Everything free (or has a free machine rule): only an admin can work in it.';
// Permission rules that make something free for the future (or Everything free).
const FREE_RULES = new Set(['machine', 'fixed', 'all', 'run-all']);

export const isStandingRule = (rule) => FREE_RULES.has(rule);
export const ADMIN_REQUIRED = 'This needs the admin role.';

// Wraps an auth `required(req, reply)` into one that also demands the admin role: the second barrier inside each
// admin handler, so a gap in the global hook never opens an admin action.
export const adminOnly = (required) => (req, reply) => {
  const s = required(req, reply);
  if (!s) return null;
  if (!isAdmin(s)) { reply.code(403).send({ error: ADMIN_REQUIRED }); return null; }
  return s;
};

// Pages that are admin configuration as a whole; the API behind them is admin-only as well (ADMIN_ONLY).
export const ADMIN_PAGES = new Set(['settings', 'terminal', 'users', 'claude-config', 'code-review']);
// The other pages, for every signed-in user. A page in neither list stops the start: adding one takes a decision.
export const USER_PAGES = new Set(['status', 'memory', 'split', 'workplans', 'help']);
// The handler of a page: login first, then the role; send(req, reply) serves the page itself. loginUrl(req) → where
// someone without a session goes.
/** @param {string} page @param {{ session: Function, full: Function, send: Function, loginUrl?: (req: any) => string }} options */
export function pageHandler(page, { session, full, send, loginUrl = () => '/login' }) {
  if (!ADMIN_PAGES.has(page) && !USER_PAGES.has(page)) throw new Error(`page ${page} is in neither ADMIN_PAGES nor USER_PAGES`);
  return (req, reply) => {
    const s = session(req);
    if (!full(s)) return reply.redirect(loginUrl(req));
    if (ADMIN_PAGES.has(page) && !isAdmin(s)) return reply.redirect('/');
    return send(req, reply);
  };
}
// A file that belongs to a page for every signed-in user (an image of the Help): without a session 401 and nothing else.
export const signedIn = ({ session, full, send }) => (req, reply) => (full(session(req)) ? send(req, reply) : reply.code(401).send('Not logged in.'));

// → null (allowed) or a reason text. `pattern` is the registered route pattern (e.g. /api/conversations/:id),
// `params` its decoded parameters. openChat(id) → true if that chat is on Everything free or has a 'free' machine rule.
/**
 * @param {object} s @param {string} method @param {string} pattern @param {object} body
 * @param {(id: string) => boolean} [openChat] @param {Record<string, string>} [params]
 * @param {(questionId: string) => string | null} [permissionChat]
 */
export function denies(s, method, pattern, body, openChat = () => false, params = {}, permissionChat = () => null) {
  if (!s || isAdmin(s)) return null;
  const p = String(pattern || '');
  if (method === 'HEAD') method = 'GET'; // Fastify answers HEAD with the GET handler
  for (const [m, re] of ADMIN_ONLY) if (m.test(method) && re.test(p)) return ADMIN_REQUIRED;
  const b = body && typeof body === 'object' ? body : {};
  if (method === 'POST' && p === '/api/conversations' && b.level === 'all') return 'Everything free needs the admin role.';
  if (((method === 'POST' && p === '/api/conversations') || (method === 'PATCH' && p === '/api/conversations/:id')) && !mayUseModel(s, b.model)) return LOCAL_MODEL_REFUSED;
  if (method === 'PATCH' && p === '/api/conversations/:id') {
    if (b.level === 'all') return 'Everything free needs the admin role.';
    if (Array.isArray(b.rules) ? b.rules.length : b.rules && typeof b.rules === 'object' && Object.values(b.rules).includes('free')) {
      return 'A per-machine rule "free" needs the admin role (you can choose ask or read-only).';
    }
  }
  if (method === 'POST' && p === '/api/permission/:id' && FREE_RULES.has(b.rule)) return 'A standing permission (rule or Everything free) needs the admin role.';
  if (method !== 'GET' && !SAFE_IN_OPEN.get(`${method} ${p}`)?.(params, b)) {
    const chats = chatsOf(p, params, b, permissionChat);
    if (p.includes('/:sub/')) chats.push(String(params.sub ?? '')); // an item can be open while the main chat is not
    if (chats.some((id) => openChat(id))) return OPEN_REFUSED;
  }
  return null;
}

// Routes that act on one chat carry its id in the path; these carry it in the body or behind a question id.
const CHAT_IN_PATH = /^\/api\/(conversations|attachments)\/:id(\/|$)/;
const CHAT_IN_BODY = { '/api/pending/act': 'conversation', '/api/workplans/:name/open': 'source', '/api/report': 'conversation', '/api/issues/context': 'conversation' };
export const UNKNOWN_CHAT = 'Unknown chat.';

// The chat ids a request touches. permissionChat(questionId) → chat id or null.
export function chatsOf(pattern, params = {}, body = null, permissionChat = (_id) => null) {
  const ids = [];
  if (CHAT_IN_PATH.test(pattern)) ids.push(String(params.id ?? '')); // nosemgrep: regex_dos — anchored literal on the registered route pattern, not on user input
  if (pattern === '/api/permission/:id') ids.push(String(permissionChat(params.id) ?? ''));
  const field = Object.hasOwn(CHAT_IN_BODY, pattern) ? CHAT_IN_BODY[pattern] : null;
  const b = body && typeof body === 'object' ? body : {};
  if (field && b[field] != null && b[field] !== '') ids.push(String(b[field]));
  return ids;
}

// One SSE event as a user may see it: events of chats that are not theirs are dropped (null), the pending list is
// cut down to their chats. Events without a chat (settings, limits, the sidebar refresh) go to everyone; the permanent rules in
// them do not count in the chats of a user (#755), so there they are left out.
export function visibleEvent(e, see) {
  const d = e?.data;
  if (!d || typeof d !== 'object') return e;
  if (e.kind === 'pending' && Array.isArray(d.items)) return { ...e, data: { ...d, items: d.items.filter((x) => !x?.conversation || see(x.conversation)) } };
  if (typeof d.conversation === 'string') return see(d.conversation) ? e : null;
  if (e.kind === 'fixed-rules') return { ...e, data: { ...d, rules: [] } };
  if (e.kind === 'settings' && d.fixed_rules) return { ...e, data: { ...d, fixed_rules: [] } };
  return e;
}

// The registered pattern of the matched route ('' when nothing matched). Decisions about a route use this, never the raw URL.
export const routePattern = (req) => req.routeOptions?.url || '';

// Global preHandler (the body is parsed, so the choice in the body can be judged too).
// canSee(session, chatId) → may this user reach that chat (admins skip the check); a chat that is not theirs
// answers 404, the same as a chat that does not exist, so ids of other people's chats cannot be probed.
export function roleHook({ session, full, openChat, onDenied = undefined, canSee = null, permissionChat = (_id) => null }) {
  return async (req, reply) => {
    const pattern = routePattern(req);
    if (!pattern.startsWith('/api/')) return undefined;
    const s = session(req);
    if (!s || !full(s)) return undefined;
    const why = denies(s, req.method, pattern, req.body, openChat, req.params || {}, permissionChat);
    if (why) {
      onDenied?.(s, req, pattern);
      reply.code(403).send({ error: why });
      return reply;
    }
    if (!canSee || isAdmin(s)) return undefined;
    if (chatsOf(pattern, req.params || {}, req.body, permissionChat).every((id) => canSee(s, id))) return undefined;
    onDenied?.(s, req, pattern);
    reply.code(404).send({ error: UNKNOWN_CHAT });
    return reply;
  };
}
