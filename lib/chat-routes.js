// HTTP routes of the chat (conversations, messages, attachments, MCP, notifications) and the live stream (Server-Sent Events).
import { routes as voiceRoutes } from './voice.js';
import { guardStream } from './stream-guard.js';
import { session, full, required } from './auth.js';
import { isAdmin, adminOnly, isStandingRule, visibleEvent, ADMIN_REQUIRED, UNKNOWN_CHAT } from './roles.js';
import * as agent from './agent.js';
import * as limit from './limit.js';
import * as attachments from './attachments.js';
import * as notifications from './notifications.js';
import * as planning from './planning.js';
import * as workplan from './workplan.js';
import * as mcp from './mcp.js';
import * as sessions from './sessions.js';
import { routes as fileRoutes } from './file.js';
import { routes as repoViewRoutes } from './repo-view.js';
import { routes as memoryRoutes } from './memory.js';
import { routes as mentionRoutes } from './mention-paths.js';
import { routes as pendingRoutes } from './pending.js';
import { routes as notifyRoutes } from './notify-routes.js';
import { routes as workplanPanelRoutes } from './workplans.js';
import { routes as geminiReviewRoutes } from './gemini-review.js';
import * as report from './report.js';
import * as issues from './issues.js';
import * as changes from './changes.js';
import * as codeReview from './code-review.js';
import { listPrefixRules, removePrefixRule } from './agent/approvals-prefix.js';
import { notificationAnswerState } from './agent/push-answer.js';
import * as drafts from './chat-drafts.js';
import { checkPlanChoice, checkRulesInput } from './agent/approvals.js';
import { FREE_OFF, LEVELS, freeAllowed } from './agent/rules.js';
import * as sendLater from './send-later.js';
import * as dedupe from './send-dedupe.js';
import { routes as outlineRoutes } from './chat-outline.js';
import { routes as chatTagRoutes } from './chat-tags.js';
import { routes as checkpointRoutes } from './checkpoint-routes.js';
import { routes as forgejoIssueRoutes } from './forgejo-issues.js'; // feat-12
import { routes as answerCheckRoutes } from './answer-check.js'; // feat-12
import { annotate } from './sidebar-state.js';
import { MESSAGE_PAGE, STREAM_RETRY_MS } from '../public/js/shared-values.js';

const HEARTBEAT_MS = 20000;
const PERMISSION_RULES = ['machine', 'fixed', 'all', 'run', 'run-all', 'fallback', 'prefix', 'skill'];
// Deny with a reason (#145): the text goes to Claude as the deny message. Capped here, not only in the browser, so an
// old or hostile client cannot push a huge prompt; counted in code points (Array.from) so an emoji is never cut in half.
export const DENY_REASON_MAX = 500;
// → the reason (string or null), or undefined for a wrong type. Missing/null = deny without reason, as old clients send.
export function denyReason(body) {
  const r = body?.reason;
  if (r === undefined || r === null) return null;
  if (typeof r !== 'string') return undefined;
  const cut = Array.from(r.trim()).slice(0, DENY_REASON_MAX).join('').trim();
  return cut || null;
}

// A handler that needs a login: fn(req, session, reply) runs for a logged-in user; an Error it throws is answered
// as { error } with `status` (default 400).
const guarded = (auth) => (fn, status = 400) => async (req, reply) => {
  const s = auth(req, reply);
  if (!s) return undefined;
  try { return await fn(req, s, reply); } catch (e) { return reply.code(status).send({ error: e.message }); }
};
const signedIn = guarded(required);
// The same for admin-only routes: the second barrier behind the global role hook.
const adminIn = guarded(adminOnly(required));

// Same without the error mapping: an unexpected error is a 500.
const loggedIn = (fn) => async (req, reply) => {
  const s = required(req, reply);
  return s ? fn(req, s, reply) : undefined;
};

const ok = () => ({ ok: true });

// #84: Deny / Allow once from the push notification (public/sw.js). Only a question that was offered with those buttons,
// always "this time only" (no rule, reason, prefix or answers); 409 once it is no longer open (the web client keeps its
// 404). The cookie, the Origin check and the window lock in server.js apply as to every POST.
function notificationAnswer(req, s, reply) {
  const allow = req.body?.allow;
  if (typeof allow !== 'boolean') return reply.code(400).send({ error: 'allow must be true or false.' });
  const state = notificationAnswerState(req.params.id);
  if (state === 'gone') return reply.code(409).send({ error: 'This question was already answered.' });
  if (state !== 'open') return reply.code(403).send({ error: 'Answer this question in Steward itself.' });
  return agent.decision(req.params.id, allow, null, s.name, { reason: null }) ? ok() : reply.code(409).send({ error: 'This question was already answered.' });
}

