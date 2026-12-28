// A work plan runner for tests: throwaway database and plans folder, the real runner and a simulated chat engine (no CLI).
// Call planRun() before anything of lib/ is imported: it sets the environment those modules read.
import './strict-clock.mjs';
import './env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { tempData, counter } from './harness.mjs';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** @param {string} prefix @param {{ parallel?: number }} [options] */
export async function planRun(prefix, { parallel = 3 } = {}) {
  const tmp = tempData(prefix), plans = path.join(tmp, 'plans');
  fs.mkdirSync(plans);
  for (const k of ['STEWARD_SESSION_STOP', 'STEWARD_SESSION_SERIAL', 'STEWARD_LIMIT_SINCE']) delete process.env[k];
  Object.assign(process.env, { STEWARD_PERMISSION: path.join(tmp, 'p.sock'), STEWARD_WORKPLANS: plans, STEWARD_REPORTS: path.join(tmp, 'reports'), STEWARD_MEASUREMENTS: path.join(tmp, 'metingen.csv'), STEWARD_WORKPLAN_PARALLEL: String(parallel) });
  const { db } = await import('../../lib/db.js');
  const W = await import('../../lib/workplan.js');
  const agent = await import('../../lib/agent.js');
  const Sup = await import('../../lib/workplan/supervise-sub.js');
  const { call, turnListeners } = await import('../../lib/agent/state.js');
  const { keep } = await import('../../lib/agent/messages.js');
  const { config } = await import('../../lib/config.js');
  const sent = [], SELF = config.self.name;
  W.inject({ send: (sub, text) => sent.push({ sub, text }), stop: async () => false, notifyHA: () => {} });
  W.init();
  W.recover();
  return {
    ...counter(), db, W, agent, Sup, sent, SELF, plans,
    fileOf: (name) => path.join(plans, `${name}.md`),
    planText: (name) => fs.readFileSync(path.join(plans, `${name}.md`), 'utf8'),
    item: (title, after = 'geen', { extra = '', route = 'subchat', machines = SELF } = {}) => `- [ ] ${title}\n  Na: ${after}\n  Last: klein (~0,1 M) · ${route}\n  Machines: ${machines}\n${extra}`,
    writePlan: (name, items, head = '') => fs.writeFileSync(path.join(plans, `${name}.md`), `# Werkplan: ${name}\n\n${head}${items.join('')}`),
    start: (name, options) => { const id = agent.fresh('all', 'auto', ''); W.start(id, name, options); return id; },
    subOf: (parent, n) => W.state(parent)?.active.find((a) => a.point === n)?.sub,
    rowOf: (parent) => db.prepare('SELECT * FROM workplan_runs WHERE parent = ?').get(parent),
    lines: (id) => db.prepare('SELECT text, details FROM messages WHERE conversation = ? ORDER BY id').all(id).map((m) => ({ text: m.text, details: JSON.parse(m.details || '{}') })),
    finish: (sub, text) => { keep(sub, 'assistant', text); call(turnListeners, sub, { status: 'done', stopped: false, intern: false, full: null }); },
    edit: (parent, input) => Sup.toolPlanEdit(parent, input),
    control: (parent, sub, action, text) => Sup.toolSubControl(parent, { sub, action, text }),
  };
}
