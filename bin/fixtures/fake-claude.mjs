// A fake Claude CLI for tests that run real turns without a model: it answers every user message with the current
// content of `answerFile` (read per turn, so a test can change it) and appends each received text as a JSON line to
// `turnsLog`. FAKE_DELAY_MS in the environment delays the answer (to keep a turn busy). → path of the script.
import fs from 'node:fs';
import path from 'node:path';

export function writeFakeClaude(dir, { answerFile, turnsLog }) {
  const file = path.join(dir, 'fake-claude.mjs');
  fs.writeFileSync(file, `#!/usr/bin/env node
import fs from 'node:fs';
import readline from 'node:readline';
const writeLine = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
let started = false;
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line);
  const text = typeof msg.message?.content === 'string' ? msg.message.content : msg.message?.content.map((b) => b.text).join('');
  fs.appendFileSync(${JSON.stringify(turnsLog)}, JSON.stringify(text) + '\\n');
  if (!started) { started = true; writeLine({ type: 'system', subtype: 'init', session_id: 'sess-' + process.pid, model: 'claude-fake', slash_commands: [], mcp_servers: [] }); }
  const answer = fs.readFileSync(${JSON.stringify(answerFile)}, 'utf8');
  setTimeout(() => {
    writeLine({ type: 'assistant', uuid: 'a' + Date.now(), message: { id: 'm' + Date.now(), model: 'claude-fake', content: [{ type: 'text', text: answer }], usage: { input_tokens: 1, output_tokens: 1 } } });
    writeLine({ type: 'result', subtype: 'success', total_cost_usd: 0.01, usage: { input_tokens: 1, output_tokens: 1 } });
  }, Number(process.env.FAKE_DELAY_MS || 0));
});
`, { mode: 0o755 });
  return file;
}

// Points Steward at the fake CLI and a throwaway data folder, and clears the limit settings a shell may carry.
// Call before importing lib/.
export function useFakeClaude(fake, dataDir, clear = []) {
  process.env.STEWARD_CLAUDE_BIN = fake;
  process.env.STEWARD_DATA = dataDir;
  process.env.STEWARD_PERMISSION = path.join(dataDir, 'p.sock');
  for (const k of ['STEWARD_SESSION_STOP', 'STEWARD_SESSION_SERIAL', 'STEWARD_LIMIT_SINCE', ...clear]) delete process.env[k];
}

// Polls fn every 25 ms until it is true or ms passed. → whether it became true.
export async function until(fn, ms = 8000) {
  const t = Date.now();
  while (Date.now() - t < ms) { if (fn()) return true; await new Promise((r) => setTimeout(r, 25)); }
  return false;
}
