// Permission dialog and the decision per action: level, rules, rollback points and the question in the browser.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { config } from '../config.js';
import { db, event } from '../db.js';
import { logger } from '../log.js';
import { targetMachine, targetName, caption, captionV, onlyRead, isUncertain, shellCommand, OWN_STATE } from '../target.js';
import { fill, tk as tt, tl } from '../text.js';
import * as permission from '../permission.js';
import { TOOL, PLAYGROUND_TOOL, full as fullTool } from '../local-tools.js';
import * as fork from '../fork.js';
import * as fallback from '../fallback.js';
import { check as localPathCheck } from '../local-paths.js';
import { WORKDIR, CLAUDE_PLANS_DIR } from '../paths.js';
import { emit } from './events.js';
import { conversationExists, editContext, keepV, previousContent, titleOf } from './messages.js';
import { isLocal } from './models.js';
import { notify, notifyHA } from './notify.js';
import { LEVELS, LEVELTEXT, RULEKINDS, accessOf, adjustable, fixedRuleFits, fixedRules, levelOf, normalRules, ruleFits, ruleText, rulesOf, sameRules, setFixedRules, setRules, share, storeLevel, FREE_OFF, freeAllowed } from './rules.js';
import { onTamper } from './rule-seal.js';
import { accessListeners, call, drainQueue, permissions, setStatus, state } from './state.js';
import { saveSwitches, switchesOf } from './switches.js';
import { ASK_TOOL, answerLine, askAllowed, questionsOf, withAnswers } from './ask-user.js';
import { toolStatus } from '../workplan/status.js';
import { addPrefixRule, allowedByPrefix, clearPrefixRules, proposePrefix } from './approvals-prefix.js';
import { toolSubReport, toolSubControl, toolPlanEdit } from '../workplan/supervise-sub.js';
import { browserRefusal } from '../browser-tool.js';
import { chatInfo } from '../chat-info.js';
import * as binding from './tool-binding.js';
import { allowSkill, clearSkills, largeSkill, notLoaded, skillAllowed, skillCaption, withoutQuestion } from './skill-gate.js';
import { answerable, shownLine } from './push-answer.js';
import { mask } from '../file.js';
import { EDIT_TOOLS } from '../../public/js/shared-values.js';

const log = logger('approvals');
const WRITE_TOOLS = new Set(EDIT_TOOLS);
// Internal tools that touch nothing. Task* = the task list of newer Claude Code versions (successor of TodoWrite).
const FREE_TOOLS = new Set(['mcp__steward__workplan_status', 'mcp__steward__workplan_subreport', 'mcp__steward__schedule_task', 'mcp__steward__chat_info', 'mcp__steward__offer_file', 'TodoWrite', 'ToolSearch', 'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet']);
const ACCESS_CHOICE = { step: 'ask per step', all: 'everything the plan needs', tuned: 'tuned' };
const START_LEVELS = new Set(['ask', 'read', 'all']); // of a work plan: in plan mode its items could do nothing
const PLAN_MAX_CHARS = 100_000;
const SHORT_COMMAND_CHARS = 400;
const AUDIT_COMMAND_CHARS = 2000;

const allow = (input) => ({ behavior: 'allow', updatedInput: input });
const deny = (message) => ({ behavior: 'deny', message });
/** @type {symbol} */
const ASK = Symbol('ask the user');

// ---------- levels and rules ----------

/**
 * A change of the access of a chat, for the running items of its work plan (lib/workplan/level.js).
 * cause: 'user' = chosen for this chat; 'grant' = Everything free as the answer to a question; 'plan' = the approval of a
 * plan ended plan mode; 'held' = lowered automatically for a message that was held back (lib/send-guard.js).
 * level = the level that was set (missing: only rules changed); cleared = all rules cleared; previous = the access before.
 * @typedef {{ cause: 'user' | 'grant' | 'plan' | 'held', previous: { level: string, rules: Record<string, string> }, level?: string, cleared?: boolean, by?: string | null }} AccessChange
 */
/** @param {string} id @param {AccessChange} change */
const accessChanged = (id, change) => call(accessListeners, id, change);
const byWhom = (by) => (by ? ` by ${by}` : '');

export function checkRulesInput(id, rules) {
  if (!conversationExists(id)) throw new Error('Unknown chat.');
  if (!rules || typeof rules !== 'object' || Array.isArray(rules)) throw new Error('Rules must be an object { machine: ask|read|free }.');
  for (const [m, s] of Object.entries(rules)) {
    if (!['ask', ...RULEKINDS].includes(s)) throw new Error(`Unknown rule '${s}' for ${m}.`);
    if (!adjustable(m) || m.includes(' + ')) throw new Error(`Not a valid machine: ${m}`);
  }
}

