// One SSH identity per target host, so the steward process holds no shared key for every host.
// Steward's own SSH calls (fallback.js, backup.js, local.js) ask here which key file to use.
//
// Lookup for a host (+ optional purpose, e.g. 'backup'), first existing file wins:
//   1. env STEWARD_SSH_KEY_<ID>_<PURPOSE>         (absolute path)
//   2. <ssh dir>/id_ed25519_<id>_<purpose>
//   3. env STEWARD_SSH_KEY_<ID>                   (absolute path)
//   4. identity_file of the target in config     (absolute path)
//   5. machines.json entry field "ssh_key"        (file name in the ssh dir, or absolute path; see target.js)
//   6. <ssh dir>/id_ed25519_<id>
// <id> is the target id from config (targets with an ssh_user), or the slug of a machines.json name that has ssh_key.
// Found: ['-o', 'IdentitiesOnly=yes', '-i', <file>] (only that key, no agent, no default key).
// Nothing found: [], and ownSshArgs() then takes the key that ~/.ssh/config names for the host, or leaves it to ssh (the
// default key), so a target keeps working until its own key exists. The ssh dir is paths.ssh_dir.
// Steward's own SSH calls do not read ~/.ssh/config (#743): the user Steward runs as can write it, and a line in it can send a
// known address elsewhere or start a program. Only a key file and a port are taken from it.
import fs from 'node:fs';
import path from 'node:path';
import { hostMachine, sshKeyOf, machineIps } from './target.js';
import { config, sshKeyFromEnv } from './config.js';
import { sshHost, sshName } from './target/ssh-config.js';

// Targets Steward itself logs in to (they have an ssh_user): machine name → key id.
const OWN_SSH = Object.entries(config.target).filter(([, t]) => t.ssh_user);
export const KEY_IDS = Object.fromEntries(OWN_SSH.map(([id, t]) => [t.name, id]));
const IDENTITY_FILE = Object.fromEntries(OWN_SSH.filter(([, t]) => t.identity_file).map(([id, t]) => [id, t.identity_file]));
export const sshDir = () => config.paths.ssh_dir;
const ID_OK = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const slug = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
const isKeyFile = (f) => { try { return path.isAbsolute(f) && fs.statSync(f).isFile(); } catch { return false; } };

// Key id of a host ('root@192.0.2.240', 'workstation', …) or null (not a known machine).
export function keyId(host) {
  const m = hostMachine(host);
  if (!m || m === 'local') return null;
  if (KEY_IDS[m]) return KEY_IDS[m];
  return sshKeyOf(m) ? slug(m) || null : null;
}

// The candidates in lookup order, with where they come from (also used by the report in bin/ssh-keys-per-target.sh).
export function candidates(host, purpose = '') {
  const id = keyId(host);
  if (!id || !ID_OK.test(id)) return [];
  const dir = sshDir(), p = purpose && ID_OK.test(purpose) ? purpose : '';
  const out = [];
  if (p) {
    const fromEnv = sshKeyFromEnv(id, p);
    if (fromEnv) out.push(fromEnv);
    out.push({ file: path.join(dir, `id_ed25519_${id}_${p}`), from: 'ssh dir (purpose)' });
  }
  const fromEnv = sshKeyFromEnv(id);
  if (fromEnv) out.push(fromEnv);
  if (IDENTITY_FILE[id]) out.push({ file: IDENTITY_FILE[id], from: 'config identity_file' });
  const fromJson = sshKeyOf(hostMachine(host));
  if (fromJson) out.push({ file: path.isAbsolute(fromJson) ? fromJson : path.join(dir, fromJson), from: 'machines.json ssh_key' });
  out.push({ file: path.join(dir, `id_ed25519_${id}`), from: 'ssh dir' });
  return out;
}

// → { file, from } of the key that will be used, or null (fallback to ssh's default choice).
export function identity(host, purpose = '') {
  return candidates(host, purpose).find((c) => isKeyFile(c.file)) || null;
}

// ssh arguments for a host; put them before the host on the ssh command line.
export function identityArgs(host, purpose = '') {
  const k = identity(host, purpose);
  return k ? ['-o', 'IdentitiesOnly=yes', '-i', k.file] : [];
}

// The same for Steward's own calls, without the settings of the user: put them before the host.
export const NO_USER_CONFIG = ['-F', '/dev/null'];
export function ownSshArgs(host, purpose = '') {
  const own = identityArgs(host, purpose), { keys, port } = sshHost(sshName(String(host ?? '')));
  return [...NO_USER_CONFIG, ...(port ? ['-p', port] : []), ...(own.length ? own : keys.filter(isKeyFile).flatMap((k) => ['-i', k]))];
}

// Purposes Steward's own code uses (fallback.js 'fallback', backup.js 'backup', local.js 'local'), for the report.
// They follow from the config: a fallback.kind, or a service ([backup], [local_llm]) that points at the target.
const purposesOf = (id, t) => [...(t.fallback.kind ? ['fallback'] : []), ...(config.backup.target === id ? ['backup'] : []), ...(config.local_llm.target === id ? ['local'] : [])];
export const PURPOSES = Object.fromEntries(OWN_SSH.map(([id, t]) => [id, purposesOf(id, t)]).filter(([, p]) => p.length));
// Host names besides the IPs for a suggested ~/.ssh/config block (Claude's own ssh commands do not use -i).
export const CONFIG_NAMES = Object.fromEntries(OWN_SSH.map(([id, t]) => [id, [...t.hostnames]]));
// [{ id, machine, ips, names, purposes }] for the fixed targets.
export function targets() {
  return Object.entries(KEY_IDS).map(([machine, id]) => ({ id, machine, ips: machineIps(machine), names: CONFIG_NAMES[id] || [], purposes: PURPOSES[id] || [] }));
}
