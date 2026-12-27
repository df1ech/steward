// The row of a reasoning block (#140): the first **bold** phrase or heading of the text as its title, plus how long the
// model thought. Steward only gets the finished reasoning, so the title cannot follow it while it streams.
import { t } from './language.js';
import { duration } from './chat-core.js';
import { thinkLabel } from './think-title.js';

// Fills the <summary> of a thinking message. Old messages (no durationMs, maybe no title) keep the plain label.
export function thinkingSummary(summary, b) {
  const title = thinkLabel(b.text);
  const label = document.createElement('span'); label.className = 'think-title';
  label.textContent = title ? `💭 ${title}` : t('💭 thinking');
  summary.append(label);
  const ms = b.details?.durationMs;
  if (Number.isFinite(ms) && ms >= 1000) summary.append(Object.assign(document.createElement('span'), { className: 'think-dur', textContent: ` · ${t('thought for {d}', { d: duration(ms) })}` }));
}
