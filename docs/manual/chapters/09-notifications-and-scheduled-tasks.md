# Notifications and scheduled tasks

Steward can warn you when a chat is ready or needs you, and it can start work by itself. This chapter explains notifications on your devices and through other services, the marks inside Steward, scheduled tasks, and keys that let other systems start a chat.

> **Administrators only:** The **Notifications** and **Scheduling** tabs are part of **Settings**, which only the `admin` role can open. A `user` gets no notifications on their devices, but does have the bell and the marks in the chat list.

## Notifications on your devices

A notification reaches your phone or computer through the push service of the browser maker, also when Steward is closed. You turn it on separately on every device.

Open ☰, **Settings**, **Notifications**.

![The Notifications tab on a device that has not been turned on yet.](../img/09a-notifications/off.webp)

1. **When to notify**: counts for all devices together.
2. The state of the device you are using now, and the number of devices with notifications.
3. **Turn on notifications on this device**.
4. **Test notification**.
5. The devices that receive notifications.

### Turning notifications on

**On Android or a computer**

1. Open Steward on that device in the browser, or in the installed app.
2. Go to **Settings**, **Notifications** and choose **Turn on notifications on this device**.
3. Allow notifications when the browser asks.
4. Choose **Test notification** to check.

**On an iPhone or iPad**

1. Open Steward in Safari, and use Share and **Add to Home Screen**. Notifications work only in the installed app.
2. Open Steward from its new icon.
3. Follow steps 2 to 4 above.

The state then reads **Notifications are ON on this device.** The button changes to **Turn off notifications on this device**.

![Notifications are on for this device.](../img/09a-notifications/on.webp)

| Message | What to do |
|---|---|
| **This browser cannot receive notifications.** | Use another browser. On an iPhone or iPad, open the installed app instead of a browser tab. |
| **The browser blocks notifications for this site: allow them in the browser's site settings.** | Notifications were refused earlier. Allow them in the site settings of the browser and reload the page. |
| **Permission for notifications was not granted.** | You closed or refused the browser's question. Try again. |

![The browser blocks notifications for Steward.](../img/09a-notifications/blocked.webp)

> **Note:** Logging out does not turn notifications off. Do that with the button on the device, before you give the device away.

### When to notify

| Choice | Effect |
|---|---|
| **Only when you are not actively using that chat** | The default. If you have the chat on screen and used the keyboard, mouse or touch screen in the last 30 seconds, the notification waits. |
| **Always** | Every notification is sent at once. |
| **Never** | No notifications to devices or other channels. |

A waiting notification is checked again after two minutes by default. It is dropped if you have answered the question or seen the answer by then. It is sent if you have stopped using the chat, and after five minutes in any case.

### What you are notified about

| Title | When |
|---|---|
| **Permission needed: …** | Claude wants to do something that needs your permission. The text names the machine and the action. |
| **Question from Claude: …** | Claude asks you a question. |
| **Plan ready: …** | A plan is waiting for your approval. |
| **Done: …** | A chat has finished, with the first words of the answer. |
| **Scheduled task done: …** | The same, for a scheduled task. |
| **Context full: …** or **Handoff suggestion: …** | The conversation has passed the When-full threshold. |
| **Error: …** | A turn broke off with an error. |
| **⏰ …** | A reminder, or a scheduled task that was missed. |

Notifications also report a message that could not be sent later, a work plan item that has been waiting for too long, a changed version of Claude Code, and serious new findings of the dependency scan.

The notifications go to every device in the list and cover the chats of **all** users. They show part of the answer or action on the lock screen; known secrets are masked. If that is too much, set your device to hide notification contents on the lock screen.

Tapping a notification opens its chat. When you answer the question or open the chat elsewhere, Steward removes the notification from your other devices. A device that is offline misses a notification after ten minutes, or after an hour if it is urgent, such as a question or an error.

### Answering from a notification

Some permission requests have the buttons **Deny** and **Allow once** in the notification. **Allow once** never makes a rule. A short message confirms the answer:

| Message | Meaning |
|---|---|
| **Allowed from the notification** / **Denied from the notification** | Your answer has been carried out. |
| **This question was already answered.** | Someone answered it elsewhere. |
| **Could not answer from the notification: tap to open Steward.** | You are logged out or offline, for example. Steward opens at the question. |

The buttons appear only if all of these are true:

