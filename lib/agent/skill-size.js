// How much context a skill takes: measured from the stream each time one is loaded, and looked up before the next time
// (lib/agent/skill-gate.js asks first above limits.skill_ask_tokens).
import fs from 'node:fs';
import path from 'node:path';
import { db } from '../db.js';
import { CLAUDE_DIR, WORKDIR } from '../paths.js';

db.exec(`CREATE TABLE IF NOT EXISTS skill_sizes (
  skill TEXT NOT NULL, cli_version TEXT NOT NULL, tokens INTEGER NOT NULL, measured INTEGER NOT NULL,
  PRIMARY KEY (skill, cli_version))`);

// Measured on CLI 2.1.357: the text of claude-api is 2.6 characters per token on Opus and 3.5 on Haiku; the estimate
// follows the higher count.
const CHARS_PER_TOKEN = 2.6;
// A bundled skill is not on disk before its first use. This one is known to be large.
const START_TOKENS = { 'claude-api': 54_000 };
const NAME_MAX = 200;
const FILE_NAME = /^[\w-][\w.-]*$/;
const OWN_SKILLS = [path.join(CLAUDE_DIR, 'skills'), path.join(WORKDIR, '.claude', 'skills')];
// What the CLI sends for a skill whose text is still in the context: not its size.
const REPEATED = /^Skill \/\S+ is already loaded above/;

const tokensOf = (chars) => Math.round(chars / CHARS_PER_TOKEN);

export const skillName = (name) => String(name ?? '').trim().replace(/^\//, '').slice(0, NAME_MAX);

export function recordSize(skill, version, chars) {
  db.prepare(`INSERT INTO skill_sizes (skill, cli_version, tokens, measured) VALUES (?, ?, ?, ?)
    ON CONFLICT (skill, cli_version) DO UPDATE SET tokens = excluded.tokens, measured = excluded.measured`)
    .run(skill, version || '', tokensOf(chars), Date.now());
}

// An own skill that was never loaded: the size of its SKILL.md. → tokens, or null when there is no such file.
function ownSize(skill) {
  if (!FILE_NAME.test(skill)) return null;
  for (const dir of OWN_SKILLS) {
    const stat = fs.statSync(path.join(dir, skill, 'SKILL.md'), { throwIfNoEntry: false });
    if (stat?.isFile()) return tokensOf(stat.size);
  }
  return null;
}

// The expected size of a skill in tokens, or null when nothing is known: as measured on this CLI version, else on the
// version measured last, else the file of an own skill, else the start value.
export function sizeOf(skill, version = '') {
  const row = db.prepare('SELECT tokens FROM skill_sizes WHERE skill = ? ORDER BY cli_version = ? DESC, measured DESC LIMIT 1').get(skill, version || '');
  return row?.tokens ?? ownSize(skill) ?? (Object.hasOwn(START_TOKENS, skill) ? START_TOKENS[skill] : null);
}

// ---------- measuring ----------
// The CLI answers a Skill call with a short tool result and sends the text of the skill right behind it, as a user message
// of its own (isSynthetic). ctx = the running turn (lib/agent/stream.js). Only the main chat: the text that a sub-agent
// loads goes into its own context and is not in the stream.

export function noteSkillCalls(ctx, m) {
  if (m.parent_tool_use_id) return;
  ctx.skillLoading = null; // the model goes on: no text comes any more for an earlier call
  for (const c of m.message.content.filter((x) => x.type === 'tool_use' && x.name === 'Skill')) {
    ctx.skillCalls ??= new Map();
    ctx.skillCalls.set(c.id, skillName(c.input?.skill));
  }
}

export function measureSkill(ctx, m) {
  if (m.parent_tool_use_id || !ctx.skillCalls) return;
  for (const c of m.message.content) {
    if (c.type === 'tool_result') {
      ctx.skillLoading = c.is_error ? null : ctx.skillCalls.get(c.tool_use_id) || null;
      ctx.skillCalls.delete(c.tool_use_id);
    } else if (c.type === 'text' && m.isSynthetic && ctx.skillLoading) {
      if (!REPEATED.test(c.text)) recordSize(ctx.skillLoading, ctx.p?.init?.claude_code_version, c.text.length);
      ctx.skillLoading = null;
    }
  }
}
