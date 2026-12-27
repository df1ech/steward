// Session transcripts of Claude Code (~/.claude/projects/<map>/<sessie>.jsonl), without the Agent SDK.
// Rewinding and forking a conversation from a message = a truncated copy
// under a new session id, followed by an ordinary --resume. The original stays untouched.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { PROJECTS_DIR } from './paths.js';
import { lineSplitter } from './util.js';

export const PROJECT = PROJECTS_DIR;
const fileOf = (session, map = PROJECT) => path.join(map, `${session}.jsonl`);

// Finds a message (uuid) and returns its parent (parentUuid): the last piece that stays when rewinding.
export async function placeIn(session, uuid, map = PROJECT) {
  let found = { found: false };
  await rules(fileOf(session, map), (r, stop) => {
    if (!r.includes(uuid)) return;
    try { const j = JSON.parse(r); if (j.uuid === uuid) { found = { found: true, parent: j.parentUuid ?? null }; stop(); } } catch { /* half line */ }
  });
  return found;
}

// Copy of the session up to and including message `tot` (without tot: all of it), under a new session id. The lines after it
// (later messages and their metadata) are dropped; sessionId becomes the new id in every line. A folder with large
// tool output (<sessie>/tool-results) goes along. Returns the new id.
export async function copyUntil(session, until = null, map = PROJECT) {
  const source = fileOf(session, map);
  if (!fs.existsSync(source)) throw new Error('The transcript of this session does not exist (any more).');
  const fresh = crypto.randomUUID();
  const target = fileOf(fresh, map);
  const tmp = `${target}.tmp`;
  const out = fs.createWriteStream(tmp, { mode: 0o600 });
  let hit = !until;
  let failed = null; // a write error (full disk, no permission) must end this copy, not the process
  out.on('error', (e) => { failed = e; });
  try {
    await rules(source, (r, stop) => {
      if (failed) { stop(); return; }
      if (!r.trim()) return;
      let j;
      try { j = JSON.parse(r); } catch { return; } // half last line of a running session
      if (j.sessionId === session) j.sessionId = fresh;
      out.write(JSON.stringify(j) + '\n');
      if (until && j.uuid === until) { hit = true; stop(); }
    });
    if (failed) throw failed;
    await new Promise((ok, error) => out.end((e) => (failed || e ? error(failed || e) : ok())));
    if (!hit) throw new Error('This message is not (or no longer) in the Claude Code transcript.');
    fs.renameSync(tmp, target);
  } catch (e) { out.destroy(); fs.rmSync(tmp, { force: true }); throw e; }
  const extra = path.join(map, session);
  if (fs.existsSync(extra)) fs.cpSync(extra, path.join(map, fresh), { recursive: true });
  return fresh;
}

// Read line by line (streaming: large transcripts not in memory); fn(regel, stop).
export async function rules(file, fn) {
  if (!fs.existsSync(file)) return;
  const s = fs.createReadStream(file, 'utf8');
  const lines = lineSplitter();
  let ready = false;
  const feed = (rows) => { for (const r of rows) { fn(r, () => { ready = true; }); if (ready) break; } };
  try {
    for await (const chunk of s) { feed(lines.push(String(chunk))); if (ready) break; }
    if (!ready) feed(lines.end());
  } finally { s.destroy(); }
}
