// Rewind, fork and export of a chat.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { db, event } from '../db.js';
import { tk as tt } from '../text.js';
import { MAP as ATTACHMENTS } from '../attachments.js';
import { formatLocal, LOCALE } from '../time.js';
import { mask } from '../file.js';
import * as cli from '../cli.js';
import { placeIn, copyUntil } from '../transcript.js';
import { emit } from './events.js';
import { clipTitle, detailsOf, keepV, resetSession, keep } from './messages.js';
import { isLocal } from './models.js';
import { saveSwitches, switchesOf } from './switches.js';
import { afterCut } from './prompt-update.js';
import { profilePromptOf } from './profile-prompt.js';
import { levelOf } from './rules.js';
import { noteChat } from './rule-seal.js';
import { drainQueue, isBusy, state } from './state.js';
import { forget as forgetCheckpoints } from '../checkpoints.js';
import { noteFork, noteRewind } from '../fork-tree.js';

const ACTION_TEXT_CHARS = 300;
const REWOUND_QUOTE_CHARS = 80;
// The settings of a chat that its fork keeps; what belongs to the original's runs and sessions stays behind.
const FORK_SWITCHES = ['atFull', 'fullFrom', 'mcpOff', 'mcpAuto', 'workplan', 'watch', 'largeClosed'];
const BUSY_ERROR = 'Claude is still working: wait until done or stop first (Ctrl-C).';

function userUuid(id, bid) {
  const b = db.prepare("SELECT id, text, details FROM messages WHERE id = ? AND conversation = ? AND role = 'user'").get(bid, id);
  return b ? { ...b, uuid: detailsOf(b)?.uuid || null } : null;
}

// Rewind: the messages from here on disappear and Claude continues from the point before. A shortened copy of the
// transcript goes under a new session id (lib/transcript.js); the original stays. With `test` it only says what would disappear.
export async function rewind(id, bid, { test = false } = {}) {
  const g = db.prepare('SELECT * FROM conversations WHERE id = ?').get(id);
  if (!g) throw new Error('Unknown chat.');
  if (isBusy(id)) throw new Error(BUSY_ERROR);
  if (isLocal(g.model_choice)) throw new Error('Rewinding is not possible with Qwen4 local (test).');
  const s = state(id);
  if (s.rewinding) throw new Error(BUSY_ERROR);
  const b = userUuid(id, Number(bid));
  if (!b?.uuid || !g.sdk_session) throw new Error('This message cannot be rewound (sent before Steward 0.14, or a /-command).');
  const count = () => db.prepare('SELECT COUNT(*) n FROM messages WHERE conversation = ? AND id >= ?').get(id, b.id).n;
  if (test) return { conversation: { can: (await placeIn(g.sdk_session, b.uuid)).found, messages: count() } };
  // One rewind at a time, and no turn beside it: what is sent meanwhile waits in the queue and runs afterwards.
  s.rewinding = true;
  try {
    return await cutBack(id, g, b, count);
  } finally {
    s.rewinding = false;
    drainQueue(id);
  }
}

async function cutBack(id, g, b, count) {
  const place = await placeIn(g.sdk_session, b.uuid);
  if (!place.found) throw new Error('This message is not (or no longer) in the Claude Code transcript.');
  // The first message = start over completely (no session).
  const session = place.parent ? await copyUntil(g.sdk_session, place.parent) : null;
  await cli.processOf(id)?.close(); // the running process is still on the old session
  if (isBusy(id)) throw new Error(BUSY_ERROR); // a turn that did not come through send()
  const later = count();
  // The lines that say which files were put back (and where the later content went) were written just now, after the
  // chosen message: they stay (#710).
  const restores = db.prepare("SELECT text, details FROM messages WHERE conversation = ? AND id >= ? AND role = 'system' ORDER BY id").all(id, b.id)
    .map((r) => ({ text: r.text, details: detailsOf(r) })).filter((r) => r.details?.checkpoint);
  db.transaction(() => {
    db.prepare('DELETE FROM messages WHERE conversation = ? AND id >= ?').run(id, b.id);
    resetSession(id, session);
    if (session) saveSwitches(id, afterCut(switchesOf(id)));
  })();
  forgetCheckpoints(id, b.id);
  noteRewind(id, b.id, later, b.text);
  for (const r of restores) keep(id, 'system', r.text, r.details);
  keepV(id, 'system', tt('Rewound to before "{b}": {n} messages removed.', { b: b.text.replace(/\s+/g, ' ').slice(0, REWOUND_QUOTE_CHARS), n: later }));
  event('chat', `Chat ${id}: rewound (${later} messages removed, session ${g.sdk_session} → ${session})`);
  emit('conversation-reload', { conversation: id });
  emit('conversations', {});
  return { ok: true, text: b.text };
}

// Where a fork starts: the transcript up to `until` (a uuid) and the lines up to `lastId`. From a message of the user:
// everything before it, and its text goes back to the input field to ask it differently. From an answer of Claude:
// up to and including that answer. Without a message the whole chat.
async function forkPoint(g, bid) {
  if (!bid) return { until: null, lastId: Number.MAX_SAFE_INTEGER, input: null, empty: false };
  const b = db.prepare('SELECT id, role, text, details FROM messages WHERE id = ? AND conversation = ?').get(Number(bid), g.id);
  const uuid = detailsOf(b)?.uuid;
  if (!b || !['user', 'assistant'].includes(b.role) || !uuid || !g.sdk_session) throw new Error('Cannot fork from this message (sent before Steward 0.14).');
  const place = await placeIn(g.sdk_session, uuid);
  if (!place.found) throw new Error('This message is not (or no longer) in the Claude Code transcript.');
  if (b.role === 'user') return { until: place.parent, lastId: b.id - 1, input: b.text, empty: !place.parent };
  return { until: uuid, lastId: b.id, input: null, empty: false };
}

