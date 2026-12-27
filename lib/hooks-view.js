// Read-only view of the hooks Claude Code would run: managed policy, user, project and local settings files, plus the
// settings Steward generates for its own chats (the PreToolUse "ask" hook of lib/permission.js). Each hook is flagged
// when it could approve a tool call before Steward is asked, or slow down every action. Nothing here writes or runs.
import fs from 'node:fs';
import path from 'node:path';
import { CLAUDE_DIR, WORKDIR } from './paths.js';
import { cliArgs } from './cli.js';
import { MAP as PERMISSION_DIR } from './permission.js';
import { mask } from './file.js';
import { checkClaudeConfig } from './claude-config-check.js';
import { managedFiles } from './claude-config-files.js';

const APPROVING = new Set(['PreToolUse', 'PermissionRequest']);
const SLOW_S = 30; // a PreToolUse hook that may take longer than this holds up every single action
const DEFAULT_TIMEOUT_S = 60; // Claude Code's timeout for a command hook without one
const RELEVANT = new Set(['approving-hook', 'hooks-off', 'bypass-mode', 'allow-rule', 'parse']);

// Do Steward's chats load the user/project/local settings, CLAUDE.md, skills and commands? Derived from the arguments
// lib/cli.js really passes (--setting-sources ''), so this stays true to the code if that ever changes.
export function stewardLoadsUserFiles() {
  const a = cliArgs({});
  const i = a.indexOf('--setting-sources');
  return i < 0 || a[i + 1] !== '';
}

function sources() {
  const user = stewardLoadsUserFiles();
  const all = [
    ...managedFiles().map((file) => ({ file, scope: 'managed', steward: true })),
    { file: path.join(CLAUDE_DIR, 'settings.json'), scope: 'user', steward: user },
    { file: path.join(CLAUDE_DIR, 'settings.local.json'), scope: 'user-local', steward: user },
    { file: path.join(WORKDIR, '.claude', 'settings.json'), scope: 'project', steward: user },
    { file: path.join(WORKDIR, '.claude', 'settings.local.json'), scope: 'local', steward: user },
    { file: path.join(PERMISSION_DIR, 'settings-hook.json'), scope: 'steward', steward: true },
    { file: path.join(PERMISSION_DIR, 'settings-hook-local.json'), scope: 'steward-local-model', steward: true },
  ];
  // With the home folder as working folder the user and project files are the same ones: the first scope wins.
  return all.filter((x, i) => all.findIndex((y) => path.resolve(y.file) === path.resolve(x.file)) === i);
}

function flags(event, matcher, h) {
  const out = [];
  if (APPROVING.has(event)) out.push('can-approve');
  if (event === 'PreToolUse' && (!matcher || matcher === '*')) out.push('all-tools');
  const timeout = Number(h.timeout ?? DEFAULT_TIMEOUT_S);
  if (event === 'PreToolUse' && timeout > SLOW_S) out.push('slow');
  return out;
}

function hooksOfEvent(event, groups) {
  const out = [];
  for (const g of Array.isArray(groups) ? groups : []) {
    const matcher = typeof g?.matcher === 'string' ? g.matcher : '';
    for (const h of Array.isArray(g?.hooks) ? g.hooks : []) {
      // A command can carry a token or password inline; the page only gets the masked form.
      out.push({ event, matcher, type: String(h?.type || 'command'), command: mask(String(h?.command ?? h?.prompt ?? '')).slice(0, 500), timeout: h?.timeout ?? null, flags: flags(event, matcher, h || {}) });
    }
  }
  return out;
}

// One settings text → { hooks: [...], findings: [...] }. Exported for the tests.
export function hooksOf(text) {
  let s;
  try { s = JSON.parse(text); } catch (e) { return { hooks: [], findings: [{ rule: 'parse', level: 'error', message: `not valid JSON: ${e.message}` }] }; }
  const hooks = Object.entries(s?.hooks && typeof s.hooks === 'object' ? s.hooks : {}).flatMap(([event, groups]) => hooksOfEvent(event, groups));
  const findings = checkClaudeConfig(text, 'settings').filter((f) => RELEVANT.has(f.rule));
  return { hooks, findings };
}

// → { stewardLoads, sources: [{ file, scope, steward, exists, hooks, findings }] }
export function view() {
  return {
    stewardLoads: stewardLoadsUserFiles(),
    sources: sources().map((src) => {
      let text = null;
      try { text = fs.readFileSync(src.file, 'utf8'); } catch { /* absent or unreadable */ }
      return { ...src, exists: text !== null, ...(text === null ? { hooks: [], findings: [] } : hooksOf(text)) };
    }),
  };
}
