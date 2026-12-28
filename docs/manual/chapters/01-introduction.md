# Introduction

This chapter explains what Steward is, which words it uses, what each role may do, and which information leaves your network. Read it once before you start; the other chapters build on it.

## What Steward is

Steward is a website on your own network in which you work with Claude, the AI model made by Anthropic. You write what you want in ordinary language. Claude can then look things up on your machines, run commands, change files, and tell you what it found or did.

Steward runs on one machine in your network, called the **Steward machine**. From there it reaches your other machines, for example a hypervisor, a firewall or a web server. Under the surface it uses Claude Code, Anthropic's command line program. Steward adds a chat screen, a permission system, a history, notifications, and tools for longer jobs.

![Claude wants to run a command and Steward asks you first: the question names the machine and the exact command.](../img/02c-first/permission.webp)

Steward is meant for people who look after their own servers and services: at home, in a small office or in a small team. It helps you to:

- find out what is wrong with a machine or a service;
- carry out maintenance while you keep control of every change;
- hand over a long job as a plan and follow it from your phone;
- have a check carried out at fixed times and hear about it only when something needs attention;
- keep notes about your systems that Claude can use later.

Steward is not a public service. It answers only on the networks that were set during installation, such as your own network and your VPN (an encrypted connection from outside to your network).

> **Warning:** Claude can make mistakes. Read a command before you allow it, and keep back-ups of everything you cannot afford to lose.

## Key ideas

These words return in every chapter.

| Word | What it means |
|---|---|
| Chat | One conversation with Claude, with its own history, model and permissions. Chats are stored on the Steward machine. |
| Turn | One message from you plus everything Claude does until its answer is finished. A turn can contain many actions. |
| Action | One step that Claude takes: read a file, run a command, change a file, open a web page. |
| Machine | A computer or service that Claude can reach. Permissions can differ per machine. |
| Level | How much Claude may do in this chat without asking you. The levels are **Plan first**, **Strict**, **Reading free** and **Everything free**. |
| Rule | A more precise agreement, for example "on this machine, read only" or "always allow this command in this chat". Some fixed rules can never be switched off. |
| Permission request | The question Steward asks you when an action is not allowed by the level or a rule. You choose allow or deny. |
| Model | The version of Claude that answers. Larger models think better but use more. |
| Effort | How much thought the model puts into an answer. |
| Token | The unit in which a model counts text: a short word or part of a word. Your use and limits are measured in tokens. |
| Context | Everything the model takes into account at this moment: your messages, its answers and the output it has read. The context has a maximum size. When it gets full, it is summarised (compacted) or you continue in a new chat. |
| Usage limits | Your Claude subscription has a limit per five hours and per week. Steward shows how far you are. |
| Work plan | A written list of steps that Steward carries out one by one, each in its own chat. |
| Sub-chat | A chat that belongs to another chat, for example one step of a work plan or a helper that Claude started. |
| Fork | A copy of a chat, so that you can try another direction without disturbing the original. |
| Handoff | A new chat that starts with a summary of the old one. |
| Memory | Notes about you and your systems that Claude can use in later chats. |
| Profile | Saved settings with which you can start a new chat. |

More about [levels and rules](06-permissions-and-safety.md), [work plans](07-work-plans.md), [usage and limits](10-status-and-usage.md) and [memory](11-memory-users-and-claude-configuration.md).

## Roles: administrator and user

Every account has one of two roles.

- An **administrator** can use everything.
- A **user** can chat and run work plans in their own chats, but cannot change how Steward works and cannot give Claude lasting freedom.

A user can:

- start chats and use the levels **Plan first**, **Strict** and **Reading free**;
- allow or deny each permission request in their own chats;
- set a machine to ask or read-only in a chat;
- use profiles, tags, search, forks and export for their own chats;
- run work plans in their own chats;
- see the status page, their own usage and their own login sessions;
- read the memory notes;
- read this manual in the Help and download it as a PDF;
- report a bug and view the list of issues, if that link has been set up.

### What a user cannot do

