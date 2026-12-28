# Memory, users and Claude configuration

This chapter is about three pages that decide what Claude knows, who may use Steward, and which tools and instructions Claude Code gets. Everyone may read the **Memory** page. **Users** and **Claude configuration** are for administrators only.

## Memory

The memory is a folder of notes that Claude keeps for itself: addresses of machines, agreements, your preferences. Claude reads the index `MEMORY.md` at the start of a chat, and opens the other notes when they fit your question. A running chat keeps the index of its start until the chat is summarised. Changed working rules (`werkregels.md`) go along with your next message. On the **Memory** page you can read the notes and correct them. Open it with **☰** → **Memory**.

> **Note:** There is one memory for the whole installation. Every signed-in user can read all notes. Only an administrator can add, change or delete them.

### The list of notes

![The list of notes. The index is always at the top.](../img/11a-memory/list.webp)

1. **Filter by name or description** shows only the notes that contain your text. It does not search inside the notes.
2. The index, marked with ★.
3. A note, with its description, type, size and the time of the last change. Click it to open it.
4. **+ New note** starts a new note (administrators only).

### Reading and changing a note

![An open note.](../img/11a-memory/edit.webp)

1. **← All notes** goes back to the list. If you have unsaved changes, Steward asks first.
2. The text of the note. The block between the two lines `---` at the top holds the name, the description and the type.
3. **Save** stores the note. <kbd>Ctrl</kbd>+<kbd>S</kbd> does the same. Claude uses the new text from the next message.
4. **Reload** reads the note again and drops your changes, after a question.
5. **Delete** removes the note, after a question.

Claude can change a note while you have it open. Steward then refuses to save and says **Changed in the meantime (by Claude?)**. Copy your text, click **Reload** and make your change again.

Before every change and deletion Steward keeps the old version on the server, up to 50 per note. The page cannot put an old version back; an administrator can copy it from the `back-ups/memory` folder in Steward's data folder.

### Making a new note

1. Click **+ New note**.
2. Type a name. Use letters, digits, `-`, `_` and `.`. Steward adds `.md` if you leave it out.
3. Fill in `name` and `description` at the top, and write the note below the second `---`.
4. Click **Save**.
5. Open `MEMORY.md` and add a line for the note. Without that line Claude does not find it.

![A new note with the ready-made block at the top.](../img/11a-memory/fresh.webp)

A line in the index is a link with a short description:

```markdown
- [Solar panels](solar-panels.md) — type, position and expected yield
```

Inside a note, Claude often refers to another note as `[[backups]]`. These links help Claude; you cannot click them on this page.

When you delete a note, also remove its line from `MEMORY.md`. The index itself cannot be deleted. An empty note cannot be saved, and a note may be at most 200 kB.

### Notes with a secret

Passwords, tokens and keys do not belong in the memory. If a note contains something that looks like one, the page shows `***` in its place and the note is read-only. Steward also refuses to save a text with a secret in it.

![A note with a masked password. Save is off.](../img/11a-memory/masked.webp)

To repair such a note, remove the secret from the file on the server, or delete the note and make a new one. If the secret was real, change it as well.

### On the phone

The list and the editor use the full width. The buttons **Save**, **Reload** and **Delete** are below the text field, so scroll down to reach them. The keyboard shortcut is not available.

![The list of notes on a phone.](../img/11a-memory/phone-list.webp)
![An open note on a phone.](../img/11a-memory/phone-edit.webp)

## Users

> **Administrators only:** Other users do not have **Users** in the menu.

Open the page with **☰** → **Users**. These are accounts of Steward only; they have nothing to do with the accounts on the server.

![The users page.](../img/11b-users/users.webp)

