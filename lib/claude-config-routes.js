// HTTP routes of the Claude configuration page (/claude-config): MCP servers (#123), commands/skills/agents (#124),
// CLAUDE.md (#126) and the effective hooks (#127). Admin only, reading included: these files steer every chat and the
// terminal, and ~/.claude.json holds MCP credentials. The global role hook (ADMIN_ONLY in lib/roles.js) refuses a user
// first; adminOnly() in every handler is the second barrier. The origin check of server.js covers every non-GET.
import { required } from './auth.js';
import { adminOnly } from './roles.js';
import { sendError } from './http-error.js';
import { CLAUDE_JSON } from './paths.js';
import { overview } from './mcp.js';
import * as mcpEdit from './mcp-edit.js';
import * as editor from './claude-config-editor.js';
import * as claudeMd from './claude-md.js';
import { view as hooksView, stewardLoadsUserFiles } from './hooks-view.js';

export function routes(app) {
  const admin = adminOnly(required);
  // handler(req, session) → value; errors with a statusCode become that status, others 400.
  const as = (fn) => async (req, reply) => {
    const s = admin(req, reply);
    if (!s) return reply;
    try { return await fn(req, s); } catch (e) { return sendError(reply, e); }
  };
  const b = (req) => req.body || {};

  app.get('/api/claude-config', as(() => ({ mcpFile: CLAUDE_JSON, servers: overview(), stewardLoads: stewardLoadsUserFiles() })));

  app.post('/api/claude-config/mcp/preview', as((req) => mcpEdit.preview(b(req).name, b(req).server)));
  app.post('/api/claude-config/mcp/import', as((req) => ({ servers: mcpEdit.previewImport(b(req).text) })));
  app.post('/api/claude-config/mcp', as((req, s) => ({ ...mcpEdit.add(b(req).name, b(req).server, b(req).confirm, s.name), servers: overview() })));
  app.post('/api/claude-config/mcp/:name/remove', as((req, s) => { mcpEdit.remove(req.params.name, b(req).confirm, s.name); return { ok: true, servers: overview() }; }));

  app.get('/api/claude-config/files/:kind', as((req) => ({ kind: req.params.kind, entries: (editor.KINDS[req.params.kind] ? editor.list(req.params.kind) : []) })));
  app.get('/api/claude-config/files/:kind/:name', as((req) => editor.read(req.params.kind, req.params.name)));
  app.put('/api/claude-config/files/:kind/:name', as((req, s) => editor.save(req.params.kind, req.params.name, b(req).text, b(req).version ?? null, s.name)));
  app.post('/api/claude-config/files/:kind/:name/remove', as((req, s) => { editor.remove(req.params.kind, req.params.name, b(req).version, s.name); return { ok: true }; }));
  app.post('/api/claude-config/files/:kind/:name/restore', as((req, s) => editor.restore(req.params.kind, req.params.name, b(req).id, b(req).version, s.name)));

  app.get('/api/claude-config/claude-md', as(() => claudeMd.list()));
  app.get('/api/claude-config/claude-md/file', as((req) => claudeMd.read(req.query?.path)));
  app.put('/api/claude-config/claude-md/file', as((req, s) => claudeMd.save(b(req).path, b(req).text, b(req).version ?? null, s.name)));

  app.get('/api/claude-config/hooks', as(() => hooksView()));
}
