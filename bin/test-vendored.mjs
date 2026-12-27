#!/usr/bin/env node
// Files in public/ that no tool keeps an eye on. Libraries copied into public/vendor are in no lock file (#863): each
// one is named in lib/dep-scan.js (the weekly scan asks OSV about it), and its file is exactly the one its LICENSE
// names, by version and SHA-256. The status bar icon of notifications is drawn from its transparency alone (#869):
// a mostly opaque picture shows as a solid block.
import './fixtures/env.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const { VENDORED } = await import('../lib/dep-scan.js');
const pub = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const vendor = path.join(pub, 'vendor');
let bad = 0;
const ok = (good, what) => { console.log(`${good ? 'OK  ' : 'FAIL'} ${what}`); if (!good) bad++; };

ok(fs.readdirSync(vendor).sort().join() === VENDORED.map((v) => v.name).sort().join(), 'the scan names every directory of public/vendor');
for (const v of VENDORED) {
  const dir = path.join(vendor, v.name);
  const licence = fs.readFileSync(path.join(dir, 'LICENSE'), 'utf8');
  ok(licence.includes(`${v.name} ${v.version}`), `${v.name}: LICENSE names version ${v.version}`);
  const files = fs.readdirSync(dir).filter((f) => f !== 'LICENSE');
  const hashes = [...licence.matchAll(/SHA-256:\s+([0-9a-f]{64})/g)].map((m) => m[1]);
  ok(files.length > 0 && files.every((f) => hashes.includes(crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, f))).digest('hex'))), `${v.name}: every file has a SHA-256 that LICENSE names`);
}

const paeth = (a, b, c) => { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); if (pa <= pb && pa <= pc) return a; return pb <= pc ? b : c; };
// The PNG filters: the value predicted from the byte to the left (a), above (b) and above left (c).
const PREDICT = [() => 0, (a) => a, (_, b) => b, (a, b) => (a + b) >> 1, paeth];
function unfilter(raw, line, height) {
  const out = Buffer.alloc(line * height);
  for (let i = 0; i < out.length; i++) {
    const x = i % line, y = (i - x) / line;
    const a = x >= 4 ? out[i - 4] : 0, b = y ? out[i - line] : 0, c = x >= 4 && y ? out[i - line - 4] : 0;
    out[i] = raw[y * (line + 1) + 1 + x] + PREDICT[raw[y * (line + 1)]](a, b, c);
  }
  return out;
}
// The share of pixels that show in an 8-bit RGBA PNG without interlacing.
function shown(file) {
  const png = fs.readFileSync(file);
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
  if (png[24] !== 8 || png[25] !== 6 || png[28] !== 0) return null; // no alpha channel: everything shows
  const data = [];
  for (let at = 8; at < png.length; at += 12 + png.readUInt32BE(at)) if (png.toString('latin1', at + 4, at + 8) === 'IDAT') data.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
  const pixels = unfilter(zlib.inflateSync(Buffer.concat(data)), width * 4, height);
  return pixels.filter((v, i) => i % 4 === 3 && v > 0).length / (width * height);
}
const badges = [...fs.readFileSync(path.join(pub, 'sw.js'), 'utf8').matchAll(/badge: '\/static\/([^']+)'/g)].map((m) => m[1]);
ok(badges.length >= 2, 'sw.js sets a badge on every notification with an icon');
for (const name of new Set(badges)) {
  const share = shown(path.join(pub, name));
  ok(share !== null && share > 0.05 && share < 0.5, `${name}: a mark on a transparent ground (${share === null ? 'no alpha' : `${Math.round(share * 100)}% shows`})`);
}
process.exit(bad ? 1 : 0);
