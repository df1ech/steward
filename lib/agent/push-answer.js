// #84: answering a permission question from the push notification itself (Deny / Allow once).
// Only for a low-risk question: an action that only reads (the strict check of a read rule on a machine), on a known
// machine, without a rollback offer and outside the tools that ask once per chat. Never for a question of Claude
// (it needs answers), a plan (its answer is a level), or a chat on Everything free. The answer is always "this time
// only": the notification never makes a rule. The route checks the same flag again (lib/chat-routes.js).
// And only when the notification shows the whole action (#313): shownLine() is exactly the text it carries.
import { onlyReadOnMachine, targetName } from '../target.js';
import { containsSecret } from '../file.js';
import { hasHiddenCharacters } from '../shown-text.js';
import { levelOf } from './rules.js';
import { permissions } from './state.js';
import { ASK_TOOL } from './ask-user.js';

const NEVER = new Set([ASK_TOOL, 'ExitPlanMode']);
// Longest line that a phone still shows in full (lib/notifications.js cuts at 300).
const SHOWN_MAX = 200;

/**
 * The complete action as one line for the notification, or null when it does not fit there in full: too long, more
 * than one line, characters that do not draw, a secret in it, or a tool whose input is more than one plain value.
 * @param {{ tool: string, input?: any, machine?: string }} request
 */
export function shownLine(request) {
  const what = request.tool === 'Bash' ? request.input?.command : request.tool === 'Read' ? request.input?.file_path : null;
  if (typeof what !== 'string' || !what.trim() || /[\n\t]/.test(what) || hasHiddenCharacters(what) || containsSecret(what)) return null;
  const line = `[${targetName(request.machine)}] ${request.tool === 'Read' ? 'read file: ' : ''}${what}`;
  return line.length <= SHOWN_MAX ? line : null;
}

/**
 * May this new question get the Deny / Allow once buttons in its notification?
 * @param {string} conversation
 * @param {{ tool: string, input?: object, machine?: string, uncertain?: boolean }} request
 * @param {{ fallback?: unknown, askOnce?: boolean }} [extra] fallback: a rollback point is offered; askOnce: the tool asks once per chat
 */
export function answerable(conversation, request, { fallback = null, askOnce = false } = {}) {
  if (!request || NEVER.has(request.tool) || request.uncertain || fallback || askOnce) return false;
  if (levelOf(conversation) === 'all' || shownLine(request) === null) return false;
  try { return onlyReadOnMachine(request.tool, request.input || {}); } catch { return false; }
}

// The state of a question for an answer from the notification: 'gone' (answered, aborted or never there), 'refused'
// (offered without buttons, or the chat went to Everything free since) or 'open'.
/** @param {string} taskId @returns {'gone' | 'refused' | 'open'} */
export function notificationAnswerState(taskId) {
  const t = permissions.get(String(taskId));
  if (!t) return 'gone';
  if (t.pushAnswer !== true || levelOf(t.conversation) === 'all') return 'refused';
  return 'open';
}
