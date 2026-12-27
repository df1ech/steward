// single place for actions that need root. Under root (today's situation) the command is executed directly,
// so behaviour is unchanged; as any other OS user (e.g. `steward`) it goes through `sudo -n`, which only works for the
// exact commands in deploy/sudoers.steward. Use absolute command paths: sudoers matches on the full path.
import { spawn, spawnSync, execFile } from 'node:child_process';

export const isRoot = () => typeof process.getuid === 'function' && process.getuid() === 0;

// → { cmd, args } as it should really be executed.
export function privilegedCommand(cmd, args = []) {
  return isRoot() ? { cmd, args } : { cmd: 'sudo', args: ['-n', '--', cmd, ...args] };
}

// Synchronous (spawnSync); returns the spawnSync result.
export function runPrivileged(cmd, args = [], options = {}) {
  const c = privilegedCommand(cmd, args);
  return spawnSync(c.cmd, c.args, options);
}

// execFile with a callback.
export function execPrivileged(cmd, args, options, callback) {
  const c = privilegedCommand(cmd, args);
  return execFile(c.cmd, c.args, options, callback);
}

// spawn (streams).
export function spawnPrivileged(cmd, args, options) {
  const c = privilegedCommand(cmd, args);
  return spawn(c.cmd, c.args, options);
}
