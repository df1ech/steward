// The extra instructions a chat got from a chat profile (#125, lib/chat-profiles.js). A separate small module so that
// prompts.js can read it without importing the whole profile logic (which imports the agent).
import { db } from '../db.js';
import { addColumn } from '../util.js';

// The column is added on first use: prompts.js can be loaded before the chats table exists (tools, tests).
let ready = false;
function ensureColumn() {
  if (ready) return true;
  try { addColumn(db, 'conversations', 'profile_prompt TEXT'); ready = true; } catch { /* no conversations table yet: no profile either */ }
  return ready;
}

export const PROFILE_PROMPT_MAX = 8000;
export const profilePromptOf = (id) => (id && ensureColumn() ? db.prepare('SELECT profile_prompt FROM conversations WHERE id = ?').get(id)?.profile_prompt || '' : '');
export function setProfilePrompt(id, text) {
  if (!ensureColumn()) throw new Error('The chats table is missing.');
  db.prepare('UPDATE conversations SET profile_prompt = ? WHERE id = ?').run(String(text || '').slice(0, PROFILE_PROMPT_MAX) || null, id);
}
// The block for the system prompt; written by the user of this chat, so it is their instruction, not Steward's.
export function profileBlock(id) {
  const p = profilePromptOf(id).trim();
  return p ? `\n\n# Chat profile (instructions of the user for this chat)\n${p}\n` : '';
}
