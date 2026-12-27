// Re-checks a message that is sent later than it was written (restored queue, send-later): the sender must still exist
// and be active, the role must still allow it, and the message runs at the LOWEST of the permission level and machine
// rules at planning time and at sending time, so waiting can never raise what a message may do. A permanent rule counts for
// every chat and cannot be taken from this one, so a message from before a new one is not sent (#800). The chat is only brought
// down when it is the turn of the message (entry.held in lib/agent/turn.js): a turn that still runs keeps its level.
import { db, event } from './db.js';
import { byName } from './users.js';
import { LEVELS, LEVELTEXT, fixedFor, levelOf, normalRules, rulesOf, sameRules } from './agent/rules.js';
import { lowerAccess } from './agent/approvals.js';
import { listPrefixRules, removePrefixRule } from './agent/approvals-prefix.js';
import { ownedBy } from './agent/chats.js';
import { keepV } from './agent/messages.js';
import { tk as tt } from './text.js';

const RULE_RANK = { read: 1, free: 2 }; // no rule (= ask) ranks 0

// What the sender may do now: level and machine rules of the chat at this moment. `by` = web user name (null = internal send).
export function snapshot(id, by) {
  const u = by ? byName(db, by) : null;
  return { by: by || null, role: u?.role || null, level: levelOf(id) || 'read', rules: rulesOf(id), prefixes: listPrefixRules(id).map((r) => r.id), fixed: fixedFor(id) };
}

const lowerLevel = (a, b) => (LEVELS.indexOf(a) <= LEVELS.indexOf(b) ? a : b);
function lowerRules(a, b) {
  const out = {};
  for (const [m, kind] of Object.entries(normalRules(a))) {
    const other = normalRules(b)[m];
    const low = (RULE_RANK[other] || 0) < RULE_RANK[kind] ? other : kind;
    if (low) out[m] = low;
  }
  return out;
}

// → { ok: true, level, rules, lowered } or { ok: false, reason }. Pure check; apply() writes the lowered state.
export function check(id, snap) {
  const current = levelOf(id);
  if (!current) return { ok: false, reason: 'the chat no longer exists' };
  let role = null, userId = null;
  if (snap?.by) {
    const u = byName(db, snap.by);
    if (!u) return { ok: false, reason: `user ${snap.by} no longer exists` };
    if (u.disabled) return { ok: false, reason: `user ${snap.by} is disabled` };
    role = u.role; userId = u.id;
    if (role !== 'admin' && !ownedBy(id, userId)) return { ok: false, reason: `user ${snap.by} no longer has access to this chat` };
  }
  const level = snap ? lowerLevel(snap.level, current) : current;
  const rules = snap ? lowerRules(snap.rules, rulesOf(id)) : rulesOf(id);
  // A role without the admin right may not work in a chat that is free (Everything free or a 'free' machine rule).
  if (snap?.by && role !== 'admin' && (level === 'all' || Object.values(rules).includes('free'))) {
    return { ok: false, reason: `the role of ${snap.by} no longer allows working in a chat that is on Everything free` };
  }
  const freed = Array.isArray(snap?.fixed) && level !== 'all' && level !== 'plan' ? fixedFor(id).filter((m) => !snap.fixed.includes(m) && rules[m] !== 'free') : [];
  if (freed.length) return { ok: false, reason: `a permanent rule was made after it was written (${freed.join(', ')}); send it again if it may use that rule` };
  // "Always allow" prefix rules made after the planning do not count for this message either.
  const added = Array.isArray(snap?.prefixes) ? listPrefixRules(id).map((r) => r.id).filter((r) => !snap.prefixes.includes(r)) : [];
  const lowered = level !== current || !sameRules(rules, rulesOf(id)) || added.length > 0;
  return { ok: true, level, rules, added, lowered };
}

// Brings the chat down to the checked level and rules (never up) and says so in the chat.
export function apply(id, res) {
  if (!res.ok || !res.lowered) return;
  lowerAccess(id, res.level, res.rules);
  for (const rule of res.added || []) removePrefixRule(id, rule);
  keepV(id, 'system', tt('A message that was held back runs with the lower permissions of the moment it was planned. This chat stays on them until you change them: {l}', { l: tt(LEVELTEXT[res.level]) }));
}

// The turn of a held-back message starts: check once more, then lower. Throws when it may not be sent any more.
export function lowerFor(id, snap) {
  const res = check(id, snap);
  if (!res.ok) throw new Error(res.reason);
  apply(id, res);
}

// Takes the next message from a queue. A held-back one that may not be sent any more is dropped with a line in the chat.
export function takeNext(id, queue) {
  for (let entry = queue.shift(); entry; entry = queue.shift()) {
    const res = entry.held ? check(id, entry.snap) : null;
    if (!res || res.ok) return entry;
    refuse(id, res.reason);
    event('chat', `Chat ${id}: queued message dropped (${res.reason})`);
  }
  return null;
}

// Tells the chat why a held-back message was not sent.
export function refuse(id, reason) {
  keepV(id, 'system', tt('A held-back message was not sent: {r}', { r: reason }));
}
