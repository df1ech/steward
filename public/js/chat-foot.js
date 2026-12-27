// Quiet line under an answer (#139): how long the turn took, output tokens and cost. Old chats have no data: nothing shows.
import { t } from './language.js';
import { duration, k } from './chat-core.js';

export function turnFoot(turn) {
  if (!turn || typeof turn !== 'object') return null;
  const parts = [];
  if (turn.durationMs > 0) parts.push(duration(turn.durationMs));
  if (turn.outTokens > 0) parts.push(t('{n} out', { n: k(turn.outTokens) }));
  if (turn.cost > 0) parts.push(turn.cost < 0.01 ? '<$0.01' : `$${turn.cost.toFixed(2)}`); // 0 = a local model: no cost shown
  if (!parts.length) return null;
  return Object.assign(document.createElement('div'), { className: 'turn-foot', textContent: parts.join(' · ') });
}

// The stats arrive after the answer (the result event closes the turn): add or replace the line under that message.
export function showTurnStats(d) {
  const el = document.querySelector(`#messages [data-id="${d.id}"]`);
  if (!el) return;
  el.querySelector(':scope > .turn-foot')?.remove();
  const foot = turnFoot(d.turn);
  if (foot) el.append(foot);
}
