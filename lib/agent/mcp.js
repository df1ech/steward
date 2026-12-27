// MCP servers per chat: config files, keyword switching and automatic turn-off.
import fs from 'node:fs';
import path from 'node:path';
import { DATA, event } from '../db.js';
import { tk as tt } from '../text.js';
import { activeServers, allServers, setOn as setMcpOn } from '../mcp.js';
import { logger } from '../log.js';
import { HOUR } from '../time.js';
import * as permission from '../permission.js';
import * as cli from '../cli.js';
import { config } from '../config.js';
import { conversationExists, keepV } from './messages.js';
import { active } from './state.js';
import { DEFAULT_SWITCHES, mcpChatFile, mcpOffOf, setSwitches, switchesOf } from './switches.js';
import { writeAtomic } from '../util.js';

const log = logger('mcp');
const STALE_CLI_DIR_MS = HOUR; // a younger CLI directory may belong to a test that is running now

// The MCP configuration (with passwords and API keys) goes to the CLI as a file (mode 600),
// not as JSON on the command line, which every user can see in `ps`. Servers that are off on the settings page,
// or off in this chat, are left out.
const MCP_FILE = `${DATA}/mcp.json`;
export function mcpFile(id = null) {
  const off = mcpOffOf(id);
  const file = off.length ? mcpChatFile(id) : MCP_FILE;
  const servers = Object.fromEntries(Object.entries(activeServers()).filter(([n]) => !off.includes(n)));
  writeAtomic(file, JSON.stringify({ mcpServers: servers }), { mode: 0o600 });
  return file;
}
// New chats start with the infrastructure servers off (🔌 button turns them on); if a message mentions such a system, its
// server turns on by itself (mcpOnAtName). The keyword patterns per server come from config [mcp_server.<name>].pattern
// (flag i; {self.ct_id} stands for this instance, which appears in many messages without the server being needed).
// Better once too often on: that only costs tool descriptions.
export const MCP_SYSTEMS = Object.fromEntries(Object.entries(config.mcp_server)
  .map(([name, s]) => [name, new RegExp(s.pattern.replaceAll('{self.ct_id}', String(config.self.ct_id)), 'i')]));
