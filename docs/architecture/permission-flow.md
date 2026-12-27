# Permission flow

## In one paragraph
Claude Code is started with `--permission-prompt-tool mcp__steward__question`. That MCP tool (`bin/permission-mcp.mjs`)
sends every request over a unix socket (`paths.permission_socket`) to Steward and waits for the answer. A PreToolUse
hook that always says "ask" makes sure that really every tool, also Read, goes through that prompt tool. The same settings
file holds an ask rule for every tool: the CLI ignores a hook that does not start or fails, and would then read files and run
read-only commands without asking. The permission window in the browser is therefore the only gate between Claude and the
machines.

## Mental model
- `lib/permission.js` owns the socket and the generated CLI files; `lib/agent/approvals.js` decides per request.
- Order of the decision: harmless tools (a fixed list such as the free MCP info tools) pass; otherwise the chat's
  **level** and its **per-machine rules** (`lib/agent/rules.js`: `levelOf`, `ruleFits`) say "allow without asking",
  "ask" or "refuse"; what is left becomes a window in the browser. Rules are `read` or `free` per machine; `read`
  only fits an action that only reads.
- A decision is `decision(taskId, allowed, rule, by, options)`. `options` is one object (`reason`, `prefix`, `answers`)
  so a new kind of answer does not add another positional argument. A rule must fit the question (`checkRuleFits`): a
  plan takes `run`/`run-all`, any other action the standing rules, a question of Claude only answers.
- A new level or rule releases the open questions it frees (`releasePendingPermissions`), never a plan or a question of
  Claude and never in a chat in plan mode; every release is a line in the chat and a `permission` event with `released`.
- Every change of a level or of machine rules is reported to the work plan with its cause (`AccessChange`,
  `onAccess`); `lib/workplan/level.js` decides what of it reaches the running items (see workplan-runner.md).
