// One single Claude call WITHOUT tools: a prompt in, text or structured JSON out. For background jobs that only need a
// model's judgement on text (the Gemini plan review, the code review triage), never for anything that acts.
// Safety: --tools "" (no tool at all, so input that tries to steer the model can at worst produce bad text), no MCP,
// no settings, no session saved, an own empty working folder (no CLAUDE.md is picked up), the prompt via stdin.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as cli from './cli.js';

const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
// --json-schema answers through an internal structured-output step, which counts as a turn.
const MAX_TURNS = 3;
export const STDERR_KEEP = 600; // characters of the error output that go along with a failure

// Tokens that count against a budget: input + cache creation + output (cache reads are cheap and do not count).
export function tokensOf(usage) {
  if (!usage || typeof usage !== 'object') return 0;
  const n = (v) => (Number.isFinite(v) ? v : 0);
  return n(usage.input_tokens) + n(usage.cache_creation_input_tokens) + n(usage.output_tokens);
}

// The outcome of the result message of the CLI (null = none came).
function judge(result, schema, timedOut) {
  const res = { ok: false, text: '', data: null, tokens: 0, error: null };
  if (!result) { res.error = timedOut ? 'timeout' : 'no result from Claude'; return res; }
  res.tokens = tokensOf(result.usage);
  res.text = typeof result.result === 'string' ? result.result : '';
  res.data = result.structured_output ?? null;
  if (result.subtype !== 'success' || result.is_error) res.error = `Claude ended with ${String(result.subtype || 'an error').slice(0, 60)}`;
  else if (schema && (res.data == null || typeof res.data !== 'object')) res.error = 'Claude gave no structured answer';
  else res.ok = true;
  return res;
}
const optionsFor = ({ cwd, bin, schema, systemPrompt, model, effort }, stderr) => ({
  cwd, bin, tools: [], persistSession: false, maxTurns: MAX_TURNS, jsonSchema: schema || undefined,
  systemPrompt: systemPrompt || undefined, model: model || undefined, effort: effort || undefined, stderr,
});

// → { ok, text, data, tokens, error }. data = result.structured_output when a schema was given (null if missing).
// error is a short, fixed-form reason (never the raw stderr of the CLI, which can hold paths and prompts).
export async function claudeOnce(prompt, { schema = null, systemPrompt = '', model = null, effort = null, timeoutMs = DEFAULT_TIMEOUT_MS, bin = undefined, signal = null } = {}) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'steward-oneshot-'));
  const ac = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ac.abort(); }, timeoutMs);
  timer.unref();
  const outer = () => ac.abort();
  signal?.addEventListener('abort', outer, { once: true });
  let stderr = '';
  let res;
  try {
    const o = optionsFor({ cwd, bin, schema, systemPrompt, model, effort }, (t) => { stderr = (stderr + t).slice(-STDERR_KEEP); });
    let result = null;
    for await (const m of cli.once(prompt, o, { signal: ac.signal })) if (m.type === 'result') result = m;
    res = judge(result, schema, timedOut);
  } catch {
    res = judge(null, schema, timedOut);
    if (!timedOut) res.error = signal?.aborted ? 'aborted' : 'the Claude process failed';
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', outer);
    fs.rmSync(cwd, { recursive: true, force: true });
  }
  // A short hint for the server log only (never for the client): login problems are the common cause.
  if (!res.ok && /log ?in|auth|credential/i.test(stderr)) res.hint = 'login';
  return res;
}
