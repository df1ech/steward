// Trust self check for the status page and `steward config check`: Steward's own trust anchors (every file of the app,
// its systemd unit, /etc/steward, sudoers, root helpers, the node binary the service runs) must not be changeable by
// the user Steward runs as; otherwise a turn could change the very code that asks for approval. Detection and an alert
// only: Steward never changes rights itself. The checks have the shape of lib/status.js: { id, name, state, text, w }.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config, APP_DIR } from './config.js';
import { CLAUDE_BIN, OS_USER } from './paths.js';
import { listed } from './claude-config-check.js';
import { machinesState } from './target/machines.js';

const NOT_CODE = new Set(['.git']); // history: only the delivery helper uses it, as root
const UNIT_FOLDERS = ['/etc/systemd/system', '/run/systemd/system', '/usr/local/lib/systemd/system', '/usr/lib/systemd/system'];
const MAX_LISTED = 4, MAX_LINES = 20;
const KEEP_MS = 600_000;

// A folder and everything below it, links not followed.
function treePaths(dir) {
  const list = [dir];
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { /* missing or unreadable */ }
  for (const e of entries) {
    if (NOT_CODE.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) for (const x of treePaths(p)) list.push(x);
    else list.push(p);
  }
  return list;
}

// The systemd unit this process runs in, from the text of /proc/self/cgroup; null outside a service.
export function serviceUnit(cgroup) {
  if (cgroup === undefined) try { cgroup = fs.readFileSync('/proc/self/cgroup', 'utf8'); } catch { cgroup = ''; }
  return cgroup.match(/[^/\s]+\.service(?=\/|\s|$)/g)?.at(-1) ?? null;
}
const unitPaths = (unit, folders) => (unit ? folders.flatMap((d) => [d, path.join(d, unit), ...['service.d', `${unit}.d`].flatMap((x) => treePaths(path.join(d, x)))]) : []);

// Every path whose writability breaks the trust model. Missing paths are skipped (an absent helper is reported elsewhere).
export function trustAnchors({ appDir = APP_DIR, configDir = config.dir, user = OS_USER, helpers = config.paths.helpers, node = process.execPath, unit = serviceUnit(), unitFolders = UNIT_FOLDERS } = {}) {
  const list = treePaths(appDir);
  // conf.d decides the settings like steward.toml; the credentials are data of Steward, not rules.
  if (configDir) list.push(...treePaths(configDir).filter((p) => !path.relative(configDir, p).split(path.sep).includes('credentials')));
  list.push('/etc/sudoers', '/etc/sudoers.d', path.join('/etc/sudoers.d', user), ...unitPaths(unit, unitFolders));
  list.push(...Object.values(helpers || {}).filter(Boolean), node);
  return [...new Set(list.map((p) => path.resolve(p)))];
}

const canWrite = (p) => { try { fs.accessSync(p, fs.constants.W_OK); return true; } catch { return false; } };
// May this user add and rename in a folder, and does the sticky bit keep it off the files of others?
function folderState(dir) {
  if (!canWrite(dir)) return { open: false, sticky: false };
  try { return { open: true, sticky: (fs.statSync(dir).mode & 0o1000) !== 0 }; } catch { return { open: true, sticky: false }; } // vanished
}

// Why `uid` could change p: [] when it cannot. Checks the path itself (write access, ownership = may chmod), the target
// of a symlink, and the parent folder (replace by rename; a sticky folder only lets the owner of an entry do that).
// folders: a Map that remembers the answer per parent folder, for a long list.
export function writableReasons(p, uid = process.getuid(), folders = new Map()) {
  const st = statOf(p);
  return st ? reasonsFor(p, st, uid, folders) : [];
}
// null when the path is missing, or lies in a folder this user may not enter (cloud images make /etc/sudoers.d 0750): it
// cannot be changed there either, and the folder itself is an anchor of its own.
function statOf(p) {
  try { return fs.lstatSync(p, { throwIfNoEntry: false }) ?? null; } catch (e) { if (e.code === 'EACCES') return null; throw e; }
}
// onTheWay: p is a folder above an anchor. Writing in a sticky one of another user (like /tmp) replaces nothing in it.
function reasonsFor(p, st, uid, folders, onTheWay = false) {
  const why = [];
  const parent = path.dirname(p);
  if (parent !== p) {
    if (!folders.has(parent)) folders.set(parent, folderState(parent));
    const { open, sticky } = folders.get(parent);
    if (open && (!sticky || st.uid === uid)) why.push('folder writable');
  }
  if (st.isSymbolicLink()) {
    let real;
    try { real = fs.realpathSync(p); } catch { return why; } // dangling: only the link itself matters
    return [...why, ...writableReasons(real, uid, folders).map((r) => `link target ${r}`)];
  }
  if (st.uid === uid) why.push('owned');
  if (canWrite(p) && !(onTheWay && st.uid !== uid && (st.mode & 0o1000))) why.push('writable');
  return why;
}

