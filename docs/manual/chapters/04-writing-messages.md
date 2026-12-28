# Writing messages

In this chapter you learn how to write a message to Claude, add files and photos, and use commands. You also learn what you can do while Claude is still working, and what the buttons round the input box are for.

## The input box

Click in the box **Write a message...**, type your message and press <kbd>Enter</kbd> or click **➤**. The box grows with your text. You can also just start typing after a click elsewhere in the chat: the text goes to the input box by itself.

![The input area of a chat on a computer.](../img/04a-writing/composer.webp)

| Nr | Part | What it does |
|---|---|---|
| 1 | 📎 | Adds a file or photo. See [Attachments and pasted text](#attachments-and-pasted-text). |
| 2 | 🎤 | **Dictate**: you speak, Steward types. Only visible when your administrator has set up a speech service. |
| 3 | ⤢ | Opens the large editor. |
| 4 | Input box | Your message. |
| 5 | 🔌 MCP | Switches extra tools on or off for this chat. The numbers show how many are on. |
| 6 | 🕐 | **Send later**. |
| 7 | ➤ | Sends the message. |
| 8 | Estimate line | Compares carrying on here with starting a new chat. |
| 9 | Choices and switches | Model, effort, view and more. See [Model, effort, view and tools](#model-effort-view-and-tools). |

### Keys in the input box

| Key | What it does |
|---|---|
| <kbd>Enter</kbd> | Sends the message (on a computer). |
| <kbd>Shift</kbd>+<kbd>Enter</kbd> | Starts a new line. |
| <kbd>Ctrl</kbd>+<kbd>Enter</kbd> | Always sends, also on a touch screen with a keyboard. |
| <kbd>↑</kbd> in an empty box | Brings back your previous message in this chat. Press again for older ones, <kbd>↓</kbd> for newer ones. The last <kbd>↓</kbd> brings back what you had typed. |
| <kbd>Alt</kbd>+<kbd>M</kbd> | Opens or closes the large editor. |

The history holds your messages that are loaded on the page.

### Drafts

Steward saves unfinished text by itself, for each chat separately. You can switch to another chat and come back, or start a message on the computer and finish it on the phone. The newest version wins. Two things are not shared between devices: the text of a chat that does not exist yet, which stays in this browser, and attachments, which are lost when you close or reload the page.

If sending fails, your text and attachments return to the input box of the same chat.

### Large editor

For a long message, click ⤢ or press <kbd>Alt</kbd>+<kbd>M</kbd>. The input box then fills most of the window. All buttons keep working. Attachments, and the notice about hidden characters, are at the top. Other notices and side panels open above the field; <kbd>Esc</kbd> closes those first. Close the editor with the same button, <kbd>Alt</kbd>+<kbd>M</kbd> or <kbd>Esc</kbd>; your text stays. Sending closes it too.

![The large editor with a long message.](../img/04a-writing/big.webp)

### Dictating

1. Click 🎤. The first time, the browser asks for access to the microphone.
2. Speak. The button has a red, pulsing border while it records.
3. Click 🎤 again to stop. By default the recording stops by itself after two minutes.

The text appears at the cursor. It is never sent automatically, so you can correct it first. If you have opened another chat in the meantime, the text goes to the draft of the chat in which you recorded. The message **No access to the microphone.** means that the browser or the device refused.

### On the phone

While the box is empty, the input area is one row. Tap the text and it opens to a card with all buttons below it.

![The input area at rest: attach, options, text, tools and send.](../img/04b-writing-phone/compact-phone.webp)
![The open card while you type.](../img/04b-writing-phone/typing-phone.webp)

Numbers in the right-hand image:

1. 📎 Add a file or photo.
2. ⤢ Large editor. It fills the whole screen above the keyboard.
3. 🕐 Send later.
4. ⚙ Options: model, effort, view and the switches.
5. 🎤 Dictate, if it has been set up.
6. 🔌 Extra tools on or off.
7. ➤ Send.

<kbd>Enter</kbd> on the screen keyboard starts a new line; only **➤** sends. After sending, the keyboard folds away. When you hold the phone sideways with the keyboard open, ⤢, 🕐 and 🎤 are hidden to save space.

![Dictating: the microphone has a red border while it records.](../img/04b-writing-phone/voice-phone.webp)
![After the recording the text is in the box, ready to check.](../img/04b-writing-phone/voice-done-phone.webp)

## Attachments and pasted text

There are three ways to add a file:

- click 📎 and choose one or more files;
- drag files from another window onto the chat;
- copy a screenshot or file and paste it with <kbd>Ctrl</kbd>+<kbd>V</kbd>.

![Two attachments wait above the input box; the notice belongs to a long pasted text.](../img/04a-writing/attachments.webp)

1. An attachment with its name and size. It shows **preparing...** until it is ready.
2. **✕** removes it.
3. The notice after a long paste. Click **Paste as text** if you want the text in the input box after all.

You may send attachments without any text.

| Limit | Value |
|---|---|
| Attachments per message | 10 |
| Size per file | 15 MB |
| Together per message | 60 MB, unless your administrator chose another limit |

These are the defaults. Your administrator can change the limits.

**What Claude sees.** Claude looks at images (PNG, JPEG, GIF and WebP) and PDF files directly. Other files, and very large images, are stored with the chat; Claude gets their location and can read them there. The browser makes large photos smaller before sending: at most 2000 pixels on the longest side.

If you attach exactly the same file as in your previous message, Steward warns you: it is often an old screenshot on the clipboard. When the clipboard holds both text and an image, only the text is pasted.

### Long pasted text

Text of more than 1500 characters or more than 25 lines becomes an attachment with the name `pasted-text.txt`. This keeps the input box readable. The notice **Long paste added as an attachment.** stays for 12 seconds and holds the link **Paste as text**.

### Hidden characters

Text from websites can hold characters that you cannot see. They can hide instructions for Claude. Steward removes them when you paste or drop text and tells you how many there were.

Click **Paste original** to put the unfiltered text back. Do this only if you trust the source.

### On the phone

Tap 📎. The phone lets you choose a file or a photo, and most phones also offer the camera there. Attachments form one row above the input card; swipe sideways to see them all.

![A photo is ready to be sent from the phone.](../img/04b-writing-phone/attachments-phone.webp)

## Commands, mentions and quotes

### Commands with /

Type **/** at the start of an empty message. A list opens. Type on to search, choose with <kbd>↑</kbd> and <kbd>↓</kbd>, and press <kbd>Enter</kbd> or <kbd>Tab</kbd>. The list shows at most 12 matches at a time.

![The list of commands.](../img/04a-writing/slash.webp)

Commands marked **Steward** are carried out by Steward itself:

| Command | What it does |
|---|---|
| `/aside <question>` | Asks a [side question](#side-questions). `/btw` is a shorter name. |
| `/plan` | Sets this chat to **Plan first**. |
| `/ask` | Sets this chat to **Strict**. |
| `/read` | Sets this chat to **Reading free**. |
| `/context` | Shows the context card. |
| `/tasks` | Shows the tasks panel. |
| `/archive` | Moves this chat to the archive. |
| `/shortcuts` | Shows the keyboard shortcuts. |
| `/fork` | Forks this chat into a new chat. |
| `/handoff` | Hands this chat over to a new chat. |
| `/export` | Downloads this chat as Markdown (a simple text format). |
| `/pdf` | Prints this chat or saves it as PDF. |
| `/sessions` | Opens terminal sessions in Steward (administrators only). |

You can type a message behind `/plan`, `/ask` and `/read`, for example `/plan Move the photos to the NAS`. Steward changes the level first and then sends the text. The other commands take no text, except `/aside`; if you add text, nothing happens and your text stays in the box.

All other commands and skills in the list come from Claude Code, the program behind Steward, and go to Claude. An example is `/compact`, which summarises the chat.

### Mentions with @

Type **@** at the start or after a space to point Claude to something:

- **A machine**: inserts its name followed by `:/`.
- **A memory note**: inserts the location of the note.
- **A local path**: type `@/` and choose a folder or file. Administrators only.
- **Another chat**: type part of its title. Steward inserts a link, so that Claude can look at that chat.

![Choosing a machine or a memory note with @.](../img/04a-writing/mention.webp)

Machines, notes and paths come first. Steward shows the list of chats when none of those match. A mention is ordinary text; it gives Claude no extra permission.

### Quoting part of the chat

Select text in the chat. A small bar appears.

![The bar that appears with a selection.](../img/04a-writing/quote.webp)

| Button | What it does |
|---|---|
| **❝ Quote** | Puts the selection in the input box as a quote. |
| **Side question** | Prepares a side question about the selection. |
| **New chat** | Opens a new chat with the selection in the input box. |

A quote holds at most 4000 characters. Nothing is sent until you do so yourself.

### On the phone

The lists open above the input card; tap a line to choose it. To quote, hold your finger on the text and drag the handles. The bar appears below the selection, so that it does not collide with the menu of the phone.

![The list of commands on the phone.](../img/04b-writing-phone/slash-phone.webp)
![The quote bar below a selection.](../img/04b-writing-phone/quote-phone.webp)

## Side questions

A side question is a short question next to the chat. Claude knows the whole chat, but the answer does not become part of it and Claude carries out no actions. Use it to ask what a word means, for example, also while Claude is working.

Type `/aside` and your question, or press <kbd>Alt</kbd>+<kbd>B</kbd> to put the command in the box.

![The answer to a side question is on a separate card.](../img/04a-writing/aside.webp)

**Copy** copies the answer and **✕** closes the card. Cards are not saved: after reloading the page they are gone. A question holds at most 4000 characters, and one question per chat can be running at a time. A side question does count towards your usage.

### On the phone

The card covers the lower part of the chat. There is no shortcut key; type `/aside`, or select text and tap **Side question**.

![A side question on the phone.](../img/04b-writing-phone/aside-phone.webp)

## Sending while Claude works

You do not have to wait. A message that you send during a task joins the queue above the input box.

![Two messages wait while Claude is working.](../img/04a-writing/queue.webp)

1. **Ctrl-C** stops the task.
2. **Steer now** gives the message to Claude during the current task, at the next step. Use it for a correction. In the chat the message gets the label **⚡ steered while working**.
3. **Remove** takes the message out of the queue.

If you do nothing, the messages are sent one by one when Claude is ready. **Steer now** is only there while Claude is really working, not while it waits for your approval. The queue survives a restart of Steward.

### Stopping

Click **Ctrl-C** at the top or press <kbd>Ctrl</kbd>+<kbd>C</kbd>. When text is selected, also in another text field, the keys copy the text as usual. Stopping also empties the queue and refuses open permission requests. What Claude has already done is not undone. The button is pale when there is nothing to stop.

> **Warning:** Stopping removes all waiting messages. Copy a message first if you still need it.

**Emergency brake.** If you send a message such as `stop`, `stop it`, `please stop`, `wait` or `STOP` during a task, it does not join the queue. `no`, `cancel`, `abort` and `hold on` work too, but only as the whole message. The brake also works when Claude itself is ready and only an assistant of it still asks for your permission. Steward stops the task at once and shows **⛔ Emergency brake: stopped, waiting for go**. Claude tells you what it was doing and waits for you. Messages that were waiting are not sent; their text is shown in the chat. A sentence such as "stop the web server" is an ordinary task and goes to the queue.

### Sending again

Sometimes a message gets no answer, for example after a restart. The button **↻ Send again** then appears below it. It sends the same text and attachments once more. If a restart cut off a running task, you also see **▶ Continue**: Claude first checks what has been done and then carries on.

![Send again and Continue after an interruption.](../img/04a-writing/resend.webp)

### On the phone

The stop button is called **■ Stop**. The queue is above the input box, with the same buttons.

![A waiting message on the phone.](../img/04b-writing-phone/queue-phone.webp)

1. Stop the task.
2. Give the message to Claude now.
3. Remove the message.

## Sending later

You can have a message sent at a moment of your choice, for example when your usage limit has been renewed.

1. Write the message.
2. Click 🕐.
3. Choose a date and time and click **Send at this time**. Or click **Send when the session limit resets**.

![The window for sending later, with one planned message.](../img/04a-writing/later.webp)

Planned messages are listed below the buttons. **✕** cancels one.

- The chat must already have a first message.
- Attachments cannot be planned.
- A chat can hold 20 planned messages.
- **Send when the session limit resets** sends the message about one minute after the 5-hour limit is renewed. Steward refuses if it does not know that moment yet.
- If Claude is working at that moment, the message joins the queue.
- If your usage limit is full at that moment, the message waits and is sent after the reset. If you had chosen the time yourself, a line in the chat says so.

> **Note:** A planned message never gets more permission than when you planned it. If the chat has since been given more freedom, Steward lowers it again when the message is sent, and says so in the chat. If somebody has made a rule for all chats that allows more in the meantime, Steward does not send the message: that rule cannot be taken away for one message. Send it again yourself if it may use the rule. If the message cannot be sent, the chat tells you why.

For tasks that repeat, use [scheduled tasks](09-notifications-and-scheduled-tasks.md#scheduled-tasks).

### On the phone

Tap the input box first; 🕐 is only visible on the open card. The window opens above the card.

![Sending later on the phone.](../img/04b-writing-phone/later-phone.webp)

## Model, effort, view and tools

![The choices and switches above the input box.](../img/04a-writing/bar.webp)

| Nr | Control | What it does |
|---|---|---|
| 1 | Model | Which Claude model answers. |
| 2 | Effort | How thoroughly Claude thinks. |
| 3 | View | How much of the work you see. |
| 4 | ⌨ | Shows the keyboard shortcuts (<kbd>Ctrl</kbd>+<kbd>/</kbd>). |
| 5 | **🤝 Handoff now** | Continues in a fresh chat with a short note. |
| 6 | **🤝 When full** | What happens when the context is full. |
| 7 | **📋 Work plan** | Claude makes a plan with separate steps. |
| 8 | **🌙 Decide when full** | Lets a work plan carry on by itself. |
| 9 | **👀 Watch along** | Shows the running step beside the chat. |

### Model

A choice applies to this chat, from your next message. The list holds:

- **Model: auto**: for each message Steward picks the lightest model that will do.
- **Model: default**: Claude Code picks the model.
- **The Claude models**, from heavy to light: **Fable 5.2**, **Opus 5.6**, **Sonnet 5.6** and **Haiku 5.5**. A heavier model is better at difficult work, but uses more of your limit.
- **Local model (test)**: a model on your own computer. Administrators only; see [Chatting with the local model](12-terminal-local-model-and-developer-tools.md#chatting-with-the-local-model).

With **auto**, a line above the choices shows which model was chosen and why. Click it to keep that model for this chat. Auto uses Sonnet for questions and checks and Opus for building and changing things. It never picks Fable or the local model. A heavier model is used at once; a lighter one only after two lighter messages in a row. While a background task is running, auto keeps the model and effort it has, because a change would end that task. When an answer comes from a lighter model than the one before, the chat shows **Lighter model: …**; click it to go back to the previous model.

Claude Code sometimes answers with another model than the chosen one. The chat then shows **⚠ Claude Code answers with … instead of the chosen …**. For an item of a work plan, the main chat shows it too.

![With auto, a line above the choices tells you how Steward chooses.](../img/04a-writing/auto.webp)

### Effort

Choose **low**, **medium**, **high**, **extra high** or **maximum**. More effort gives better thought-out answers, but takes longer and uses more. **Effort: default** leaves it to the model; with auto, Steward chooses. The local model has no effort setting.

### View

| View | What you see |
|---|---|
| **Compact** | Only the conversation. |
| **Normal** | The conversation and what Claude did. |
| **Detailed** | Also what Claude was thinking. |

<kbd>Ctrl</kbd>+<kbd>O</kbd> goes to the next view. The choice applies to all chats in this browser and can be changed at any time.

### Extra tools: MCP

MCP servers are connections that give Claude extra tools, for example for your home automation. Each server that is on takes up space in the chat: about 7,000 tokens per session. (A token is a small piece of text, roughly three quarters of a word.) The button is only there when at least one server is active in the settings.

![Switching MCP servers on and off for this chat.](../img/04a-writing/mcp.webp)

Click **🔌 MCP** and move the slider. The change applies from your next message. Servers for a specific system start switched off in a new chat. Steward switches one on by itself when your message names the system, says so in the chat, and switches it off again after 10 turns without use. A server that you switched on yourself stays on.

### The estimate line

This line helps you decide whether to carry on in this chat or to start a new one. It is advice only.

- Fill in how many **calls** (steps) you expect for the next task: 1 to 500, normally 20. The browser remembers your number.
- **continue ≈ …** and **new chat ≈ …** estimate how many tokens Claude has to read in each case.
- The bold text is the advice: carry on, or start a new chat unless that chat would first have to look up a lot again.
- **cache expired** means that the chat has been quiet for more than an hour. The first step then costs about 12 times as much.

### Handoff now and When full

A long chat becomes slow and uses more of your limit. With **🤝 Handoff now** Claude writes a note with the goal, the state of affairs and the next step. A new chat opens with that note in the input box. Read it, change what you like and send it. The old chat stays as it was. The new chat starts with **Model: auto**, and a chat on **Everything free** goes back to **Strict**.

**🤝 When full** decides what happens when the context, everything that Claude remembers of this chat, reaches the limit:

| Choice | What happens |
|---|---|
| **handoff** | You get a notice with a button for a handoff. |
| **compact** | The chat is summarised automatically and goes on. |
| **nothing** | Nothing; the chat goes on. |
| **ask me** | You get a window and choose at that moment. This is the default. |

The window itself is explained in [chapter 5](05-reading-answers-and-results.md#status-usage-and-a-full-context).

### Work plan switches

**📋 Work plan**, **🌙 Decide when full** and **👀 Watch along** belong to work plans: large jobs that Claude splits into steps. See [chapter 7](07-work-plans.md).

### On the phone

The choices and switches are behind ⚙. Tap it again, or tap beside the panel, to close it. A dot on ⚙ means that **When full** is not on its default or that a work plan is active.

![The options panel on the phone.](../img/04b-writing-phone/options-phone.webp)
![The choices for a full context.](../img/04b-writing-phone/full-menu-phone.webp)

Numbers in the left-hand image: 1 model, 2 effort, 3 view, 4 keyboard shortcuts, 5 **Handoff now**, 6 **When full**, 7 **Work plan**, 8 **Decide when full**. **Watch along** does not exist on the phone. The 🔌 button stays beside the input box and shows only the numbers. The estimate line is cut off at the edge of the screen.
