// Narrow "always allow" rules per command prefix (#83): in one chat, a Bash command on one machine that starts with
// the given words runs without asking. Deliberately much narrower than a machine rule: a prefix rule only ever frees
// a command that the existing read-only analysis (lib/target/reads.js) already judges as reading, and the command
// text may not contain anything that chains, substitutes, redirects or re-enters a shell. The prefix alone is never
// trusted: `git` + `--output=x` is still writing, so the whole command must pass both checks every time.
import { db, event } from '../db.js';
import { onlyReadOnMachine } from '../target.js';
import { parse, baseName, SHELL, INTERPRETER, sshShare } from '../target/shell.js';
import { adjustable, rulesOf } from './rules.js';
import { notePrefix, notePrefixesLeft, prefixRules } from './rule-seal.js';
import './schema.js';

db.exec(`
CREATE TABLE IF NOT EXISTS approval_prefix_rules (
  id INTEGER PRIMARY KEY, conversation TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  machine TEXT NOT NULL, prefix TEXT NOT NULL, created INTEGER NOT NULL, created_by TEXT,
  UNIQUE (conversation, machine, prefix));
`);

const PREFIX_MAX_WORDS = 6;
const PREFIX_MAX_CHARS = 200;
const COMMAND_MAX_CHARS = 2000;
// Anything that chains commands, substitutes, expands, redirects (also here-docs and process substitution), escapes
// or groups. Checked on the raw text, so a quoted ';' (e.g. for a remote shell behind ssh) also refuses the rule.
const RAW_FORBIDDEN = /[\n\r;&|`<>$\\(){}]/;
// Words in command position that run another command or a shell, or change who runs it. A prefix rule never applies
// through them, whatever comes after (sh -c, eval, xargs, sudo, env, timeout …).
const REENTRANT = new Set(['eval', 'exec', 'source', '.', 'xargs', 'sudo', 'doas', 'su', 'runuser', 'pkexec', 'env',
  'command', 'builtin', 'nohup', 'time', 'timeout', 'nice', 'ionice', 'stdbuf', 'setsid', 'chrt', 'taskset', 'unbuffer',
  'watch', 'parallel', 'script', 'flock', 'chroot', 'nsenter', 'unshare', 'busybox', 'sshpass', 'expect', 'then', 'do',
  'if', 'while', 'until', '!', 'trap']);
// Options that make find (and friends) run or write something, anywhere in the command.
const RUNNING_OPTION = /^-(exec|execdir|ok|okdir|delete|fprint0?|fprintf|fls)$/;
const PREFIX_WORD = /^[\w./:=@%+,~^-]+$/;

const SKIP = (why) => ({ ok: false, why });

// The words of one simple command, or a refusal reason. Everything here is about the TEXT; the read-only analysis
// comes on top in allowedByPrefix().
export function commandWords(command) {
  const c = String(command ?? '');
  if (!c.trim() || c.length > COMMAND_MAX_CHARS) return SKIP('empty or too long');
  if (RAW_FORBIDDEN.test(c)) return SKIP('chaining, substitution, expansion or redirection');
  const parts = /** @type {string[][] & { open?: boolean }} */ (parse(c));
  if (parts.open || parts.length !== 1) return SKIP('not one simple command');
  const words = parts[0];
  for (const w of commandPositions(words)) {
    if (/^\w+=/.test(w)) return SKIP('leading assignment'); // nosemgrep: regex_dos — anchored, on one shell word
    const b = baseName(w);
    if (REENTRANT.has(b) || SHELL.test(b) || INTERPRETER.test(b)) return SKIP(`re-entering command: ${b}`);
  }
  if (words.some((w) => RUNNING_OPTION.test(w))) return SKIP('option that runs or writes');
  return { ok: true, words };
}

// The words that a shell runs as a command: the first one, and behind ssh the first word of the remote command.
function commandPositions(words) {
  const at = [words[0]];
  if (baseName(words[0]) === 'ssh') {
    const { rest } = sshShare(words.slice(1));
    if (rest.length) at.push(rest[0]);
  }
  return at;
}

export function prefixWords(prefix) {
  const p = String(prefix ?? '').trim();
  if (!p || p.length > PREFIX_MAX_CHARS) return null;
  const words = p.split(/\s+/);
  if (words.length > PREFIX_MAX_WORDS || !words.every((w) => PREFIX_WORD.test(w))) return null;
  return words;
}

// Token boundary: `git status` matches `git status -s`, never `git statusx`.
const startsWithWords = (words, pre) => pre.length <= words.length && pre.every((x, i) => words[i] === x);

// Can a prefix rule apply to this action at all? Only Bash, one certain machine without a read-only rule (there the
// user chose read-only on purpose; a prefix rule would add nothing but confusion), and a command that reads.
export function eligible(conversation, tool, input, machine) {
  if (tool !== 'Bash') return SKIP('only shell commands');
  if (!adjustable(machine) || String(machine).includes(' + ')) return SKIP('uncertain or more than one machine');
  if (rulesOf(conversation)[machine] === 'read') return SKIP('machine has a read-only rule');
  const cw = commandWords(input?.command);
  if (!cw.ok) return cw;
  if (!onlyReadOnMachine('Bash', input)) return SKIP('the command does not only read');
  return cw;
}

const rulesFor = (conversation, machine) => prefixRules(conversation).filter((r) => r.machine === machine);

// → the matching rule { id, prefix } or null.
export function allowedByPrefix(conversation, tool, input, machine) {
  const e = eligible(conversation, tool, input, machine);
  if (!e.ok) return null;
  for (const r of rulesFor(conversation, machine)) {
    const pre = prefixWords(r.prefix);
    if (pre && startsWithWords(e.words, pre)) return r;
  }
  return null;
}

// The prefix the dialog proposes: the command word plus a sub-command (git status, systemctl status) or, behind
// ssh, up to the remote command word. null = no prefix rule possible for this action.
export function proposePrefix(conversation, tool, input, machine) {
  const e = eligible(conversation, tool, input, machine);
  if (!e.ok) return null;
  const w = e.words;
  let n = 1;
  if (baseName(w[0]) === 'ssh') n = w.length - sshShare(w.slice(1)).rest.length + 1;
  if (w[n] && /^[a-z][\w-]*$/.test(w[n])) n++;
  const words = w.slice(0, n);
  return prefixWords(words.join(' ')) ? words.join(' ') : null;
}

// Store a rule for a pending request. The prefix (proposed or edited by the user) must be a word prefix of the
// command of that very request, and the request itself must be eligible: so a rule can never be wider than
// something the user saw and approved.
export function addPrefixRule(conversation, request, prefix, by = null) {
  const e = eligible(conversation, request.tool, request.input, request.machine);
  if (!e.ok) throw new Error(`No prefix rule possible: ${e.why}.`);
  const pre = prefixWords(prefix);
  if (!pre) throw new Error('Invalid prefix.');
  if (!startsWithWords(e.words, pre)) throw new Error('The prefix must be the start of this command (whole words).');
  const text = pre.join(' ');
  prefixRules(conversation); // a change by another process is reported, not covered up by this one
  db.prepare('INSERT OR IGNORE INTO approval_prefix_rules (conversation, machine, prefix, created, created_by) VALUES (?, ?, ?, ?, ?)')
    .run(conversation, request.machine, text, Date.now(), by);
  notePrefix(conversation, { machine: request.machine, prefix: text });
  event('permission', `Chat ${conversation}: prefix rule "${text}" on ${request.machine}${by ? ` by ${by}` : ''}`, { conversation, machine: request.machine, prefix: text, ...(by ? { user: by } : {}) });
  return { machine: request.machine, prefix: text };
}

export const listPrefixRules = (conversation) => db.prepare('SELECT id, machine, prefix, created, created_by AS by FROM approval_prefix_rules WHERE conversation = ? ORDER BY id').all(conversation);

export function removePrefixRule(conversation, id, by = null) {
  prefixRules(conversation);
  const r = db.prepare('DELETE FROM approval_prefix_rules WHERE conversation = ? AND id = ?').run(conversation, Number(id));
  notePrefixesLeft(conversation);
  if (r.changes) event('permission', `Chat ${conversation}: prefix rule ${id} removed${by ? ` by ${by}` : ''}`, { conversation, ...(by ? { user: by } : {}) });
  return r.changes > 0;
}

// Back to Strict (or "clear rules") clears the prefix rules too, like the machine rules.
export function clearPrefixRules(conversation) {
  const { changes } = db.prepare('DELETE FROM approval_prefix_rules WHERE conversation = ?').run(conversation);
  notePrefixesLeft(conversation);
  return changes;
}
