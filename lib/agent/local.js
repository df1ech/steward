// Local model (llama-server): health check, CLI options and session switching.
import fs from 'node:fs';
import { DATA } from '../db.js';
import { tk as tt } from '../text.js';
import * as permission from '../permission.js';
import { HTTP_TIMEOUT_MS, contextSize, currentModel as localCurrent, labelOf as localLabel, LOCAL_MODELS } from '../local.js';
import { WORKDIR } from '../paths.js';
import { config } from '../config.js';
import { keepV, resetSession } from './messages.js';
import { instructionsLocal } from './prompts.js';
import { expireProcess } from './state.js';
import { saveSwitches, switchesOf } from './switches.js';
import { sendUsage } from './usage.js';

// The local model: llama-server on the local_llm target, spoken to through the Anthropic API (/v1/messages).
// A separate test model: a short system prompt (32k context), only Read/Grep/Glob (restricted) plus the web MCP, no effort.
// It has its own CLAUDE_CONFIG_DIR: that holds no OAuth credentials of the subscription, and the transcripts do not end up
// in the Claude projects folder (so not in the usage statistics).
const LOCAL_URL = config.local_llm.url;
const LOCAL_HOST_NAME = config.local_llm.target_name || 'the local model host';
const LOCAL_CONFIG = `${DATA}/${fs.existsSync(`${DATA}/lokaal-claude`) ? 'lokaal-claude' : 'local-claude'}`; // older installs keep the Dutch folder

// Before sending: is the server running? → null if healthy, otherwise a short reason.
export async function localHealthy() {
  try {
    const r = await fetch(`${LOCAL_URL}/health`, { signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) });
    if (r.ok) return null;
    return r.status === 503 ? 'the model is still loading' : `health returned HTTP ${r.status}`;
  } catch (e) { return e.name === 'TimeoutError' ? `${LOCAL_HOST_NAME} does not answer` : `${LOCAL_HOST_NAME} or llama-server unreachable`; }
}
// CLI options for a turn on the local model (--model = alias of the running model). cliOpt = permission.cliOptions(...),
// so the permission dialog keeps working.
export function localOptions(cliOpt, extra = {}, conversation = null) {
  fs.mkdirSync(LOCAL_CONFIG, { recursive: true, mode: 0o700 });
  const model = localCurrent();
  return {
    cwd: WORKDIR,
    systemPrompt: instructionsLocal(conversation),
    model,
    tools: ['Read', 'Grep', 'Glob'], // built-in tools; the web tools come via the MCP server 'web'
    disallowedTools: ['AskUserQuestion'],
    ...cliOpt,
    settings: permission.localSettings(), // a hook with the path check (allowlist) before the ordinary "ask"
    // The permission server plus the web MCP (web_zoek/web_haal, allowed without asking by decide()). Also in a single turn
    // (same tools = same prompt prefix for the llama cache); there the permission server refuses everything.
    mcpConfig: conversation ? [cliOpt.mcpConfig, permission.webMcpConfig(conversation)] : [cliOpt.mcpConfig],
    env: {
      ...(cliOpt.env || {}),
      ANTHROPIC_BASE_URL: LOCAL_URL,
      ANTHROPIC_AUTH_TOKEN: 'local', // dummy; llama-server checks nothing
      CLAUDE_CONFIG_DIR: LOCAL_CONFIG,
      CLAUDE_CODE_OAUTH_TOKEN: null, ANTHROPIC_API_KEY: null, // null = remove (lib/cli.js): never to the local server
      ANTHROPIC_DEFAULT_HAIKU_MODEL: model, ANTHROPIC_SMALL_FAST_MODEL: model, // helper calls also local
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(Math.min(config.local_llm.compact_window, contextSize())), // never more than the running model has
      ENABLE_TOOL_SEARCH: 'false', // offer the web tools directly, without a placeholder (saves context)
    },
    ...extra,
  };
}
// If a different local model is running than at the previous message (alias differs), a new session. The last used alias
// is in switch localAlias. Returns true on a switch.
export function localSessionCheck(id, alias) {
  if (!alias) return false;
  const sc = switchesOf(id);
  const previous = sc.localAlias;
  if (previous === alias) return false;
  sc.localAlias = alias;
  saveSwitches(id, sc);
  if (!previous) return false;
  resetSession(id);
  expireProcess(id);
  keepV(id, 'system', tt('Other local model ({l}) — new session', { l: localLabel(alias) }), { newSession: true });
  sendUsage(id);
  return true;
}
// Model without vision + images as attachment → system line; the image does not go along (the path is in the text).
export function localWithoutImage(id, alias, attachments = []) {
  if (LOCAL_MODELS[alias]?.vision !== false || !attachments.some((b) => String(b.type).startsWith('image/'))) return false;
  keepV(id, 'system', tt('{l} cannot read images; switch to Qwen4 (image not sent).', { l: localLabel(alias) }));
  return true;
}