// The system line for the access choice of a work plan: the level, and what is free, read-only or asked per step.
function accessLine(choice, rules, fresh, level) {
  if (level === 'all') return tt('🔐 Access for this work plan: {l}, on every machine; the sub-chats take this over.', { l: tt(LEVELTEXT.all) });
  const machinesWith = (kind) => Object.entries(rules).filter(([m]) => (kind === 'ask' ? !fresh[m] : fresh[m] === kind)).map(([m]) => m);
  const [free, read, ask] = [machinesWith('free'), machinesWith('read'), machinesWith('ask')];
  const pieces = [free.length ? tt('free: {m}', { m: free.join(', ') }) : '', read.length ? tt('read-only: {m}', { m: read.join(', ') }) : '', ask.length ? tt('ask per step: {m}', { m: ask.join(', ') }) : ''].filter(Boolean);
  return tt('🔐 Access for this work plan ({c}): level {l} · {p}. Other machines simply ask per step; the sub-chats take this over.', { c: tt(choice), l: tt(LEVELTEXT[level]), p: pieces.length ? tl(pieces, ' · ') : tt('no machines in the estimate') });
}

// The answer of the access popup → the text of its choice; throws before anything has changed.
export function checkPlanChoice({ choice, level }) {
  if (!Object.hasOwn(ACCESS_CHOICE, choice)) throw new Error(`Unknown access choice '${choice}'.`);
  if (level !== undefined && !START_LEVELS.has(level)) throw new Error('A work plan starts on Strict, Reading free or Everything free.');
  if (level === 'all' && !freeAllowed()) throw new Error(FREE_OFF);
  return ACCESS_CHOICE[choice];
}

// Set all rules of a chat at once (popup at "Start work plan"): { machine: 'ask'|'read'|'free' }; 'ask' or a missing
// machine = no rule. Open questions that are now free are allowed at once.
// workplan = { choice: 'step'|'all'|'tuned', level } from the access popup: the level first (#309; the one the chat
// already has changes nothing, so Strict then leaves the rules), the rules of the plan come on top of the rules the chat
// already has (other machines stay as they were) and the system line says what was allowed beforehand.
export function setAllRules(id, rules, workplan = null, by = null) {
  checkRulesInput(id, rules);
  const previous = accessOf(id);
  const choice = workplan && checkPlanChoice(workplan);
  if (workplan?.level && workplan.level !== previous.level) setLevel(id, workplan.level, { by });
  const fresh = choice ? normalRules({ ...rulesOf(id), ...rules }) : normalRules(rules);
  setRules(id, fresh);
  const text = Object.entries(fresh).map(([m, s]) => `${m} ${s === 'free' ? 'free' : 'read-only'}`).join(', ');
  if (choice) keepV(id, 'system', accessLine(choice, rules, fresh, levelOf(id)), { rules: fresh, access: workplan.choice });
  else keepV(id, 'system', text ? tt('Per-machine rules set: {r}', { r: text }) : tt('Per-machine rules cleared: ask for everything again (except what the level allows).'), { rules: fresh });
  event('permission', `Chat ${id}: rules set (${text || 'none'})${byWhom(by)}`);
  releasePendingPermissions(id, by);
  accessChanged(id, { cause: 'user', previous, by });
  return fresh;
}

// cause: see AccessChange. The listener also hears a level that did not change: choosing it again applies it to the items.
/** @param {string} id @param {string} level @param {{ cause?: AccessChange['cause'], by?: string | null }} [options] */
export function setLevel(id, level, { cause = 'user', by = null } = {}) {
  if (!LEVELS.includes(level)) throw new Error('Unknown level.');
  if (level === 'all' && !freeAllowed()) throw new Error(FREE_OFF);
  const previous = accessOf(id);
  writeLevel(id, level, by);
  accessChanged(id, { cause, previous, level, by });
}

function writeLevel(id, level, by) {
  storeLevel(id, level);
  const clear = level === 'ask' && Object.keys(rulesOf(id)).length;
  if (clear) setRules(id, []);
  if (level === 'ask') { clearPrefixRules(id); clearSkills(id); }
  keepV(id, 'system', tt(clear ? 'Permission level: {n} (per-machine rules cleared)' : 'Permission level: {n}', { n: tt(LEVELTEXT[level]) }));
  event('permission', `Chat ${id}: level ${level}${byWhom(by)}`);
  emit('level', { conversation: id, level });
  if (level === 'all') releasePendingPermissions(id, by);
}

export function clearRules(id, by = null) {
  const previous = accessOf(id);
  setRules(id, {});
  clearPrefixRules(id);
  clearSkills(id);
  keepV(id, 'system', tt('Per-machine rules cleared: ask for everything again (except what the level allows).'));
  event('permission', `Chat ${id}: rules cleared${byWhom(by)}`);
  accessChanged(id, { cause: 'user', previous, cleared: true, by });
}

// Brings a chat down for a message that was held back (lib/send-guard.js); no choice of the user, so the items of its
// work plan keep what they have.
export function lowerAccess(id, level, rules) {
  const previous = accessOf(id);
  if (level !== previous.level) writeLevel(id, level, null); // 'ask' also clears the rules
  if (!sameRules(rules, rulesOf(id))) setRules(id, rules);
  accessChanged(id, { cause: 'held', previous });
}

