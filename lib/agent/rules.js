// Permission levels and per-machine rules of a chat.
import { db } from '../db.js';
import { onlyReadOnMachine, isUncertain } from '../target.js';
import { emit } from './events.js';
import { chatPermissions, fixedMachines, noteChat, storeFixed } from './rule-seal.js';

// The permission level of a chat (undefined for an unknown chat).
export const levelOf = (id) => chatPermissions(id)?.level;
export function storeLevel(id, level) {
  chatPermissions(id); // a change by another process is reported, not covered up by this one
  db.prepare('UPDATE conversations SET level = ? WHERE id = ?').run(level, id);
  noteChat(id, { level });
}
// Chat on Everything free or with a 'free' machine rule: only admins may work in it (lib/roles.js).
export function isOpen(id) {
  return levelOf(id) === 'all' || Object.values(rulesOf(id)).includes('free');
}
// Role of the account that owns the chat (subchats and forks inherit the owner); undefined for a chat without an owner.
export const ownerRole = (id) => db.prepare('SELECT g.role FROM conversations c JOIN users g ON g.id = c.owner_user_id WHERE c.id = ?').get(id)?.role;
export const ownedByAdmin = (id) => ownerRole(id) === 'admin';
export const LEVELS = ['plan', 'ask', 'read', 'all'];
// Rules per chat: machines on which actions are allowed without asking, chosen in the permission dialog
// ("always allow on this machine"). An unknown target machine never counts; back to 'ask' clears the rules.
// A rule set is an object { machine: 'read'|'free' }. Older rows hold a list of machine names, which counts as 'free';
// such a row is converted at the next change.
export const RULEKINDS = ['read', 'free'];
export function normalRules(r) {
  if (Array.isArray(r)) return Object.fromEntries(r.filter((m) => typeof m === 'string' && m).map((m) => [m, 'free']));
  if (!r || typeof r !== 'object') return {};
  return Object.fromEntries(Object.entries(r).filter(([m, s]) => m && RULEKINDS.includes(s)));
}
export function rulesOf(id) {
  try { return normalRules(JSON.parse(chatPermissions(id)?.rules || '{}')); } catch { return {}; /* unreadable rules count as none */ }
}
export const share = (machine) => String(machine).split(' + ');
// An uncertain target (internet host, not in the list, script, variable) never gets a rule; see isUncertain in lib/target.js.
export const adjustable = (machine) => !!machine && !isUncertain(machine);
// Fixed rules apply in ALL chats (setting 'fixed_rules', managed on the settings page).
export const fixedRules = fixedMachines;
// Every machine involved must be free (fixed rule or 'free'), or be on 'read' while the action only reads.
export const ruleFits = (id, machine, tool, input) => {
  if (!adjustable(machine)) return false;
  const r = rulesOf(id), fixed = fixedRules();
  const read = () => tool !== undefined && onlyReadOnMachine(tool, input);
  return share(machine).every((m) => fixed.includes(m) || r[m] === 'free' || (r[m] === 'read' && read()));
};
export function ruleText(id, machine) {
  const r = rulesOf(id), fixed = fixedRules();
  return share(machine).some((m) => r[m] === 'read' && !fixed.includes(m)) ? 'read-only' : 'all';
}
export const fixedRuleFits = (machine) => adjustable(machine) && share(machine).every((m) => fixedRules().includes(m));
export function setRules(id, rules) {
  rules = normalRules(rules);
  chatPermissions(id);
  db.prepare('UPDATE conversations SET rules = ? WHERE id = ?').run(JSON.stringify(rules), id);
  noteChat(id, { rules: JSON.stringify(rules) });
  emit('rules', { conversation: id, rules });
}
// What a chat may do without asking: its level and machine rules together.
export const accessOf = (id) => ({ level: levelOf(id), rules: rulesOf(id) });

// Change fixed rules (only removing from the settings page; adding goes via the permission dialog).
export function setFixedRules(rules) {
  storeFixed(rules);
  emit('fixed-rules', { rules });
}
// Text of a permission level in the system line of a chat.
export const LEVELTEXT = { plan: 'plan (look first and present a plan)', ask: 'strict (ask for everything)', read: 'read-only actions free', all: 'EVERYTHING FREE (ask nothing)' };
