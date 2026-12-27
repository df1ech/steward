// gemini-review: skip  (fakes for the code review tests)
// Fake gemini-code-review wrapper, plan-opschonen scrubber and Claude CLI for the code review tests, driven by queue
// files. TIMES gets one line per fake call {k: scan|gemini|triage, s, e} (ms), to prove what overlaps and what never does.
import fs from 'node:fs';
import path from 'node:path';

export function codeReviewFakes(tmp) {
  const ORDER = path.join(tmp, 'order.log'), W_QUEUE = path.join(tmp, 'w-queue.json'), W_CALLS = path.join(tmp, 'w-calls.jsonl');
  const TIMES = path.join(tmp, 'times.jsonl'), S_SLEEP = path.join(tmp, 'scrub-sleep');
  const S_MODE = path.join(tmp, 'scrub-mode'), C_QUEUE = path.join(tmp, 'c-queue.json'), C_CALLS = path.join(tmp, 'c-calls.jsonl');
  const wrapper = path.join(tmp, 'fake-gemini-code-review.mjs');
  fs.writeFileSync(wrapper, `#!/usr/bin/env node
  import fs from 'node:fs';
  const [, , flag, out, input] = process.argv;
  const s0 = Date.now();
  process.on('exit', () => fs.appendFileSync(${JSON.stringify(TIMES)}, JSON.stringify({ k: 'gemini', s: s0, e: Date.now() }) + '\\n'));
  fs.appendFileSync(${JSON.stringify(ORDER)}, 'review\\n');
  const q = JSON.parse(fs.readFileSync(${JSON.stringify(W_QUEUE)}, 'utf8'));
  const it = q.shift() || { findings: [] };
  fs.writeFileSync(${JSON.stringify(W_QUEUE)}, JSON.stringify(q));
  fs.appendFileSync(${JSON.stringify(W_CALLS)}, JSON.stringify({ argv: process.argv.slice(2), flag, text: fs.readFileSync(input, 'utf8') }) + '\\n');
  if (it.sleep) await new Promise((r) => setTimeout(r, it.sleep));
  if (it.exit) { process.stderr.write('RAWSTDERR'); process.exit(it.exit); }
  if (it.raw) { fs.writeFileSync(out, it.raw, { mode: 0o600 }); process.exit(0); }
  const findings = (it.findings || []).map((f) => ({ severity: 'high', category: 'correctness', confidence: 'high', failure_scenario: 'x → crash', suggestion: 'fix it', ...f }));
  fs.writeFileSync(out, JSON.stringify({ findings, rejected_findings: 0, model: 'fake', usage: { total_tokens: 1234 } }), { mode: 0o600 });
  `, { mode: 0o755 });
  const scrub = path.join(tmp, 'fake-plan-opschonen.mjs');
  fs.writeFileSync(scrub, `#!/usr/bin/env node
  import fs from 'node:fs';
  const a = process.argv.slice(2);
  fs.appendFileSync(${JSON.stringify(ORDER)}, 'scan\\n');
  const s0 = Date.now();
  process.on('exit', () => fs.appendFileSync(${JSON.stringify(TIMES)}, JSON.stringify({ k: 'scan', s: s0, e: Date.now() }) + '\\n'));
  if (fs.existsSync(${JSON.stringify(S_SLEEP)})) await new Promise((r) => setTimeout(r, Number(fs.readFileSync(${JSON.stringify(S_SLEEP)}, 'utf8'))));
  const input = a.at(-1), out = a[a.indexOf('-o') + 1];
  const mode = fs.existsSync(${JSON.stringify(S_MODE)}) ? fs.readFileSync(${JSON.stringify(S_MODE)}, 'utf8') : '';
  if (a[0] !== '--code') process.exit(2);
  const text = fs.readFileSync(input, 'utf8');
  if (mode.startsWith('exit3:')) { process.stderr.write(mode.slice(6)); process.exit(text.includes('=== file: lib/a.js ===') ? 3 : (fs.writeFileSync(out, text), 0)); }
  const hit = mode ? mode.split(',').filter((m) => text.includes('=== file: ' + m + ' ===')) : [];
  if (hit.length) { for (const m of hit) process.stderr.write('refused: line 3 (file ' + m + ', line 2 in its block): token value\\n'); process.exit(3); }
  fs.writeFileSync(out, text);
  `, { mode: 0o755 });
  const claude = path.join(tmp, 'fake-claude.mjs');
  fs.writeFileSync(claude, `#!/usr/bin/env node
  import fs from 'node:fs';
  import readline from 'node:readline';
  const out = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
  readline.createInterface({ input: process.stdin }).on('line', async (line) => {
    const s0 = Date.now();
    const q = JSON.parse(fs.readFileSync(${JSON.stringify(C_QUEUE)}, 'utf8'));
    const it = q.shift() || {};
    fs.writeFileSync(${JSON.stringify(C_QUEUE)}, JSON.stringify(q));
    const prompt = JSON.parse(line).message.content;
    fs.appendFileSync(${JSON.stringify(C_CALLS)}, JSON.stringify({ argv: process.argv.slice(2), prompt }) + '\\n');
    out({ type: 'system', subtype: 'init', session_id: 's', model: 'fake', mcp_servers: [] });
    if (it.sleep) await new Promise((r) => setTimeout(r, it.sleep));
    fs.appendFileSync(${JSON.stringify(TIMES)}, JSON.stringify({ k: 'triage', s: s0, e: Date.now() }) + '\\n');
    const usage = { input_tokens: it.tokens ?? 500, output_tokens: 50 };
    if (it.fail) { out({ type: 'result', subtype: 'error_during_execution', is_error: true, usage }); return; }
    const ids = [...prompt.matchAll(/<<<FINDING (\\d+) [0-9a-f]{16}>>>/g)].map((m) => Number(m[1]));
    const v = it.verdicts || {};
    out({ type: 'result', subtype: 'success', result: '{}', usage, structured_output: { decisions: ids.map((id) => ({ id, verdict: v[id] || 'confirmed', reason: 'looked at line ' + id })) } });
  });
  `, { mode: 0o755 });
  const queue = (file, items) => fs.writeFileSync(file, JSON.stringify(items));
  const lines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const reset = () => { for (const f of [W_CALLS, C_CALLS, ORDER, S_MODE, TIMES, S_SLEEP]) fs.rmSync(f, { force: true }); queue(W_QUEUE, []); queue(C_QUEUE, []); };
  return { ORDER, W_QUEUE, W_CALLS, S_MODE, C_QUEUE, C_CALLS, TIMES, S_SLEEP, wrapper, scrub, claude, queue, lines, reset };
}
