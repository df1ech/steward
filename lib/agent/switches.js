// Switches per chat (JSON in conversations.switches), among them the MCP servers that are off in the chat.
import fs from 'node:fs';
import { db, DATA, event } from '../db.js';
import { allServers } from '../mcp.js';
import * as cli from '../cli.js';
import { emit } from './events.js';
import { conversationExists } from './messages.js';
import { active, fullChoiceCreated } from './state.js';
import { parseOr } from '../util.js';

const BOOLEAN_SWITCHES = ['handoff', 'workplan', 'watch', 'fullSelf', 'largeClosed']; // fullSelf = "Decide myself when full" (work plan)
const FULL_FROM_MAX = 2_000_000;

// What happens when the context is full: handoff, compact, nothing or ask (the user chooses at that moment).
// The default is 'ask' everywhere, also without a saved choice.
const AT_FULL = ['handoff', 'compact', 'nothing', 'question'];
// New chats and handoff children start with "When full = ask"; work plan subchats too.
export const DEFAULT_SWITCHES = { atFull: 'question' };

export function switchesOf(id) {
  return parseOr(db.prepare('SELECT switches FROM conversations WHERE id = ?').get(id)?.switches, {}); // unreadable switches count as none
}
export const saveSwitches = (id, switches) => db.prepare('UPDATE conversations SET switches = ? WHERE id = ?').run(JSON.stringify(switches), id);

// A work plan subchat whose main chat has "Decide myself when full" on never asks (no standstill, no push notification):
// the turn of a subchat ends at the end of the item, so continuing is the best choice there. The work plan never bundles
// into a subchat above the threshold, and within a turn the CLI compacts itself around 120k.
export const fullSelfOf = (id) => {
  const parent = db.prepare('SELECT parent FROM conversations WHERE id = ?').get(id)?.parent;
  return !!(parent && switchesOf(parent).fullSelf);
};
export function atFullOf(id) {
  if (fullSelfOf(id)) return 'nothing';
  const sw = switchesOf(id);
  return AT_FULL.includes(sw.atFull) ? sw.atFull : (sw.handoff ? 'handoff' : 'question');
}

// Per chat every MCP server can be off: switch mcpOff lists what is OFF (empty or missing = everything on, new servers too).
// If something is off, the chat gets its own config file mcp-c-<id>.json (mode 600); the permission server is in another
// file (lib/permission.js) and always goes along.
export const mcpOffOf = (id) => {
  const off = id ? switchesOf(id).mcpOff : null;
  return Array.isArray(off) ? off : [];
};
const safeId = (id) => String(id).replace(/[^\w-]/g, '_');
export const mcpChatFile = (id) => `${DATA}/mcp-c-${safeId(id)}.json`;
export const clearMcpChatFile = (id) => fs.rmSync(mcpChatFile(id), { force: true });

function applyAtFull(now, atFull) {
  if (!AT_FULL.includes(atFull)) throw new Error('Unknown choice for a full context.');
  now.atFull = atFull;
  delete now.handoff;
}

// The When-full question only above so many context tokens ("+60k"); null clears it.
function applyFullFrom(now, fullFrom) {
  if (fullFrom === null) delete now.fullFrom;
  else if (Number.isInteger(fullFrom) && fullFrom >= 0 && fullFrom <= FULL_FROM_MAX) now.fullFrom = fullFrom;
  else throw new Error('fullFrom must be an integer between 0 and 2,000,000 (or null).');
}

// The MCP servers that are OFF in this chat. A new name must be an existing server; a name that is already stored but
// whose server is gone since (claude mcp remove) is dropped, so it never blocks switching the others. Returns true if the set changed.
function applyMcpOff(now, fresh) {
  const known = allServers(), stored = new Set(now.mcpOff || []);
  if (!Array.isArray(fresh.mcpOff) || fresh.mcpOff.some((n) => typeof n !== 'string' || (!Object.hasOwn(known, n) && !stored.has(n)))) throw new Error('mcpOff must be a list of existing MCP servers.');
  const off = [...new Set(fresh.mcpOff)].filter((n) => Object.hasOwn(known, n)).sort();
  const changed = JSON.stringify(off) !== JSON.stringify([...(now.mcpOff || [])].sort());
  if (off.length) now.mcpOff = off; else delete now.mcpOff;
  // Changed manually (🔌 button): that server is no longer turned on "automatically".
  if (!fresh._auto && now.mcpAuto) { for (const n of Object.keys(now.mcpAuto)) if (off.includes(n)) delete now.mcpAuto[n]; }
  if (now.mcpAuto && !Object.keys(now.mcpAuto).length) delete now.mcpAuto;
  return changed;
}

// Turns without use per automatically enabled server; `_replace` drops the servers that are not named.
function applyMcpAuto(now, fresh) {
  const auto = { ...(fresh._replace ? {} : now.mcpAuto), ...fresh.mcpAuto };
  for (const n of Object.keys(auto)) if ((now.mcpOff || []).includes(n) || !Number.isFinite(auto[n])) delete auto[n];
  if (fresh._replace) { for (const n of Object.keys(auto)) if (!(n in fresh.mcpAuto)) delete auto[n]; }
  if (Object.keys(auto).length) now.mcpAuto = auto; else delete now.mcpAuto;
}

// The CLI process stays open after a turn and read its MCP config at its start: idle → close now,
// in the middle of a turn → after that turn (outdated). The next message starts with --resume and the new set.
function restartForMcpChange(id, now) {
  if (!now.mcpOff) clearMcpChatFile(id);
  const p = cli.processOf(id);
  if (p?.alive) { if (active.get(id)?.p === p) p.outdated = true; else p.close(); }
  event('chat', `Chat ${id}: MCP servers off: ${now.mcpOff?.join(', ') || 'none'}`);
}

// { mcp: { name, on } } = one server on or off, applied to what is stored now (#595).
/** @param {{ mcpOff?: string[] }} now @param {{ name?: string, on?: boolean }} change */
function oneMcp(now, { name, on }) {
  const off = (now.mcpOff || []).filter((n) => n !== name && Object.hasOwn(allServers(), n));
  return on ? off : [...off, name];
}

export function setSwitches(id, input) {
  if (!conversationExists(id)) throw new Error('Unknown chat.');
  const now = switchesOf(id);
  const fresh = input?.mcp ? { ...input, mcpOff: oneMcp(now, input.mcp) } : input;
  // Switched off in a chat that has no record yet (#677): its session may hold the rules, so say that they are gone.
  if (fresh?.workplan === false && now.workplan && now.promptSeen?.plan === undefined) now.promptSeen = { ...now.promptSeen, plan: 'stale' };
  for (const k of BOOLEAN_SWITCHES) if (typeof fresh?.[k] === 'boolean') now[k] = fresh[k];
  if (fresh?.atFull !== undefined) applyAtFull(now, fresh.atFull);
  if (fresh?.fullFrom !== undefined) applyFullFrom(now, fresh.fullFrom);
  const mcpChanged = fresh?.mcpOff !== undefined && applyMcpOff(now, fresh);
  if (fresh?.mcpAuto !== undefined) applyMcpAuto(now, fresh);
  saveSwitches(id, now);
  emit('switches', { conversation: id, switches: now });
  if (mcpChanged) restartForMcpChange(id, now);
  if (fresh?.atFull !== undefined || fresh?.fullFrom !== undefined || fresh?.fullSelf === true) fullChoiceCreated(id, 'switches');
}
