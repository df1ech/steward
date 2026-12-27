// #676: the CLI counts on from the total it saved in the transcript when a session is resumed; Steward counts only the
// cost of the turn itself. Every path that starts a CLI process goes through lib/cli.js.
import './fixtures/env.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const projects = fs.mkdtempSync(path.join(process.env.STEWARD_DATA, 'projects-'));
process.env.STEWARD_PROJECTS = projects;
// A stand-in CLI: each turn costs 0.1; total_cost_usd starts at the saved total of --resume (unless OLD_CLI).
const fake = path.join(process.env.STEWARD_DATA, 'fake-cli.mjs');
fs.writeFileSync(fake, `#!${process.execPath}
import fs from 'node:fs';
import readline from 'node:readline';
const at = process.argv.indexOf('--resume');
let total = 0;
if (at > 0 && !process.env.OLD_CLI) {
  try { for (const l of fs.readFileSync(process.env.PROJECTS + '/' + process.argv[at + 1] + '.jsonl', 'utf8').split('\\n')) if (l.startsWith('{"type":"cost-state"')) total = JSON.parse(l).totalCostUSD; } catch {}
}
const say = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
for await (const line of readline.createInterface({ input: process.stdin })) {
  const m = JSON.parse(line);
  if (m.type !== 'user') continue;
  total += 0.1;
  say({ type: 'system', subtype: 'init', session_id: 's' });
  say({ type: 'result', subtype: 'success', total_cost_usd: total, usage: {} });
}
`, { mode: 0o755 });

const cli = await import('../lib/cli.js');
const { costBefore } = await import('../lib/transcript.js');
const { db } = await import('../lib/db.js');
await import('../lib/agent/schema.js');
const usage = await import('../lib/usage-report.js');

const file = (s) => path.join(projects, `${s}.jsonl`);
const state = (total) => `{"type":"cost-state","sessionId":"x","totalCostUSD":${total}}\n`;
const filler = (bytes) => `${JSON.stringify({ type: 'user', message: 'x'.repeat(bytes) })}\n`;
fs.writeFileSync(file('plain'), state(1) + filler(100) + state(5.5) + filler(100));
fs.writeFileSync(file('far'), state(7) + filler(3_000_000) + filler(10));
fs.writeFileSync(file('none'), filler(100));
fs.writeFileSync(file('half'), `${state(2)}{"type":"cost-state","sessionId":"x","totalCo`);
fs.writeFileSync(file('small'), state(0.01));

let failed = 0;
const test = async (name, fn) => {
  try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}: ${e.message}`); }
};
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} instead of ${b}`);

await test('the saved total is read from the transcript', () => {
  for (const [session, total] of [['plain', 5.5], ['far', 7], ['none', 0], ['half', 2], ['not-there', 0]]) near(costBefore(session), total);
});

const env = { PROJECTS: projects };
const costs = async (o, turns = 1) => {
  const p = new cli.Process({ bin: fake, env, ...o });
  const out = [];
  for (let i = 0; i < turns; i++) for await (const m of p.turn('hi')) if (m.type === 'result') out.push(m.total_cost_usd);
  await p.close();
  return out;
};
/** @type {Record<string, [{ resume?: string, forkSession?: boolean, persistSession?: boolean, env?: Record<string, string> }, number[]]>} */
const VARIANTS = {
  'a new session': [{}, [0.1, 0.2]],
  'a resumed chat': [{ resume: 'plain' }, [0.1, 0.2]],
  'a fork (side question, handoff, answer check)': [{ resume: 'plain', forkSession: true, persistSession: false }, [0.1, 0.2]],
  'a long transcript': [{ resume: 'far' }, [0.1, 0.2]],
  'a transcript without a total': [{ resume: 'none' }, [0.1, 0.2]],
  'a CLI that starts at zero': [{ resume: 'plain', env: { ...env, OLD_CLI: '1' } }, [0.1, 0.2]],
};
for (const [name, [o, want]] of Object.entries(VARIANTS)) {
  await test(`own cost: ${name}`, async () => { const got = await costs(o, 2); for (const [i, w] of want.entries()) near(got[i], w); });
}

await test('a side question books its own cost only', async () => {
  let result;
  for await (const m of cli.once('hi', { bin: fake, env, resume: 'plain', forkSession: true, persistSession: false })) if (m.type === 'result') result = m;
  db.prepare("INSERT INTO conversations (id, title, created, updated) VALUES ('c', 't', 1, 1)").run();
  usage.recordAside('c', result, 'm');
  near(db.prepare("SELECT SUM(amount) s FROM cost_log WHERE conversation = 'c'").get().s, 0.1);
});

await test('the usage page says from when the figures are right', () => {
  usage.noteCostFix(1000);
  usage.noteCostFix(9000); // the first moment stays
  const day = 86400000;
  assert.equal(usage.report({ from: 0, to: day }, null, day).tooHighBefore, 1000);
  assert.equal(usage.report({ from: 2000, to: day }, null, day).tooHighBefore, null);
});
process.exit(failed ? 1 : 0);
