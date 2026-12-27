#!/usr/bin/env node
// PreToolUse hook for Qwen4 local. Reads the hook input of the CLI (JSON on stdin: tool_name, tool_input,
// cwd) and refuses Read/Grep/Glob outside the allowlist of lib/local-paths.js; everything else gets "ask", so that the
// ordinary permission dialog still applies (like the fixed hook of lib/permission.js). When in doubt: refuse.
import { check } from '../lib/local-paths.js';
import { WORKDIR } from '../lib/paths.js';

const off = (decision, reason) => {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: decision, permissionDecisionReason: reason } }) + '\n');
};
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('error', () => {});
process.stdin.on('data', (d) => { buf += d; });
process.stdin.on('end', () => {
  let v;
  try { v = JSON.parse(buf); } catch { off('deny', 'Steward: hook input unreadable, denied.'); return; }
  let reason;
  try { reason = check(v.tool_name, v.tool_input || {}, v.cwd || WORKDIR); } catch (e) { reason = `Steward: path check failed (${e.message}), denied.`; }
  if (reason) off('deny', reason);
  else off('ask', 'Steward: every action asks for approval');
});
