#!/usr/bin/env node
// Headless question to Steward (#120): `steward-ask -p "…" [--schema f.json]`. Needs an API key with chat scope
// (Settings → Scheduling → API keys; api_keys.enabled in steward.toml). All logic is in lib/ask-client.js.
import fs from 'node:fs';
import { parseArgs, buildPrompt, ask, USAGE, EXIT } from '../lib/ask-client.js';

const fail = (code, text) => { process.stderr.write(`steward-ask: ${text}\n`); process.exit(code); };
let o;
try { o = parseArgs(process.argv.slice(2), process.env); } catch (e) { fail(EXIT.usage, `${e.message}\n${USAGE}`); }
if (o.help) { process.stdout.write(`${USAGE}\n`); process.exit(0); }
try { if (o.keyFile) o.key = fs.readFileSync(o.keyFile, 'utf8').trim(); } catch (e) { fail(EXIT.usage, `cannot read the key file (${e.code || e.message})`); }
let schema = null;
try { if (o.schema) schema = JSON.parse(fs.readFileSync(o.schema, 'utf8')); } catch (e) { fail(EXIT.usage, `cannot read the schema: ${e.message}`); }
const piped = process.stdin.isTTY ? '' : fs.readFileSync(0, 'utf8');
const r = await ask(o, { prompt: buildPrompt(o.prompt, piped, schema), schema }, { log: (t) => process.stderr.write(`steward-ask: ${t}\n`) });
if (r.out) process.stdout.write(`${r.out}\n`);
if (r.err) process.stderr.write(`steward-ask: ${r.err}\n`);
process.exit(r.code);
