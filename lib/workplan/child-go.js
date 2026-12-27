// The main chat answers the permission questions of its work plan sub-chats (#12): list what waits (full description) and give
// or refuse the go from the main chat. It is the SAME decision path as the dialog in the sub-chat itself (agent.decision in
// lib/agent/approvals.js: same resolve, same system line in the sub-chat, same status change), only entered through the main
// chat. Rules of this layer:
// - only a one-time answer: no rule, no level change (a standing rule is made in the sub-chat or by an admin);
// - the answer carries `expect`, the digest of the exact action that was shown; if the action behind the id differs, nothing happens;
// - owner/admin check (mayControl) on the main chat, and the permission must belong to a running sub-chat of that main chat;
// - every answer is logged per sub-chat (wp_supervisor_log: who/when/from which chat) and in the events;
// - two answers at once (main chat and sub-chat): decision() answers once; the second gets 409.
import crypto from 'node:crypto';
import { event } from '../db.js';
import { mask, maskedParts } from '../mask.js';
import { hasHiddenCharacters, visibleText } from '../shown-text.js';
import { tk as tt } from '../text.js';
import { permissions } from '../agent/state.js';
import { ASK_TOOL, questionsOf } from '../agent/ask-user.js';
import { isOpen } from '../agent/rules.js';
import { logAction, mayControl, openRefusal } from './supervise-sub.js';
import { oneLine } from './texts.js';

const CAPTION_MAX = 300;
const INPUT_MAX = 8000;
const PLAN_MAX = 20000;
const REASON_MAX = 500;
export const ANSWERS = ['allow', 'deny'];

// Identity of the exact action behind a permission id: what the user sees is what is answered.
export function digestOf(id, request) {
  return crypto.createHash('sha256').update(JSON.stringify([id, request.tool, request.machine, request.input ?? null])).digest('hex').slice(0, 16);
}
const who = (a) => String(a?.name || a?.user || '?');
const captionOf = (r, max) => oneLine(visibleText(mask(String(r.caption || r.tool))), max);