function changesRoutes(app) {
  app.get('/api/conversations/:id/changes', signedIn((req) => changes.list(req.params.id, { count: req.query?.count === '1' }), 404));
  app.get('/api/conversations/:id/changes/:action', signedIn((req) => changes.content(Number(req.params.action), req.params.id)));
  app.post('/api/conversations/:id/changes/:action/restore', async (req, reply) => {
    const s = required(req, reply);
    if (!s) return undefined;
    if (!isAdmin(s)) return reply.code(403).send({ error: ADMIN_REQUIRED });
    try { return changes.restore(Number(req.params.action), { by: s.name, conversation: req.params.id, test: req.body?.test === true, force: req.body?.force === true }); }
    catch (e) { return reply.code(e.changed ? 409 : 400).send({ error: e.message, changed: !!e.changed }); }
  });
}

// All or nothing: every value is checked before the first field is applied.
function checkPatch(id, body, perMachine, access) {
  if (body.level !== undefined && !LEVELS.includes(body.level)) throw new Error('Unknown level.');
  if (body.level === 'all' && !freeAllowed()) throw new Error(FREE_OFF);
  if (body.model !== undefined || body.effort !== undefined) agent.checkModel(id, body.model, body.effort);
  if (perMachine) checkRulesInput(id, body.rules);
  if (access) checkPlanChoice(access);
}

// Applies the fields of a PATCH body one by one; an invalid value throws before the first. by = the web user. workplanAccess = the choice of
// the start popup of a work plan: it goes with the level and the rules as one change.
function patchConversation(id, input, by) {
  const body = input || {};
  const perMachine = Boolean(body.rules) && typeof body.rules === 'object' && !Array.isArray(body.rules);
  const access = perMachine && body.workplanAccess ? { choice: String(body.workplanAccess), level: body.level } : null;
  checkPatch(id, body, perMachine, access);
  if (body.title !== undefined) agent.rename(id, body.title);
  if (body.level !== undefined && !access) agent.setLevel(id, body.level, { by });
  if (body.model !== undefined || body.effort !== undefined) agent.setModel(id, body.model, body.effort);
  if (body.archived !== undefined) agent.setArchive(id, body.archived === true);
  if (body.fixed !== undefined) agent.setFixed(id, body.fixed === true);
  if (Array.isArray(body.rules) && !body.rules.length) agent.clearRules(id, by); // empty list = clear
  // object { machine: vragen|lezen|vrij } = all rules of this chat at once (popup at "Start work plan").
  else if (perMachine) agent.setAllRules(id, body.rules, access, by);
}

// Query numbers: a whole number within [min, max], else the default (also for missing or malformed values).
const queryInt = (v, def, min, max) => { const n = Number(v); return v !== undefined && Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : def; };
// A paging cursor (updated time or message id): a positive whole number, else none.
const cursor = (v) => { const n = Number(v); return v !== undefined && Number.isSafeInteger(n) && n > 0 ? n : null; };
const LIST_PAGE = 100, LIST_PAGE_MAX = 500;
// Without ?view the whole list (other pages use it); with ?view=active|archive one page for the sidebar (agent.listPage).
// The next page of the archive: ?before=<updated>&beforeId=<id> of the last chat.
function conversationList(q, s) {
  const user = isAdmin(s) ? null : s.user;
  if (q.view !== 'active' && q.view !== 'archive') return user === null ? agent.list() : agent.listFor(user);
  const page = agent.listPage({ view: q.view, limit: queryInt(q.limit, LIST_PAGE, 1, LIST_PAGE_MAX), before: cursor(q.before), beforeId: String(q.beforeId ?? ''), user });
  return { ...page, conversations: annotate(page.conversations) };
}
const MESSAGE_PAGE_MAX = 2000;

