// Extra state on the rows of the sidebar list (#182): what a chat needs from the user, how many messages wait in its
// queue and, for a main chat with a work plan, how that plan stands. The client folds the sub-chats of a main chat
// into one summary mark, so a collapsed tree still shows what happens inside.
import { db } from './db.js';
import { active, openFull, permissions, tasksRunning } from './agent/state.js';
import { ASK_TOOL } from './agent/ask-user.js';
import { lastOutcomes } from './workplan-outcomes.js';
import { parseOr } from './util.js';
import * as workplan from './workplan.js';

// Tools whose permission request is a question to answer rather than an action to allow.
const QUESTION_TOOLS = new Set([ASK_TOOL, 'ExitPlanMode']);

// Chat id → 'question' | 'permission' | 'full' for every chat that waits on the user now.
export function needsByChat() {
  const needs = new Map();
  for (const p of permissions.values()) {
    const kind = QUESTION_TOOLS.has(p.request?.tool) ? 'question' : 'permission';
    if (needs.get(p.conversation) !== 'question') needs.set(p.conversation, kind); // a question outranks a permission
  }
  // An item of a work plan and an ordinary chat that wait on the When-full choice.
  for (const w of [...workplan.waitingFull(), ...openFull()]) if (!needs.has(w.conversation)) needs.set(w.conversation, 'full');
  return needs;
}

// Live states in which nothing runs and nobody is asked: the plan goes on later by itself, or after "resume".
const HOLDS = new Set(['waiting_limit', 'waiting_restart', 'paused']);
// The plan mark of a main chat from its live run (in memory) or else its last stored run.
// → 'running' | 'paused' | 'waiting' | 'done' | 'done-failed' | 'stopped' | 'failed' | null
export function planMark(live, stored) {
  if (live) {
    if (live.status === 'quiet' || HOLDS.has(live.status)) return 'paused';
    if (live.status === 'waiting_full' || live.status === 'waiting_permission') return 'waiting';
    return 'running';
  }
  if (!stored) return null;
  if (stored.status === 'waiting') return 'paused';
  if (stored.status === 'running' || stored.status === 'quiet') return 'running';
  if (stored.status === 'done') return stored.failed > 0 ? 'done-failed' : 'done';
  if (stored.status === 'stopped') return 'stopped';
  if (stored.status === 'error' || stored.status === 'aborted' || stored.status === 'interrupted' || stored.status === 'failed') return 'failed';
  return null;
}

// Stored runs: parent → { status, failed } where failed = items whose last outcome is not 'done' (a retry counts).
// The table is made by workplan.init(); a database without it (a bare test app) simply has no runs.
function storedRuns(chats) {
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'workplan_runs'").get();
  if (!exists) return new Map();
  // Only the chats of this list: the results of all plans ever run are large and parsed on every build.
  const rows = db.prepare('SELECT parent, status, results FROM workplan_runs WHERE parent IN (SELECT value FROM json_each(?))').all(JSON.stringify(chats));
  return new Map(rows.map((r) => [r.parent, { status: r.status, failed: lastOutcomes(parseOr(r.results, [])).failed.length }]));
}

// Adds needs, queued, tasks (running background tasks, #1029), plan and plan_failed to each row (a new array; the rows themselves stay as they are).
export function annotate(rows) {
  const needs = needsByChat();
  const runs = storedRuns(rows.map((g) => g.id));
  return rows.map((g) => {
    const stored = runs.get(g.id);
    const plan = planMark(workplan.state(g.id), stored);
    return { ...g, needs: needs.get(g.id) || null, queued: active.get(g.id)?.queue?.length || 0, tasks: tasksRunning(g.id), plan, plan_failed: plan === 'done-failed' ? stored.failed : 0 };
  });
}