// Which of the given servers the message touches (keywords, zero tokens).
const mcpNamed = (text, names = Object.keys(MCP_SYSTEMS)) => names.filter((n) => MCP_SYSTEMS[n]?.test(text || '')); // nosemgrep: regex_dos — keyword patterns from the root-owned config [mcp_server], measured linear
export function newSwitches() {
  const known = allServers();
  const off = Object.keys(MCP_SYSTEMS).filter((n) => Object.hasOwn(known, n)).sort();
  return JSON.stringify({ ...DEFAULT_SWITCHES, ...(off.length ? { mcpOff: off } : {}) });
}
// Turn on the servers that must be on (named by keywords or the estimator); `reason` goes into the system line of the chat.
// setSwitches closes an idle CLI process; the same turn then starts a new one with --resume and the new set.
export function mcpOn(id, on, reason) {
  const off = mcpOffOf(id);
  on = [...new Set(on)].filter((n) => off.includes(n));
  if (!on.length) return [];
  try {
    // Turned on automatically → mcpAuto counts the turns without use, so that mcpAutoCleanUp turns it off again later.
    setSwitches(id, { mcpOff: off.filter((n) => !on.includes(n)), mcpAuto: Object.fromEntries(on.map((n) => [n, 0])), _auto: true });
    keepV(id, 'system', tt('MCP turned on because {r}: {l}', { r: reason, l: on.join(', ') }));
    return on;
  } catch (err) {
    event('error', `Chat ${id}: turning MCP on failed: ${err.message}`);
    log.error('turning MCP on failed', { conversation: id, err });
    return [];
  }
}
// Automatically enabled servers go off again after so many turns without an mcp__<name>__ call (0 = never).
// What the user turned on themselves with the 🔌 button is not in mcpAuto and stays on. Only at the start of a turn.
const MCP_AUTO_OFF_AFTER = config.limits.mcp_auto_off_after;
// End of a turn: used → counter 0, otherwise +1.
export function mcpAutoCount(id, used, after = MCP_AUTO_OFF_AFTER) {
  const auto = switchesOf(id).mcpAuto;
  if (!after || !auto || !Object.keys(auto).length) return;
  const fresh = Object.fromEntries(Object.entries(auto).map(([n, t]) => [n, used.has(n) ? 0 : (Number(t) || 0) + 1]));
  setSwitches(id, { mcpAuto: fresh, _auto: true });
}
// Start of a turn: whoever reaches the limit (and is not mentioned in the new message) goes off, with a system line.
export function mcpAutoCleanUp(id, text = '', after = MCP_AUTO_OFF_AFTER) {
  const auto = switchesOf(id).mcpAuto;
  if (!after || !auto) return [];
  const named = mcpNamed(text, Object.keys(auto));
  const away = Object.keys(auto).filter((n) => (Number(auto[n]) || 0) >= after && !named.includes(n));
  if (!away.length) return [];
  try {
    const rest = Object.fromEntries(Object.entries(auto).filter(([n]) => !away.includes(n)));
    setSwitches(id, { mcpOff: [...new Set([...mcpOffOf(id), ...away])], mcpAuto: rest, _auto: true, _replace: true });
    for (const n of away) keepV(id, 'system', tt('MCP {n} turned off again: not used for {b} turns', { n, b: after }));
    return away;
  } catch (err) {
    event('error', `Chat ${id}: turning MCP off failed: ${err.message}`);
    log.error('turning MCP off failed', { conversation: id, err });
    return [];
  }
}
export function mcpOnAtName(id, text) { return mcpOn(id, mcpNamed(text, mcpOffOf(id)), 'the message names it'); }
// At start: remove the MCP configs of deleted chats and the CLI directories of processes that stopped hard (restart, crash).
export function ampleRemainderOn() {
  let n = 0;
  for (const f of fs.readdirSync(permission.MAP)) {
    const m = f.match(/^mcp-[gw]-(.+)\.json$/); // mcp-g-* (chat) and mcp-w-* (web MCP of the local model)
    if (m && !conversationExists(m[1])) { fs.rmSync(path.join(permission.MAP, f), { force: true }); n++; }
  }
  // MCP files per chat (mcp-c-*.json) of deleted chats or chats where nothing is off any more.
  for (const f of fs.readdirSync(DATA)) {
    const m = f.match(/^mcp-c-(.+)\.json$/);
    if (m && !mcpOffOf(m[1]).length) { fs.rmSync(path.join(DATA, f), { force: true }); n++; }
  }
  const tooYoung = Date.now() - STALE_CLI_DIR_MS;
  for (const d of fs.readdirSync('/tmp')) {
    if (!d.startsWith('steward-cli-')) continue;
    try { if (fs.statSync(`/tmp/${d}`).mtimeMs < tooYoung) { fs.rmSync(`/tmp/${d}`, { recursive: true, force: true }); n++; } } catch { /* already gone */ }
  }
  if (n) event('restart', `${n} old CLI leftovers cleaned up (mcp-g-*.json, /tmp/steward-cli-*)`);
}
// Turn an MCP server on or off for Steward. Applies from the next turn: idle CLI processes close (the next turn starts
// with --resume and the new MCP config); a running turn finishes first. Returns the number of running turns.
export async function setMcp(name, on, who) {
  setMcpOn(name, on, who);
  return restartResting();
}

// After a successful test of a server: same approach, it is reconnected at the next turn.
export async function reconnectMcp() { return restartResting(); }
function restartResting() {
  let running = 0;
  for (const [gid, s] of active) {
    const p = cli.processOf(gid);
    if (!p?.alive) continue;
    if (s.p === p) { running++; p.outdated = true; } else p.close();
  }
  return running;
}