function conversationRoutes(app) {
  app.get('/api/conversations', loggedIn((req, s) => conversationList(req.query || {}, s)));
  app.post('/api/conversations', loggedIn((req, s) => ({
    id: agent.fresh(req.body?.level, req.body?.model, req.body?.effort, { owner: s.user, noOpen: !isAdmin(s) }),
  })));
  app.get('/api/conversations/:id', loggedIn((req, _s, reply) => {
    const q = req.query || {};
    // ?limit = only the newest messages (with `older: true` if there are more), ?before=<message id> = the page before it.
    const page = q.limit === undefined && q.before === undefined ? {} : { limit: queryInt(q.limit, MESSAGE_PAGE, 1, MESSAGE_PAGE_MAX), before: cursor(q.before) };
    const h = agent.retrieve(req.params.id, page);
    return h ? { ...h, workplan: workplan.state(req.params.id), subchats: agent.hasSubchats(req.params.id) } : reply.code(404).send({ error: 'Unknown chat.' });
  }));
  app.patch('/api/conversations/:id', signedIn((req, s) => { patchConversation(req.params.id, req.body, s.name); return ok(); }));
  app.delete('/api/conversations/:id', loggedIn(async (req) => { await agent.remove(req.params.id, { withSub: req.query?.sub === '1' }); return ok(); }));
  app.delete('/api/conversations/:id/queue/:qid', loggedIn((req) => { agent.offQueue(req.params.id, req.params.qid); return ok(); }));
  // Steer a queued message into the running turn (#90) and stop one background task (#91): the chat's owner or an admin
  // (the role hook answers 404 for a chat that is not theirs).
  app.post('/api/conversations/:id/queue/:qid/steer', signedIn((req, s) => agent.steerQueued(req.params.id, req.params.qid, { by: s.name })));
  app.post('/api/conversations/:id/tasks/:tid/stop', signedIn((req, s) => agent.stopTask(req.params.id, req.params.tid, { by: s.name })));
  app.post('/api/conversations/:id/stop', loggedIn(async (req) => ({ stopped: await agent.stop(req.params.id) })));
}

// Sends a message. With a clientId a repeated POST (retry after a lost response) answers the first result instead of
// sending again; without one (older clients) every POST is a message. A message that was the composer's text (fromDraft)
// ends the sender's draft; "Run", "Send again" or /compact leave it (#591).
function sendOnce(req, s) {
  const id = req.params.id, clientId = req.body?.clientId;
  if (clientId !== undefined && !dedupe.validId(clientId)) throw new Error('Invalid client id.');
  const again = clientId ? dedupe.claim(id, clientId) : null;
  if (again) return again;
  let result;
  try { result = agent.send(id, req.body?.text, req.body?.attachments, { by: s.name }); } catch (e) { if (clientId) dedupe.release(id, clientId); throw e; }
  if (clientId) dedupe.done(id, clientId, result);
  if (req.body?.fromDraft === true) drafts.clear(id, s.user);
  return result;
}

function messageRoutes(app) {
  // Attachments come along as base64 in the JSON, so the body limit is derived from the maximum total attachment size.
  app.post('/api/conversations/:id/message', attachments.MESSAGE_ROUTE, signedIn((req, s) => sendOnce(req, s)));
  app.get('/api/attachments/:id/:file', loggedIn((req, _s, reply) => {
    let b = null;
    try { b = attachments.open(req.params.id, req.params.file); } catch { /* invalid chat: not found */ }
    if (!b) return reply.code(404).send({ error: 'Attachment not found.' });
    const name = req.params.file.replace(/^\d+-\d+-/, '');
    // Every view passes the session check: an image is only reused after the server said so, anything else is not stored.
    if (b.image) reply.header('ETag', b.etag);
    reply.header('Cache-Control', b.image ? 'private, no-cache' : 'private, no-store');
    if (b.image && req.headers['if-none-match'] === b.etag) { b.stream.destroy(); return reply.code(304).send(); }
    return reply.type(b.type).header('X-Content-Type-Options', 'nosniff')
      .header('Content-Disposition', attachments.contentDisposition(b.inline ? 'inline' : 'attachment', name)).header('Content-Length', b.size).send(b.stream);
  }));
  // Side question (/aside) and the / menu.
  app.post('/api/conversations/:id/side-question', signedIn((req) => agent.sideQuestion(req.params.id, req.body?.question)));
  app.get('/api/commands', loggedIn(() => agent.commands()));
  app.get('/api/usage', loggedIn(() => agent.usage()));
  app.post('/api/usage/refresh', signedIn(async () => { await limit.refresh(); return agent.usage(); }));
  app.post('/api/permission/:id', signedIn((req, s, reply) => {
    if (req.body?.via === 'notification') return notificationAnswer(req, s, reply);
    const rule = PERMISSION_RULES.includes(req.body?.rule) ? req.body.rule : null;
    if (isStandingRule(rule) && !isAdmin(s)) return reply.code(403).send({ error: ADMIN_REQUIRED });
    const reason = denyReason(req.body);
    if (reason === undefined) return reply.code(400).send({ error: 'The reason must be text.' });
    const allow = req.body?.allow === true;
    return agent.decision(req.params.id, allow, rule, s.name, { reason: allow ? null : reason, prefix: req.body?.prefix, answers: req.body?.answers }) ? ok() : reply.code(404).send({ error: 'This question no longer exists.' });
  }));
  // Prefix rules of a chat (#83); the role hook limits both to the owner of the chat or an admin.
  app.get('/api/conversations/:id/prefix-rules', signedIn((req) => ({ rules: listPrefixRules(req.params.id) })));
  app.delete('/api/conversations/:id/prefix-rules/:rule', signedIn((req, s, reply) => (removePrefixRule(req.params.id, req.params.rule, s.name) ? ok() : reply.code(404).send({ error: 'Unknown rule.' }))));
}

