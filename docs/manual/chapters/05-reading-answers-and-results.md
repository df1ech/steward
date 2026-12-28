# Reading answers and results

Claude's answers contain more than text. You also see the commands that Claude ran, the files it changed, diagrams, pictures and files to download. This chapter explains what is on the screen and what you can do with it.

## Reading a chat

![The end of a chat, with one short question and its answer.](../img/05a-reading/layout.webp)

1. **Your message** has a grey background and is on the right.
2. **Claude's answer** is on the left, without a background.
3. **The time.** Messages from another day also have a date. Hover over it for the full date and time.
4. **The model** that answered, and its effort.
5. **The buttons** for this answer; see [Buttons under messages](#buttons-under-messages).
6. **The turn line**: how long the work took, how much text Claude wrote (in tokens, small pieces of text) and what it would have cost at the prices of the API. You do not pay this amount. The local model shows no cost.

One message of yours and all the work that follows from it is called a *turn*.

Small grey lines are notices from Steward, for example about permissions. A long message of your own is folded; click **Show more** or **Show less**. It also has a **Copy** button.

| You see | What you can do |
|---|---|
| An error message | Click **🐞 Report this**. A new chat opens with a description of the state of this chat, with secrets masked. Complete the message and send it yourself. |
| An interrupted answer | Click **▶ Continue**, if it is shown, to let Claude carry on. |
| **This chat is big** | The chat has used more than 10 million tokens or has been summarised three times. Click **🤝 Make handoff** to continue in a fresh chat, or close the notice with ×. |

### Following a running answer

The chat follows new text by itself. Scroll up and it stays where you are. The button **↓** then takes you to the latest message; a number shows how many messages have been added in the meantime.

### Finding something in a chat

- **Outline**: click **⋯** at the top and then **☰ Outline of this chat** for a list of your own messages. Click one to go there. The list holds the newest 1,000 messages; ✎ means that something was changed in that turn.
- **Find**: press <kbd>Ctrl</kbd>+<kbd>F</kbd> and type at least two characters. Steward also searches older messages and folded parts. If a hit is in a collapsed message, or in hidden lines of a diff or of output, that part opens.

Both are shown in [Finding your way in a chat](03-managing-chats.md#finding-your-way-in-a-chat). To search in all chats at once, see [Searching](03-managing-chats.md#searching).

### On the phone

The layout is the same, with less detail. **Outline** and **Find** are in the **⋯** menu; the outline closes when you choose a message.

![A chat on the phone, scrolled up.](../img/05c-reading-phone/jump-phone.webp)

1. Your message.
2. A closed work block.
3. The button to the latest message.

## Work blocks

Everything that Claude does between your message and its answer is in a *work block*. During the work you see **Working…** with the current action and a clock. On a computer the block is open while Claude works; when the answer comes, it folds.

![A closed work block. A failed command stays visible in red.](../img/05a-reading/work-closed.webp)

The title tells you how long the work took and what was done. Click the title to open or close the block. Click a red line to go to the action that failed. A failed action is not always a problem: Claude often finds another way.

![An open work block at full height, in the Detailed view.](../img/05a-reading/work-open.webp)

1. **The title.** Click it to fold the block.
2. **⤢** shows the whole block instead of a scrolling window. **⤡** goes back.
3. **Thinking**: what Claude considered. Click it to read it. Only visible in the **Detailed** view.
4. **The state** of an action: a spinner (running), ✓ (done), ✗ (failed) or – (no result).
5. **A summary** of the result.
6. **The duration.**
7. **📄** opens the file. Administrators only.
8. **The contents of a file** that Claude read, with line numbers.
9. **Search results**, grouped per file.

The name between brackets is the machine on which the action ran. **[Steward]** is the machine on which Steward itself runs. The grey lines tell you why Steward allowed the action; see [chapter 6](06-permissions-and-safety.md).

### Opening an action

Click an action to see the exact command and its output.

- Long output shows the first 20 lines. **Show all … lines** shows the rest.
- **↔** wraps long lines or puts them back on one line.
- **Copy** copies the output.
- **… (truncated)** means that Steward did not keep all of the output.
- **✎ Files changed by this command** lists files that a command changed on the way, with the lines added and removed in the files shown. It shows at most 10 files; a line below says how many more there are.

How much you see depends on the view: **Compact** hides the work blocks, **Normal** hides the thinking and **Detailed** shows everything. See [View](04-writing-messages.md#model-effort-view-and-tools). To see the actions as separate rows without blocks, turn off [Collapse turns](08-settings.md#collapse-turns) in the settings.

### Assistants and the Tasks panel

For larger jobs Claude can start *sub-agents*: assistants that each do a part of the work. It can also run a command in the background and keep a to-do list. All of this is in the **Tasks** panel. Open it with the **Tasks** button at the top or with <kbd>Alt</kbd>+<kbd>T</kbd>. The button is there when there is something to show; its ring fills up as the to-do list progresses.

![An assistant in the work block and the Tasks panel on the right.](../img/05a-reading/team.webp)

1. **A sub-agent** in the work block. Click the row to open the panel.
2. **Claude's to-do list**: ☑ done, ◐ in progress, ☐ still to do.
3. **✕** stops one task. The rest of the turn goes on.

For each task you see its state and time, and for a sub-agent also its tokens and number of actions. When you stop the turn with **Ctrl-C**, a background task may keep running. Steward tells you so; stop it in this panel.

### On the phone

Blocks stay closed on the phone, also during the work. Machine names and the counts in the title are hidden. The **Tasks** button is in the **⋯** menu.

![An open work block on the phone.](../img/05c-reading-phone/work-phone.webp)
![The Tasks panel on the phone.](../img/05c-reading-phone/tasks-phone.webp)

## Text, code, diagrams and pictures

Wide tables scroll sideways. Links to websites open in a new tab. Coloured boxes such as **Note**, **Tip** and **Warning** mark what matters.

### Code

![Two code blocks; only commands have a Run button.](../img/05a-reading/code.webp)

1. **Run** asks Claude to run the command. It is sent as a message in this chat. A window with the command and the machine asks you to confirm first.
2. **Copy** copies the whole block.

The small ⧉ after a piece of code in a sentence copies only that piece.

### Diagrams

![A diagram that Claude drew.](../img/05a-reading/diagram.webp)

1. **Source** shows the text behind the diagram; **Diagram** goes back to the drawing.
2. **⛶** shows the diagram on the full screen.

If a diagram contains an error, you read **This diagram could not be drawn; the source is shown.** Ask Claude to correct it. Steward draws at most 10 diagrams per message.

### Pictures

Click a picture to enlarge it.

![An enlarged picture.](../img/05a-reading/lightbox.webp)

| You want to | On a computer |
|---|---|
| Zoom, up to 8 times | Scroll wheel, or <kbd>+</kbd> and <kbd>-</kbd>; <kbd>0</kbd> resets |
| Move the picture | Drag |
| See the next or previous picture | <kbd>→</kbd> and <kbd>←</kbd>, or ‹ and › |
| Open the picture in its own tab | **Open original** |
| Close | <kbd>Esc</kbd> or ✕ |

### The file viewer

> **Administrators only:** Ordinary users cannot open files.

Click a full file path in an answer, or 📄 in a work block.

![A configuration file in the file viewer.](../img/05a-reading/viewer.webp)

You can look but not change anything. **↑ Up one folder** shows the folder in which the file is, **Copy path** and **Copy contents** copy to the clipboard. The viewer also shows folders and pictures. It has limits:

- Only folders that the configuration allows; see [chapter 14](14-configuration-reference.md).
- The first 1 MB of a text file, pictures up to 8 MB and 2,000 items per folder.
- No files with passwords or keys, and no raw output of Claude Code (its transcripts, results of commands, history and pasted text), because secrets can be in it: **This file contains secrets and is not shown here.**

### On the phone

Enlarge a picture with two fingers or a double tap. Swipe sideways for the next picture and down to close.

![A diagram on the phone.](../img/05c-reading-phone/diagram-phone.webp)

## Buttons under messages

| Button | Under | What it does |
|---|---|---|
| **⟲ Rewind** | your message | Goes back to before this message. |
| **↳ Fork** | your message | Makes a new chat with everything before this message. The message itself goes into the input box. |
| **↳ Fork** | an answer | Makes a new chat with everything up to and including this answer. |
| **✔ Check** | an answer | Asks for a second opinion on the answer. |
| **🐞 Report bug** | an answer | Starts a report about this answer. Only there when an issue tracker is connected; see [Reporting a bug or requesting a feature](12-terminal-local-model-and-developer-tools.md#reporting-a-bug-or-requesting-a-feature). |
| **Copy the whole answer** | an answer | Copies the complete text. |

Rewind and fork do not work while Claude is busy, or in a chat with the local model. Messages that are only a command, such as `/compact`, do not have these buttons.

### Fork: try another way

A fork is a copy of the chat up to a certain point. Use it to try something else without losing the original. The new chat has the same title with ↳ in front of it. It opens at once, unless you went to another chat in the meantime: then a notice with **Open chat** appears, and the text waits in the new chat as a draft. The original does not change. If the original was on **Everything free**, the fork starts on **Strict**. See [Forks and the fork tree](03-managing-chats.md#forks-and-the-fork-tree).

### Check: a second opinion

Click **✔ Check**. Claude reads the answer again with a critical eye, without carrying out anything. The result appears below the answer: **✔ Correct**, **◐ Partly correct**, **✘ Wrong** or **? Unsure**. Click it to read why. The result is saved with the chat. A check counts towards your usage.

![A check that found one doubtful claim.](../img/05a-reading/check.webp)

> **Note:** The check is also done by Claude and can be wrong. For something important, verify it yourself.

### Rewind: back to an earlier point

Rewind removes your message and everything after it. Your message returns to the input box, so that you can change it and send it again.

![Rewinding a chat in which Claude changed two files.](../img/05b-changes/rewind.webp)

1. **Also put … file(s) back**: tick this to undo Claude's file changes too. It is off at first. The box is only there when files were changed.
2. **The files**, with what will happen to each. A file that Claude created is deleted.
3. **Net diff since here** shows all changes together; see [below](#file-changes).

Then click **Rewind**, or **Cancel** to leave everything as it is.

> **Warning:** Commands are not undone. If Claude restarted a service or deleted something with a command, that stays so after a rewind. Only files that Claude changed with its own editing tools, on the machine on which Steward runs, can be put back.

Good to know about putting files back:

- By default Steward keeps the old contents for 30 days, for files up to 1 MB. It never keeps files with secrets.
- Steward first saves the present contents.
- "⚠ changed since Claude last wrote it" behind a file means that you or a command changed it later. Those changes will be lost.
- If a file cannot be put back, the chat is not rewound, and the message names the file.
- The window closes when you go to another chat.
- It does not work in **Plan first**, or for a file that a rule makes read-only.
- It needs the administrator role. If an ordinary user ticks the box, Steward answers **This needs the admin role.** and does not rewind. Without the tick, the rewind works.

### On the phone

The buttons under an answer are behind **⋯**. The buttons under your own message are always visible.

![The buttons for an answer.](../img/05c-reading-phone/answer-menu-phone.webp)
![The rewind window.](../img/05b-changes/rewind-phone.webp)

## File changes

### Reading a diff

A *diff* shows what changed in a file. Click an edit in a work block to open it.

![A diff with one comment, while a second comment is being added.](../img/05b-changes/diff.webp)

1. **The count**: lines added (green) and removed (red).
2. **Changed lines.** Green with + is new, red with − is gone. If only part of a line changed, those words are marked. Click **… unchanged lines …** to see the lines in between.
3. **The box for a comment.**
4. **💬 Comment on lines** turns commenting on.
5. **Send … comments to Claude** collects your comments.

A long diff stops at 200 lines; click **Show … more lines** for the rest.

### Commenting on lines

1. Click **💬 Comment on lines**.
2. Click the line you mean.
3. Type your comment and press <kbd>Enter</kbd>, or click **Add**. The box is narrow, but accepts up to 2,000 characters. <kbd>Esc</kbd> or **Cancel** closes it.
4. Repeat this for other lines, up to 100 comments.
5. Click **Send … comments to Claude**. The comments appear in the input box, with the file and line. Nothing has been sent yet.
6. Read the message and send it.

Comments that you have not collected yet are kept only in this browser tab.

### What has changed

Click **🕘 … changes** at the top, or **⋯** and then **🕘 What has changed**. The panel lists every action in this chat and its sub-chats that wrote something, newest first.

![The panel with one command and two changed files.](../img/05b-changes/changes.webp)

1. **↩ Restore** puts this file back as it was before the change. Administrators only.
2. Click a file to see its diff.

Steward asks for confirmation before it restores, and warns you if the file has changed again since. The present contents are saved first. If Claude replaced *all occurrences* of a text, Steward refuses when the new text is now in the file more or less often than Claude put it there; [rewind](#rewind-back-to-an-earlier-point) to that message to get the whole file back. For an old action, Steward may not know how often the text was replaced, and then asks you to confirm once more. Commands have no **↩ Restore** button.

If a change log is set up, the panel also has a **Change log** section. **↶ Undo** there only puts a request in the input box; Claude undoes the change after you send it.

> **Note:** The list is on the safe side. If Steward is not sure that a command only reads, it counts it as a change.

### Net diff

The *net diff* shows the end result of a chat: each file once, with all changes added up. Open it with **Net diff since here** in the rewind window. The top line gives the number of files, messages and the cost at API prices.

![The net result for two files.](../img/05b-changes/net-diff.webp)

Click a file to open it. Some files have a remark instead of a diff, for example because they contain secrets or because the old contents are older than the period that Steward keeps them (30 days by default). The window shows at most 200 files.

### On the phone

The **🕘 … changes** button is in the **⋯** menu. Diffs have no line numbers on the phone.

![What has changed, on the phone.](../img/05b-changes/changes-phone.webp)

## Files and tasks from Claude

### Downloading a file

Ask Claude to give you a file, for example "make a package of the configuration files and let me download it". A card appears in the chat.

![A file that is ready to download.](../img/05a-reading/offered.webp)

Click **⬇ Download**. The long code is the *SHA-256*, a fingerprint with which you can check that a file arrived undamaged; ⧉ copies it. **Name on the server** appears when the file has another name there. **⚠️ Content not checked for passwords and keys** appears for an archive or a binary file: Steward cannot look inside it, so check it yourself before you share it.

A file can be up to 200 MB, unless your administrator chose another limit, and a chat can hold 50 files. Steward refuses files that look like passwords or keys. The files disappear when you delete the chat.

### A proposed task

If you ask for something that should happen regularly, Claude can propose a scheduled task.

![Claude proposes a check on working days.](../img/05a-reading/task-card.webp)

Check the time, the permission level and the assignment. Click **💾 Save scheduled task** to save it or **Dismiss** to refuse. Nothing is scheduled until you click. Only administrators can save a task. See [Letting Claude propose a task](09-notifications-and-scheduled-tasks.md#letting-claude-propose-a-task).

### On the phone

The cards work in the same way.

![A download on the phone.](../img/05c-reading-phone/offered-phone.webp)

## Status, usage and a full context

The lines above the chat show what Claude is doing and how much you have used.

![The status and usage lines.](../img/05a-reading/status.webp)

| Nr | On screen | Meaning |
|---|---|---|
| 1 | **Ready** | What is happening now: ready, working, waiting for your approval or an error. During the work you also see the action, a clock and the number of lines changed. |
| 2 | **Chat** | All tokens that this chat has used so far. |
| 3 | **Context** | How much Claude is remembering now, and the point at which the context counts as full. Click it for details. |
| 4 | **5-hour limit** | How much of your subscription's 5-hour limit is used, and when it is renewed. |
| 5 | **Week** | The same for the weekly limit. |
| 6 | **API value** | What this chat would have cost at API prices. **not billed**: it is part of your subscription. |
| 7 | The month, here **December** | The same for all chats since the first of the month. |
| 8 | The bars **5h** and **wk** | The two limits as a picture. The small line shows how much of the period has passed. If the bar is past the line, you are using your limit faster than the time goes by. |
| 9 | **⟳** and a time | When the limits were last read. Click to read them again. |

You may also see:

- **fresh chat pays off**: the context is above 80,000 tokens. A new chat is cheaper for a new subject.
- **at this pace used up at …**: when the limit will be reached if you go on like this.
- **~** before a percentage: an estimate, because there is no recent measurement.
- **Another colour** for a limit: from 70% it is high, from 90% it is nearly used up.
- **not available**: Steward could not read the limits.

The limits belong to the Claude subscription. All users of this Steward share them. [Chapter 10](10-status-and-usage.md#session-and-weekly-limits) has more about them.

### The context window

The *context* is everything that Claude has in mind for its next answer: your messages, its answers and the output of commands. Click **Context** or press <kbd>Alt</kbd>+<kbd>X</kbd> for the details.

![The context card.](../img/05a-reading/context.webp)

- **From the cache**: read before and kept ready. This counts for much less.
- **New in the cache**: read for the first time and kept for the next step.
- **New**: read without being kept.

The small **?** opens [the Help](02-getting-started.md#the-built-in-help) at this section, in a new tab. The figures are those of Claude's latest answer. In a new chat the card is empty until the first answer.

### When the context is full

When the context passes the limit, normally 120,000 tokens, this window appears after the answer. In this example the limit was set lower.

![The question when the context is full.](../img/05a-reading/full.webp)

| Button | What happens |
|---|---|
| **🤝 Make handoff** | Claude writes a note and you continue in a fresh chat. Best for a new part of the work. |
| **🗜 Compact** | Claude summarises the chat and goes on in the same chat. Details may be lost. |
| **➡ Continue this time** | Nothing changes now. |
| **⏱ Postpone +60k** | Asks again after another 60,000 tokens. |
| **🚫 Ignore** | Does not ask again in this chat. Confirm with **Yes, ignore**. |

The same buttons are in the chat itself, in case you close the window. If you simply send a new message, the question disappears. You choose what should happen in future with **When full**; see [chapter 4](04-writing-messages.md#model-effort-view-and-tools). An administrator can change [the limit](08-settings.md#the-when-full-threshold) in the settings.

### The log

Click **Log: literal output** below the chat, or press <kbd>Alt</kbd>+<kbd>L</kbd>. The log shows every command with its unaltered output, time and machine. It holds the last 500 lines.

![The log with the output of three commands.](../img/05a-reading/log.webp)

### On the phone

All numbers are in one line: the state, the context and both limits. Tap the line to open or close the full list. The line disappears while the keyboard is open.

![The full list on the phone.](../img/05c-reading-phone/status-phone.webp)
![The question about a full context on the phone.](../img/05c-reading-phone/full-phone.webp)

## Export and print

You can save a chat as a text file or on paper.

- **⋯** and then **⬇ Export (Markdown)**, or <kbd>Alt</kbd>+<kbd>E</kbd>: downloads a Markdown file. Markdown is plain text with simple marks for headings and lists; any text editor can open it.
- **⋯** and then **🖨 Print or PDF**: opens the print window of your browser. Choose "Save as PDF" there to make a PDF.

Both contain the title, your messages, Claude's answers, the notices and one line for each action. They do not contain Claude's thinking, the output of commands or the texts of sub-agents. Recognised passwords and keys are masked.

> **Tip:** Still read an export before you share it. Steward cannot recognise every secret. See also [Exporting, printing and sharing](03-managing-chats.md#exporting-printing-and-sharing).

### On the phone

Both choices are in the **⋯** menu. **☀ Screen stays on while Claude works** is there too, if your browser supports it. It keeps this phone from going to sleep during a task.

![The menu of a chat on the phone.](../img/05c-reading-phone/actions-phone.webp)
