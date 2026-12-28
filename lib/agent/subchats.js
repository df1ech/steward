// Subchats of a work plan: creation, item switch and model choice.
import crypto from 'node:crypto';
import { db, event } from '../db.js';
import { tk as tt } from '../text.js';
import { allServers } from '../mcp.js';
import * as auto from '../auto.js';
import { currentId } from '../model-catalog.js';
import { emit } from './events.js';
import { keepV } from './messages.js';
import { isLocal } from './models.js';
import { parseOr } from '../util.js';
import { accessOf, freeAllowed } from './rules.js';
import { noteChat } from './rule-seal.js';
import { DEFAULT_SWITCHES, saveSwitches, switchesOf } from './switches.js';

// Model choice of a work plan item (load line + risk signal, lib/auto.js). The model and effort of the main chat do not go
// along: a subchat is on auto with effort '' and switch workplanChoice decides. An earlier subchat for the same item that
// failed on Sonnet since the last success counts as a failed Sonnet attempt (#520).
// limit = sessionLimit() (or the old boolean sonnetOnly); force = the forced choice of the item (lib/workplan/force.js;
// undefined = from the Model/Effort lines of the text). A forced choice is not lowered; an active usage limit is named.
function pointChoice(id, planName, point, kind, text, limit = null, force = undefined) {
  const lim = typeof limit === 'object' ? limit : { sonnetOnly: !!limit };
  let choice = auto.pointChoice({ text: text || '', kind: auto.LAST[kind] ? kind : null, sonnetFailed: sonnetFailed(id, planName, point), force });
  if (lim?.sonnetOnly) choice = auto.withoutOpus(choice);
  if (choice.forced && lim?.kind) choice = { ...choice, why: `${choice.why} · usage limit still applies (${lim.window === 'seven_day' ? 'week' : '5 hours'}: ${lim.kind === 'stop' ? 'no new item until the reset' : 'one item at a time'})` };
  return choice;
}
// What a start of this item would choose now, for the start popup (#1034): the same function as the runner, with no
// sub-chat yet. A preview: a usage limit or a failed attempt during the run can still change it.
export const previewChoice = (planName, point, kind, text, limit, force) => pointChoice('', planName, point, kind, text, limit, force);
function sonnetFailed(id, planName, point) {
  if (!planName) return false;
  const earlier = db.prepare('SELECT auto_model, switches FROM conversations WHERE plan_name = ? AND plan_point = ? AND id != ? ORDER BY created DESC, rowid DESC').all(planName, point, id);
  // Newest first: a success ends the search, a stopped or unfinished attempt says nothing.
  const decisive = earlier.map((r) => ({ model: r.auto_model || '', was: parseOr(r.switches, {}).workplanOutcome }))
    .filter((r) => r.was?.point === point && (r.was.outcome === 'done' || r.was.outcome === 'failed'));
  const success = decisive.findIndex((r) => r.was.outcome === 'done');
  return decisive.slice(0, success < 0 ? undefined : success).some((r) => /sonnet/.test(r.model));
}
// How the item of a sub-chat ended (done, failed, stopped …), kept with the sub-chat.
export function noteOutcome(id, point, outcome) {
  saveSwitches(id, { ...switchesOf(id), workplanOutcome: { point, outcome } });
}
function reportPointChoice(id, k) {
  keepV(id, 'system', tt('model={m} effort={e} why={w}', { m: k.model, e: k.effort, w: k.why }));
  event('chat', `Subchat ${id}: model=${k.model} effort=${k.effort} why=${k.why}`);
}
// Which model did a (sub)chat really run on: a fixed choice, otherwise the last auto model, otherwise the workplanChoice.
export function modelOf(id) {
  const g = db.prepare('SELECT model_choice, auto_model FROM conversations WHERE id = ?').get(id);
  if (!g) return '';
  return (g.model_choice && g.model_choice !== 'auto' ? g.model_choice : g.auto_model) || switchesOf(id).workplanChoice?.model || '';
}
// A subchat under a main chat: a fresh chat without history (only the assignment goes along). The level and the per-machine
// rules of the main chat at that moment go along 1:1, also 'all' (letting the work plan run unattended); options.access =
// { level, rules } replaces them while the main chat itself is in plan mode or was lowered (startAccess in lib/workplan/level.js).
// options: last (klein|middel|groot from the load line), mcpOff (servers that start off), kind, choice, text, limit, force.
export function newSub(parent, point, title, planName = null, options = {}) {
  const g = db.prepare('SELECT model_choice FROM conversations WHERE id = ?').get(parent);
  if (!g) throw new Error('Unknown main chat.');
  if (isLocal(g.model_choice)) throw new Error('Work plans do not run on the local model (test): first choose a Claude model in the main chat.');
  const id = crypto.randomUUID();
  const now = Date.now();
  const known = allServers();
  const off = [...new Set(options.mcpOff || [])].filter((n) => Object.hasOwn(known, n)).sort();
  // The result of an earlier attempt keeps the id it ran on; a model that was replaced since then starts as its successor.
  const choice = options.choice?.model ? { ...options.choice, model: currentId(options.choice.model) } : pointChoice(id, planName, point, options.last, options.text, options.limit ?? options.sonnetOnly, options.force);
  // An escalation passes the choice along.
  const sw = { ...DEFAULT_SWITCHES, ...(auto.LAST[options.last] ? { workplanLast: options.last } : {}), workplanChoice: choice, ...(off.length ? { mcpOff: off } : {}), ...(options.kind === 'code' ? { kind: 'code' } : {}) };
  const { level: wanted, rules } = options.access || accessOf(parent);
  const level = wanted === 'all' && !freeAllowed() ? 'read' : wanted; // turned off while the items of this plan had it
  db.prepare('INSERT INTO conversations (id, title, created, updated, level, model_choice, effort, parent, plan_point, plan_name, switches, rules) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, `▸ item ${point}: ${title}`.slice(0, 120), now, now, level, 'auto', '', parent, point, planName, JSON.stringify(sw), JSON.stringify(rules));
  noteChat(id);
  reportPointChoice(id, choice);
  emit('conversations', {});
  return id;
}
// A bundled item's title: "▸ item 2: x" → "▸ item 2+3: x"; older rows carry the Dutch "▸ punt 2:".
export const bundledTitle = (title, point) => title.replace(/^▸ (?:item|punt) ([\d+]+):/, (_, n) => `▸ item ${n}+${point}:`).slice(0, 120);
// A next work plan item in the same subchat (bundling): plan_point becomes the new item, the title gets "+n".
export function setSubPoint(id, point) {
  const g = db.prepare('SELECT title FROM conversations WHERE id = ?').get(id);
  if (!g) return;
  const title = bundledTitle(g.title, point);
  db.prepare('UPDATE conversations SET plan_point = ?, title = ? WHERE id = ?').run(point, title, id);
  emit('conversations', {});
}
// When bundling, the load of the new item applies (null = the ordinary auto choice), with a new workplanChoice (text = item).
export function setWorkplanLast(id, kind, text = '', limit = null, force = undefined) {
  const now = switchesOf(id);
  if (auto.LAST[kind]) now.workplanLast = kind; else delete now.workplanLast;
  const r = db.prepare('SELECT plan_name, plan_point FROM conversations WHERE id = ?').get(id) || {};
  now.workplanChoice = pointChoice(id, r.plan_name, r.plan_point, kind, text, limit, force);
  saveSwitches(id, now);
  reportPointChoice(id, now.workplanChoice);
}
