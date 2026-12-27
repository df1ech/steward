// The gate stamp: proof that the whole test suite was green on exactly one tree (#464). The runner leaves a file named
// after the tree hash; deploy/steward-lever computes the same hash of what it is about to install and refuses without
// that file. It guards against a forgotten step, not against the Steward user (who writes the stamps).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

// The same pipeline as tree_hash() in deploy/steward-lever (bin/test-gate.mjs compares the two).
const HASH = 'find . \\( -path ./node_modules -o -path ./.git \\) -prune -o -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum | cut -d" " -f1';
const KEEP = 20;

export const gateDir = () => process.env.STEWARD_GATE_DIR || '/var/lib/steward/gate';

export function treeHash(root) {
  return execFileSync('bash', ['-c', HASH], { cwd: root, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' } }).trim();
}

// → the stamp file, or null when there is no place for it (a machine without a Steward data folder).
export function writeStamp(hash, note, dir = gateDir()) {
  if (!process.env.STEWARD_GATE_DIR && !fs.existsSync(path.dirname(dir))) return null;
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, hash);
    fs.writeFileSync(file, `${new Date().toISOString()} ${note}\n`);
    const age = (f) => fs.statSync(path.join(dir, f)).mtimeMs;
    for (const old of fs.readdirSync(dir).filter((f) => /^[0-9a-f]{64}$/.test(f)).sort((a, b) => age(b) - age(a)).slice(KEEP)) fs.rmSync(path.join(dir, old), { force: true });
    return file;
  } catch (e) {
    console.log(`gate: no stamp (${e.message})`);
    return null;
  }
}
