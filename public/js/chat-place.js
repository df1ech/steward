// Puts a message into the chat: a result joins the row of its tool call (same for live and reloaded messages), and the
// work of a turn goes into its folding block (chat-work.js) unless "Collapse turns" is off.
import { messageEl } from './chat-messages.js';
import { attach, escapeId, findAction } from './chat-tools.js';
import { addWork, closeWorkBefore, joinsWork, workResult } from './chat-work.js';

// A message that cannot be drawn (too large, nested too deep) shows as plain text; the rest of the chat goes on (#426).
const PLAIN_MAX = 20_000;
function safeMessageEl(b) {
  try { return messageEl(b); } catch (e) {
    console.warn('message not drawn', b.id, e);
    const d = Object.assign(document.createElement('div'), { className: `message ${b.role}` });
    d.dataset.id = String(b.id);
    d.append(Object.assign(document.createElement('pre'), { className: 'not-drawn', textContent: String(b.text ?? '').slice(0, PLAIN_MAX) }));
    return d;
  }
}

function append(container, b) {
  const el = safeMessageEl(b);
  if (joinsWork(container, b)) addWork(container, b, el);
  else {
    // A finished message takes the place of the live text that streamed it, so it lands under the right block.
    // The live element is not always the last child (a node may have been added after it), so look for it (#196).
    const live = b.role === 'assistant' ? [...container.children].reverse().find((c) => c.matches('.message.assistant.live')) : null;
    if (live) live.before(el); else container.append(el);
    closeWorkBefore(el); // whatever follows a block ends it: the answer, but also the next question (#580)
  }
  return el;
}

// container: element or fragment. Returns the element that now shows the message, or null for a replayed result.
export function placeMessage(container, b) {
  // One element per message id: the live event and the chat load can both deliver the same message (#299).
  if (b.role !== 'result' && b.id != null && container.querySelector(`[data-id="${escapeId(String(b.id))}"]`)) return null;
  if (b.role !== 'result') return append(container, b);
  if (container.querySelector(`[data-result-id="${escapeId(String(b.id))}"]`)) return null; // replayed by a reconnect
  const action = findAction(container, b);
  if (!action || action.dataset.resultId) {
    const row = append(container, b);
    if (!action && b.details?.tool_use_id) /** @type {any} */ (row).unpaired = b; // its call may be on an older page that is not loaded yet
    return row;
  }
  join(action, b);
  return action;
}

function join(action, b) {
  try { attach(action, b); workResult(action, b); } catch (e) { console.warn('result not drawn', b.id, e); }
}

// Results that stood on their own join their call once that is there too.
export function pairResults(container) {
  for (const row of container.querySelectorAll('.message.result')) {
    const result = /** @type {any} */ (row).unpaired, action = result && findAction(container, result);
    if (!action || action.dataset.resultId) continue;
    const section = row.closest('.work');
    row.remove();
    join(action, result);
    if (section && !section.querySelector('.work-body .message')) section.remove();
  }
}