// Rewind, fork, handoff, export and terminal sessions.
function historyRoutes(app) {
  app.post('/api/conversations/:id/rewind', signedIn((req) => agent.rewind(req.params.id, req.body?.message, { test: req.body?.test === true })));
  const ownedResult = (make) => signedIn(async (req, s) => { const r = await make(req); agent.setOwner(r?.id, s.user); return r; });
  app.post('/api/conversations/:id/fork', ownedResult((req) => agent.branch(req.params.id, req.body?.message || null)));
  app.post('/api/conversations/:id/handoff', ownedResult((req) => agent.handoff(req.params.id)));
  app.get('/api/conversations/:id/export', loggedIn((req, _s, reply) => {
    const x = agent.doExport(req.params.id);
    if (!x) return reply.code(404).send({ error: 'Unknown chat.' });
    if (req.query.kind === 'json') return x;
    const name = `${x.title.normalize('NFKD').replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'chat'}.md`;
    return reply.type('text/markdown; charset=utf-8').header('Cache-Control', 'no-store').header('Content-Disposition', `attachment; filename="${name}"`).send(x.text);
  }));
  app.get('/api/terminal-sessions', adminIn(() => sessions.list(), 500));
  app.post('/api/terminal-sessions/:id', adminIn((req) => sessions.doImport(req.params.id)));
}

// "Report this": the masked state as text; the browser puts it as an attachment in a new chat.
function reportRoute(app) {
  app.post('/api/report', signedIn((req, s, reply) => {
    const b = req.body || {};
    const browser = b.browser && typeof b.browser === 'object' && !Array.isArray(b.browser) ? b.browser : {};
    const id = typeof b.conversation === 'string' && b.conversation ? b.conversation : null;
    // Without a chat the report is about all of Steward: admin only. With one, the same 404 as the other chat routes.
    if (!isAdmin(s)) {
      if (!id) return reply.code(403).send({ error: ADMIN_REQUIRED });
      if (!agent.ownedBy(id, s.user)) return reply.code(404).send({ error: UNKNOWN_CHAT });
    }
    return report.state(id, browser, { session: s });
  }, 500));
}

// Notifications (Web Push, admin only: a device gets the questions and answers of every chat) and presence (we
// only notify when you are not looking).
function pushRoutes(app) {
  app.get('/api/push', adminIn(() => ({
    key: notifications.publicKey(),
    devices: notifications.subscriptions().map((a) => ({ name: a.name, created: a.created, last: a.last, end: a.endpoint.slice(-12), failure: a.last_failure || null, failureAt: a.last_failure_at || null })),
  })));
  app.post('/api/push', adminIn((req, s) => { notifications.subscribe(req.body?.subscription, req.body?.name, s.token_hash); return ok(); }));
  app.delete('/api/push', adminIn((req) => { notifications.signOut(req.body?.endpoint); return ok(); }));
  app.post('/api/push/test', adminIn(async () => {
    await notifications.report('test', { title: 'Steward', text: 'Test notification: notifications work on this device.', urgent: true, always: true });
    return ok();
  }));
  // Presence only steers push notifications, which go to admin devices: a user's page reports it too, but it must not
  // mark an admin as looking (that would swallow their notifications), so it is accepted and ignored.
  app.post('/api/present', loggedIn((req, s) => { if (isAdmin(s)) notifications.setPresent(req.body?.id, req.body?.visible === true, { idleMs: req.body?.idleMs, conversation: req.body?.conversation }); return ok(); }));
  notifyRoutes(app, { signedIn, loggedIn, adminIn }); // #86-#88
}

