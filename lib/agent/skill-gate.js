// May Claude load this skill without a question? A large one stays in the context of every later turn, so above
// limits.skill_ask_tokens the user is asked first, whatever the permission level. A skill of unknown size is loaded and
// measured (lib/agent/skill-size.js), so the question comes the next time.
import { db } from '../db.js';
import { config } from '../config.js';
import * as cli from '../cli.js';
import { tk as tt } from '../text.js';
import { formatNumber } from '../time.js';
import { keepV } from './messages.js';
import { saveSwitches, switchesOf } from './switches.js';
import { sizeOf, skillName } from './skill-size.js';

const ROUND_TO = 1000;
const MAIN_CHAT = 'main chat'; // the sender of a message that the main chat of a work plan steers into an item

// The running work plan item of a chat ({ unattended, skills }), or null. Set by lib/workplan.js.
let itemOf = (_id) => null;
export const registerItemOf = (fn) => { itemOf = fn; };

export const skillAllowed = (id, name) => (switchesOf(id).skillsAllowed || []).includes(name);
export function allowSkill(id, name) {
  const now = switchesOf(id);
  saveSwitches(id, { ...now, skillsAllowed: [...new Set([...(now.skillsAllowed || []), name])] });
  keepV(id, 'system', tt('Rule: in this chat, the skill {s} loads from now on without asking', { s: name }));
}
// Back to Strict (or "clear rules") clears these too, like the machine rules.
export function clearSkills(id) {
  const { skillsAllowed, ...rest } = switchesOf(id);
  if (skillsAllowed) saveSwitches(id, rest);
}

// Did a person name the skill as /<name> in the message Claude is working on? At the start of a message the CLI loads it by
// itself, without a call. The text of a work plan item or a scheduled task has no sender.
function typedByUser(id, name) {
  const row = db.prepare("SELECT text, details ->> '$.user' AS user FROM messages WHERE conversation = ? AND role = 'user' ORDER BY id DESC LIMIT 1").get(id);
  return Boolean(row?.user) && row.user !== MAIN_CHAT && row.text.split(/\s+/).some((w) => w.replace(/[.,;:!?)]+$/, '') === `/${name}`);
}

// Nobody can answer: an item of an unattended plan, a scheduled task, or the main chat of an unattended run.
function nobodyThere(id, item) {
  if (item) return item.unattended;
  return Boolean(db.prepare('SELECT planning FROM conversations WHERE id = ?').get(id)?.planning || switchesOf(id).fullSelf);
}

/**
 * → null: nothing special, the level and the rules decide. Otherwise a large skill: 'ask' the user, 'refuse' because nobody
 * can answer, or 'load' because the user always allows it in this chat.
 * @param {string} id @param {string} tool @param {{ skill?: string }} input
 * @returns {{ verdict: 'ask' | 'refuse' | 'load', name: string, tokens: number } | null}
 */
export function largeSkill(id, tool, input) {
  if (tool !== 'Skill') return null;
  const limit = config.limits.skill_ask_tokens;
  const name = skillName(input?.skill);
  const size = limit && name ? sizeOf(name, cli.processOf(id)?.init?.claude_code_version) : null;
  if (!size || size <= limit) return null;
  const tokens = Math.max(ROUND_TO, Math.round(size / ROUND_TO) * ROUND_TO);
  if (skillAllowed(id, name)) return { verdict: 'load', name, tokens };
  const item = itemOf(id);
  if (item?.skills.includes(name) || typedByUser(id, name)) return null;
  return { verdict: nobodyThere(id, item) ? 'refuse' : 'ask', name, tokens };
}

// What Claude hears instead of the skill.
export const notLoaded = ({ name, tokens }, why) => `${why} The skill "${name}" was not loaded: it would add about ${tokens} tokens to this chat, and every later turn carries them along. Do not call it again. Look up only what you need: one page of the official documentation, a targeted search, or the files at hand.`;

export const skillCaption = ({ name, tokens }) => tt('load skill {s}: about {n} tokens of context', { s: name, n: formatNumber(tokens) });

// The verdict on a large skill that needs no answer, with its line in the chat, or null: ask. Where nobody can answer it is
// refused at once, so an unattended item never waits for it.
export function withoutQuestion(id, input, skill) {
  if (skill.verdict === 'ask') return null;
  const values = { o: skillCaption(skill) };
  if (skill.verdict === 'load') {
    keepV(id, 'system', tt('Allowed without asking (skill always allowed in this chat): {o}', values), { automatic: 'skill' });
    return { behavior: 'allow', updatedInput: input };
  }
  keepV(id, 'system', tt('Denied automatically (large skill, nobody here to ask): {o}', values), { permission: false, tool: 'Skill', automatic: 'skill' });
  return { behavior: 'deny', message: notLoaded(skill, 'Nobody is here to approve this.') };
}
