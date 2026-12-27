#!/usr/bin/env node
// The linter is part of the gate (#469): no error, and every exception in biome.json still has a finding (exceptions
// may only shrink). Biome is not a dependency of the app: it is taken from BIOME or from the usual places.
// optional: devtools
// Usage: node bin/test-lint.mjs   (BIOME=/path/to/biome to choose the binary)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { counter } from './fixtures/harness.mjs';
import { findTool } from './fixtures/devtools.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const biome = findTool('biome', 'BIOME');
if (!biome) { console.log('SKIP biome not found (set BIOME)'); process.exit(77); }

const { ok, done } = counter();

function lint(cwd) {
  const r = spawnSync(biome, ['lint', '--reporter=json', '--max-diagnostics=2000', '.'], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  let diagnostics = null;
  try { diagnostics = JSON.parse(r.stdout).diagnostics; } catch { /* no report: the linter itself failed */ }
  const list = (diagnostics ?? []).map((d) => ({ severity: d.severity, category: String(d.category), file: String(d.location?.path?.file ?? d.location?.path ?? '') }));
  return { ran: Array.isArray(diagnostics), list };
}

// The (file pattern, rule) pairs of the overrides that no finding uses any more.
export function deadExceptions(config, list) {
  const dead = [];
  for (const o of config.overrides ?? []) {
    const rules = Object.entries(o.linter?.rules ?? {}).flatMap(([group, set]) => Object.keys(set).map((r) => `lint/${group}/${r}`));
    for (const pattern of o.includes) {
      for (const rule of rules) if (!list.some((d) => d.category === rule && path.matchesGlob(d.file, pattern))) dead.push(`${pattern} ${rule.split('/').pop()}`);
    }
  }
  return dead;
}

const probe = fs.mkdtempSync(path.join(os.tmpdir(), 'steward-lint-'));
fs.writeFileSync(path.join(probe, 'biome.json'), fs.readFileSync(path.join(ROOT, 'biome.json')));
fs.writeFileSync(path.join(probe, 'bad.js'), 'export const x = () => missing;\n');
const bad = lint(probe);
ok(bad.ran && bad.list.some((d) => d.severity === 'error' && d.category.endsWith('noUndeclaredVariables')), 'the check reports an error in a probe tree');
fs.rmSync(probe, { recursive: true, force: true });

const real = lint(ROOT);
const errors = real.list.filter((d) => d.severity === 'error' || d.severity === 'fatal');
ok(real.ran && !errors.length, 'biome lint reports no error', errors.slice(0, 20).map((d) => `${d.file} ${d.category}`).join(' | '));
const dead = deadExceptions(JSON.parse(fs.readFileSync(path.join(ROOT, 'biome.json'), 'utf8')), real.list);
ok(!dead.length, 'every exception in biome.json still has a finding', dead.join(' | '));
done();
