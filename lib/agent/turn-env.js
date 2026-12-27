// Extra environment for the Claude CLI of a turn. The CLI only offers TaskCreate/TaskUpdate/TaskList (and no TodoWrite) in
// non-interactive mode when CLAUDE_CODE_ENABLE_TODO_TOOLS is set; without it the to-do ring (#159) never gets a list.
export function turnEnv(id, parent, compactWindow) {
  return { STEWARD_CONVERSATION: String(id), CLAUDE_CODE_ENABLE_TODO_TOOLS: '1', ...(parent ? { CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(compactWindow) } : {}) };
}