| Subject | What is refused |
|---|---|
| Other people's chats | See, search or open them. Steward acts as if they do not exist: "Unknown chat." |
| **Everything free** | Choose this level, for a new chat, an existing chat or in answer to a permission request. **Run, everything allowed** is refused too. |
| Machines | Set a machine to free. |
| Standing permissions | Free a whole machine, in this chat or in all chats. A user answers each request once, or allows [one kind of read-only command](06-permissions-and-safety.md#allowing-one-kind-of-command) in a chat. |
| Chats with extra freedom | Work in a chat that an administrator set to **Everything free** or gave a free machine: send messages, allow a request, answer a question, change its switches, or start, steer or change a work plan. You can still read it, stop it, deny a request (without a reason), pause or stop an item, rename, tag, archive or delete it, and fork it: the copy starts on **Strict**. |
| Users | See the list of accounts, or add, change or remove one. |
| Settings | Open the **Settings** page or change anything on it. This includes the theme and the text size. |
| Sign-in security | Switch the passkey requirement on or off. |
| Login sessions of others | See them or sign them out. Your own sessions you can. |
| Connections | Switch MCP servers (extra tools for Claude) on or off, or test them. |
| Scheduled tasks | See or change them, or confirm a task that Claude proposes. |
| Notifications | Turn on or receive push notifications. |
| API keys | Create or revoke keys for other systems. |
| Memory | Create, change or delete a note. |
| Work plan files | Change a plan on the **Work plans** page, or see why a plan has stalled. Viewing and running is allowed. |
| Files | Use the file viewer, restore a file or go back to a saved state, or get path suggestions after `@`. |
| **Git changes** | View the changes in code folders. |
| Terminal | Open the terminal or the list of terminal sessions. |
| Local model | See its state, start or stop it, or choose it for a chat. |
| Claude configuration | View or change it. |
| Reviews | Use the code review page or have a plan reviewed by another model. |
| Issues | Comment on or close an issue. |
| Reports | Use **Report this** without an open chat. |
| Maintenance | Start a back-up, run the dependency scan, see the version of the command line program, apply repairs from the self-check, or see the **History** of events. |

Some of these buttons are not shown to a user. Others are visible, but give a message that this is for administrators. If you miss something, ask your administrator.

## What leaves your network

Steward itself runs in your network, but the model does not. Know this before you share something.

### What always goes to Anthropic

Claude answers on Anthropic's computers. Everything it needs is sent there through Claude Code:

- your messages, including attachments and pasted text;
- the earlier part of the chat;
- the content of files and the output of commands that Claude reads;
- the memory notes and instructions that Claude uses.

Only when the administrator has switched it on (`limits.usage_fetch`, off by default), Steward itself also asks Anthropic every 5 to 30 minutes how much of your usage limits is left. What Anthropic does with your data depends on your agreement with Anthropic; see its [privacy centre](https://privacy.claude.com/).

Steward itself collects nothing about you: it has no telemetry and no server of its own, and the pages load nothing from elsewhere on the internet.

> **Warning:** Do not put passwords or keys in a chat. If Claude reads a file that contains a secret, that secret is part of what is sent.

When Claude searches the web or opens a page, that site or search service receives the request. An MCP server that you connect receives what Claude asks of it.

### What goes out only if you set it up

| Option | What is sent, and where |
|---|---|
| Push notifications in the browser | A title, a short text and the reference to the chat, through the push service of the browser's maker. |
| ntfy, Telegram, Gotify or a webhook | The kind of event, a fixed text, the machine name and a link. The chat title only if you choose that. |
| Home Assistant | The events and states you connect, to your own Home Assistant. |
| Review by Gemini | The plan or the code to be reviewed, to Google. |
| Issues in Forgejo | Your report, to the Forgejo server you chose. |
| Dependency scan | The names and versions of software packages, to the npm registry and to api.osv.dev. |
| Back-up to another machine | The back-up, to a machine you chose. |
| Dictating | Your recording, to the speech server you chose. |
| Local model | The chat, to a model on your own machine instead of Anthropic. |

### What stays on the Steward machine

- The database with all chats, titles, tags and profiles.
- Accounts. Passwords are stored only as a hash, a code from which the password cannot be read back. Your passkey's secret never leaves your own device.
- Settings, work plans, schedules, memory notes and attachments. Parts of these reach Anthropic only when Claude uses them in a chat.

An administrator can open the chats of all users. The database is not encrypted, so the administrator has to protect the disk and the backups; see [Where everything is](15-maintenance-and-recovery.md#where-everything-is).

Exports and reports are checked for known kinds of secrets, which are replaced. No filter finds everything, so read an export before you share it.

## Licence and source code

Steward is free software. Copyright © 2026 Steward contributors. You may use it, study it, change it and pass it on under the GNU Affero General Public License, version 3 only (`AGPL-3.0-only`). This manual is part of Steward and has the same licence. Steward comes without any warranty.

In short, and without replacing the text of the licence:

- Whoever passes on Steward or a changed version does so under this same licence, with the source code.
- Whoever lets others use a **changed** version over a network offers them the source code of that version.
- Running it for yourself, changed or not, does not oblige you to publish anything.

The text of the licence is in the file `LICENSE` of the source code; the licences of other people's software in Steward are in `THIRD_PARTY_NOTICES.md`. The link **Source code**, next to the version at the bottom of the ☰ menu, leads to the source of the Steward that you use. It is there when an address is known; the administrator sets it with [`ui.source_url`](14-configuration-reference.md#section-ui).

Claude and Claude Code are not part of Steward. They belong to Anthropic and have their own terms.

## How to use this manual

If you are new, read [Getting started](02-getting-started.md) and carry out your first chat. Then read [Permissions and safety](06-permissions-and-safety.md), because that decides what Claude may do. Look up the rest when you need it.

The whole manual is also inside Steward: choose ☰ and then **Help**. It opens at the part about the page you are on, and you can search in it. From there you can download the manual as a PDF. See [The built-in Help](02-getting-started.md#the-built-in-help).

| You want to | Read |
|---|---|
| Sign in, find your way and send a first message | [Getting started](02-getting-started.md) |
| Find, sort, archive or copy chats | [Managing chats](03-managing-chats.md) |
| Write, attach, dictate, queue or stop | [Writing messages](04-writing-messages.md) |
| Understand answers, changes and output | [Reading answers and results](05-reading-answers-and-results.md) |
| Decide what Claude may do | [Permissions and safety](06-permissions-and-safety.md) |
| Hand over a long job | [Work plans](07-work-plans.md) |
| Change language, look, defaults or security | [Settings](08-settings.md) |
| Be warned, or have checks run by themselves | [Notifications and scheduled tasks](09-notifications-and-scheduled-tasks.md) |
| Follow usage and health | [Status and usage](10-status-and-usage.md) |
| Manage notes, accounts and instructions | [Memory, users and Claude configuration](11-memory-users-and-claude-configuration.md) |
| Use the terminal or a model of your own | [Terminal, local model and developer tools](12-terminal-local-model-and-developer-tools.md) |
| Install, configure and maintain Steward | [Installation](13-installation.md), [Configuration reference](14-configuration-reference.md), [Maintenance and recovery](15-maintenance-and-recovery.md) |
| Solve a problem | [Troubleshooting](16-troubleshooting.md) |
| Look up a key or a symbol | [Quick reference](17-quick-reference.md) |

The manual uses these conventions:

- Text in **bold** is exactly what you see on the English screen. How to switch the language is described in [Language and theme](02-getting-started.md#language-and-theme).
- Numbers in a figure match the numbered list or table below it.
- Keys look like this: <kbd>Ctrl</kbd>+<kbd>K</kbd> means hold the first key and press the second.
- The parts called "On the phone" say what is different on a small screen.
- **Tip** is a shortcut, **Note** is something that is good to know, **Warning** protects you from loss, and **Administrators only** marks what a user cannot do.

The names, machines and addresses in the figures are examples. This manual describes Steward 1.98.
