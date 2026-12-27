// The items of a work plan and the access (permission level and machine rules) of its main chat:
// - an item that starts takes over the access of the main chat (startAccess);
// - the sub-chats of items that have ended follow only what makes them stricter;
// - a level the user chooses in the main chat reaches the running items too, also when it is stricter or when the main
//   chat already had it; rules withdrawn there are withdrawn from the running items (more freedom through a rule is not
//   passed on: the item asks and the user answers);
// - plan mode, the end of plan mode by approving a plan and an automatic lowering (lib/send-guard.js) are about the main
//   chat itself: the running items keep what they have and a line in the main chat says so;
// - Everything free as the answer to a question of an item counts for all items of the plan (#308), not for the main chat
//   (#740): it keeps its own level. The grant holds until the user chooses another level there or the plan ends.
// A level or rule set in a sub-chat in any other way stays in that sub-chat.
import { event } from '../db.js';
import { fill, tk } from '../text.js';
import { listPrefixRules, removePrefixRule } from '../agent/approvals-prefix.js';
import { LEVELS, LEVELTEXT, RULEKINDS, accessOf, levelOf, rulesOf, setRules } from '../agent/rules.js';

const rank = (level) => LEVELS.indexOf(level);
const ruleRank = (kind) => RULEKINDS.indexOf(kind); // no rule = -1
const inOrder = (rules) => JSON.stringify(Object.entries(rules).sort(([a], [b]) => (a < b ? -1 : 1)));
const sameRules = (a, b) => inOrder(a) === inOrder(b);
const sameAccess = (a, b) => a.level === b.level && sameRules(a.rules, b.rules);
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
  // Sub-chats of items that have ended: the CLI may still work there (a finished background task). They only ever get
  // stricter (#741).
  const finished = (run) => {
    const busy = new Set(run.slots.map((s) => s.sub));
    return [...new Map((run.results || []).filter((r) => r.sub && !busy.has(r.sub) && levelOf(r.sub)).map((r) => [r.sub, { sub: r.sub, current: r.number }])).values()];
  };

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
    const looser = finished(run).filter((s) => rank(levelOf(s.sub)) > rank(level) || (level === 'ask' && hasRules(s.sub)));
    const also = each(run, looser, (sub) => h.agent.setLevel(sub, level, { by }));
    if (also.length) say(run, tk('ℹ the stricter permission level also applies to finished item {n}: {l}', { n: numbers(also), l: levelV(level) }));
  }

  // Machines whose rule in the main chat was lowered or removed: at most the new rule there for the running items.
  function followWithdrawal(run, before, now) {
    const lowered = Object.keys(before).filter((m) => ruleRank(now[m]) < ruleRank(before[m]));
    const next = (rules) => Object.fromEntries(Object.entries(rules)
      .map(([m, kind]) => [m, lowered.includes(m) && ruleRank(now[m]) < ruleRank(kind) ? now[m] : kind]).filter(([, kind]) => kind));
    const behind = (list) => list.filter((s) => JSON.stringify(next(rulesOf(s.sub))) !== JSON.stringify(rulesOf(s.sub)));
    const withdraw = (sub) => {
      setRules(sub, next(rulesOf(sub)));
      const v = tk('Machine rules withdrawn in the main chat of the work plan: {m}', { m: lowered.join(', ') });
      h.report(sub, fill(v), { translate: v });
      event('permission', `Chat ${sub}: machine rules withdrawn with the main chat (${lowered.join(', ')})`);
    };
    const done = each(run, behind(running(run)), withdraw);
    if (done.length) say(run, tk('ℹ the machine rules withdrawn here are also withdrawn from running item {n}: {m}', { n: numbers(done), m: lowered.join(', ') }));
    const also = each(run, behind(finished(run)), withdraw);
    if (also.length) say(run, tk('ℹ the machine rules withdrawn here are also withdrawn from finished item {n}: {m}', { n: numbers(also), m: lowered.join(', ') }));
  }
  function followCleared(run, by) {
    const clear = (list) => each(run, list.filter((s) => hasRules(s.sub)), (sub) => h.agent.clearRules(sub, by));
    const done = clear(running(run));
    if (done.length) say(run, tk('ℹ the machine rules of running item {n} are cleared too', { n: numbers(done) }));
    const also = clear(finished(run));
    if (also.length) say(run, tk('ℹ the machine rules of finished item {n} are cleared too', { n: numbers(also) }));
  }

  // The main chat changed for itself only. Says what the items go on with, unless all of them ask for everything.
  function sayKept(run) {
    const parts = running(run).sort((a, b) => a.current - b.current).map((s) => ({ n: String(s.current), level: levelOf(s.sub), rules: hasRules(s.sub) }));
    const later = startAccess(run);
    if (parts.every((p) => p.level === 'ask' && !p.rules) && later.level === 'ask') return;
    const items = joinV([...parts.map((p) => tk('item {n}: {l}', { n: p.n, l: levelV(p.level) })), tk('items that start later: {l}', { l: levelV(later.level) })]);
    say(run, tk('ℹ this changes only this chat, not the items of the work plan: {i}. Choose a permission level here to change them too.', { i: items }));
  }

  // What later items get while it differs from the main chat (run.itemAccess), or null when they follow it again.
  function keptAccess(run, { cause, previous, level }) {
    const now = accessOf(run.parent), before = startAccess(run, previous);
    // Everything free given to the items (#740) outlives a change of rules, plan mode and an automatic lowering.
    const granted = !!run.itemAccess?.granted && (!level || level === 'plan' || cause === 'plan' || cause === 'held');
    if (!granted && cause !== 'held' && now.level !== 'plan') return null;
    // A rule the user changes during plan mode counts for the items that start later as well.
    const rules = cause === 'held' || level ? before.rules : now.rules;
    return { level: before.level, rules, main: now, ...(granted ? { granted } : {}) };
  }

  /** @param {any} run @param {import('../agent/approvals.js').AccessChange} change */
  function mainChanged(run, { cause, previous, level, cleared, by = null }) {
    run.itemAccess = keptAccess(run, { cause, previous, level });
    if (cleared) followCleared(run, by);
    else if (!level && cause !== 'held') followWithdrawal(run, previous.rules, accessOf(run.parent).rules);
    if (cause === 'plan' || cause === 'held' || level === 'plan') sayKept(run);
    else if (level) followLevel(run, level, by);
    h.keepRun(run);
  }

  // A chat that belongs to a user without the admin role never gets Everything free through one of its items: the user
  // could then no longer work in it (lib/roles.js).
  const forWholePlan = (run) => h.agent.ownerRole(run.parent) !== 'user';
  function granted(run, slot, by) {
    if (!forWholePlan(run) || levelOf(run.parent) === 'all') return;
    say(run, tk('ℹ item {n} got Everything free in its sub-chat ({u}): it now applies to all items of the work plan, not to this chat', { n: slot.current, u: by || '?' }));
    // Only the items change: the main chat keeps its own level, so nothing is left of this after the plan.
    run.itemAccess = { ...startAccess(run), level: 'all', main: accessOf(run.parent), granted: true };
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
  // sub-chat, and it never runs looser than a fresh one would. The sub-chat says what changed (#756): the user may have
  // taken its rules away on purpose.
  function reuse(run, sub) {
    const { level, rules } = startAccess(run);
    if (rank(levelOf(sub)) > rank(level)) h.agent.setLevel(sub, level);
    const prefixes = listPrefixRules(sub);
    if (prefixes.length) {
      for (const { id } of prefixes) removePrefixRule(sub, id);
      const v = tk('Prefix rules given for the item before this one are removed: {p}', { p: prefixes.map((r) => `${r.prefix} (${r.machine})`).join(', ') });
      h.report(sub, fill(v), { translate: v });
    }
    if (sameRules(rulesOf(sub), rules)) return;
    setRules(sub, rules);
    const list = Object.entries(rules).map(([m, kind]) => tk(kind === 'free' ? '{m}: everything' : '{m}: read-only', { m }));
    const v = list.length ? tk('Machine rules for the next item, taken from the main chat of the work plan: {r}', { r: joinV(list) }) : tk('The next item starts without machine rules, like the main chat of the work plan');
    h.report(sub, fill(v), { translate: v });
    event('permission', `Chat ${sub}: machine rules of the main chat set for the next item (${Object.entries(rules).map(([m, kind]) => `${m}: ${kind}`).join(', ') || 'none'})`);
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
