// The tools the local model gets from lib/web-mcp.mjs. Single source for the MCP tool list, the
// permission rules and the prompts, so a name can never differ between what is offered and what
// the model is told to call.
export const MCP_SERVER = 'web';
export const TOOL = Object.freeze({
  search: 'web_search',
  fetch: 'web_fetch',
  playground: 'playground',
  searchMemory: 'search_memory',
  remember: 'remember',
  forget: 'forget',
  link: 'link',
});
export const full = (name) => `mcp__${MCP_SERVER}__${name}`;
export const WEB_TOOLS = new Set([TOOL.search, TOOL.fetch].map(full));
export const MEMORY_TOOLS = new Set([TOOL.remember, TOOL.searchMemory, TOOL.forget, TOOL.link].map(full));
export const PLAYGROUND_TOOL = full(TOOL.playground);