// A new chat with the same history; the original stays as it is. The transcript is copied under a new session id; the uuids
// stay the same, so in the fork too you can rewind and fork further.
export async function branch(id, bid = null) {
  const g = db.prepare('SELECT * FROM conversations WHERE id = ?').get(id);
  if (!g) throw new Error('Unknown chat.');
  if (isBusy(id) || state(id).rewinding) throw new Error(BUSY_ERROR);
  if (isLocal(g.model_choice) && g.sdk_session) throw new Error('Forking is not possible with Qwen4 local (test).');
  const { until, lastId, input, empty } = await forkPoint(g, bid);
  const title = clipTitle(`↳ ${g.title}`);
  const session = g.sdk_session && !empty ? await copyUntil(g.sdk_session, until) : null;
  const newId = crypto.randomUUID();
  const now = Date.now();
  const level = levelOf(id);
  // The copied session keeps the system prompt of the original: what was remembered about it goes along.
  const kept = Object.fromEntries(Object.entries(switchesOf(id)).filter(([k]) => FORK_SWITCHES.includes(k) || k === 'promptSeen' || k === 'promptSent'));
  const switches = JSON.stringify(afterCut(kept));
  const profile = profilePromptOf(id) || null; // also makes sure the column exists
  db.transaction(() => {
    // model_choice as it is: '' (the default of Claude Code) is a choice too.
    db.prepare('INSERT INTO conversations (id, title, sdk_session, created, updated, level, model_choice, effort, switches, profile_prompt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(newId, title, session, now, now, level === 'all' ? 'ask' : level, g.model_choice, g.effort, switches, profile);
    db.prepare('INSERT INTO messages (conversation, time, role, text, details, model, effort) SELECT ?, time, role, text, details, model, effort FROM messages WHERE conversation = ? AND id <= ? ORDER BY id')
      .run(newId, id, lastId);
  })();
  noteChat(newId);
  try { if (fs.existsSync(path.join(ATTACHMENTS, id))) fs.cpSync(path.join(ATTACHMENTS, id), path.join(ATTACHMENTS, newId), { recursive: true }); } catch (e) { event('error', `Forking ${id}: attachments not copied: ${e.message}`); }
  keepV(newId, 'system', tt(`Forked from "{t}"${bid ? ' from a message' : ''}. The original chat stays unchanged${level === 'all' ? '; the level here is back to Strict' : ''}.`, { t: g.title }));
  noteFork(newId, id, bid);
  event('chat', `Chat ${id} forked to ${newId}`);
  emit('conversations', {});
  return { id: newId, text: input };
}
// Permission lines ("Allowed: …", "Denied automatically …") are noise in an export. The stored details say what a line
// is: `automatic` for a decision without asking, `permission` for an answer to a question; the approved or rejected
// plan (ExitPlanMode) stays, it tells what happened. Rows without that information fall back to the start of the text,
// in English and in the Dutch of older rows; anchored, so an ordinary line with "Allowed" in the middle stays.
const PERMISSION_TEXT = /^(?:Allowed without asking|Allowed:|Allowed after rollback point:|Denied:|Denied \(|Denied automatically|Zonder vragen toegestaan|Toegestaan:|Toegestaan na terugval:|Geweigerd:|Geweigerd \(|Automatisch geweigerd)/;
function isPermissionLine(b) {
  const d = detailsOf(b);
  if (d?.automatic) return true;
  if (d?.permission !== undefined) return d.tool !== 'ExitPlanMode';
  return PERMISSION_TEXT.test(b.text);
}
// Export as Markdown: actions brief, without output and without secrets.
export function doExport(id) {
  const g = db.prepare('SELECT * FROM conversations WHERE id = ?').get(id);
  if (!g) return null;
  const time = (ms) => formatLocal(ms, LOCALE, { dateStyle: 'short', timeStyle: 'short' });
  const out = [`# ${g.title}`, '', `_Steward · ${time(g.created)} to ${time(g.updated)} · ${g.model || 'model unknown'}_`, ''];
  let actions = [];
  const flushActions = () => { if (actions.length) { out.push(...actions.map((a) => `- 🔧 ${a}`), ''); actions = []; } };
  for (const b of db.prepare('SELECT role, text, time, details FROM messages WHERE conversation = ? ORDER BY id').all(id)) {
    if (b.role === 'action') {
      const d = detailsOf(b);
      if (!d?.sub) actions.push(`\`[${d?.machine || '?'}]\` ${b.text.replace(/\s+/g, ' ').slice(0, ACTION_TEXT_CHARS)}`);
      continue;
    }
    if (['result', 'thinking', 'subagent'].includes(b.role)) continue;
    flushActions();
    if (b.role === 'user') out.push(`## You · ${time(b.time)}`, '', b.text, '');
    else if (b.role === 'assistant') out.push(`## Claude · ${time(b.time)}`, '', b.text, '');
    else if (b.role === 'error') out.push(`> ⚠ ${b.text.replace(/\n/g, '\n> ')}`, '');
    else if (!isPermissionLine(b)) out.push(`> _${b.text.replace(/\n/g, ' ')}_`, '');
  }
  flushActions();
  return { title: g.title, text: mask(out.join('\n')) };
}