// MCP servers: overview, on/off for Steward, connection test.
function mcpRoutes(app) {
  app.get('/api/mcp', loggedIn((_req, s) => (isAdmin(s) ? mcp.overview() : mcp.names())));
  app.patch('/api/mcp/:name', adminIn(async (req, s) => {
    const running = await agent.setMcp(req.params.name, req.body?.on === true, s.name);
    return { ok: true, running, servers: mcp.overview() };
  }));
  app.post('/api/mcp/:name/test', adminIn(async (req) => {
    const before = mcp.overview().find((x) => x.name === req.params.name);
    const r = await mcp.test(req.params.name); // nosemgrep: regex_dos — mcp.test() is the MCP connection test, not RegExp.test
    if (r.ok && before?.on && before.conversation && before.conversation.status !== 'connected') await agent.reconnectMcp();
    return { ...r, servers: mcp.overview() };
  }));
}

// Live stream. EventSource reconnects by itself and sends Last-Event-ID along; the server then sends what was missed.
function streamRoute(app) {
  app.get('/api/stream', (req, reply) => {
    const s = required(req, reply);
    if (!s) return;
    // A user only gets the events of their own chats; the check runs per event, so a chat made later shows up at once.
    const see = isAdmin(s) ? null : (id) => agent.ownedBy(id, s.user);
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Content-Type-Options': 'nosniff',
    });
    let away = () => {}, heart = null;
    const gone = () => { clearInterval(heart); away(); };
    const guard = guardStream(res, { onClose: gone });
    const write = (event) => {
      const e = see ? visibleEvent(event, see) : event;
      if (e) guard.write(`id: ${e.id}\nevent: ${e.kind}\ndata: ${JSON.stringify(e.data)}\n\n`);
    };
    res.write(`retry: ${STREAM_RETRY_MS}\nid: ${agent.currentSeqNo()}\nevent: hello\ndata: {}\n\n`);
    // A reconnect with a fresh ticket is a new EventSource, which sends no Last-Event-ID: the page passes ?since=.
    const since = Number(req.headers['last-event-id'] || req.query?.since || 0);
    away = agent.subscribe(write, since);
    heart = setInterval(() => {
      // What this stream shows was decided by the role at the start: after a change of role the page has to start again.
      const now = session(req, { slide: false });
      if (!full(now) || isAdmin(now) !== isAdmin(s)) { guard.write('event: logged-out\ndata: {}\n\n'); res.end(); return; }
      guard.write('event: ping\ndata: {}\n\n'); // an event, not a comment: the page can see it and notices a silent line (#843)
    }, HEARTBEAT_MS);
    req.raw.on('close', gone);
    if (res.destroyed) gone(); // closed while replaying the missed events
  });
}

export function routes(app) {
  changesRoutes(app);
  checkpointRoutes(app);
  conversationRoutes(app);
  messageRoutes(app);
  drafts.routes(app);
  sendLater.routes(app);
  historyRoutes(app);
  reportRoute(app);
  issues.routes(app);
  codeReview.routes(app, required);
  pushRoutes(app);
  mcpRoutes(app);
  planning.routes(app, required);
  workplan.routes(app, required);
  fileRoutes(app, required);
  repoViewRoutes(app, required);
  memoryRoutes(app, required);
  mentionRoutes(app, required);
  workplanPanelRoutes(app, required);
  geminiReviewRoutes(app, required);
  pendingRoutes(app, required);
  outlineRoutes(app);
  chatTagRoutes(app);
  forgejoIssueRoutes(app, required); // feat-12
  answerCheckRoutes(app, required); // feat-12
  streamRoute(app);
  voiceRoutes(app, required);
}
