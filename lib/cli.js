// Claude Code via the unmodified CLI (<home>/.local/bin/claude -p, stream-json).
// One long-lived process per chat: stdin stays open between turns, every turn is
// a user message with its own uuid. A message during a turn is queued by the CLI itself (next turn).
// The output has the same shape as what query() of the SDK gave (system/init, stream_event, assistant, user, result,
// rate_limit_event …); only the internal control protocol (control_*) is left out.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CLAUDE_BIN, WORKDIR, STEWARD_HOME } from './paths.js';
import { config } from './config.js';
import { withoutServiceEnv } from './service-env.js';
import { lineSplitter } from './util.js';
import { descendants, NO_PIPES, signalAll, withoutPipes } from './exec.js';
import { costBefore } from './transcript.js';

export const CLAUDE = CLAUDE_BIN; // exported so tests can substitute a fake CLI
const FIXED = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
  '--include-partial-messages', '--setting-sources', ''];
const START_MS = 60000; // no init within this time after the first message → kill + error (else a silent hang)
const STDERR_MAX = 8000;
const STOP_STEP_MS = 5000; // SIGINT → SIGTERM → SIGKILL
const CLOSE_MS = 15000;
const ONCE_CLOSE_MS = 5000; // kill timer of close(): must stay longer than the drain limit below
// How long a one-shot turn WITHOUT text waits for the pipes to drain (stderr arrives after the result line sometimes).
const ONCE_DRAIN_MS = 1000;
const INTERRUPT_END_MS = 8000; // after an accepted interrupt the turn must have ended by then
const HOLD_GRACE_MS = 60_000; // see Process.hold()
const BUSY_IDLE_MAX_MS = config.limits.busy_silent_max_minutes * 60_000; // how long a silent process stays open for a background task
const CONTROL_MS = 4000; // a control request (interrupt, stop_task) without an answer by then counts as failed
const INTERN = new Set(['control_request', 'control_response', 'control_cancel_request', 'keep_alive']);

// Every Bash call starts in the work folder (#664). By default the CLI keeps a `cd` for the next call, but a permission question
// does not say in which folder it is, and the target of a relative path is judged from the work folder (lib/target/). A work
// tree of its own would move that folder as well; for a helper agent see lib/agent/approvals.js.
const FIXED_FOLDER = { CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR: '1' };
const MOVES_FOLDER = ['EnterWorktree'];

const list = (x) => (Array.isArray(x) ? x.join(',') : String(x));
const abs = (p) => (path.isAbsolute(p) ? p : path.resolve(WORKDIR, p));

// The environment of the CLI process. The service has no terminal, so TERM is unset and GNU ls (and others) then print no
// colour even for --color=always; COLORTERM says the output is rendered with colour (the chat shows ANSI) without
// pretending to be a terminal. A value set by the operator or the caller wins.
/** @param {Record<string, string | undefined>} base @param {Record<string, string>} [extra] @returns {Record<string, string | undefined>} */
export function childEnv(base, extra = {}) {
  return { ...(base.COLORTERM ? {} : { COLORTERM: 'truecolor' }), ...withoutServiceEnv(base), ...extra };
}

