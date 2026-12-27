// Side question and handoff: an empty answer shows its cause, a refused tool call is followed by an answer, never silence.
// Usage: node bin/test-oneshot.mjs
import './fixtures/env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oneshot-test-'));
const fake = path.join(tmp, 'fake-claude.mjs');
// Behaviour per question text: TOOL = a tool call and no text (the max-turns result when only one turn is allowed),
// then the answer after the refusal when a second turn is allowed; BROKEN = stderr and an error result; PLAIN = an answer.
fs.writeFileSync(fake, `#!/usr/bin/env node
import readline from 'node:readline';
const out = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
const turns = Number(process.argv[process.argv.indexOf('--max-turns') + 1] || 0);
let started = false;
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line);
  const text = typeof msg.message?.content === 'string' ? msg.message.content : JSON.stringify(msg.message?.content);
  if (!started) { started = true; out({ type: 'system', subtype: 'init', session_id: 's', model: 'fake', mcp_servers: [] }); }
  if (/BROKEN/.test(text)) { process.stderr.write('Error: login expired\\n'); out({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['Not logged in'] }); return; }
  if (/TOOL/.test(text)) {
    out({ type: 'assistant', uuid: 'a1', message: { id: 'm1', model: 'fake', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }] } });
    if (turns < 2) { out({ type: 'result', subtype: 'error_max_turns', is_error: false }); return; }
    out({ type: 'assistant', uuid: 'a2', message: { id: 'm2', model: 'fake', content: [{ type: 'text', text: 'Answer after the refused call' }] } });
    out({ type: 'result', subtype: 'success', result: 'Answer after the refused call' });
    return;
  }
  out({ type: 'assistant', uuid: 'a3', message: { id: 'm3', model: 'fake', content: [{ type: 'text', text: 'Plain answer' }] } });
  out({ type: 'result', subtype: 'success', result: 'Plain answer' });
});
`, { mode: 0o755 });
process.env.STEWARD_CLAUDE_BIN = fake;
process.env.STEWARD_PERMISSION = path.join(tmp, 'p.sock');
process.env.STEWARD_DATA = path.join(tmp, 'data');
let good = 0, bad = 0;
const ok = (c, name, extra = '') => { if (c) good++; else bad++; console.log(`${c ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); };

const agent = await import('../lib/agent.js');
const { emptyReason } = await import('../lib/agent/oneshot.js');
const { subscribe } = await import('../lib/agent/events.js');
const { db } = await import('../lib/db.js');

ok(/error_max_turns/.test(emptyReason({ result: { subtype: 'error_max_turns' }, toolCalls: ['Bash'] })) && /call Bash/.test(emptyReason({ result: { subtype: 'error_max_turns' }, toolCalls: ['Bash'] })), 'emptyReason names the subtype and the refused tool');
ok(/login expired/.test(emptyReason({ stderr: 'Error: login expired' })), 'emptyReason shows stderr');
ok(/Not logged in/.test(emptyReason({ result: { subtype: 'error_during_execution', errors: ['Not logged in'] } })), 'emptyReason shows the error list');
ok(emptyReason({}).length > 10 && !/undefined/.test(emptyReason({})), 'emptyReason is never empty');

const a = agent.fresh('all', '');
db.prepare('UPDATE conversations SET sdk_session = ? WHERE id = ?').run('sess-1', a);
const side = (question) => new Promise((done) => {
  const off = subscribe((e) => { if (e.kind === 'side-question' && e.data.ready) { off(); done(e.data); } });
  agent.sideQuestion(a, question);
});
const plain = await side('hello');
ok(plain.text === 'Plain answer' && !plain.error, 'a side question is answered', JSON.stringify(plain));
const tool = await side('TOOL please');
ok(tool.text === 'Answer after the refused call' && !tool.error, 'a refused tool call is followed by an answer (two turns allowed)', JSON.stringify(tool));
const broken = await side('BROKEN');
ok(!broken.text && /error_during_execution/.test(broken.error) && /login expired/.test(broken.error) && /Not logged in/.test(broken.error) && !/\(no answer\)/.test(JSON.stringify(broken)), 'a failing CLI shows subtype, error and stderr instead of "(no answer)"', broken.error);
ok(db.prepare("SELECT COUNT(*) n FROM events WHERE kind = 'error' AND text LIKE 'Side question without an answer%'").get().n === 1, 'the failure is logged as an event');

let message = '';
try { await agent.handoff(a); } catch (e) { message = e.message; } // a plain answer works; check the broken variant through the question text below
ok(message === '', 'a handoff with an answer works', message);
// The handoff question has no marker, so make the fake fail for it by switching the CLI after the first call.
fs.writeFileSync(fake, fs.readFileSync(fake, 'utf8').replace("if (/BROKEN/.test(text))", "if (/HANDOFF/.test(text) || /BROKEN/.test(text))"));
const b = agent.fresh('all', '');
db.prepare('UPDATE conversations SET sdk_session = ? WHERE id = ?').run('sess-2', b);
message = '';
try { await agent.handoff(b); } catch (e) { message = e.message; }
ok(/no handoff \(.*error_during_execution.*login expired/.test(message), 'a handoff without text says why', message);

// #14: stderr that arrives AFTER the result line must still reach the reason; a turn with text must not wait for it.
const late = path.join(tmp, 'late-claude.mjs');
fs.writeFileSync(late, `#!/usr/bin/env node
import readline from 'node:readline';
const out = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
readline.createInterface({ input: process.stdin }).on('line', () => {
  out({ type: 'system', subtype: 'init', session_id: 's', model: 'fake', mcp_servers: [] });
  if (process.env.LATE_MODE === 'text') { out({ type: 'assistant', uuid: 'a', message: { id: 'm', model: 'fake', content: [{ type: 'text', text: 'hi' }] } }); out({ type: 'result', subtype: 'success', result: 'hi' }); setTimeout(() => process.exit(0), 1000); return; }
  out({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['Not logged in'] });
  setTimeout(() => { process.stderr.write('Error: login expired\\n'); process.exit(1); }, 120);
});
`, { mode: 0o755 });
const { once } = await import('../lib/cli.js');
const runLate = async (mode) => {
  let stderr = '', resultAt = 0;
  const o = { bin: late, env: { LATE_MODE: mode }, cwd: os.tmpdir(), stderr: (t) => { stderr += t; } };
  for await (const m of once('x', o)) if (m.type === 'result') resultAt = Date.now();
  return { stderr, afterResult: Date.now() - resultAt };
};
const lateErr = await runLate('error');
ok(/login expired/.test(lateErr.stderr), 'once() waits for late stderr when the turn had no text', lateErr.stderr.trim());
const lateText = await runLate('text');
ok(lateText.afterResult < 350, 'once() does not wait for the drain when the turn had text', `${lateText.afterResult} ms after the result line`);

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${good} ok, ${bad} failed`);
process.exit(bad ? 1 : 0);