- A message that is sent later than it was written (`lib/send-guard.js`, `entry.held`) runs at the lowest of then and
  now. The chat is only lowered when the turn of that message starts, and then stays there until the user changes it. When a
  permanent rule was made meanwhile that would free more, the message is refused with that reason (#800).
- "Only reads" (`lib/target/reads.js`) works on the words bash would run (`parse()` in `lib/target/shell.js`). A form the
  parser does not follow exactly is never reading, and neither is a lookup of a name outside the network (`dig`, `ping`):
  that name reaches its own name server. What this machine itself decides is looked at as well (`lib/target/planted.js`):
  another program with the same name on the PATH that others than root can write, a function, alias or PATH in the snapshots the
  CLI starts its shell with (`~/.claude/shell-snapshots`, #749), and git settings that start a program, also the ones of a
  checked-out submodule (`lib/target/git-index.js`, #750). Git is checked in the configured working folder; a chat that moved to
  another folder earlier is not followed.
- The **target** of a command (`lib/target/analysis.js`, per kind of command in `commands.js`) comes from the same parser. It
  names every machine the command goes to, and this machine too when something also happens here besides reading
  (`ssh pve true; rm x`), so a rule for one machine never frees work on another. What cannot be seen gets an uncertain label,
  and an uncertain target always asks: a shell that reads commands from a pipe, a script that cannot be read, a command or
  host from a variable without a certain value, an ssh option that redirects the connection, a host that is not in the list.
  One that costs too much work or nests too deep is uncertain as well.
- A name means what the settings of the user make of it. For `ssh`, `scp`, `rsync`, `sftp`, `run-on`-like commands and git over ssh,
  `~/.ssh/config` is read for each decision (`lib/target/ssh-config.js`, #743): `HostName` and `ProxyJump` give the label, a program
  (`ProxyCommand`, `Match exec` …) makes it uncertain. `git pull`, `push` and `fetch` get the label of the remote in the settings of
  the repository, with `insteadOf`, push addresses, proxies and submodules (`lib/target/git-remotes.js`, #746); without a
  remote that can be found they are uncertain. Steward's own ssh runs with `-F /dev/null` (`ownSshArgs()` in
  `lib/ssh-identity.js`): only a key file and a port come from the settings of the user.
- Code that goes onto the network has to say where: an address or a machine in the code itself, not in a comment or docstring
  (#745). `npx` (unless the program is in `node_modules`) and `sendmail` are uncertain; `npm install` is not, on purpose (#912).
- A variable only has a value when bash surely gives it that value at that place (`lib/target/variables.js`): assigned once,
  before it, not in a branch, subshell, pipe or background list that may not count. An empty variable is as dangerous as a
  wrong one: `ssh $x other-host reboot`.
- Only `Bash`, `Monitor` (its command, or the host of its WebSocket), the web tools and MCP tools have a target of their own.
  Of the other tools only the ones in `LOCAL_TOOLS` (`lib/target/tools.js`) count as this machine; any other one, also a tool
  that a newer CLI brings along, is uncertain and always asks (#658). Steward logs a `maintenance` event for such a new tool.
- Options are read per program from tables (`lib/target/options.js`, `prefixes.js`). An option that is not in the table never
  takes the next word; behind an unknown option of `sudo`, `timeout` … the command counts as not seen.
- Known limits, on purpose: code for an interpreter is an estimate; a script on a relative path without a `cd` in the same
  command is not looked up, because the folder of the chat is not known; `git pull` on another machine does not look up the
  remote there; an installed script that only root can change is trusted to do on this machine what it was installed for.
- "Allow + rollback point first" runs `steward-fallback` (a root helper) before the action is allowed.
  A command that removes a guest or puts it back (`qm destroy`, `pct rollback`, …) gets no such button: every rollback
  point of the guest would go along. A change of the guest itself (`qm set`, `pct resize`, …) always gets a snapshot.
- The CLI runs as the same OS user as the server, so what decides is guarded in three places (#302). (1) The server keeps
  its own copy of level, machine rules, prefix rules and permanent rules (`lib/agent/rule-seal.js`, on from
  `sealPermissions()` in server.js); when the database says something else, the chat goes back to Strict and a `security`
  event is logged. A chat row that Steward did not make counts as Strict too, and a row that comes back after it was gone is
  compared with what it was. `checkAll()` compares everything every 30 s and when the server stops, so a restart does not
  take a change over (#659). Write these columns only through `setLevel`, `setRules`, `setFixedRules` and the prefix functions, and
  read them through `levelOf`, `rulesOf`, `fixedRules`; a new chat calls `noteChat`, a deleted one `forgetChat`. (2) An action that changes the
  database, the sockets, the generated CLI files, Claude's own settings or the CLI program gets the target "Steward's own
  state" (`lib/target/own-state.js`), which is no machine, so it always asks. So does a change to what decides later on what a
  command means: the shell snapshots and startup files (`~/.bashrc` …), `~/.ssh/config` with the files it includes,
  `known_hosts`, and the files of `paths.target_vars` with the `hosts` file next to them. Paths are followed to the real one
  (`lib/target/disk-paths.js`, #748), and a folder above it, a copy or an archive whose names are not in the command, and a
  program text that names the file count too. Reading the credentials systemd hands to the
  server (`/run/credentials`) gets it too and is never "only reads" (`lib/target/secret-paths.js`, #747): paths are followed the way the
  kernel does it, wildcards to the names that are there, and a recursive read of a folder above counts. (3) The CLI does not get the variables
  systemd gives the server (`lib/service-env.js`).
- The machines a rule can name come from `targets.toml` and from `machines.json`, which counts only while nobody but
  root can change it (`deploy/helpers/steward-machines` makes it as root).
- Questions of Claude (AskUserQuestion) use the same path, but are shown as a question and are never auto-approved.

## Gotchas
- The CLI asks because of two locks: the PreToolUse hook and the rule `permissions.ask: ["*"]` in the same settings file
  (`lib/permission.js`). The hook alone hides whether the CLI still takes the rule, so the smoke test (`lib/cli-version.js`) runs a second
  turn without the hook (#758).
- The local model gets only the permission tool of `bin/permission-mcp.mjs`; every other `mcp__steward__` tool is refused for it, also
  over the socket (#668). It reads inside its allowlist, and other chats are not in there.
- A permission is bound to the chat that asked. A route that decides for another chat checks owner or admin plus CSRF.
- The socket does not trust the chat id it is sent (#76): any process of the service user can connect. With
  `startPermission({ bind: true })` (server.js) a request is only taken when its `tool_use_id`, tool name and input
  match a `tool_use` block that chat's own CLI streamed (`lib/agent/tool-binding.js`, fed first thing in
  `lib/agent/stream.js`), once per id; a boolean or number the model wrote as text counts as the value the CLI typed, and
  the few other changes the CLI makes by itself are listed there one by one (`CLI_DEFAULTS`, `CLI_DROPS`, `CD_PREFIX`, #667); the info tools are bound the same way via the `_meta` id of the MCP call, and one that is not free
  (`workplan_control`) is only answered after its permission request for that id was allowed (#239). Anything
  else is refused before level, rules or the window and logged as a `security` event. A request may arrive a few ms
  before its stream line, so it waits up to 10 s for it. If a new CLI version stops streaming some tool calls (or the
  id), those requests are refused: look for `security` events after a CLI update.
- One OS user is no hard wall: (2) recognises what a command spells out, a script can hide it, and a change made while the
  server is down, or in the last 30 s before a crash or `kill -9`, is believed at the next start. Login sessions, the access
  of a work plan's items and the text of a scheduled task are not in the copy either. Only a separate user for the CLI would
  close that (#656).
- Nothing may raise a level or a machine rule except the user in the window. The `Level:` header of a plan file can
  lower the level an unattended plan starts on, never raise it. Features such as "steer a sub-chat" send
  an ordinary user message; the sub-chat still asks for every action.
- A chat on "Everything free" or with a `free` rule can only be worked in by admins. For the role user every route that
  writes is refused there, except the ones in `SAFE_IN_OPEN` (`lib/roles.js`), which stop or tidy up: a new route is closed
  until it is named there. `openRefusal()` (`lib/workplan/supervise-sub.js`) is the second lock for a work plan: an item can
  be open while its main chat asks, and the main chat does what its owner asks of it (#669). For the same reason a
  permanent rule does not count in a chat of an account without the admin role (`fixedFor()` in `lib/agent/rules.js`, #755).
- Sub-chats of unattended work plans use the same path; there is no second, quieter one.

## If you change this, check that
- `node bin/test-approvals.mjs` and the other `bin/test-approvals*`, auth, CSP and owner tests still pass unchanged.
  Never loosen them. `node bin/test-permission-bind.mjs` covers the forged, foreign and repeated requests.
- A tool that joins `LOCAL_TOOLS` does nothing outside this machine: `node bin/test-target-tools.mjs`.
- `node bin/test-rule-seal.mjs` and `node bin/test-own-state.mjs` pass; the second holds the everyday commands that must
  stay ordinary local actions (reading the database, filling the delivery folder).
- A command added to `reads.js` cannot write, run or send anything with any argument, or has an argument check.
  `node bin/test-target-reads.mjs` holds the known ways around the check and the read commands that must stay free;
  `node bin/test-shell-parse.mjs` compares the parser with a real bash.
- A change in the target analysis keeps `node bin/test-target-goes.mjs` green: the known ways to hide a host, and everyday
  commands that must keep a certain target. `test-target-variables.mjs` and `test-target-hidden.mjs` compare with a real bash
  on random texts; run them with other seeds too (`[cases] [seed]`).
- A new option table comes from the help of the program itself. A flag that is listed as taking a value hides the next word.
- A new tool name is added to the harmless list only when it cannot write or run anything; its test requires the
  lists (`FREE_TOOLS`, `HARMLESS_TOOLS`) to stay equal.
- A new route that touches another chat or turn has a 403 test for a foreign user.
- The permission window still works on a phone viewport (browser tests in `bin/test-*.mjs` with `// requires: playwright`).
