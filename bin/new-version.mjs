#!/usr/bin/env node
// Raises the version of steward and puts a line at the top of CHANGELOG.md.
// Scheme: +0.01 per version; after x.99 comes the next whole number.
// Usage: node bin/new-version.mjs "What changed" ["another item" ...]
// Agreement with the user: after EVERY change to steward a new version with a changelog line.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const points = process.argv.slice(2).map((x) => x.trim()).filter(Boolean);
if (!points.length) { console.error('Give at least one description of the change.'); process.exit(1); }

const old = fs.readFileSync(path.join(HERE, 'VERSION'), 'utf8').trim();
let n;
if (/^\d+\.\d{3}$/.test(old)) n = { h: Number(old.split('.')[0]), d: 10 }; // old scheme (0.00x): once to x.10
else if (/^\d+\.\d{2}$/.test(old)) { const [h, d] = old.split('.').map(Number); n = d + 1 > 99 ? { h: h + 1, d: 0 } : { h, d: d + 1 }; }
else { console.error(`VERSION has an unexpected form: ${old}`); process.exit(1); }
const fresh = `${n.h}.${String(n.d).padStart(2, '0')}`;

fs.writeFileSync(path.join(HERE, 'VERSION'), fresh + '\n');
const pj = JSON.parse(fs.readFileSync(path.join(HERE, 'package.json'), 'utf8'));
pj.version = `${n.h}.${n.d}.0`; // semver form of the same version (0.10 = 0.10.0)
fs.writeFileSync(path.join(HERE, 'package.json'), JSON.stringify(pj, null, 2) + '\n');

// The offline page's cache is renamed with every version, so its files are fetched again (#452).
const sw = path.join(HERE, 'public/sw.js');
if (fs.existsSync(sw)) fs.writeFileSync(sw, fs.readFileSync(sw, 'utf8').replace(/(const CACHE = 'steward-offline-)[^']*'/, `$1${fresh}'`));

const cl = path.join(HERE, 'CHANGELOG.md');
const text = fs.readFileSync(cl, 'utf8');
const date = new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
const block = `## ${fresh} (${date})\n\n${points.map((p) => `- ${p}`).join('\n')}\n\n`;
const i = text.indexOf('\n## ');
fs.writeFileSync(cl, i < 0 ? text + '\n' + block : text.slice(0, i + 1) + block + text.slice(i + 1));
console.log(`${old} -> ${fresh}`);