// Options (names as in the SDK where possible):
//   cwd, resume, forkSession, persistSession (false → no JSONL), model, effort, permissionMode ('default'|'plan'),
//   mcpConfig (path or list of paths), permissionPromptTool, settings (path), systemPrompt / appendSystemPrompt (text),
//   accountConnectors (true: also the connectors of the Claude account that `settings` allows),
//   tools ([] = none), disallowedTools, maxTurns, jsonSchema (object → --json-schema), env (extra), startMs, inactiveMs, bin (tests only),
//   stderr(text), event(kind, text), loose(message, process) for messages outside a turn, exit(process) when it is gone,
//   cancelled(uuids) for messages an interrupt took out of the CLI's queue,
//   keepOpen() → 'waiting' | 'working' | false (may the idle clock close the process?), cutOff() when it closes it anyway.
export function cliArgs(o, files = {}) {
  const a = [...FIXED];
  if (!o.accountConnectors) a.push('--strict-mcp-config'); // without it the CLI adds the account's connectors; o.settings must then limit them
  if (o.resume) a.push('--resume', o.resume);
  if (o.resume && o.forkSession) a.push('--fork-session');
  if (o.persistSession === false) a.push('--no-session-persistence');
  if (o.model) a.push('--model', o.model);
  if (o.effort) a.push('--effort', o.effort);
  if (o.permissionMode) a.push('--permission-mode', o.permissionMode);
  if (o.mcpConfig?.length) a.push('--mcp-config', ...[].concat(o.mcpConfig).map(abs)); // several: own servers + permission
  if (o.permissionPromptTool) a.push('--permission-prompt-tool', o.permissionPromptTool);
  if (o.settings) a.push('--settings', abs(o.settings));
  if (files.system) a.push('--system-prompt-file', files.system);
  if (files.inAddition) a.push('--append-system-prompt-file', files.inAddition);
  if (o.tools) a.push('--tools', list(o.tools));
  a.push('--disallowed-tools', list([...MOVES_FOLDER, ...(o.disallowedTools ?? [])]));
  if (o.maxTurns) a.push('--max-turns', String(o.maxTurns));
  if (o.jsonSchema) a.push('--json-schema', JSON.stringify(o.jsonSchema)); // structured output (result.structured_output)
  return a;
}

// Everything that requires a restart when it changes (model/effort/mode/MCP/hook/instructions).
export const keyOf = (o) => JSON.stringify([o.cwd || WORKDIR, o.model, o.effort, o.permissionMode, o.mcpConfig,
  o.permissionPromptTool, o.settings, o.systemPrompt, o.appendSystemPrompt, o.tools, o.disallowedTools, o.maxTurns, o.persistSession, o.jsonSchema, o.accountConnectors]);

export const userMessage = (content, uuid, priority) => ({ type: 'user', message: { role: 'user', content: content },
  parent_tool_use_id: null, session_id: '', ...(uuid ? { uuid } : {}), ...(priority ? { priority } : {}) });

