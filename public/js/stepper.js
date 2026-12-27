// Step bar of a work plan (#158): one circle per item with connectors; done ✓, current pulsing, failed ✗.
import { t } from './language.js';

const MARK = { done: '✓', error: '✗' };
const STATE_NAME = { done: 'ready', error: 'failed or stopped', current: 'busy', open: 'open' };
// total items; current/done/failed are arrays of item numbers (1-based).
export function stepper(total, current = [], done = [], failed = []) {
  const ol = document.createElement('ol'); ol.className = 'wp-steps';
  const n = Math.max(0, Math.min(Number(total) || 0, 60)); // a bar of hundreds of circles is no overview
  for (let i = 1; i <= n; i++) {
    const state = done.includes(i) ? 'done' : failed.includes(i) ? 'error' :  // done wins: a retry that succeeded ends the item
      current.includes(i) ? 'current' : 'open';
    const li = document.createElement('li'); li.className = `wp-step ${state}`;
    li.setAttribute('aria-label', t('Item {n}: {s}', { n: i, s: t(STATE_NAME[state]) }));
    if (state === 'current') li.setAttribute('aria-current', 'step');
    const dot = document.createElement('span'); dot.className = 'wp-step-dot'; dot.textContent = MARK[state] || String(i);
    const title = document.createElement('span'); title.className = 'wp-step-title'; title.textContent = t(STATE_NAME[state]);
    li.append(dot, title); ol.append(li);
  }
  return ol;
}
