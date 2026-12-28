// Checks Claude Code configuration text for settings that undermine Steward: transcripts deleted too early (rewind,
// fork and imported sessions read the JSONL files) and rules that approve a tool inside the CLI instead of in Steward's
// approval dialog (allow rules, allowed-tools in skills/commands, bypass modes, hooks that can approve, switched-off hooks).
// Steward's own PreToolUse hook answers "ask" for every tool; these rules are what could still slip past it.
// A function on text, no file access: the status page reads the files, and the settings editor (feature plan item 14)
// runs the same check before it saves. checkClaudeConfig(text, kind) → [{ rule, level, message }].
// kind: 'settings' (settings.json JSON) | 'skill' (SKILL.md) | 'command' (commands/*.md) | 'agent' (agents/*.md).

import { config } from './config.js';

export const KINDS = ['settings', 'skill', 'command', 'agent'];

// Below this the CLI deletes transcripts that rewind/fork/import may still need. Claude Code's own default is 30 days.
export const MIN_CLEANUP_DAYS = config.status.cleanup_min_days;
export const CLAUDE_DEFAULT_CLEANUP_DAYS = 30;
// The value the one-click fix writes: long enough that no chat Steward can still open loses its transcript.
export const FIX_CLEANUP_DAYS = config.status.cleanup_fix_days;

// Tools Steward itself lets through without a dialog (FREE_TOOLS in lib/agent/approvals.js; bin/test-self-check.mjs
// keeps both lists equal). Pre-approving these changes nothing; any other tool would skip the dialog.
export const HARMLESS_TOOLS = new Set(['mcp__steward__workplan_status', 'mcp__steward__workplan_subreport', 'mcp__steward__schedule_task', 'mcp__steward__chat_info', 'mcp__steward__offer_file', 'TodoWrite', 'ToolSearch', 'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet']);

// Modes in which the CLI runs (some) tools without asking: Steward's permission tool is then not asked.
const BYPASS_MODES = new Set(['bypassPermissions', 'acceptEdits', 'auto']);
// Hook events whose command can return an "allow" decision for a tool call.
const APPROVING_HOOKS = ['PreToolUse', 'PermissionRequest'];
const MAX_LISTED = 5; // a message names at most this many rules; the count says the rest