export class Process {
  constructor(o = {}) {
    this.o = o;
    this.key = keyOf(o);
    this.session = o.resume && !o.forkSession ? o.resume : null;
    this.costBase = o.resume ? costBefore(o.resume) : 0; // read before the CLI starts, see #ownCost()
    this.init = null;
    this.turns = []; // waiting turns; see #targetTurn() for which turn a message gets
    this.lifecycle = false; // the CLI reports command_lifecycle (queued/started/completed per uuid)
    this.running = null; // the turn whose command is running now (null: none, or a command that is not ours)
    this.looseTurn = null; // { ready } while a turn that the CLI started itself runs: interrupt() waits for it too
    this.steers = new Set(); // uuids of messages sent mid-turn with priority 'next': they join the running turn and have no turn of their own
    this.controls = new Map(); // control_request id -> { resolve, reject, timer }
    this.stderrText = '';
    this.alive = true;
    this.stopped = false;
    this.closing = false; // close() called: stdin closed, the process stops soon; never reuse it again
    this.code = null;
    this.waiters = [];
    this.map = null;
    const files = this.#instructionFiles(o);
    // DISABLE_AUTOUPDATER: Steward never updates the CLI itself (lib/cli-version.js); an update is the admin's step.
    const env = childEnv(process.env, { HOME: STEWARD_HOME, ...(config.claude_cli.disable_autoupdater ? { DISABLE_AUTOUPDATER: '1' } : {}), ...(o.env || {}) });
    // No own entrypoint, no SDK leftovers. An ANTHROPIC_API_KEY that the admin gave the service stays: how the CLI signs in is
    // the admin's choice.
    for (const k of ['CLAUDE_CODE_ENTRYPOINT', 'CLAUDECODE', 'CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING']) delete env[k];
    // env value null = remove that variable (local model: do not inherit the subscription's OAuth token).
    for (const [k, v] of Object.entries(o.env || {})) if (v === null || v === undefined) delete env[k];
    Object.assign(env, FIXED_FOLDER); // last: nobody changes this one
    this.p = spawn(o.bin || CLAUDE, cliArgs(o, files), { cwd: o.cwd || WORKDIR, env, stdio: ['pipe', 'pipe', 'pipe'] });
    if (withoutPipes(this.p)) { this.#dropMap(); throw new Error(`Claude Code: ${NO_PIPES}.`); }
    this.pid = this.p.pid;
    this.p.stdin.on('error', () => {}); // EPIPE if the process is already gone: comes back via 'exit'
    this.p.on('error', (e) => this.#onExit(null, null, e));
    this.p.on('exit', (code, sig) => this.#onExit(code, sig));
    // 'close' (not 'exit') guarantees stdout and stderr are fully read.
    this.drained = new Promise((r) => this.p.on('close', r));
    const lines = lineSplitter();
    this.p.stdout.setEncoding('utf8');
    this.p.stdout.on('data', (d) => { for (const r of lines.push(d)) this.#onLine(r); });
    this.p.stdout.on('end', () => { for (const r of lines.end()) this.#onLine(r); });
    this.p.stderr.on('data', (d) => {
      const t = String(d);
      this.stderrText = (this.stderrText + t).slice(-STDERR_MAX);
      o.stderr?.(t.slice(0, 1000));
    });
  }

  // Instructions via a file (0600) instead of on the command line: not in ps, no length limit.
  #instructionFiles(o) {
    const files = {};
    if (!o.systemPrompt && !o.appendSystemPrompt) return files;
    this.map = fs.mkdtempSync(path.join(os.tmpdir(), 'steward-cli-'));
    const write = (name, text) => { const p = path.join(this.map, name); fs.writeFileSync(p, text, { mode: 0o600 }); return p; };
    try {
      if (o.systemPrompt) files.system = write('system.txt', o.systemPrompt);
      if (o.appendSystemPrompt) files.inAddition = write('append.txt', o.appendSystemPrompt);
    } catch (e) { this.#dropMap(); throw e; }
    return files;
  }
  #dropMap() { if (this.map) fs.rm(this.map, { recursive: true, force: true }, () => {}); }

  // SIGKILL gives the CLI no chance to end what it started (a command of the Bash tool runs in a session of its own), so
  // that goes with it. Looked up first: without the CLI the children are no longer below it.
  #kill() {
    const below = descendants(this.pid);
    this.p.kill('SIGKILL');
    signalAll(below, 'SIGKILL');
  }

  get busy() { return this.turns.length > 0; }

  // Sends a user message and returns the messages of that turn (up to and including result) as an async iterable.
  /** @param {unknown} content @param {{ uuid?: string, priority?: string }} [message] */
  turn(content, { uuid, priority } = {}) {
    if (!this.alive) throw new Error('The Claude process has already stopped.');
    if (this.closing) throw new Error('The Claude process is shutting down; the turn goes to a new process.');
    clearTimeout(this.inactive);
    const b = { uuid, row: [], wake: null, ready: false, error: null };
    this.turns.push(b);
    if (!this.init && !this.startClock) {
      this.startClock = setTimeout(() => {
        if (this.init || !this.alive) return;
        this.o.event?.('error', `Claude CLI gave no init within ${(this.o.startMs || START_MS) / 1000} s: stopped`);
        this.startError = new Error(`Claude Code did not start within ${(this.o.startMs || START_MS) / 1000} s.${this.#stderrTail()}`);
        this.#kill();
      }, this.o.startMs || START_MS);
    }
    this.p.stdin.write(JSON.stringify(userMessage(content, uuid, priority)) + '\n');
    return {
      async *[Symbol.asyncIterator]() {
        for (;;) {
          while (b.row.length) yield b.row.shift();
          if (b.error) throw b.error;
          if (b.ready) return;
          await new Promise((r) => { b.wake = r; }); b.wake = null;
        }
      },
      proc: this,
    };
  }

  // total_cost_usd of a resumed session starts at the total the CLI saved before (#676). Everything after this class
  // gets the cost of this process only. A CLI that starts at zero reports less than that total: then nothing is taken off.
  #ownCost(m) {
    if (!this.costBase || !m.total_cost_usd) return;
    if (m.total_cost_usd < this.costBase) this.costBase = 0;
    else m.total_cost_usd -= this.costBase;
  }

  #onLine(r) {
    if (!r.trim()) return;
    let m;
    try { m = JSON.parse(r); } catch { this.o.event?.('error', `Claude CLI: no JSON: ${r.slice(0, 200)}`); return; }
    if (m.type === 'control_response') { this.#controlAnswer(m.response); return; }
    if (INTERN.has(m.type)) { if (m.type === 'control_request') this.o.event?.('error', `Claude CLI asked ${m.request?.subtype}: ignored`); return; }
    if (m.type === 'command_lifecycle') { this.#lifecycle(m); return; }
    if (m.type === 'result') this.#ownCost(m);
    if (m.type === 'system' && m.subtype === 'init') { this.init = m; this.session = m.session_id; clearTimeout(this.startClock); }
    const b = this.#targetTurn();
    if (!b) {
      // Turn that the CLI starts itself (notification of a background task) or a message between turns.
      if (m.type === 'result' && this.looseTurn?.interrupted) m.interrupted = true;
      this.#trackLoose(m);
      this.#loose(m);
      this.#idleClock(); // every loose message counts as activity
      return;
    }
    b.row.push(m);
    if (m.type === 'result') this.#finishTurn(b);
    b.wake?.();
  }

  // A turn of the CLI's own starts with a top-level answer (sub-agents in the background are no turn) and ends with a result.
  #trackLoose(m) {
    if (m.type === 'result') this.#endLoose();
    else if (!m.parent_tool_use_id && (m.type === 'assistant' || m.type === 'stream_event')) {
      this.looseTurn ||= { ready: false };
      this.looseTurn.expected = false;
    }
  }

  #endLoose() {
    if (this.looseTurn) this.looseTurn.ready = true;
    this.looseTurn = null;
  }

  // A steered message that the CLI did not take into the running turn gets a turn of its own after it. → true if one is
  // still to come (only with command_lifecycle: without it there is no telling).
  expectLoose() {
    if (!this.alive || this.closing || this.stopped || !this.lifecycle || !this.steers.size) return false;
    this.looseTurn ||= { ready: false, expected: true };
    return true;
  }

  // Runs inside a stream event: an exception here would end the whole Steward process (full disk, locked database).
  #loose(m) {
    try { this.o.loose?.(m, this); } catch (e) {
      try { this.o.event?.('error', `Claude CLI: message outside a turn failed: ${e.message}`); } catch { /* the database is gone */ }
    }
  }

  // Which turn gets this message? With command_lifecycle the turn whose command is running; if none is running
  // (the CLI starts a turn itself, e.g. after a task_notification), nobody: the message is loose. Otherwise the
  // result of such a notification turn would close the waiting turn and lose the real answer.
  // Turns without uuid (/-commands) and a CLI without lifecycle get the first waiting turn.
  #targetTurn() {
    if (!this.lifecycle) return this.turns[0];
    if (this.running) return this.running;
    const first = this.turns[0];
    return first && !first.uuid ? first : null;
  }

  #lifecycle(m) {
    this.lifecycle = true;
    if (this.steers.has(m.command_uuid)) { this.#steerLifecycle(m); return; }
    const b = this.turns.find((x) => x.uuid && x.uuid === m.command_uuid);
    if (m.state === 'queued') return;
    if (m.state === 'started') { this.running = b || null; return; }
    // completed, cancelled or another final state: the turn is over, even if no result came.
    if (this.running && this.running === b) this.running = null;
    if (b) { this.#finishTurn(b); b.wake?.(); }
  }

  #steerLifecycle(m) {
    if (m.state === 'queued' || m.state === 'started') return;
    this.steers.delete(m.command_uuid);
    if (this.steers.size || !this.looseTurn?.expected) return; // it was part of the turn after all: no own turn comes
    this.#endLoose();
    this.#loose({ type: 'result', subtype: 'success' });
    this.#idleClock();
  }

  #finishTurn(b) {
    if (b.ready) return;
    b.ready = true;
    this.turns = this.turns.filter((x) => x !== b);
    if (this.running === b) this.running = null;
    this.#idleClock();
  }

  // The process was handed to a turn that has not started yet (processFor → turn()): the idle clock must not close it in between.
  // A short grace instead of no clock, so a turn that never starts (stopped first) cannot leave the process open for ever.
  hold() {
    if (!this.alive || this.closing || !this.o.inactiveMs) return;
    this.#armIdle(Date.now(), this.o.inactiveMs + HOLD_GRACE_MS);
  }

  #idleClock() {
    if (this.turns.length || !this.o.inactiveMs || this.stopped || this.closing) return;
    this.#armIdle(Date.now(), this.o.inactiveMs);
  }

