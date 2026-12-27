// Rows of a chat in tables without a reference to conversations (with one, ON DELETE CASCADE takes them along). Deleting
// a chat removes them; what earlier versions left behind goes at start. usage_turns and cost_log stay on purpose (the
// money was spent), ckpt_files has its own clean-up (lib/checkpoints.js).
import { db } from '../db.js';

export const PER_CHAT = [['chat_drafts', 'conversation'], ['sendlater_items', 'conversation'], ['sendq_items', 'conversation'],
  ['fork_rewinds', 'conversation'], ['fork_origin', 'child'], ['chat_seen', 'conversation'], ['send_receipts', 'conversation'],
  ['task_proposals', 'conversation']];

// A table is made by the module that owns it; in a process that never loaded that module it is not there.
const present = () => PER_CHAT.filter(([table]) => db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table));

export function deleteChatData(id) {
  for (const [table, column] of present()) db.prepare(`DELETE FROM ${table} WHERE ${column} = ?`).run(id);
}
export function removeOrphans() {
  // '*' in chat_seen is no chat: the moment tracking started for a user (lib/chat-seen.js).
  return present().reduce((n, [table, column]) => n + db.prepare(`DELETE FROM ${table} WHERE ${column} <> '*' AND ${column} NOT IN (SELECT id FROM conversations)`).run().changes, 0);
}
