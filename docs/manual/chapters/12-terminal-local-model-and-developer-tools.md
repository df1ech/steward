# Terminal, local model and developer tools

This chapter covers the tools around the chat: a real terminal in the browser, an AI model on your own computer, a view of changed files, bug reports, code reviews and a browser that Claude can use. Most of them are for administrators, and most appear only when the administrator has set them up.

| Tool | Where to find it | Who |
|---|---|---|
| Terminal | **☰** → **Terminal** | Administrators |
| Terminal sessions | **⌨** in the sidebar, or **⋯** → **⌨ Terminal sessions** | Administrators |
| Local model | **☰** → **🦙 Local model** | Administrators |
| Git changes | **⋯** → **🔀 Git changes** in a chat | Administrators, when folders are configured |
| Bug reports and issues | **☰** → **🐞 Report bug**, **💡 Request feature**, **📋 Forgejo issues** | Everyone, when Forgejo is configured |
| Code review | **☰** → **🔎 Code review** | Administrators, when it is configured |

## The Terminal page

The page shows Claude Code in a text window, running on the server itself. Use it for things that the chat cannot do, such as signing Claude Code in again or running a command yourself.

> **Warning:** This is a full command line under the account of Steward. The permission questions of Steward do not apply here. Claude Code asks its own questions in the terminal.

![The terminal with a question from Claude Code.](../img/12a-terminal/terminal.webp)

1. **← Back** goes to the previous page.
2. The state: **connecting...**, **connected**, **connection closed** or **no access or unreachable**. After an error, a **Reconnect** button appears next to it.
3. The menu.
4. Buttons for the numbered choices on the screen. They appear only when a question with 2 to 9 choices is waiting. One click sends the number. New buttons respond after half a second, so that a double click cannot also answer the next question.
5. Buttons for special keys.

The terminal shows a session named `claude` in *tmux*, a program that keeps a session alive on the server. When you close the tab, the work goes on. When you return, or open the page on another device, you see the same session. If the session does not exist, it is made again and Claude Code starts with its list of earlier conversations.

The page needs the programs `tmux` and `ttyd` on the server. Without them it says **no access or unreachable**; the rest of Steward works normally. See [Installation](13-installation.md). The connection also closes when your login session ends or when you are no longer an administrator.

### Keys and copying

| Button | What it does |
|---|---|
| **Esc**, **Tab** | Send that key. |
| **Ctrl-C** | Interrupts Claude or the running program. |
| **Ctrl-B** | The command key of tmux. |
| **↑** **↓** **←** **→** | The arrow keys. |
| **⇞** | Scrolls back one screen. Press **Esc** to return to typing. |
| **⇟** | Scrolls forward one screen while you are scrolling back. |
| **Copy selection** | Copies the selected text, or the whole visible screen if nothing is selected. |
| **Paste** | Pastes from the clipboard. |

With a keyboard and mouse:

- Selecting text copies it at once.
- <kbd>Ctrl</kbd>+<kbd>C</kbd> copies if text is selected, and interrupts if not. <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>C</kbd> always copies.
- <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>V</kbd> pastes. If the browser blocks the **Paste** button, use <kbd>Ctrl</kbd>+<kbd>V</kbd>.
- <kbd>Esc</kbd> goes to the terminal; on this page it does not take you back.

### On the phone

The key buttons replace the keys that a phone keyboard lacks. They are at the bottom, with the choices of a waiting question above them, so you can answer without opening the keyboard. Selecting text is awkward on a phone: **Copy selection** without a selection copies the whole screen. The help line below the buttons is left out.

![The terminal on a phone, with a button for each choice.](../img/12a-terminal/phone-terminal.webp)

## Terminal sessions as a chat

You can continue a conversation from the terminal as a normal chat. [Managing chats](03-managing-chats.md) shows where the button is; this is what the window does.

![Two terminal sessions. The second one is still in use.](../img/12a-terminal/sessions.webp)

Each entry shows the title, the time of the last change, the size and the first question. Click **Open in Steward** to turn it into a chat; your next message continues the same session. If you did that before, the button says **Open the chat**.

A session marked **still running or just used** cannot be opened, because two programs would then write to the same conversation. Quit Claude Code in the terminal and wait ten minutes.

### On the phone

