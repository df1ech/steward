# Changelog of steward

Web interface for Claude Code. Newest version first.
Every change gets a new version (+0.01) with `node bin/new-version.mjs "description"`.
Numbers such as #654 refer to the maintainers' own tracker from before the publication on GitHub, not to GitHub issues.
Older entries describe the system Steward was developed on; paths and names in them can differ from today's.

## 2.13 (2026-12-28 21:10 UTC)

- Chats can use connectors of the signed-in Claude account, such as Google Drive: name their server addresses in [account_connectors] server_urls (empty by default; every action still asks for approval)

## 2.12 (2026-12-28 19:30 UTC)

- The own language of a user is kept when the settings arrive before the role is known (#1064); the language test no longer fails on a slow machine (#1063); the manual says what to know before you send text to Gemini

## 2.11 (2026-12-28 14:32 UTC)

- New installations are safer: the installer no longer downloads Claude Code but shows the command (#1059); Everything free and unattended work plans are off until an administrator allows them under Settings → Security, installations with users keep them on; checks for Markdown and the manual's work plan example, from pull request 6 by eilandert

## 2.10 (2026-12-28 13:09 UTC)

- At most 8 work plan items at the same time by default; sending a backup again to a target with Ubuntu 24.04 is no longer an error; two tests made fit for CI (#1051, #1052)

## 2.09 (2026-12-28 12:57 UTC)

- One user by default: more accounts need auth.multi_user, meant for use with an API key; an ANTHROPIC_API_KEY of the admin now reaches the CLI (#1055, #1056)

## 2.08 (2026-12-28 12:26 UTC)

- Test gate: `run-tests.mjs --changed` runs only the tests that belong to a change; the manual test warns and never blocks (#1054)

## 2.07 (2026-12-28 12:13 UTC)

- Asking Anthropic for your usage with the CLI login (limits.usage_fetch) is now off by default

## 2.06 (2026-12-28 03:02 UTC)

- Installer for the Debian, Red Hat, Arch and openSUSE families, policy values as settings in steward.toml, and a corrected manual (#1027, #927, #929, #1026).

## 2.05 (2026-12-28 01:10 UTC)

- Local mode on one computer without a certificate, and config check/show no longer crash (#1025).
- Model and effort are automatic by default and only approved plan lines overrule it, with a clearer choice per item in the start window (#923, #1033, #1034).
- Steward asks before Claude loads a large skill (#924).
- The chat list shows an hourglass while a background task still runs (#1029).
- Work plan items on Fable wait when the Fable week limit is reached (#806).
- Heredoc and glob tricks can no longer hide a write in a read-only command (#930, #931).
- Fixes for unread marks after a redraw and for the growing input box; long chats are drawn in full as a trial (#1030, #1031, #1032).

## 2.04 (2026-12-27 19:21 UTC)

- The ⋯ menu under an answer on a phone no longer opens partly behind the header (#702)
- When the session ends on the live connection you come back to the same chat after signing in (#832)
- Search: hits in folded parts become visible, Find works after closing and reopening, quick steps and Enter in the sidebar search go to the right message (#833 #834 #835 #836)
- A late answer no longer overwrites the changes panel or the net diff; a failed older page is asked once (#837 #838)
- Read results cut off in a line number keep their line numbers; the Markdown guard also counts ~ and mixtures (#839 #840)
- A chat whose panels fail to draw keeps receiving live events (#841)
- Small display faults: hidden-cursor codes, grep -e and rg -t, counts of several changed files, names in diff comments and their marks after a redraw, rounding of times and sizes, a new message no longer pulls a reader down (#842)
- A connection that goes silent is noticed and opened again; an answer cut off by a killed process is kept (#843)
- Question card: choosing an option no longer jumps to the top or wipes what was typed under "Other" (#846)
- Sidebar: the list asked for last is shown, an open row menu stays, and a tag filter also finds tagged sub-chats of a collapsed chat (#847, #848)
- Ctrl+C with selected text in any text field copies it and no longer stops the turn (#849)
- A permission request and the task panel are no longer redrawn under your finger (#851)
- "Send later" lists a message once and closes when another popup opens; a profile is not saved without the machine rules of the chat; `@` offers chats at once; no empty "waiting for your go" box (#852)
- Terminal: a double tap on a choice button types the number once (#714)
- Code review: Back and Forward follow the open review, an older answer no longer replaces a newer view, and allowing a project keeps the typed path (#853)
- A double click creates one scheduled task, API key, user or profile (#855)
- Status page: messages stay in view, parts that could not be loaded are tried again, and a hidden tab asks nothing (#856, #857)
- Every page takes the language, date format and model names of the site (#858); the settings page recovers from a failed start (#859)
- Smaller fixes on the admin pages: older issues, closed issues, issue preview, configuration lists, work plan differences, fork tree, login return address, scheduled task form and the daily limit of code reviews (#861)
- Large editor: messages, the report dialog, side panels, the paste notice and the attachments stay in view, and Escape closes what lies on top first (#715)
- Escape on an open bell closes only the bell; the bell keeps the focus on updates and gives it back on closing (#716, #867)
- The command palette keeps the row you chose while its lists are loading (#862)
- Contrast: error texts, buttons under messages, download cards, chosen buttons and code headings are readable in both themes; a turned-off, restored or unknown card is no longer faded (#864)
- "Reduced motion" also stops the marks of chats in the sidebar (#865)
- Answer options of a question stay readable under the mouse (#733)
- Phone: every button of the Users page is on the screen (#734); the line next to "Log" and the titles of sub-chats follow the interface language (#895, #899)
- Ctrl+K is called the command palette only; form fields have room between them; no untranslated or red controls while a page loads; boxes of task lists have a name for screen readers (#866, #900, #901, #902)
- Numbers and dates follow the interface language, a closing options panel takes no clicks and table heads print black (#870)
- The dependency scan also checks the copy of Mermaid at api.osv.dev; large files are compressed without holding up the server; notifications have their own status bar icon (#863, #868, #869)

## 2.03 (2026-12-27 19:03 UTC)

- Audit fixes: config rules and tests (#726-#731, #886-#894), root helpers and backup chain (#719, #720, #813-#883), accounts and running work (#669, #760-#860), work plan items and origin (#680, #752-#920), planning, database and links (#696, #793-#831)

- A full test run with browser tests leaves a gate stamp: screenshots go outside the source tree (#726)
- The tests need no network; checks against real sites run only with STEWARD_TEST_INTERNET=1 (#727)
- `~` in the paths of steward.toml is expanded before other paths are derived from it (#728)
- A `conf.d` folder that cannot be read is an error instead of being skipped; invalid IP addresses are refused and a /0 network gets a warning (#730, #891)
- `steward` refuses unknown words and options instead of ignoring them; the ssh key script accepts target ids with `_`; new-version checks everything before it writes (#894)
- Test runner: the gate stamp names skipped files and parts, a test sees no STEWARD_* setting of the caller, a leftover folder no longer ends the run, a run without any check fails, a file near its time limit is marked (#731, #886, #887, #888, #889)
- Tests for the recovery command, the version script, the stamp rules and the config checks (#729)
- Coverage command and test texts in the documentation corrected; units for the daily snapshot clean-up (#892, #893)
- `steward-lever --rollback` also works after a delivery that failed: the backup gets its number only when the new version runs (#720); a swap that fails in two steps now stops the delivery
- `steward-lever` refuses what would make a later `npm ci` run a program of the tree: `.npmrc`, `npm-shrinkwrap.json`, `binding.gyp` and install scripts in `package.json` (#876)
- `steward-lever` links the browser files too, so a missing export or file in `public/js` is refused (#879), and makes the code copy anew; the one before stays as `app.previous` (#878)
- `steward-fallback` copies with tar, so a folder swapped for a link during the copy cannot pull another folder into it (#719)
- Backup target: an archive is never replaced and `prune` keeps at least `BACKUP_KEEP_MIN` (default 7) (#725); `init` no longer follows a link (#877). Install the new `deploy/remote/steward-backup-root` on the target
- `steward-machines`: one odd guest no longer blocks the whole list; it is left out and named (#724)
- Units: `OOMPolicy=continue` in `steward.service` (#722), `KillMode=process` in `claude-ttyd.service` (#875); README names the group `ssl-cert` (#882); comment of `steward-fix-owner` corrected (#883)
- Dutch: the error texts and chat lines that stayed English are translated (#871), unused texts are gone (#872), and a text such as `constructor` stays text (#880)
- A new browser starts in the language of the site, also on the login page (#881)
- Status page: only a tmux session named exactly `claude` counts (#873)
- Backup: a failed clean-up on the target is not reported as a failed backup (#813), a failed upload leaves no open file (#814), and a damaged setting no longer stops the backup (#821)
- Role user: in a chat on Everything free or with a free machine rule only looking, stopping and tidying up are possible. Steering or changing its work plan, answering its questions, side questions, rewinding, handing off and the actions of the bell are refused, also when only an item of the plan is free, and through the main chat (#669)
- Login: a good login only takes back the failed attempts of its own account, so an own account no longer resets the limit for guessing another password (#760)
- The enrolment window for a passkey closes with every passkey made, also from a full session, and lets in one of two at the same moment (#764)
- One user who keeps asking for window tickets can no longer keep the live updates and the terminal of others closed (#765)
- Disabling a user, on the page or with `steward user disable`, stops their running work: work plans, turns with their queue and background tasks; a work plan does not go on after a restart either (#767)
- The list of MCP servers shows no values from arguments, addresses or scripts any more; role user gets only the names and whether a server is on (#692)
- A chat opened with an API key keeps its limits in every chat that comes out of it: sub-chats that stay when the main chat is deleted, work plans it opens and investigations of the wait watchdog. A fork belongs to its owner, and the key does not read it (#780)
- An ordinary visit of a user no longer fills the history with `role-denied`: the pages ask for the parts for admins only as an admin. The button for terminal sessions is hidden for a user (#860)
- The history says which user created, commented on or closed an issue in Forgejo, for the tickets of a code review too, and names failed attempts (kind `forgejo`) (#826)
- Login works on a port other than 443 without `auth.origin`: it defaults to the address in `server.public_url`, port included; `steward user passkey-enroll` prints that address (#920)
- No "Allow + rollback point first" for a command that removes a guest or puts it back (every rollback point of the guest would go along); a change of the guest itself always gets a snapshot (#752)
- The restore command of a rollback point is quoted, so a file name cannot add a command to it (#914)
- Work plans: an automatic choice of Haiku only for an item that says itself that it is read-only (in words, or with "(read)" behind every machine); other checking and searching gets Sonnet (#680)
- Work plans: a retry at the end starts on the successor of a model that was replaced meanwhile (#781)
- Work plans: "go back to …", "go through the plan", "the start of item 3" and similar sentences no longer count as a start command (#773)
- A message sent while Steward stops is kept and sent after the restart, instead of getting lost (#775)
- The turn after a failed start is registered: stopping it and deleting the chat work as for any other turn (#771)
- An empty or refused message no longer closes the "context full" question (#779)
- Running out of file descriptors gives an error in the chat, no longer the end of Steward (#770, #915)
- Stopping a turn hard twice gives no false error lines (#776); a Claude process that has to be killed takes the commands it started along (#778)
- Attachments and offered files are no longer kept in the browser cache for a day; an image is asked for again at every view, after the session check (#766)
- The download card in a fork points at the fork, so it still works after the original chat is deleted (#769)
- Git view: files with a tab, a quote or " b/" in their name, and files with a merge conflict, are recognised, so a secret one stays hidden (#768)
- The local model gets the instructions of the chat profile (#782); a side question, a handoff and the answer check use the system prompt of their chat (#784)
- `steward-ask --timeout` also ends the wait for a server that takes the connection and says nothing (#783)
- Titles are found whatever the capitals and accents, and the pages of the archive no longer skip chats with the same time (#785)
- Scheduled tasks: one that falls just before a restart runs or is reported (also a weekly one, days later); a passed one-time task can be renamed and is not switched on to run at once; a task made or moved after today's moment waits for the next one (#793, #794, #795)
- Usage limits: a rejection that arrives during a usage fetch stays, the status page no longer stays red after the reset, and "send at reset" says so when a full week moves it on (#796, #797, #798)
- Machine rules in another order are no longer called lower permissions; sent and cancelled later messages keep no text, and unknown chats and dates more than a year ahead are refused (#799, #805)
- The self check also looks at conf.d and every folder above its files; the restart guard names the right chat; "context full" shows in the sidebar; a failed dependency scan is tried again after six hours; the smoke test is in the costs (#801, #802, #803, #804, #807)
- Turning MFA off allows only as many password guesses as the login (#808)
- The git view refuses a folder whose work tree was moved (core.worktree) or that is not the top folder of its repository (#812)
- Copies of ~/.claude.json are only made when projects, MCP servers or the account change, and restoring never overwrites a file that was repaired meanwhile (#815, #819)
- Skills, commands and agents with a lone carriage return or a Unicode line separator in the frontmatter are refused: the CLI reads a new line there (#818)
- The CLAUDE.md list reads a large working folder level by level and says when it stopped (#820)
- The time limit and Cancel of a review work also when a leftover process keeps the output open (#696)
- "Comment and close" that half fails no longer invites a second comment (#825); the notification of a quickly answered question disappears from the device (#827)
- Code review: a repository that is readable without a token counts as public, also when the token may not read it (#828); triage markers carry a random code (#830)
- Redirects are not followed with a Home Assistant message or the usage token (#829); channel addresses that hold the metadata address inside IPv6 are refused (#831)

## 2.02 (2026-12-27 17:51 UTC)

- Rewind stays with its own chat: the window closes when another chat opens, and the server refuses to restore files with a message of another chat (#705)
- Rewind stops and says which file could not be put back, keeps the lines about restored files, and warns when a file was changed since Claude wrote it (#710, #774)
- Undoing an Edit that replaced all occurrences no longer changes other places with the new text (#675)
- Attachments, `/plan text`, handoffs and forks stay with the chat they belong to when you switch or type on meanwhile; a chat made elsewhere is offered instead of opened (#706, #707, #708)
- A sent slash command no longer comes back as a draft; text from a mention or an alert link is saved as a draft (#844)
- Two quick actions in a new chat make one chat, and resending keeps its identity when two messages are under way (#845, #850)
- Typed text survives Restore version, another scheduled task or template, and typing on while a work plan or task is saved (#709)
- The report-issue dialog keeps the chosen repository; comment and close go to the repository of the issue on screen (#711, #712)
- The work plan board updates the header and Start along, never mixes two plans, and the Gemini question closes with its plan (#713, #854)
- A failed reload during an answer, or a failed first open, no longer leaves a stale piece or a chat with only the newest message (#700, #701)
- A work plan that is not UTF-8 is never written back by ticking off or a change from the main chat (#811)
- A memory note changed by Claude during a save is not overwritten; files that are not UTF-8 are refused instead of damaged (#810, #811)
- Links to another chat (and notification taps) work again on the chat page: they were undone by the back-button guard
- Secret masking recognises the forms it missed: Telegram addresses, XML elements (pfSense), X-…-Key headers, keys in a URL, webhook addresses, `db_pass:`, `SSHPASS=`, `MYSQL_PWD=`, Markdown (`**Token:** …`, tables), wifi passwords, more token prefixes, and every form inside JSON; a value in quotes goes as a whole (#694)
- A masked value with a space or a shell sign in it can no longer be allowed from the main chat of a work plan: a second command could hide behind the `***` (#694)
- Secrets no longer reach the server log, the event history or the titles of notes and plans (#822); a key in an address argument of an MCP server stays out of the history (#817); `steward config show` hides secrets in arguments and shows only the host of a notification channel (#890)
- The web tool of the local model refuses an address or question that holds a secret, and masks its log (#823)
- The file viewer and offered files refuse all raw output and pasted text of Claude Code (tool-results, subagents, history.jsonl, paste-cache, file-history, backups of .claude.json and others), not only the transcripts (#763)
- Offered files: a few bytes in front of a text no longer switch the check off, the card says when the content was not checked (#761); the name on the card has no invisible characters and stands next to the real one, and a file is only opened in the browser when its bytes match its type (#762)
- Invisible characters in a Forgejo issue or an alert link no longer end up in the input box (#824)
- Code review: a refusal of the cleaner stops everything, also without a recognised file name (#695); source files that are left out are listed, and code about backups is reviewed (#697)
- Plan review can no longer change the kind of an item, or remove an open item or rename and move it, which lost its model, check or machines; a new item gets no check and no kind the plan does not have (#698)
- Copies of a pfSense configuration that Steward made as a rollback point go after 30 days (#917)
- Work plans: "Allow everything" given from an item counts for the items only; the main chat keeps its level (#740)
- Work plans: a rewrite with a new model or effort also reaches an item that waits for its second attempt (#736); "Effort:" alone keeps the chosen model (#737); an invalid or unread "Model:" line is said in the chat and in the answer of a plan change (#742); a title that starts with a version number stays whole (#903); a text that is too long is refused, not cut off (#904)
- Work plans: a check without overlap no longer lifts an open conflict proposal (#738)
- Work plans: an item that is being checked cannot be paused and a bundled item never inherits a pause (#739); a pause during an internal turn is kept (#908); resume before Claude started sends the task again (#909)
- Work plans: deleting the main chat stops the plan, deleting the sub-chat of a running item stops that item (#686); "stop at 2x" leaves an item alone that is being checked (#786); "Retry at end: yes" in a watched plan is a lint error (#787); a wrong "Level:" leaves no empty chat behind (#790); a turn error after a good RESULT line no longer runs the item again (#792); a later attempt has its number in the title (#898); naming an older ticket without text is a warning, not a failure (#910)
- Wait watchdog: no finding for a sleep that just started (#905) or for a file it may not see (#906); its investigation chat is never looser than the main chat (#907); a lock holder that does nothing is reported also on a busy host (#911)

## 2.01 (2026-12-27 16:33 UTC)

- Limit predictor: with many sub-chats at once the tokens per percent came out several times too low, and an older answer could lower the measured state (#687)
- Work plans count what running items are still expected to use before they start more (#681); a too large item no longer holds back smaller ones (#789); "one item at a time" holds over all plans and names no items that do not start (#788)
- Work plans start nothing new while an item waits for the restart of Steward that it planned (#682)
- The limit of a single model ("You've reached your Fable limit for this week") is recognised as a limit; "out of usage credits" is not waited for (#685)
- Scheduled tasks and messages for later wait for the reset when the usage limit is full (#689); a task that does not start also sends a notification, and a one-time task stays due (#690)
- A delivery waits up to 12 hours for a calm restart, and the status page shows when another version is installed than the one that runs (#718)
- A restart of the Claude process for another model, effort or MCP server no longer ends a background task silently: the chat says which one, the next message does not wait 15 s for it, and Auto keeps its model while a task runs (#670)
- A turn that Claude Code started itself is no longer cut off by a change of the MCP servers or the idle clock, and one that is cut off is not reported as done (#671); a database error in it no longer leaves the chat on busy (#672)
- No error line after Stop or the emergency brake when the interrupted turn of Claude Code answers late (#921)
- Stop and the emergency brake also work when only a sub-agent still asks for permission (#673); the brake also knows "stop it", "please stop", "no", "cancel", "abort", "hold on" and "annuleer" (#674); a braking message that is taken back no longer affects the next one (#772)
- A calm restart also waits for background tasks, and after a restart the chat says that its task has ended (#688)
- Work plans: a watched plan keeps waiting for a background task that runs longer than an hour (#683); item sub-chats have no ScheduleWakeup or CronCreate (#684); a stricter level or a withdrawn machine rule also reaches finished items (#741); pause waits for a running background task (#791)
- Unread marks stay after a restart (#678)
- A removed MCP server no longer blocks switching the other servers on and off (#679)
- `tool_hang_minutes = 0` switches the warning off, as documented (#721)
- Output with one very long line no longer freezes the page (#699)
- Memory notes, answers and reports with many blank lines no longer freeze the server (#691)
- The time limit for packing and sending a backup grows with its size (#693)
- A restarted chat no longer counts the cost of its earlier turns again; the usage page says from when the figures are right (#676)
- Work plan mode and changed working rules reach a chat that is already running (#677)
- Steward says when Claude Code answers with another model than the chosen one (#753)

## 2.00 (2026-12-27 16:20 UTC)

- Permission layer: the credentials of the service are never only reading (#747), journalctl -M asks (#759), requests changed by the CLI itself are no longer refused (#667), an odd line on the permission socket cannot stop the server (#666), the local model has no Steward tools (#668, #757), more invisible characters are written out (#754), the CLI smoke test tries the second lock (#758)
- Steward's own state and targets: paths are followed to the real file (#748), shell snapshot and submodule settings make a read ask (#749, #750), ~/.ssh/config decides the label of a host (#743), git pull, push and fetch get the label of the remote (#746), URL, code and command forms (#744, #745, #751, #912, #913, #916), permanent rules do not count for the role user (#755), bundled items name their rules (#756), planned messages are refused when a new rule would allow more (#800)
- Work plan main chat: Allow only when the whole action is shown (#703), hidden characters are written out (#704), a Later button (#732), phone layout (#896, #897), hold to confirm survives scrolling output (#717)
- Weekly pace brake only from 95% (limits.week_serial, #925), margin configurable (limits.week_ahead, #926); README says Steward is AI-written (#928); publication files

## 1.99 (2026-12-27 03:29 UTC)

- Licence is now AGPL-3.0-only; documentation for publication: the manual is the only source, the README and the other documents refer to it (#918)
- Link to the source code in the menu, set with source_url under [ui] in steward.toml or repository in package.json (#918)
- CI workflow (tests, lint, secret scan) and Dependabot settings for GitHub; steward-lever passes shellcheck without warnings (#918)
- `steward config check`, the installer and the status page no longer stop where /etc/sudoers.d is closed to other users, as on cloud images (#918)
- The status page reads the end date of the certificate from `fullchain.pem`; the extra file `cert.pem` is not needed any more (#918)
- steward-lever accepts the versions 2.00 to 2.09: their form in package.json is 2.0.0 to 2.9.0 (#918)
- The installer no longer copies the file of `--password-file` or `--key` into the program folder when it lies in the source folder; if you installed that way, remove `/opt/steward/app/password` (#918)
- `sudo steward-lever --rollback` works for an administrator (#918)
- Uninstalling also removes the previous program of steward-lever, and `--purge` its copies of the program and database in /var/backups/steward-lever (#918)
- `steward back-up` without a backup target reports the local backup and no error; a password for `steward user` over ssh is read completely (#918)

## 1.98 (2026-12-27 02:00 UTC)

- Built-in Help: the manual at /help for every signed-in user, with search, ? buttons that open the right section, and the PDF in docs/manual (#922)

## 1.97 (2026-12-27 00:28 UTC)

- Installer for a new machine: install.sh (install, upgrade with roll back, uninstall) and deploy/steward-cert for the certificate (#919)

## 1.96 (2026-12-26 23:43 UTC)

- Audit-195, critical and high findings (#658 #659 #660 #661 #662 #663 #664 #665)

## 1.95 (2026-12-26 15:36 UTC)

- Tests that run random shell texts kill the whole process group on a timeout (#654); the shipped steward.service limits processes and memory (#655)

## 1.94 (2026-12-26 15:03 UTC)

- Phone: Fork, Check, Report bug and Copy sit behind one ⋯ button under an answer

## 1.93 (2026-12-26 09:58 UTC)

- Audit-16 rest: chat view (#328 #423 #424 #425 #426 #427 #428 #579 #580 #581 #582 #583 #584 #585 #586 #587 #588 #589 #590); input, permissions and sidebar, Escape never answers a permission request (#429 #430 #431 #432 #434 #435 #436 #437 #439 #442 #591 #592 #593 #594 #595 #596 #597 #598 #599 #600 #601); admin pages (#332 #333 #440 #441 #443 #444 #445 #446 #447 #448 #449 #602 #603 #604 #605 #606 #607 #608); HTML, CSS, service worker and phone (#344 #451 #452 #453 #454 #457 #458 #473 #474 #475 #476 #477 #478 #480 #609 #610 #611 #612 #613 #614 #616 #638 #639 #640 #641 #642 #643 #644 #645 #646 #647)

## 1.92 (2026-12-26 07:58 UTC)

- Secrets and masking (#335 #340 #363 #415 #502 #560); root helpers, delivery and installation (#337 #338 #339 #455 #456 #459 #460 #461 #462 #615 #617 #618 #619 #620 #621 #622 #623 #624 #625 #626 #627); test gate, tests and documentation (#463 #464 #465 #466 #467 #468 #469 #470 #471 #472 #628 #629 #630 #631 #632 #633 #634 #635 #636 #637); backup, database and configuration (#407 #408 #409 #410 #411 #413 #414 #418 #554 #555 #556 #557 #558 #559 #561 #562 #564 #565 #566 #567); integrations (#416 #419 #421 #422 #568 #569 #570 #571 #572 #573 #574 #576 #577 #578)

## 1.91 (2026-12-26 06:44 UTC)

- Work plans: runner, lint, verdict and recovery (#325 #327 #383 #384 #385 #386 #387 #388 #389 #391 #392 #394 #528 #529 #531 #532 #533 #534 #535 #536 #537 #538 #540); changing, watching and the start popup (#342 #343 #347 #390 #393 #417 #433 #479 #482 #484 #485 #486 #487 #488 #489 #490 #491 #530 #649 #650 #651 #653); outcomes after a rerun (#304 #378 #395 #396 #397 #519 #520 #652); lib/workplan.js split (#303)

## 1.90 (2026-12-26 05:38 UTC)

- Turns: a turn that the CLI starts itself is a real turn, stopping and rewinding are safe, usage is complete (#320 #322 #324 #326 #366 #367 #368 #369 #370 #371 #372 #373 #376 #377 #381 #509 #510 #511 #512 #513 #514 #515 #516 #518); stability, limits and planned messages (#341 #364 #374 #398 #400 #401 #402 #403 #404 #405 #412 #506 #539 #541 #542 #543 #544 #545 #546 #547 #548 #549 #551 #553); chats, prompts and model choice (#375 #379 #380 #382 #517 #522 #523 #524 #525 #526 #527); machine list on the status page (#357)

## 1.89 (2026-12-26 04:37 UTC)

- Permission layer: own copy of levels and rules, machine list only from root, self-check of the whole app (#302 #357 #406); levels and rules reach the running items of a work plan (#308 #309 #315 #346 #348 #399 #438 #481 #483 #492 #493 #498); login, sessions and reach of API keys (#358 #359 #362 #365 #503 #504 #505 #507 #508 #521 #575); read-only check and target parser (#316 #318 #319 #321 #350 #351 #352 #353 #355 #360 #494 #495 #496 #497 #499 #501)

## 1.88 (2026-12-26 02:09 UTC)

- Read-only command check and target parser closed against bypasses and exponential parsing (steward #300 #301 #311 #312 #314 #317 #349 #354); more commands now ask for permission, e.g. ping/dig to internet names and ssh -o StrictHostKeyChecking=no
- Permission window, bell and push show the real command; answers go to the shown request only, buttons react after 500 ms, light-theme buttons visible (#313 #331 #334 #345 #420 #450)
- HTML in an answer can no longer take over the page (#323)
- No crash and no damaged text on failed backup transfers, large non-ASCII writes, root helper output and odd scheduled-task values; truncation is reported (#329 #330 #356 #361 #500 #550)

## 1.87 (2026-12-25 20:33 UTC)

- Work plan: a permission level changed in the main chat also applies to the sub-chats that are already running (looser and stricter; open questions are released on Everything free, plan mode leaves them alone) (steward #310)

## 1.86 (2026-12-25 18:47 UTC)

- Newest Claude models through one model catalog (lib/model-catalog.js): Opus 5.6, Fable 5.2, Sonnet 5.6, Haiku 5.5 replace Opus 5.5, Fable 5.1, Sonnet 5.5, Haiku 4.5; stored choices migrated, old answers keep their label (steward #306)
- Work plan items can force model and effort: item line 'Model: <family|id> [effort] [- reason]' and 'Effort:' for every level, also a per-item choice in the start popup; never lowered by the week schedule, lighter-after-two or escalation; invalid lines warn in the panel and popup and fall back to auto (steward #307)

## 1.85 (2026-12-25 17:31 UTC)

- Work plan watchdog for waits and pauses, plan editing, rerun and conflict checks (steward #221, #267, #268, #269)

## 1.84 (2026-12-25 16:51 UTC)

- Keyboard layout fix on phones and duplicate plan message (#270, #299); push-notification answer from the notification (#84); offer_file download card and attachment route (#225); work plan ticket-reference verifier and forgejo-issue only (#298)

## 1.83 (2026-12-25 14:45 UTC)

- Audit 1.71b items 4, 5, 6, 8: work plans take the item's own answer (pointStart) and refuse a second run of the same plan (item 4, already in 1.80); tick off by number and text, warning for a tool hanging in an unattended plan (limits.tool_hang_minutes), stopped only when really stopped, limit wait does not block a calm restart (item 5); stop during Auto, no turn processing while Steward stops, brake message waits only for the interrupted turn, CLI process hold, startTurn error ends busy (item 6); tests and release cleanup, test-ssh-identity skips only without the sshd binary (item 8); integration test stop/restart

## 1.82 (2026-12-25 14:23 UTC)

- Audit 1.71b item 7: daily scheduled tasks via lastDue (daylight saving), local backups keep the newest backup.keep, migration copy via tmp+rename, live stream closes non-reading clients

## 1.81 (2026-12-25 14:17 UTC)

- Rollback copy (files fallback): explicitly named paths are never excluded (one tar call with a NUL list), .db files in folders are skipped and reported, OK only when tar exits 0 and the archive lists every requested path

## 1.80 (2026-12-25 14:14 UTC)

- lib/exec.js stops the whole process group on timeout (detached), waits 300 ms for close after exit, cleanup() on shutdown (audit 1.71b item 2)

## 1.79 (2026-12-25 03:34 UTC)

- Typecheck clean: tsc reports 0 errors on all sources, guarded by bin/test-types.mjs; element-id guard also sees $field lookups (#251)

## 1.78 (2026-12-25 03:01 UTC)

- Lever helper newer-version check, usage-day backup hash (#243 #244 #250)

## 1.77 (2026-12-25 03:00 UTC)

- Interface: Escape never denies a permission, functional fixes (#259 #258 #257 #260 #263 #264 #265), button/layout fixes (#252 #253 #255 #256 #217 #219 #234 #261 #262 #266), Show more button (#218, #227, #254)

## 1.76 (2026-12-25 02:56 UTC)

- Work plans: unattended errors and access popup (#226, #242), go questions of sub-chats answered from the main chat with badge and list (#12), codecheck target fix (#237)

## 1.75 (2026-12-25 02:55 UTC)

- Security and core fixes: #238 #239 #240 #241 #245 #246

## 1.74 (2026-12-25 00:47 UTC)

- audit 1.71: systemctl -H/-M targets, memory symlink and size checks, JSON line limits and tool-binding allowlist, workplan sub-report on results, ssh bundled flags, api-key rate windows

## 1.73 (2026-12-25 00:15 UTC)

- Unattended work plans no longer refuse the browser test: root-owned scripts may declare their target with a '# steward-target:' line, filled from paths.target_vars (#235); run-on/brief/host-health ct:<id> and vm:<id> are labelled Proxmox-host + the guest instead of local (#236)

## 1.72 (2026-12-24 16:12 UTC)

- #222: failed items restarted once at the end of a run (Retry at end: yes); ignored WERKPLAN-START gets a notice with start button

## 1.71 (2026-12-24 12:01 UTC)

- #76: permission requests are bound to a tool call streamed in the chat's own CLI stream (fail closed, security event)

## 1.70 (2026-12-24 11:08 UTC)

- Bugfixes rel-1..rel-4: roles+hardening (#201 #202 #203 #211 #207 #212 #213), chat UI (#193 #196 #197 #209 #194 #206 #195 #210 #198 #199), Gemini/scans/English names (#200 #214 #215 #204 #205 #208 #59), test harness (#183 #189)

## 1.69 (2026-12-23 22:15 UTC)

- Chat: text between two runs of work stays visible; the block before it folds once, the next work starts a new block (no more blocks that fold and open again, no text that disappears into a block)
- Chat: a finished answer takes the place of its streaming text, so it never lands below a newer block
- Chat: following the bottom no longer stops when you scroll inside a block window, and follows growth that is not a DOM change (highlighting, images, off-screen messages getting their height)

## 1.68 (2026-12-23 22:07 UTC)

- Chat: a button at the right of the work block header shows the whole block at its full length (or back to the ~15 line window); on a shut block it opens it

## 1.67 (2026-12-23 22:00 UTC)

- Chat: an open work block is a fixed window of about 15 lines; its text scrolls inside and follows the newest line while the turn runs (unless you scrolled up), so the page no longer jumps

## 1.66 (2026-12-23 21:50 UTC)

- Mobile sidebar: the chat row actions (pin, rename, archive, delete) sit behind one ⋯ button that folds out up and to the left (down when there is no room above); closes after an action, a tap outside or scrolling. Desktop unchanged.

## 1.65 (2026-12-23 21:37 UTC)

- Sidebar marks (#182): a main chat shows what its sub-chats and work plan do, also when collapsed: blue spinning ring = working, pulsing yellow ⚠ = error, pulsing ❓ = question / 🔐 = permission, ⏸ = paused, green ✓ = work plan completely done, ⚠ = done with failed items, red ✕ = stopped/failed; the chat's own dot tells a question (?) from a permission (!), errors are a pulsing ⚠; queue count per chat; no animation with reduced motion

## 1.64 (2026-12-23 21:23 UTC)

- Menus ⋯ and ☰: roomier items (line-height 1.4, padding 10px 14px, overflow visible) so colour emoji such as 🤝 are no longer clipped

## 1.63 (2026-12-23 20:25 UTC)

- Send again: an own message that got no answer (restart, outage, error) gets a ↻ Send again button under it; resends text and attachments (#179)

## 1.62 (2026-12-23 20:23 UTC)

- Chat follows the bottom: sending glides down animated, then the view follows the output until you scroll up; back at the bottom it follows again (#178)

## 1.61 (2026-12-23 20:20 UTC)

- Mobile composer: large-editor button uses a centred SVG icon, same size as the gear

## 1.60 (2026-12-23 20:16 UTC)

- Status block: the ⟳ limits button sits on the meter row to the right of the bars (row no longer wraps; bars shrink)

## 1.59 (2026-12-23 20:12 UTC)

- Mobile composer: send-later clock hidden while the composer is collapsed (bar no longer too tall)

## 1.58 (2026-12-23 20:11 UTC)

- Status block: the 'limits as of' line is now a ⟳ time button at the end of the meter row; a tap fetches the limits right away (POST /api/usage/refresh, at most once per 20 s)

## 1.57 (2026-12-23 20:06 UTC)

- Mobile composer: large-editor button same size as the others with a bigger glyph; send-later clock styled as a round composer button

## 1.56 (2026-12-23 19:54 UTC)

- Features backlog: trust/config checks, reliable sending, composer, chat display, notifications, turn control, work plans (#11 #12 #114 #115), Forgejo issues and second opinion, usage/profiles/terminal/browser tool, Claude config in the web interface, checkpoints and diffs, scheduled tasks and external triggers, CLI version and vulnerability scan; docs #130 #131 (plan steward-features-backlog)

## 1.55 (2026-12-23 17:25 UTC)

- UI #134–#159 (same code as staging 1.57)

## 1.54 (2026-12-23 06:16 UTC)

- Gemini code review (admin): page /code-review, a diff or folder reviewed by Gemini after a local secret scan, triage by Claude without tools, bug tickets in Forgejo (label gemini-review, duplicates as comments); off without [code_review] command

## 1.53 (2026-12-23 04:39 UTC)

- Gemini Review button under a work plan: a series of at most 5 rounds (Gemini review, then Claude adjusts the plan without tools), checks on every change, cumulative diff and restore; off unless gemini_review.command is set

## 1.52 (2026-12-23 01:19 UTC)

- stderr drain in once() (#14); test-head-overflow id filter (#133)

## 1.51 (2026-12-23 00:25 UTC)

- Emergency brake stops the turn without forcing permission windows; presence counts only for admins; scheduled task list admin-only (#48, #49, #55)
- Name tables, limit/busy texts match real values (#50, #61, #65); reasonText (#51); role-user UX (#52, #53, #54, #63, #64); bell via tv() (#60)
- Server: sockets first, one guarded stop, no HTML under /static/, terminal CSP without query (#70, #71, #72, #73, #74)
- Leftovers checks cover .mjs server files; English texts and protocol values for new writes, nothing stored converted (#56, #57, #58, #59, #62, #66, #67, #68, #69, #75)
- Main chat always knows its work plan: status block, workplan_status tool, static rule (#47, #12 part A)

## 1.50 (2026-12-22 22:50 UTC)

- Target labels: one English vocabulary in lib/target/label-words.js, shared with the browser (/static/shared/label-words.js); push notifications and the permission dialog reduce every label to a name or "unknown" (#33, #35)
- Chat list sort values updated/created/name, old stored choice converted once (#36); Report bug / Request feature before Log out on every page (#37)
- CLI logs users/recover like the web API; EVENT_KINDS list with a test over every event() call (#38)
- English page titles (translatable) and #action-split (#42); slash commands /aside (/btw), /archive, /shortcuts, /fork, /sessions with the old names as hidden aliases (#43)
- English push titles, export headers and private-key marker (#44); remaining Dutch backend, event, report and work plan texts in English (#45)
- Renames: truth → where, ask state text, off → out, `*Rule` → `*Line` for text lines, rules-diff.js → lines-diff.js (#46)

## 1.49 (2026-12-22 22:04 UTC)

- Review round 1 fixes (#17-#28): search and events restricted per role, UI value names matched to the renamed protocol, export filter on stored details, limit resume, English start words, leftover renames, leftovers check extended

## 1.48 (2026-12-22 10:21 UTC)

- Fix: the chat page stopped while loading (no button worked) because chat-model.js looked up 'model-info' while the page element is called 'modelinfo'
- New guard bin/test-element-ids.mjs: every element id a browser script looks up must exist

## 1.47 (2026-12-22 06:35 UTC)

- Site-specific values moved from the code to /etc/steward: paths.secret_patterns (site secret names), ui.locale (default: host locale; ui.time_zone now defaults to the host zone), web.accept_language (from the locale), change_log.commands, [mcp_server.*] description, [target.*] read_only_commands; renamed paths.helpers.terugval/wlog → paths.helpers.fallback/change_log (env STEWARD_FALLBACK_HELPER / STEWARD_CHANGE_LOG_HELPER, was STEWARD_WLOG); memory.command default /usr/local/bin/memory --json. A site that relied on the old defaults must set them (see deploy/config/steward.example.toml)
- Root helpers shipped: deploy/helpers/steward-fallback (file <label> <path>..., prints OK <copy>) and steward-change-log; Steward calls the fallback helper with 'file' and takes the copy names from its output; a missing helper turns its feature off
- Fix: 'Allow + rollback point first' on this machine failed with 'unknown kind' since the English rename
- Node from PATH or STEWARD_NODE in /etc/steward/env (unit, steward CLI, steward-lever, steward-start-watcher); app folder derived from the code location; pfSense console units moved to deploy/examples/serial-console/
- Prompts, UI texts and the local model's working rules without site names (CT numbers, product examples); the site part of the local rules lives in instructions.d/local-*.md
- Shared helpers in lib/util.js (parseOr, readJsonOr, writeAtomic, onJsonLines, serveMcpStdio, addColumn/hasColumn, escapeRe) and UTC stamps in lib/time.js
- Performance: static pages, manifest, service worker and browser libraries served from memory with ETag/304; pending list in one query; /proc scanned once per session list; the secret walk for the local model capped at 20 000 entries / 50 ms; sidebar loads active chats plus archive pages (Show more); chats open with the newest 300 messages (Load older messages); indexes on conversations(archived, updated) and (parent)
- Hygiene: no dates, chat quotes, item numbers or version stamps in comments (also CSS, shell, units); site-data guard extended with guest numbers, site file names/helpers, the site node path and locale

## 1.46 (22/12/2026, 06:55)

- Test for the English plan keywords (After/Load/Kind/Unattended)

## 1.45 (22/12/2026, 06:54)

- Stored session network 'lokaal' is converted to 'local' as well

## 1.44 (22/12/2026, 06:45)

- English-only protocol values: permission levels ask/read/all, machine rules free/read/ask, rule kinds fixed/all/run/run-all/fallback, turn busy/waiting, message roles user/assistant/system/action/result/error/thinking, event kinds, work plan states and outcomes, SSE and postMessage names, header X-Steward-Window, localStorage keys, backup file names, cost-advice and auto-model words
- Migration lib/migrations.js converts the stored values (conversations, messages, events, settings, plannings, work plan runs) once on start; the first conversion keeps a copy steward.db.before-english-names in the data folder (put it back together with the previous tree to roll back); safe to run again
- Old names still accepted for one version: request bodies of open browser tabs (level, rule, rules, workplanAccess), header x-claude-venster and the sessionStorage window key, plan files (Na/Last/Soort/Onbewaakt/Totaal, klein/middel/groot, bundel, (lezen), geen, Werkplan:, WERKPLAN:, RESULTAAT/MISLUKT), old view preference, folders werkplannen/bijlagen/speeltuin/terugzetten/lokaal-* when they exist, the measurements file with Dutch outcome words
- Browser no longer matches server text: the bell label comes from kind/planReady, the status line shows the translated activity it was sent
- Not changed (external contracts): machine label text (MCP-server, niet in lijst, +N andere), action names sent to the memory helper, shell output words GEEN/FOUT/KLAAR of the helper scripts, header of metingen.csv, CLI aliases herstart/herstel

## 1.43 (22/12/2026, 06:24)

- npm test: bin/run-tests.mjs runs every bin/test-*.mjs in its own process with a throwaway data folder and sockets (parallel, timeout, exit 77 = skipped, --fast without browser tests, STEWARD_REQUIRE_BROWSER=1 makes a skip fail); scripts test, test:fast, lint, check; license MIT and engines in package.json
- New tests for the security-critical modules: test-approvals (permission matrix over the real socket), test-terminal (websocket locks), test-exec, test-privileged, test-sessions, test-local-paths, test-network, test-users, test-run-tests; coverage guard test-coverage-map with bin/coverage-allowlist.json (may only shrink)
- test-file-view runs on a throwaway home and roots, independent of the host
- File viewer: the configured data folder (paths.data_dir) is the secret folder instead of a fixed /var/lib/steward
- Origin check: IPv4 octets are parsed strictly (no ' 192', '0xc0' or '1e2')
- README (purpose, installation with deploy/install-config.sh, configuration, security model), LICENSE (MIT), CONTRIBUTING

## 1.42 (22/12/2026, 06:02)

- Report bug / Request feature: dialog test, fixes found on staging

## 1.41 (22/12/2026, 05:53)

- Report bug / Request feature buttons that create Forgejo issues

## 1.40 (22/12/2026, 05:37)

- Hardening: a user sees only their own chats and the sub-chats below them on every chat route, the chat and pending lists and the live stream (another user's chat answers 404); read-only detection only for bare names or programs in system folders; the local model asks once per chat for web_fetch, playground and memory writes, and web_fetch is off when the web service is off; backup archives carry no password hashes, sessions, push subscriptions or secret settings (VAPID key); the window key never travels in a URL (one-time tickets for the stream and terminal, files fetched with the header); push only to known push services; quoted run user in the local-model script; dompurify 3.5.2 and patched glob/minimatch/semver; sandboxed steward.service (ProtectHome, PrivateDevices, RestrictAddressFamilies, SystemCallFilter)

## 1.39 (22/12/2026, 05:05)

- Bug fixes: one tool register for the local model (prompt, MCP, permission), backup time/keep and restore text, unique fallback names, https + deadline in fetchIntern, memory key/host, atomic plan write, socket servers refuse a live socket (self-check, stop closes), side question/handoff show why they are empty

## 1.38 (22/12/2026, 04:54)

- Role checks decide on the registered route pattern, not the raw URL (percent-encoded paths no longer get around them); every admin handler checks the role itself; standing permission rules, switches of admin-owned or Everything-free chats and the restore route need the admin role.
- Restore: only inside the configured folders, action must belong to the chat or a subchat, no symlink following, write through a temp file + rename.
- Leftovers of the renames fixed: scheduled-task timezone, memory/work plan Ctrl+S, CSS selectors, watch switch, report-this brake, expired-session redirect on all pages, history filter, aria labels, usage label, cut-off comment; new tests `bin/test-roles.mjs` and `bin/test-leftovers.mjs`.

## 1.37 (22/12/2026, 04:48)

- Unattended work plans (Onbewaakt: ja): supervisor in the runner — no when-full/permission waits, usage-limit outcome with resume after the reset, one follow-up for a missing RESULTAAT, only dependents skipped after a failed item, quiet subchat stop+resume, phone notifications, no access popup

## 1.36 (22/12/2026, 03:35)

- Security fixes from static analysis (semgrep plus a timing sweep of every regex); no behaviour change except the lines marked below
- Target check of tool calls: network code, inline code, env -S and URLs in nested commands found by linear scans (a crafted command blocked Steward for up to 30 s)
- Web fetch: HTML to text in linear time (a 2 MB page of '<' took hours of CPU)
- Work plans: Machines and Na lines, result lines, plan start marks and context paragraphs without quadratic regexes
- Session import, auto mode, change log, fallback paths: same results without quadratic regexes
- Changed: lines of the local model's log are cut at 500 characters before secrets are masked
- Changed: MCP server, search filter and vendor file names from the URL are own keys only ('constructor' is unknown instead of a 500 or a stored entry)
- Changed: notify.ha.allow_insecure; an http:// Home Assistant URL with a token gives a warning in steward config check

## 1.35 (22/12/2026, 02:50)

- Session limit 95% with a per-plan factor (damped from 2 finished items): a work plan item only starts if utilisation + expected use fits
- Weekly limit: no new item from 96% of the 7-day window; ahead of the week's schedule by 10 points: Sonnet only and one item at a time
- The waiting message shows session and week now, expected use after the item and the reset that decides

## 1.33 (22/12/2026, 02:39)

- Code quality pass: shared helpers (public/js/util.js, lib/exec.js), one route wrapper and error pattern, legacy shims removed, history comments gone, language dictionary split
- No behaviour change

## 1.32 (22/12/2026, 01:33)

- agent.js and chat.js split into modules and cleaned up
- No behaviour change

## 1.31 (22/12/2026, 01:20)

- Translation leftovers renamed
- Config moved to /etc/steward (steward.toml, targets.toml, conf.d) with schema validation, steward config check|show and systemd credentials
- No behaviour change

## 1.30 (21/12/2026, 23:13)

- Tokens-per-percent only uses measurements after the last plan change (automatic jump detection or STEWARD_LIMIT_SINCE)

## 1.29 (21/12/2026, 21:16)

- Mobile: opening the ⋯ menu moves all header buttons into it (full text readable); closing restores the bar

## 1.28 (21/12/2026, 20:38)

- Chat header: buttons that do not fit move one by one into the ⋯ menu (section Bar) and come back when there is room (desktop, mobile, split panels); animated open/close; badge on ⋯; header tasks button no longer truncated
- Test bin/test-head-overflow.mjs (browser, optional playwright)

## 1.27 (21/12/2026, 20:18)

- The workstation: Steward logs in as its own restricted user steward (no free sudo); STEWARD_LOCAL_USER override

## 1.26 (21/12/2026, 20:07)

- SSH key per target: separate key with from= restriction for Proxmox, pfSense, Home Assistant, Pi-hole and the workstation (IdentitiesOnly)
- The workstation backup via restricted command= key and fixed sudo helpers

## 1.25 (21/12/2026, 14:59)

- Auth: WebAuthn challenges are single-use (cleared right after reading in sign-in/check and enroll/check, also on failure); the failed-login map is pruned (expired entries, bounded, unref'd timer); test bin/test-auth.mjs
- SSH arguments in lib/backup.js and lib/fallback.js are shell-quoted via one helper (shq), regex/PATH_OK stays as second lock; test bin/test-shq.mjs
- /api/file: allowlist on realpath (as lib/local-paths.js) instead of a blacklist only; SECRET blacklist stays as second lock; test bin/test-file-view.mjs
- Message route: body limit derived from a total attachment cap (60 MB, STEWARD_MAX_MESSAGE_MB) instead of flat 220 MB; clear error message on 413; client checks the total too

## 1.24 (21/12/2026, 03:14)

- Plan lint: starting a work plan is blocked (and the panel shows the errors) unless every open item has Na:, Last: with estimate and Machines:, and Na: names existing items without cycles; summary marks items blocked by a failed Na item; canary rule in plan instructions

## 1.23 (20/12/2026, 23:20)

- deploy/steward-lever: delivery helper for Steward as OS user steward (sudo without wildcards, checks on a root-only copy, backups, atomic swap, calm restart; --rollback for root)
- pfSense console as steward: deploy/pfsense-console.service + pfsense-console-start (port group dialout, tmux session pfsense-console in TMUX_TMPDIR=/var/lib/steward), migrate/undo add and remove dialout
- steward-start-watcher runs the waiter as the Steward user (no app code as root any more); system prompt and work plan restart rule point to the helper when not root

## 1.22 (20/12/2026, 22:01)

- deploy/migrate-to-user.sh + undo-migrate-to-user.sh (+ migrate-paths.mjs): move Steward from root to OS user steward and back (idempotent, --dry-run default): data to /home/steward with symlinks from /root, Claude project key, DB paths, ssh key copy, cert group, sudoers/units, timers as steward
- deploy/: claude-tmux-start (home of the running user), steward-cli (root runs the CLI as steward), steward-fix-owner; steward.service bounding set also CHOWN/FOWNER/DAC_OVERRIDE for sudo terugval
- System prompt names the OS user (as root / as OS user steward with sudo rules) instead of always 'as root'

## 1.21 (20/12/2026, 20:04)

- Roles enforced on the server: role user may chat and run work plans, but has no Everything free, no free machine rules, no settings/users/MCP/planning/memory edits/terminal/backup/local model (lib/roles.js, global hook, terminal websocket)
- Audit: permission decisions, chat messages, rollback points and restore carry the web user (events, message details, WIJZIGINGSLOG text); chats get owner_user_id (subchats inherit by trigger; everybody still sees everything)
- Users page (admin only): list, create, disable/enable, role, new password; /api/users

## 1.20 (20/12/2026, 19:54)

- Web users separate from the OS account: users get role (admin|user) and disabled; idempotent migration (lib/users.js, bin/migrate-users.mjs, also at start) turns the old account 'root' into the first admin with the same password hash and passkeys. Login refuses disabled users; without users the login page explains 'steward user add <name> --admin' (no default password). Passkey enrolment window per user. CLI: steward user list|add [--admin]|passwd|disable|enable|role|passkey-enroll <name>; recover password [name] makes/sets an enabled admin; recover passkeys-clear [name].

## 1.19 (20/12/2026, 16:56)

- Root actions via lib/privileged.js (runPrivileged: direct under root, sudo -n otherwise): systemd-run, systemctl reset-failed, journalctl, terugval, wlog; non-root watcher via helper steward-start-watcher. deploy/: sudoers.steward, steward.service, claude-ttyd.service, claude-tmux.service, steward-start-watcher (examples for OS user steward).

## 1.18 (20/12/2026, 16:24)

- Paths configurable: new lib/paths.js is the single source for home, Claude dir/json/binary, memory, projects, work plans, reports, backups, handoffs (env STEWARD_HOME, STEWARD_WORKDIR, STEWARD_CLAUDE_DIR, STEWARD_CLAUDE_JSON, STEWARD_REPORTS, STEWARD_BACKUPS, STEWARD_ANALYSIS, STEWARD_HA_TOKEN_FILE …); no /root left in the code; project key and memory path in the system prompt derived from the working folder; defaults under root unchanged

## 1.17 (20/12/2026, 15:44)

- Local model (Qwen) moved from inline menu block to its own centred overlay; menu shows one item with status dot

## 1.16 (20/12/2026, 15:40)

- Back closes the ⋯ menu; keyboard folds away after sending on touch screens

## 1.15 (20/12/2026, 15:37)

- Back button never leaves the chat (no passkey again); tap outside the sidebar closes it

## 1.14 (20/12/2026, 15:33)

- closing of menus, popups, panels, options panel and sidebar animated at half the time (280 ms), pure CSS via allow-discrete

## 1.13 (20/12/2026, 15:30)

- one motion app-wide (560 ms, same easing): sidebar, menus, popups, side panels, options panel, attachment strip, switches; --motion/--ease in style.css, composer.js reads --motion

## 1.12 (20/12/2026, 15:24)

- mobile input animation twice as slow (560 ms)

## 1.11 (20/12/2026, 15:22)

- mobile input: compact as soon as the keyboard is collapsed (focus dropped), switch animated (FLIP) like the desktop app

## 1.10 (20/12/2026, 15:19)

- mobile input compact on one row (text between the buttons) while not typing and empty, like the Claude app

## 1.09 (20/12/2026, 15:15)

- mobile input like the Claude app: rounded card, text on top, round buttons below; page height follows the visible viewport so the keyboard no longer covers the input; attachments as one horizontal strip so the input stays visible after attaching

## 1.08 (20/12/2026, 15:06)

- bell: width auto and margin 0, no full-width bar on mobile

## 1.07 (20/12/2026, 15:01)

- CLI options in English: restart --calm/--except/--force/--show (old Dutch names still accepted)

## 1.06 (20/12/2026, 15:01)

- Bell: one list of everything waiting for you (When-full question, permission) with plan and item number, pushed over SSE; global bell on every page, bell per chat, actions work on the right sub-chat; popup shows plan and item

## 1.05 (20/12/2026, 14:57)

- MCP auto-on also in handoff chats (condition plan_point instead of parent)

## 1.04 (19/12/2026, 14:38)

- Hard session limit: no new work plan item at >=85% measured session utilisation (wait until the reset); at >=60% at most one item at a time

## 1.03 (18/12/2026, 20:47)

- Permission dialog and push notification show machine names only (Steward, pfSense, host/IP, $VAR or unknown), no more explanatory texts; target analysis: $( … ) stays one word (a JS file is no longer read as a shell script), child_process counts as network only when the started programs are not visibly local, "$*"/"$@" in own scripts = the arguments of the call

## 1.02 (18/12/2026, 15:59)

- Item 1: local git in the app (commit "1.01 basis") and /usr/local/bin/wacht-tot <max-sec> <command> added.
- Item 2: work plan chat and handoff chat start on auto (handoff also with MCP off); subchats get model/effort from the load line + risk signal (auto.puntKeuze, never inherited) with a line model=… effort=… waarom=… in the chat; no column in metingen.csv (test: /root/steward/proef-102-model.mjs).
- Item 3: a ✗ item restarts once in a fresh subchat on the next step (haiku→sonnet/medium→opus/medium; not after Opus/Fable, stop or end), with the bounded result and report <n>.poging1.md, line '↻ retry on <model>: <reason>' in the work plan chat (test: /root/steward/proef-102-escalatie.mjs; only lib/auto.js committed, hunks in agent.js/werkplan.js/taal.js not yet: interleaved with items 4/5).
- Item 4: subchat prompt = byte-identical header per plan (intro+Context+rules, as its own text block with cache_control ttl 1h) + '## Taak' with item/report path; final answer ≤12 lines/1 KB, full report in /root/werkplannen/verslagen/<plan>/<item>.md (Steward writes/shortens it itself if too long). Measurement CLI haiku, 2 fresh sessions in a row: without breakpoint B read 12.319/creation 13.194 (header not shared, not even as 2 blocks), with header breakpoint B read 17.124 (+4.8k)/creation 8.391; several turns + --resume without 400; 5m ttl gives 400. Live measurement with real subchats only after the restart in item 9.
- Item 5: context peak and number of compactions per item in the DB (gesprekken.context_piek, resultaten) and metingen.csv (columns piek,compacts), shown in the work plan panel with the marker 'load estimate too low' above 200k, plus a quiet UI hint 'fresh chat pays off' from 80k; the model sees nothing, auto-compact unchanged.
- Item 6: new item line "Soort: code" (default beheer) lets a subchat start without memory index/work rules, without WebSearch/WebFetch and with all MCP servers off (the planner sets it for pure code items, not bundled with admin items); measured (Haiku, 1st turn, input+cache_creation+cache_read): admin with all MCP 30.213 → code 18.995 tokens (−11.218), versus admin with MCP already off 25.425 (−6.430). The commit contains 2 mixed lines of item 3 (choice).
- Item 7: note on headless syntax (ghidra, jadx, r2, apktool, gdb, valgrind, cargo, briefcase) + gate zero in verslagen/steward-harness-1.02/headless-syntax.md
- Item 8: memory size measured (permanently loaded ≈3.8k tokens; 9 notes >8 KB, the workstation 20.8 KB and steward 17.5 KB the largest), report with proposals created.

## 1.01 (18/12/2026, 09:15)

- Work plan: an item waits for the reset of the 5-hour session if it no longer fits (limiet.wachtOpSessie)

## 1.00 (18/12/2026, 09:02)

- Hotfix: local variable tt in beurtDraaien() shadowed the translation function tt (0.99) → 'tt is not a function', automatic model switch and permission requests broke off; renamed to cliOpt

## 0.99 (18/12/2026, 08:42)

- 3: auto chooses Sonnet 5.5 low instead of Haiku 4.5 for light work (current step on model+effort, an effort switch counts as a switch), explanation text NL/EN updated; work plan estimates changed to small 0.3–0.8M / medium 0.7–2M / large 2–5M (measured median actual/estimate: small 0.55, medium 0.45, large 0.69, all 163 items 0.50).
- 4: every answer gets a label with model · effort (new columns berichten.model/effort, additive; Opus neutral, Sonnet muted yellow, Haiku pastel red) and when auto chooses lighter than for the previous answer it shows the clickable line "Lighter model: … — click to pin …" (not in work plan subchats/Qwen); test /root/steward/proef-099-model.mjs 20/20 OK
- 1: Emergency brake: an interruption during a turn (fixed regex: stop/ho/kap/wacht/nee/niet doen/"wat doe je"/swear word) stops that turn immediately, starts the message as a new turn with a hidden preamble and system line "⛔ Emergency brake: stopped, waiting for go", and until the next message makes every non-reading action ask for permission (also with Everything free); in a work plan subchat only that subchat stops.
- item 2: `steward herstart --rustig [--behalve id] [--max 30m] [--forceer]` waits (separate systemd unit) until no chat or work plan item is busy any more (turn status now in gesprekken.beurt) and only then schedules the restart; after a restart running work plan items are resumed in their own subchat (max 2x) and interrupted ordinary chats get a line with "▶ Continue"; delivery text in WERKPLAN_REGELS and the item assignment refer to the quiet restart.
- 8: Automatic archiving (lib/archief.js): work plan subchats of finished runs after 1 day, main chats without 📌 after 14 days, forks along with their main chat, never pinned/busy/open permission/running run; at start and every 6 hours, configurable in Settings; dry run on a DB copy: 388 of 535 (186 sub, 202 chat).
- 9: Notification "This chat is large (X M). New chat with handoff?" with handoff button and × (choice in schakelaars.grootGesloten) above 10 M tokens or after the 3rd compact (counter schakelaars.compacts), once per chat.
- 10: New chats default to level "read" (saved setting converted once); session on LAN/WireGuard after password+passkey 7 days sliding (cause of 245 logins: fixed 8 h LAN / 1 h WG without extension; cookie now at least 30 days, DB decides expiry); Fastify "Reply was already sent" fixed in 8 routes (vereist() && ... returned null after 401); RESTPUNT timestamps ticked off.
- 5: target machine never bare "unknown" any more: machines.json (docgen writes it with maak_machines.py from Proxmox guests + fixed DHCP of pfSense, falling back to the fixed list) adds multiple guests, laptops and phones among others (also valid in work plan Machines/rules); uncertain targets get a label (internet: host, IP/rDNS name (not in list), ssh to $HOST, local → network via python3), stay orange and cannot be made a rule via isOnzeker() (agent.js, chat.js via aanvraag.onzeker), labels translated NL/EN; measurement: 0× bare unknown, uncertain 11% → 7%.
- 7: server text (permission description, status bar, action and ~40 system lines) goes as key+values (lib/tekst.js) to the browser and is translated with tv(); the 'Run' prompt follows the language of the last own message; duplicate 'waiting for approval' removed; proef-taal.py also checks server text.
- 11: Work plan panel (☰ → 📋 Work plans, /werkplannen): list with status and progress from werkplan_runs, formatted plan with status dot and subchat link per item, editing with previous version in /root/werkplannen/.versies/, line diff, ▶ start via the existing flow with 🔐 popup (new: lib/werkplannen.js, public/werkplannen.html, js/werkplannen.js, js/regeldiff.js; openNieuw works without source chat).
- 12: Feature B "🐞 Report this" (menu ⋯, permission dialog, on error messages): POST /api/meld collects the masked state (version, chat, status, queue, level/rules, MCP, model/auto_reden, 30 SSE events, open permission, 20 journal error lines, browser; max 48 kB) and prepares it as a .txt attachment with "Report this: " in a new chat, without sending automatically (lib/meld.js, test /root/steward/proef-meld.mjs).
- 6: Agent calls (fork, general-purpose, Explore …) and subagents get their own read-only subchat 🔀 under the main chat, filled from the subagent JSONL (fs.watch + poll), with status/tokens/actions from the task events, 'from fork' in the permission dialog, only 'started/done' in the main chat, 'interrupted' after a restart and deleted along with the main chat (lib/fork.js).
- 15: Feature D — /nieuw?melding=<base64url-JSON> (validated, max 2800 characters) opens a chat "Alert: host service" (read, auto) after login with a filled-in input field, never sent automatically; Checkmk ha_telefoon passes the link along, HA claude_checkmk.yaml shows button "🔍 Investigate in Steward" (phone) and link (Telegram).
- 14: Permission dialog gets "↩ Allow + rollback first" for write actions: Steward first makes a snapshot steward-YYYYMMDD-HHMM (Proxmox guest, only if the storage supports it and is <85% full, max 3 per guest), a copy of config.xml (pfSense), a tar of the affected config files (HA/Pi-hole) or `terugval bestand` (local), reports "↩ Rollback point: …" in the chat + wlog with restore command, and refuses the action if the rollback point fails (new: lib/terugval.js, bin/terugval-snapshot.sh, bin/snapshots-opruimen.sh; timer steward-snapshots-opruimen daily 05:15: older than 7 days removed).
- 16: schedule 'Weekly health report' (Sun 09:00, read, Sonnet 5.5 medium) created in the DB, template choice in Settings → Scheduled tasks (NL/EN), notification of a scheduled task also via HA script claude_melding (phone + Telegram, meldHA in meldingen.js); sample report compiled and sent by hand, the schedule itself only runs after the restart of item 19.
- 13: Feature H "What changed": button 🕘 n changes in the header and ⋯ menu item open a side panel with all write actions (machine, time, diff) of the chat and its fork/work plan subchats, ↩ Restore for local Edit/Write/MultiEdit (confirmation, current content first to DATA/terugzetten, system line + wlog) and the finish/wlog lines with ↶ Undo that puts "Undo: …" in the input field (lib/wijzigingen.js, 3 routes; test /root/steward/proef-099-wijzigingen.mjs 33/33).
- 17: limit predictor (5-hour limit % · reset · at this pace used up at; source /api/oauth/usage, fallback stream events and own counters), limit check in the 🔐 popup and optional stop at 2× the estimate (default off)

## 0.98 (16/12/2026, 03:26)

- Local model: model picker Qwen4 35B-A3B / Qwen3-Coder-Next 80B-A3B — registry LOKALE_MODELLEN in lib/lokaal.js (script/log/VRAM/vision/startMaxMs, whitelist), setting lokaal_model, POST /api/lokaal/start {model}, switching (stop → start), status with chosen/active/models
- Chat: model lokaal-qwen4 is now called 'Local model (test)', --model = alias of the running model, new session on a different local model, no images to a model without vision
- 🦙 panel: dropdown + Start/Stop/⇄ Switch, status page shows the active model; English texts

## 0.97 (16/12/2026, 02:47)

- Qwen4 local: When-full threshold and context card per model (80% of n_ctx of llama-server instead of 120k)
- 🦙 panel and status page: model/quant/ctx/uptime, busy/idle + tok/s, GPU/VRAM/temp, CPU load/RAM of the workstation, sleep inhibitor

## 0.96 (14/12/2026, 00:42)

- Qwen4 local: own memory via four tools (zoek_geheugen, onthoud, vergeet, koppel) in lib/web-mcp.mjs; own ssh helper with fixed command /usr/local/bin/geheugen --json and JSON over stdin (ConnectTimeout 5 s, time-out 20 s, exit 2 = plain answer); without dialog in beslis() with system line + lokaal-web.log; system prompt, lokaal-werkregels.md and Qwen menu line extended

## 0.95 (13/12/2026, 04:13)

- Qwen4 local: tool speeltuin = bash as qwen (sudo) via own key (/var/lib/steward/speeltuin), without dialog but logged (chat + lokaal-web.log); prompt updated

## 0.94 (13/12/2026, 04:08)

- Status says 'Qwen is thinking' for Qwen4-local chats (was always 'Claude is thinking'); activity text translated in the English interface

## 0.93 (13/12/2026, 04:02)

- target machine: only real targets, no mentions in text/heredoc/patterns

## 0.92 (13/12/2026, 03:59)

- Qwen4 local: read permissions restricted (allowlist in the hook) and free searching/reading on the internet via web_zoek and web_haal (SearXNG, own web MCP, logged, without dialog); line in the Qwen menu

## 0.91 (13/12/2026, 03:37)

- Qwen chats: green name in the sidebar and green border around the input field

## 0.90 (13/12/2026, 03:18)

- Qwen4 local as a separate test model
- Local model menu: start/stop llama-server on the workstation

## 0.89 (12/12/2026, 05:17)

- Work plan: popup 🔐 Access for this work plan at ▶ Start work plan and after WERKPLAN-START (which only opens the work plan chat; starting only after the choice): Ask per step / Everything the plan needs / Tune with a slider per machine ask · read only · free (default free) and the items below it; Start first sets the rules on the work plan chat (on top of the existing ones) and then starts the plan; system line with what was allowed beforehand; on mobile stacked, buttons only with mouse/touch

## 0.88 (12/12/2026, 02:30)

- Rules per machine with level: column regels becomes { machine: 'lezen'|'vrij' } (old list counts as 'vrij', nothing migrated); 'lezen' lets read commands through, also via ssh (alleenLezenOpMachine), writing asks; button 'always allow on this machine' stays 'vrij'
- Subchats inherit the rules of the main chat on creation and when bundling (erfRegels)
- PATCH /api/gesprekken/:id with regels as object { machine: vragen|lezen|vrij } sets all rules at once and resolves open questions (zetAlleRegels); header shows 'free: … · read: …'

## 0.87 (12/12/2026, 00:42)

- Typing anywhere in the window (focus outside an input field) puts the character in the input field; in split also to the active pane

## 0.86 (12/12/2026, 00:40)

- Input field automatically gets focus when you click the window or switch to it (not on touch screens, not with an open dialog/other input field/selection); in split the active pane

## 0.85 (12/12/2026, 00:28)

- MCP automatically on via keywords and model estimate
- MCP automatically off again when unused

## 0.84 (12/12/2026, 00:15)

- Work plan: switch 🌙 Decide when full in the main chat (on/off at any time): a full subchat no longer waits for you, the work plan continues; turning it on lets waiting items proceed immediately
- Subchats: waiting rule (check the end of a job at least every 15 s, no fixed sleep >30 s); planner: split large items

## 0.83 (11/12/2026, 23:56)

- Auto: heavy = Opus 5.5 medium instead of high (auto chose Opus/high too often); load line of subchats unchanged

## 0.82 (11/12/2026, 23:49)

- New chats start on Sonnet 5.5 (was auto); work plan subchats of a parent on the default model run on auto, so the load line chooses the model
- New chats start with pfsense/proxmox/unifi off; if a message mentions such a system, that server switches on by itself
- Hard rule SSH bundling in work plan rules (Context) and subchat assignment

## 0.81 (11/12/2026, 23:33)

- Token counter: usage per message.id once (last usage), also subagents; result event no longer inflates the total (was 2.3–2.8× too high)
- Work plan subchats on auto choose the model from the load line: small → Sonnet/medium, medium → Opus/medium, large → Opus/high (auto_reden 'load line: …')
- Subchats compact within the turn around 120k via CLAUDE_CODE_AUTO_COMPACT_WINDOW=155000 (buffer 33k)
- Work plan subchats start with pfsense/proxmox/unifi off unless Context or the item names the system; switched on again when needed when bundling
- Subchats never write in metingen.csv themselves (WERKPLAN_REGELS + assignment to the subchat); metingen.csv cleaned up and December recalculated

## 0.80 (8/12/2026, 10:58)

- MCP button narrower on mobile: only 🔌 n/3 (word MCP hidden below 800px), width automatic

## 0.79 (8/12/2026, 02:54)

- MCP switch per chat

## 0.78 (6/12/2026, 21:51)

- Work plan: items run in parallel according to a Na line per item ("Na: 2, 3", "Na: 1-6", "Na: geen"), at most 3 at a time; without a Na line one after another as before. After an error or stop nothing new starts, running items finish. Subchats are told which items run at the same time. Plan rules: Claude sets Na lines so that as much as possible runs in parallel. Old running runs are converted on recovery.

## 0.77 (6/12/2026, 15:47)

- Timestamp: hours:minutes in the Steward yellow (--waarschuwing) instead of cyan

## 0.76 (6/12/2026, 15:46)

- Timestamp: seconds pastel red

## 0.75 (6/12/2026, 15:45)

- Timestamp: hours:minutes pastel cyan, seconds and date grey

## 0.74 (6/12/2026, 15:44)

- Timestamp per chat line also shows seconds (HH:MM:SS)

## 0.73 (6/12/2026, 15:43)

- Subtle timestamp per chat line (HH:MM, date added if not today, full date as tooltip); Claude left under the answer, user right, actions/thinking/output at the end of the line

## 0.72 (6/12/2026, 15:41)

- Code blocks: 'Copy' is always next to 'Run' (the run button lay over the copy button); buttons in their own bar, code blocks without a language get space above them

## 0.71 (12/11/2026, 23:15)

- Work plan subchats take over the permission level of the main chat, including Everything free (also the work plan chat from 'open in new chat'/WERKPLAN-START); forking and handoff still fall back to Strict

## 0.70 (11/11/2026, 14:15)

- Starting a work plan after an explicit command: WERKPLAN-START: <name> starts the plan itself (openNieuw + start) if the last user message is a command (fixed regex isStartOpdracht); otherwise the button stays

## 0.69 (11/11/2026, 14:12)

- Work plan: the load line per item (Last: klein|middel|groot (~N M) · bundel|subchat) decides bundling (small/bundle at the end, medium/large/subchat its own subchat; without a load line veelUitvoer still applies); the final summary shows per item the estimate next to the actual tokens of the subchat (for a bundle the difference before and after the item) and the total; one line per item in /root/werkplannen/metingen.csv

## 0.68 (11/11/2026, 14:09)

- Work plan button also without work plan switch: an answer with a line WERKPLAN: <name> and an existing /root/werkplannen/<name>.md gives the notification with button (not in work plan subchats without the switch)

## 0.67 (11/11/2026, 14:06)

- Work plans: always-valid rule (loading/executing → no items inline, load+route per item, WERKPLAN: <name>); WERKPLAN_REGELS with load line per item and total at the top

## 0.66 (11/11/2026, 13:43)

- Window key (?v=) only valid on live stream, terminal and downloads/images; elsewhere only the header
- Cleanup: mcp-g-*.json when deleting a chat and orphaned files + old /tmp/steward-cli-* at start
- SDK leftovers removed: setPermissionMode, stopTaak and the useless Stop button on a task
- Live stream: sequence number continues after a restart; an old number triggers a reload

## 0.65 (11/11/2026, 13:40)

- Dependencies updated: dompurify 3.4.17, fastify 5.12.8, @fastify/static 10.1.10, fast-uri via npm audit fix; npm audit clean

## 0.64 (11/11/2026, 13:37)

- Deleting a chat during a running turn now waits until the turn has stopped (crashed on FOREIGN KEY); errors when finishing a turn and unhandled rejections are logged instead of taking Steward down

## 0.63 (11/11/2026, 13:08)

- File viewer: /proc, /sys, transcripts, pfapi.sh and .bash_history refused; displayed text masked

## 0.62 (10/11/2026, 04:27)

- Permission: read list tightened (split on &, env/less removed, argument check for ip, ss, date, hostname, sort, uniq, find, tree, rg, file, journalctl, git; quotes, comments and $'…' parsed correctly)
- Target machine: also "ssh" with quotes, rsync to host:, nc/socat/telnet, curl/wget to any non-local host, network code in python/perl/node, heredocs to a shell, command from a variable → unknown

## 0.61 (26/10/2026, 05:00)

- Summarise threshold (When full) default 120k instead of 55k; postpone button in the When-full question +60k instead of +50k

## 0.60 (26/10/2026, 04:57)

- Work rules from memory (werkregels.md) are now always passed in the instructions, next to the memory index

## 0.59 (26/10/2026, 04:34)

- Automatic model choice: when in doubt, Sonnet (low effort) now estimates how heavy a message is, no longer Haiku (which gave odd estimates)

## 0.58 (25/10/2026, 03:58)

- Answers always arrive: if Claude itself reacts to a notification of a background task, that no longer closes the turn of your own message (the real answer then silently disappeared)
- What Claude says or does after such a notification now also appears in the chat; the task panel also sees tasks that finished between turns

## 0.57 (25/10/2026, 03:40)

- Backups on the workstation go to another disk
- Sending first checks whether sdb1 is mounted; if not, the archive stays in the queue

## 0.56 (24/10/2026, 23:02)

- Steward now uses the Claude CLI instead of the Agent SDK; restoring files is dropped. The SDK package is removed (node_modules ~490 MB smaller) and the old route for 'Steer now' is gone: a message during a turn always goes as the next turn.

## 0.55 (24/10/2026, 22:49)

- Costs are correct again: after every turn the Claude CLI gives the total of all turns so far, and Steward added that up again per turn, so costs per chat and per month came out far too high (it was already like that with the Agent SDK). Now only what the turn itself cost is counted. Costs already summed stay as they are.

## 0.54 (24/10/2026, 22:44)

- Side question (/btw), handoff and the automatic model choice (auto) now run via the Claude CLI instead of the Agent SDK (work plan steward-cli, item 6). You notice no difference: the side question sees the chat but takes no actions and does not appear in the chat; the handoff makes a new chat with the note as before. Model and effort apply immediately from the next turn; the usage bar comes from the CLI. The Agent SDK is no longer used anywhere in Steward (it goes out in item 7).

## 0.53 (24/10/2026, 22:31)

- Terminal sessions without the Agent SDK (work plan steward-cli, item 5): Steward now reads the session list and the history of a terminal session itself from the Claude Code transcripts. You see the same as before; a message you typed in the terminal in the middle of a turn now comes along too. The /-menu comes (since 0.51) from the CLI itself.

## 0.52 (24/10/2026, 22:02)

- Stopping via the Claude CLI tested and finished (work plan steward-cli, item 4): Ctrl-C stops a turn cleanly during text, during a command (the command stops with it) and during an open permission dialog; that dialog now also closes in the browser.
- The button '⚡ Steer now' is gone: a message during a turn is in the queue and goes as the next turn; the queue now says so itself. Ctrl-C also empties the queue.

## 0.51 (24/10/2026, 21:51)

- The chat now runs via the plain Claude CLI instead of the Agent SDK (work plan steward-cli, item 3). Every chat keeps its own Claude process open between turns (closes after 15 minutes of silence).
- Rewinding and forking a chat work with a shortened copy of the transcript; the original stays, and in a fork too you can rewind and fork further.
- Removed: restoring files (the rewind window now shows only the chat), 'Steer now' in the middle of a turn (the message goes as the next turn) and stopping a single background task (stop the turn with Ctrl-C).
- The context card now shows cache, new and the context window instead of the breakdown per component. MCP on/off or reconnecting applies from the next turn.

## 0.50 (24/10/2026, 21:39)

- Internal (work plan steward-cli, item 2): permission route for the Claude CLI ready: bin/toestemming-mcp.mjs (prompt tool mcp__steward__vraag), socket /run/steward/toestemming.sock (0600) in lib/toestemming.js, ask hook via --settings, deny variant for side question/handoff/auto. The decision logic (levels, rules, plan mode) now lives in one function shared by the SDK hook and the CLI route. The chat still runs via the SDK; nothing changes for you.

## 0.49 (24/10/2026, 21:20)

- Internal (work plan steward-cli, item 1): new module lib/cli.js that drives Claude Code via the plain CLI (one process per chat, queue, stop, restart with resume, forking, single turns). Not in use yet; the chat still works via the SDK

## 0.48 (23/10/2026, 02:49)

- Cost advice above the input field: one line with the estimated tokens read for k calls afterwards or in a new chat, plus the advice (k default 20, adjustable in the line; blocks nothing). After 1 hour of silence the expired cache counts too
- Work plan: small items may follow in the same subchat as long as the context stays below ~80k; an item with a lot of output goes last in such a bundle. Every item still reports its own final line
- After a restart an old RESULTAAT of the previous bundled item does not count as the end of the new item

## 0.47 (23/10/2026, 02:33)

- Work plan: the state of a running chain is now kept in the database; after a restart of Steward the chain continues or a notification says it was aborted
- Work plan: every item always reports one final line in the main chat with a link to the subchat: ✓ done, ✗ failed, ■ stopped; ⏸ if the subchat is waiting for you (permission or When-full question) and ⚠ after 30 minutes without activity
- Work plan: an item only counts as done with a RESULTAAT line (RESULTAAT: MISLUKT counts as failed); only ✓ items are ticked off
- Bug fixed: an automatic compact after the final answer of a subchat left the chain hanging
- When full now defaults to 'ask me' everywhere (new chats, subchats, chats without a choice, menu and settings)
- Fixed status line 'Work plan <name>: item x of y – <status>' and at the end always a summary with the status per item, also when stopping or aborting
- Subchats show at the top which work plan and item they belong to, with a link back to the main chat

## 0.46 (22/10/2026, 22:31)

- Usage bar shows the API value of the current calendar month (all chats together)
- New table kosten_log: one line per turn with date; existing chats counted in once on their last-modified date

## 0.45 (22/10/2026, 21:57)

- When-full question as a popup (mobile and desktop) with Handoff, Compact, Continue this time, Postpone +50k and Ignore (with confirmation); the button bar in the message gets the same five actions

## 0.44 (22/10/2026, 21:53)

- Server: switch volVanaf (+50k postponement of the When-full question), cleared after compact; context in the details of the question

## 0.43 (22/10/2026, 21:51)

- Phone: no chat title in the header bar (name in the tooltip of ‹, rename via ✎ in the list); header buttons evenly distributed, tap targets at least 40px

## 0.42 (22/10/2026, 21:46)

- Phone: Watch along and Side by side hidden; /split redirects to a single chat at ≤800px

## 0.41 (22/10/2026, 21:44)

- Phone: button ⚙ next to the input expands model, effort, view, When full and work plan as a panel; dot if a choice is not at its default

## 0.40 (22/10/2026, 20:51)

- Status block on the phone as one line (status, context, 5h, week) that collapses and expands with a tap (remembered); current activity next to the log header in the same bar. Desktop unchanged.

## 0.39 (22/10/2026, 20:48)

- Mobile: header bar in one row (Chats as ‹ icon, rules as a dot with label in tooltip, ■ Stop, ☰ always visible)

## 0.38 (22/10/2026, 17:44)

- Sidebar fixed only in pane 1 of multi-view (0.37 gave a stuttering layout in fullscreen with 3 panes); sidebar width draggable (double click = default)

## 0.37 (22/10/2026, 17:37)

- Multi-view: sidebar stays per pane (from 600px wide); work plan summaries as a card, with overview, preserved line breaks and neater formatting

## 0.36 (22/10/2026, 17:31)

- Button 'Open work plan in new chat': new chat with a summary of the plan and the start button there (POST /api/werkplannen/:naam/open)

## 0.35 (22/10/2026, 17:28)

- Work plans get logical names (<subject>-<goal>) and a heading '# Werkplan: <title>'

## 0.34 (22/10/2026, 17:26)

- When full defaults to ask for new chats and handoff children

## 0.33 (22/10/2026, 17:23)

- Work plan: afterwards a summary with the final answers of all subchats (Markdown) in the main thread

## 0.32 (22/10/2026, 17:15)

- Model choice auto as the default for new chats, also for subchat, handoff, fork and imported CLI sessions; a manually chosen model of the parent takes precedence; existing chats unchanged

## 0.31 (22/10/2026, 17:11)

- Default compact threshold lowered from 120000 to 55000 tokens (setting was 80000, now 55000)

## 0.30 (22/10/2026, 17:09)

- New chats and handoff children default to When full = handoff; one-time notification 'consider a handoff' above 15 million tokens per chat

## 0.29 (22/10/2026, 16:46)

- Handoff chats under their main chat in the tree list, own colour (purple) next to work plan subchats (blue)

## 0.28 (22/10/2026, 16:38)

- When the context is full choose: handoff, compact, nothing or ask me; Handoff now outlined in red; progress bar with seconds while writing a handoff

## 0.27 (22/10/2026, 16:34)

- Button 🤝 Handoff now in the bar: makes a handoff directly and opens the new chat

## 0.26 (22/10/2026, 16:31)

- Switches Handoff/Work plan/Watch along are now right-aligned in the bar with the model choice

## 0.25 (22/10/2026, 16:27)

- Switch bar above the input field (Handoff, Work plan, Watch along) per chat
- Work plan: plan file in /root/werkplannen, every item in a fresh subchat (▸ item N), chain stops at an error, result line back in the main chat, stop button
- Subchats indented and collapsible in the list; when deleting, a choice for subchats
- Handoff switch: notification with button instead of summarising automatically
- Watch along: active subchat live in split screen

## 0.24 (22/10/2026, 15:51)

- Handoff: button/command /handoff lets Claude write a handover note (goal, state, decisions, open items, files), stored in /root/handoffs and prepared in a new empty chat; old chat stays unchanged

## 0.23 (22/10/2026, 03:49)

- Model 'auto': Steward chooses per message the lightest model that suffices. Haiku (low) for short checks and scheduled tasks, Sonnet (medium) for questions and explanations, Opus (high) for building, changing and finding bugs. When in doubt a small Haiku call decides. Heavier applies immediately, lighter only after two lighter messages in a row. A short 'ok' or 'yes' keeps the model, with 'Everything free' or an attachment never Haiku, Fable never automatically, and an effort you chose yourself wins.
- Above the choices it now says which model is really running: with auto the choice with the reason (click = pin that model), with default the model Claude Code chose. A system line appears in the chat on a switch.
- Dropdown in order: Model: auto, Model: default, Fable 5.1, Opus 5.5, Sonnet 5.5, Haiku 4.5 (also for scheduled tasks). New setting 'Model of a new chat' under General → Chat, default auto.
- Quick buttons removed (row above the input and the section in the settings); their place is now the line with the model.

## 0.22 (22/10/2026, 03:12)

- Settings in tabs: General (language, chat, quick buttons), Security (sign-in with MFA and session duration, passkeys, fixed rules), Notifications, Connections (MCP servers) and Scheduling (scheduled tasks). Steward remembers the last chosen tab; on the phone the tab bar scrolls sideways. Links to a section (such as ⚙ at the quick buttons or the label with the fixed rules) open the right tab directly.

## 0.21 (22/10/2026, 03:08)

- Side by side is a switch in the ☰ menu, on every page: the label shows 'on' or 'off'. Clicking 'off' opens Side by side with your remembered panes; clicking 'on' turns it off and takes you to the plain chat.

## 0.20 (22/10/2026, 03:04)

- Turning off Side by side is now clear: button '✕ Side by side off' at the top, and 'Chat' in the Side by side menu does the same. You land in the plain chat with the chat of the active pane; from then on the plain chat is the starting point again. The panes stay remembered for the next time you open Side by side.

## 0.19 (22/10/2026, 02:59)

- Permission dialog: a command that only does something locally is no longer called 'unknown' because the word ssh or scp occurs in it (for example in HTML text, ~/.ssh, ssh-keygen or in a heredoc). Also curl to 127.0.0.1 now counts as local. Real ssh/scp, also via sudo, timeout, xargs, bash -c or $( ), stays 'unknown'.

## 0.18 (22/10/2026, 02:55)

- Side by side is remembered: if you go from there to Settings, Memory, Terminal or Status, 'Chat' in the menu and '← Back' take you back to Side by side, with the same number of panes and the same chats. If you choose '← One chat', the plain chat is the starting point again.

## 0.17 (22/10/2026, 02:52)

- Side by side: the ☰ menu is only in the bar at the top now, no longer in every pane (the ⋯ menu of each chat stays).
- Side by side: a permission question appears only in the pane of the chat that asks it. Questions from chats that are open in no pane go to pane 1.

## 0.16 (22/10/2026, 02:48)

- Side by side: buttons ▯ ▯▯ ▯▯▯ for 1, 2 or 3 panes. With ▯ you see one chat; the chats of the other panes stay remembered and return when you choose ▯▯ or ▯▯▯ again.

## 0.15 (22/10/2026, 02:43)

- Side by side: 2 or 3 chats at the same time in one window (☰ → Side by side, or ⋯ → Side by side in the chat; the current chat then goes in pane 1). Every pane is a full chat with its own conversation, live answers, permission dialog, queue and Ctrl-C; choose the chat via 'Chats' in the pane. Switch between 2 and 3 panes with ▯▯ and ▯▯▯ at the top; Steward remembers which chats were where. Alt+1/2/3 jumps to a pane; '← One chat' or ⋯ → 'This chat only' goes back to the plain chat. On a narrow screen (phone) the panes are stacked.
- Technical: Steward pages may now be embedded within Steward itself (frame-ancestors 'self'); other sites still not.

## 0.14 (22/10/2026, 02:37)

- Rewind (15): under each message of yours is '⟲ Rewind'. You first see what would change and then choose: restore files (what Claude changed with Edit/Write; not what happened via Bash or on other machines), restore the chat (the messages from there on disappear and your message returns in the input field), or both. Works for messages from this version on.
- Fork (16): '↳ Fork' under your own message (new chat with everything before it, your message in the input field) or under an answer of Claude (up to and including that answer); fork the whole chat via the new menu ⋯ in the header, /vertak or Alt+F. The original stays unchanged.
- Search (17): filters under the search field (everyone / only me / only Claude, period, include archive or not), archived hits with 🗄, and the search words are highlighted in the message that opens. Thinking no longer counts.
- Memory (18): new page Memory in the ☰ menu. View, edit, create and delete MEMORY.md and all notes; the old version always goes to a backup. Anything that looks like a secret is masked and is then read-only; saving with a secret in it is refused.
- Steering (19): a message you send while Claude is working goes into the queue as before, but now with the button '⚡ Steer now': Claude then gets it right after the current step and does not have to finish first.
- Export (20): via ⋯ in the header (or /export, Alt+E) you download the chat as Markdown (actions briefly summarised, without output); 'Print or PDF' (/pdf) opens the print dialog of the browser. Secrets are masked.
- Terminal sessions (22): ⌨ at the bottom of the sidebar (or ⋯ → Sessions from the terminal, /sessies) shows the chats with Claude Code from the terminal; 'Open in Steward' turns one into a chat that continues in the same session. A session that is still running or was used in the last 10 minutes cannot be opened.

## 0.13 (21/10/2026, 23:02)

- New in Settings: MCP servers. Per server (Proxmox, pfSense, UniFi) you see the status from the last chat and can test it: the server starts on its own, without Claude and without tokens, and you see the number of tools or the error message (secrets masked).
- Turning off an MCP server applies to all chats in Steward, also running ones; Claude Code in the terminal notices nothing. Adding or removing stays via 'claude mcp add/remove' in the terminal.

## 0.12 (21/10/2026, 22:41)

- Notifications on your devices (phone and computer), even when the app is closed: when Claude is done, needs permission, presents a plan or gets stuck. By default only if no Steward window is open in view. Turn on per device under Settings → Notifications; tapping the notification opens the chat.
- Context card: click 'Context' in the usage bar (or Alt+X) for the distribution of the context window: system prompt, tools, MCP, memory, messages, actions.
- View Compact / Normal / Detailed (dropdown under the chat, Ctrl+O): compact shows only the conversation, detailed also Claude's thinking and the literal output.
- / menu: type / at the start of a message for the commands and skills of Claude Code and those of Steward (/btw, /plan, /streng, /lezen, /context, /taken, /archiveer, /sneltoetsen); arrows + Enter or Tab.
- File viewer: paths in the chat (such as /etc/hosts) and the 📄 button at file actions open the file or directory, read-only, with line numbers and colours. Files with secrets are deliberately not shown.
- Side question with /btw <question> (or Alt+B): Claude answers in a separate card at the bottom right, knows the chat but takes no actions, and the answer does not enter the chat.
- Fixed rules: in the permission dialog 'Always allow on <machine> (all chats)'; blue label in the header, remove under Settings → Fixed rules.
- Sidebar: pin chats (📌), archive (🗄, bring back via 'Archive'), sort (last updated, last created, by name) and grouped per period.
- Task panel (button 'Tasks' in the header, Alt+T): the task list of Claude, helper agents and background commands with their progress, with a button to stop one.
- Scheduled tasks (Settings → Scheduled tasks): Steward gives Claude an assignment in a new chat (⏰) on fixed days and hours or every so many hours, with Reading free, Strict or Plan first (never Everything free); 'Run now' is also possible.
- Shortcuts (⌨ button or Ctrl+/): Alt+N new chat, Alt+↑/↓ previous/next chat, Ctrl+O view, Alt+T tasks, Alt+X context, Alt+L log, Alt+P plan first, Alt+B side question, Alt+A archive.

## 0.11 (21/10/2026, 22:11)

- Plan mode: choose 'Plan first' in the level menu. Claude then only looks around (reading goes automatically, changing is not possible) and presents a plan. You choose: 'Run the plan' (afterwards Strict, every action asks again), 'Run, everything allowed' or 'Revise plan'.
- Model and effort per chat: two dropdowns above the input field (Opus 5.5, Sonnet 5.5, Haiku 4.5, Fable 5.1; effort low to maximum). Applies from the next message.
- Diff view: when changing or writing a file you see in the permission dialog and in the chat in red/green what changes, with the +/− count.

## 0.10 (21/10/2026, 22:00)

- The app is now called Steward: title, sidebar, login page, menu, status page and the app name on your phone. Internally (service, directory, address) everything stays the same.
- New version scheme: after 0.009 comes 0.10, then 0.11, 0.12 … 0.19, 0.20 …

## 0.009 (21/10/2026, 21:28)

- Permission dialog with more choices, as in the terminal: 'Always allow on <machine> (this chat)' and 'Everything free in this chat (full auto)'
- Rules per machine appear as a green label in the header; clicking clears them, going back to Strict clears them too. An unknown target machine cannot get a rule.
- Open questions that become free through a new rule or full auto continue immediately

## 0.008 (21/10/2026, 21:19)

- Chat: send attachments with the 📎 button next to the input field (on the phone also the camera), by pasting a screenshot with Ctrl+V, or by dragging files into the chat.
- Claude sees images and PDFs immediately; other files are stored locally and Claude can read them. Photos are shrunk in the browser to at most 2000 px; up to 10 attachments of at most 15 MB each per message.
- Sent images appear as a thumbnail in your message (click = large), other files as a link. Attachments disappear along with the chat when you delete it.
- Fixed: the button 'Remove' in the queue did not work.

## 0.007 (20/10/2026, 01:12)

- Security: the MCP configuration (with the UniFi password and API keys) now goes to Claude as a protected file, no longer visible in the process list (ps).

## 0.006 (17/10/2026, 20:55)

- Terminal: two new buttons ⇞ and ⇟ to scroll back and forward per screen (the tmux scroll position; Esc takes you back to typing). Handy on the phone for long answers.
- tmux keeps 10,000 lines to scroll back (was 2,000), from the next window or after a restart of tmux.

## 0.005 (17/10/2026, 16:02)

- Android app: the input field of the chat and the bottom of the terminal no longer fall behind the Android navigation buttons (also not after restarting the app).

## 0.004 (17/10/2026, 02:49)

- Emergency brake removed completely: it broke off long chats. There is no token limit per chat any more; the usage bar shows the tokens for information only.
- Settings: the fields 'Emergency brake per chat' and 'Warning from' are gone.

## 0.003 (17/10/2026, 02:22)

- Backup: the 21 newest backups are now kept on the workstation (was 60).
- If the workstation is off, a backup waits at most 7 days in the queue; after that it is dropped, with a notification in the history and via Checkmk on your phone and in Telegram.
- Waiting for the workstation no longer gives a notification (the workstation may be off). Checkmk turns yellow two days before a backup is dropped, and red if one was dropped or if no new backup is being made any more.

## 0.002 (17/10/2026, 02:11)

- Window lock: if you close the window or the app on the computer and open it again, steward first asks for your passkey again (not the password). Reloading asks nothing.
- New setting 'Passkey on every new window': on the computer (default), everywhere, or off.
- On the login page when unlocking also the button 'Log out and log in again'.

## 0.001 (17/10/2026, 02:06) — first alpha

Everything built so far (phase 0 up to and including 6 and the first wishes after that):

- HTTPS with a certificate from the home CA, reachable only from the management network and WireGuard.
- Login with password and passkey (MFA), sessions per network, recovery command `steward`.
- Chat with Claude Code: chats, live answers in Markdown, queue, Ctrl-C, permission dialog with the target machine for every action.
- Permission levels per chat (Strict, Reading free, Everything free) and the button "Run" at commands.
- Log window, usage bar (tokens, session and weekly limit), automatic summarising and emergency brake.
- Searching in all chats, quick buttons, settings page and NL/EN.
- Terminal tab with the tmux session `claude` (ttyd on a Unix socket), with copy and paste.
- Status page with check marks and the history of events.
- A backup to the workstation every night with a queue; Checkmk monitoring of service, terminal, backup and certificate.
- ← Back on every page, ☰ menu at the top right, installable as an app on Android (PWA).