// Why an open question no longer needs an answer in its chat, or null. A plan and a question of Claude always wait for a
// person, whatever the level; in plan mode a rule frees nothing, the same as for a new action (decide()). The question about
// a large skill is about its size: only the user's own choice for that skill answers it.
function freedBy({ conversation, request: { tool, machine, input, skill } }) {
  if (tool === 'ExitPlanMode' || tool === ASK_TOOL) return null;
  if (skill) return skillAllowed(conversation, skill.name) ? 'skill always allowed in this chat' : null;
  const level = levelOf(conversation);
  if (level === 'plan') return null;
  if (level === 'all') return 'everything free';
  if (ruleFits(conversation, machine, tool, input)) return fixedRuleFits(conversation, machine) ? 'permanent rule' : 'rule';
  return allowedByPrefix(conversation, tool, input, machine) ? 'prefix rule' : null;
}

// Allow at once the open questions in this chat (or, without id, in all chats) that are now free through a new level or
// rule. One question that cannot be released stays open and never keeps the others waiting.
function releasePendingPermissions(id = null, by = null) {
  for (const [taskId, t] of [...permissions]) {
    if (id && t.conversation !== id) continue;
    const released = freedBy(t);
    if (!released) continue;
    try { decision(taskId, true, null, by, { released }); } catch (err) { log.warn('releasing an open question failed', { conversation: t.conversation, err }); }
  }
}

// #302: another process rewrote the level or rules in the database (lib/agent/rule-seal.js already undid it).
onTamper(({ conversation, text, notify: outside }) => {
  if (conversation) keepV(conversation, 'system', tt('⚠ The permission level or rules of this chat were changed outside Steward. They no longer apply: from now on every action is asked.'));
  if (outside) notifyHA('Steward', text);
});

// ---------- the user's answer to a question ----------

const noPendingQuestionsIn = (conversation) => ![...permissions.values()].some((x) => x.conversation === conversation);

function resolveRequest(t, allowed, reason = null) {
  if (allowed) return t.resolve(allow(t.request.input));
  const { skill } = t.request;
  const base = skill ? notLoaded(skill, 'The user chose not to load this skill.') : t.request.tool === 'ExitPlanMode'
    ? 'The user does not approve the plan yet and wants to adjust it. Stay in plan mode, change nothing and wait for their remarks.'
    : 'The user denied this action.';
  // The reason (#145, capped by the route) tells Claude what to do instead, so it does not just retry or give up.
  t.resolve(deny(reason ? `${base} Their reason: ${reason}` : base));
}

// Audit: who decided (the web user) about which action, in the event history. A command is kept as it runs, not only the
// description Claude gave it (#313), with secrets masked; the full input of the other tools is in the chat.
function auditDecision(t, allowed, rule, by, released = null) {
  const { tool, machine, input, caption: named } = t.request;
  const verdict = released ? `open question released (${released})` : `${allowed ? 'allowed' : 'denied'}${rule ? ` (rule ${rule})` : ''}`;
  const ran = shellCommand(tool, input) ?? (tool === 'Monitor' ? JSON.stringify({ ws: input.ws, command: input.command }) : null);
  const command = ran === null ? {} : { command: mask(ran).slice(0, AUDIT_COMMAND_CHARS) };
  event('permission', `Chat ${t.conversation}: ${by ? `${by} ` : ''}${verdict}: ${mask(String(named || tool)).slice(0, 200)}`, { user: by, conversation: t.conversation, tool, machine, allow: allowed, rule, ...(released ? { released } : {}), ...command });
}

// A question that a new level or rule freed: the line says so, it is no answer of a person to this question.
function describeRelease(t, released, by) {
  const { tool, machine, caption: named, captionV: v } = t.request;
  keepV(t.conversation, 'system', tt('Open question allowed without asking ({r}): {o}', { r: tt(released), o: v || named }), { permission: true, tool, machine, automatic: 'released' });
  auditDecision(t, true, null, by, released);
}

function describeDecision(t, allowed, rule, by, reason = null) {
  const isPlan = t.request.tool === 'ExitPlanMode';
  const o = t.request.captionV || t.request.caption;
  // With a reason the chat shows it too, so the history says why Claude changed course.
  const line = isPlan
    ? tt(allowed ? 'Plan approved: Claude is carrying it out.' : 'Plan not approved: adjust it via the chat.')
    : reason ? tt('Denied: {o} (reason: {r})', { o, r: reason }) : tt(allowed ? 'Allowed: {o}' : 'Denied: {o}', { o });
  keepV(t.conversation, 'system', line, { permission: allowed, tool: t.request.tool, machine: t.request.machine, ...(by ? { user: by } : {}) });
  if (by) auditDecision(t, allowed, rule, by);
}

// Which rules fit which question: a plan is carried out (then Strict or Everything free), any other action takes a
// standing rule or a rollback point first. Without this check an answer could combine them (API only).
const PLAN_ANSWERS = new Set([null, 'run', 'run-all']);
const ACTION_ANSWERS = new Set([null, 'machine', 'fixed', 'all', 'prefix', 'fallback']);
const SKILL_ANSWERS = new Set([null, 'skill']);
function checkRuleFits({ tool, machine, skill }, rule) {
  if (!(skill ? SKILL_ANSWERS : tool === 'ExitPlanMode' ? PLAN_ANSWERS : ACTION_ANSWERS).has(rule)) throw new Error('This rule does not fit this question.');
  if ((rule === 'all' || rule === 'run-all') && !freeAllowed()) throw new Error(FREE_OFF);
  if ((rule === 'machine' || rule === 'fixed') && !adjustable(machine)) throw new Error('No rule can be made for a target outside the machine list.');
}