// → { root, user, checked, writable: [{ path, why }] }. As root everything is writable: the check does not apply.
export function trustState(anchors = trustAnchors(), uid = process.getuid()) {
  const user = (() => { try { return os.userInfo().username; } catch { return String(uid); } })();
  if (uid === 0) return { root: true, user, checked: 0, writable: [] };
  const folders = new Map(), writable = [];
  let checked = 0;
  const look = (p, onTheWay) => {
    const st = statOf(p);
    if (!st) return false;
    const why = reasonsFor(p, st, uid, folders, onTheWay);
    if (why.length) writable.push({ path: p, why });
    return true;
  };
  for (const p of anchors) if (look(p, false)) checked++;
  // Every folder above an anchor: whoever can replace one of them replaces what is below it.
  const seen = new Set(anchors);
  for (const p of anchors) {
    for (let dir = path.dirname(p); dir !== path.dirname(dir) && !seen.has(dir); dir = path.dirname(dir)) { seen.add(dir); look(dir, true); }
  }
  return { root: false, user, checked, writable };
}
// The state of the running installation, looked at again after KEEP_MS: it is thousands of files.
const kept = { at: -Infinity, state: null };
export function currentTrust(now = Date.now()) {
  if (!kept.state || now - kept.at >= KEEP_MS) Object.assign(kept, { at: now, state: trustState() });
  return kept.state;
}

export function trustCheck({ admin = true, state = currentTrust() } = {}) {
  const name = 'Trust anchors';
  if (state.root) return { id: 'trust', name, state: 'ok', text: 'not applicable: Steward runs as root', w: {} };
  if (!state.writable.length) return { id: 'trust', name, state: 'ok', text: '{n} checked, none writable by {u}', w: { n: state.checked, u: state.user } };
  // Paths only for admins: they show where the installation is weak.
  const l = admin ? listed(state.writable.map((x) => `${x.path} (${x.why.join(', ')})`), MAX_LISTED) : '-';
  return { id: 'trust', name, state: 'error', text: '{n} writable by {u}, so a turn could change the approval path: {l}', w: { n: state.writable.length, u: state.user, l } };
}

// The Claude CLI asks for permission itself, so whoever replaces that program skips the question. Its installer puts it in
// the home folder of the user, so this is a warning about how it was installed and not an alarm like the anchors.
export function cliProgramCheck({ admin = true, bin = CLAUDE_BIN, uid = process.getuid() } = {}) {
  const name = 'Claude CLI program';
  const c = (state, text, w = {}) => ({ id: 'trust-cli', name, state, text, w });
  if (uid === 0) return c('ok', 'not applicable: Steward runs as root');
  if (!fs.existsSync(bin)) return c('warn', 'not found');
  if (!writableReasons(bin, uid).length) return c('ok', 'only root can change it');
  return c('warn', 'can be changed by the user Steward runs as, so a turn could replace the program that asks for approval: {p}', { p: admin ? bin : '-' });
}

// The list of machines that supplements targets.toml (lib/target/machines.js).
export function machinesCheck({ admin = true, state = machinesState() } = {}) {
  const name = 'Machine list';
  const c = (s, text, w = {}) => ({ id: 'machines', name, state: s, text, w: { f: admin ? state.file : '-', n: state.known, l: admin ? listed(state.proposed, MAX_LISTED) : '-', ...w } });
  if (state.state === 'untrusted') return c('warn', '{f} is ignored: others than root can change it');
  if (state.state === 'broken') return c('warn', '{f} is ignored: not readable');
  if (state.proposed.length) return c('warn', '{n} machines known; proposed in the data folder but not on the list: {l}');
  return state.state === 'ok' ? c('ok', '{n} machines known') : c('ok', '{n} machines known, no extra list');
}

// Lines for `steward config check` (warnings: a weak installation still starts, but the admin sees it).
export function trustLines(state = trustState()) {
  const lines = state.writable.slice(0, MAX_LINES).map((x) => `warning: trust: ${x.path} is changeable by ${state.user} (${x.why.join(', ')})`);
  return state.writable.length > MAX_LINES ? [...lines, `warning: trust: and ${state.writable.length - MAX_LINES} more`] : lines;
}
export function warningLines(checks = [cliProgramCheck(), machinesCheck()]) {
  return checks.filter((c) => c.state !== 'ok').map((c) => `warning: ${c.name}: ${c.text.replace(/\{(\w+)\}/g, (_, k) => String(c.w[k] ?? ''))}`);
}
