// The real chat engine against bin/fixtures/fake-claude-control.mjs, for the tests about stopping and background tasks.
// Call after planData() and before the first import of lib/: it sets the folders and the fake CLI (env = extra settings).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export async function chatEngine(tmp, env = {}) {
  Object.assign(process.env, { STEWARD_CLAUDE_BIN: path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-claude-control.mjs'), ...env });
  for (const name of ['projects', 'handoff', 'memory']) { const d = path.join(tmp, name); fs.mkdirSync(d); process.env[`STEWARD_${name.toUpperCase()}`] = d; }
  const { db } = await import('../../lib/db.js');
  const cli = await import('../../lib/cli.js');
  const agent = await import('../../lib/agent.js');
  const W = await import('../../lib/workplan.js');
  const { state, offQueue } = await import('../../lib/agent/state.js');
  W.inject({ notifyHA: () => {} });
  W.init(); // also creates the table of the plan runs
  const server = await agent.startPermission({ socket: process.env.STEWARD_PERMISSION });
  const msgs = (id, role) => agent.retrieve(id).messages.filter((m) => !role || m.role === role);
  return {
    db, cli, agent, W, state, offQueue, server, msgs,
    has: (id, re) => msgs(id).some((m) => re.test(m.text)),
    idle: (id) => agent.statusOf(id) === 'done' && !state(id).turn && !state(id).loose,
    row: (id) => db.prepare('SELECT * FROM conversations WHERE id = ?').get(id),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  };
}
