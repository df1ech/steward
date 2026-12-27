// Target declaration of an own script (#235). A script whose body reaches its target through values the analysis
// cannot fill (ssh "$(lookup "$HOST_FROM_CONFIG")") would always be uncertain, so it asks every time and an unattended
// work plan refuses it. Such a script may say where it goes in a header line
//   # steward-target: ssh "$PVE_HOST" pct exec "$STAGING_CT"
// The declared command is analysed instead of the body. It only counts when nobody but root can change the script:
// the file and every folder above it are owned by root and not writable by group or others (a declaration in a file
// the agent can edit would let it name any target). Variables in the declaration are filled from the simple KEY=value
// lines of the files in paths.target_vars; whatever stays unfilled keeps the declaration uncertain, as before.
import { readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';

const HEAD_LINES = 30;
const DECLARATION = /^#\s*steward-target:\s*(\S.*?)\s*$/;
const VAR_LINE = /^(?:export\s+)?([A-Za-z_]\w*)=(.*)$/;
const PLAIN_VALUE = /^[\w.:@/+-]+$/; // a host, id or path; anything with shell syntax is not taken over
const GROUP_OR_OTHER_WRITE = 0o022;

const rootOnly = (p) => { const s = statSync(p); return s.uid === 0 && (s.mode & GROUP_OR_OTHER_WRITE) === 0; };

// → true when only root can change the file at filePath (symlinks resolved, every folder up to / checked).
export function rootOwned(filePath) {
  try {
    let p = realpathSync(filePath);
    if (!rootOnly(p)) return false;
    while (p !== path.dirname(p)) {
      p = path.dirname(p);
      if (!rootOnly(p)) return false;
    }
    return true;
  } catch {
    return false; // gone or unreadable: no declaration
  }
}

// → the declared commands in the head of a script text, [] without a declaration.
export function declarations(text) {
  const found = [];
  for (const line of String(text).split('\n', HEAD_LINES)) {
    const m = DECLARATION.exec(line.trim());
    if (m) found.push(m[1]);
  }
  return found;
}

// → { NAME: value } from the files in paths.target_vars; later files win. Unreadable files are skipped.
export function targetVars(files = config.paths.target_vars) {
  const vars = {};
  for (const file of files || []) {
    let text;
    try { text = readFileSync(file, 'utf8'); } catch { continue; }
    for (const line of text.split('\n')) {
      const m = VAR_LINE.exec(line.trim());
      if (!m) continue;
      const value = m[2].replace(/^(["'])(.*)\1$/, '$2');
      if (PLAIN_VALUE.test(value)) vars[m[1]] = value;
    }
  }
  return vars;
}

// → the declared commands of the script at filePath with text, or null when it has none or is not root-owned.
export function trustedDeclarations(filePath, text) {
  if (!filePath) return null;
  const found = declarations(text);
  return found.length && rootOwned(filePath) ? found : null;
}
