// Fails a test run on a Node older than package.json "engines" with a clear message. Why: better-sqlite3 ships a
// prebuild for the supported ABI only; an older `node` on PATH (#189) segfaults (exit 139) while importing lib/db.js,
// which looks like a crash after the last OK line instead of a wrong-runtime problem.
export const minMajor = (range) => Number(/(\d+)/.exec(String(range ?? ''))?.[1] ?? 0);
export function nodeProblem(version, range) {
  const have = Number(String(version).replace(/^v/, '').split('.')[0]);
  const need = minMajor(range);
  return have < need ? `node ${version} is too old: package.json engines.node is "${range}". Use the Steward runtime (e.g. /opt/node/huidig/bin/node); an older node segfaults in better-sqlite3 (exit 139).` : null;
}