Open the window with **⋯** → **⌨ Terminal sessions**. It slides over the chat; the button is below each entry.

![The terminal sessions on a phone.](../img/12a-terminal/phone-sessions.webp)

## Starting and stopping the local model

> **Administrators only:** Other users do not see the local model and cannot choose it.

A *local model* is an AI model that runs on a computer of your own instead of at Anthropic. It costs nothing per message and your text stays on your network, but it is less capable than Claude. Steward treats it as a test function: it does not start by itself, you do that by hand.

Choose **☰** → **🦙 Local model**. The dot in the menu already shows the state.

![The local model is running.](../img/12b-local/overlay.webp)

1. The state, with a coloured dot.
2. The list of models. **(text only)** means that the model cannot read images.
3. The button: **▶ Start**, **⏹ Stop** or **⇄ Switch to …**.
4. Details of the running model and its computer, refreshed every five seconds.
5. What the model may do.
6. **✕** closes the window. A click outside it or <kbd>Esc</kbd> does the same. The model keeps running.

| State | Dot | Meaning |
|---|---|---|
| **off** | grey | No model is running. |
| **loading…** | yellow | The model is starting. |
| **stopping…** | yellow | The model is stopping. |
| **runs** | green | Ready for use. |
| **error** | red | Starting or stopping failed. The reason is in the window. |
| **… unreachable** | red | The computer is off, or does not answer. The button is disabled. |

Only one model can run at a time. To change, choose another model in the list; the button becomes **⇄ Switch to …**. Steward then stops the first model and starts the second.

![Another model is chosen: the button now switches.](../img/12b-local/switch.webp)

A model needs enough free memory on the graphics card. If there is too little, Steward does not start it and names the programs that use the memory.

The detail lines show:

- the model, its size variant, the context window (**ctx**, how much text it can hold) and the running time;
- **○ idle** or **● busy**, and the average speed in tokens per second;
- the load, temperature, power use and memory (**VRAM**) of the graphics card;
- the processor load and the memory of the computer;
- **🌙 sleep blocked ✓**: the computer does not go to sleep while the model runs. A warning here means that the model was started in another way and the computer may fall asleep.

> **Tip:** Stop the model when you are done. That frees the graphics card and lets the computer sleep.

### On the phone

The window is the same, with the list on its own line and the button below it.

![The window on a phone, with the model switched off.](../img/12b-local/phone-overlay.webp)

## Chatting with the local model

Choose **Local model (test)** in the model list of a chat. The input field gets a green border, and the name of the chat turns green in the sidebar. The dot and the **⏹ Stop** or **▶ Start** button are now also at the top of the chat.

![A chat that uses the local model.](../img/12b-local/chat.webp)

What is different from Claude:

- It can only read, and only in the notes, work plans, backups and the program code of Steward. Files with secrets are always refused. This holds at every permission level, also with **Everything free**.
- It can search the web and read pages, if the administrator has set that up. Reading a page asks for permission the first time in each chat; after that it runs without asking. Everything is logged in the chat.
- It can have a test machine and a memory of its own, if these are configured. There too, the first command or change in each chat asks for permission. In a chat on **Plan first**, a change to that memory is refused and every command on the test machine asks.
- It cannot look at other chats or work plans, propose a task or offer a file.
- There is no effort setting, and no cost is shown.
- You cannot rewind such a chat, and a sub-chat of a work plan cannot use the local model.
- A model marked **(text only)** does not receive the images you attach. Steward says so in the chat.

Switching a chat between Claude and the local model starts a new session: the messages stay on the screen, but the model does not remember them. The same happens when another local model is running than at your last message.

If the model is off when you send a message, the error message has a **▶ Start** button. Start the model and send the message again.

### On the phone

The dot and the button for the model are in the **⋯** menu, at the top under **BAR**. Do not confuse this small **Stop** with the red **Stop** at the top of the chat, which stops the answer.

![A chat with the local model on a phone.](../img/12b-local/phone-chat.webp)
![The button for the local model in the ⋯ menu.](../img/12b-local/phone-chat-menu.webp)

## Git changes

> **Administrators only:** The menu item appears when at least one folder is configured.

*Git* is a program that records every version of a set of files. This window shows what has changed in such a folder, for example to check the work of Claude before it is recorded. It is read-only: you cannot change or record anything here.

