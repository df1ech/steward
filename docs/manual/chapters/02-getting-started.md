# Getting started

In this chapter you sign in, put Steward on your computer or phone as an app, learn the parts of the screen, and carry out your first chat.

## Signing in

You need the address of Steward, for example `https://steward.example.lan`, and a user name and password from your administrator. Your device must be on your own network or connected through the VPN. From anywhere else Steward does not answer. If Steward runs only on the computer you sit at, the address is normally `http://localhost:8420`, and you need no network; see [On one computer](13-installation.md#on-one-computer).

![The sign-in page with user name, password and language.](../img/02a-signin/password.webp)

1. Type your **Username**.
2. Type your **Password**.
3. Choose **Next**.
4. If you want another language, choose it here. This changes the language in this browser only.

Next, your browser asks for your passkey. A passkey is a digital key on your phone, computer or security key. You confirm it with your fingerprint, face or PIN. If the question does not appear, or you closed it, choose **Use passkey**. You have five minutes after typing your password; after that, start again.

If the administrator has switched off the passkey requirement, the password is enough.

### Your first passkey

A new account has no passkey yet. The administrator opens the enrolment for you on the Steward machine:

```bash
steward user passkey-enroll alice
```

The enrolment stays open for 15 minutes, unless the administrator chose another time (at most 60 minutes). It closes as soon as one passkey has been made.

1. Sign in with your user name and password within that time.
2. At **Name of this passkey**, type a name that you will recognise, such as the name of the device.
3. Choose **Create passkey** and follow your browser's instructions.

![Enrolling the first passkey: give it a name and choose Create passkey.](../img/02a-signin/enroll.webp)

You manage further passkeys later; see [Passkeys](08-settings.md#passkeys).

### The window lock

Being signed in is not always enough. By default, Steward asks for your passkey again in every new window or tab on a computer. This way nobody can open a new window on a computer that you left. Reloading a page asks nothing.

![The window lock: you are still logged in, but a new window asks for your passkey.](../img/02a-signin/unlock.webp)

Confirm with your passkey and you go to the page you asked for. If you cannot use the passkey here, choose **Log out and log in again**. An administrator decides whether the lock applies on the computer only, everywhere, or not at all; see [Passkey for every new window](08-settings.md#passkey-for-every-new-window).

### How long you stay signed in

A login session is one browser in which you are signed in. By default:

- It ends after 7 days without real use. Every real use starts the count again; a page that is merely open does not.
- It always ends 30 days after you signed in, unless your administrator chose another time.
- It belongs to one kind of network. If you move from your own network to the VPN, or back, you sign in again there.
- It ends when your password is changed or your account is disabled.

You see your sessions on the **Status** page, under **Your login sessions**. An administrator sees **Login sessions of all users**.

![The list of login sessions, with a button to sign out each of them.](../img/02a-signin/sessions.webp)

| Button | What it does |
|---|---|
| **Sign out this login session** | Ends that one session. Use it for a device you lost or no longer use. |
| **Sign out all other devices** | Ends all your sessions except the one you are using now. |

### Signing out

Choose ☰ and then **Log out**. Your chats stay; work that Claude is doing goes on.

### When signing in fails

| Message | What to do |
|---|---|
| "User name or password is wrong." | Try again. Steward does not say which of the two is wrong. |
| "Too many failed attempts. Try again in 15 minutes." | After five failures from one address you have to wait. Your administrator can change both numbers. |
| "Too many logins at the same time. Try again in a moment." | Wait a few seconds. |
| "Cancelled or timed out. Try again." | Choose **Use passkey** again. |
| "This passkey is already enrolled here." | Use this passkey to sign in, or enrol another device. |
| "The browser refuses passkeys on this page (certificate or address is wrong)." | Use the exact address you were given: it starts with `https://`, or is `http://localhost` when Steward runs only on the computer in front of you. If that does not help, the certificate is not trusted on this device; see [Troubleshooting](16-troubleshooting.md). |
| "There is no passkey yet." | Ask the administrator to open the enrolment. |
| "There is no user yet." | Steward has just been installed. Create the first administrator; see [Installation](13-installation.md). |

### On the phone

Signing in works the same. The passkey question is that of your phone. By default the window lock does not apply on the phone.

![Signing in on the phone.](../img/02a-signin/phone-password.webp)
![Steward waits for your passkey.](../img/02a-signin/phone-passkey.webp)

The list of login sessions is wider than the screen. Swipe it sideways to reach the buttons.

![Your login sessions on the phone; the table scrolls sideways.](../img/02a-signin/phone-sessions.webp)

## Installing Steward as an app

You can use Steward in a browser tab, but it can also be installed as an app. It then has its own icon and window without an address bar. It is the same website, so there is nothing to update.

On a computer with Chrome or Edge:

1. Open Steward and sign in.
2. Choose the install icon at the right of the address bar. If you do not see it, look for the install option in the browser's menu.
3. Confirm. Steward opens in its own window.

The app icon offers shortcuts to **Terminal** and **Status**. The terminal is for administrators only. The number on the icon, or in front of the page title, tells how many things wait for you; see [The number on the app icon](09-notifications-and-scheduled-tasks.md#the-number-on-the-app-icon).

> **Note:** Installing needs a certificate that your device trusts, except on `http://localhost`. If the option is missing, ask your administrator.

### On the phone

- **Android, Chrome:** open Steward, open the browser's menu and choose to install the app or add it to the home screen.
- **iPhone or iPad, Safari:** open Steward, choose the share button and then **Add to Home Screen**.

Steward does not work without a connection. If your phone cannot reach it, you see a page that says so, first in Dutch and below that in English. Turn on the VPN or connect to your own network, and choose **Try again**.

![The page you see when the phone cannot reach Steward; choose Try again when you are connected.](../img/02a-signin/phone-offline.webp)

## The main screen

After signing in you see the chat page: your chats on the left and the open chat on the right.

![The main screen on a computer with its parts numbered.](../img/02b-tour/tour.webp)

| Number | Part | What it is for |
|---|---|---|
| 1 | Sidebar | All your chats, with search, tags and the archive. See [Managing chats](03-managing-chats.md). |
| 2 | Title | The name of the open chat. Click it to give the chat another name. |
| 3 | Level | How much Claude may do without asking. See [Permissions and safety](06-permissions-and-safety.md). |
| 4 | Changes | How many changes were made in this chat. Click for the list. Hidden when there are none. |
| 5 | **Ctrl-C** | Stops what Claude is doing. Pale when there is nothing to stop. |
| 6 | ⋯ | Everything you can do with this chat: fork, find, export and more. See [The chat menu](03-managing-chats.md#the-chat-menu). |
| 7 | ☰ | The menu to the other pages. |
| 8 | Status line | What Claude is doing now, or **Ready**. |
| 9 | Usage | Tokens in this chat, context, limits and costs. See [Status and usage](10-status-and-usage.md). |
| 10 | Messages | Your messages and Claude's answers. See [Reading answers and results](05-reading-answers-and-results.md). |
| 11 | Log | **Log: literal output** opens the exact output of commands. |
| 12 | Choices | Model, effort, view, and switches for this chat. |
| 13 | Estimate | What it would cost to continue here compared with a new chat. |
| 14 | Input box | Here you write, attach files and send. |

Parts 12 to 14 are explained in [Writing messages](04-writing-messages.md).

If the window is narrow, some buttons at the top move into the ⋯ menu.

A bell appears at the right edge of the chat when something in another chat waits for you. Click it to go there. See [The bell and the marks in Steward](09-notifications-and-scheduled-tasks.md#the-bell-and-the-marks-in-steward).

### On the phone

The phone shows one thing at a time. The chat fills the screen and the list of chats is behind the button at the top left.

![The main screen on the phone with its parts numbered.](../img/02b-tour/phone-tour.webp)

1. **‹** opens the list of chats.
2. The level of this chat.
3. **■ Stop** stops what Claude is doing.
4. **⋯** opens the chat menu. The controls that do not fit at the top are here too, under **Bar**.
5. **☰** opens the menu to the other pages.
6. **🔍** opens the command palette, where you search and choose commands.
7. The status line, with context and limits in short. Tap it for the complete block; tap again to close it.
8. The messages.
9. The log with literal output.
10. **⚙** opens model, effort, view and the switches. A dot on the button means that something differs from the standard.
11. The message field.
12. The extra tools (MCP) that are on in this chat.
13. Send.

![After a tap, the status line shows tokens, context, limits and costs.](../img/02b-tour/phone-status.webp)

The title of the chat is not shown at the top of the phone screen. You find it in the list of chats, where you can also change it.

The back button of your phone first closes an open menu, window or list. It does not make you leave the chat.

## The menu

The ☰ menu takes you to the other pages. The page you are on is marked with a dot.

![The menu as an administrator sees it.](../img/02b-tour/menu.webp)

| Item | What it does |
|---|---|
| **Chat** | Back to the chat you last had open in this tab. |
| **Side by side** | Switches the page with two or three chats next to each other on or off. See [Side by side](03-managing-chats.md#side-by-side). |
| **Terminal** | A terminal on the Steward machine. Administrators only. See [chapter 12](12-terminal-local-model-and-developer-tools.md). |
| **Status** | Health, usage and login sessions. See [Status and usage](10-status-and-usage.md). |
| **Memory** | The notes that Claude can use. See [chapter 11](11-memory-users-and-claude-configuration.md). |
| **📋 Work plans** | All plans and their progress. See [Work plans](07-work-plans.md). |
| **🔎 Code review** | Have code checked. Administrators only, and only if it has been set up. |
| **Users** | Accounts. Administrators only. |
| **Settings** | Settings for all of Steward. Administrators only. See [Settings](08-settings.md). |
| **Help** | This manual, opened at the part about the page you are on. See [The built-in Help](#the-built-in-help). |
| **🦙 Local model** | Starts or stops the model on your own machine; the dot shows its state. Administrators only, if set up. |
| **🐞 Report bug** | Report something that does not work. Only if Forgejo, a server for code and issues, has been connected. |
| **💡 Request feature** | Report a wish, in the same way. |
| **📋 Forgejo issues** | The list of reports. |
| **Language** | The language of the interface; see [Language and theme](#language-and-theme). |
| **Log out** | Ends your login session on this device. |

The last line shows the version and, if its address is known, the link **Source code**; see [Licence and source code](01-introduction.md#licence-and-source-code). A user sees a shorter menu.

![The menu as a user sees it, without the pages for administrators.](../img/02b-tour/menu-user.webp)

On the other pages, **← Back** returns you to where you were. <kbd>Escape</kbd> does the same.

### On the phone

The menu is the same, without **Side by side**. There is no room for that on a phone.

![The menu on the phone.](../img/02b-tour/phone-menu.webp)

## The command palette

The command palette is the quickest way to anything: a command, a chat, a page or a message. Press <kbd>Ctrl</kbd>+<kbd>K</kbd>. It works on every page except **Terminal**.

![The command palette just after opening.](../img/02b-tour/palette.webp)

Type a few letters. They do not have to be next to each other. Choose with <kbd>↑</kbd> and <kbd>↓</kbd> and press <kbd>Enter</kbd>. <kbd>Escape</kbd> or ✕ closes the palette.

![Searching in the palette finds commands, chats and messages.](../img/02b-tour/palette-search.webp)

| Group | What is in it |
|---|---|
| **Needs you** | Chats that wait for your answer or permission. |
| **Recent** | The last five things you chose here. |
| **Navigation** | Commands to move around, such as previous and next chat. |
| **Chat** | Commands for the open chat, such as fork and export. |
| **Composer** | Commands for writing, such as the large editor. |
| **Pages** | All pages you may open. |
| **Chats** | The eight newest chats. While you type: all chats whose name matches. |
| **Messages** | From two letters: up to eight messages with this text. Archived chats are not searched here; use the [search field in the sidebar](03-managing-chats.md#searching). |

If nothing matches you see "Nothing found."

These commands also have their own keys:

| Keys | Command |
|---|---|
| <kbd>Alt</kbd>+<kbd>N</kbd> | New chat |
| <kbd>Alt</kbd>+<kbd>↑</kbd> / <kbd>Alt</kbd>+<kbd>↓</kbd> | Previous or next chat |
| <kbd>Ctrl</kbd>+<kbd>F</kbd> | Find in this chat |
| <kbd>Alt</kbd>+<kbd>A</kbd> | Show the archive |
| <kbd>Alt</kbd>+<kbd>F</kbd> | Fork the chat |
| <kbd>Alt</kbd>+<kbd>E</kbd> | Export the chat |
| <kbd>Alt</kbd>+<kbd>T</kbd> | Tasks panel |
| <kbd>Alt</kbd>+<kbd>X</kbd> | Context card |
| <kbd>Alt</kbd>+<kbd>L</kbd> | Open or close the log |
| <kbd>Alt</kbd>+<kbd>P</kbd> | Plan first on or off |
| <kbd>Alt</kbd>+<kbd>B</kbd> | Side question |
| <kbd>Alt</kbd>+<kbd>M</kbd> | Large editor |

The palette also has commands without a key: collapse or expand all turns, and search all chats in the sidebar. For a list of all keys, press <kbd>Ctrl</kbd>+<kbd>/</kbd> or choose **⌨** next to the view. See also [Quick reference](17-quick-reference.md).

### On the phone

Tap **🔍** at the top right. Tap the item you want, or type to search.

![The command palette on the phone.](../img/02b-tour/phone-palette.webp)

## The built-in Help

This manual is part of Steward. Everyone who is signed in can read it, administrators and users alike.

Choose ☰ and then **Help**. The Help opens at the section about the page you are on: on the page **Status** you get the part about that page, and in **Settings** the part about the open tab. The command palette has **Help** too, in the group **Pages**.

![The Help, opened from the page Claude configuration: the contents on the left and the text on the right.](../img/02d-help/help.webp)

1. **← Back** leaves the Help and returns to where you were, no matter how many chapters you read. To go back one chapter, use the back button of your browser.
2. **Search the manual**.
3. ☰, the menu to the other pages.
4. **All chapters and sections** shows the complete list of contents.
5. The chapters, with the sections of the chapter that is open. The current chapter has another colour.
6. The text. The section you came for has a light background.

Click a picture to see it larger. At the end of a chapter you find buttons to the previous and the next chapter.

From a chat, from **Side by side** and from **Terminal**, the Help opens in a new tab. A message you were typing, or a permission request that waits, stays as it is. **← Back** closes that tab.

The manual is in English. If your interface is in Dutch, the buttons of the Help are in Dutch and a line above the text says that the manual is in English.

> **Tip:** Every chapter and section has its own address. Copy it from the address bar to point somebody else to it. They have to sign in to Steward to read it.

### Searching the Help

Type one or more words in **Search the manual**. The results appear while you type.

![Searching the Help: each result shows the section, the chapter and a piece of the text.](../img/02d-help/search.webp)

- A section is found only when all your words occur in it, in any order. Part of a word is enough: "snap" also finds "snapshot".
- The best results come first; words in a heading count for more than words in the text. At most 30 sections are shown.
- Click a result, or press <kbd>Enter</kbd> to open the first one. <kbd>Escape</kbd> closes the results.

If you see "Nothing found.", use fewer words, or a word that you see on the English screen.

### The ? in a window

Three windows have a small **?** at the top right. It opens the section about that window in a new tab.

![The ? at the top right of the permission window.](../img/02d-help/mark.webp)

| Window | What the ? explains |
|---|---|
| **Permission requested** | [The permission window](06-permissions-and-safety.md#the-permission-window). When Claude presents a plan: [Approving a plan](06-permissions-and-safety.md#approving-a-plan). |
| **🔐 Access for this work plan** | [Starting a work plan](07-work-plans.md#starting-a-work-plan) |
| **Context window** | [The context window](05-reading-answers-and-results.md#the-context-window) |

The **?** never answers the question in the window. The request keeps waiting while you read, and you answer it afterwards.

### The manual as a PDF

Choose **Download as PDF**, below the contents. The PDF has the same text and pictures, with page numbers, and is meant for printing and for reading without a connection.

The message "This file belongs to a newer version of Steward and is shown after its restart." means that an update is being installed. Try again after the restart.

> **Tip:** Administrators: keep a copy of the PDF outside the Steward machine. The Help cannot be read when Steward itself does not work, and that is when you need [Maintenance and recovery](15-maintenance-and-recovery.md).

### On the phone

The Help works the same, with the contents behind the button **Contents**. Tap a chapter or section and the list closes. **Download as PDF** is at the bottom of that list. The search results cover the page; tap next to them to close them. Wide tables scroll sideways, and a tap on a picture opens it full screen.

![The Help on the phone.](../img/02d-help/help-phone.webp)
![The contents, after a tap on the button.](../img/02d-help/contents-phone.webp)

The **?** is at the top right of the window here too, apart from the buttons with which you answer.

![The ? in the permission window on the phone.](../img/02d-help/mark-phone.webp)
![The ? in the access window of a work plan, next to the handle.](../img/02d-help/access-phone.webp)

## Language and theme

**Language.** Open ☰ and choose **EN** or **NL** (Dutch) at **Language**. Only the interface changes; Claude answers in the language you write in. If an administrator changes the language, it changes for the whole site. If a user does, it changes only in that browser.

**Theme and text size.** Go to **Settings**, tab **General**. **Theme** is **Dark** (standard), **Light** or **Follow system**. **Text size in chat** has four sizes, from **Small** to **Extra large**. Both are stored in this browser only, so each device can differ.

![Language, theme and text size on the Settings page.](../img/02b-tour/look.webp)

![The same chat screen in the dark theme.](../img/02b-tour/dark.webp)

> **Administrators only:** A user has no access to **Settings**, and so always has the dark theme and the normal text size.

More in [Language and appearance](08-settings.md#language-and-appearance).

### On the phone

The settings are the same. Choose a larger text size here if you find the messages hard to read; your computer keeps its own size.

![Language and appearance on the phone.](../img/02b-tour/phone-look.webp)

## Your first chat

Begin with a question that only looks at something. That is a safe way to see how Claude works.

![A new, empty chat.](../img/02c-first/new.webp)

1. Choose **+ New chat**. An empty chat opens.
2. Check the level. A new chat normally starts on **Reading free**: Claude may read on the Steward machine without asking, but asks before it changes something and before every command on another machine.
3. Type your question, for example "Which machines are running low on disk space?" Name the machine if you know it.
4. Press the send button. The chat now gets a name, taken from the start of your message, and appears in the sidebar.

The status line shows what Claude is doing. You can leave the page or close the browser; the work goes on.

### Giving permission

If Claude wants to do something that the level does not allow, it stops and asks.

![A permission request with the machine, the command and the two answers.](../img/02c-first/permission.webp)

1. The machine on which it happens.
2. The exact command.
3. **Deny**: it does not happen. Claude hears that and looks for another way or asks what you want.
4. **Allow**: it happens this once.

Do you not understand the command? Choose **Deny** and ask Claude to explain it. The other answers are in [Permissions and safety](06-permissions-and-safety.md).

### Reading the answer

When Claude is finished, the answer appears and the status line says **Ready**. The steps it took are folded into one line above the answer; click it to see them.

![The finished answer, with the steps folded above it.](../img/02c-first/answer.webp)

Ask your next question in the same chat as long as it is about the same subject. For another subject, start a new chat: that keeps the context small and the answers better.

> **Tip:** Say what you want to achieve and what must not change: "Find out why the website is slow. Do not restart anything."

### On the phone

Tap **‹** and then **+ New chat**, type your question and tap ➤. A permission request opens as a window over the chat, with the answers below each other. You cannot swipe it away by accident; you choose an answer.

![A new chat on the phone.](../img/02c-first/phone-new.webp)
![A permission request on the phone.](../img/02c-first/phone-permission.webp)

![The answer on the phone.](../img/02c-first/phone-answer.webp)

Want to hear on your phone when Claude needs you? An administrator can turn on [notifications](09-notifications-and-scheduled-tasks.md#notifications-on-your-devices).
