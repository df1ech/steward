// The items of a work plan and the access (permission level and machine rules) of its main chat:
// - an item that starts takes over the access of the main chat (startAccess);
// - a level the user chooses in the main chat reaches the running items too, also when it is stricter or when the main
//   chat already had it; rules withdrawn there are withdrawn from the running items (more freedom through a rule is not
//   passed on: the item asks and the user answers);
// - plan mode, the end of plan mode by approving a plan and an automatic lowering (lib/send-guard.js) are about the main
//   chat itself: the running items keep what they have and a line in the main chat says so;
// - Everything free as the answer to a question of an item counts for the whole plan (#308): the main chat takes it over.
// A level or rule set in a sub-chat in any other way stays in that sub-chat.
import { event } from '../db.js';
import { fill, tk } from '../text.js';
import { listPrefixRules } from '../agent/approvals-prefix.js';
import { LEVELS, LEVELTEXT, RULEKINDS, accessOf, levelOf, rulesOf, setRules } from '../agent/rules.js';

const rank = (level) => LEVELS.indexOf(level);
const ruleRank = (kind) => RULEKINDS.indexOf(kind); // no rule = -1
const sameAccess = (a, b) => a.level === b.level && JSON.stringify(a.rules) === JSON.stringify(b.rules);
const levelV = (level) => tk(LEVELTEXT[level]);
const joinV = (parts) => parts.reduce((acc, p) => (acc ? tk('{a}, {b}', { a: acc, b: p }) : p), null);
const numbers = (slots) => slots.map((s) => s.current).sort((a, b) => a - b).join(', ');
const hasRules = (id) => Object.keys(rulesOf(id)).length > 0 || listPrefixRules(id).length > 0;

// The access an item gets when it starts now. run.itemAccess holds it while the main chat is in plan mode or was lowered
// automatically; it only counts as long as the main chat still has the access it had then (main).
export function startAccess(run, main = accessOf(run.parent)) {
  const kept = run.itemAccess;
  if (kept && sameAccess(kept.main, main)) return { level: kept.level, rules: kept.rules };
  return { level: main.level === 'plan' ? 'ask' : main.level, rules: main.rules }; // an item in plan mode could do nothing
}