1. **Disable** or **Enable**
2. **Make admin** or **Make user**
3. **New password**
4. The form for a new user, only when [more users](#one-user-or-more) are allowed

The table shows for each user the role, the status (**active** or **disabled**), the number of passkeys and the number of login sessions.

### Roles

| Role | May | May not |
|---|---|---|
| **admin** | Everything. | – |
| **user** | Chat in their own chats, run work plans, allow single actions, read the memory. | See the chats of others; use **Everything free** or standing rules; use settings, users, scheduled tasks, terminal, local model, code review or Claude configuration; change the memory. |

More about what a `user` can allow is in [Permissions and safety](06-permissions-and-safety.md).

### One user or more

Steward has one user by default. Everybody on a Steward works through the same Claude sign-in, and a Claude subscription is meant for the person who bought it. For more users, use an API key: Anthropic then bills the use to the owner of the key. Read Anthropic's [terms for Claude Code](https://code.claude.com/docs/en/legal-and-compliance) first.

1. Sign in to Claude with API billing on the server:

   ```bash
   sudo -iu steward /home/steward/.local/bin/claude auth login --console
   ```

2. Set this in `/etc/steward/steward.toml`, under `[auth]`:

   ```toml
   multi_user = true
   ```

3. Restart Steward:

   ```bash
   sudo steward restart
   ```

Instead of step 1, you can put a line `ANTHROPIC_API_KEY=` with your key in `/etc/steward/env`. Claude Code then uses that key, but the commands that Claude runs can read it too.

> **Note:** Steward does not check which sign-in you use. Without `multi_user`, you cannot add a second user or enable a disabled one while another account is active. Accounts that were already active keep working.

### Adding a user

This needs `multi_user = true`; see [One user or more](#one-user-or-more).

1. Under **New user**, type a name: lower-case letters, digits, dot, dash or underscore, at most 32 characters, starting with a letter or digit.
2. Type a password of at least 8 characters (the default minimum).
3. Choose the role: **user** or **admin**.
4. Click **Create**.
5. If the second factor is on, open the enrolment window for the new user on the server, so that they can add their first passkey:

```bash
steward user passkey-enroll bob
```

The window stays open for 15 minutes. You can give another time, from 1 to 60 minutes, at the end of the command. The user signs in with the password within that time and follows the steps to add a *passkey*: a key on a phone or computer, unlocked with a fingerprint, face or PIN. See [Getting started](02-getting-started.md).

### Changing a user

| Button | What it does |
|---|---|
| **Disable** | After a question, ends all sessions of the user at once, blocks new logins and stops the running work of the user: work plans, answers and background tasks. The chats stay. |
| **Enable** | Lets the user log in again. |
| **Make admin**, **Make user** | Changes the role after a question. It takes effect at once. |
| **New password** | Opens a field in the row. **Save** sets the password and logs the user out everywhere; **Cancel** closes the field. |

![Setting a new password for bob.](../img/11b-users/password.webp)

When you change your own account, the question also says **This is your own account.** You cannot disable your own account, and the last active administrator cannot be disabled or made a `user`.

There is no button to delete a user; disable the account instead. If nobody can log in as administrator any more, use the recovery commands in [Maintenance and recovery](15-maintenance-and-recovery.md).

### On the phone

The table is wider than the screen. Swipe it to the left to reach the buttons, which are stacked per user. The name column slides out of view, so check first which row you need. The form for a new user is below the table.

![The table on a phone, swiped to the left.](../img/11b-users/phone-users.webp)
![The form for a new user on a phone.](../img/11b-users/phone-new.webp)

## Claude configuration

> **Administrators only:** The files on this page steer Claude for everybody.

This page changes the configuration files of Claude Code without a terminal. Steward asks before it drops text that you typed and did not save. A file that is not valid UTF-8 is refused here; change it in the [terminal](12-terminal-local-model-and-developer-tools.md#the-terminal-page). The same holds for a memory note. It is not in the menu. Open it with the link **Claude configuration: …** on the [Settings](08-settings.md) page, or press <kbd>Ctrl</kbd>+<kbd>K</kbd> and type its name.

There are four tabs: **MCP servers**, **Commands, skills, agents**, **CLAUDE.md** and **Hooks**.

> **Warning:** Not everything here applies to chats in Steward. The text at the top of the page says so: MCP servers apply to Steward chats. CLAUDE.md, commands, skills, agents and hooks apply to Claude Code in the [terminal](12-terminal-local-model-and-developer-tools.md#the-terminal-page).

### On the phone

The tabs do not all fit. Swipe the row of tabs to the left for **CLAUDE.md** and **Hooks**. The row stays at the top while you scroll.

![The page on a phone, with the first two tabs in view.](../img/11c-config/phone-mcp.webp)

## MCP servers

An *MCP server* is a program that gives Claude extra tools, for example to read your home automation. This tab lists the servers, and lets you add and remove them. Switching a server on or off per chat is explained in [Writing messages](04-writing-messages.md); the general switches are in [Settings](08-settings.md).

![Adding a server. Steward shows the full command before it saves anything.](../img/11c-config/mcp.webp)

1. **Remove** deletes the server for Steward and for Claude Code. You must type its name to confirm. **Off for Steward** in the line above means that the server exists but Steward does not use it.
2. The name of the new server: letters, digits, `-`, `_` and `.`, at most 64 characters.
3. The definition of the server as JSON.
4. **Check and show command** checks the definition and shows what will start. Nothing is saved yet.
5. **Import several** does the same for a text with more than one server.
6. The preview, with an **Add** button per server.

To add a server:

1. Type the name and paste the definition. There are two kinds: a program on this server, or an address on the network.

   ```json
   { "command": "npx", "args": ["-y", "weather-mcp-server"] }
   ```

   ```json
   { "type": "http", "url": "https://mcp.example.lan/mcp" }
   ```

2. Click **Check and show command** and read the command. Values of `env` and `headers` are hidden as `***`.
3. Click **Add** and confirm. The question shows the command once more.
4. Steward saves the server and tests the connection. You see **connection OK** with the number of tools, or the reason of the failure. After a failed test the server stays in the list.

> **Warning:** An MCP server is a program that runs with the rights of Steward. Add only servers that you trust.

To copy servers from another program, paste the whole block `{"mcpServers": …}` and click **Import several**. Each server gets its own line, with an error or an **Add** button. You add them one by one, at most 50 per import.

An existing name is not overwritten: remove the old server first. Keys that Steward does not know are refused, so that a typing error does not start something else. Steward keeps a copy of the old file before each change.

### On the phone

The form is the same. The preview and its **Add** button are at the very bottom, below the two buttons.

![The preview with the Add button on a phone.](../img/11c-config/phone-preview.webp)

## Commands, skills and agents

- A **slash command** is a ready-made message that you call with `/name`.
- A **skill** is a set of instructions that Claude uses when the task fits.
- A **subagent** is a helper with its own instructions, to which Claude can hand over a part of the work.

![The list of slash commands.](../img/11c-config/files.webp)

Choose **Slash commands**, **Skills** or **Subagents** in the list. Click a name to open it, or **+ New** to make one. **link, read only** marks an entry that points to another place; you cannot change it here. **deleted** marks an entry that you can still put back.

![Editing a slash command.](../img/11c-config/editor.webp)

1. **← Back to the list** closes the editor. It asks first if you have unsaved changes.
2. **Save** stores the file. It applies to newly started Claude processes.
3. The list of earlier versions, by date and time. Steward keeps up to 20 per file.
4. **Restore version** puts the chosen version back. The current text is kept as a version too.
5. **Delete** removes the entry after a question. Steward keeps the last version.

For a new entry, type a name of lower-case letters, digits, `-` and `_` (at most 64 characters), and fill in the description at the top. To bring back a deleted entry, open it, choose a version and click **Restore version**.

Steward refuses to save a file that:

- has `allowed-tools`, `hooks`, `permissionMode` or `permissions` in the block at the top, because tools could then run without a permission question;
- contains something that looks like a password, token or key;
- was changed by someone else since you opened it.

If you open a file that breaks one of the first two rules, the page says **Cannot be saved as it is: …** with the reason.

### On the phone

The list and the editor fill the width. The version list and the buttons are below the text field.

![The list of commands on a phone.](../img/11c-config/phone-files.webp)
![The editor on a phone.](../img/11c-config/phone-editor.webp)

## CLAUDE.md files

`CLAUDE.md` holds standing instructions for Claude Code. There can be several; the tab shows them in the order in which Claude Code loads them.

![The CLAUDE.md files, in loading order.](../img/11c-config/md.webp)

| Label | Meaning |
|---|---|
| **user** | For all work of this account. |
| **project** | For the working folder of Steward. |
| **local** | For the working folder, usually not shared with others. |
| **nested** | In a subfolder, at most two levels deep. Claude reads it when it works in that folder. In a very large folder, the list says that not every subfolder was searched. |

Click a path to edit the file. **does not exist yet** means that saving makes the file; this works only for the fixed places in the list, not for nested ones. A file that cannot be edited shows the reason. A file with a secret is masked and read-only.

There is no **Delete** button and no version list for these files. Steward does keep the old text on the server before each change.

### On the phone

Swipe the tabs to the left to find **CLAUDE.md**. Long paths wrap. Editing works as for commands: the text field first, then **Save**.

![The CLAUDE.md files on a phone.](../img/11c-config/phone-md.webp)

## Hooks

A *hook* is a command that Claude Code runs by itself at a certain moment, for example before each tool. This tab is **read only**. It shows the hooks of every settings file that exists, and those that Steward made for its own chats.

![Hooks from the user settings. The first one is marked.](../img/11c-config/hooks.webp)

Below each heading you see the file and whether it is **loaded in Steward chats** or **not loaded in Steward chats (terminal only)**. Then follow the moment, the tool it belongs to, and the command. Secrets in a command are masked. A warning sign marks hooks that need attention:

| Mark | Meaning |
|---|---|
| **can approve a tool call** | The hook could allow an action before Steward asks you. |
| **runs for every tool** | It is not limited to one tool. |
| **may hold up every action** | It may take longer than 30 seconds each time. |

The hooks under **Steward** belong to the permission system and must stay. To change your own hooks, edit the settings file on the server.

### On the phone

The tab is the last one: swipe the tabs to the left. Commands and warnings wrap over several lines.

![The Hooks tab on a phone.](../img/11c-config/phone-hooks.webp)
