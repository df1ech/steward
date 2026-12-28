# Managing chats

In this chapter you learn to find, name, sort, tag and archive your chats, to copy a chat or continue it elsewhere, and to work with several chats next to each other.

## The sidebar

The sidebar on the left holds all your chats. You see your own chats; an administrator sees those of everyone.

![The sidebar with its parts numbered.](../img/03a-sidebar/sidebar.webp)

| Number | Part | What it does |
|---|---|---|
| 1 | **+ New chat** | Opens an empty chat (<kbd>Alt</kbd>+<kbd>N</kbd>). It is stored once you send the first message. |
| 2 | **Chat profiles** | Starts a chat with saved settings; see [Chat profiles](#chat-profiles). |
| 3 | **Search all chats** | Searches titles and messages; see [Searching](#searching). |
| 4 | Tags | Shows only the chats with that tag; see [Tags](#tags). |
| 5 | Heading | Chats are grouped by period, with the pinned ones on top. |
| 6 | Chat | Click to open it. The dot in front shows its state; see [What the marks mean](#what-the-marks-mean). |
| 7 | Row buttons | Pin, rename, archive and delete. They appear on the open chat and on the one you point at. |
| 8 | Sort order | **Last updated**, **Last created** or **By name**. |
| 9 | **Archive** | Shows the archived chats; the number tells how many there are. |
| 10 | **⌨** | Continue a session from the terminal; see [Terminal sessions](#terminal-sessions). |
| 11 | Edge | Drag to make the sidebar wider or narrower. Double-click for the standard width. |

The groups are **Pinned**, **Today**, **Yesterday**, **Last 7 days**, **Last 30 days** and **Older**. With **By name** there are no periods; pinned chats still come first. The sort order and the width are remembered in this browser.

Use <kbd>Alt</kbd>+<kbd>↑</kbd> and <kbd>Alt</kbd>+<kbd>↓</kbd> to go to the previous or next chat without the mouse.

In a long chat only the last part is loaded. Choose **Load older messages** at the top for the part before it.

### The row buttons

| Button | What it does |
|---|---|
| 📌 **Pin** | Keeps the chat at the top, under **Pinned**. A pinned chat is never archived automatically. 📍 **Unpin** undoes it. |
| ✎ **Rename** | Asks for a new name, at most 120 characters. If you leave it empty, nothing changes. Clicking the title above the chat does the same. |
| 🗄 **Archive this chat** | Moves the chat to the archive. |
| 🗑 **Delete** | Deletes the chat for good, after a question. |

If the chat you delete has sub-chats, a second question follows. **OK** deletes them too; **Cancel** keeps them as separate chats. Chats of helpers that Claude started always go with it. If Claude is working in the chat, that work is stopped. If you delete the main chat of a running [work plan](07-work-plans.md), the plan stops. If you delete the sub-chat of a running item, that item stops.

> **Warning:** Deleting cannot be undone. Changes that Claude made on your machines stay as they are. If you only want to tidy up, archive the chat.

### On the phone

Tap **‹** to open the list. After you choose a chat, the list closes. The row buttons are behind **⋯** at the end of each row.

![The list of chats on the phone.](../img/03a-sidebar/phone-sidebar.webp)
![The row buttons behind the three dots.](../img/03b-states/phone-row-menu.webp)

You can also use gestures:

| Gesture | What happens |
|---|---|
| Swipe to the right, starting just inside the left edge | The list opens. Start a little away from the very edge; that is where the phone's own back gesture is. |
| Swipe to the left on the open list | The list closes. |
| Tap next to the list | The list closes. |
| Drag the grip at the top of a window down | The window closes. A permission request has no grip, because it needs an answer. |
| Back button | Closes the list, menu or window that is open. |

Swiping does nothing on a text field or on code that scrolls sideways.

## What the marks mean

The dot in front of a chat shows its state, so you see at a glance where you are needed.

![Chats with different states: working, waiting for permission, waiting for an answer, news, plans and sub-chats.](../img/03b-states/states.webp)

| Mark | Meaning |
|---|---|
| Grey dot | **Ready**: nothing is happening. |
| Turning ring | Claude is working. |
| ⏳ | Claude's answer is finished, but a command or helper still runs in the background. Point at it to see how many. |
| Blue **?** | Claude waits for your answer: a question, a plan to approve, or a choice because the context is full. |
| **!** | Claude waits for your permission. |
| **⚠** | Something went wrong. Open the chat to see what. |
| Bold title and coloured dot | There is something new that you have not seen. It disappears when you open the chat. |
| Grey number | So many of your messages wait in the queue; see [Sending while Claude works](04-writing-messages.md#sending-while-claude-works). |
| "· 2" after a title | So many sub-chats have something new. |
| **⏰** before a title | Started by a [scheduled task](09-notifications-and-scheduled-tasks.md#scheduled-tasks). |
| **↳** before a title | A fork that you made. |

A chat with sub-chats or a work plan has a second mark that sums them up. Point at it for an explanation.

| Mark | Meaning |
|---|---|
| Turning ring | A sub-chat or the plan is working. |
| ⏳ | A command or helper still runs in the background of a sub-chat. |
| ❓ | A sub-chat waits for your answer. |
| 🔐 | A sub-chat waits for your permission. |
| ⚠ | An error, or the plan is done but some steps failed. |
| ⏸ | The plan is paused or waiting. |
| ✓ | The work plan is completely done. |
| ✕ | The plan was stopped or failed. |

If more than one applies, you see the most urgent: first a question, then a permission, then an error, then work, then a background task.

### Sub-chats in the list

Sub-chats are under their main chat. Choose ▸ to show them and ▾ to hide them.

| Look | Kind |
|---|---|
| Blue, with a blue line | One step of a [work plan](07-work-plans.md). |
| Brown, with 🔀 | A helper that Claude started by itself for part of the work. |
| Purple, with ⇢ | A chat made with a handoff. |

You can read along with a helper, but not write to it. The bar at the top says which chat it belongs to. Choose **↩ to the main chat** to go there and ask your question.

![The chat of a helper: you can read it, and the bar leads back to the main chat.](../img/03b-states/subchat.webp)

A fork that you make yourself is a chat of its own and is not under the original. The [fork tree](#forks-and-the-fork-tree) shows how they belong together.

### On the phone

The marks are the same. There is no pointer to rest on a mark, so open the chat if you want to know more.

![The marks in the list on the phone.](../img/03b-states/phone-states.webp)

## Searching

Type at least two characters in **Search all chats**. Steward searches the titles, your messages and Claude's answers. The output of actions and Claude's thinking are not searched. A user searches their own chats; an administrator those of everyone.

![Search results with the filters above them.](../img/03a-sidebar/search.webp)

1. The words to search for. Every word must occur, and the beginning of a word is enough: "back" also finds "backup". Only the first eight words count.
2. Who wrote it: **Everyone**, **Only me** or **Only Claude**.
3. When: **Always**, **Today and yesterday**, **7 days** or **30 days**.
4. Whether to search the **archive** too. This is on by default. Results from the archive have 🗄.
5. A result. Click it to open the chat at that message, with the words marked.

**Titles** come first, at most 20. Then come the **Messages**, at most 80, the newest first. If you filter on who wrote it, titles are left out. <kbd>Enter</kbd> opens the first result and <kbd>Escape</kbd> clears the search.

To search in the open chat only, press <kbd>Ctrl</kbd>+<kbd>F</kbd>; see [Finding your way in a chat](#finding-your-way-in-a-chat).

### On the phone

Open the list with **‹** and tap the search field. The filters appear when you type.

![Searching on the phone.](../img/03a-sidebar/phone-search.webp)

## Tags

A tag is a short label, such as `website` or `backup`, with which you keep chats on one subject together.

To give a chat tags:

1. Open the chat, choose **⋯** and then **🏷 Tags of this chat**.
2. Type the tags with a comma or a space between them. The tags the chat already has are filled in; remove one to take it away.
3. Confirm.

A chat can have at most 8 tags of at most 24 characters. Letters, digits, `-`, `_` and `.` are allowed. Capitals become small letters.

All tags in use are above the list, with the number of chats. Click one to see only those chats. Click it again to see everything.

![The list filtered on one tag.](../img/03a-sidebar/tags.webp)

Sub-chats follow their main chat. A main chat also shows when only one of its sub-chats has the tag; open it to see that sub-chat. You can filter on one tag at a time. On a computer, the open chat and the one you point at show the row buttons in place of their tags.

> **Note:** If you reload the page, the filter is off again.

### On the phone

The tags are above the list, as on a computer. Tap one to filter.

![Filtering on a tag on the phone.](../img/03a-sidebar/phone-tags.webp)

## The archive

The archive keeps chats you no longer need every day. An archived chat keeps everything and can still be found by searching.

Choose **Archive** at the bottom of the sidebar.

![The archive. The button at the bottom leads back to the chats.](../img/03a-sidebar/archive.webp)

| Button | What it does |
|---|---|
| ↩ **Restore from the archive** | Puts the chat back in the normal list. |
| **Show more** | Loads the next 100 archived chats. |
| **← Back to the chats** | Returns to the normal list. |

Steward also tidies up by itself:

- a chat goes to the archive after 14 days without activity;
- the sub-chats of a finished work plan go after one day;
- the chats of helpers follow their main chat.

A chat stays where it is as long as it is pinned, is working, waits for you or has a planned message. When you restore a chat, the period starts again. An administrator can change the periods; see [Automatic archiving](08-settings.md#automatic-archiving).

### On the phone

**Archive** is at the bottom of the list. **⋯** in a row has the button to restore the chat.

![The archive on the phone.](../img/03a-sidebar/phone-archive.webp)

## Chat profiles

A profile stores how a chat begins: model, effort, level, machine rules and extra instructions for Claude. Make one for work you do often, such as a check in which nothing may change.

Choose **Chat profiles** in the sidebar.

![The window with chat profiles, and below it the form for a new one.](../img/03a-sidebar/profiles.webp)

To make a profile:

1. Open a chat that has the model, effort, level and machine rules you want.
2. Choose **Chat profiles** and type a **Profile name** (at most 80 characters).
3. If you want, add **Extra instructions for Claude (optional)**, for example "Check only; never change anything." At most 8,000 characters.
4. Choose **Save current settings as profile**.

| Button | What it does |
|---|---|
| **Start chat** | Opens a new chat with these settings, named after the profile. |
| **Delete** | Deletes the profile after a question. Chats that were started with it stay. |
| **Save current settings as profile** | Saves the settings of the open chat under the name you typed. |
| **Export** | Downloads all your profiles as `steward-chat-profiles.json`. |
| **Import** | Adds profiles from such a file. If one is not valid, nothing is added. A name that exists already gets "(2)". |

Profiles are personal; you can have at most 100. There is no button to change one: save a new profile and delete the old one.

> **Note:** A profile never gives more rights than your role. If a user saves or imports a profile with too much freedom, Steward lowers it and says so.

### On the phone

The window is the same. Close it with ✕.

![Chat profiles on the phone.](../img/03a-sidebar/phone-profiles.webp)

## Terminal sessions

> **Administrators only:** A user does not see the button **⌨**. The choice in the **⋯** menu is there, but gives a message that this is refused.

If you used Claude Code directly in a terminal on the Steward machine, you can go on with that session in Steward. Choose **⌨** at the bottom of the sidebar, or **⋯** and then **⌨ Terminal sessions**.

![Terminal sessions; one that is still in use cannot be opened.](../img/03a-sidebar/sessions.webp)

- **Open in Steward** makes a chat of the session. Your next message continues it.
- **Open the chat** appears if you did that before, and opens that chat.
- "still running or just used" means that the session is still open. Close it in the terminal and wait until it has been quiet for ten minutes. This prevents two programs from writing in one session.

More about the terminal in [chapter 12](12-terminal-local-model-and-developer-tools.md).

### On the phone

The button is at the bottom of the list, and the window works the same.

![Terminal sessions on the phone.](../img/03a-sidebar/phone-sessions.webp)

## The chat menu

The **⋯** at the top of a chat holds everything you can do with that chat. If no chat is open, most items answer "Open a chat first."

![The chat menu.](../img/03c-menu/menu.webp)

| Item | What it does |
|---|---|
| **↳ Fork into a new chat** | Copies this chat, so you can go another way. See [Forks and the fork tree](#forks-and-the-fork-tree). |
| **🤝 Handoff to a new chat** | Claude writes a summary, with which a new chat begins. See [Handoff](#handoff). |
| **🔎 Find in this chat** | Searches the open chat (<kbd>Ctrl</kbd>+<kbd>F</kbd>). |
| **⬇ Export (Markdown)** | Downloads the chat as a text file. See [Exporting, printing and sharing](#exporting-printing-and-sharing). |
| **🖨 Print or PDF** | Opens the print window of your browser. |
| **⌨ Terminal sessions** | See [Terminal sessions](#terminal-sessions). |
| **⧉ Side by side (2 or 3 chats)** | Opens the page with several chats. In a pane of that page the item is **⤢ Only this chat (full screen)**. |
| **🕘 What has changed** | Lists the changes Claude made in this chat. See [chapter 5](05-reading-answers-and-results.md). |
| **🌳 Fork tree** | Shows how this chat and its forks belong together. |
| **🐞 Report this** | Opens a new chat to report a problem, with the state of this chat attached and secrets masked. Nothing is sent until you send the message yourself. |
| **☰ Outline of this chat** | A list of your messages, to jump to one. |
| **🏷 Tags of this chat** | See [Tags](#tags). |
| **☀ Screen stays on while Claude works** | On or off. Keeps this device's screen on as long as Claude works and the chat is visible. It applies to this device only and is missing if your browser cannot do it. |
| **🔀 Git changes** | Shows the changes in your code folders: **Working tree**, **Staged** or **Between two revisions**. You can only look. Administrators only, and only if folders have been set. See [chapter 12](12-terminal-local-model-and-developer-tools.md). |

Another view of changes is **Net diff**. It shows the difference between two points in a chat: what remains of all the changes in between. You do not open it from this menu, but with **Net diff since here** in the window that **⟲ Rewind** under a message opens. See [Reading answers and results](05-reading-answers-and-results.md).

### On the phone

The menu starts with **Bar**: the controls that do not fit at the top, such as the level and the number of changes. **Side by side** is not there. Scroll in the menu if it does not fit.

![The chat menu on the phone, with the controls of the bar on top.](../img/03c-menu/phone-menu.webp)

## Finding your way in a chat

**Find.** Press <kbd>Ctrl</kbd>+<kbd>F</kbd> or choose **🔎 Find in this chat**. <kbd>Enter</kbd> goes to the next place and <kbd>Shift</kbd>+<kbd>Enter</kbd> to the previous one. The buttons ↑ and ↓ do the same, and ✕ closes the bar.

![Find in this chat marks the word and counts the places.](../img/03c-menu/find.webp)

**Outline.** Choose **☰ Outline of this chat** for a list of all your messages. Click one to go there. ✎ means that something was changed in that turn.

![The outline of a chat; the pencil marks a turn with changes.](../img/03c-menu/outline.webp)

### On the phone

Both are in the **⋯** menu.

![Find and Outline are in the chat menu on the phone.](../img/03c-menu/phone-menu.webp)

## Forks and the fork tree

A fork is a copy of a chat with the whole history. Use it to try something else while the original stays as it is.

Choose **⋯** and then **↳ Fork into a new chat**, or press <kbd>Alt</kbd>+<kbd>F</kbd>. The copy opens at once, with ↳ before its title. It keeps the model, effort, attachments and profile. If you went to another chat in the meantime, Steward leaves you there and shows a notice with **Open chat**. To fork from an earlier point, use **↳ Fork** under a message; see [chapter 5](05-reading-answers-and-results.md).

- If the original was on **Everything free**, the fork starts on **Strict**.
- You cannot fork while Claude is working, or in a chat with the local model.
- Only the conversation is copied. Your files and machines exist once: a change made in the fork is real for the original too.

**🌳 Fork tree** shows the family of a chat. Each line has the title, the first message, the cost and the date, and where the fork was made. A line "↩ Rewound to before …" means that the chat went back to an earlier point. Click a title to open that chat.

![The fork tree: three forks of one chat, one of them made from another fork.](../img/03c-menu/tree.webp)

If there is nothing to show you read "This chat has no forks or rewinds yet." The tree shows at most 200 chats.

### Handoff

A long chat gets slower and uses more. A handoff lets you go on in a new chat without losing the thread. Choose **🤝 Handoff to a new chat**. Claude writes a note with the goal, the state and what is still to be done. The new chat appears below the original with ⇢, with the note in the input box. If you went to another chat while Claude was writing, a notice with **Open chat** takes you there; the note is kept as a draft. Read it, change it if needed and send it. Claude then says how it understands the state and the next step, and waits for your approval. The original chat does not change.

The new chat chooses the model automatically, uses the standard effort and has the extra tools (MCP) switched off.

If the original was on **Everything free**, the new chat starts on **Strict**.

| | Fork | Handoff |
|---|---|---|
| Takes along | The whole history | A summary |
| Context at the start | As full as the original | Almost empty |
| Use it to | Try another direction | Continue a long job |

You can also have Steward do this when the context is full; see [Handoff now and When full](04-writing-messages.md#handoff-now-and-when-full).

### On the phone

The fork tree opens as a window. Tap a title to open the chat, or drag the grip down to close.

![The fork tree on the phone.](../img/03c-menu/phone-tree.webp)

## Exporting, printing and sharing

- **⬇ Export (Markdown)**, or <kbd>Alt</kbd>+<kbd>E</kbd>, downloads a text file with your messages, Claude's answers and a short list of the actions. The output of commands, Claude's thinking and the permission questions are left out. Known kinds of secrets are masked.
- **🖨 Print or PDF** opens your browser's print window. Choose a printer, or save as PDF.
- **A link to a chat** is the address in the address bar of your browser while the chat is open. Copy it from there; there is no separate button. The link works only for someone who can sign in to Steward and may see that chat: its owner and administrators.

> **Warning:** Read an export before you give it to someone else. It can contain names, addresses and details of your systems.

### On the phone

Both items are in the **⋯** menu. Your phone decides where the file goes and how to save a PDF. The installed app has no address bar; open Steward in the browser if you want to copy a link.

![Export and Print are in the chat menu on the phone.](../img/03c-menu/phone-menu.webp)

## Side by side

With side by side you follow two or three chats at once. Switch it on in the ☰ menu with **Side by side**, or choose **⋯** and then **⧉ Side by side (2 or 3 chats)**.

![Two chats side by side.](../img/03c-menu/split.webp)

1. **✕ Side by side off** goes back to the normal page, with the chat of the active pane.
2. The number of panes: one, two or three.
3. The ☰ menu to the other pages.

Every pane is a complete chat with its own level, stop button and input box. The first pane shows the sidebar if there is room; in the others, **‹** opens the list. Choose the pane first and then the chat.

- <kbd>Alt</kbd>+<kbd>1</kbd>, <kbd>Alt</kbd>+<kbd>2</kbd> and <kbd>Alt</kbd>+<kbd>3</kbd> go to a pane. If you start typing, the text goes to the active pane.
- A permission request appears in the pane of its chat. Requests of chats that are not open appear in the first pane.
- **⋯** and then **⤢ Only this chat (full screen)** keeps one chat and closes the page.
- Steward remembers in this browser which chats were open.

With **👀 Watch along** a running sub-chat opens next to the main chat; see [Work plans](07-work-plans.md).

### On the phone

There is no room for two chats on a phone. The item is not in the menus, and the address of the page opens one normal chat. Use the list to switch quickly; the marks show which chat needs you.

![On the phone you switch chats through the list.](../img/03a-sidebar/phone-sidebar.webp)