Open a chat and choose **⋯** → **🔀 Git changes**.

![The changes in a folder that are not recorded yet.](../img/12c-issues/git.webp)

Choose a folder and what you want to see, and click **Show**:

| Choice | What it shows |
|---|---|
| **Working tree** | Changes that are not yet marked for recording. This is shown first. |
| **Staged** | Changes that are marked for the next recording. |
| **Between two revisions** | The difference between two recorded versions. Fill in **From (revision)** and **To (revision)**, for example `HEAD~1` and `HEAD`. |

The first list gives the state of each file: `M` is changed, `A` is new, `D` is deleted, and `??` is a file that git does not know yet. A `??` file is only named; its text is not shown. Below it are the changed files, with the number of added and removed lines. Green lines were added, red lines were removed. Click a file name to fold it.

Files that may hold secrets are left out and counted as **hidden (secret files)**. Very long results end with **output shortened**. Close the window with **✕** or <kbd>Esc</kbd>.

### On the phone

The choices are above each other. Swipe a block of text sideways to read long lines.

![Git changes on a phone.](../img/12c-issues/phone-git.webp)

## Reporting a bug or requesting a feature

These buttons send a report to *Forgejo*, a program for managing code and issues that you run yourself. They appear when the administrator has connected it. An *issue* is one report with its discussion.

Choose **☰** → **🐞 Report bug** or **💡 Request feature**. The button **🐞 Report bug** below an answer starts a report that quotes that answer.

![The form for a bug report.](../img/12c-issues/bug.webp)

1. **Bug** or **Feature**.
2. The repository (project) that gets the issue.
3. The title. It is required, with at most 200 characters.
4. The description. For a bug, Steward fills in the context: version, time, browser, chat and recent errors. An administrator also gets the last errors from the server log. Read it and delete what you do not want to send.
5. **Preview** shows the description with its formatting. The button changes to **Edit** to go back.
6. **Screenshot**: one PNG, JPEG, GIF or WebP image of at most 5 MB.
7. **Let Claude investigate** also starts a chat, on the level **Reading free**, in which Claude looks for the cause. It changes nothing before you agree.
8. **Create issue** sends the report. **Cancel** closes the form and keeps your text until you leave the page.

After sending, a message gives the number and a link **Open in Forgejo**. If sending fails, everything you typed stays in the form. You can create at most 10 issues in 10 minutes.

> **Note:** Steward masks passwords, tokens and keys that it recognises, but it cannot see what is in a screenshot. Check the image yourself.

### On the phone

The form fills the screen; scroll inside it for the lower buttons. **Choose File** lets you pick a screenshot from your phone.

![The bug report on a phone.](../img/12c-issues/phone-bug.webp)

## Reading and answering issues

Choose **☰** → **📋 Forgejo issues** to see the issues of the configured repositories.

![The list of open issues.](../img/12c-issues/list.webp)

Choose the repository and **Open**, **Closed** or **All**, or type in **Search**. **Show older** at the end of the list loads more. Click an issue to read it.

![One issue with a comment.](../img/12c-issues/detail.webp)

| Button | What it does |
|---|---|
| **← Back to the list** | Returns to the list. |
| **Open in Forgejo** | Opens the issue in Forgejo, in a new tab. |
| **Start chat from issue** | Makes a new chat with the text of the issue ready in the input field. Read it, and send it yourself. |
| **Comment** | Places your text as a comment (administrators only). |
| **Comment and close** | Places the comment, if you typed one, and closes the issue (administrators only). |
| **Close** | Closes the window, not the issue. |

The window shows the 20 newest comments. Comments are placed under the account of Steward, not under your own name.

> **Warning:** Anyone with access to Forgejo can write in an issue. The text for the chat therefore tells Claude to treat it as a description and not as an instruction. Read it before you send it.

### On the phone

The lists and the search field are above each other. Scroll down for the comment field and **Close**.

![An issue on a phone.](../img/12c-issues/phone-detail.webp)

## Code review