- the action only reads, on a known machine, so in practice the chat is on **Strict**;
- the whole action fits in the notification: one line of at most 200 characters, without a secret;
- you are logged in on that device and it does not have the lock **[Passkey for every new window](08-settings.md#passkey-for-every-new-window)**; with the default setting that means a phone;
- the browser supports buttons in notifications.

In all other cases, tap the notification and answer in the chat.

### Testing and checking devices

**Test notification** sends a test to **all** devices with notifications, whatever you chose under **When to notify**.

Each device in the list shows **phone** or **computer** with the date on which you turned it on, the last characters of its address, and **Last delivered**. **Last failure** with a reason appears when the most recent attempt failed. A device that has withdrawn its permission disappears from the list after the next attempt. You can turn a device off only on the device itself.

### On the phone

Swipe the tab bar to **Notifications**. The buttons sit below each other, above the list of devices. Install Steward as an app first if you want to use the app icon and its [number](#the-bell-and-the-marks-in-steward).

![The Notifications tab on a phone that receives notifications.](../img/09a-notifications/phone-notifications.webp)

## Other channels

Besides your devices, Steward can send notifications to ntfy, Telegram, Gotify, or your own system through a *webhook* (a message to a web address).

![Three channels; the first shows the result of a dry run.](../img/09a-notifications/channels.webp)

1. **Send test** sends a real test message. The answer is **Test sent.** or **Not sent:** with the reason.
2. **Dry run** sends nothing, but shows what would be sent.
3. The result. Secrets are shown as `***`.

Each channel shows its name, its type and **on** or **off**, followed by **Events:** with the kinds it receives. **Not ready:** names what is missing, for example a credential. **Last delivered** and **Last failure** count from the last start of Steward.

### What a channel receives

These services are often run by others. They therefore get only the kind of event, the machine name and a link to the chat, never the question, answer or command. The administrator can add the title of the chat with `include_title = true`.

Channels follow the choice under **When to notify**. They know four kinds: `permission`, `plan`, `error` and `done`. Reminders and missed tasks do not go to these channels.

### Setting up a channel

Channels are set up in the configuration file, not on this page:

```toml
[notify.channels.phone]
enabled = true
preset = "ntfy"          # ntfy, telegram, gotify or json-webhook
url = "https://ntfy.example.lan/steward"
credential = "ntfy-token"
kinds = ["permission", "plan", "error"]   # the default; "done" is also possible
```

| Type | Needs |
|---|---|
| `ntfy` | `url` with the topic; `credential` only for a protected topic |
| `telegram` | `chat_id` and `credential` (the bot token); no `url` |
| `gotify` | `url` of the server and `credential` (the application token) |
| `json-webhook` | `url` and `credential` (the signing key) |

`credential` is the name of a file with the secret; the secret itself never goes into the configuration file. An address must start with `https://`, unless you set `allow_insecure = true`. The webhook is signed according to Standard Webhooks, with the headers `webhook-id`, `webhook-timestamp` and `webhook-signature`. If sending fails for a temporary reason, Steward tries again after 10 seconds and after another minute. See [Configuration reference](14-configuration-reference.md).

Without channels you read **No notification channels configured (steward.toml, \[notify.channels.&lt;id&gt;\]).**

### Home Assistant

Steward can also call a script in Home Assistant, which can pass the message on to a phone or speaker. This is set up under `[notify.ha]` in the configuration file and does not appear on this page. It is used for:

- the result of each scheduled task, and each reminder;
- progress and problems of work plans that run unattended;
- security warnings, for example when permissions were changed outside Steward.

The script receives `title`, `text` (at most 900 characters) and `feature`. Known secrets are masked, but the text **does** contain Claude's answer. The choice under **When to notify** does not affect Home Assistant.

### On the phone

The channels are below the list of devices, with the same buttons. A dry run is easier to read on a computer.

![Devices and other channels on the phone.](../img/09a-notifications/phone-channels.webp)

## The bell and the marks in Steward

Steward also shows inside the app what needs your attention. This works for every role; a `user` sees only their own chats. Steward itself plays no sounds. Whether a notification makes a sound is up to your device.

![A chat with news and the bell with one waiting question.](../img/09a-notifications/marks.webp)

1. A bold title with a coloured dot: this chat has news you have not seen. Opening the chat removes the mark. A work plan chat also shows how many of its subchats have news.
2. The bell 🔔 with the number of questions waiting for you. On the chat page it appears at the right edge when something is waiting; on other pages it is next to ☰. A chat that is waiting also has its own bell at the top.

Click the bell to open **Waiting for you**:

![The list behind the bell.](../img/09a-notifications/bell.webp)

| Item | Buttons |
|---|---|
| Permission request or plan | **✅ Allow** (this once) and **⛔ Deny**. If the action is too long to show in full, **Allow** is missing; open the chat. A question from Claude can only be denied here. |
| Full context | **🤝 Make handoff**, **🗜 Compact**, **➡ Continue this time**, **⏱ Postpone +60k** and **🚫 Ignore** |

**Open chat →** (or **Open sub-chat →**) goes to the chat. ✕, <kbd>Esc</kbd> or a click beside the list closes it. **✅ Allow** works only with a mouse click or tap, not with the keyboard. When nothing is waiting, you read **Nothing is waiting for you.**

### The number on the app icon

The tab title starts with a number, such as **(3) Steward**: the questions waiting for you plus the chats with news. If you installed Steward as an app and the device supports it, the same number is on the app icon. When a notification arrives while the app is closed, the icon shows the number of Steward notifications on that device.

### On the phone

In a chat, only the bell of that chat is shown, because the general bell would cover the text. On the other pages the general bell is next to ☰. The list fills the width of the screen.

![Waiting for you, opened from the Work plans page on the phone.](../img/09a-notifications/phone-bell.webp)

## Scheduled tasks

A scheduled task gives Claude an assignment at a set time, in a new chat with ⏰ in its title. Examples are a network check every morning or a report every Sunday. It can also be a simple reminder.

Open **Settings**, **Scheduling**. All times are in the time zone shown there, which the administrator sets in the configuration.

![The list of scheduled tasks.](../img/09b-scheduling/tasks.webp)

1. **Run now** starts the task at once and opens the chat, also if the task is off. For a reminder you read **Reminder sent.**
2. **Edit** opens the form.
3. **Turn off** pauses the task; **Turn on** resumes it.
4. **Delete** removes the task after confirmation. Chats that it made remain.
5. **last chat** opens the chat of the last run.
6. **+ Scheduled task** opens an empty form.

If you typed a name or an assignment that is not saved yet, Steward asks before the form drops it.

Each card shows the name, the schedule, the permission level, **off** if it is paused, the last run and the assignment. Everyone with the `admin` role sees and manages the same list.

### Making a task

![The form for a scheduled task.](../img/09b-scheduling/form.webp)

1. **Template** fills in the form for you; see below.
2. **Name**: at most 60 characters.
3. **Task for Claude**: what Claude has to do, at most 8,000 characters. Claude knows nothing of earlier runs or other chats, so write everything it needs.
4. **When**: the kind of schedule.
5. **Time**, for tasks on set days.
6. The days on which the task runs; at least one.
7. **Permission**: **Reading free** (the default), **Strict** or **Plan first**.
8. **Model**: **Model: default**, **Model: auto** or a Claude model. The local model cannot be used.
9. **Effort**: how much Claude thinks before it answers, from **low** to **maximum**, or **Effort: default**.
10. **Quiet when nothing needs attention**: see below.
11. **Reminder only: a notification, no chat**: see below.
12. **Active**: clear it to save the task without running it.
13. **Cancel** closes the form without saving.
14. **Save** stores the task. You read **Scheduled task saved.**

**When** has three kinds:

| Choice | Extra fields | Runs |
|---|---|---|
| **On set days, at a set time** | **Time** and the days | On each chosen day at that time |
| **Every so many hours** | **Every … hours**, 1 to 168; 24 by default | For the first time that many hours after you made it, then that long after each run |
| **Once, at a set moment** | **Moment**, at most a year ahead | Once; then it turns itself off |

![A task that runs once has a date and time.](../img/09b-scheduling/form-once.webp)

To use a one-time task again, edit it and choose a new moment. **Run now** before the moment is only a trial: the task still runs at its own time.

### Templates

- **Weekly health report**: Sundays at 09:00, on **Reading free**. Claude checks backups, disks, updates, certificates, disk space and monitoring, and changes nothing.
- **Nightly memory tidy-up**: every night at 03:15, on **Plan first**, and quiet. Claude looks for duplicate and contradictory memory notes and proposes changes. This template leaves **Active** off, so that you can read it first.

A template only fills in the form; nothing is saved until you choose **Save**.

### Permissions without you

Nobody is watching when a task runs, so **Everything free** is not possible. With **Strict**, and with **Reading free** for anything more than reading, Claude stops at a question and you get a notification. The chat waits for your answer. With **Plan first** Claude looks around and presents a plan for your approval.

> **Warning:** [Fixed rules](08-settings.md#fixed-rules) also count in scheduled tasks. On those machines Claude can make changes without asking.

### Quiet tasks and reminders

**Quiet when nothing needs attention** is useful for daily checks. If Claude finds nothing, the chat goes straight to the archive and you get no notification. Otherwise you are notified as usual.

**Reminder only: a notification, no chat** sends the text of the task as a notification to your devices, and to Home Assistant if that is set up. Claude is not used, so level, model and effort have no effect. If **When to notify** is on **Never**, the reminder does not reach your devices.

### Missed and overlapping runs

| Situation | What happens |
|---|---|
| Steward was off at the time of a task on set days, also a weekly one | The run is not made up for. After the start you get one notification about the missed run. Steward looks back at most 7 days. |
| Steward was off at the time of a one-time task | It runs as soon as Steward is back. |
| An interval passed while Steward was off | It runs once as soon as Steward is back. |
| The previous run is still busy or waiting for you | The run is skipped; a one-time task waits until the previous one is ready. **Run now** answers **The previous run of this task is still busy.** |
| A usage limit is full | A task that needs Claude waits until after the reset; you read this in the history and get a notification. A reminder without a chat is sent at its time. |
| A task could not start | You get a notification. A one-time task stays in the list. |

A one-time task whose moment has passed cannot be switched on again: choose a new moment first. A new or changed schedule waits for its next moment.

A task that is waiting for your permission therefore blocks its next runs. Starts, skipped runs and errors are in the history on the [Status page](10-status-and-usage.md).

### On the phone

Swipe the tab bar to **Scheduling**. Each task is a card with the same buttons. The form has one field per line; the tick boxes, **Cancel** and **Save** are at the end.

![Scheduled tasks on the phone.](../img/09b-scheduling/phone-tasks.webp)

![The form on the phone, filled in by a template.](../img/09b-scheduling/phone-form.webp)
![The end of the form with the tick boxes and Save.](../img/09b-scheduling/phone-form-2.webp)

## Letting Claude propose a task

You do not have to use the form. Ask in a chat, for example "Check my network every morning on weekdays" or "Remind me on Friday at 10:00 to renew the certificate". Claude prepares the task and shows it as a card.

![Claude proposes a scheduled task in the chat.](../img/09b-scheduling/proposal.webp)

The card shows exactly what will be saved: name, schedule, level, any model and effort, and the assignment. Read the assignment, then choose:

| Button | What it does |
|---|---|
| **💾 Save scheduled task** | Saves the task, switched on. The card then reads **Saved as a scheduled task.** |
| **Dismiss** | Saves nothing. The card reads **Proposal dismissed.** |

Claude cannot create or start a task without your confirmation. The same limits count as in the form. If a proposal can no longer be saved, for example because its moment has passed, the card says **Cannot be saved:** with the reason. A chat can have at most five unanswered proposals. To change a proposal, ask Claude for a new one, or save it and edit it under **Scheduling**.

> **Administrators only:** In the chat of a `user` the card reads **Only an admin can save scheduled tasks.**

### On the phone

The card is in the conversation, with the buttons at the right.

![A proposed task on the phone.](../img/09b-scheduling/phone-proposal.webp)

## API keys for other systems

An *API key* is a long password for a program. With it, a monitoring system, a home automation system or a script can start a scheduled task or ask Claude a question. The keys are at the bottom of the **Scheduling** tab.

A chat that was opened with a key keeps the boundary of that key: from there, Claude reaches only the chats that the same key opened. The same holds for what such a chat starts itself, such as a work plan. A fork that you make in the browser does not keep that boundary.

They are off by default. The page then says so, and an administrator turns them on in the configuration file:

```toml
[api_keys]
enabled = true
rate_per_minute = 30   # calls per key per minute; this is the default
```

### Creating and revoking a key

![The list of API keys and the form for a new one.](../img/09b-scheduling/keys.webp)

1. **Revoke** ends a key after confirmation. Programs that use it are refused at once. Chats it already started go on.
2. **Name**: at most 60 characters, for example the system that uses it.
3. **Runs as user**: the owner of the chats that the key starts.
4. **May open a chat with a question**: needed for the `steward-ask` command.
5. **Highest level**: the highest permission level of such a chat, **Reading free** or **Strict**.
6. The scheduled tasks that the key may start. Tasks on **Plan first** are not in the list.
7. **Create key**.

A key needs at least one task or the right to open a chat. After **Create key** the key appears once:

![A new key is shown only once.](../img/09b-scheduling/key-shown.webp)

Copy it now and keep it in a safe place, such as a password manager. Steward stores only a fingerprint of it and cannot show it again. If you lose the key, revoke it and make a new one. Each key in the list shows its user, its rights and when it was last used.

### What a key can and cannot do

- It never gets more than **Reading free** and cannot approve a permission. If Claude needs permission, the chat waits for a person.
- It can read only the chats that it opened itself.
- It works only from the networks that may reach Steward.
- It may make 30 calls a minute by default. After 20 wrong keys in a minute from one address, that address has to wait a minute.
- It can be used for at most 20 tasks. There can be at most 50 active keys.
- It stops working when its user is disabled or deleted. Restoring a backup revokes all keys in it.

### Calling Steward from a script

Put the key in the `Authorization` header. If your certificate comes from your own certificate authority, add `--cacert` with its file.

**Start a scheduled task.** `context` is optional: text of at most 4,000 characters that is added to the assignment as information, not as instructions.

```bash
curl -sS https://steward.example.lan/api/hooks/run \
  -H "Authorization: Bearer $STEWARD_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"task": "TASK-ID", "context": "Disk alert on the NAS"}'
```

The page does not show the ID of a task. An administrator finds it by opening `https://steward.example.lan/api/plannings` in a browser in which they are logged in, with **Passkey for every new window** off for that browser: the ID is the value of `id`. The call also starts a task that is switched off.

**Ask a question.** `level` (`read` or `ask`), `model` and `effort` are optional. The question can have at most 20,000 characters.

```bash
curl -sS https://steward.example.lan/api/hooks/ask \
  -H "Authorization: Bearer $STEWARD_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"prompt": "Is the web server up?", "level": "read"}'
```

Both answer with the ID of the new chat, `{"conversation":"…"}`. For a reminder without a chat the value is `null`.

**Fetch the answer.** Repeat this call every few seconds until `done` is `true`:

```bash
curl -sS https://steward.example.lan/api/hooks/chats/CHAT-ID \
  -H "Authorization: Bearer $STEWARD_API_KEY"
```

```json
{"conversation":"…","status":"done","waiting":false,"done":true,"answer":"The web server is up."}
```

`status` is `busy`, `waiting`, `done` or `error`. With `"waiting": true` the chat needs a person.

| Code | Meaning |
|---|---|
| 400 | The question is empty or too long, or the model or effort is unknown. |
| 401 | The key is wrong or revoked. |
| 403 | The key does not have this right, task or level, or the address is not allowed. |
| 404 | API keys are off, or this key did not open that chat. |
| 409 | The previous run of the task is still busy. |
| 429 | Too many calls or wrong keys; wait a minute. |

### The steward-ask command

`steward-ask` asks a question from the command line, waits, and prints the answer. It comes with Steward and needs Node.js and a key with **May open a chat with a question**.

```bash
alias steward-ask='node /opt/steward/app/bin/steward-ask.mjs'
export STEWARD_URL=https://steward.example.lan
steward-ask --key-file ~/.steward-key -p "Is the web server up?"
journalctl -u nginx -n 100 | steward-ask --key-file ~/.steward-key -p "What goes wrong here?"
```

Text that you pipe in is added to the question.

| Option | Meaning |
|---|---|
| `-p`, `--prompt` | The question |
| `--url` | The address of Steward, instead of `STEWARD_URL`. Only `https://`, except for the machine itself. |
| `--key-file` | A file with the key, instead of the variable `STEWARD_API_KEY` |
| `--level` | `read` (**Reading free**, the default) or `ask` (**Strict**) |
| `--model`, `--effort` | For example `claude-opus-5-6` and `high` |
| `--schema` | A file with a JSON schema. The answer is then JSON that is checked against it. |
| `--timeout` | How many seconds to wait; 900 by default. The chat continues after that. |
| `-h`, `--help` | A short explanation |

If the key allows only **Strict**, add `--level ask`. For a certificate from your own authority, set `NODE_EXTRA_CA_CERTS` to its file. When Claude needs permission, the command says so and keeps waiting.

| Exit code | Meaning |
|---|---|
| 0 | There is an answer. |
| 1 | An error, or no answer. |
| 3 | The answer does not match the schema. |
| 4 | No answer in time. |
| 64 | Wrong use: an unknown option, or no key, address or question. |

### On the phone

The keys are below the scheduled tasks. You can create and revoke them there, but copying a key to the system that needs it is easier on a computer.

![API keys on the phone.](../img/09b-scheduling/phone-keys.webp)
