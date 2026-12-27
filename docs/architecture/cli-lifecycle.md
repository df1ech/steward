# CLI lifecycle

## In one paragraph
Steward drives the unmodified Claude Code CLI (`paths.claude.bin`, `claude -p` with stream-json in and out). There is
one long-lived process per chat: stdin stays open between turns and every turn is a user message with its own uuid.
`lib/cli.js` spawns and talks to it; `lib/agent/turn.js` owns sending, the queue and the stream; `lib/agent/stream.js`
turns the CLI messages (system/init, stream_event, assistant, user, result, rate_limit_event) into chat messages and events.

## Mental model
- Chat state (`lib/agent/state.js`): idle, working, waiting for a permission. A message sent during a turn is queued
  by the CLI itself and becomes the next turn; "steering" adds a user message into the running turn (`lib/agent/steer.js`).
- `result` ends a turn: `turn-finish.js` writes the final message, usage and cost, notifications and the work plan hook.
- The environment of the process is built in `lib/agent/turn-env.js` (and `childEnv()` of `cli.js`); a new variable for
  the CLI goes there, not into a second spawn.
- The emergency brake stops the running turn at once; Claude is told to report and wait for a go.
- Stop and the brake are an `interrupt` with `cancel_queued: true`: what still waits in the CLI (a steered message, the
  notification of a finished task) is dropped too, and the chat says which message that was. A CLI that does not know the
  field and still has something waiting is stopped with SIGINT. A task that is still running goes on.

## Gotchas
- Of the control protocol (`control_*`) only `interrupt` and `stop_task` are used (`lib/cli.js`); the rest is the plain stream. A CLI update that changes
  the shape of a message shows up in `lib/agent/stream.js` first; `steward config check` and the status page show the CLI version.
- Closing stdin does not end a CLI with a running background task: it waits for the task and may start a turn for it.
  Use `endProcess()` (`lib/agent/state.js`, SIGINT) when nothing may go on.
- stdout and stderr of the process must both be drained, otherwise a chatty CLI blocks.
- A restart of Steward ends the child processes; running turns are resumed from the CLI session id, not from memory.
- `once()` runs one-shot model calls (`lib/agent/oneshot.js`); use it instead of a new spawn.

## If you change this, check that
- `bin/test-turn-control.mjs`, `bin/test-stop-ends.mjs`, `bin/test-oneshot.mjs` and the stream tests with recorded CLI output.
- A turn that is stopped, errors or hits a limit still reaches `turn-finish.js` exactly once.
  That includes a turn that fails or is refused before its process starts (model choice, local model down, CLI version
  guard, #240): it ends in status `error`, without a process to release, and the queue and the work plan hook still run.
- No new `child_process` call for something a user or plan can steer: it would bypass the permission window.