export function createItemAccess(h) {
  const say = (run, v) => h.report(run.parent, fill(v), { translate: v });
  const running = (run) => run.slots.filter((s) => s.sub && levelOf(s.sub));

  // One item at a time: an error in one sub-chat must not keep the others from following.
  function each(run, slots, change) {
    return slots.filter((s) => {
      try { change(s.sub); return true; } catch (e) {
        event('error', `Work plan ${run.name}: the access of item ${s.current} was not changed: ${e.message}`);
        say(run, tk('⚠ Running item {n} did not take over the new permissions: {r}', { n: s.current, r: e.message }));
        return false;
      }
    });
  }

  function followLevel(run, level, by) {
    const behind = running(run).filter((s) => levelOf(s.sub) !== level || (level === 'ask' && hasRules(s.sub)));
    const done = each(run, behind, (sub) => h.agent.setLevel(sub, level, { by }));
    if (done.length) say(run, tk('ℹ the permission level also applies to running item {n}: {l}', { n: numbers(done), l: levelV(level) }));
  }

  // Machines whose rule in the main chat was lowered or removed: at most the new rule there for the running items.
  function followWithdrawal(run, before, now) {
    const lowered = Object.keys(before).filter((m) => ruleRank(now[m]) < ruleRank(before[m]));
    const next = (rules) => Object.fromEntries(Object.entries(rules)
      .map(([m, kind]) => [m, lowered.includes(m) && ruleRank(now[m]) < ruleRank(kind) ? now[m] : kind]).filter(([, kind]) => kind));
    const behind = running(run).filter((s) => JSON.stringify(next(rulesOf(s.sub))) !== JSON.stringify(rulesOf(s.sub)));
    const done = each(run, behind, (sub) => {
      setRules(sub, next(rulesOf(sub)));
      const v = tk('Machine rules withdrawn in the main chat of the work plan: {m}', { m: lowered.join(', ') });
      h.report(sub, fill(v), { translate: v });
      event('permission', `Chat ${sub}: machine rules withdrawn with the main chat (${lowered.join(', ')})`);
    });
    if (done.length) say(run, tk('ℹ the machine rules withdrawn here are also withdrawn from running item {n}: {m}', { n: numbers(done), m: lowered.join(', ') }));
  }
  function followCleared(run, by) {
    const done = each(run, running(run).filter((s) => hasRules(s.sub)), (sub) => h.agent.clearRules(sub, by));
    if (done.length) say(run, tk('ℹ the machine rules of running item {n} are cleared too', { n: numbers(done) }));
  }

  // The main chat changed for itself only. Says what the items go on with, unless all of them ask for everything.
  function sayKept(run) {
    const parts = running(run).sort((a, b) => a.current - b.current).map((s) => ({ n: String(s.current), level: levelOf(s.sub), rules: hasRules(s.sub) }));
    const later = startAccess(run);
    if (parts.every((p) => p.level === 'ask' && !p.rules) && later.level === 'ask') return;
    const items = joinV([...parts.map((p) => tk('item {n}: {l}', { n: p.n, l: levelV(p.level) })), tk('items that start later: {l}', { l: levelV(later.level) })]);
    say(run, tk('ℹ this changes only this chat, not the items of the work plan: {i}. Choose a permission level here to change them too.', { i: items }));
  }

  /** @param {any} run @param {import('../agent/approvals.js').AccessChange} change */
  function mainChanged(run, { cause, previous, level, cleared, by = null }) {
    const now = accessOf(run.parent), before = startAccess(run, previous);
    const aside = cause === 'held' || now.level === 'plan';
    // A rule the user changes during plan mode counts for the items that start later as well.
    const rules = cause === 'held' || level ? before.rules : now.rules;
    run.itemAccess = aside ? { level: before.level, rules, main: now } : null;
    if (cleared) followCleared(run, by);
    else if (!level && cause !== 'held') followWithdrawal(run, previous.rules, now.rules);
    if (cause === 'plan' || cause === 'held' || level === 'plan') sayKept(run);
    else if (level) followLevel(run, level, by);
    h.keepRun(run);
  }

  // A chat that belongs to a user without the admin role never gets Everything free through one of its items: the user
  // could then no longer work in it (lib/roles.js).
  const forWholePlan = (run) => h.agent.ownerRole(run.parent) !== 'user';
  function granted(run, slot, by) {
    if (!forWholePlan(run) || levelOf(run.parent) === 'all') return;
    say(run, tk('ℹ item {n} got Everything free in its sub-chat ({u}): it now applies to the whole work plan', { n: slot.current, u: by || '?' }));
    if (levelOf(run.parent) !== 'plan') { h.agent.setLevel(run.parent, 'all', { by }); return; }
    // The main chat stays in plan mode; only its items change.
    run.itemAccess = { ...startAccess(run), level: 'all', main: accessOf(run.parent) };
    followLevel(run, 'all', by);
    h.keepRun(run);
  }

  /** @param {string} id @param {import('../agent/approvals.js').AccessChange} change */
  function changed(id, change) {
    const run = h.runs.get(id);
    if (run) { mainChanged(run, change); return; }
    if (change.cause !== 'grant') return;
    const { run: plan, slot } = h.ofSub(id);
    if (plan) granted(plan, slot, change.by);
  }

  // A bundled item goes on in the sub-chat of the item before it: the rules of the main chat apply as in a fresh
  // sub-chat, and it never runs looser than a fresh one would.
  function reuse(run, sub) {
    const { level, rules } = startAccess(run);
    if (rank(levelOf(sub)) > rank(level)) h.agent.setLevel(sub, level);
    setRules(sub, rules);
  }

  // For the permission dialog: the plan for which "everything free" is given in this chat, or null.
  function planOfGrant(id) {
    const own = h.runs.get(id);
    if (own) return { name: own.name };
    const { run, slot } = h.ofSub(id);
    return run && forWholePlan(run) ? { name: run.name, point: slot.current } : null;
  }
  return { changed, reuse, planOfGrant };
}
