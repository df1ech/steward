// Disabling an account also ends what still runs for it (#767): the work plans, the turns with their queue and the background
// tasks in all chats of that user. Used by the page Users and, over the internal socket, by `steward user disable`. When
// Steward does not run at that moment, the recovery at the next start ends the plans (lib/workplan/recover.js); messages that
// wait are checked again before they go out (lib/send-guard.js), and API keys die with the account.
import * as agent from './agent.js';
import * as workplan from './workplan.js';
import { db, event } from './db.js';
import { byName } from './users.js';
import { fill, tk } from './text.js';

const REASON = tk('the account of its user was disabled');
const LINE = tk('■ Stopped: the account of the user of this chat was disabled.');

// → { plans, chats, ready }: how many work plans and other chats are being stopped, and the promise for the end of that. Nothing
// happens for a user who is not disabled.
export function stopWorkOf(name) {
  const user = byName(db, name);
  if (!user?.disabled) return { plans: 0, chats: 0, ready: Promise.resolve() };
  const ids = agent.listFor(user.id).map((g) => g.id);
  const plans = ids.map((id) => ({ id, run: workplan.state(id) })).filter((p) => p.run);
  const items = new Set(plans.flatMap((p) => p.run.active.map((a) => a.sub)));
  const chats = ids.filter((id) => !items.has(id) && (agent.isBusy(id) || agent.taskRunning(id)));
  // The plans first, or the end of an item starts the next one.
  const ready = all(plans, async ({ id }) => { await workplan.stop(id); say(id); })
    .then(() => all(chats, async (id) => { if (agent.isBusy(id)) await agent.stop(id); say(id); }))
    // A background task outlives a stopped turn, and the CLI goes on by itself when it is done: the process ends as well.
    .then(() => all([...items, ...chats], (id) => agent.endProcess(id, REASON)));
  if (plans.length || chats.length) event('users', `User ${user.name} is disabled: ${plans.length} work plan(s) and ${chats.length} other chat(s) stopped`, { user: user.name, plans: plans.length, chats: chats.length });
  return { plans: plans.length, chats: chats.length, ready };
}
const say = (id) => agent.reportInConversation(id, fill(LINE), { translate: LINE });
// One chat that fails must not keep the others running.
async function all(list, stop) {
  for (const x of list) {
    try { await stop(x); } catch (e) { event('error', `Stopping the work of a disabled user failed in ${x.id || x}: ${e.message}`); }
  }
}
