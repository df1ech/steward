// HTTP routes of the work plan runner (lib/workplan.js): plan info for the access popup, start, open, stop, further and
// the chat switches. h = the runner's pieces ({ start, stop, openNew, further, furtherRefusal, limitOfPlan, getAgent }).
import { isAdmin } from '../roles.js';
import { previewChoice } from '../agent/subchats.js';
import * as auto from '../auto.js';
import { fixedRules } from '../agent/rules.js';
import { sessionLimit } from '../limit.js';
import { chosenForce } from './force.js';
import { mask } from '../file.js';
import { planMachines, read } from './plan.js';
import { runsAlone } from './unattended.js';

// The model and effort a start would take for this item with this force (null = auto), for the popup (#1034).
function choiceOf(name, p, number, force) {
  const k = previewChoice(name, number, p.last?.kind, p.text, sessionLimit(), force);
  return { model: k.model, label: auto.nameOf(k.model) || k.model, effort: k.effort, why: mask(k.why || '') };
}
const maskedForce = (f) => f && { ...f, why: mask(f.why || '') };
// What the popup shows of an item, without the details; a plan is not a place for secrets, but one in it stays masked.
// Open items also carry what auto chooses and, with an approved line, what runs.
const itemOf = (name) => (p, i) => ({ number: i + 1, ready: p.ready, text: mask(p.text.split('\n')[0]), force: maskedForce(p.force), proposal: maskedForce(p.proposal), forceWarnings: p.forceWarnings,
  ...(p.ready ? {} : { auto: choiceOf(name, p, i + 1, null), ...(p.force ? { planned: choiceOf(name, p, i + 1, p.force) } : {}) }) });

export function workplanRoutes(app, required, h) {
  // Also the machines (only open items) for the access popup, with the ones a fixed rule frees already; the items carry
  // their forced model/effort (#307) and the auto choice (#1034). level = the level the plan file asks for (#309).
  app.get('/api/workplans/:name', async (req, reply) => {
    const s = required(req, reply);
    if (!s) return;
    try {
      const p = read(req.params.name), m = planMachines(p, { stillOpen: true }), fixed = isAdmin(s) ? fixedRules() : []; // they do not count in the chats of a user (#755)
      return { hash: p.hash, points: p.points.map(itemOf(req.params.name)), machines: { ...m, machines: m.machines.map((x) => ({ ...x, fixed: fixed.includes(x.name) })) }, limit: h.limitOfPlan(p), level: p.level, unattended: runsAlone(p) };
    } catch (e) { return reply.code(404).send({ error: e.message }); }
  });
  // What would run with another choice in the popup (#1034): the rules stay on the server.
  app.post('/api/workplans/:name/preview', async (req, reply) => {
    if (!required(req, reply)) return;
    try {
      const number = Number(req.body?.item), p = read(req.params.name).points[number - 1];
      if (!p) return reply.code(404).send({ error: 'No such item.' });
      return { runs: choiceOf(req.params.name, p, number, chosenForce({ model: req.body?.model, effort: req.body?.effort }, p.force)) };
    } catch (e) { return reply.code(400).send({ error: e.message }); }
  });
  app.post('/api/conversations/:id/workplan', async (req, reply) => {
    if (!required(req, reply)) return;
    const models = req.body?.models && typeof req.body.models === 'object' && !Array.isArray(req.body.models) ? req.body.models : undefined;
    try { return h.start(req.params.id, req.body?.name, { rem: req.body?.rem === true, models, expect: typeof req.body?.expect === 'string' ? req.body.expect : undefined }); } catch (e) { return reply.code(e.statusCode || 400).send({ error: e.message }); }
  });
  app.post('/api/workplans/:name/open', async (req, reply) => {
    const s = required(req, reply);
    if (!s) return;
    try { return h.openNew(req.body?.source, req.params.name, { owner: s.user, noOpen: s.role !== 'admin' }); } catch (e) { return reply.code(400).send({ error: e.message }); }
  });
  app.post('/api/conversations/:id/workplan/stop', async (req, reply) => {
    if (!required(req, reply)) return;
    return { stopped: await h.stop(req.params.id) };
  });
  app.post('/api/conversations/:id/workplan/further', async (req, reply) => {
    const s = required(req, reply);
    if (!s) return;
    const no = h.furtherRefusal(s, req.params.id);
    return no ? reply.code(403).send({ error: no }) : { further: h.further(req.params.id) };
  });
  app.patch('/api/conversations/:id/switches', async (req, reply) => {
    const s = required(req, reply);
    if (!s) return;
    const agent = h.getAgent();
    // Switches hold the emergency brake and the full-context choice: not for a user on an admin's chat.
    if (!isAdmin(s) && (agent.isOpen(req.params.id) || agent.ownedByAdmin(req.params.id))) {
      return reply.code(403).send({ error: 'The switches of this chat (admin-owned or on Everything free) can only be changed by an admin.' });
    }
    try { agent.setSwitches(req.params.id, req.body); return { switches: agent.switchesOf(req.params.id) }; } catch (e) { return reply.code(400).send({ error: e.message }); }
  });
}