// What an allowed action may change besides itself: a rule for the machine, a permanent rule, or a new level.
function applyRule(t, rule, by = null) {
  const { conversation, request } = t;
  if (rule === 'machine') {
    const previous = accessOf(conversation);
    const fresh = { ...rulesOf(conversation), ...Object.fromEntries(share(request.machine).map((m) => [m, 'free'])) };
    setRules(conversation, fresh);
    keepV(conversation, 'system', tt('Rule: in this chat, everything on {m} from now on without asking', { m: request.machine }), { rules: fresh });
    event('permission', `Chat ${conversation}: rule everything on ${request.machine}`);
    releasePendingPermissions(conversation, by);
    accessChanged(conversation, { cause: 'user', previous, by });
  } else if (rule === 'fixed') {
    setFixedRules([...new Set([...fixedRules(), ...share(request.machine)])]);
    keepV(conversation, 'system', tt('Permanent rule: in ALL chats, everything on {m} from now on without asking (remove it on the settings page)', { m: request.machine }));
    event('permission', `Fixed rule: everything on ${request.machine} (all chats)`);
    releasePendingPermissions(null, by);
  } else if (rule === 'prefix') releasePendingPermissions(conversation, by);
  else if (rule === 'skill') {
    allowSkill(conversation, request.skill.name);
    releasePendingPermissions(conversation, by);
  }
  else if (rule === 'all') setLevel(conversation, 'all', { cause: 'grant', by });
  else if (rule === 'run-all') setLevel(conversation, 'all', { by });
  else if (request.tool === 'ExitPlanMode') setLevel(conversation, 'ask', { cause: 'plan', by });
}

// rule: null (this time only), 'machine' (from now on everything on this machine in this chat), 'fixed' (in all chats),
// 'all' (chat on Everything free), 'prefix' (from now on Bash commands starting with options.prefix on this machine,
// only while they read; lib/agent/approvals-prefix.js), 'skill' (from now on this large skill in this chat) or 'fallback' (first a rollback point). For a plan (ExitPlanMode): 'run' (then
// Strict) or 'run-all' (then Everything free); refusing = revise the plan.
// options: { reason } = deny message for Claude (#145), { prefix } = the prefix for rule 'prefix' (#83),
// { answers } = the answers to an AskUserQuestion card (#89), { released } = freed by a new level or rule (freedBy), not
// answered itself.
export function decision(taskId, allowed, rule = null, by = null, options = {}) {
  const { reason = null, answers = null, released = null } = options || {};
  const t = permissions.get(taskId);
  if (!t) return false;
  if (t.request.tool === ASK_TOOL) return answerQuestion(taskId, t, allowed, rule, by, answers); // a question gets answers, never a rule
  if (answers) throw new Error('Only a question takes answers.');
  if (allowed) checkRuleFits(t.request, rule); // a denial needs no rule and must always be possible
  // Stored before the answer: an invalid prefix throws and the question stays open for another choice.
  if (allowed && rule === 'prefix') addPrefixRule(t.conversation, t.request, options.prefix, by);
  if (allowed && rule === 'fallback') return withFallback(taskId, t, by);
  permissions.delete(taskId);
  resolveRequest(t, allowed, allowed ? null : reason);
  if (released) describeRelease(t, released, by); else describeDecision(t, allowed, rule, by, allowed ? null : reason);
  emit('permission-gone', { conversation: t.conversation, id: taskId });
  if (state(t.conversation).status === 'waiting' && noPendingQuestionsIn(t.conversation)) resumed(t.conversation, tt(allowed ? 'running action' : 'continuing after denial'));
  if (allowed) applyRule(t, rule, by);
  return true;
}

// The user's answer to a question of Claude (AskUserQuestion). Invalid answers throw before anything changes: the card stays.
function answerQuestion(taskId, t, allowed, rule, by, answers) {
  if (rule) throw new Error('A question takes no rule.');
  const verdict = allowed ? allow(withAnswers(t.request.input, answers)) : deny('The user chose not to answer this question. Carry on without it or ask in plain text.');
  permissions.delete(taskId);
  t.resolve(verdict);
  const line = allowed ? tt('Answered: {a}', { a: answerLine(verdict.updatedInput.answers) }) : tt('Question skipped');
  keepV(t.conversation, 'system', line, { permission: allowed, tool: ASK_TOOL, question: true, ...(by ? { user: by } : {}) });
  if (by) event('permission', `Chat ${t.conversation}: ${by} ${allowed ? 'answered' : 'skipped'} a question of Claude`, { user: by, conversation: t.conversation, tool: ASK_TOOL });
  emit('permission-gone', { conversation: t.conversation, id: taskId });
  if (state(t.conversation).status === 'waiting' && noPendingQuestionsIn(t.conversation)) resumed(t.conversation, tt(allowed ? 'running action' : 'continuing after denial'));
  return true;
}