// What the waiting list shows of an action, by the rule of the bell (#313): whole = every character of it is on screen.
// Cut off or with hidden characters it is not, and then it cannot be allowed from the main chat. A masked secret value
// is left out on purpose and does not count, as long as it is one plain word: behind *** may stand no blank and no sign
// with a meaning for the shell, or a second command could hide there (TOKEN="a1b2c3 $(...)").
// `formerly` (the old content behind a Write) is not on the card, so it does not count.
const ONE_WORD = /^(\\*["']?)[^\s;&|<>(){}$`\\"']*\1$/;
const complete = (raw, masked, max) => masked.length <= max && !hasHiddenCharacters(raw) && (masked === raw || maskedParts(raw).every((p) => ONE_WORD.test(p)));
const firstVisible = (text, max) => visibleText(text.slice(0, max));
function shownOf(r) {
  // A plan is shown as the plan; its text is not repeated inside the input below it.
  const { plan: inInput, ...rest } = r.plan && r.tool === 'ExitPlanMode' ? r.input ?? {} : { plan: undefined };
  const value = r.plan && r.tool === 'ExitPlanMode' ? (Object.keys(rest).length ? rest : null) : r.input ?? {};
  let raw = '';
  if (value !== null) { try { raw = JSON.stringify(value, null, 1); } catch { raw = String(value); } }
  const input = mask(raw);
  const rawPlan = r.plan ? String(r.plan) : '', plan = mask(rawPlan);
  return {
    input: firstVisible(input, INPUT_MAX), plan: r.plan ? firstVisible(plan, PLAN_MAX) : undefined,
    formerly: r.formerly ? firstVisible(mask(String(r.formerly)), INPUT_MAX) : undefined,
    whole: complete(raw, input, INPUT_MAX) && complete(rawPlan, plan, PLAN_MAX),
  };
}

export function createChildGo(h) {
  // Open permissions of the running sub-chats of one run, compact (for the state in the main chat).
  function summary(run) {
    const out = [];
    for (const slot of run.slots.filter((s) => s.sub)) {
      for (const [id, t] of permissions) {
        if (t.conversation !== slot.sub) continue;
        const r = t.request;
        out.push({ id, sub: slot.sub, point: slot.current, tool: r.tool, machine: r.machine, caption: captionOf(r, CAPTION_MAX), captionV: r.captionV, digest: digestOf(id, r), since: r.time || 0 });
      }
    }
    return out.sort((a, b) => a.since - b.since);
  }
  // → { code, ok, waiting: [...] } with the full description of each open question.
  function waiting(actor, parent) {
    if (!mayControl(actor, parent)) return { code: 403, ok: false, message: 'Not allowed: this is not your work plan.' };
    const run = h.runs.get(parent);
    if (!run) return { code: 200, ok: true, waiting: [], unattended: false };
    const list = summary(run).map((w) => {
      const r = permissions.get(w.id).request;
      return { ...w, ...shownOf(r), questions: r.tool === ASK_TOOL ? questionsOf(r.input) : undefined, uncertain: !!r.uncertain };
    });
    return { code: 200, ok: true, waiting: list, unattended: !!run.unattended };
  }

  // The checks before anything is answered: → null (go ahead) or a refusal { code, message }.
  function refusal(permission, id, body, what) {
    if (!permission) return { code: 409, message: 'This question no longer exists (already answered or withdrawn).' };
    if (!body.expect || body.expect !== digestOf(id, permission.request)) return { code: 409, message: 'The action changed since you saw it; look at it again before answering.', what };
    if (body.action === 'allow' && permission.request.tool === ASK_TOOL && !body.answers) return { code: 400, message: 'A question needs its answers (or skip it).', what };
    // Also for an old page or another client: what the list could not show is allowed in the sub-chat only.
    if (body.action === 'allow' && permission.request.tool !== ASK_TOOL && !shownOf(permission.request).whole) return { code: 409, message: 'Not shown in full here: open the chat to allow this.', what };
    return null;
  }

  // In a sub-chat that acts without asking a user only gives a plain "no": a reason is text for Claude (#669).
  function problem(actor, { parent, sub, id, permission, body, what }) {
    const message = body.action === 'deny' && !body.reason ? '' : openRefusal(actor, parent, isOpen(sub));
    return message ? { code: 403, message, what } : refusal(permission, id, body, what);
  }

  // body = { id, action: 'allow'|'deny', expect, reason?, answers? } → { code, ok, message }
  function answer(actor, parent, sub, body = {}) {
    if (!mayControl(actor, parent)) return { code: 403, ok: false, message: 'Not allowed: this is not your work plan.' };
    const by = who(actor), id = String(body.id || ''), action = String(body.action || '');
    const fail = (code, message, what = '') => { logAction(parent, sub, `answer-${action || '?'}`, `user:${by}`, `${what} ${message}`.trim(), `refused: ${message}`); return { code, ok: false, message }; };
    if (!ANSWERS.includes(action)) return { code: 400, ok: false, message: `Unknown answer "${action}" (use ${ANSWERS.join(', ')}).` };
    const run = h.runs.get(parent);
    const slot = run?.slots.find((s) => s.sub === sub);
    if (!run || !slot) return { code: 404, ok: false, message: 'This sub-chat is not a running item of your work plan.' };
    const t = permissions.get(id);
    const owned = t?.conversation === sub ? t : null;
    const what = owned ? `item ${slot.current}: ${captionOf(owned.request, 120)}` : '';
    const no = problem(actor, { parent, sub, id, permission: owned, body: { ...body, action }, what });
    if (no) return fail(no.code, no.message, no.what);
    const done = commit({ run, slot, parent, sub, id, by, what, request: owned.request, allowed: action === 'allow', body });
    return done.error ? fail(done.error.code, done.error.message, what) : { code: 200, ok: true, message: `${action === 'allow' ? 'Allowed' : 'Denied'}: ${what}` };
  }
  // The decision itself through the path of the dialog, then log, event and the line in the main chat. → { error? }.
  function commit({ run, slot, parent, sub, id, by, what, request, allowed, body }) {
    const reason = !allowed && typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim().slice(0, REASON_MAX) : null;
    let ok;
    try { ok = h.agent.decision(id, allowed, null, `${by} (from main chat ${parent})`, { reason, answers: allowed ? body.answers : null }); } catch (e) { return { error: { code: 400, message: e.message } }; }
    if (!ok) return { error: { code: 409, message: 'This question no longer exists (already answered in the sub-chat).' } };
    logAction(parent, sub, `answer-${allowed ? 'allow' : 'deny'}`, `user:${by}`, what, 'done');
    event('workplan', `Work plan ${run.name}: ${by} ${allowed ? 'allowed' : 'denied'} from the main chat ${parent} for sub-chat ${sub}: ${what}`, { user: by, parent, sub, tool: request.tool, allow: allowed });
    h.report(parent, tt(allowed ? '✓ go given from this chat for item {n} ({u}): {c}' : '✗ no go given from this chat for item {n} ({u}): {c}', { n: slot.current, u: by, c: captionOf(request, 160) }), { sub, workplanPoint: slot.current });
    h.sendState(parent);
    return {};
  }
  // Text and once-per-question key for the "⏸ item N is waiting" line in the main chat: what exactly waits, and that it can be answered there.
  function waitLine(run, slot) {
    const first = summary(run).filter((w) => w.sub === slot.sub).at(-1);
    if (!first) return ['the sub-chat asks permission for an action.', ''];
    return [tt('the sub-chat asks permission: [{m}] {c}. Give or refuse the go here (waiting list above the input) or in the sub-chat.', { m: first.machine, c: first.captionV || first.caption }), `:${first.id}`];
  }
  // A question appears or disappears in a running sub-chat: the state of the main chat (with the go list) is sent again.
  function follow(agent, runOf, sendState) {
    agent.subscribe((e) => {
      if (e.kind !== 'permission' && e.kind !== 'permission-gone') return;
      const run = runOf(e.data?.conversation);
      if (run) sendState(run.parent);
    });
  }
  return { summary, waiting, answer, waitLine, follow };
}
