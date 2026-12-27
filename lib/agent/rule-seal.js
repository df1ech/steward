// The server's own copy of what frees actions (#302): level and machine rules per chat, prefix rules, fixed rules.
// They are stored in steward.db, a file of the OS user the CLI runs as, so any local command could rewrite them there.
// Every decision compares the file with this copy. A difference means that another process wrote it: the chat goes back
// to Strict (a chat in plan mode stays in plan mode) or the fixed rules are dropped, in the file too so that a restart
// does not pick the change up, and it is reported. A chat row that Steward did not make itself counts as Strict (#659).
// Every CHECK_MS and at a stop everything is compared, so that a restart does not take over a change nobody asked about yet.
// Not seen: a change made while the server is not running, or less than CHECK_MS before a crash or a kill -9 (#656).
// Off until sealPermissions(), which server.js calls at the start; without it the file is simply believed.
import { db, event, setting, setSetting } from '../db.js';
import { logger } from '../log.js';
import { emit } from './events.js';

const log = logger('rule-seal');
export const CHECK_MS = 30_000;
const NO_RULES = '{}';
let on = false;
/** @type {Map<string, { level: string, rules: string }>} */
const chats = new Map(); // chat id → the texts as Steward stored them
/** @type {Map<string, Set<string>>} */
const prefixes = new Map(); // chat id → its prefix rules (prefixKey)
let fixed = '[]';
/** @type {string[] | null} */
let batch = null; // the changes a running checkAll() found: one notification for all of them
/** @type {((change: { conversation: string | null, text: string, notify: boolean }) => void) | null} */
let listener = null;
// Called once per detected change, after the event was written; conversation null = the fixed rules, or the changes that one
// checkAll() found together. notify: this one is to reach the user outside the chat too.
export const onTamper = (fn) => { listener = fn; };

const chatRow = (id) => db.prepare('SELECT level, rules FROM conversations WHERE id = ?').get(id);
const prefixRows = (id) => db.prepare('SELECT id, machine, prefix FROM approval_prefix_rules WHERE conversation = ? ORDER BY id').all(id);
const prefixKey = (r) => JSON.stringify([r.machine, r.prefix]);
const fixedText = () => JSON.stringify(setting('fixed_rules') ?? []);

// Take over what is stored now and compare from here on.
export function sealPermissions() {
  on = true;
  chats.clear();
  prefixes.clear();
  for (const { id, level, rules } of db.prepare('SELECT id, level, rules FROM conversations').all()) chats.set(id, { level, rules });
  for (const r of db.prepare('SELECT conversation, machine, prefix FROM approval_prefix_rules').all()) notePrefix(r.conversation, r);
  fixed = fixedText();
}

function report(conversation, text, details) {
  event('security', text, { ...(conversation ? { conversation } : {}), ...details });
  batch?.push(text);
  listener?.({ conversation, text, notify: batch === null });
}

function backToStrict(id, what, known, found) {
  const strict = { level: known?.level === 'plan' ? 'plan' : 'ask', rules: NO_RULES };
  chats.set(id, strict); // before the writes: when one fails, the next decision finds the difference again
  prefixes.delete(id);
  db.prepare('UPDATE conversations SET level = ?, rules = ? WHERE id = ?').run(strict.level, strict.rules, id);
  db.prepare('DELETE FROM approval_prefix_rules WHERE conversation = ?').run(id);
  emit('level', { conversation: id, level: strict.level });
  emit('rules', { conversation: id, rules: {} });
  report(id, `Chat ${id}: ${what} outside Steward; back to ${strict.level === 'plan' ? 'plan mode' : 'Strict'} without rules`, { known: known ?? null, found });
  return strict;
}

// A row in the file → the permissions that count. Every place in lib/ that makes a chat calls noteChat(), so a row that is
// not known was put there by another process: it is only believed when it frees nothing.
const freesNothing = ({ level, rules }) => (level === 'ask' || level === 'plan') && (rules ?? NO_RULES) === NO_RULES;
function compared(id, row) {
  const known = chats.get(id);
  if (!known) {
    if (!freesNothing(row)) return backToStrict(id, 'row made', null, row);
    chats.set(id, row);
    return row;
  }
  return known.level === row.level && known.rules === row.rules ? row : backToStrict(id, 'level or rules changed', known, row);
}
// → { level, rules } of a chat (rules as stored text), undefined for an unknown chat. The copy of a row that is gone stays:
// when it comes back it is compared. Only forgetChat() drops it.
export function chatPermissions(id) {
  const row = chatRow(id);
  return on && row ? compared(id, row) : row;
}
// Steward itself deleted a chat.
export function forgetChat(id) {
  chats.delete(id);
  prefixes.delete(id);
}
// Steward itself stored a new level or new rules (as text), or made a new chat ({}).
export function noteChat(id, change = {}) {
  if (!on) return;
  const now = chats.get(id) ?? chatRow(id);
  if (now) chats.set(id, { level: now.level, rules: now.rules, ...change });
}

// → the prefix rules of a chat: [{ id, machine, prefix }].
export function prefixRules(id) {
  const rows = prefixRows(id);
  if (!on) return rows;
  const known = prefixes.get(id) ?? new Set();
  if (rows.length === known.size && rows.every((r) => known.has(prefixKey(r)))) return rows;
  if (!chatRow(id)) return rows; // the chat itself is gone, and its rules with it
  backToStrict(id, 'prefix rules changed', chats.get(id), rows);
  return [];
}
// Steward itself stored a prefix rule { machine, prefix } …
export function notePrefix(id, rule) {
  if (!on) return;
  if (!prefixes.has(id)) prefixes.set(id, new Set());
  prefixes.get(id).add(prefixKey(rule));
}
// … or removed some: what is left counts.
export function notePrefixesLeft(id) {
  if (on) prefixes.set(id, new Set(prefixRows(id).map(prefixKey)));
}

// → the fixed rules: machine names.
export function fixedMachines() {
  const now = fixedText();
  if (on && now !== fixed) {
    const [known, found] = [JSON.parse(fixed), JSON.parse(now)];
    storeFixed([]);
    emit('fixed-rules', { rules: [] });
    report(null, 'Permanent rules changed outside Steward; all of them dropped', { known, found });
    return [];
  }
  const r = JSON.parse(now);
  return Array.isArray(r) ? r : [];
}
export function storeFixed(rules) {
  fixed = JSON.stringify(rules);
  setSetting('fixed_rules', rules);
}

// Compares everything at once, also what no decision asked for. Never throws: one chat that fails leaves the others checked.
export function checkAll() {
  if (!on) return;
  const attempt = (check) => { try { check(); } catch (err) { log.error('checking the levels and rules failed', { err }); } };
  /** @type {string[]} */
  const found = [];
  batch = found;
  attempt(fixedMachines);
  attempt(() => { // no transaction around it: one that reads first cannot write any more after another process wrote
    const rows = db.prepare('SELECT id, level, rules FROM conversations').all();
    for (const { id, ...row } of rows) attempt(() => compared(id, row));
    const withPrefixes = new Set([...prefixes.keys(), ...db.prepare('SELECT DISTINCT conversation FROM approval_prefix_rules').all().map((r) => r.conversation)]);
    for (const { id } of rows) if (withPrefixes.has(id)) attempt(() => prefixRules(id));
  });
  batch = null;
  if (found.length) attempt(() => listener?.({ conversation: null, text: found.length > 1 ? `${found[0]} (and ${found.length - 1} more such changes)` : found[0], notify: true }));
}