// Unattended work plan: nobody can answer, so every open question of this chat is refused with a fixed text and the
// turn carries on (another route, or an end with FAILED). → number of refused questions.
export function denyPending(id, message) {
  let n = 0;
  for (const [taskId, t] of [...permissions]) {
    if (t.conversation !== id) continue;
    permissions.delete(taskId);
    t.resolve(deny(message));
    keepV(id, 'system', tt('Denied automatically (unattended work plan): {o}', { o: t.request.captionV || t.request.caption }), { permission: false, tool: t.request.tool, machine: t.request.machine, automatic: 'onbewaakt' });
    emit('permission-gone', { conversation: id, id: taskId });
    n++;
  }
  if (n && state(id).status === 'waiting' && noPendingQuestionsIn(id)) resumed(id, tt('continuing after automatic denial'));
  return n;
}

// A question of a turn that the CLI started itself: no turn of Steward runs, and the chat's own process is not on one.
function askedOutsideTurn(id) {
  const s = state(id);
  return !s.turn && !s.loose && !!s.proc && !s.proc.busy;
}
function idleAgain(id) {
  setStatus(id, 'done');
  drainQueue(id);
}

// The last open question is answered. In a turn the chat is working again; a turn that the CLI started itself would never
// end 'busy', so there the chat is done and what was queued meanwhile runs.
function resumed(id, activity) {
  if (askedOutsideTurn(id)) idleAgain(id); else setStatus(id, 'busy', activity);
}

// ---------- allow + rollback point first ----------

// First the rollback point (lib/fallback.js), only then the action; if that fails the action is refused with the reason.
// Every rollback point gets a line "↩ Rollback point: …" in the chat and a change log entry.
function fallbackLine(d) {
  if (d.kind === 'guest') return tt('↩ Rollback point: snapshot {n} of {g} (restore: {c})', { n: d.name, g: d.guest, c: d.back });
  if (d.fresh) return tt('↩ Rollback point: {p} is new (restore: {c})', { p: d.fresh, c: d.back });
  return tt('↩ Rollback point: copy of {p} on {m} → {k} (restore: {c})', { p: (d.paths || []).join(', '), m: d.machine, k: d.copy, c: d.back }) + (d.note ? ` — ${d.note}` : '');
}

async function makeRollbackPoint(t, by) {
  let r;
  try { r = await fallback.make(t.fallback, { caption: mask(String(t.request.caption ?? '')), by }); } catch (err) { r = { ok: false, share: [], reason: err.message }; }
  const { conversation, request } = t;
  const o = request.captionV || request.caption;
  const details = { tool: request.tool, machine: request.machine };
  for (const d of r.share.filter((x) => x.ok)) keepV(conversation, 'system', fallbackLine(d), { fallback: { kind: d.kind, machine: d.machine, back: d.back } });
  event('permission', `Chat ${conversation}: fallback copy ${r.ok ? 'made' : `failed (${r.reason})`} for ${request.machine}${by ? ` (allowed by ${by})` : ''}`, by ? { user: by, conversation, machine: request.machine } : null);
  if (r.ok) {
    keepV(conversation, 'system', tt('Allowed after rollback point: {o}', { o }), { permission: true, ...details, ...(by ? { user: by } : {}) });
    t.resolve(allow(request.input));
  } else {
    keepV(conversation, 'system', tt('↩ No rollback point ({r}): action not run: {o}', { r: r.reason, o }), { permission: false, ...details });
    t.resolve(deny(`Steward could not make the fallback copy (${r.reason}); the action was NOT carried out. Ask the user how to proceed and do not try it another way.`));
  }
  if (noPendingQuestionsIn(conversation)) resumed(conversation, tt(r.ok ? 'running action' : 'continuing after denial'));
}

function withFallback(taskId, t, by) {
  if (!t.fallback) throw new Error('Steward cannot make a fallback copy for this action.');
  permissions.delete(taskId);
  emit('permission-gone', { conversation: t.conversation, id: taskId });
  setStatus(t.conversation, 'busy', tt('making rollback point'));
  makeRollbackPoint(t, by).catch((err) => log.error('rollback point flow failed', { conversation: t.conversation, err }));
  return true;
}

// ---------- the question in the browser ----------

// The running work plan for which "everything free" is given in this chat ({ name, point? }), or null: the main chat of a
// plan and its items (#308). Set by lib/workplan.js, so the dialog can say so before the user decides.
let planOfGrant = (_id) => null;
export const registerPlanOfGrant = (fn) => { planOfGrant = fn; };

// The request the dialog shows. A plan (ExitPlanMode) carries its text, from the input or from the plan file of this turn.
// skill = { name, tokens } of a large skill (lib/agent/skill-gate.js): then the question is about its size.
function buildRequest(id, tool, input, toolUseId, skill) {
  const machine = targetMachine(tool, input);
  const request = { id: crypto.randomUUID(), conversation: id, tool, input, machine, uncertain: isUncertain(machine), caption: caption(tool, input, machine), captionV: captionV(tool, input, machine), formerly: previousContent(tool, input), context: editContext(tool, input), time: Date.now() };
  let origin = null;
  try { origin = toolUseId ? fork.ofAction(id, toolUseId) : null; } catch { /* no fork: the question is simply not labelled */ }
  if (origin) request.fork = origin;
  const prefix = proposePrefix(id, tool, input, machine);
  if (prefix) request.prefix = prefix;
  const plan = planOfGrant(id);
  if (plan) request.workplan = plan;
  if (tool === ASK_TOOL) request.questions = questionsOf(input);
  if (skill) {
    request.skill = { name: skill.name, tokens: skill.tokens };
    request.captionV = skillCaption(skill);
    request.caption = fill(request.captionV);
  }
  if (tool === 'ExitPlanMode') {
    let plan = typeof input?.plan === 'string' ? input.plan : '';
    const planFile = state(id).planFile;
    if (!plan && planFile) { try { plan = fs.readFileSync(planFile, 'utf8'); } catch { /* the plan file is gone */ } }
    request.plan = plan.slice(0, PLAN_MAX_CHARS);
  }
  return request;
}

