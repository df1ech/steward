// The tools of the Claude CLI: which ones run a shell command, and which ones work on this machine only. A tool that is not
// named here never counts as an action on this machine: its target is not to be seen, so no rule fits it and it is asked.
// bin/test-target-tools.mjs compares these lists with the tools in the system/init message of the CLI; a tool that a newer
// CLI brings along is reported once (lib/cli-version.js).

// Files on this machine, or the session itself. What a subagent, a skill or a wake-up does afterwards is asked for itself.
export const LOCAL_TOOLS = new Set(['Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'NotebookRead', 'Glob', 'Grep', 'LS',
  'TodoWrite', 'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet', 'TaskOutput', 'TaskStop', 'BashOutput', 'KillShell',
  'Agent', 'Task', 'Skill', 'ToolSearch', 'AskUserQuestion', 'EnterPlanMode', 'ExitPlanMode', 'EnterWorktree', 'ExitWorktree',
  'ScheduleWakeup', 'CronCreate', 'CronDelete', 'CronList', 'ListAgents', 'ReportFindings']);
// Known to reach further than this machine (another session, the cloud, a phone, an MCP server) or to start work that cannot
// be judged from the call.
const OUTSIDE_TOOLS = new Set(['SendMessage', 'Workflow', 'PushNotification', 'RemoteTrigger', 'SavePlugin', 'SendToProject',
  'SendToProjectContext', 'McpTaskCheck', 'ListMcpResourcesTool', 'ReadMcpResourceTool', 'ReadMcpResourceDirTool']);
// Their target comes from what they are given (lib/target/analysis.js).
const JUDGED_TOOLS = new Set(['Bash', 'Monitor', 'WebFetch', 'WebSearch']);

// A subagent works here or in a worktree here; any other isolation ("remote") runs it on a machine elsewhere.
const startsElsewhere = (tool, input) => (tool === 'Agent' || tool === 'Task') && ![undefined, null, 'worktree'].includes(input?.isolation);
export const worksLocally = (tool, input) => LOCAL_TOOLS.has(tool) && !startsElsewhere(tool, input);

// The names in the tool list of the CLI that Steward cannot place.
export const unknownTools = (names) => (Array.isArray(names) ? names : [])
  .filter((n) => typeof n === 'string' && !n.startsWith('mcp__') && !LOCAL_TOOLS.has(n) && !OUTSIDE_TOOLS.has(n) && !JUDGED_TOOLS.has(n));

// The command a call runs in a shell on this machine, null for a call that runs none. Monitor runs one like Bash does, unless
// it opens a WebSocket.
export function shellCommand(tool, input) {
  if (tool !== 'Bash' && (tool !== 'Monitor' || opensSocket(tool, input))) return null;
  return String(input?.command || '');
}
export const opensSocket = (tool, input) => tool === 'Monitor' && input?.ws !== undefined && input.ws !== null;

// The host of a URL, '' for one that cannot be read: an uncertain target.
export function urlHost(url) {
  try { return new URL(String(url)).hostname.replace(/^\[|\]$/g, ''); } catch { return ''; }
}
