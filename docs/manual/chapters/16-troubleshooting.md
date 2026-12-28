# Troubleshooting

Look up what you see, read what causes it, and do what the last column says. The first part is for everybody who uses Steward. The second part, from [For administrators](16-troubleshooting.md#for-administrators), needs access to the Steward machine.

Three things solve many problems:

1. **Reload the page.** Running work continues on the server; nothing is lost.
2. **Look at the status line** below the title of the chat. It says what Steward is doing or waiting for.
3. **Read the last lines in the chat.** Errors are written there.

In Steward you can search this chapter for the words of a message; see [Searching the Help](02-getting-started.md#searching-the-help).

## Signing in

![A sign-in that fails: Steward does not say which of the two is wrong.](../img/16-trouble/wrong-password.webp)

| What you see | Cause | Solution |
|---|---|---|
| **User name or password is wrong.** | A typing error, or your account is disabled | Check capital letters and the user name. After a few failures, ask your administrator for a new password |
| **Too many failed attempts. Try again in 15 minutes.** | Five failed attempts from your address | Wait 15 minutes, or as long as the message says. More attempts do not help |
| **Too many logins at the same time. Try again in a moment.** | Several sign-ins at the same moment | Wait a few seconds |
| **There is no passkey yet.** … | Your account needs a passkey, but the enrolment is not open | Ask your administrator to open the enrolment. You then have 15 minutes, unless another time was chosen |
| **This passkey is not known here.** | The passkey was removed, or belongs to another address | Choose another passkey, or ask for a new enrolment |
| **Cancelled or timed out. Try again.** | You closed the window of your device, or waited too long | Choose **Use passkey** again |
| **The browser refuses passkeys on this page (certificate or address is wrong).** | You used another address, for example the IP address, or your device does not trust the certificate | Type the address exactly as your administrator gave it. If that does not help, tell your administrator |
| The browser warned about the certificate, you opened the page anyway, and now the passkey is refused, often at once and with one of the two messages above | A browser accepts a passkey only when it trusts the certificate. Opening the page in spite of the warning is not enough | Import the certificate authority on this device, and close and open the browser; see [Trust the local certificate authority](13-installation.md#trust-the-local-certificate-authority). There must be no warning any more. If you use Steward only on the computer it runs on, you can also do [without a certificate](13-installation.md#on-one-computer) |
| **You are still logged in, but this is a new window: confirm with your passkey.** | Normal: a new window asks for your passkey again | Confirm with your passkey |
| You have to sign in again on another network | A session belongs to the network on which it began | Sign in again. This also happens when the VPN goes on or off |
| **No access from this network** | You are not on the home network or the VPN | Connect to the right network or switch on the VPN |
| The page is in Dutch | The language is chosen per browser | Choose **EN** at the top right |

More about signing in is in [Getting started](02-getting-started.md#signing-in).

### On the phone

If the passkey does not appear, check that the screen lock of your phone is on, and that you use the browser or app in which you made the passkey. Outside the house, first switch on the VPN. The messages are the same as on the computer.

![The sign-in page on a phone: check the address below the title.](../img/13-install/signin-phone.webp)

## Connection lost

When the connection breaks, a bar appears at the top: **Connection lost, reconnecting...** Steward tries again every 2 seconds. A connection that stays silent for 45 seconds is opened again too. The bar disappears by itself, and what you missed is added.

![The bar at the top says that the connection is lost.](../img/16-trouble/lost.webp)

| What you see | Cause | Solution |
|---|---|---|
| The bar disappears after some seconds | A short interruption, or a restart of Steward | Nothing. Claude continued to work, unless it was a restart |
| The bar stays | Your device has no network, the VPN is off, or Steward is down | Check your network and the VPN. If others cannot reach Steward either, tell your administrator |
| You go to the sign-in page | Your session has ended | Sign in again. You come back to the same page, your chats are still there and typed text is kept |
| A page says that Steward only works on the home network or over the VPN | The app has no connection at all | Connect, and choose **Try again**. This page is partly in Dutch |
| The page looks old, or a button does nothing | The browser still shows an older version | Reload the page. If you use the app, close and open it |

### On the phone

A phone breaks the connection when the app is in the background. When you come back, the bar can be visible for a moment. An answer that was running goes on without you.

![The same bar on a phone.](../img/16-trouble/lost-phone.webp)

## Claude does not answer

### A turn that seems stuck

Look first at the status line. It says what happens now, with the time it has taken.

![A chat that is busy, with a message in the queue.](../img/16-trouble/stuck.webp)

1. The status line, with what Claude is doing and for how long.
2. The stop button. It is called **Ctrl-C** on a computer and **■ Stop** on a phone.
3. **Steer now** puts the waiting message into the running turn.

| What you see | Cause | Solution |
|---|---|---|
| The time runs, and the status line names an action | Some commands take minutes | Wait, or open the action to see its output |
| The status is waiting for your approval | A permission question is open, maybe behind a closed window or in a sub-chat | Open the question from the bell or the chat list, and answer it |
| Your message stays at the bottom under **Queued** | Claude is still busy. The message is sent when it is done | Wait, choose **Steer now**, or choose **Remove** |
| Nothing changes for a long time | The command waits for something that does not come | Choose the stop button. Then ask Claude what happened and how to go on |
| **⛔ Emergency brake: stopped, waiting for go** | Your message during the turn began with a word such as "stop" or "wait" | This is what the brake is for. Write what Claude must do now |
| **Not handled because of the stop: …** | A message was still waiting when you stopped the turn | Send that message again if you still need it |
| **The background task "…" was ended: …** | A task was running in the background when the chat was ended, or when the Claude process restarted for another model, effort or set of MCP servers | Ask Claude to start it again if needed |
| **The background task ended with the restart of Steward.** | Steward restarted while the task was running | Ask Claude to start it again if needed |

### An answer that did not come

![After an interruption you can continue, or send the message again.](../img/16-trouble/resend.webp)

| What you see | Cause | Solution |
|---|---|---|
| **Interrupted by a restart of Steward.** | Steward was restarted during the answer | Choose **▶ Continue** to go on, or **↻ Send again** to start over |
| **The turn ended with: …** | Claude Code stopped with an error | Choose **↻ Send again**. If it returns, show the text to your administrator |
| **Claude is still working: wait until done or stop first (Ctrl-C).** | This action is only possible in a quiet chat | Wait, or stop the turn |
| **Claude CLI … is not approved yet …** | Claude Code was updated and must be tested first | Ask your administrator |

> **Warning:** When you send a message again, Claude may repeat actions that were already done. Read first what happened before the interruption.

### On the phone

The same buttons are below the message. The stop button is at the top.

![An interrupted message on a phone, with Send again and Continue.](../img/16-trouble/resend-phone.webp)

## Permissions

| What you see | Cause | Solution |
|---|---|---|
| Steward asks about every action | The chat is on level **Strict**, or the target is not certain | For work that only reads, choose **Reading free**. See [Permissions and safety](06-permissions-and-safety.md) |
| The question has no button to always allow | Steward cannot tell for certain on which machine the command works | Read the command and answer it each time, or ask Claude for a simpler command |
| The buttons do not react at once | They wait half a second, so that you cannot answer by accident | Click again |
| A button says **Hold to confirm** | It is a decision with large effects | Hold it for one and a half seconds |
| **This needs the admin role.** | Your account has the role *user* | Ask an administrator |
| **Everything free is off. An administrator can turn it on under Settings → Security.** | The level is off on a new installation | Use **Reading free**, or [turn it on](08-settings.md#without-questions) |
| **Everything free needs the admin role.** | Only an administrator may switch off the questions | Use **Reading free** |
| **This chat is on Everything free (or has a free machine rule): only an admin can work in it.** | An administrator gave this chat extra rights | Start a new chat, or ask the administrator to lower the level |
| **This question was already answered.** or **This question no longer exists.** | You or somebody else answered it on another device, or the turn was stopped | Nothing |
| **↩ No rollback point (…): action not run** | You chose to make a rollback point first, but that failed. The action was therefore not done | Solve the reason between brackets, or allow the action without a rollback point |
| **⚠ The permission level or rules of this chat were changed outside Steward. …** | The stored rights do not match what Steward knows | Tell your administrator. From now on every action is asked |

### On the phone

The question fills most of the screen. Swipe up inside it to read a long command before you answer. The bar for swiping a window away is missing here on purpose, so that you cannot close a question by accident.

![A permission question on a phone.](../img/06a-permissions/window-phone.webp)

## A full chat or a limit

| What you see | Cause | Solution |
|---|---|---|
| A question about a full chat | The conversation is longer than the threshold, normally 120,000 tokens | Choose **🤝 Make handoff** to go on in a new chat with a summary, or one of the other choices. See [When the context is full](05-reading-answers-and-results.md#when-the-context-is-full) |
| The advice to start a new chat | A long chat costs more of your limit with every message | Start a new chat for a new subject |
| Claude forgets something from the beginning | The chat was compacted: the older part is now a summary | Repeat the important facts, or put them in a memory note |
| A meter is orange or red | A large part of the 5-hour or weekly limit is used | Keep the rest for important work, or use a lighter model |
| Claude says that the limit is reached | The subscription has no room left. The limit counts for everybody who uses this Steward | Wait until the time next to the meter. With **Send later**, choose **when the limit resets** |
| **The moment the limit resets is not known yet.** | Steward has no recent numbers | Send one message, or choose a time yourself |
| A work plan waits | It stops before the limit is reached | It continues after the reset |

### On the phone

The meters are in the status line. Tap it to see the whole block with the reset times.

![The full status block on a phone.](../img/02b-tour/phone-status.webp)

## Notifications

| What you see | Cause | Solution |
|---|---|---|
| No part about notifications in **Settings** | Notifications on a device are for administrators | Look at the marks in the chat list and the bell |
| **This browser cannot receive notifications.** | The browser does not support them, or a private window is open. On an iPhone, only the installed app can receive them | Use another browser or install the app |
| **The browser blocks notifications for this site: …** | You refused the question of the browser before | Allow notifications for this site in the settings of the browser |
| **Notifications are ON on this device.**, but nothing comes | You are using that chat, so Steward stays silent, or the phone delays messages | Choose **Test notification**. Look at the choice when to notify, and at the battery settings of the phone |
| Messages come late | Steward waits while you are active, and the phone saves energy | Exempt the browser from battery saving |
| A channel such as ntfy gives nothing | The channel is off, or its address or secret is wrong | An administrator chooses **Send test** and reads the error |

All choices are in [Notifications on your devices](09-notifications-and-scheduled-tasks.md#notifications-on-your-devices).

### On the phone

Check three places: the switch in Steward, the permission for this site in the browser, and the notifications of the browser in the settings of the phone.

![The notification settings on a phone.](../img/09a-notifications/phone-notifications.webp)

## Voice and attachments

| What you see | Cause | Solution |
|---|---|---|
| There is no microphone button | No speech server has been set up | Ask your administrator, or use the microphone on the keyboard of your phone |
| **No access to the microphone.** | The browser does not allow it | Allow the microphone for this site |
| **Recording did not start: …** | Another program uses the microphone, or there is none | Close the other program and try again |
| **The speech-to-text server did not answer.** | The speech server is off or too slow | Try again later, or type |
| **The recording is larger than 10 MB.** | The recording is too long | Dictate in shorter parts |
| **'…' is larger than 15 MB.** | One file is too large. The number in the message is the limit of your Steward | Make it smaller, or split it |
| **The attachments together are larger than 60 MB.** | All files together are too large | Send them in more than one message |
| **One moment: the attachments are still being prepared.** | A picture is still being made smaller | Wait a moment and send again |
| **Attachments cannot be scheduled: remove them or send the message now.** | A message for later can contain only text | Send now, or leave the file out |
| Your long text became an attachment | Steward does this with a long pasted text | Choose **Paste as text** right after pasting |

### On the phone

If the camera or the photos do not open, allow them for the browser in the settings of the phone. For dictation, tap the input box first; the microphone button then appears.

![The input box on a phone, with the buttons for attachments and dictation.](../img/04b-writing-phone/typing-phone.webp)

1. Attach a file or photo.
2. Open the large editor.
3. Send later.
4. More options.
5. Dictate.
6. Switch MCP servers on or off.
7. Send.

## For administrators

Start with these three commands:

```bash
steward config check
systemctl status steward
journalctl -u steward -n 50
```

### The installer stops

The installer says on the last line why it stopped. The complete output is in `/var/log/steward-install.log`. After you solved the cause, start it again.

| What you see | Cause | Solution |
|---|---|---|
| **run this as root** | You started it as an ordinary user | Use `sudo ./install.sh` |
| **this distribution is not supported**, or **… or newer is needed** | The system is not suitable for the installer | Use a newer system, or [install by hand](13-installation.md#install-by-hand) |
| **this machine does not run systemd** | A container without systemd, for example | Use a machine or container with systemd |
| **… was not installed by this installer** | Steward was installed by hand here | Update it [by hand](15-maintenance-and-recovery.md#by-hand) or with the delivery helper |
| **run the installer from a separate source tree** | You started it in `/opt/steward/app` | Start it from the folder with the new source |
| **port … is in use by another program** | For example a web server | Stop that program, or choose another port with `--port` |
| **--… is now …; change it in /etc/steward/steward.toml** | After the first installation, the configuration decides about the name, port and networks | Change the setting there, and run `steward restart` |
| **--… is required with --yes** | The installer may not ask, and has no value | Give that option |
| **Let's Encrypt gave no certificate** | The name is not public, or port 80 cannot be reached from the internet | Solve that, or use `--tls local` |
| **the key does not belong to the certificate (or has a passphrase)** | The wrong file, or a protected key | Choose the right pair, or remove the passphrase from a copy of the key |
| **the present certificate does not fit …** | The certificate in `/etc/steward/tls` has expired or is for another name | Start again with `--tls` and your choice |
| **version … is back and running** | The new version did not start; the installer put the old one back | Nothing is lost. Read the lines above the message; the new version is in `/opt/steward/app.failed` |
| **… was changed by hand and is kept** | A notice, no error | Compare your file with the one that ends in `.steward-new` |

### Steward does not start

| What you see | Cause | Solution |
|---|---|---|
| The log names a file and a key | An error in the configuration | Run `steward config check`, and correct that key |
| The log contains `EADDRINUSE` | Another program uses port 443 | Stop that program, or change `server.port`, `server.public_url` and `auth.origin` |
| No permission for port 443 | The service file was changed | Install the service file from the release again |
| `status=216/GROUP` | The group `ssl-cert` does not exist | Install the package `ssl-cert`, or clear `SupplementaryGroups=` in a drop-in |
| `status=243/CREDENTIALS` | A `LoadCredential=` line names a file that does not exist | Make the file or remove the line, then `systemctl daemon-reload` |
| `node: No such file or directory`, or a too old version | The service does not find the right Node.js | Set `STEWARD_NODE` in `/etc/steward/env` |
| The certificate cannot be read | Wrong folder, or no rights for the group `steward` | See [Install the certificate](13-installation.md#6-install-the-certificate) |
| `start request repeated too quickly` | The service stopped 10 times in 5 minutes | Solve the cause, then `systemctl reset-failed steward` and start again |
| A part of Steward says that its token is missing, but the file is there | The service does not get the credential | Add a `LoadCredential=` line; see [Credentials](14-configuration-reference.md#credentials) |
| It does not come back after an update | The new version stops at the start | Read the log, and go [back to the previous version](15-maintenance-and-recovery.md#back-to-the-previous-version). The installer does this itself |

### Nobody can use the page

| What you see | Cause | Solution |
|---|---|---|
| **No access from this network** for everybody | `network.lan_cidrs` is empty or wrong, or there is a proxy in front | Fill in your networks, and remove the proxy |
| **Invalid origin of the request.** | The address in the browser is not that of `auth.origin` | Use the right address. For another port than 443, a correct `server.public_url` is enough |
| The browser warns about the certificate | It has expired, or the device does not know your certificate authority | Look with `steward-cert check` and the host name. Renew it, or [import the authority on the device](13-installation.md#trust-the-local-certificate-authority) |
| All passkeys are refused | `auth.rp_id` was changed | Put the old name back, or let everybody make a new passkey |
| Nobody can sign in | | See [Somebody cannot get in](15-maintenance-and-recovery.md#somebody-cannot-get-in) |

### Claude does not work

| What you see | Cause | Solution |
|---|---|---|
| Every chat gives an error at once | Claude Code is not found, or not signed in | Check `paths.claude.bin`. Sign in as the user `steward`: `sudo -iu steward /home/steward/.local/bin/claude auth login` |
| **Claude CLI … is not approved yet …** | `claude_cli.guard` is `block`, and the version is new | Run the smoke test on the page **Status**. See [Update Claude Code](15-maintenance-and-recovery.md#update-claude-code) |
| Errors such as "Resource temporarily unavailable" | The limit on processes or memory was reached | Look at `systemctl status steward`. Raise `TasksMax` or `MemoryHigh` in a drop-in, or run fewer items at the same time |
| Steward names the wrong machine, or none | The address or name is not in the configuration | Add the machine; see [Add a machine](14-configuration-reference.md#add-a-machine) |
| Every command on another machine fails | The SSH key or the host key is missing | As the user `steward`, connect once by hand with `ssh` |
| Old chats cannot be rewound or forked | Claude Code deleted the transcripts | Choose **Set to 365 days** on the page **Status**. Deleted transcripts do not come back |

### Optional parts

| What you see | Cause | Solution |
|---|---|---|
| The terminal cannot be reached | The two terminal services do not run | `systemctl status claude-tmux claude-ttyd`. See [Terminal](13-installation.md#terminal) |
| No calm restart; "sudo" errors in the log | The sudoers file is missing or old | Install the sudoers file of this version, or run the installer of this version again |
| The backup stays in the queue | The target cannot be reached, or refuses | Read the error on the page **Status**, or run `steward back-up send` |
| The target refuses every backup | The disk of `BACKUP_MOUNT` is not mounted, or `BACKUP_DIR` differs from `backup.path` | Mount the disk, or make the two equal |
| A notification channel stays silent | `enabled` is not `true`, or the credential is missing | Send a test in **Settings**; see [Setting up a channel](09-notifications-and-scheduled-tasks.md#setting-up-a-channel) |
| The buttons to report a bug are missing | No address, no repositories or no credential for the issue tracker | `steward config check` names what is missing |
| The local model does not start | It is not in the list, or the graphics card has too little free memory | Check the section of the model and its log file on that machine |
| The machine list is ignored | Someone other than root can change the file | `chown root:root` and `chmod 0644` on the file, and look at the folder too |

### Work plans

| What you see | Cause | Solution |
|---|---|---|
| A plan waits and does not start | The limit on use has been reached | It starts after the reset; the plan page shows the time |
| An item has failed | The report of the item says why | Solve the cause and start the plan again. Finished items stay finished |
| A plan cannot start because of errors | A line in the plan is not right | Read the messages in the plan panel; see [Work plans](07-work-plans.md) |
| A warning that a tool gives no output | A command has been silent for a long time, normally 180 minutes | Open the sub-chat and decide whether to stop it |

### Ask for help

If you report a problem, include:

- the version of Steward and of Claude Code, from the page **Status**;
- the exact text of the message, and the time;
- the lines of the log around that time;
- what you did just before.

> **Warning:** Read the log lines before you share them. They can contain names and addresses of your network.