// Can a rollback point be made first? Then the dialog gets the button "Allow + rollback first".
function rollbackOption(tool, input, machine) {
  try { return fallback.can(tool, input, machine); } catch { return null; }
}

// stillOpen: a push held while someone looks at this chat (#85) is dropped once the question is answered.
// answer (#84): the question id when the notification may carry Deny / Allow once (lib/agent/push-answer.js).
function notifyQuestion(id, tool, request, answer = null) {
  const stillOpen = () => permissions.has(request.id);
  if (tool === ASK_TOOL) notify('permission', { title: `Question from Claude: ${titleOf(id)}`, text: request.questions?.[0]?.question || request.caption, conversation: id, urgent: true, stillOpen });
  else if (tool === 'ExitPlanMode') notify('plan', { title: `Plan ready: ${titleOf(id)}`, text: 'Claude is waiting for your approval.', conversation: id, urgent: true, stillOpen });
  else notify('permission', { title: `Permission needed: ${titleOf(id)}`, text: (answer && shownLine(request)) || mask(`[${targetName(request.machine)}] ${request.caption}`), conversation: id, urgent: true, stillOpen, machine: targetName(request.machine), answer });
}

// The dialog in the browser; resolves with { behavior:'allow', updatedInput } or { behavior:'deny', message }.
function question(id, tool, input, signal, toolUseId = null, skill = null) {
  const request = buildRequest(id, tool, input, toolUseId, skill);
  const rollback = tool === ASK_TOOL ? null : rollbackOption(tool, input, request.machine);
  if (rollback) request.fallback = { text: fallback.buttonText(rollback) };
  const pushAnswer = answerable(id, request, { fallback: rollback, askOnce: Boolean(confirmGroup(tool)) });
  return new Promise((resolve) => {
    permissions.set(request.id, { conversation: id, resolve, request, fallback: rollback, pushAnswer });
    const giveUp = () => {
      if (!permissions.delete(request.id)) return;
      emit('permission-gone', { conversation: id, id: request.id });
      resolve(deny('Aborted.'));
      if (state(id).status === 'waiting' && noPendingQuestionsIn(id) && askedOutsideTurn(id)) idleAgain(id); // nothing else ends it
    };
    if (signal?.aborted) return giveUp();
    signal?.addEventListener('abort', giveUp, { once: true });
    emit('permission', request);
    setStatus(id, 'waiting', request.captionV);
    notifyQuestion(id, tool, request, pushAnswer ? request.id : null);
  });
}

// ---------- the decision per action ----------

// Local-model tools that can carry data out or change something: the first call of each group in a chat goes to the
// dialog, after an allow the group runs without asking (logged) for the rest of that chat. Web search and memory
// search stay free: they only read, and the search text is the model's own question.
const localChat = (id) => isLocal(db.prepare('SELECT model_choice FROM conversations WHERE id = ?').get(id)?.model_choice);
const CONFIRM_ONCE = {
  [fullTool(TOOL.fetch)]: 'web-fetch', [PLAYGROUND_TOOL]: 'playground',
  [fullTool(TOOL.remember)]: 'memory-write', [fullTool(TOOL.forget)]: 'memory-write', [fullTool(TOOL.link)]: 'memory-write',
};
/** @type {symbol} */
const ASK_ONCE = Symbol('ask once per chat');
const confirmGroup = (tool) => (Object.hasOwn(CONFIRM_ONCE, tool) ? CONFIRM_ONCE[tool] : null);
const confirmedIn = (id, group) => (switchesOf(id).localConfirmed || []).includes(group);
function rememberConfirmed(id, tool) {
  const group = confirmGroup(tool);
  if (!group) return;
  const sc = switchesOf(id);
  sc.localConfirmed = [...new Set([...(sc.localConfirmed || []), group])];
  saveSwitches(id, sc);
}

