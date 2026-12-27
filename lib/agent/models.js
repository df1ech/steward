// Model and effort choices of a chat.
import { db, setting } from '../db.js';
import { emit } from './events.js';
import { SELECTABLE, modelEntry } from '../model-catalog.js';

// 'auto' = Steward chooses per message (lib/auto.js); the last choice is in auto_model/auto_effort/auto_reason.
// 'lokaal-qwen4' = the local model via llama-server on the local_llm target (separate test model, chosen manually per chat).
// The name is stored in the database; which model really runs is defined in lib/local.js (registry + setting local_model).
export const LOCAL = 'lokaal-qwen4';
export const isLocal = (m) => m === LOCAL;
export const MODELS = ['', 'auto', ...SELECTABLE, LOCAL];
// Default model for a new chat (setting default_model); a model chosen for the parent takes precedence.
export const newModel = (parent) => parent || setting('default_model') || '';
// Model of a chat for the CLI: with 'auto' the last automatic choice, with the default nothing (Claude Code chooses).
export const modelFor = (g) => (g.model_choice === 'auto' ? g.auto_model : g.model_choice) || undefined;
export const sendModelinfo = (id) => {
  const g = db.prepare('SELECT model, model_choice, auto_model, auto_effort, auto_reason FROM conversations WHERE id = ?').get(id);
  if (g) emit('model-info', { conversation: id, real: g.model, choice: g.model_choice, auto_model: g.auto_model, auto_effort: g.auto_effort, auto_reason: g.auto_reason });
};
export const EFFORTS = ['', 'low', 'medium', 'high', 'xhigh', 'max'];
// The CLI can switch model within a session on its own (#753). ran = what the API says answered, chosen = what the CLI
// process was started with. → { got, chosen } the first time they differ, else null.
const modelId = (m) => modelEntry(m)?.id || String(m || '').replace(/\[.*\]$/, '');
export function modelSwitch(state, m, chosen) {
  const api = m.message?.model;
  if (m.parent_tool_use_id || !chosen || !/^[a-z]/i.test(api || '')) return null; // a sub-agent has its own model; '<synthetic>' is none
  const got = modelId(api), want = modelId(chosen);
  const differs = got !== want && !got.startsWith(`${want}-`);
  const key = differs ? `${want}>${got}` : '';
  if (state.modelTold === key) return null;
  state.modelTold = key;
  return differs ? { got, chosen: want } : null;
}
// Which model gave this answer? Claude: what the API returns (message.model; '<synthetic>' does not count), otherwise the
// model from init (conversations.model). Local: the model from init (alias, e.g. qwen4-35b-a3b), without effort.
// Effort: the choice of the chat (with auto the last auto choice, also that of a work plan load); '' = default = no effort.
export function answerModel(id, m) {
  const g = db.prepare('SELECT model, model_choice, effort, auto_effort FROM conversations WHERE id = ?').get(id) || {};
  const local = isLocal(g.model_choice);
  const api = /^[a-z]/i.test(m.message?.model || '') ? m.message.model : null;
  let model = String((local ? g.model || api : api || g.model) || '').replace(/\[.*\]$/, '');
  model = modelEntry(model)?.id || model; // e.g. with date suffix → known id (pin); an old id stays as it was
  return model ? { model, effort: local ? null : ((g.model_choice === 'auto' ? g.auto_effort : g.effort) || null) } : null;
}
