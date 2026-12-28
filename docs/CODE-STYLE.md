# Steward code style

The standard for all code in this repository. New code follows it; existing code is brought in line module by module.
Examples name a file and a function, never a line number: those go stale with the next change. "Bad" examples are
patterns, not places.

## 1. Module layout
One responsibility per module, in a fixed order: one-line purpose comment → imports → constants → module state → functions → exports at the declaration (`export function …`). No top-level side effects except in `server.js` and `lib/db.js` schema setup.
- Good: `lib/shell-quote.js` — purpose, one exported function, nothing else.
- Bad: one-off data migrations, the settings store and the event bus interleaved at the top level of one module.

## 2. Naming
English, full words. `camelCase` for functions and variables, `UPPER_SNAKE` for module constants, `PascalCase` for classes, kebab-case file names. Functions are verbs (`pruneLocalBackups`), booleans read as questions (`isRoot`, `hasTurnColumn`). Values that are persisted or part of a protocol (DB `events.kind`, tool names, i18n keys, DOM ids) keep their name even when it is not English; they are listed in the CHANGELOG, not renamed.
- Good: `releasePendingPermissions` (`lib/agent/approvals.js`).
- Bad: `off = …` — the name says nothing about "this code starts processes".

## 3. Error handling — one pattern
- A function that cannot do its job **throws** an `Error` (with `cause` when wrapping). For HTTP, set `statusCode` on the error (`Object.assign(new Error('Unknown MCP server.'), { statusCode: 400 })`); one `app.setErrorHandler` turns it into `{ error: message }` and logs 5xx.
- Expected absence is not an error: return `null` and say so in the comment (`// → note text, or null if it does not exist`).
- A probe whose purpose is to report health returns `{ ok, error }` (e.g. `mcp.test`); that is a result, not error handling.
- Catching and ignoring is allowed only with the reason in the block: `catch { /* best effort: … */ }`.
- Good: `test` in `lib/mcp.js` throws for an unknown server.
- Bad: `catch { return null; }` that makes a timeout, a refused connection and invalid JSON look the same as "absent".

## 4. Logging — one helper
Diagnostics go through `lib/log.js` only: `const log = logger('backup'); log.warn('target unreachable', { target, err });`. Levels `debug`, `info`, `warn`, `error`; the level comes from `config.log.level`. No `console.*` in `lib/` (CLI output in `bin/` is user interface and may use `console`). `event(kind, text, details)` in `lib/db.js` stays the persistent, user-visible audit trail; an error the user must see is logged **and** recorded as an event. Never log secrets, request bodies or tokens; the logger masks fields named like `token`, `password`, `secret`, `authorization`, `cookie`.
- Good (target): `log.error('archive send failed', { file, err })`.
- Bad: `console.log` in `lib/`, bypassing levels and the journal priority.

## 5. Async style
`async`/`await` everywhere. `.then()` only for deliberate fire-and-forget, always with a `.catch` that logs: `void refresh().catch((err) => log.warn('refresh failed', { err }))`. Timeouts via `AbortSignal.timeout(MS)` with a named constant. New request-path code uses `node:fs/promises`.
- Good: `test` in `lib/mcp.js` — sequential awaits, one result.
- Bad: `Promise.race` plus nested `.then` chains in one expression.

## 6. Comments
Say **why**, not what, and never history. Version numbers, item numbers, "was first …", "fix for …", "old page, now …" and author/date stamps belong in `CHANGELOG.md` and git. A comment that only restates the code is deleted.
- Good: `lib/privileged.js` — "Use absolute command paths: sudoers matches on the full path."
- Bad: `// 0.99 (item 13): panel "What changed"`, `// old page, now under the settings`.

## 7. Function size and shape
At most ~60 lines, at most 3 nesting levels, Biome cognitive complexity ≤ 20. No boolean parameters that switch behaviour: use two functions or an options object with named fields. Magic numbers become named constants with their unit (`PROBE_TIMEOUT_MS`). Module state has one owner (the module) and is changed only through its functions.
- Good: `verdict` in `lib/backup-verdict.js` (short and pure).
- Bad: a turn function of hundreds of lines; a function with two boolean parameters that switch its behaviour.

## 8. Configuration
Only `lib/config.js` reads `process.env.STEWARD_*` and `/etc/steward/*.toml`; every other module imports `config`. A policy value (a limit, a period, a number of copies, a model choice) is a key in `lib/config-schema.js` with a default and a range, not a constant: `bin/test-policy-values.mjs` reports every new constant until it is a key or stands, with a reason to stay, in its list. A value that server and browser share is in `public/js/shared-values.js`. No hosts, IP addresses, user names, home paths or secrets in code — `bin/test-no-site-data.mjs` enforces this. Secrets are referenced by credential name, never stored in config.
- Good: `config.notify.ha.url`.
- Bad: a hardcoded Home Assistant URL over plain HTTP.

## 9. No compat layers
When a rename or migration is finished, the old name, alias, fallback or flag is removed in the same change. One-off data migrations are idempotent and are deleted once every installation (live and staging) has run them. No `a || b || c` chains over old and new sources.
- Good: renames done with `ast-grep` in one commit, no aliases left.
- Bad: a migration that still runs a check on every start long after every installation has run it.

## 10. Tests
Every `lib/` module with logic has `bin/test-<module>.mjs` (plain Node, no framework, no dependency). Tests never touch the live database or network (checks against real sites run only with `STEWARD_TEST_INTERNET=1`): they set `STEWARD_DATA` / `STEWARD_CONFIG_DIR` to a temporary directory. A bug fix comes with the test that would have caught it.
- Good: `bin/test-shq.mjs` for `lib/shell-quote.js`.
- Bad: a large module that is only tested indirectly.

## 11. The gate
Before a delivery: `node bin/run-tests.mjs --changed <folder of the running app>` green. It runs the tests that belong to the
change: only quick checks for text, the whole suite for a wide change. The whole suite is for large changes and publication.
The manual is not part of a change: `bin/test-manual.mjs` only warns.
Before every commit: `bin/test-code-hygiene.mjs` green, and
`codecheck --tests 'bin/test-*.mjs' .` without new findings. Coverage, when wanted:
`NODE_V8_COVERAGE=<folder> node bin/run-tests.mjs --fast`. The per-file overrides in `biome.json` and the
allowlist of `bin/test-code-hygiene.mjs` are the baseline: they may only shrink, and a cleaned-up file is removed from them in the same commit.

## Test servers

A server started for a test (in the lever copy or anywhere else) always gets its own `STEWARD_DATA`, `STEWARD_PERMISSION` and `STEWARD_INTERN` in a temporary folder. The socket servers refuse to start on a socket that still answers, so a test server on the production paths fails to start instead of taking the sockets over.
