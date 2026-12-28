# Permissions and safety

Claude can work on real machines. This chapter shows how you decide what it may do: with a permission level per chat, with answers to single questions, and with rules for machines you trust. You also learn how to stop Claude, and how to go back when a change was wrong.

## Permission levels

Every chat has a permission level. It decides which actions run at once and which wait for you. The level is the list at the top of the chat.

![The top of a chat: the permission level, a rule for this chat and a fixed rule.](../img/06b-access/rules.webp)

1. The permission level of this chat.
2. Machines that are free, or free for reading, in this chat only. See [Rules for a machine](#rules-for-a-machine).
3. Machines that are free in all chats.

| Level | Meaning | Use it for |
|---|---|---|
| **Plan first** | Claude looks and writes a plan. It changes nothing until you approve the plan. | Work that you want to think over first. |
| **Strict** | Every action asks. | A machine or a task you do not know well. |
| **Reading free** | Actions on Steward's own machine that only read run without asking. The rest asks. | Everyday work. |
| **Everything free** | Nothing asks. | A task you fully trust, for as long as it lasts. |

This table shows what happens to an action when no rule applies.

| Action | Plan first | Strict | Reading free | Everything free |
|---|---|---|---|---|
| Read a file or run a read-only command on Steward's own machine | runs | asks | runs | runs |
| Read the keys and tokens that the system hands to Steward | asks | asks | asks | runs |
| Search the web | runs | asks | runs | runs |
| Open a web page | asks | asks | asks | runs |
| Any command on another machine, also one that only reads | asks | asks | asks | runs |
| Change a file with the edit tools | refused | asks | asks | runs |
| A command that writes or changes something | asks | asks | asks | runs |
| A target Steward is not certain of | asks | asks | asks | runs |
| A change to Steward's own state (its database, keys and settings) | asks or refused | asks | asks | runs |
| A question from Claude to you | waits for you | waits for you | waits for you | waits for you |
| A finished plan | waits for you | – | – | – |

> **Note:** **Reading free** is about reading on the machine where Steward runs. A command that Claude sends to another machine always asks, even a harmless look at the disk space. Give that machine a rule if the questions become too many.

Steward is careful about what counts as reading. A command that uses administrator rights (`sudo`), writes its output to a file, or contains another command inside it is never "reading", even if it looks harmless. The same goes for a command that reaches the keys of the service in `/run/credentials`, also through a link, a wildcard or a search in a folder above it, and for `journalctl` with `-M` or `-H`, which reads the log of another machine.

Some harmless internal steps of Claude never ask, at any level: its own task list, the status of a work plan, offering you a file, and proposing a scheduled task (you still confirm that one yourself). The local model does not have these tools of Steward.

One question comes at every level, also on **Everything free**: whether Claude may [load a large skill](#loading-a-large-skill). Browser actions that go beyond viewing a page are refused unless the administrator has allowed them.

### Changing the level

To change the level, choose another one in the list. It works immediately, also while Claude is busy. A line in the chat, such as "Permission level: read-only actions free", records the change.

- <kbd>Alt</kbd>+<kbd>P</kbd> switches between **Plan first** and **Strict**.
- Choosing **Strict** also clears the rules of this chat. Fixed rules stay.
- **Everything free** is only in the list after an administrator turned it on; see [Without questions](08-settings.md#without-questions). It is off on a new installation.
- Choosing **Everything free** first shows a warning that names machines on which Claude then has full rights. After you confirm, permission questions that are open in this chat are allowed at once. A plan or a question from Claude keeps waiting for you.
- In the main chat of a running [work plan](07-work-plans.md), the new level also applies to the items that are running. A stricter level also applies to the items that are finished, because a background task may still run there. For **Everything free**, the warning names the plan, its running items and the number of open questions that will be allowed.

Whatever runs without a question leaves a line "Allowed without asking (…)" with the reason, so you can always see afterwards what happened.

The level for new chats is set under [Chat defaults](08-settings.md#chat-defaults). You can choose **Strict** or **Reading free** there. **Everything free** is a choice you make per chat; it cannot be the default.

> **Note:** A message that waited in the queue, or that you planned for later, runs at the lowest of two levels: the one when you wrote it and the one when it is sent.

> **Note:** If the level or the rules of a chat were changed in the database by something other than Steward, they no longer count. The chat asks everything again, and a ⚠ line tells you so.

A person with the `user` role can choose **Plan first**, **Strict** and **Reading free**. **Everything free** is not in their list.

### On the phone

The level is at the top of the chat, next to **■ Stop**. Rules do not fit there. Tap **⋯** to find them under "Permissions in this chat", together with the level. There, "allowed" with a green dot is a rule for this chat and "fixed" with a blue dot is a rule for all chats.

![The ⋯ menu on the phone, with the level, the rule of this chat and the fixed rule.](../img/06b-access/rules-phone.webp)

## The permission window

When an action needs your approval, Claude waits and Steward opens the window **Permission requested**. Requests from your other chats appear here too; the title of that chat is then behind the description.

![The permission window for a command that restarts a service on the web server.](../img/06a-permissions/window.webp)

1. The machine on which the action happens.
2. What Claude says it is doing. After "Claude says:" are Claude's own words, not a check by Steward. For a fork, the name of the fork is added.
3. The real command, in full. Judge this, not the description.
4. **Deny with reason…**: type why, up to 500 characters, and press <kbd>Enter</kbd> or choose **Deny**. Claude reads your reason and can try something better.
5. **Deny**: the action does not run. Claude carries on without it, or asks what you want.
6. **Allow**: this action runs, once.
7. **↩ Allow + rollback point first**: Steward first makes a way back and then runs the action. The text between brackets says what is saved. See [Rollback points](#rollback-points).
8. **Always allow on … (this chat)**: from now on, everything on this machine runs without asking, in this chat only.
9. **Always allow on … (all chats)**: the same for all chats, also new ones and scheduled tasks. Steward asks for confirmation first.
10. **Allow everything in this chat (full auto)**: the chat goes to **Everything free**. In a running work plan the button reads **Allow everything in the whole work plan (every item, full auto)**. If you choose it for a request of an item, it applies to all items; the main chat keeps its own level.
11. The number of requests that wait behind this one.
12. **🐞 Report this**: opens a new chat with a description of the current state attached, so that you can report a problem. Nothing is sent by itself. The request returns after you send your report.

In the main chat of a work plan there is one more button, **Later**. It puts the window of a sub-chat aside and answers nothing. The request stays in the list above the input box; see [Answering for the items](07-work-plans.md#answering-for-the-items).

The small **?** at the top right opens [the Help](02-getting-started.md#the-built-in-help) at this section, in a new tab. It does not answer the request.

Buttons 8 and 10 must be held for 1.5 seconds. A short tap only shows "Hold the button for 1.5 seconds to confirm." If you let go, move away or scroll the window itself, nothing happens. New text in the chat behind the window does not disturb you.

The window protects you against accidents in more ways:

- The buttons work only after the request has been on screen for half a second. A click meant for something else does not answer it.
- Only the mouse or your finger works. The keyboard cannot allow anything, and <kbd>Escape</kbd> does not answer.
- If someone answers the same request on another device, the window disappears by itself.
- A request without an answer is denied after 24 hours.
- Characters that you normally cannot see are written out, for example `⟨U+202E⟩`, in commands, file changes and plans. Such a character can hide or reorder text. Deny the request if you do not know why it is there.

### Changes to files

When Claude wants to change a file, the window shows the difference: red lines go, green lines come. Read them before you allow the change. **(CRLF)** after the file name means that the file has Windows line ends.

![A request to change a file, with the old and new lines.](../img/06a-permissions/diff.webp)

### Allowing one kind of command

For a single read-only command on one known machine, there is an extra button. It allows commands that begin with the same words, in this chat, and only as long as they do nothing but read.

![The extra button that allows one kind of command on the web server.](../img/06a-permissions/prefix.webp)

1. **Always allow "…" on … (this chat, read-only)**. When you choose it, you can make the beginning longer or shorter, in whole words and up to six. A shorter beginning allows more commands.

This is the smallest standing permission, so prefer it to the wider ones. The button is missing when the command writes something, uses administrator rights, combines several commands, or when the machine already has a read-only rule.

There is no list of these small rules on the screen. They end when you choose **Strict** or clear the rules of the chat.

### Loading a large skill

A skill is a written procedure that Claude can load. Its whole text then stays in the chat and goes along in every later turn. Some skills are very large: `claude-api` takes about 54,000 tokens.

So before Claude loads a skill of more than 10,000 tokens, Steward asks **Load this large skill?** and shows the size. It asks at every permission level, also on **Everything free**. Smaller skills follow the permission level.

1. **Do not load**: Claude hears that the skill is too large and looks up only what it needs. You can add a reason.
2. **Load**: this time only.
3. **Always load in this chat**: no more questions about this skill in this chat. Choosing **Strict** or clearing the rules of the chat ends this.

The size is an estimate. Steward measures it each time a skill is loaded. A skill whose size is unknown loads without this question; the next time Steward knows the size. If you type `/` and the name of the skill yourself, Steward does not ask.

Where nobody can answer, Steward does not wait but refuses: in an item of an unattended work plan, in a scheduled task, and in a chat with **🌙 Decide when full** on. A work plan can name the skills that an item may load; see [The items](07-work-plans.md#the-items).

> **Administrators only:** Change the limit with `skill_ask_tokens`; see [Limits](14-configuration-reference.md#limits).

### On the phone

The window is the same, with all buttons below each other. Scroll inside it if a long command pushes the buttons down. Long lines of a file change wrap, so you do not have to scroll sideways. To use **Always allow on … (this chat)** or **Allow everything in this chat (full auto)**, keep your finger on the button; a tap shows the hint under the buttons.

![The permission window on the phone.](../img/06a-permissions/window-phone.webp)
![After a short tap: the hint to hold the button.](../img/06a-permissions/hold-phone.webp)

Your phone can also show a request as a notification. For a few short, read-only actions you can answer in the notification itself; see [Notifications on your devices](09-notifications-and-scheduled-tasks.md#notifications-on-your-devices).

## Which machine it is about

Steward reads the machine from the command itself, not from what Claude says about it. It compares names and addresses in the command with a list of known machines that the administrator maintains. The machine that Steward runs on is called **Steward**. If a command touches more machines, all of them are named.

### When the target is uncertain

Sometimes Steward cannot be sure where a command ends up. The window then shows what it did find, for example an address that is not in the list, or a short explanation.

![A request for an address that is not in the list. The buttons that make a rule are missing.](../img/06a-permissions/uncertain.webp)

A target is uncertain when, for example:

- the machine is not in the list, or is on the internet;
- the name or the command is in a variable or comes from another program;
- the command starts a script that Steward cannot read;
- options send the connection somewhere else, or a setting in front of the command may change the target;
- `git push`, `git pull` or `git fetch` goes to a remote that Steward cannot find in the settings of the repository. If it can, the action counts for the machine of that remote;
- the command gets something from the internet and runs it, or sends something away, such as `npx` or `sendmail`;
- Claude uses a tool that does not show what it touches;
- the command is too complicated to follow.

An uncertain target never gets a rule. So the **Always allow** buttons are missing, and it asks every time, at every level except **Everything free**. If you do not understand the command, deny it and ask Claude to write it more simply.

> **Administrators only:** Add machines you use often to the machine list, so that Steward recognises them. See [Configuration reference](14-configuration-reference.md).

### Steward's own state

Some files decide what Claude may do and where a command ends up. Someone who changes them can change the permissions themselves:

- Steward's database, its connections, and the settings it writes for Claude;
- Claude's own program and settings;
- the startup files of the shell, such as `~/.bashrc`, and the copies of the shell that Claude Code keeps;
- `~/.ssh/config` and `~/.ssh/known_hosts`;
- the files that the administrator named in `paths.target_vars`.

For a change to these files, the window names **Steward's own state** instead of a machine. It does the same when a command only reads the keys of the service. No rule ever covers it, not even a rule for the machine Steward. Only **Everything free** lets such an action through without a question.

### On the phone

The machine is directly under the title of the window, in colour. When the target is uncertain, the buttons that make a rule are missing here too.

![An uncertain target on the phone.](../img/06a-permissions/uncertain-phone.webp)

## Rules for a machine

A rule frees a machine so that you are not asked for every step.

| Rule | Made with | Works in | Where you see it |
|---|---|---|---|
| Free, this chat | **Always allow on … (this chat)**, or the start window of a [work plan](07-work-plans.md#starting-a-work-plan) | this chat | green button **allowed: …** |
| Read-only, this chat | the start window of a work plan | this chat | green button **read-only: …** |
| Fixed, all chats | **Always allow on … (all chats)** | all chats, new chats and scheduled tasks, but not in the chats of an account with the role `user` | blue button **fixed: …** |
| One kind of command | **Always allow "…" on …** | this chat | not shown |

If one action touches several machines, all of them must be free. In **Plan first**, a rule frees nothing.

**To clear the rules of a chat**, choose the green button at the top of the chat and confirm "Clear the rules? Claude will ask for permission on these machines again." This also removes the rules for one kind of command. If there is no green button, choose **Strict** in the list of levels: that clears them too.

**To remove a fixed rule**, choose the blue button. It opens the settings page, where **Remove from list** removes the rule for that machine; see [Passkeys and fixed rules](08-settings.md#passkeys-and-fixed-rules).

> **Warning:** A fixed rule also applies at night, in tasks that nobody watches. Use it only for a machine that you could lose without harm, such as a test machine.

A person with the `user` role cannot make rules that free a whole machine. The fixed rules do not count in their chats, and they do not see them.

### On the phone

Tap **⋯** at the top of the chat. The rules are at the top of the menu; tap one to clear or to open it, as described above.

![Rules in the ⋯ menu on the phone.](../img/06b-access/rules-phone.webp)

## Approving a plan

In **Plan first**, Claude investigates and then presents its plan. The window asks "Plan ready: do you want it carried out?"

![A plan that waits for your decision.](../img/06a-permissions/plan.webp)

1. **Revise plan**: Claude stays in plan mode. The cursor goes to the message box; type what should be different.
2. **Run the plan**: Claude starts, and the chat goes to **Strict**. So you approve each step.
3. **Run, everything allowed**: Claude starts, and the chat goes to **Everything free**. Hold the button for 1.5 seconds. In a running work plan it also applies to every item.

**🐞 Report this** works as in the permission window. The **?** opens the Help at this section.

This is a plan inside one chat. For larger work, divided into steps that each get their own chat, use a [work plan](07-work-plans.md).

A person with the `user` role has **Revise plan** and **Run the plan** only.

### On the phone

The plan and the buttons are below each other. Scroll in the window to read a long plan to the end before you decide.

![A plan on the phone.](../img/06a-permissions/plan-phone.webp)

## Questions from Claude

Sometimes Claude needs a choice from you. It then shows a card, **Claude asks you**, with one or more questions. The permission level makes no difference: only you can answer.

![Two questions: one choice in the first, several in the second.](../img/06a-permissions/ask.webp)

1. In this question you choose one answer. Another choice replaces it.
2. In this question you can choose several answers.
3. **Other…**: type your own answer, up to 2,000 characters. Where only one answer is possible, it replaces your choice. If you choose an option afterwards, your text stays in the field, dimmed, and does not count until you type in it again.
4. **Skip**: you answer nothing. Claude carries on without the answer, or asks in ordinary text.
5. **Answer**: sends all answers. The button works when every question has an answer.

These cards do not appear in the items of a work plan, in scheduled tasks, in a chat with **🌙 Decide when full** on, or with the [local model](12-terminal-local-model-and-developer-tools.md#chatting-with-the-local-model). Nobody may be there to answer, so Claude has to decide itself or ask in text.

### On the phone

The card fills most of the screen. Scroll down in it to reach the last question, **Skip** and **Answer**.

![A question card on the phone; the buttons are further down.](../img/06a-permissions/ask-phone.webp)

## Everything that waits for you

The bell 🔔 collects everything that waits for you, from all your chats. On most pages it is in the bar at the top. On the chat page it appears at the right edge of the screen when something waits. The number says how many things wait. [The bell and the marks in Steward](09-notifications-and-scheduled-tasks.md#the-bell-and-the-marks-in-steward) explains the other marks and the number on the app icon.

![The bell panel with a permission request and a plan.](../img/06b-access/bell.webp)

1. The chat, and what it waits for.
2. The real command, or the plan.
3. What Claude says about it.
4. **Open chat →** opens the chat, with the full window and all its buttons. For an item of a work plan it is **Open sub-chat →**.
5. **✅ Allow** and **⛔ Deny** answer directly. **✅ Allow** is always once only. For a plan it means **Run the plan**.
6. ✕ closes the panel. <kbd>Escape</kbd> or a click next to it does the same.

If nothing waits, the panel says "Nothing is waiting for you."

- A long action is not shown completely. The panel then says "Not shown in full here: open the chat to allow this." and offers only **⛔ Deny**.
- A question from Claude can only be denied here. Open the chat to answer it.
- When a chat is full, the panel shows the choices for that:

| Button | What it does |
|---|---|
| **🤝 Make handoff** | Continues in a new chat with a summary. |
| **🗜 Compact** | Summarises this chat, so that there is room again. |
| **➡ Continue this time** | Goes on once, without making room. |
| **⏱ Postpone +60k** | Asks again after 60,000 more tokens. |
| **🚫 Ignore** | Stops asking in this chat. You confirm this first. |

[Status, usage and a full context](05-reading-answers-and-results.md#status-usage-and-a-full-context) explains when to choose which.

A chat also has its own bell at the top when something waits in that chat or its sub-chats. You only see things from chats that you may see.

### On the phone

Tap the bell at the top of a page. In a chat you only see the bell of that chat, because the general bell would cover the text; open another page, such as **Work plans**, to see everything. The panel fills the width of the screen. The buttons are the same.

![The bell panel on the phone.](../img/06b-access/bell-phone.webp)

## Rollback points

A rollback point is a copy made just before an action, so that you can go back. Choose **↩ Allow + rollback point first** in the permission window. The button is there only for actions that change something, and only when Steward can make a copy. It is missing for a command that destroys a virtual machine or container, or puts one back to an earlier state: the copy would disappear with it.

| What the action touches | What Steward saves |
|---|---|
| A virtual machine or container on the hypervisor (the machine that runs the others) | A snapshot: the whole machine as it is now. |
| A firewall that is set up for it | A copy of its configuration; kept for 30 days by default. |
| A machine for which certain files are configured | A copy of those files, on that machine itself. By default at most 200 MB, kept for 30 days. Databases inside a folder are left out. |
| Files on Steward's own machine | A copy of the files: at most 20 files of up to 50 MB each. |
| A new file | Nothing to copy; going back is removing the file. |

A line in the chat records the copy and the command that restores it.

![The rollback point in the chat, with the command to go back.](../img/06c-rollback/rollback.webp)

If the rollback point cannot be made, the action does **not** run. The chat then says "↩ No rollback point (…): action not run", with the reason.

**To go back**, ask Claude in the same chat: "Restore the rollback point you made before restarting nginx." Claude proposes the restore command and Steward asks your permission, as for any action. You can also run the command yourself. If the line in the chat does not show the command, look in the change log on the server, where every rollback point is written too.

> **Warning:** Restoring a snapshot puts back the *whole* machine. Everything that changed since then, also by others, is lost.

To undo changes that Claude made to files, there is also a simpler way: see [File changes](05-reading-answers-and-results.md#file-changes).

### On the phone

The button is in the permission window, under **Allow**. The line with the rollback point is in the chat, as on a computer.

![A rollback point in a chat on the phone.](../img/06c-rollback/rollback-phone.webp)

## Stopping Claude

**To stop the current work**, choose **Ctrl-C** at the top of the chat, or press <kbd>Ctrl</kbd>+<kbd>C</kbd> with no text selected. On the phone the button is **■ Stop**. Stopping also empties the queue and denies the open requests of this chat; see [Sending while Claude works](04-writing-messages.md#sending-while-claude-works).

**The emergency brake** is a message. Type `stop`, `wait` or `halt` and send it while Claude works. An ordinary message would wait its turn; this one stops Claude at once. `stop it`, `please stop` and an angry "what are you doing" work too, and so do `no`, `cancel`, `abort` and `hold on` as the whole message. The word must stand alone or nearly alone: "stop the container" is an ordinary task. The brake also works when only an assistant of Claude still asks for permission.

![Claude was stopped with a message and now waits for you.](../img/06b-access/brake.webp)

After the brake:

- the chat says "⛔ Emergency brake: stopped, waiting for go", and Claude tells you briefly what it was doing;
- messages that waited in the queue are not sent. The chat shows their text, so that you can send them again;
- a message that you had already passed on to Claude but that it had not read yet is listed as "Not handled because of the stop: …";
- a task that Claude started in the background may still run. The chat then says "A background task is still running; stop it with ✕ under Tasks."; see [Files and tasks from Claude](05-reading-answers-and-results.md#files-and-tasks-from-claude).

The permission level stays as it was. Lower it as well if you do not trust the situation, before you tell Claude to go on.

> **Note:** Stopping does not undo what was already done, and a command that already runs on another machine may finish there. Ask Claude to check the state before you continue.

A running work plan has its own button, **⏹ Stop work plan**; see [Following a running plan](07-work-plans.md#following-a-running-plan).

### On the phone

Use **■ Stop** at the top, or send the word `stop`. The lines in the chat are the same.

![The emergency brake on the phone.](../img/06b-access/brake-phone.webp)

## What the role user may do

An administrator decides which role each person has; see [Memory, users and Claude configuration](11-memory-users-and-claude-configuration.md). The server checks the role with every action, so a hidden button cannot be used in another way.

| Action | Administrator | `user` |
|---|---|---|
| Answer requests in their own chats: **Deny**, **Allow**, **↩ Allow + rollback point first** | yes | yes |
| Allow one kind of read-only command in a chat | yes | yes |
| Answer questions, approve a plan with **Run the plan** | yes | yes |
| Choose **Plan first**, **Strict**, **Reading free** | yes | yes |
| Give a machine read-only access at the start of a work plan | yes | yes |
| Choose **Everything free**, or run something with everything allowed | yes | no |
| Make a rule that frees a machine, for a chat or for all chats | yes | no |
| Work in a chat that is on **Everything free** or has a free machine: send messages, allow, answer questions, steer or change a work plan | yes | no |
| In such a chat: look, stop, pause an item, deny without a reason, tidy up and fork | yes | yes |

### On the phone

The same limits apply. On the phone of a `user`, the buttons **Always allow on …** and **Allow everything …** are missing from this window; the other buttons are the same.

![The permission window for the role user, on the phone.](../img/06b-access/user-phone.webp)

## Good habits

- Start with **Reading free**. Use **Plan first** when a mistake would be expensive.
- Read the command and the machine, not only what Claude says about them.
- Deny with a reason. "Use the test machine" helps Claude more than a bare **Deny**.
- Take the smallest permission that helps: once, then one kind of command, then one machine in one chat.
- Make a rollback point before you change a machine that others use.
- Put the level back when the job is done. A chat keeps **Everything free** until you change it.
- Do not allow a request that you do not understand. Ask Claude to explain it; the action waits.
