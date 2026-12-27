// Editor for Claude Code's slash commands, skills and subagents below CLAUDE_DIR (commands/<n>.md,
// skills/<n>/SKILL.md, agents/<n>.md). Frontmatter that grants tools or changes approvals (allowed-tools, hooks,
// permissionMode, permissions) is always refused, also for an admin: such a file would let a tool run without
// Steward's approval dialog in every process that loads it. checkClaudeConfig (shared with the status page) must
// also find nothing. Writes go through lib/versioned-file.js, so every change keeps the old version.
import fs from 'node:fs';
import path from 'node:path';
import { CLAUDE_DIR } from './paths.js';
import { DATA, event } from './db.js';
import { httpError } from './http-error.js';
import { containsSecret } from './file.js';
import { checkClaudeConfig, ODD_BREAK } from './claude-config-check.js';
import { checkedPath, readVersioned, writeVersioned, removeVersioned, listVersions, readKeptVersion, versionedNames } from './versioned-file.js';

export const BACKUP_DIR = path.join(DATA, 'back-ups', 'claude-config');
// kind → folder below CLAUDE_DIR and the file of one entry in it.
export const KINDS = {
  command: { dir: 'commands', file: (n) => `${n}.md` },
  skill: { dir: 'skills', file: (n) => `${n}/SKILL.md` },
  agent: { dir: 'agents', file: (n) => `${n}.md` },
};
const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;
// Frontmatter keys that are never accepted, compared after lower-casing and dropping - and _ (allowedTools,
// allowed_tools, Allowed-Tools all count).
const FORBIDDEN = new Map([['allowedtools', 'allowed-tools'], ['hooks', 'hooks'], ['permissionmode', 'permissionMode'], ['permissions', 'permissions']]);
const squash = (k) => String(k).toLowerCase().replace(/[-_\s]/g, '');

function kindOf(kind) {
  if (!Object.hasOwn(KINDS, kind)) throw httpError('Unknown kind; use command, skill or agent.', 400);
  return KINDS[kind];
}
const rootOf = (kind) => path.join(CLAUDE_DIR, kindOf(kind).dir);
function fileOf(kind, name) {
  const k = kindOf(kind);
  if (!NAME.test(String(name ?? ''))) throw httpError('Invalid name: lower-case letters, digits, - and _ (at most 64).', 400);
  return checkedPath(path.join(CLAUDE_DIR, k.dir, k.file(name)), CLAUDE_DIR);
}

// The frontmatter block as raw lines, or null when there is none. A block that opens after leading blank lines, or
// never closes, is refused: what the CLI reads as frontmatter must be exactly what is checked here.
function frontmatterLines(text) {
  const lines = String(text).replace(/^\uFEFF/, '').split(/\r?\n/);
  const first = lines.findIndex((l) => l.trim());
  if (first < 0 || lines[first].trim() !== '---') return null;
  if (first > 0) throw httpError('Frontmatter must start on the first line.', 400);
  const end = lines.findIndex((l, i) => i > 0 && l.trimEnd() === '---');
  if (end < 0) throw httpError('The frontmatter is not closed with ---.', 400);
  if (ODD_BREAK.test(lines.slice(0, end).join('\n'))) throw httpError('The frontmatter holds an unusual line break (a lone carriage return or a Unicode line separator).', 400);
  return lines.slice(1, end);
}

