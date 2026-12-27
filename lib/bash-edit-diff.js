// #111: Claude Code reports the file edits that a Bash command made (e.g. `sed -i`) as `bashEditDiff` next to the tool
// result. Without this they are invisible. The value comes from outside (the CLI, which got it from tool output), so it is
// shape-checked, capped and secret-filtered here before it is stored with the result line; the browser only renders it.
import { db } from './db.js';
import { config } from './config.js';
import { secret, mask } from './file.js';
import { parseOr } from './util.js';

const MAX_ENTRIES = 10;
const MAX_TEXT = 20000;
const pick = (o, ...names) => { for (const n of names) if (typeof o[n] === 'string') return o[n]; return null; };

// raw (anything) → [{ file_path, old_string, new_string }] — absolute paths only, no secret files, text capped and masked.
export function sanitizeBashEditDiff(raw) {
  const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? [raw] : [];
  const out = [];
  for (const e of list.slice(0, MAX_ENTRIES)) {
    if (!e || typeof e !== 'object') continue;
    const file = pick(e, 'file_path', 'filePath', 'path');
    const before = pick(e, 'old_string', 'oldString', 'before'), after = pick(e, 'new_string', 'newString', 'after');
    if (!file?.startsWith('/') || file.length > 1000 || file.includes('\0') || before === null || after === null) continue;
    if (secret(file)) continue;
    out.push({ file_path: file, old_string: mask(before).slice(0, MAX_TEXT), new_string: mask(after).slice(0, MAX_TEXT) });
  }
  return out;
}

// Whether the Bash action with this tool_use_id ran on this machine; only local edits are shown (the paths mean this machine).
function localBash(conversation, toolUseId) {
  const rows = db.prepare("SELECT details FROM messages WHERE conversation = ? AND role = 'action' ORDER BY id DESC LIMIT 50").all(conversation);
  const d = rows.map((r) => parseOr(r.details, null)).find((x) => x?.tool_use_id === toolUseId);
  return Boolean(d && d.tool === 'Bash' && d.machine === config.self.name);
}

// Extra details for the result line of tool_result `c`: { bashEditDiff: [...] } or {}.
export function bashEditDetails(conversation, c, toolUseResult) {
  const raw = toolUseResult?.bashEditDiff;
  if (raw === undefined || raw === null || c.is_error) return {};
  const diff = sanitizeBashEditDiff(raw);
  const more = Array.isArray(raw) ? Math.max(0, raw.length - MAX_ENTRIES) : 0; // the page says that there were more (#842)
  return diff.length && localBash(conversation, c.tool_use_id) ? { bashEditDiff: diff, ...(more ? { bashEditMore: more } : {}) } : {};
}