// The local model reads only within its allowlist (second lock next to the hook), also with Everything free; its web,
// playground and memory tools are logged as a system line, and the ones in CONFIRM_ONCE first ask once per chat. In plan
// mode (#757) memory stays as it is and every playground command is asked, whatever was confirmed before.
// → result, ASK, ASK_ONCE or null (no verdict).
function localDecision(id, tool, input, level) {
  let reason;
  try { reason = localPathCheck(tool, input, WORKDIR); } catch (e) { reason = `path check failed (${e.message})`; }
  if (reason) {
    keepV(id, 'system', tt('Denied (local model read rights): {o}', { o: captionV(tool, input) }), { automatic: 'local' });
    return deny(reason);
  }
  const group = confirmGroup(tool);
  if (level === 'plan' && group === 'memory-write') return deny('Plan mode: do not change anything yet. Include this in the plan.');
  if (level === 'plan' && group === 'playground') return ASK;
  if (group && !confirmedIn(id, group)) return ASK_ONCE;
  if (permission.WEB_TOOLS.has(tool)) {
    const what = tool === fullTool(TOOL.search) ? `${TOOL.search} "${String(input?.question ?? '').slice(0, 200)}"` : `${TOOL.fetch} ${String(input?.url ?? '').slice(0, 300)}`;
    keepV(id, 'system', tt('Allowed without asking (web, local model): {o}', { o: what }), { automatic: 'local-web' });
    return allow(input);
  }
  if (tool === PLAYGROUND_TOOL) {
    keepV(id, 'system', tt('Allowed without asking (playground {m}, local model): {o}', { m: config.playground.target_name || '-', o: String(input?.command ?? '').slice(0, SHORT_COMMAND_CHARS) }), { automatic: 'local-playground' });
    return allow(input);
  }
  if (permission.MEMORY_TOOLS.has(tool)) {
    keepV(id, 'system', tt('Allowed without asking (memory {m}, local model): {o}', { m: config.memory.target_name || '-', o: memoryToolSummary(tool, input) }), { automatic: 'local-memory' });
    return allow(input);
  }
  return null;
}

function memoryToolSummary(tool, input) {
  const short = (v, n) => String(v ?? '').replace(/\s+/g, ' ').slice(0, n);
  if (tool === fullTool(TOOL.searchMemory)) return `${TOOL.searchMemory} "${short(input?.question, 200)}"`;
  if (tool === fullTool(TOOL.remember)) return `${TOOL.remember} [${short(input?.subject, 60)}]${input?.fixed === true ? ' (fixed)' : ''}: ${short(input?.text, 300)}`;
  if (tool === fullTool(TOOL.forget)) return `${TOOL.forget} #${short(input?.id, 20)}`;
  return `${TOOL.link} ${short(input?.source, 60)} —${short(input?.relation, 40)}→ ${short(input?.to, 60)}`;
}

// The second lock behind onlyRead() (#747): an action on Steward's own state, such as reading the credentials of the service,
// is never free as "only reads".
const readsFreely = (tool, input) => onlyRead(tool, input) && !targetMachine(tool, input).split(' + ').includes(OWN_STATE);

// Plan mode: reading is free, writing never (except the plan file itself), everything else (e.g. an ssh command) still asks.
function planModeDecision(id, tool, input) {
  const filePath = String(input?.file_path || '');
  if (WRITE_TOOLS.has(tool) && filePath.startsWith(CLAUDE_PLANS_DIR) && !filePath.includes('..')) {
    state(id).planFile = filePath;
    keepV(id, 'system', tt('Allowed without asking (plan mode, plan file): {p}', { p: filePath }), { automatic: 'plan' });
    return allow(input);
  }
  if (WRITE_TOOLS.has(tool)) return deny('Plan mode: do not change anything yet. Include this change in the plan and present it with ExitPlanMode.');
  if (readsFreely(tool, input)) {
    keepV(id, 'system', tt('Allowed without asking (plan mode, read-only): {o}', { o: captionV(tool, input) }), { automatic: 'plan' });
    return allow(input);
  }
  return ASK;
}

// Allowed without asking because of the level or a rule; null = ask.
function automaticDecision(id, tool, input, level) {
  if (level === 'all' || (level === 'read' && readsFreely(tool, input))) {
    keepV(id, 'system', tt(level === 'all' ? 'Allowed without asking (everything free): {o}' : 'Allowed without asking (read-only): {o}', { o: captionV(tool, input) }), { automatic: level });
    return allow(input);
  }
  const machine = targetMachine(tool, input);
  if (!ruleFits(id, machine, tool, input)) return prefixDecision(id, tool, input, machine);
  keepV(id, 'system', tt('Allowed without asking ({r}: {l} on {m}): {o}', { r: tt(fixedRuleFits(id, machine) ? 'permanent rule' : 'rule'), l: tt(ruleText(id, machine)), m: machine, o: captionV(tool, input, machine) }), { automatic: 'regel' });
  return allow(input);
}

function prefixDecision(id, tool, input, machine) {
  const r = allowedByPrefix(id, tool, input, machine);
  if (!r) return null;
  keepV(id, 'system', tt('Allowed without asking (prefix rule "{p}" on {m}): {o}', { p: r.prefix, m: machine, o: captionV(tool, input, machine) }), { automatic: 'prefix', prefix: r.prefix });
  return allow(input);
}

// Refused before any level or rule: browser actions beyond viewing (#129), and a helper agent in a work tree of its own, which
// would run its commands in another folder than the work folder (#664, see lib/cli.js). The local model reads inside its
// allowlist only, so not in other chats and their work plans either (#668). → the reason, or null.
const NOT_LOCAL = 'The local model has none of the Steward tools.';
function refusal(id, tool, input) {
  if (tool.startsWith('mcp__steward__') && localChat(id)) return NOT_LOCAL;
  if ((tool === 'Agent' || tool === 'Task') && input?.isolation === 'worktree') return 'A helper agent works in the same folder as this chat: the target of every command is judged from there. Start it again without isolation.';
  return browserRefusal(tool) || null;
}

