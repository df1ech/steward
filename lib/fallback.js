// "Allow + fallback first": Steward first makes a fallback for an action and only then performs it.
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { onlyRead, guestNumber, shellCommand } from './target.js';
import { OWN_STATE } from './target/label-words.js';
import { BACKUPS_DIR } from './paths.js';
import { shq } from './shell-quote.js';
import { trimTrailing } from './text.js';
import { ownSshArgs } from './ssh-identity.js';
import { config } from './config.js';
import { spawnPrivileged } from './privileged.js';
import { run as runProgram } from './exec.js';
import { TIME_ZONE } from './time.js';
import { logger } from './log.js';
import { EDIT_TOOLS } from '../public/js/shared-values.js';

// Per target with fallback.kind (config [target.*]): proxmox-snapshot → a snapshot steward-YYYYMMDD-HHMMSS-xxxx of a guest via
// that host (only if the storage supports it, bin/fallback-snapshot.sh); pfsense-config → a copy of config.xml to
// <backups>/pfsense-config-<stamp>-before-steward.xml (kept KEEP_DAYS days); files → a tar of the affected files (fallback.paths /
// fallback.match_dirs) on that machine itself; this machine (self.name) → the root helper paths.helpers.fallback. Every fallback appears in
// the chat and in the change log (paths.helpers.change_log). Old snapshots are removed by a daily run of
// bin/snapshots-clean-up.sh (deploy/examples/snapshot-clean-up/).

const log = logger('fallback');
const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin');
const TARGET_BY_NAME = new Map(Object.entries(config.target).map(([id, t]) => [t.name, { id, ...t }]));
const destination = (t) => (t?.ssh_user && t.addresses[0] ? `${t.ssh_user}@${t.addresses[0]}` : null);
// The host that makes guest snapshots: the target with fallback.kind proxmox-snapshot (and Steward may call it).
const HYPERVISOR = [...TARGET_BY_NAME.values()].find((t) => t.fallback.kind === 'proxmox-snapshot' && t.enabled && destination(t)) || null;
const HYPERVISOR_SSH = destination(HYPERVISOR);
const SELF_NAME = config.self.name;
const parentDir = (p) => path.dirname(p);
// Directories whose paths in a command are saved for a files fallback: fallback.match_dirs, or the parents of fallback.paths.
const matchDirs = (t) => t.fallback.match_dirs ?? unique(t.fallback.paths.map(parentDir));
const SSH_OPT = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10'];
// Per-target key (lib/ssh-identity.js), purpose 'fallback'; [] = the default key.
const sshTo = (target) => [...SSH_OPT, ...ownSshArgs(target, 'fallback'), target];
const PATH_OK = /^\/[\w.@+/-]+$/; // only safe characters: goes unquoted to a shell on the other machine
// System paths, dependencies and the copies of earlier fallbacks (.before-<label>, from an older helper .voor-) are
// never copied again: a copy of a copy only fills the disk.
const LOCAL_NOT = /^\/(proc|sys|dev|run|bin|sbin|lib|lib64|usr\/(bin|sbin|lib|libexec|share)|opt\/node)(\/|$)|\/node_modules\/|\.(?:before|voor)-/;
export const skipsLocal = (p) => LOCAL_NOT.test(p) || p.includes('..');
const MAX_FILES = 20, MAX_SIZE = 50 * 1024 * 1024;
const BUTTON_MAX = 120, CAPTION_MAX = 200;
const SNAPSHOT_MS = config.fallback.timeout_seconds * 1000, TAR_MS = SNAPSHOT_MS * 2 / 3, COPY_MS = SNAPSHOT_MS / 3;
const CHANGE_LOG_MS = 15_000;
const FALLBACK_HELPER = config.paths.helpers.fallback, CHANGE_LOG_HELPER = config.paths.helpers.change_log;
const OUT_MAX = 200_000, ERR_MAX = 20_000;
const TAR_MAX_KB = config.fallback.max_copy_mb * 1024, KEEP_DAYS = config.retention.fallback_days; // both the archives on a target and the copies of a pfSense configuration
const OWN_TAR = '20[0-9]*-[0-9]*.tar'; // the archive names stamp() gives
const CONFIG_MAX = 50_000_000; // a pfSense config.xml with package settings runs to several hundred kB