// A line on which a YAML parser cannot start anything that runs on: blank, a comment, or `key:` / `- ` with nothing, a plain
// scalar, one closed quoted scalar or a closed list without quotes. SCALAR is such a line whose value is one quoted scalar.
const SELF_CONTAINED = /^\s*(?:#.*|(?:[\w-]+:|-)(?:\s+(?:[^\s"'{[&*!|>?%@`#](?:(?!:\s).)*|\[[^"'{}[\]]*\]|"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'))?\s*)?$/;
const SCALAR = /^[\w-]+:\s+(?:"(?:[^"\\]|\\.)*"|'(?:[^']|'')*')\s*$/;
// The keys on one line. Any key, also quoted, indented or in a flow mapping ("{hooks: …}"): the YAML parser of the CLI
// accepts all of those. In a line that is certainly one quoted scalar, only the key in front of it counts.
function keysOf(line, certain) {
  const part = certain && SCALAR.test(line) ? line.slice(0, line.indexOf(':') + 1) : line;
  return [...part.matchAll(/(?:^|[{,]\s*)\s*["']?([A-Za-z][\w -]*?)["']?\s*:/g)].map((m) => m[1]);
}
// Other ways to write a key: "? key", a tag, an anchor or alias in front of it, or an escape inside the quotes.
const HIDDEN_KEY = /(?:^|[{,]\s*)\s*(?:\?(?:\s|$)|(?:![^\s,}]*|[&*][^\s,}]+)\s+\S[^:]*:|"[^"]*\\[^:]*:)/;

// → [] when the text may be saved, else the reasons. Pure on text, used by save and by the tests.
export function refusals(text, kind) {
  kindOf(kind);
  const out = [];
  let lines;
  try { lines = frontmatterLines(text); } catch (e) { return [e.message]; }
  let certain = true; // no earlier line left a quote or a flow mapping open
  for (const line of lines || []) {
    for (const key of keysOf(line, certain)) {
      const hit = FORBIDDEN.get(squash(key));
      if (hit && !out.some((x) => x.includes(`'${hit}'`))) out.push(`The frontmatter key '${hit}' is not allowed here: it would let tools run without Steward's approval dialog.`);
    }
    if (HIDDEN_KEY.test(line) && !(certain && SCALAR.test(line))) out.push('Write the frontmatter keys plainly (key: value), without ?, !, &, * or \\ in front of or inside a key.');
    certain &&= SELF_CONTAINED.test(line);
  }
  for (const f of checkClaudeConfig(String(text), kind)) if (!out.length || f.rule === 'parse') out.push(f.message);
  if (containsSecret(text)) out.push('It contains something that looks like a secret (password, token, key); remove it.');
  return [...new Set(out)];
}

// Entries of one kind. A link (to a file or a skill folder elsewhere) is listed read-only, never followed for a write.
export function list(kind) {
  const root = rootOf(kind);
  let names = [];
  try { names = fs.readdirSync(root, { withFileTypes: true }); } catch { return []; }
  const out = [];
  for (const d of names) {
    const name = kind === 'skill' ? d.name : d.name.replace(/\.md$/, '');
    if (kind !== 'skill' && !d.name.endsWith('.md')) continue;
    if (!NAME.test(name)) continue;
    const linked = d.isSymbolicLink();
    let st = null;
    try { st = fs.statSync(path.join(root, KINDS[kind].file(name))); } catch { continue; }
    out.push({ name, size: st.size, changed: st.mtimeMs, readOnly: linked, deleted: false });
  }
  out.push(...deleted(kind, new Set(out.map((x) => x.name))));
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
// Entries that no longer exist but still have kept versions, so that they can be put back.
function deleted(kind, present) {
  const { dir, file } = KINDS[kind];
  const [before, after] = `${dir}/${file('*')}`.replace(/\//g, '_').split('*');
  const out = [];
  for (const flat of versionedNames(BACKUP_DIR)) {
    if (!flat.startsWith(before) || !flat.endsWith(after)) continue;
    const name = flat.slice(before.length, -after.length);
    if (!NAME.test(name) || present.has(name)) continue;
    try {
      const f = fileOf(kind, name);
      const [newest] = listVersions(f, { root: CLAUDE_DIR, backupDir: BACKUP_DIR });
      if (newest && !fs.existsSync(f)) out.push({ name, size: 0, changed: newest.time, readOnly: false, deleted: true });
    } catch { /* a link or folder in its place: not ours to put back */ }
  }
  return out;
}

export function read(kind, name) {
  const f = fileOf(kind, name);
  const r = readVersioned(f, CLAUDE_DIR);
  const versions = listVersions(f, { root: CLAUDE_DIR, backupDir: BACKUP_DIR });
  if (!r.exists && !versions.length) throw httpError('This entry does not exist.', 404);
  return { kind, name, text: r.text, version: r.version, exists: r.exists, refusals: r.exists ? refusals(r.text, kind) : [], versions };
}

// version: what the page read (null = new entry).
export function save(kind, name, text, version, who) {
  const f = fileOf(kind, name);
  text = String(text ?? '').replace(/\r\n/g, '\n');
  const why = refusals(text, kind);
  if (why.length) throw Object.assign(httpError(why.join(' '), 400), { refusals: why });
  const r = writeVersioned(f, text, { root: CLAUDE_DIR, expected: version ?? null, backupDir: BACKUP_DIR, mkdir: true });
  event('settings', `${who} ${version == null ? 'created' : 'changed'} Claude ${kind} ${name}`);
  return { kind, name, version: r.version };
}

export function remove(kind, name, version, who) {
  const f = fileOf(kind, name);
  removeVersioned(f, { root: CLAUDE_DIR, expected: version, backupDir: BACKUP_DIR });
  // An emptied skill folder goes too; one with scripts or notes in it stays (rmdir refuses a non-empty folder).
  if (kind === 'skill') { try { fs.rmdirSync(path.dirname(f)); } catch { /* not empty: keep it */ } }
  event('settings', `${who} deleted Claude ${kind} ${name} (version kept)`);
}

// version: what the page read (null = the entry was deleted; it comes back).
export function restore(kind, name, id, version, who) {
  const f = fileOf(kind, name);
  const old = readKeptVersion(f, id, { root: CLAUDE_DIR, backupDir: BACKUP_DIR });
  // An old version is checked like a new text: it may predate the rules.
  const why = refusals(old, kind);
  if (why.length) throw httpError(`This version cannot be restored: ${why.join(' ')}`, 400);
  const r = writeVersioned(f, old, { root: CLAUDE_DIR, expected: version ?? null, backupDir: BACKUP_DIR, mkdir: true });
  event('settings', `${who} restored Claude ${kind} ${name} to ${id}`);
  return { kind, name, version: r.version };
}
