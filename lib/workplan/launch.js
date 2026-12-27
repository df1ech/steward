// Starting an item of a work plan: in a fresh subchat, or appended to the subchat of a finished small item (bundling).
// Built with the runner's own pieces (h), so the state of the runs stays in lib/workplan.js.
import { event } from '../db.js';
import { allServers } from '../mcp.js';
import { ALWAYS_NEW } from '../../public/js/cost-advice.js';
import { sessionLimit } from '../limit.js';
import { tk as tt } from '../text.js';
import { startAccess } from './level.js';
import { keepsOpen } from './load.js';
import { tokensOf } from './run-store.js';
import { CUT, bundledTask, fixedHead, reportFolder, taskSection, titleOf } from './texts.js';

// Bundling: after a ✓ a next item may go into the same subchat as long as the context stays this far below the
// threshold for a fresh subchat (and below the When-full threshold) and all items in that subchat so far were small.
const BUNDLE_MARGIN = 15_000;

// reuseAccess(run, sub) = the access of the plan for a subchat that gets another item (lib/workplan/level.js).
export function createLaunch(h, { reuseAccess }) {
  const { runs, report, keepRun, sendState, closePoint } = h;

  function mayBundle(slot, p = null) {
    if (!slot?.sub || !slot.bundleOpen) return false;
    if (p && (h.agent.switchesOf(slot.sub).kind === 'code') !== (p.kind === 'code')) return false; // code and management not in one subchat
    if (h.agent.isBusy(slot.sub)) return false;
    return h.agent.contextOf(slot.sub) + BUNDLE_MARGIN < Math.min(ALWAYS_NEW, h.agent.fullThreshold(slot.sub));
  }
  // Subchats start without the systems' MCP servers unless the Context or the item text names that system; a code
  // item has all MCP servers off.
  function mcpOffFor(run, p) {
    if (p.kind === 'code') return Object.keys(allServers());
    const t = `${run.context || ''}\n${p.text || ''}`; // nosemgrep: regex_dos — MCP_SYSTEMS: keyword patterns from the root-owned config, measured linear
    return Object.entries(h.agent.MCP_SYSTEMS).filter(([, re]) => !re.test(t)).map(([n]) => n);
  }
  // An item in a fresh subchat; retry = { choice, previous } when a failed item is tried again one step higher.
  function newPoint(run, p, retry = {}) {
    const slot = { current: p.number, sub: null, wait: null, waitAnswer: '', quietReported: false, bundleOpen: keepsOpen(p), pointStart: Date.now(), tokensStart: 0, bundled: false, resumedAt: null };
    let sub;
    try {
      // A later attempt of an item says so in its title, or the two sub-chats cannot be told apart (#898).
      const tried = run.results.filter((r) => r.number === p.number).length;
      const title = tried ? `${titleOf(p, CUT.title - 12)} (attempt ${tried + 1})` : titleOf(p, CUT.title);
      sub = h.agent.newSub(run.parent, p.number, title, run.name,
        { last: p.last?.kind, text: p.text, choice: retry.choice, mcpOff: mcpOffFor(run, p), kind: p.kind, limit: sessionLimit(), force: p.force, access: startAccess(run) });
    } catch (e) { run.end = { how: 'error', reason: tt('item {n} could not start: {e}', { n: p.number, e: e.message }) }; return; }
    slot.sub = sub; slot.tokensStart = tokensOf(sub);
    run.slots.push(slot);
    keepRun(run);
    const together = run.slots.length > 1 ? tt(' (at the same time as item {l})', { l: run.slots.filter((s) => s !== slot).map((s) => s.current).join(', ') }) : '';
    report(run.parent, tt('▸ item {n} started{x}: {t}', { n: p.number, x: together, t: titleOf(p) }), { sub });
    h.agent.emit('workplan-item', { conversation: run.parent, sub, point: p.number });
    sendState(run.parent);
    // The header goes to Claude as its own cache block (no numbers, IDs or times in it), followed by "## Task".
    reportFolder(run.name);
    const head = fixedHead(run);
    const assignment = `${head}

${taskSection(run, p, sub, retry.previous || '')}`;
    try { h.agent.send(sub, assignment, [], { head }); } catch (e) { closePoint(run, slot, 'failed', '', tt('could not start: {e}', { e: e.message })); }
  }
  // The next item appended in the same subchat.
  function bundle(run, slot, p) {
    const sub = slot.sub, previousNumber = slot.current;
    const ctx = h.agent.contextOf(sub);
    Object.assign(slot, { current: p.number, wait: null, waitAnswer: '', quietReported: false, bundleOpen: keepsOpen(p), pointStart: Date.now(), tokensStart: tokensOf(sub), bundled: true, resume: 0, limitUntil: null, limitCount: 0, resumedAt: null, followUp: false, quietStops: 0, quietStopping: false, quietFail: null, paused: null, restartSince: null, restartWaits: 0,
      compactsStart: h.agent.contextMeasurement(sub).compacts || 0 }); // peak and compactions per item, also when bundled
    h.agent.restartPeak(sub);
    run.slots.push(slot);
    h.agent.setSubPoint(sub, p.number);
    h.agent.setWorkplanLast(sub, p.last?.kind, p.text, sessionLimit(), p.force);
    try { reuseAccess(run, sub); } catch (e) { event('error', `Work plan ${run.name}: taking over the access failed: ${e.message}`); }
    // A system that the bundled item names and that is off in this subchat is turned on again.
    const off = h.agent.switchesOf(sub).mcpOff || [];
    const needed = mcpOffFor(run, p);
    if (off.some((n) => !needed.includes(n))) { try { h.agent.setSwitches(sub, { mcpOff: off.filter((n) => needed.includes(n)) }); } catch (e) { event('error', `Work plan ${run.name}: turning MCP on failed: ${e.message}`); } }
    slot.pendingText = bundledTask(run, p, sub);
    keepRun(run);
    report(run.parent, tt('▸ item {n} started in the same sub-chat as item {v} (bundled, context {k}k): {t}', { n: p.number, v: previousNumber, k: Math.round(ctx / 1000), t: titleOf(p) }), { sub });
    h.agent.emit('workplan-item', { conversation: run.parent, sub, point: p.number });
    sendState(run.parent);
    sendAssignment(run, slot);
  }
  // The assignment of a bundled item, a moment later: the previous turn of the sub-chat must have finished completely.
  // slot.pendingText holds it until it is out: an item that is paused first (or a restart) still gets it, see pause.js and recover.js.
  function sendAssignment(run, slot) {
    const { sub, current } = slot;
    slot.sendAt = Date.now();
    setTimeout(() => {
      slot.sendAt = null;
      if (runs.get(run.parent) !== run || !run.slots.includes(slot) || slot.current !== current || slot.paused || !slot.pendingText) return;
      reportFolder(run.name);
      try { h.agent.send(sub, slot.pendingText); slot.pendingText = null; keepRun(run); } catch (e) { closePoint(run, slot, 'failed', '', tt('could not start: {e}', { e: e.message })); }
    }, h.sendDelayMs);
  }

  return { mayBundle, newPoint, bundle, sendAssignment };
}
