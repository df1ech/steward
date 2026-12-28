// Which tests belong to a change (node bin/run-tests.mjs --changed DIR): the tree is compared with DIR, the running app.
// A text change needs only the quick checks, a code change also the tests that name a changed file, and a wide change
// (test fixtures, dependencies, many files) the whole suite.
import fs from 'node:fs';
import path from 'node:path';

const QUICK = ['test-code-hygiene.mjs', 'test-lint.mjs', 'test-no-site-data.mjs'];
const MAX_FILES = 10; // more changed code files than this is a wide change
const LEFT_OUT = new Set(['node_modules', '.git']);
const TEXT = /^(docs\/|LICENSE|VERSION$|[^/]+\.md$)/;
const WIDE = /^(bin\/fixtures\/|package-lock\.json$|package\.json$)/;
const TEST = /^bin\/(test-[^/]+\.mjs)$/;
// What bin/new-version.mjs changes in a file that is otherwise code.
const VERSION_LINE = { 'package.json': /^ *"version": .*$/m, 'public/sw.js': /^const CACHE = 'steward-offline-.*$/m };

function listFiles(root, dir = '') {
  return fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) => {
    const name = path.posix.join(dir, e.name);
    if (!dir && LEFT_OUT.has(e.name)) return [];
    return e.isDirectory() ? listFiles(root, name) : [name];
  });
}

function sameContent(root, base, name) {
  const [a, b] = [root, base].map((d) => { try { return fs.readFileSync(path.join(d, name)); } catch { return null; } });
  if (!a || !b) return false;
  const line = VERSION_LINE[name];
  return a.equals(b) || (!!line && a.toString().replace(line, '') === b.toString().replace(line, ''));
}

export function changedFiles(root, base) {
  return [...new Set([...listFiles(root), ...listFiles(base)])].filter((f) => !sameContent(root, base, f)).sort();
}

// Does this source name the file (import, path or string)? By its base name, so a namesake costs an extra test at most.
function names(source, file) {
  const base = path.posix.basename(file).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^\\w.-])${base}(?![\\w-])`, 'm').test(source);
}

// → { full: reason | null, tests: file names, untested: changed code files that no test names }
export function selectTests(root, base) {
  const code = changedFiles(root, base).filter((f) => !TEXT.test(f));
  const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  const all = listFiles(root);
  const tests = all.filter((f) => TEST.test(f)).map((f) => ({ name: path.posix.basename(f), source: read(f) }));
  const wide = code.find((f) => WIDE.test(f));
  if (wide) return { full: `${wide} changed`, tests: [], untested: [] };
  if (code.length > MAX_FILES) return { full: `${code.length} code files changed`, tests: [], untested: [] };
  const naming = (file) => tests.filter((t) => names(t.source, file)).map((t) => t.name);
  const picked = new Set(tests.map((t) => t.name).filter((n) => QUICK.includes(n)));
  const untested = [];
  for (const file of code) {
    const own = TEST.exec(file);
    let found = naming(file);
    if (own) found = tests.some((t) => t.name === own[1]) ? [own[1]] : [];
    // No test names it: the tests of the modules that use it.
    else if (!found.length) found = all.filter((f) => /^(lib|public\/js|bin)\/.*\.m?js$|^server\.js$/.test(f) && !TEST.test(f) && f !== file && names(read(f), file)).flatMap(naming);
    if (!found.length && !own) untested.push(file);
    for (const name of found) picked.add(name);
  }
  return { full: null, tests: [...picked].sort(), untested };
}
