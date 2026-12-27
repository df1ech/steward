// The CLI takes the system prompt of a session once and keeps sending that snapshot with every --resume (until the chat
// is compacted), so a later change never reaches a running chat through --append-system-prompt (#677). The parts that can
// change are remembered per chat (switches promptSeen) and a changed part goes along once, behind the next message.
import crypto from 'node:crypto';
import { promptParts } from './prompts.js';
import { saveSwitches, switchesOf } from './switches.js';

const NAMES = { rules: 'Working rules', site: 'Instructions of this installation', profile: 'Instructions of the chat profile', plan: 'Work plan mode' };
const STALE = 'stale';
const fingerprint = (text) => (text ? crypto.createHash('sha256').update(text).digest('hex').slice(0, 16) : '');

// → the text to add to this turn's message ('' = nothing). hasSession false: the system prompt of this turn is new.
export function promptUpdate(id, hasSession) {
  const parts = promptParts(id), now = switchesOf(id);
  const current = Object.fromEntries(Object.entries(parts).map(([k, text]) => [k, fingerprint(text)]));
  // A chat from before this existed: what its snapshot holds is unknown. Only work plan mode is sent then, when on.
  const seen = hasSession ? { ...current, plan: '', ...now.promptSeen } : current;
  const changed = Object.keys(parts).filter((k) => seen[k] !== current[k]);
  const sent = hasSession && (now.promptSent || changed.length > 0);
  if (JSON.stringify(now.promptSeen) !== JSON.stringify(current) || Boolean(now.promptSent) !== Boolean(sent)) {
    saveSwitches(id, { ...now, promptSeen: current, promptSent: sent || undefined });
  }
  return changed.map((k) => (parts[k]
    ? `[${NAMES[k]}: changed since this chat started. This replaces what the system prompt says about it.]\n${parts[k].trim()}`
    : `[${NAMES[k]}: switched off or removed since this chat started. What the system prompt says about it no longer applies.]`)).join('\n\n');
}

// The session was cut back (rewind, fork from a message): updates sent after that point are gone, so send them again.
export const afterCut = (switches) => (switches.promptSent
  ? { ...switches, promptSeen: Object.fromEntries(Object.keys(NAMES).map((k) => [k, STALE])) }
  : switches);
