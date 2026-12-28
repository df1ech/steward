// Pure rules of the sidebar marks (#182), without DOM, so bin/test-sidebar-marks.mjs can load them.

// The dot of a chat itself: a question to answer (AskUserQuestion, plan approval, When-full choice) differs from a
// permission to give. A chat whose turn is over while background tasks still run shows that instead of ready (#1029).
export function ownStatus(g) {
  if (g.needs === 'question' || g.needs === 'full') return 'question';
  if (g.needs === 'permission') return 'waiting';
  if (g.status !== 'done') return g.status;
  if (g.fork_status === 'busy') return 'busy';
  return g.tasks > 0 ? 'background' : 'done';
}

const PLAN_TEXT = { running: 'Work plan running', paused: 'Work plan paused', waiting: 'Work plan waits for you', done: 'Work plan completely done',
  'done-failed': 'Work plan done, {n} item(s) failed', stopped: 'Work plan stopped', failed: 'Work plan failed' };

// The mark a work plan outcome gives when nothing in its sub-chats outranks it.
const PLAN_MARK = { running: 'busy', paused: 'paused', waiting: 'paused', done: 'plan-done', 'done-failed': 'plan-warn', stopped: 'plan-failed', failed: 'plan-failed' };

// One summary mark for a main chat: what its sub-chats (kids = all levels) and its work plan do. Priority: something
// needs you > error > working > background task > paused > outcome of the plan. → { mark, parts: [[text key, n], …] } or null.
export function summaryOf(g, kids) {
  const count = (fn) => kids.filter(fn).length;
  const ask = count((k) => k.needs), questions = count((k) => k.needs === 'question' || k.needs === 'full');
  const errors = count((k) => k.status === 'error'), busy = count((k) => !k.needs && ownStatus(k) === 'busy');
  const background = kids.reduce((sum, k) => sum + (ownStatus(k) === 'background' ? k.tasks : 0), 0);
  const parts = [['{n} working', busy], ['{n} question(s)', questions], ['{n} waiting for permission', ask - questions], ['{n} with an error', errors], ['{n} background task(s) running', background]]
    .filter(([, n]) => n > 0);
  if (PLAN_TEXT[g.plan]) parts.push([PLAN_TEXT[g.plan], g.plan_failed || 0]);
  const ranked = [[ask && questions, 'question'], [ask, 'permission'], [errors, 'error'], [busy || g.plan === 'running', 'busy'], [background && g.plan !== 'waiting', 'background']];
  const mark = ranked.find(([n]) => n > 0)?.[1] || PLAN_MARK[g.plan] || null;
  return mark ? { mark, parts } : null;
}
