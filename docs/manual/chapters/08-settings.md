# Settings

This chapter explains every field on the **Settings** page: what it does, its default, which values are allowed, when a change takes effect, and whether it counts for this browser or for everyone. The **Notifications** and **Scheduling** tabs have [a chapter of their own](09-notifications-and-scheduled-tasks.md).

## The Settings page

Open ☰ at the top right and choose **Settings**.

> **Administrators only:** Only an account with the `admin` role can open this page. For a `user` the menu item is missing, and the address leads back to the chat. See [What a user can see and do](#what-a-user-can-see-and-do).

![The Settings page with the General tab open.](../img/08a-settings/general.webp)

1. Your account, the network you came in through, your address, and the time until which this session is valid.
2. The five tabs: **General**, **Security**, **Notifications**, **Connections** and **Scheduling**. Steward opens the tab you used last in this browser. With a tab selected, <kbd>←</kbd>, <kbd>→</kbd>, <kbd>Home</kbd> and <kbd>End</kbd> move between tabs.
3. **← Back** returns to the previous Steward page. <kbd>Esc</kbd> does the same when the cursor is not in a field.
4. The ☰ menu with the other pages. The 🔔 next to it shows [what is waiting for you](09-notifications-and-scheduled-tasks.md#the-bell-and-the-marks-in-steward).
5. **Interface language**.
6. **Theme**.
7. **Text size in chat**.

Some fields are saved as soon as you choose a value; others need their **Save** button. The answer appears at the bottom: **Saved.**, **Nothing changed.**, or the reason why a value was refused.

| Setting | Counts for | Saved |
|---|---|---|
| Language | Everyone, except a `user` who chose a language in their own browser | At once |
| Theme, text size, collapse turns | This browser only | At once |
| Chat defaults, When-full threshold, archiving | Everyone | With **Save** |
| MFA | Everyone | With its button |
| Passkey for every new window | Everyone | At once |
| Session length | Everyone, from their next login | With **Save** |
| Passkeys | Your own account | At once |
| Everything free, unattended work plans | Everyone | At once |
| Fixed rules | All chats of everyone | At once |
| MCP servers on or off | All chats of everyone | At once |
| When to notify | All devices with notifications | At once |

### On the phone

The page is one column. The tab bar stays at the top while you scroll; swipe it sideways to reach **Connections** and **Scheduling**. The 🔍 button opens the command palette. All settings are available.

![Settings on the phone, with the tab bar that scrolls sideways.](../img/08a-settings/phone-general.webp)

## Language and appearance

### Language

To change the language of the buttons and texts, choose **Nederlands** or **English** under **Language**. A new installation starts in Dutch. The page changes immediately, and the choice becomes the language of the site.

Only the interface changes. Claude answers in the language you write in. The titles of notifications are always in English.

### Theme

**Theme** has three values:

- **Dark**: the default.
- **Light**.
- **Follow system**: light or dark, as your device is set. It changes along with the device.

![A chat in the light theme.](../img/08a-settings/theme-light.webp)

![The same chat in the dark theme.](../img/08a-settings/theme-dark.webp)

### Text size in chat

Choose **Small** (90%), **Normal** (100%, the default), **Large** (115%) or **Extra large** (130%). This changes the text of the chat, not the menus and other pages.

Theme and text size are kept in this browser, so every device can have its own look. Other Steward tabs in the same browser follow at once. If you clear the site data of the browser, the defaults return.

### On the phone

The fields are the same. A choice on the phone does not change your computer, and the other way round.

![The light theme on the phone.](../img/08a-settings/phone-theme-light.webp)
![The dark theme on the phone.](../img/08a-settings/phone-theme-dark.webp)

## Chat defaults

Under **Chat** you choose how new chats start and when old ones move to the archive. These settings count for everyone.

![The Chat and Display sections of the General tab.](../img/08a-settings/chat-defaults.webp)

1. **Permission level of a new chat**: **Reading free (read-only actions without asking)** is the default; the other choice is **Strict (ask for everything)**. **Everything free** cannot be the default and must first be [allowed](#without-questions). You can change the level in each chat; see [Permissions and safety](06-permissions-and-safety.md).
2. **Model of a new chat**: Sonnet 5.6 is the default. See the table below.
3. **Context threshold for When full (context tokens)**: 120,000 by default, from 40,000 to 180,000 in steps of 5,000.
4. **Archive chats automatically**: **After 14 days** by default. The choices are **Never** and 3, 7, 14, 30, 60 or 90 days.
5. **Archive work plan subchats automatically**: **After 1 day** by default. The choices are **Never** and 1, 2, 3, 7, 14 or 30 days.
6. **Save** stores fields 1 to 5 together.
7. **Collapse turns** belongs to **Display** and is saved at once, for this browser only.

A new default level or model counts for chats made after the change. Existing chats keep their own.

| Model | When to choose it |
|---|---|
| **Model: auto** | Steward picks per message: Sonnet with low effort for short checks, Sonnet for questions and explanations, Opus for building and changing. It never picks Haiku or Fable. |
| **Model: default** | Claude Code decides itself. |
| Fable, Opus, Sonnet or Haiku | New chats always start with this model. |

### The When-full threshold

The *context* is everything Claude has to reread for each answer: the conversation so far, files and results. It is measured in *tokens*, pieces of words. When a turn ends above the threshold, Steward does what the chat's **When full** choice says. Normally it asks you what to do. A lower number gives earlier questions and cheaper answers; a higher number lets a chat run longer.

The threshold also counts for existing chats. A chat in which you postponed the question waits for its own, higher number. The local model does not use this field: its threshold is 80% of its own context size.

### Automatic archiving

Steward looks for quiet chats about a minute after it starts and then every six hours. A chat moves to the archive after the chosen number of days without activity. Activity in a subchat also keeps its main chat out of the archive.

These chats stay where they are:

- pinned chats (📌);
- chats that are busy or waiting for permission;
- chats with a message that is still to be sent later;
- subchats of a work plan that is still running.

Forks follow their main chat. Nothing is deleted: open **Archive** in the sidebar and use ↩ to bring a chat back. It then gets the full period again.

### Collapse turns

With **Collapse turns** on (the default), the actions of a turn fold into one **Worked for …** line when the answer arrives. Turn it off to see every action as a separate row. Open chats in the same browser follow at once.

### On the phone

The section sits below **Appearance** on the **General** tab. Scroll to the end of the explanation to find **Save**; without it, the five fields above are not stored. **Display** comes after that button.

![The chat defaults on the phone.](../img/08a-settings/phone-chat.webp)

## Sign-in security

The **Security** tab decides what is needed to get in and how long a login lasts. These settings count for everyone.

![The Sign-in section of the Security tab.](../img/08a-settings/signin.webp)

1. The state of MFA: on (green) or off (red).
2. **Turn MFA off** or **Turn MFA on**.
3. **Passkey for every new window**.
4. **Session length on the management network (hours)**.
5. **Session length via WireGuard (hours)**.
6. **Save** stores the two session lengths.

### Turning MFA off or on

*MFA* means that a second proof is needed after the password. In Steward that is a *passkey*: a key on your phone, computer or security key that you unlock with a fingerprint, face or PIN. MFA is on by default.

To turn it off:

1. Choose **Turn MFA off**. A warning opens.
2. Type your password under **Password to confirm**.
3. Choose **Confirm: turn MFA off**, or **Cancel** to leave it on.

![Turning MFA off asks for your password.](../img/08a-settings/mfa-off.webp)

With a wrong password you read **The password is wrong. MFA stays on.** After five wrong attempts you have to wait 15 minutes, just as at sign-in; wrong attempts at sign-in from the same address count too.

> **Warning:** Without MFA, the password alone protects an interface that can work as an administrator on every machine it reaches. Turn it off only for as long as a repair takes.

To turn it on again, choose **Turn MFA on**. You need at least one passkey yourself; otherwise Steward refuses with **Enrol a passkey first, otherwise you can no longer log in.** After turning it on, **everyone is logged out**, including you, and logs in again with a passkey. A user who has no passkey needs help from the administrator first; see [Memory, users and Claude configuration](11-memory-users-and-claude-configuration.md).

### Passkey for every new window

With this lock, closing the window or the app and opening it again asks for your passkey, not for your password. Reloading the page asks nothing.

| Choice | Effect |
|---|---|
| **On the computer (not on the phone)** | The default. Phones and tablets that identify themselves as mobile are not asked. |
| **Everywhere, including the phone** | Every new window asks. |
| **Off (only when logging in)** | The passkey is asked only after the password. |

The lock works only while MFA is on and for accounts that have a passkey. It also decides whether a notification can have [answer buttons](09-notifications-and-scheduled-tasks.md#answering-from-a-notification): a device that has the lock gets none.

### Session length

A login lasts 168 hours (seven days) by default, on the management network as well as through WireGuard, the VPN. Using Steward extends it. An open page that you do not use does not. Whatever you do, a login ends 30 days after it began. Changing from one network to the other also requires a new login.

You can enter 1 to 72 hours for the management network and 0.25 to 24 hours for WireGuard, in steps of a quarter of an hour. A change counts for new logins; running sessions keep their end time.

> **Note:** The default of 168 is higher than this form accepts. As long as one of the two fields holds 168, **Save** stops with a message such as **Value must be less than or equal to 72.** Enter an allowed value in both fields. You cannot return to 168 through this page.

### On the phone

Everything is on the **Security** tab in the same order. With the default lock setting, the phone does not ask for a passkey each time you open the app. Choose **Everywhere, including the phone** if others can use your unlocked phone.

![Sign-in security on the phone.](../img/08a-settings/phone-security.webp)

## Passkeys and fixed rules

![Passkeys and fixed rules on the Security tab.](../img/08a-settings/passkeys.webp)

1. **Delete** removes a passkey.
2. **New passkey on this device**: a name of at most 60 characters. Without a name it is called "passkey".
3. **Add passkey** starts the registration.
4. **Remove from list** ends a fixed rule.

### Passkeys

The list shows only your own passkeys, with the dates on which they were created and last used. The label **synced** means that the passkey is backed up by its maker, for example in a Google or Apple account, and can appear on your other devices.

To add a passkey for the device you are using:

1. Type a recognisable name, such as "Pixel" or "laptop".
2. Choose **Add passkey** and follow the steps of your browser.
3. Wait for **Passkey added.** The new passkey is in the list.

| Message | Meaning |
|---|---|
| **Cancelled or timed out. Try again.** | The browser window was closed or took too long. |
| **This passkey is already enrolled here.** | This device or account already has a passkey for you. |
| **The browser refuses passkeys on this page (certificate or address is wrong).** | You opened Steward under another address, or the certificate is not trusted. |
| **This is your last passkey. Enrol another one first, or turn MFA off.** | With MFA on, you cannot delete your only passkey. |

**Delete** asks for confirmation. Deleting a passkey here does not remove it from your phone or password manager, and does not end sessions that are already open.

> **Tip:** Register passkeys on two devices. If you lose one, you can still log in.

### Without questions

Two freedoms are off on a new installation. An administrator turns them on in the **Security** tab. They count for everyone on this Steward and are saved at once.

| Setting | On | Off |
|---|---|---|
| **Allow "Everything free"** | Administrators can put a chat or a work plan on [Everything free](06-permissions-and-safety.md#permission-levels), at which Claude asks nothing. | The level and its buttons are gone, and the server refuses it. Chats on that level go back to **Reading free**. |
| **Allow unattended work plans** | A plan with `Unattended: yes` runs [without waiting for you](07-work-plans.md#unattended-plans). | Such a plan runs as a normal plan: its questions wait for you. |

> **Warning:** At **Everything free** a mistake, or a misleading text on a web page that Claude reads, has direct consequences on every machine Claude can reach. Prefer a rule for one machine.

An installation that already had users when it was updated to version 2.11 keeps both on.

### Fixed rules

A *fixed rule* is a machine on which Claude may do **anything without asking, in all chats** of everyone. The list is empty by default. You add a machine with **Always allow on … (all chats)** in a permission request; see [Permissions and safety](06-permissions-and-safety.md). On this page you can only remove rules.

To remove one, choose **Remove from list** and confirm. From then on Claude asks again on that machine, unless the level or a rule of the chat itself allows the action.

> **Warning:** Look at this list now and then. A fixed rule also counts in chats that are on **Strict**.

### On the phone

Scroll down on the **Security** tab. The columns **Created** and **Last used** are missing on a narrow screen; names and buttons are the same. **Add passkey** makes a passkey for the phone itself.

![Passkeys and fixed rules on the phone.](../img/08a-settings/phone-passkeys.webp)

## Login sessions

Your login sessions are the devices on which you are logged in. They are not on the Settings page: open ☰, choose **Status** and scroll to **Your login sessions**.

![A user's own login sessions on the Status page.](../img/08a-settings/sessions-user.webp)

Each row shows the browser, the network with the address (`lan` is the management network, `wg` is WireGuard), when the session began and when it was last active. The last time is accurate to about five minutes.

| Button | What it does |
|---|---|
| **Sign out this login session** | Logs that device out after your confirmation. It has to log in again. |
| **Sign out all other devices** | Logs out all your other devices. The one you are using stays logged in. The button appears only when you have other sessions. |

Your current session shows **This device (login session)**. To end it, use ☰ and **Log out**.

> **Tip:** Lost your phone? Sign out its session here first, then delete its passkey.

An administrator sees **Login sessions of all users**, with an extra column for the user, and can sign out any session. **Sign out all other devices** then still ends only the administrator's own sessions.

![An administrator sees the sessions of everyone.](../img/08a-settings/sessions.webp)

Signing a device out does not stop its notifications. Turn those off [on the device itself](09-notifications-and-scheduled-tasks.md#notifications-on-your-devices).

### On the phone

The table is wider than the screen: swipe it sideways to reach the dates and the button for each device. **Sign out all other devices** is below the table.

![Login sessions on the phone; swipe the table to see the buttons.](../img/08a-settings/phone-sessions.webp)

## Connections

The **Connections** tab lists the *MCP servers*: programs that give Claude tools for a certain system, such as a hypervisor or a home automation system.

![MCP servers in different states, just after a test.](../img/08b-connections/connections.webp)

1. A server, with its kind (`stdio` is a program on the Steward machine, `http` and `sse` are addresses on the network) and the program or address.
2. **Test** checks the connection.
3. **Turn off** hides the server from Claude in Steward.
4. **Turn on** makes it available again.

The dot shows the state. If there is a test result, that decides the colour; otherwise the last chat does.

| Dot | Meaning |
|---|---|
| Green | The last test passed, or the last chat connected. |
| Red | The last test failed, or the last chat could not connect. |
| Grey | Turned off, or nothing is known yet. |

The line below the name says more:

| Text | Meaning |
|---|---|
| **Not tested yet.** | There has been no test and no chat with this server. |
| **Last chat: …** | What the last chat reported: **connected**, **did not work**, **needs sign-in**, **connecting** or **off**, with the time. |
| **Test passed: … tools, … ms** | The number of tools and the time the test took. |
| **Test failed (…): …** | The reason. Secrets from the server's settings are masked. |
| **Off for Steward** | You turned it off here. |

### Testing a server

Choose **Test**. The button reads **Testing...** and the result appears at the bottom. Steward starts or calls the server itself, without Claude, so a test uses no tokens. It gives up after 30 seconds. If a server that failed in the last chat passes the test, chats connect to it again with their next message.

### Turning a server off or on

**Turn off** asks for confirmation and counts for all chats in Steward. A chat that is working finishes its turn first; the change applies from its next message. Claude Code in the terminal is not affected. To turn a server off for one chat only, use the 🔌 button of that chat; see [Writing messages](04-writing-messages.md).

### Adding or removing a server

Choose the link **Claude configuration: add or import MCP servers, …** at the bottom of the tab; [chapter 11](11-memory-users-and-claude-configuration.md) explains that page. You can also use `claude mcp add` and `claude mcp remove` in the terminal. The server then appears here by itself. Without any server you read **No MCP servers configured.**

### On the phone

Swipe the tab bar to **Connections**. Each server is a card with the same text and buttons. The result of a test stays visible at the bottom of the screen.

![MCP servers on the phone.](../img/08b-connections/phone-connections.webp)

## What a user can see and do

An account with the `user` role has no Settings page. Its chats do follow the settings that the administrator made: the default level and model, the When-full threshold, archiving, session length, passkey rules and MCP servers.

![The menu of a user: no Settings, Terminal or Users.](../img/08a-settings/user-menu.webp)

1. **Language** in the ☰ menu of the chat page. For a `user` this choice counts only in this browser.

| Subject | With the `user` role |
|---|---|
| Language | Can choose it in the ☰ menu or on the login page, for this browser. |
| Theme, text size, collapse turns | Cannot change them: the fields are on the Settings page only. The defaults apply. |
| Login sessions | Can see and end their own sessions on the **Status** page. |
| Passkeys | Registers the first one while logging in, after the administrator has opened enrolment. Cannot add or delete passkeys on a page. |
| Notifications, MCP servers, scheduled tasks, API keys, fixed rules, MFA | No access. The server refuses these actions as well. |

### On the phone

The ☰ menu holds the same choices, except **Side by side**, which does not exist on the phone.

![The menu of a user on the phone.](../img/08a-settings/phone-user-menu.webp)
