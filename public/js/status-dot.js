// Status dots that differ by shape, not only colour (busy = ring, waiting = "!", question = "?", error = ✕ or ⚠ in the
// sidebar, done = solid,
// background task = hourglass), with an accessible name. The shapes are drawn by CSS from the status class; this only sets
// class and label.
import { t } from './language.js';
const TEXT = { done: 'Ready', busy: 'Working', waiting: 'Waiting for your approval', question: 'Waiting for your answer', error: 'Error',
  background: '{n} background task(s) running' };
export function setDot(dot, status, tasks = 0) {
  const known = status in TEXT ? status : 'done';
  dot.className = `dot ${known}`;
  const label = t(TEXT[known], { n: tasks });
  dot.setAttribute('role', 'img'); dot.setAttribute('aria-label', label); dot.title = label;
}