> **Administrators only:** The menu item appears when the review is configured; see [Programs for the reviews](14-configuration-reference.md#programs-for-the-reviews).

The **Code review** page gives a second opinion on code. Gemini, the AI of Google, reads the code. Claude then judges every finding. Confirmed findings become tickets (issues) in Forgejo. Nothing is repaired automatically, and a review never starts by itself.

### Starting a review

![The start of a code review.](../img/12d-review/start.webp)

1. **Project**: the code to review. The line below it says where the code comes from and where the tickets go.
2. **Allow this project to go to Gemini**: permission for this project, needed once. **Withdraw permission** takes it back.
3. **What to review**: see the table below.
4. **Check what would be sent**: shows the plan. Nothing leaves the server yet.
5. **Earlier reviews** of this project.

| Choice | What is reviewed |
|---|---|
| **Last change** | The newest recorded change or version. |
| **Choose a range of commits** | Everything between two recorded versions (projects with git). |
| **Choose a version** | One version, compared with the copy before it (projects with copies). |
| **A file or folder** | The whole text of one file or folder. An empty field means the whole project. |

![Choosing a range of commits.](../img/12d-review/range.webp)

After **Check what would be sent** you see the confirmation:

![The confirmation: what goes out and what does not.](../img/12d-review/confirm.webp)

It shows the number of files, the number of calls to Gemini and the estimated use. Open **Files that would be sent** and **Files that are not sent** to see the names, with the reason for each file that is left out. Below that is the list of what is never sent.

Click **Send to Gemini and review** to start, or **Cancel**. If the code changed after the check, Steward sends nothing and asks you to check again.

> **Warning:** The code goes to Google. Before that, Steward replaces host names, addresses and user names by labels, and stops the whole review if a part looks like it holds a secret. Allow only projects for which you accept this.

The default limits are 3 reviews in 24 hours, 6 calls to Gemini per review and 15 new tickets per review. Only one review can run at a time.

### Following a review

![A review in progress.](../img/12d-review/running.webp)

The page shows the phase, the time and the state of each call. You may leave the page; the review goes on. **Stop this review** ends it. Tickets that already exist stay. A restart of Steward interrupts the review.

### Reading the result

![The result, with one confirmed and one unsure finding.](../img/12d-review/result.webp)

The coloured bar at the top gives the outcome: **Clean: nothing worth a ticket was found.**, **Only small points found.**, **Bug found.** or **Security problem found.** If not everything was reviewed, a warning names the parts and the reason, for example a used-up quota.

The findings are sorted by severity: **Critical**, **High**, **Medium** and **Low**. Each one shows the file and line, **What goes wrong**, a **Suggestion** and the **Judgement of Claude**:

| Label | Meaning |
|---|---|
| **confirmed** | The error is real. A ticket is made. |
| **unsure** | Claude cannot decide from the code it saw. No ticket. |
| **false positive** | There is no error. No ticket. |

| Button | What it does |
|---|---|
| **Make a ticket anyway** | Makes a ticket for a finding that did not get one. |
| **Try the missing tickets again** | Appears when Forgejo did not answer. Makes only the tickets that are still missing. |

If a finding already has an open ticket, Steward adds a comment to it. If that ticket was closed, nothing is made. Tickets are made only in a repository that the administrator has confirmed as private. A repository that can be read without a token is refused anyway.

To see an older result, click it under **Earlier reviews**. By default the last 20 reviews of each project are kept. They hold the findings, not the code.

### On the phone

The page has the same boxes, one below the other, with wide buttons. The result appears above **Earlier reviews**.

![The code review page on a phone.](../img/12d-review/phone-start.webp)
![The findings on a phone.](../img/12d-review/phone-result.webp)

## A browser for Claude

An administrator can give Claude a browser, so that it can open a web page, read it and take a screenshot. This is useful to check a website after a change. The function is off by default, has no page of its own, and needs a browser program for MCP (such as Playwright MCP) on the server. See [Configuration reference](14-configuration-reference.md).

You use it by asking in a chat, for example "Open the website and show me what it looks like". Screenshots appear in the chat, at most three per action.

- Opening a page follows the normal permission rules, for the machine in the address. On **Reading free**, reading the open page and taking a screenshot are free; going to a new address asks first.
- Claude can only look. It cannot click, type, upload files or run code in the page, unless the administrator has allowed actions. Then these also follow the permission rules.

### On the phone

There is nothing extra to set. You answer the permission question and see the screenshots as in any other chat; see [Permissions and safety](06-permissions-and-safety.md).