const finding = (rule, level, message) => ({ rule, level, message });
// "a, b, c and 4 more": shared by the status lines of lib/self-check.js and lib/claude-config-files.js.
export const listed = (items, max = MAX_LISTED) => `${items.slice(0, max).join(', ')}${items.length > max ? ` and ${items.length - max} more` : ''}`;
// "Bash(ssh *)" → "Bash"; "mcp__x__y" stays as it is.
const toolOf = (rule) => String(rule).trim().replace(/\(.*$/s, '').trim();
const risky = (rules) => rules.map(String).filter((r) => r.trim() && !HARMLESS_TOOLS.has(toolOf(r)));

export function checkClaudeConfig(text, kind) {
  if (!KINDS.includes(kind)) throw new Error(`unknown kind ${kind}`);
  if (typeof text !== 'string') return [finding('parse', 'error', 'no text to check')];
  return kind === 'settings' ? checkSettings(text) : checkFrontmatter(text, kind);
}

function checkSettings(text) {
  let s;
  try { s = JSON.parse(text); } catch (e) { return [finding('parse', 'error', `not valid JSON: ${e.message}`)]; }
  if (!s || typeof s !== 'object' || Array.isArray(s)) return [finding('parse', 'error', 'not a JSON object')];
  const out = [];
  const days = s.cleanupPeriodDays;
  if (days === undefined) out.push(finding('cleanup-period', 'warn', `cleanupPeriodDays is not set: Claude Code deletes transcripts after ${CLAUDE_DEFAULT_CLEANUP_DAYS} days, so older chats can no longer be rewound, forked or imported (advice: ${FIX_CLEANUP_DAYS})`));
  else if (typeof days !== 'number' || !Number.isFinite(days)) out.push(finding('cleanup-period', 'warn', 'cleanupPeriodDays is not a number'));
  else if (days < MIN_CLEANUP_DAYS) out.push(finding('cleanup-period', days <= 0 ? 'error' : 'warn', `cleanupPeriodDays is ${days}: transcripts disappear before ${MIN_CLEANUP_DAYS} days (advice: ${FIX_CLEANUP_DAYS})`));

  const perms = s.permissions && typeof s.permissions === 'object' ? s.permissions : {};
  const allow = Array.isArray(perms.allow) ? risky(perms.allow) : [];
  if (allow.length) out.push(finding('allow-rule', 'warn', `permissions.allow pre-approves ${allow.length} rule(s) outside Steward (only Steward's ask hook still sends them to the approval dialog): ${listed(allow)}`));
  if (BYPASS_MODES.has(perms.defaultMode)) out.push(finding('bypass-mode', 'error', `permissions.defaultMode "${perms.defaultMode}" runs tools without Steward's approval dialog`));
  if (s.disableAllHooks === true) out.push(finding('hooks-off', 'error', 'disableAllHooks switches off the hook with which Steward asks for every action'));
  if (s.allowManagedHooksOnly === true) out.push(finding('hooks-off', 'error', "allowManagedHooksOnly ignores Steward's own hook (it is not a managed hook)"));
  out.push(...approvingHooks(s.hooks, 'hooks'));
  return out;
}

function approvingHooks(hooks, where) {
  if (!hooks || typeof hooks !== 'object') return [];
  const events = APPROVING_HOOKS.filter((e) => Array.isArray(hooks[e]) ? hooks[e].length : hooks[e]);
  return events.length ? [finding('approving-hook', 'warn', `${where} defines ${events.join(' and ')}: such a hook can approve a tool call before Steward is asked`)] : [];
}

function checkFrontmatter(text, kind) {
  const fm = frontmatter(text);
  if (fm === null) return []; // no frontmatter: nothing that pre-approves anything
  if (fm instanceof Error) return [finding('parse', 'error', fm.message)];
  const out = [];
  if (kind !== 'agent') {
    // allowed-tools are granted while the skill/command runs; for an agent, `tools` only narrows what it may use.
    const tools = risky(fm['allowed-tools'] ?? []);
    if (tools.length) out.push(finding('allowed-tools', 'warn', `allowed-tools pre-approves ${tools.length} tool rule(s) outside Steward while it runs (only Steward's ask hook still sends them to the approval dialog): ${listed(tools)}`));
  }
  if (BYPASS_MODES.has(String(fm.permissionMode ?? ''))) out.push(finding('bypass-mode', 'error', `permissionMode "${fm.permissionMode}" runs tools without Steward's approval dialog`));
  if (fm.hooks !== undefined) out.push(finding('approving-hook', 'warn', 'the frontmatter defines hooks: a PreToolUse hook there can approve a tool call before Steward is asked'));
  return out;
}

// The small YAML subset Claude Code frontmatter uses: `key: value`, `key: [a, b]`, a block list of `- item` lines, and
// nested blocks (only their presence matters here). → { key: string | string[] | true } | null (none) | Error.
// A carriage return on its own and the Unicode line breaks: the CLI's YAML reader starts a new line there (a key after
// them counts), this check and the other ones would not.
export const ODD_BREAK = /\r(?!\n)|[\u0085\u2028\u2029]/;
export function frontmatter(text) {
  const lines = String(text).replace(/^\uFEFF/, '').split(/\r?\n/);
  if (lines[0].trim() !== '---') return null;
  // Only '---' closes it for the CLI: a '...' line does not.
  const end = lines.findIndex((l, i) => i > 0 && l.trimEnd() === '---');
  if (end < 0) return new Error('frontmatter is not closed with ---');
  if (ODD_BREAK.test(lines.slice(0, end).join('\n'))) return new Error('frontmatter holds an unusual line break (a lone carriage return or a Unicode line separator)');
  const out = {};
  let current = null;
  for (const line of lines.slice(1, end)) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const item = /^\s+-\s*(.*)$/.exec(line) || /^-\s+(.*)$/.exec(line);
    if (item && current) { if (!Array.isArray(out[current])) out[current] = []; out[current].push(unquote(item[1])); continue; }
    // Nested content of the previous key. Without one, the indented keys are top-level keys for a YAML parser: refused below.
    if (/^\s/.test(line) && current !== null) continue;
    const m = /^([\w-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) return new Error(`frontmatter line not understood: ${line.slice(0, 80)}`);
    current = m[1];
    out[current] = value(m[2]);
  }
  // allowed-tools as one string: comma or space separated ("Bash(git add:*), Read" or "Read Grep").
  if (typeof out['allowed-tools'] === 'string') out['allowed-tools'] = splitTools(out['allowed-tools']);
  return out;
}

const unquote = (v) => String(v).trim().replace(/^(["'])(.*)\1$/s, '$2');
function value(raw) {
  const v = raw.trim();
  if (!v) return true; // a block follows (list or mapping)
  if (v.startsWith('[') && v.endsWith(']')) return splitTools(v.slice(1, -1));
  return unquote(v);
}
// Splits on commas and spaces, but not inside parentheses: "Bash(git commit -m *)" stays one rule.
function splitTools(s) {
  const out = [];
  let depth = 0, cur = '';
  for (const ch of String(s)) {
    if (ch === '(') depth++;
    if (ch === ')') depth = Math.max(0, depth - 1);
    if (depth === 0 && (ch === ',' || /\s/.test(ch))) { if (cur.trim()) out.push(unquote(cur)); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(unquote(cur));
  return out;
}
