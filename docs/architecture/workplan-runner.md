# Work plan runner and limits

## In one paragraph
A work plan is a Markdown file (`paths.workplans`, `<name>.md`) with a checklist. `lib/workplan.js` runs it item by item,
each item in its own sub-chat, and ticks the item off when its turn ends with a `RESULT:` line. `lib/workplan/plan.js`
parses and writes the file; `lib/limit.js` decides whether the next item still fits under the 5-hour session and the
weekly limit.

## Mental model
- Item lines: `- [ ] text`, followed by `Na:` (dependencies), `Last:` (load estimate), `Machines:` and `Soort:` lines.
  The plan's context block (at most 24,000 characters) goes to every item.
- The lint (`lintPlan`) refuses what would silently be read as something else: a written item number that is not its place,
  an `After:` other than numbers, ranges or `none`, text after the first item that is not indented, a longer context, two
  equal first lines, a `Check:` that may never run. `edit.js` only refuses errors that the change itself brings in.
- Sequence per item: limit check (`sessionLimit`, `waitOnSession`) → sub-chat with the plan context → turn →
  `RESULT: done|FAILED` → report in `paths.reports` → tick off. An attended plan stops at a FAILED item, an
  unattended one only skips the items that depend on it.
- The verdict (`resultLine`, `isFailed` in `texts.js`; `verdict.js`): the last `RESULT:` line of the last answer. After a
  question that was answered without doing anything the earlier line still counts; after more work the item gets one turn
  to end again. `WAIT: restart` as the last line (an item that delivers Steward itself) holds the item until the restart.
  That wait and the one for a running background task go before the "context full" question.
- An item that ends without ✓ also ends the CLI process of its sub-chat (`endProcess` in `lib/agent/state.js`), so its
  background task cannot work on beside the next attempt, which waits for that. The session stays: a message resumes it.