const commandText = (tool, input) => shellCommand(tool, input) ?? JSON.stringify(input ?? {});
const unique = (a) => [...new Set(a)];
// Paths with at least two components (so not /config or /etc itself) under one of the folders.
function pathsBelow(text, folders) {
  const re = /(?<![\w.~-])\/[\w.@+/-]+/g;
  return unique((text.match(re) || []).map((p) => trimTrailing(p, '.,:;').replace(/\/+$/, '')))
    .filter((p) => PATH_OK.test(p) && !p.includes('..') && folders.some((m) => p.startsWith(m + '/')) && p.split('/').length > 2).slice(0, MAX_FILES);
}
function localPaths(tool, input) {
  if (EDIT_TOOLS.includes(tool)) {
    const p = input?.file_path || input?.notebook_path;
    if (typeof p !== 'string' || !path.isAbsolute(p)) return null;
    return fs.existsSync(p) ? { paths: [p] } : { fresh: p };
  }
  if (shellCommand(tool, input) === null) return null;
  const candidates = unique((commandText(tool, input).match(/(?<![\w.~-])\/[\w.@+/-]+/g) || []).map((p) => trimTrailing(p, '.,:;')));
  const paths = candidates.filter((p) => {
    if (skipsLocal(p)) return false;
    try { const s = fs.statSync(p); return s.isFile() && s.size <= MAX_SIZE; } catch { return false; }
  }).slice(0, MAX_FILES);
  return paths.length ? { paths } : null;
}