  // since = the last activity. A process with a background task or an open question is not closed by the clock: closing
  // stdin ends the CLI and takes the task with it. A task keeps it open for at most busyMaxMs, a question without limit.
  #armIdle(since, delay) {
    clearTimeout(this.inactive);
    this.inactive = setTimeout(() => {
      /** @type {string | false} */
      let why = false;
      try { why = this.o.keepOpen?.() || false; } catch { /* unknown: close as usual */ }
      if (why === 'waiting' || (why && Date.now() - since < (this.o.busyMaxMs ?? BUSY_IDLE_MAX_MS))) { this.#armIdle(since, this.o.inactiveMs); return; }
      this.cut = Boolean(why); // cutOff has its own line in the chat
      try { if (why) this.o.cutOff?.(); } catch { /* the database is gone: still close */ }
      this.close();
    }, delay);
  }

  #stderrTail() { const t = this.stderrText.trim(); return t ? ` ${t.slice(-300)}` : ''; }

  #onExit(code, sig, e) {
    if (!this.alive) return;
    this.alive = false;
    this.code = code ?? sig;
    clearTimeout(this.startClock); clearTimeout(this.inactive); clearTimeout(this.termClock); clearTimeout(this.killClock);
    this.#dropMap();
    const error = this.startError || e || new Error(this.stopped ? 'Stopped.' : this.closing ? `Claude Code exited for a restart (${this.code}).` : `Claude Code stopped unexpectedly (${this.code}).${this.#stderrTail()}`);
    for (const b of this.turns) { b.error = error; b.wake?.(); }
    this.turns = [];
    this.running = null;
    this.#endLoose();
    try { this.o.exit?.(this); } catch (e) {
      try { this.o.event?.('error', `Claude CLI: cleaning up after the process failed: ${e.message}`); } catch { /* the database is gone */ }
    }
    for (const [rid, c] of [...this.controls]) { clearTimeout(c.timer); this.controls.delete(rid); c.reject(new Error('The Claude process stopped.')); }
    for (const w of this.waiters) w(this.code);
    this.waiters = [];
  }

  ready() { return this.alive ? new Promise((r) => this.waiters.push(r)) : Promise.resolve(this.code); }

  // ---- control protocol (stdin control_request → stdout control_response with the same request_id) ----

  // One control request; resolves with the response payload, rejects on an error response, a timeout or a dead process.
  control(request, timeoutMs = CONTROL_MS) {
    if (!this.alive || this.closing) return Promise.reject(new Error('The Claude process is not available.'));
    const requestId = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.controls.delete(requestId); reject(new Error(`No answer to ${request.subtype} within ${timeoutMs / 1000} s.`)); }, timeoutMs);
      this.controls.set(requestId, { resolve, reject, timer });
      this.p.stdin.write(JSON.stringify({ type: 'control_request', request_id: requestId, request }) + '\n');
    });
  }

  #controlAnswer(r) {
    const c = this.controls.get(r?.request_id);
    if (!c) return;
    clearTimeout(c.timer);
    this.controls.delete(r.request_id);
    if (r.subtype === 'error') c.reject(new Error(String(r.error || 'The Claude CLI refused the request.')));
    else c.resolve(r.response || {});
  }

  // Soft interrupt of the running turn: the CLI ends the turn with a result and the process stays (session and warm cache
  // kept), unlike stop(). Without an answer in time (or on an error) it falls back to Ctrl-C (stop()).
  // → 'soft' | 'hard'
  async interrupt(timeoutMs = CONTROL_MS, endMs = INTERRUPT_END_MS) {
    // Only THIS turn is waited for: a queued message can start the next turn on the same process within milliseconds.
    const target = this.running || this.turns[0] || this.looseTurn;
    // Its result can come after the user's turn has been released (s.stopped is false again by then, #921): mark it.
    if (this.looseTurn) this.looseTurn.interrupted = true;
    const ended = () => !target || target.ready || Boolean(target.error);
    try {
      // cancel_queued: without it the CLI starts a turn for what still waits (a steered message, the notification of a
      // finished task) milliseconds after the interrupted one (#660).
      const r = await this.control({ subtype: 'interrupt', cancel_queued: true }, timeoutMs);
      const { gone, left } = this.#dropped(r);
      if (left) this.#hardStop('the CLI kept a waiting message'); // before anything else: that message starts within milliseconds
      try { if (gone.length) this.o.cancelled?.(gone); } catch (e) { this.o.event?.('error', `Claude CLI: reporting cancelled messages failed: ${e.message}`); }
      if (left) return 'hard';
      // Accepted, but the turn must really end soon; otherwise the old way (a hanging "soft" stop is worse than a hard one).
      for (let waited = 0; this.alive && !ended(); waited += 100) {
        if (waited >= endMs) throw new Error(`the turn did not end within ${endMs / 1000} s`);
        await new Promise((r) => setTimeout(r, 100));
      }
      return 'soft';
    } catch (e) {
      if (!this.alive) return 'hard';
      if (ended() && !this.#steersWait()) return 'soft'; // the turn ended by itself while we waited for the answer: nothing left to stop
      return this.#hardStop(e.message);
    }
  }

  #hardStop(why) {
    this.stop();
    this.o.event?.('chat', `Claude CLI ${this.pid}: soft interrupt failed (${why}), SIGINT`);
    return 'hard';
  }

  // Only with command_lifecycle: without it a steered message that was taken in is never crossed off.
  #steersWait() { return this.lifecycle && this.steers.size > 0; }

  // The answer to an interrupt with cancel_queued: `cancelled` = the waiting messages that will not run any more. Their
  // lifecycle frames normally came first. → { gone: their uuids, left: something still waits, so the process has to stop }.
  // A CLI without the capability interrupt_cancel_queued_v1 ignores the field and lists what waits under still_queued
  // (older still: gives no list at all).
  #dropped(r) {
    const known = Array.isArray(r.cancelled);
    const left = r.still_queued?.length ? r.still_queued : !known && this.#steersWait() ? [...this.steers] : [];
    const gone = [...(known ? r.cancelled : []), ...left].filter((u) => u && u !== this.running?.uuid);
    for (const uuid of known ? gone : []) {
      if (this.steers.has(uuid)) this.#steerLifecycle({ command_uuid: uuid, state: 'cancelled' });
      const b = this.turns.find((x) => x.uuid === uuid);
      if (b) { this.#finishTurn(b); b.wake?.(); }
    }
    return { gone, left: left.length > 0 };
  }

  // Stops one background task (a background command or helper agent) by its task id; the turn goes on.
  stopTask(taskId) {
    if (!/^[\w.:-]{1,80}$/.test(String(taskId ?? ''))) return Promise.reject(new Error('Invalid task id.'));
    return this.control({ subtype: 'stop_task', task_id: String(taskId) });
  }

  // Steering: a message mid-turn with priority 'next' is taken in by the CLI at the next tool boundary, in the SAME turn
  // (one result). It gets no turn here: the CLI's lifecycle frames of this uuid must not close the running turn.
  steer(content, uuid) {
    if (!this.alive || this.closing || !this.turns.length) throw new Error('There is no running turn to steer.');
    this.steers.add(uuid);
    this.p.stdin.write(JSON.stringify(userMessage(content, uuid, 'next')) + '\n');
  }

  // Ctrl-C: SIGINT (the CLI then neatly gives a result and keeps the session); no end within 5 s → SIGTERM, another 5 s → SIGKILL.
  // After a stop the process is gone; the next turn starts again with --resume.
  stop() {
    if (!this.alive) return Promise.resolve(this.code);
    if (this.termClock) return this.ready(); // already on its way: a second clock would outlive the process
    this.stopped = true;
    this.p.kill('SIGINT');
    this.termClock = setTimeout(() => {
      this.o.event?.('error', `Claude CLI ${this.pid}: not stopped after SIGINT, SIGTERM`);
      this.p.kill('SIGTERM');
      this.killClock = setTimeout(() => { this.o.event?.('error', `Claude CLI ${this.pid}: SIGKILL`); this.#kill(); }, STOP_STEP_MS);
    }, STOP_STEP_MS);
    return this.ready();
  }

  // Close neatly (stdin closed: the CLI finishes the running turn and stops); if it hangs, stop() after all.
  // From then on `closing` is set (processFor no longer reuses the process); calling close() twice returns the same promise.
  // o.ending() → true when work ends with this process (a background task): then SIGINT at once, the CLI would live on
  // after its stdin closes anyway.
  close(ms = CLOSE_MS) {
    if (!this.alive) return Promise.resolve(this.code);
    if (this.closePromise) return this.closePromise;
    this.closing = true;
    clearTimeout(this.inactive);
    this.p.stdin.end();
    let now = false;
    try { now = Boolean(!this.cut && this.o.ending?.()); } catch (e) { this.o.event?.('error', `Claude CLI: reporting ended tasks failed: ${e.message}`); }
    const t = setTimeout(() => this.stop(), now ? 0 : ms);
    this.closePromise = this.ready().finally(() => clearTimeout(t));
    return this.closePromise;
  }
}

// ---------- process management: one process per chat ----------
const processes = new Map();

const switches = new Map(); // chat id -> promise: the old process is still closing

// Returns the running process of this chat, or starts a new one (with resume) if there is none or if the options
// (model/effort/mode/MCP …) have changed. An old process (also one that is already closing) must
// really be gone first (max. CLOSE_MS, then stop()): never two CLIs on the same session, and a dying process
// is never reused (its stdin is closed, so a turn would fail).
export async function processFor(id, o) {
  for (;;) {
    const busy = switches.get(id);
    if (busy) { await busy; continue; }
    const old = processes.get(id);
    if (!old?.alive) break;
    if (old.key === keyOf(o) && !old.stopped && !old.closing) { old.hold(); return old; }
    const w = (old.stopped ? old.ready() : old.close(CLOSE_MS)).catch(() => {})
      .finally(() => { if (switches.get(id) === w) switches.delete(id); });
    switches.set(id, w);
    await w;
  }
  const p = new Process(o);
  processes.set(id, p);
  p.hold(); // a turn that is stopped before it starts must not leave the process open for ever
  p.ready().then(() => { if (processes.get(id) === p) processes.delete(id); });
  return p;
}
export const processOf = (id) => processes.get(id);

// One separate turn in its own process (auto, side question, handoff): messages as an async iterable, then the process stops.
// signal (AbortSignal) stops the turn like Ctrl-C.
/** @param {unknown} content @param {object} [o] @param {{ signal?: AbortSignal }} [stop] */
export async function* once(content, o = {}, { signal } = {}) {
  const p = new Process(o);
  const done = () => p.stop();
  signal?.addEventListener('abort', done, { once: true });
  try {
    if (signal?.aborted) throw new Error('Aborted.');
    let text = false;
    for await (const m of p.turn(content)) { text ||= carriesText(m); yield m; }
    // A turn without text: the caller builds an error reason from stderr, which may still be on its way. Wait for the
    // pipes to drain BEFORE returning (a finally would be too late). A turn with text never waits: no delay for normal turns.
    if (!text && !signal?.aborted) {
      let t;
      await Promise.race([p.drained, new Promise((r) => { t = setTimeout(r, o.drainMs ?? ONCE_DRAIN_MS); t.unref(); })]);
      clearTimeout(t);
    }
  } finally {
    signal?.removeEventListener('abort', done);
    p.close(ONCE_CLOSE_MS);
  }
}

// True if this CLI message holds answer text (assistant text, streamed text or a non-empty success result).
function carriesText(m) {
  if (m.type === 'result') return m.subtype === 'success' && typeof m.result === 'string' && m.result.trim() !== '';
  if (m.type === 'stream_event') return m.event?.delta?.type === 'text_delta';
  if (m.type !== 'assistant' || m.parent_tool_use_id) return false;
  return (m.message?.content || []).some((b) => b?.type === 'text' && String(b.text || '').trim());
}
