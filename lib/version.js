// Version of steward (file VERSION, increased with bin/new-version.mjs).
import fs from 'node:fs';
export const VERSION = (() => { try { return fs.readFileSync(new URL('../VERSION', import.meta.url), 'utf8').trim(); } catch { return '?'; } })();