// A command that removes a guest or puts it back to an earlier state: every rollback point inside the guest, and every
// snapshot of it, goes along. No button then: it would promise something that is gone a moment later (#752).
const ENDS_GUEST = new RegExp([
  String.raw`(?<![\w.-])(?:pct|qm)\s+(?:destroy|rollback|delsnapshot|restore|template)\b`, String.raw`(?<![\w.-])(?:qmrestore|pct-restore|lvremove)\b`,
  String.raw`(?<![\w.-])zfs\s+(?:destroy|rollback)\b`, String.raw`(?<![\w.-])pvesh\s+(?:delete\b|\w+\s+\S*\/(?:rollback|template)\b)`,
].join('|'));
// A command on the hypervisor that changes the guest itself (its config, its disks): copies of files inside it do not cover that.
const CHANGES_GUEST = /(?<![\w.-])(?:pct|qm)\s+(?:set|resize|move[-_](?:disk|volume)|disk|unlink|cloudinit)\b|(?<![\w.-])pvesh\s+(?:set|create)\s+\S*\/(?:config|resize|move_(?:disk|volume)|unlink)\b/;
// The words of a command without the quotes around them: qm "destroy" 113 is the same command.
const wordsOf = (command) => command.replace(/["'\\]/g, '');

// Can a fallback be made for this action? → { share: [...] } or null (then no button).
// '<hypervisor> + <gast>' (pct exec/set) counts as the guest: the snapshot also covers the guest config.
export function can(tool, input, machine) {
  if (!machine || tool === 'ExitPlanMode' || onlyRead(tool, input)) return null;
  const command = shellCommand(tool, input), words = command === null ? '' : wordsOf(command);
  let names = unique(String(machine).split(' + '));
  const hyp = HYPERVISOR?.name;
  const guests = names.filter((n) => n !== hyp && guestNumber(n));
  if (guests.length && ENDS_GUEST.test(words)) return null;
  if (hyp && names.includes(hyp) && guests.length) names = names.filter((n) => n !== hyp);
  const wholeGuest = CHANGES_GUEST.test(words);
  const share = [];
  for (const n of names) {
    const part = wholeGuest && guests.includes(n) ? snapshotOf(n) : partFor(n, tool, input);
    if (!part && n === SELF_NAME && names.length > 1) continue; // `ssh ha … > /tmp/x`: nothing here to copy, the button names what is
    if (!part) return null;
    share.push(part);
  }
  return share.length ? { share } : null;
}
const snapshotOf = (n) => (guestNumber(n) && HYPERVISOR_SSH ? { kind: 'guest', machine: n, id: guestNumber(n) } : null);
// The fallback part for one machine, or null if none can be made (then the whole action gets no fallback).
function partFor(n, tool, input) {
  const t = TARGET_BY_NAME.get(n);
  const fk = t?.enabled && destination(t) ? t.fallback.kind : null;
  if (fk === 'pfsense-config') return { kind: 'pfsense', machine: n };
  if (fk === 'files' && t.fallback.paths.length) { const p = pathsBelow(commandText(tool, input), matchDirs(t)); return { kind: 'files', machine: n, paths: p.length ? p : t.fallback.paths }; }
  if (n === SELF_NAME || n === OWN_STATE) { const l = fs.existsSync(FALLBACK_HELPER) && localPaths(tool, input); return l ? { kind: 'local', machine: SELF_NAME, ...l } : null; }
  return snapshotOf(n);
}

// Short description for the button (key + values, translated in the browser).
export function buttonText(k) {
  const s = k.share.map((d) => d.kind === 'guest' ? `snapshot ${d.machine}` : d.kind === 'pfsense' ? 'config.xml' : d.kind === 'local' && d.fresh ? path.basename(d.fresh) : `${d.machine}: ${(d.paths || []).map((p) => path.basename(p)).join(', ')}`);
  return s.join(' + ').slice(0, BUTTON_MAX);
}

// Seconds plus a random suffix: two fallbacks in the same second must never share a tar, copy, label or snapshot name.
export function stamp(d = new Date()) {
  const uniq = crypto.randomBytes(2).toString('hex');
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(d).map((x) => [x.type, x.value]));
  return { date: `${p.year}${p.month}${p.day}`, time: `${p.hour}${p.minute}${p.second}`, uniq, full: `${p.year}${p.month}${p.day}-${p.hour}${p.minute}${p.second}-${uniq}` };
}

// Run a program (root: through the privileged helper). → { code, stdout, error }
/** @param {string} cmd @param {string[]} args @param {{ input?: string | null, ms?: number, root?: boolean, outMax?: number }} [options] */
async function run(cmd, args, { input = null, ms, root = false, outMax = OUT_MAX } = {}) {
  const r = await runProgram(cmd, args, { input, timeoutMs: ms, spawner: root ? spawnPrivileged : undefined, outMax, errMax: ERR_MAX });
  return { code: r.code, stdout: r.stdout, truncated: r.truncated, error: r.error ?? `${r.stderr}${r.timedOut ? ' (time-out)' : ''}` };
}
const lastOutputLine = (s) => String(s).trim().split('\n').filter(Boolean).pop() || '';

// What would happen (dry) or happens per part. Each result: { ok, machine, kind, …, back, reason }.
const failure = (d, reason) => ({ ok: false, machine: d.machine, kind: d.kind, reason });
// The remote scripts start a failure line with NONE or ERROR; GEEN/FOUT is the same from an older copy of the script.
export const lastLines = (r) => (lastOutputLine(r.stdout) || lastOutputLine(r.error) || `code ${r.code}`).replace(/^(NONE|ERROR|GEEN|FOUT) /, '');
async function guestSnapshot(d, st, dry) {
  const name = `steward-${st.full}`;
  const cmd = ['ssh', ...sshTo(HYPERVISOR_SSH), 'sh', '-s', String(d.id), name, String(config.fallback.snapshots_keep), String(config.fallback.storage_max_percent)];
  if (dry) return { ok: true, dry: true, machine: d.machine, kind: d.kind, command: `${cmd.join(' ')} < ${BIN}/fallback-snapshot.sh` };
  const r = await run(cmd[0], cmd.slice(1), { input: fs.readFileSync(path.join(BIN, 'fallback-snapshot.sh'), 'utf8'), ms: SNAPSHOT_MS });
  const m = /^OK (pct|qm) (\d+) (\S+)/m.exec(r.stdout);
  if (!m) return failure(d, lastLines(r));
  return { ok: true, machine: d.machine, kind: d.kind, name: m[3], guest: `${m[1] === 'pct' ? 'CT' : 'VM'} ${m[2]}`, back: `ssh ${HYPERVISOR_SSH} ${m[1]} rollback ${m[2]} ${m[3]}` };
}
// The copies this file made itself, by their full name; a copy somebody made by hand (another ending) stays.
const OWN_CONFIG = /^pfsense-config-\d{8}-\d{6}(?:-[0-9a-f]{4})?-before-steward\.xml$/;
// Such a copy holds every password and key of the firewall, so the old ones go after a new one has been made. Never fails
// the rollback point itself.
export function dropOldConfigs(folder = BACKUPS_DIR, now = Date.now()) {
  let gone = 0;
  try {
    for (const name of fs.readdirSync(folder)) {
      const p = path.join(folder, name);
      if (!OWN_CONFIG.test(name)) continue;
      const st = fs.lstatSync(p, { throwIfNoEntry: false });
      if (st?.isFile() && now - st.mtimeMs > KEEP_DAYS * 86_400_000) { fs.rmSync(p, { force: true }); gone++; }
    }
  } catch (e) { log.warn('old pfSense copies not removed', { err: e }); }
  if (gone) log.info('old pfSense copies removed', { count: gone, days: KEEP_DAYS });
  return gone;
}
async function pfsenseCopy(d, st, dry) {
  const target = `${BACKUPS_DIR}/pfsense-config-${st.full}-before-steward.xml`;
  const cmd = ['ssh', ...sshTo(destination(TARGET_BY_NAME.get(d.machine))), 'cat /cf/conf/config.xml'];
  if (dry) return { ok: true, dry: true, machine: d.machine, kind: d.kind, command: `${cmd.slice(0, -1).join(' ')} '${cmd.at(-1)}' > ${target}` };
  const r = await run(cmd[0], cmd.slice(1), { ms: COPY_MS, outMax: CONFIG_MAX });
  if (r.truncated) return failure(d, 'config.xml is larger than the copy limit');
  if (r.code !== 0 || !r.stdout.includes('</pfsense>')) return failure(d, `config.xml not read (${lastOutputLine(r.error) || `code ${r.code}`})`);
  fs.writeFileSync(target, r.stdout, { mode: 0o600 });
  dropOldConfigs();
  return { ok: true, machine: d.machine, kind: d.kind, paths: ['/cf/conf/config.xml'], copy: target, back: `pfSense-GUI → Diagnostics → Backup & Restore → Restore ${target}` };
}
// The script that runs on the target machine (sh -s) and writes an uncompressed tar. Explicitly named paths are never
// excluded (GNU tar applies --exclude to command-line names too): one tar call with a NUL-separated list holds the named
// files (for *.db also an existing -wal/-shm), and per named folder everything except *.db / *.db-* files (those are
// listed as skipped lines). OK only if tar exits 0 AND its listing contains every requested path; otherwise ERROR (and the
// partial archive is removed). The copies hold files that only root may read, so archive, folder and lists are for the
// owner alone, also the archives an earlier version left readable. Too large is refused before anything is written, and
// archives of this script that are older than keepDays go after a successful copy.
export function filesScript(folder, tar, paths, { maxKb = TAR_MAX_KB, keepDays = KEEP_DAYS } = {}) {
  return `umask 077
M=${shq(folder)}; T=${shq(tar)}; mkdir -p "$M" || exit 5
case "\${M##*/}" in steward*) chmod 700 "$M" || exit 5;; esac
chmod 600 "$M"/${OWN_TAR} 2>/dev/null
W=$(mktemp -d) || exit 5; L=$W/l; Q=$W/q; S=$W/s; V=$W/v; : > "$L"; : > "$Q"; : > "$S"
trap 'rm -rf "$W"' EXIT INT TERM
n=0
add() { printf '%s\\0' "$1" >> "$L"; printf '%s\\n' "$1" >> "$Q"; }
for p in ${paths.map(shq).join(' ')}; do
  [ -e "$p" ] || continue
  n=$((n+1)); add "$p"
  case "$p" in *.db) for x in "$p-wal" "$p-shm"; do [ -e "$x" ] && add "$x"; done;; esac
  if [ -d "$p" ]; then
    find "$p" \\( -name '*.db' -o -name '*.db-*' \\) -prune -o ! -path "$p" -print0 >> "$L"
    find "$p" ! -path "$p" \\( -name '*.db' -o -name '*.db-*' \\) -prune -print >> "$S"
  fi
done
[ "$n" -gt 0 ] || { echo "NONE none of the files exists"; exit 4; }
fail() { rm -f "$T"; echo "ERROR $1"; exit 5; }
kb=$(xargs -0 ls -dln < "$L" 2>/dev/null | awk '{ s += $5 } END { printf "%d", s / 1024 }')
[ "$kb" -le ${maxKb} ] || fail "the files take $kb kB, more than ${maxKb} kB"
tar --no-recursion --null -cf "$T" -T "$L" 2>/dev/null; rc=$?
[ "$rc" -eq 0 ] || fail "tar failed (code $rc)"
tar --quoting-style=literal -tf "$T" > "$V" 2>/dev/null || fail "tar listing failed"
norm() { sed -e 's#^/*##' -e 's#^\\(\\./\\)*##' -e 's#/*$##'; }
norm < "$V" > "$V.n"; norm < "$Q" > "$Q.n"
miss=$(grep -Fxvf "$V.n" "$Q.n" | head -1)
[ -z "$miss" ] || fail "tar archive misses $miss"
while IFS= read -r x; do [ -n "$x" ] && printf 'skipped %s\\n' "$x"; done < "$S"
find "$M" -maxdepth 1 -type f -name '${OWN_TAR}' -mtime +${keepDays} -exec rm -f {} + 2>/dev/null
echo "OK $T $(tr '\\n' ' ' < "$Q" | sed 's/ $//')"
`;
}
async function filesTar(d, st, dry) {
  const t = TARGET_BY_NAME.get(d.machine);
  const dest = destination(t);
  const asRoot = t.ssh_user === 'root'; // otherwise via sudo
  const folder = t.fallback.remote_dir || '/var/backups/steward-fallback';
  const tar = `${folder}/${st.full}.tar`;
  const paths = d.paths.filter((p) => PATH_OK.test(p));
  const script = filesScript(folder, tar, paths);
  const cmd = ['ssh', ...sshTo(dest), ...(asRoot ? ['sh', '-s'] : ['sudo', 'sh', '-s'])];
  if (dry) return { ok: true, dry: true, machine: d.machine, kind: d.kind, command: `${cmd.join(' ')} <<'EOF'\n${script}EOF` };
  const r = await run(cmd[0], cmd.slice(1), { input: script, ms: TAR_MS });
  const m = /^OK (\S+) (.*)$/m.exec(r.stdout);
  if (!m) return failure(d, lastLines(r));
  const skipped = [...r.stdout.matchAll(/^skipped (.*)$/gm)].map((x) => x[1]);
  return { ok: true, machine: d.machine, kind: d.kind, paths: m[2].split(' '), copy: m[1], ...(skipped.length ? { skipped, note: `not copied (database files): ${skipped.slice(0, 5).join(', ')}${skipped.length > 5 ? ` … (+${skipped.length - 5})` : ''}` } : {}), back: `ssh ${dest} ${asRoot ? '' : 'sudo '}tar -xpf ${m[1]} -C /` };
}
async function localCopy(d, st, dry) {
  if (d.fresh) return { ok: true, dry, machine: d.machine, kind: d.kind, fresh: d.fresh, back: `rm ${shq(d.fresh)}` };
  const label = `steward-${st.time}-${st.uniq}`;
  const args = ['file', label, ...d.paths];
  if (dry) return { ok: true, dry: true, machine: d.machine, kind: d.kind, command: `${path.basename(FALLBACK_HELPER)} ${args.join(' ')}` };
  const r = await run(FALLBACK_HELPER, args, { ms: COPY_MS, root: true });
  if (r.code !== 0) return failure(d, lastOutputLine(r.stdout) || lastOutputLine(r.error) || `code ${r.code}`);
  // The helper names the copies itself, one "OK <copy>" line per path in the given order.
  const head = [...r.stdout.matchAll(/^OK (\S+)$/gm)].map((m) => m[1]);
  if (head.length !== d.paths.length) return failure(d, `the fallback helper reported ${head.length} copies for ${d.paths.length} paths`);
  return { ok: true, machine: d.machine, kind: d.kind, paths: d.paths, copy: head.join(' '), back: d.paths.map((p, i) => `cp -a ${shq(head[i])} ${shq(p)}`).join('; ') };
}
const MAKERS = { guest: guestSnapshot, pfsense: pfsenseCopy, files: filesTar, local: localCopy };
const makePart = (d, st, dry) => (MAKERS[d.kind] ? MAKERS[d.kind](d, st, dry) : failure(d, 'unknown kind'));

// Makes the fallback for all parts, in order; stops at the first error. Every successful fallback goes into the change log
// (not when dry). → { ok, share: [results], reason }
export async function make(k, { caption = '', dry = false, changeLog = fs.existsSync(CHANGE_LOG_HELPER) ? CHANGE_LOG_HELPER : null, by = null } = {}) {
  const st = stamp(), results = [];
  for (const d of k.share) {
    let r;
    try { r = await makePart(d, st, dry); } catch (e) { r = { ok: false, machine: d.machine, kind: d.kind, reason: e.message }; }
    results.push(r);
    if (!r.ok) return { ok: false, share: results, reason: `${r.machine}: ${r.reason}` };
    if (!dry && changeLog) {
      const what = r.kind === 'guest' ? `snapshot ${r.name} of ${r.guest}` : r.fresh ? `new file ${r.fresh} (no copy needed)` : `copy ${r.copy}`;
      await run(changeLog, [`Steward fallback (${r.machine})`, `${what}, before: ${String(caption).slice(0, CAPTION_MAX)} (Allow + rollback point first)${by ? ` [web user: ${by}]` : ''}`, r.back], { ms: CHANGE_LOG_MS, root: true });
    }
  }
  return { ok: true, share: results };
}