- Disabling an account stops its plans and chats (`lib/disabled-work.js`); a plan of a disabled account found after a restart
  ends as stopped (#767).
- After a restart `recover.js` resumes every running item in its own sub-chat, at most 5 times in quick succession (10
  minutes); one broken row only ends its own plan. `holdOf()` in `lib/workplan-status.js` names the waits that survive a
  restart: `lib/restart.js` does not wait for them. A new wait that survives belongs there.
- The runner in parts, each a factory that gets the runner's hooks (`h`): `lib/workplan.js` holds the runs and wires the
  parts; `run-store.js` stores a run, `schedule.js` picks what starts, `launch.js` starts or bundles an item, `finish.js`
  judges and closes it, `turns.js` follows the turns and holds the watchdog. New code goes into a part, not into the wiring.
- The main chat supervises (`lib/workplan/supervise-*.js`): stop and steer one sub-chat, read its report; every
  supervisor action is logged. Steering is a normal user message into the sub-chat (`steerText`); pause and
  resume (`pause.js`) work at the end of a turn.
- Access of the items (`lib/workplan/level.js`): an item starts with the level and machine rules of the main chat. A level
  the user chooses there also reaches the running items, stricter or looser, also when it was already shown; machine rules
  withdrawn there are withdrawn from them. Plan mode, approving a plan and an automatic lowering concern only the main
  chat: the items keep what they have, a line says so, and `run.itemAccess` holds what later items get meanwhile (never
  plan mode). "Allow everything" as the answer to a question of an item counts for all items of the plan, never for the
  main chat, until the user chooses another level there or the plan ends; a level or rule set in a sub-chat in another way
  stays there. The 🔐 start popup always asks for the level.
- Limits: measured utilisation first (`/api/oauth/usage` of the CLI login), the CSV in `paths.measurements` as fallback.
  `stop` = no new item until the reset, `serial` = one item at a time (over all plans), `sonnetOnly` = no Opus while the
  week runs ahead. Items of one round that do not fit beside what the running items are still expected to use wait; a
  smaller item behind a too large one still starts. Parallel processes report older states out of order, so tokens per
  percent count only rises above the highest state of a window.
- No item starts, in any plan, while an item waits for a restart of Steward that it announced (`WAIT: restart`), at most
  35 minutes.
- Scheduled tasks and messages for later that need a model wait for the reset while the limit is full (`stop`).
- Model per item: `auto.pointChoice` (load line + risk signal). An item line `Model: <family|id> [effort] [- reason]`
  or `Effort: <level> [- reason]` (`lib/workplan/force.js`), or the per-item choice of the 🔐 start popup (stored in
  `run.open[].force`), goes above it and is marked `forced`: `withoutOpus`, `lastChoice` and escalation never lower it;
  an active usage limit is named in the system line. An invalid line, or one behind a list dash or in bold, is a warning
  (panel, popup, a line in the main chat at the start and after `workplan_edit`), not a lint error.
- Attempts: `currentResults(run)` (`lib/workplan-outcomes.js`) leaves out the attempts before a re-run; count and judge
  with it. A retry never has a lower effort than the failed attempt, and while the week runs ahead only a step to Opus
  is left out. "Retry at end" needs an unattended plan (lint error otherwise) and waits until nothing is left to start. A
  later attempt says so in the title of its sub-chat. The outcome is kept with the sub-chat
  (`switches.workplanOutcome`): a failed Sonnet attempt since the last success makes the next one Opus.
- Ending: a good RESULT line counts also when the turn ended with an error afterwards. While the `Check:` command or the
  ticket check of an item runs, it cannot be paused and the watchdog leaves it alone. A named ticket without text fails
  the item only when it was made during the item, otherwise it is a warning. Deleting the main chat stops the plan;
  deleting the sub-chat of a running item ends that item as stopped, without another attempt.
- Wait watchdog: its investigation chat is never looser than the main chat (Strict or plan mode: every read is asked).
  A long lock wait is reported on an idle host, or when the holder did nothing between two scans.
- Reports: a report left by an earlier run or attempt is renamed (`<n>.before-rerun-<k>.md`, `<n>.poging<k>.md`),
  never overwritten.
- Changing a running plan (`lib/workplan/edit.js`, `rerun.js`): numbers never shift (a checklist line in a text is refused),
  control lines and the popup choice the new text leaves out stay, and `rerun` with a text is stop, rewrite and run again
  in one step. A ✗ or ■ that was not run again ends the plan as aborted, never as done. The start popup sends only changed
  choices plus the hash of the plan it showed; another plan by then is refused (409) and shown again.
- Lines in the main chat are translations (`tk`, values and lists in `lib/text.js`): `report()` keeps the English text and
  `details.translate`; Dutch texts in `public/js/language-nl-479.js`, longer texts in `lib/workplan/notices.js`.
- Wait watchdog (`lib/workplan/wait-*.js`): process ages come from our own start time, because `/proc/uptime` in a container
  is the uptime of the container. `wait-loops.js` reads which loops a shell runs itself; what it cannot judge (variables,
  compound conditions, another machine) never gives a finding. A finding in the backoff is held back, not dropped.
- A Gemini review (`lib/gemini-review/edit.js`) may not change the policy lines: `Go`, `Machines`, `Worktree`, `Level` and
  the unattended headers, and `Machines`, `Model`, `Effort` and `Check` of an existing item.

## Gotchas
- Every writer of a plan file takes the lock `.<plan>.md.lock` (`lib/workplan/lock.js`): the editor, ticking off and
  the Gemini review. A lock goes stale after 60 s or when its owner is gone; it is taken over under a second file
  (`….lock.takeover`), and a writer only removes its own lock. HTTP routes wait for it without blocking the event loop.
- An estimate from a plan is a guess; the factor between estimate and real use for large code items can be 5 to 10.
  `waitOnSession` never blocks on a guess when there is no data.
- A message to a sub-chat goes out a second later (`slot.sendAt`); the watchdog skips the slot until then. A bundled item that
  is paused before that keeps its assignment (`slot.pendingText`), also over a restart.
- Unattended plans must not ask questions; a question about permission is denied, any other gets one follow-up turn.

## If you change this, check that
- `bin/test-workplan*.mjs` (runner, supervisor, plan lock) and the limit tests.
- A new plan field is optional in the parser, so old plan files keep working.
- Ticking off still happens under the plan lock and only for the item that finished.