// A large skill at every level, then what the level and the rules say; ask(skill?) opens the dialog.
function levelDecision(id, tool, input, level, ask) {
  const skill = largeSkill(id, tool, input);
  if (skill) return withoutQuestion(id, input, skill) ?? ask(skill);
  if (tool === 'ExitPlanMode') return level === 'plan' ? ask() : allow(input);
  if (level === 'plan') {
    const verdict = planModeDecision(id, tool, input);
    return verdict === ASK ? ask() : verdict;
  }
  return automaticDecision(id, tool, input, level) ?? ask();
}

// Decision on one action according to the level, the rules and, if necessary, the dialog. ExitPlanMode (only via the CLI
// route; the SDK hook leaves it to canUseTool): in plan mode present the plan, otherwise allow.
/** @param {string} id @param {string} tool @param {object} input @param {{ signal?: AbortSignal, toolUseId?: string }} [call] */
async function decide(id, tool, input, { signal, toolUseId } = {}) {
  const refused = refusal(id, tool, input);
  if (refused) return deny(refused);
  if (FREE_TOOLS.has(tool)) return allow(input);
  if (tool === ASK_TOOL) { // always a person's answer, whatever the level; refused where nobody can answer
    const g = db.prepare('SELECT * FROM conversations WHERE id = ?').get(id);
    if (!askAllowed(g) || !questionsOf(input).length) return deny('This chat cannot ask questions: nobody can answer here. Decide for yourself, or state your assumption and carry on.');
    return question(id, tool, input, signal, toolUseId);
  }
  const ask = (skill = null) => question(id, tool, input, signal, toolUseId, skill);
  const level = levelOf(id) || 'ask';
  const local = localChat(id) ? localDecision(id, tool, input, level) : null;
  if (local === ASK) return ask();
  if (local === ASK_ONCE) {
    const verdict = await ask();
    if (verdict?.behavior === 'allow') rememberConfirmed(id, tool);
    return verdict;
  }
  if (local) return local;
  return levelDecision(id, tool, input, level, ask);
}

// Read-only, propose and supervisor requests from bin/permission-mcp.mjs (the user already said go for workplan_control:
// it is not a free tool). Other modules register their own (e.g. schedule_task, lib/task-proposals.js); they answer
// with text and never decide a permission.
/** @typedef {(id: string, input?: object) => string | Promise<string>} InfoOp */
const INFO_OPS = new Map(/** @type {[string, InfoOp][]} */ ([['workplan_subreport', toolSubReport], ['workplan_control', toolSubControl], ['workplan_edit', toolPlanEdit], ['chat_info', chatInfo]]));
export const registerInfoOp = (op, fn) => { INFO_OPS.set(op, fn); };
const infoOp = (id, op, input) => {
  if (!conversationExists(id)) return 'Unknown request.';
  if (localChat(id)) return NOT_LOCAL; // a free tool may be called without a permission request
  if (op === 'workplan_status') return toolStatus(id, input.plan);
  return INFO_OPS.has(op) ? INFO_OPS.get(op)(id, input) : 'Unknown request.';
};

// #76: a request that is not bound to a tool call of this chat's own stream (lib/agent/tool-binding.js). It never reaches
// the dialog, the level or the rules; the chat itself gets no line (a forged request must not write in someone's chat).
function unbound(id, what, why) {
  log.warn('unbound request over the permission socket refused', { conversation: id, what, why });
  event('security', `Chat ${id}: request over the permission socket refused (${String(what).slice(0, 80)}): ${why}`, { conversation: id, what: String(what).slice(0, 80), reason: why });
}

// The socket of bin/permission-mcp.mjs (CLI route). An unknown chat is refused. bind = every request must belong to a
// tool call this chat's CLI streamed (#76; server.js turns it on). Without it the socket trusts the chat id it is sent,
// which the tests of the decision table rely on; bindWaitMs = how long a request may wait for its stream line.
export function startPermission(options = {}) {
  const { bind = false, bindWaitMs = binding.WAIT_MS, ...rest } = options;
  return permission.start(async (id, tool, input, o) => {
    if (!conversationExists(id)) return deny('Unknown chat.');
    if (bind) {
      const why = await binding.claimPermission(id, tool, input, o.toolUseId, { waitMs: bindWaitMs, signal: o.signal });
      if (why) { unbound(id, tool, why); return deny('Steward refused this permission request: it does not belong to a tool call of this chat.'); }
    }
    const verdict = await decide(id, tool, input, o);
    if (bind && verdict?.behavior === 'allow') binding.approveCall(id, o.toolUseId); // #239: claimCall checks this
    return verdict;
  }, {
    info: async (id, op, input, toolUseId, o = {}) => {
      if (bind && conversationExists(id)) {
        const needsApproval = !FREE_TOOLS.has(`mcp__steward__${op}`); // a free tool may be called without a request
        const why = await binding.claimCall(id, op, input, toolUseId, { needsApproval, waitMs: bindWaitMs, signal: o.signal });
        if (why) { unbound(id, op, why); return 'Unknown request.'; }
      }
      return infoOp(id, op, input);
    },
    log: (t) => event('error', t), onRebind: (t) => { event('error', t); notifyHA('Steward', t); }, ...rest,
  });
}
