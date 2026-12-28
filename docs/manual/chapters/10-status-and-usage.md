# Status and usage

This chapter explains the **Status** page: whether Steward is healthy, how much of your Claude subscription is used, who is signed in, and what has happened. To open the page, choose **☰** → **Status**.

## The status page at a glance

Every user can open the page. The **Local model** line, the **Back up now** button, the repair buttons, **Claude CLI version** and **History** are for administrators.

![The status page of a healthy installation.](../img/10a-status/overview.webp)

1. The summary: **All good.** or **{n} item(s) need attention.**, with the time of the last update.
2. The meters of the five-hour limit (**5h**) and the weekly limit (**wk**). See [Session and weekly limits](#session-and-weekly-limits).
3. The checks, one per line.
4. **Refresh** runs the checks again and reloads the history. The checks also refresh by themselves every 30 seconds.
5. **Back up now** makes a backup at once. See [Making a backup now](#making-a-backup-now).

Each check has one of three signs. Hold the mouse pointer on a sign to see its name.

| Sign | Colour | Meaning |
|---|---|---|
| ✓ | green | good |
| ! | yellow | attention: it works, but something needs a look |
| ✗ | red | error: something is broken or unsafe |

The **Local model** line can also show **–**: the model is off or its machine cannot be reached. That is not an error, and the line does not count in the summary.

### On the phone

The page is one long column in the same order. The texts of the checks wrap over several lines, so scroll down for the buttons. **🔍** at the top opens the command palette.

![The top of the status page on a phone, with two kinds of warning.](../img/10a-status/phone.webp)
![The last checks and the buttons on a phone.](../img/10a-status/phone-checks.webp)

## What each check means

![Checks that need attention. Two of them have a repair button.](../img/10a-status/attention.webp)

### Services, terminal and certificate

| Check | Yellow or red when | What to do |
|---|---|---|
| **Service …** (one line per system service that the administrator chose to watch) | Red: the service is not active. | Look at the service on the server with `systemctl status`. |
| **tmux session "claude"** | Red: the session behind the Terminal page is missing. | Open the [Terminal](12-terminal-local-model-and-developer-tools.md#the-terminal-page); its start script makes the session again. |
| **Terminal (ttyd socket)** | Red: **socket missing**. The program that shows the terminal is not running. | Start its service. When all is well the line says how many terminals are open. |
| **Certificate …** | Yellow: 7 days or less left. Red: 1 day or less left, or the certificate cannot be read. The two numbers can be changed. | Check the automatic renewal of the certificate. |

By default the watched services are `steward`, `claude-ttyd`, `claude-tmux`, `nftables` and `certbot.timer`. If you do not use one of them, take it out of the list; see [Configuration reference](14-configuration-reference.md).

### Storage and memory

| Check | Yellow or red when | What to do |
|---|---|---|
| **Database** | Red: the integrity check did not answer **ok**, or could not run. | Do not delete anything. See [Maintenance and recovery](15-maintenance-and-recovery.md). |
| **Backup to …** | Yellow: a backup has waited more than 5 days for the backup machine. Red: no new backup for 26 hours, or a backup was dropped after 7 days in the queue (the default). | Switch the backup machine on, or check the connection. Then use **Back up now**. |
| **Disk /** | Yellow: 15% free or less. Red: 5% free or less. | Free up space on the server. |
| **Memory …** | Yellow: 20% available or less. Red: 8% or less. | Stop chats you do not need, or give the server more memory. |

The database check runs at most once every six hours; in between, the page shows the last result. A backup that waits for a machine that is switched off is normal and stays green for the first five days. Without a configured backup the line says **not configured**.

### Claude

| Check | Yellow or red when | What to do |
|---|---|---|
| **Claude subscription** | Yellow: no limits seen yet, a warning from Claude, or 90% or more of a limit used. Red: Claude refuses new work. | Wait for the reset, or use a lighter model. |
| **Claude CLI** | Yellow: this version has not passed the smoke test, or the version is unknown. Red: it differs from the pinned version. | See [Claude CLI version and smoke test](#claude-cli-version-and-smoke-test). |
| **Conversations** | Always green. Shows how many chats are busy and how many wait for permission. | Nothing. |
| **steward** | Always green. Shows the version, the running time and the Node.js version. | Nothing. |

The *Claude CLI* is the command-line program Claude Code that Steward uses to talk to Claude.

### Self check

These lines check whether anything could weaken the permission questions of Steward. Paths and rule names are shown to administrators only.

| Check | Yellow or red when | What to do |
|---|---|---|
| **Trust anchors** | Red: the account Steward runs as can change Steward's own files, configuration or root helpers. The check also covers the `conf.d` folder and every folder above these files. Claude could then change the program that asks for approval. | Make the listed files owned by root and not writable for others. |
| **Claude CLI program** | Yellow: the same account can replace the Claude program, or the program was not found. | Install the program so that only root can change it. |
| **Machine list** | Yellow: the extra list of machines is ignored because others than root can change it or it cannot be read, or there are proposed machines that are not on the list. | Correct the file, or add the machine. |
| **Claude transcripts** | Yellow: Claude deletes its transcripts (the files that hold each conversation) in less than 90 days. Red: at once. Rewinding, forking and importing need these files. | Click **Set to 365 days**. |
| **Claude permission rules** | Yellow or red: a Claude settings file, skill, command or agent approves tools outside Steward. | Open the named file and remove the rule. See [Claude configuration](11-memory-users-and-claude-configuration.md#claude-configuration). |
| **Claude state (~/.claude.json)** | Yellow: no copy yet, or the file is larger than 32 MB. Red: the file is missing or damaged. | Click **Restore last good copy** if it is shown. |

> **Note:** The state file holds the MCP servers and the project data of Claude Code. Steward looks at it every six hours and keeps a copy when it changed: the ten newest copies, and the last copy of each day for 14 days.

### Repair buttons

> **Administrators only:** These buttons appear in the line of the check, and only when they can help.

| Button | What it does |
|---|---|
| **Set to 365 days** | Changes `cleanupPeriodDays` in the Claude settings, without a further question. It is not offered when a policy file of root decides the value. |
| **Restore last good copy** | After a question, puts the last good copy of `~/.claude.json` back. A damaged file is kept next to the copies. |

### Dependency scan

The dependency scan compares the software packages inside Steward with the public list of known vulnerabilities. The libraries that are copied into Steward, such as Mermaid for diagrams, are looked up in the OSV database. The scan is **off** by default, because it contacts the npm registry and api.osv.dev on the internet. An administrator turns it on in the configuration; it then runs every week. The page has no button to start a scan.

| Text | Meaning |
|---|---|
| **off (dep_scan.enabled)** | The scan is switched off. The line is green, but nothing was checked. |
| **no known vulnerabilities** or **no open findings** | Clean, or only findings that the administrator accepted. |
| **{o} open finding(s)** … | Yellow: only less serious findings. Red: at least one high or critical finding. Update Steward, or accept the risk with a reason and an end date. |
| **not run yet**, **not run: …**, **last scan … days ago** | Yellow: there is no recent result. A failed scan is never shown as clean. |

A new high or critical finding also gives a notification.

### On the phone

The table keeps its three columns: the sign, the name and the text. A repair button is below the text in the third column. Tooltips are not available; the sign itself tells you the state.

![Two checks with their repair buttons on a phone.](../img/10a-status/phone-repair.webp)

## Making a backup now

> **Administrators only:** A `user` sees the backup line, but not the button.

Steward makes a backup every night. The line below the buttons shows the time, the place and how many backups are kept. To make an extra one, for example before an update:

1. Click **Back up now**. The page says **Backup running...**.
2. Wait for **Created and sent to …**.

If sending fails, the page says so and the archive stays in the queue. Steward tries again every 15 minutes, for at most 7 days by default. Only one backup can run at a time. What a backup contains and how to restore it is explained in [Maintenance and recovery](15-maintenance-and-recovery.md).

### On the phone

The buttons **Refresh** and **Back up now** are side by side below the last check. The message appears just below them.

![Both buttons on a phone, with the backup schedule.](../img/10a-status/phone-backup.webp)

## Session and weekly limits

A Claude subscription has two limits: one for a period of five hours (a *session*) and one for a week. The meters at the top of the page show how much is used.

- The coloured bar and the percentage show the part that is used.
- The small vertical line shows how much of the period has passed. If the bar is left of the line, you use less than an even pace.
- The bar turns yellow when you are ahead of that pace, and red from 90%.

Hold the mouse pointer on a meter to read both numbers. The meters are hidden as long as no limits are known; they arrive with the first answer of Claude. The **Claude subscription** check says how old the numbers are.

The limits belong to the subscription, not to a user: all chats of all users count, and so does Claude Code outside Steward. By default a work plan starts no new items from 95% of the five-hour limit or 96% of the weekly limit. See [Work plans](07-work-plans.md).

### On the phone

Both meters are side by side below the summary. In a chat you find the same numbers in the status line at the top.

![The meters on a phone, below the summary.](../img/10a-status/phone-limits.webp)

## Usage report

The section **Usage** shows what the chats have used. An administrator sees all chats; a `user` sees only their own.

![Usage per day over the last seven days.](../img/10a-status/usageday.webp)

1. How to group the usage.
2. The period: **last 7 days**, **last 30 days** (the default), **last 90 days** or **last 365 days**.
3. The total: cost, number of turns and number of tokens. Up to version 2.00, a restarted Claude process could count earlier turns again. When the period holds such costs, the line also says **costs before … can be too high**.

A *turn* is one message with everything Claude does to answer it. A *token* is a small piece of text; Claude counts its work in tokens.

> **Note:** The cost is the **API value**: what the same work would cost at the price per token. With a subscription you do not pay this amount. Use it to compare chats, not as a bill.

| Group | What you see |
|---|---|
| **per day** | One bar per day. The longest bar is the most expensive day. Hold the mouse pointer on a line for its tokens and turns. |
| **per model** | Which Claude models were used. |
| **per chat** | The most expensive chats. **deleted chat** means that the chat no longer exists. |
| **per kind** | The kind of chat: **chat**, **sub-chat**, **work plan**, **scheduled task** or **deleted chat**. |
| **per work plan** | The cost of each work plan. **no work plan** is all the rest. |

![Usage per chat over the last thirty days.](../img/10a-status/usagechat.webp)

All groups except **per day** give a table with the columns **Cost**, **Tokens** and **Turns**, the most expensive first, with at most 50 lines. The tokens include the text that Claude reads again from its cache, so the numbers are high. Older usage can have a cost without tokens: the date after **tokens counted since** says when the counting of tokens started.

### On the phone

The two lists are next to each other, and the table fits the width of the screen. Long chat names wrap.

![The usage per chat on a phone.](../img/10a-status/phone-usage.webp)

## Login sessions

A login session is one browser that is signed in. Here you can end the session of a device that you lost or no longer use. A `user` sees **Your login sessions**; an administrator sees **Login sessions of all users**.

![The login sessions, as an administrator sees them.](../img/10a-status/sessions.webp)

The columns show the user (administrators only), the browser as it identifies itself, the network and address, when the session started, and when it was last active. The last active time can be up to five minutes old.

| Button | What it does |
|---|---|
| **Sign out this login session** | Ends that session after a question. The device has to log in again. |
| **Sign out all other devices** | Ends all your own sessions except the one you are using. An administrator does not end the sessions of other users with it. It is shown only when you have another session. |

Your current session says **This device (login session)**. To end it, use **☰** → **Log out**.

For a `user` the page is shorter:

![The lower part of the page for an ordinary user: only their own usage and sessions.](../img/10a-status/user.webp)

> **Tip:** If you see a session that you do not recognise, end it and change your password.

### On the phone

The table is wider than the screen. Swipe it sideways to reach the start time, the last active time and the sign-out buttons. **Sign out all other devices** is below the table.

![The login sessions on a phone; swipe the table to the left for the rest.](../img/10a-status/phone-sessions.webp)

## Claude CLI version and smoke test

> **Administrators only:** This section is not shown to other users.

Steward depends on the way the Claude CLI asks for permission. A new version could change that. The *smoke test* is a short test that proves that a permission question still arrives in Steward.

![The Claude CLI versions and the smoke test.](../img/10a-status/cli.webp)

The first line shows:

- **Installed**: the version on the server.
- **known good**: the pinned version, or else the last version that passed the test.
- **pinned**: the only version the administrator accepts, if one is set.
- **guard**: **warn** only shows a warning. **block** refuses new Claude turns on a version that is not pinned and has not passed the test.

The list below shows up to 20 versions that Steward has seen, with the result of the test.

To test after an update, click **Run the CLI smoke test**. It uses a small part of your Claude limit and takes at most three minutes. The test has two short turns. In the first one Claude is asked to run one harmless command. The second one reads a test file without the first of the two locks. Steward refuses both on purpose. The result is **Smoke test passed: …** or the reason why it failed. Only one test can run at a time.

> **Note:** Steward does not update the Claude CLI. When it sees a new version, it writes this in the history and, if there is a known-good version, sends a notification.

### On the phone

The section looks the same; the lines wrap.

![The Claude CLI section on a phone.](../img/10a-status/phone-cli.webp)

## History

> **Administrators only:** The history names other users, addresses and chats.

The history lists what happened in Steward: logins, changed settings, permissions, backups, restarts and errors. The newest event is at the top. Failures and refusals have a red background.

![The history with all types of events.](../img/10a-status/history.webp)

- To see one type only, choose it in the **Type** list. The number behind each type is the number of events.
- To look further back, click **Show older**. The page loads 100 events at a time; the button is hidden when there are no more.

Steward keeps the events for 400 days. The types you will look for most often:

| Type | What it holds |
|---|---|
| `login`, `login-failed`, `login-denied` | Logins, wrong passwords and refused logins. |
| `security` | Ended sessions, new vulnerabilities, writable trust anchors. |
| `permission`, `role-denied` | Permission levels and rules, and actions that a `user` may not do. |
| `settings`, `users`, `memory` | Changes to settings, Claude configuration, users and memory notes. |
| `backup`, `maintenance`, `restart` | Backups, version checks and scans, starts and stops. |
| `error` | Errors in Steward itself. |

### On the phone

The **Time** column is left out to save space. Everything else works the same.

![The history on a phone, showing only backups.](../img/10a-status/phone-history.webp)
