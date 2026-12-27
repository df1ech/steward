// lib/claude-oneshot.js: one call without tools; structured answer, token count, errors in fixed words, timeout.
// Usage: node bin/test-claude-oneshot.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-oneshot-test-'));
const fake = path.join(tmp, 'fake-claude.mjs');
const argsFile = path.join(tmp, 'args.json');
// Behaviour per prompt text: SLOW = never answers; FAIL = error result with stderr; NOSTRUCT = success without
// structured_output; otherwise structured_output { echo } and usage.
fs.writeFileSync(fake, `#!/usr/bin/env node
import fs from 'node:fs';
import readline from 'node:readline';
fs.writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd() }));
const out = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const text = JSON.parse(line).message.content;
  out({ type: 'system', subtype: 'init', session_id: 's', model: 'fake', mcp_servers: [] });
  if (/SLOW/.test(text)) return;
  if (/FAIL/.test(text)) { process.stderr.write('internal detail XYZ and Please log in\\n'); out({ type: 'result', subtype: 'error_during_execution', is_error: true }); return; }
  const usage = { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 5000, output_tokens: 20 };
  if (/NOSTRUCT/.test(text)) { out({ type: 'result', subtype: 'success', result: 'plain', usage }); return; }
  out({ type: 'result', subtype: 'success', result: '{}', structured_output: { echo: text.slice(0, 20) }, usage });
});
`, { mode: 0o755 });

let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); };
const { claudeOnce, tokensOf } = await import('../lib/claude-oneshot.js');
const { cliArgs } = await import('../lib/cli.js');

const schema = { type: 'object', properties: { echo: { type: 'string' } }, required: ['echo'] };
const r = await claudeOnce('hello there', { schema, bin: fake, model: 'opus', effort: 'medium', systemPrompt: 'be brief' });
const seen = JSON.parse(fs.readFileSync(argsFile, 'utf8'));
const at = (flag) => seen.argv[seen.argv.indexOf(flag) + 1];
ok(r.ok && r.data?.echo === 'hello there' && !r.error, 'a structured answer comes back', JSON.stringify(r));
ok(r.tokens === 130, 'tokens = input + cache creation + output, cache reads left out', String(r.tokens));
ok(at('--tools') === '' && seen.argv.includes('--no-session-persistence') && seen.argv.includes('--strict-mcp-config'), 'no tools, no session, no MCP', seen.argv.join(' '));
ok(JSON.parse(at('--json-schema')).required[0] === 'echo' && at('--model') === 'opus' && at('--effort') === 'medium', 'schema, model and effort are passed');
ok(!seen.argv.join(' ').includes('hello there'), 'the prompt is not on the command line');
ok(seen.cwd.includes('steward-oneshot-') && !fs.existsSync(seen.cwd), 'own empty working folder, removed afterwards', seen.cwd);
ok(!cliArgs({}).includes('--json-schema'), 'without a schema there is no --json-schema');

const f = await claudeOnce('FAIL now', { schema, bin: fake });
ok(!f.ok && /error_during_execution/.test(f.error) && !/XYZ|log in/.test(f.error) && f.hint === 'login', 'an error result gives a fixed reason without stderr (login hint for the log)', JSON.stringify(f));
const n = await claudeOnce('NOSTRUCT', { schema, bin: fake });
ok(!n.ok && /no structured answer/.test(n.error), 'a missing structured answer is an error', n.error);
const n2 = await claudeOnce('NOSTRUCT', { bin: fake });
ok(n2.ok && n2.text === 'plain', 'without a schema plain text is fine');
const t0 = Date.now();
const s = await claudeOnce('SLOW', { schema, bin: fake, timeoutMs: 800 });
ok(!s.ok && s.error === 'timeout' && Date.now() - t0 < 15000, 'a hanging call ends with timeout', `${s.error} after ${Date.now() - t0} ms`);
const ac = new AbortController();
setTimeout(() => ac.abort(), 300);
const a = await claudeOnce('SLOW', { schema, bin: fake, signal: ac.signal });
ok(!a.ok && a.error === 'aborted', 'an outer abort stops the call', a.error);
ok(tokensOf(null) === 0 && tokensOf({ output_tokens: 3 }) === 3, 'tokensOf tolerates missing fields');

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${good} OK, ${bad} FAIL`);
process.exit(bad ? 1 : 0);
