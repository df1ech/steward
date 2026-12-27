// Token, context and cost accounting and the limit state.
import { db, setting, setSetting } from '../db.js';
import { currentMonth } from '../time.js';
import * as limit from '../limit.js';
import { contextSize as localCtx } from '../local.js';
import { emit } from './events.js';
import { isLocal } from './models.js';
import { switchesOf } from './switches.js';
import { parseOr } from '../util.js';

const LOCAL_THRESHOLD_FRACTION = 0.8;

// Tokens of one usage record of the CLI: input, cache writes, cache reads and output.
export const tok = (u) => (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.output_tokens || 0);
export const contextOf = (id) => db.prepare('SELECT context FROM conversations WHERE id = ?').get(id)?.context || 0;
// Peak of the context and number of compactions (info/status for the user only; never to the model).
export function contextMeasurement(id) {
  const r = db.prepare('SELECT context_peak, switches FROM conversations WHERE id = ?').get(id);
  const compacts = parseOr(r?.switches, {}).compacts || 0; // unreadable switches: no compactions known
  return { peak: r?.context_peak || 0, compacts };
}
// With a bundled item the peak starts again from the current context.
export const restartPeak = (id) => db.prepare('UPDATE conversations SET context_peak = context WHERE id = ?').run(id);
// The local model has its own small context window (n_ctx of llama-server): threshold = 80% of that, postponement never beyond n_ctx.
export function fullThreshold(id) {
  const delay = switchesOf(id).fullFrom || 0;
  if (isLocal(db.prepare('SELECT model_choice FROM conversations WHERE id = ?').get(id)?.model_choice)) {
    const n = localCtx();
    return Math.min(Math.max(Math.round(n * LOCAL_THRESHOLD_FRACTION), delay), n);
  }
  return Math.max(setting('compact_threshold'), delay);
}
// API value of the current calendar month; cost_log gets a line per turn.
export function monthCost() {
  const { start, year, month } = currentMonth();
  const r = db.prepare('SELECT COALESCE(SUM(amount), 0) AS sum FROM cost_log WHERE time >= ?').get(start);
  return { amount: r.sum, year, month, from: start };
}

export function sendUsage(id) {
  const g = db.prepare('SELECT tokens, context, cost FROM conversations WHERE id = ?').get(id);
  if (g) emit('usage', { conversation: id, tokens: g.tokens, context: g.context, cost: g.cost, threshold: fullThreshold(id) });
}

// The last known limits plus the prediction (lib/limit.js) for the usage bar.
export function limitState() {
  const l = setting('limits'), v = limit.predict();
  return l || v ? { ...(l || {}), prediction: v } : null;
}
// A rate_limit_event of the CLI: store the limits and feed them to the predictor as a measurement.
export function recordRateLimit(info) {
  // An event without the windows keeps the last known ones (the week percentage).
  limit.onEvent(info, Date.now(), (l) => setSetting('limits', l.unifiedWindows ? l : { ...l, unifiedWindows: setting('limits')?.unifiedWindows }));
  emit('limits', limitState());
}

export function usage() {
  return { limits: limitState(), compact_threshold: setting('compact_threshold'), monthlyCost: monthCost() };
}
// The context card: the CLI gives no breakdown per component, so the card shows what the last answer reported
// (new, from the cache, new in the cache) and the context window of the model.
export function keepContext(id, u, modelUsage) {
  if (!u) return;
  const row = db.prepare('SELECT model, model_choice FROM conversations WHERE id = ?').get(id) || {};
  const model = row.model || '';
  const mu = modelUsage?.[model] || Object.values(modelUsage || {}).find((x) => x.contextWindow) || {};
  const onLocal = isLocal(row.model_choice); // Local model: max = n_ctx of llama-server, not what the CLI thinks (200k)
  const share = [['From the cache', u.cache_read_input_tokens], ['New in the cache', u.cache_creation_input_tokens], ['New', u.input_tokens]]
    .filter(([, t]) => t > 0).map(([name, tokens]) => ({ name, tokens, kind: 'used' }));
  const info = { total: share.reduce((n, d) => n + d.tokens, 0), max: onLocal ? localCtx() : mu.contextWindow || null, model, time: Date.now(), share, memory: [], mcp: [], messages: null, summarize: fullThreshold(id) };
  db.prepare('UPDATE conversations SET context_info = ? WHERE id = ?').run(JSON.stringify(info), id);
  emit('context', { conversation: id, info });
}
