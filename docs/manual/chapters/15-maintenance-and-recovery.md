# Maintenance and recovery

This chapter is for the administrator. It describes the `steward` command, updates, restarts, backups, and what to do when somebody cannot get in any more. Daily checks in the browser are in [Status and usage](10-status-and-usage.md).

## The steward command

Use the command `steward` on the Steward machine, as root. It works also when nobody can sign in. The application code behind it runs as the user `steward`, not as root. Without a command, it shows a list of all commands.

### Users and access

| Command | What it does |
|---|---|
| `steward status` | Shows whether MFA is on, all users with their passkeys, open enrolments, the number of sessions, the last backup and the queue |
| `steward user list` | Lists the users with role, state, passkeys and sessions |
| `steward user add bob` | Adds a user and asks for the password. Add `--admin` for an administrator. A second user needs `auth.multi_user` |
| `steward user passwd bob` | Sets a new password and signs the user out everywhere |
| `steward user disable bob` | Blocks a user, signs them out and stops their running work; it says how much |
| `steward user enable bob` | Allows the user again |
| `steward user role bob admin` | Changes the role to `admin` or `user`, and signs the user out |
| `steward user passkey-enroll bob 30` | Lets bob make a passkey after typing the password, for 30 minutes. Default 15, at least 1 and at most 60 |
| `steward passkey-enroll` | The same. You can leave out the name if there is only one user |
| `steward sessions-clear` | Signs everybody out |

A command with an unknown word or option does nothing and names it.

A name has at most 32 characters: `a`–`z`, digits, dot, dash and underscore, and it starts with a letter or digit. A password has at least 8 characters by default. Steward refuses to disable the last active administrator.

In a script, you can send the password through standard input. It is then not asked twice.

### Recovery

| Command | What it does |
|---|---|
| `steward recover password alice` | Sets the password. The account becomes an enabled administrator, and is made if it does not exist |
| `steward recover passkeys-clear alice` | Removes all passkeys and sessions of alice. Without a name: of everybody |
| `steward recover mfa-off` | Turns off the second step of the sign-in. Only the password is then needed |
| `steward recover mfa-on` | Turns it on again and signs everybody out |

> **Warning:** `steward recover password` always makes an administrator. For an ordinary user, use `steward user passwd`.

### Backup, configuration and restart

| Command | What it does |
|---|---|
| `steward back-up` | Makes a backup now, and sends it to the backup target if there is one. Note the dash in the name |
| `steward back-up send` | Only sends the backups that are still in the queue |
| `steward config check` | Checks the configuration. See [Check the configuration](14-configuration-reference.md#check-the-configuration) |
| `steward config show` | Shows every value and where it comes from. Add `--json` for programs |
| `steward restart` | Restarts as soon as no chat is busy. See [Restart calmly](15-maintenance-and-recovery.md#restart-calmly) |

### Exit codes

For use in scripts: 0 means that it worked. `steward config check` gives 1 when the configuration is not in order, and `steward back-up` gives 1 when sending failed.

To ask Steward a question from a script, there is another program: see [The steward-ask command](09-notifications-and-scheduled-tasks.md#the-steward-ask-command).

## Restart calmly

A restart ends every running answer. Therefore, use the command that waits until it is quiet:

```bash
steward restart
```

It works in the background. As soon as no chat and no work plan item is busy, Steward restarts. The command waits at most 30 minutes; after that, there is no restart. After a delivery, the [delivery helper](#with-the-delivery-helper) waits up to 12 hours, and the [status page](10-status-and-usage.md) reports the version that is waiting. A background task counts as busy too.

| Option | What it does |
|---|---|
| `--show` | Only shows what is holding back a restart now |
| `--max 1h` | Waits at most this long. Examples: `90s`, `30m`, `1h` |
| `--force` | Restarts after 10 seconds, without waiting |
| `--calm --force` | Waits first, but restarts anyway when the time is up |
| `--except <chat-id>` | Does not wait for this chat. In a chat, Steward fills this in itself |
| `--help` | Shows the options |

To follow what happens:

```bash
journalctl -u steward-herstart-rustig -f
```

Steward then checks whether the server answers again. If it does not, the log says **did not come up**, and Steward sends a message through Home Assistant if you have set that up.

> **Warning:** Do not use `systemctl restart steward` while chats are busy. The chats are kept, but the running answers stop. In such a chat, choose **▶ Continue** afterwards.

You do not need a restart for a new certificate: `systemctl reload steward` is enough.

## Update Steward

An update replaces the program files in `/opt/steward/app`. The configuration and the data stay. Read the list of changes in the file `CHANGELOG.md` of the new version first.

| Way | Use it when |
|---|---|
| [With the installer](15-maintenance-and-recovery.md#with-the-installer) | You installed Steward with the installer |
| [With the delivery helper](15-maintenance-and-recovery.md#with-the-delivery-helper) | You want the update to wait until no chat is busy. The new version must have the same libraries |
| [By hand](15-maintenance-and-recovery.md#by-hand) | You installed by hand, and the new version has other libraries |

### With the installer

Get the source of the new version in a separate folder, not in `/opt/steward/app`, and start its installer. If you still have the folder from the installation, `git pull` in that folder is enough.

The installer does not wait for running chats: it stops Steward while it replaces the program. Look first whether it is quiet:

```bash
sudo steward restart --show
```

Then start the update:

```bash
sudo ./install.sh
```

It asks no questions about settings that you already have; it shows the plan with the old and the new version, and asks whether to go on. Before it replaces anything, it prepares the new version completely. Then it does this:

1. It stops Steward, and copies the database to `/var/lib/steward/before-upgrade`.
2. It keeps the old program as `/opt/steward/app.previous`, and puts the new one in place.
3. It updates the commands, the service files and the sudoers file. Files that you changed by hand stay; see [Run the installer again](13-installation.md#run-the-installer-again).
4. It starts Steward, and waits until the new version answers.

If the new version does not answer within about half a minute, or if you stop the installer halfway, **the previous version comes back by itself, with its database**. The program that failed is then in `/opt/steward/app.failed`, and the reason is in the last lines on the screen and in `/var/log/steward-install.log`. The commands and service files are not put back.

The installer refuses a version that is older than the installed one.

### With the delivery helper

The helper `steward-lever` checks a new version, makes a backup, replaces the files and restarts calmly. That restart waits up to 12 hours.

1. Put the new version in the delivery folder. The files must belong to the user `steward`. Leave out the folders `node_modules` and `.git`. The delivery folder must contain nothing else.

   ```bash
   install -d -o steward -g steward /var/lib/steward/lever
   cp -r /path/to/new-version/. /var/lib/steward/lever/
   chown -R steward:steward /var/lib/steward/lever
   ```

2. Check without changing anything:

   ```bash
   steward-lever --check
   ```

3. Deliver:

   ```bash
   steward-lever
   ```

The helper refuses the delivery when a check fails, and says why:

| Check | What to do |
|---|---|
| The version must be higher than the running one | Check that you copied the right version |
| The list of libraries must be the same | Update [with the installer](15-maintenance-and-recovery.md#with-the-installer) or [by hand](15-maintenance-and-recovery.md#by-hand) |
| Only ordinary files, at most 100 MB, no git data | Remove links, `node_modules` and `.git` |
| Nothing that makes npm run a program | Remove `.npmrc`, `npm-shrinkwrap.json` and `binding.gyp`, and the install and prepare scripts in `package.json` |
| The program files and the browser files must be free of syntax errors, and complete | Copy the release again |
| The automatic tests must have run on exactly these files | For a release that you trust, make the file below. It counts for one delivery |

```bash
touch /var/lib/steward/lever.nogate
```

Before the change, the helper saves the running program and the database in `/var/backups/steward-lever/voor-<version>/`. It keeps the last 5. If the folder `backups/steward/app` exists in the home folder of the user `steward`, the helper also refreshes that copy of the program; the copy before it stays as `app.previous`. Its log is `/var/log/steward-lever.log`.

### Back to the previous version

After a delivery with the helper:

```bash
steward-lever --rollback
```

This puts back the program from before the last delivery. The database is not put back. That is normally right, because you would lose newer chats. If the old version cannot work with the database, use the copy in the folder named above; the steps are the same as in [Restore a backup](15-maintenance-and-recovery.md#restore-a-backup).

After an update with the installer, change the folders yourself:

```bash
systemctl stop steward
rm -rf /opt/steward/app.failed
mv /opt/steward/app /opt/steward/app.failed
mv /opt/steward/app.previous /opt/steward/app
systemctl start steward
```

The database stays as it is here too. The copy from just before the update is in `/var/lib/steward/before-upgrade`, until the next update.

### By hand

Use this way when the new version has other libraries, or when you do not use the installer or the helper. Go to the folder with the new version, and prepare it next to the running one:

```bash
install -d -m 0755 /opt/steward/app.new
cp -r . /opt/steward/app.new/
cd /opt/steward/app.new && npm ci --omit=dev
```

Look with `steward restart --show` whether it is quiet, and change over:

```bash
steward back-up
systemctl stop steward
cp -p /var/lib/steward/steward.db ~/steward.db.before-update
mv /opt/steward/app /opt/steward/app.old
mv /opt/steward/app.new /opt/steward/app
systemctl start steward
```

To go back, stop the service, change the names the other way round, and start it again.

### After every update

1. Run `steward config check`. New settings can be needed.
2. Look after the service files, the sudoers file and the helpers. After an update by hand or with the delivery helper, compare the installed copies with the files in the folder `deploy`, because those ways do not replace them. The installer does replace them, except the ones that you changed by hand. This command shows where it left a new version for you to compare:

   ```bash
   find /etc /usr/local -name '*.steward-new'
   ```
3. Open **Status** and look at the lines and the version.
4. Reload open Steward pages in the browser.

## Update Claude Code

Steward never updates Claude Code by itself, because a new version can change how it asks for permission. Update it at a moment that suits you, as the user `steward`:

```bash
su - steward
~/.local/bin/claude update
exit
```

Then open **Status**. The line **Claude CLI** says that the new version is not tested yet. Choose **Run the CLI smoke test**: Steward starts Claude Code twice and checks that it asks for permission as it should. See [Claude CLI version and smoke test](10-status-and-usage.md#claude-cli-version-and-smoke-test).

With two settings you make this stricter:

```toml
[claude_cli]
guard = "block"
```

With `block`, chats are refused after an update until an administrator has run the test. With `pin_version`, you name the only version that is accepted.

## Back up

### What a backup contains

Steward makes a backup every night at 03:30, or at the time in `backup.time`. If the machine was off, the backup follows after the start. The archive has a name such as `steward-20261226-033000.tar.gz`.

| In the backup | Not in the backup |
|---|---|
| The database: chats, messages, users, passkeys, scheduled tasks, tags, usage | Passwords and sessions |
| The settings from the browser | Keys and devices for notifications; API keys no longer work after a restore |
| A list of the contents and instructions for a restore | Attachments |
| | Memory notes, work plans and the settings of Claude Code |
| | The configuration in `/etc/steward` and the credentials |

> **Warning:** The nightly backup is not a copy of the whole machine. Also save these folders with your normal backup: `/etc/steward`, `/home/steward` and `/var/lib/steward/attachments`. The first two contain secrets, so protect that backup.

### Where the backups are

The archives are in `/var/lib/steward/back-ups`. If you have set up a [backup target](13-installation.md#backup-target), each archive also goes there, and the target removes the oldest ones above the number in `backup.keep`. When the target cannot be reached, Steward tries again every 15 minutes, for up to 7 days.

To make a backup now, choose **Back up now** on the page **Status** (see [Making a backup now](10-status-and-usage.md#making-a-backup-now)), or type `steward back-up`.

### Restore a backup

A restore replaces **all** chats, users and settings by those of the backup. Do this as root.

1. Put the archive in the home folder of root. In the commands below, `~` is that folder.
2. Stop the service:

   ```bash
   systemctl stop steward
   ```

3. Keep the current database, in case you need it. The database can consist of three files:

   ```bash
   mkdir -m 700 ~/steward-old
   cp -p /var/lib/steward/steward.db* ~/steward-old/
   ```

4. Unpack the archive and put the database in place. The two extra files of the old database must go:

   ```bash
   d=$(mktemp -d)
   tar xzf ~/steward-20261226-033000.tar.gz -C "$d"
   rm -f /var/lib/steward/steward.db-wal /var/lib/steward/steward.db-shm
   install -o steward -g steward -m 600 "$d/steward.db" /var/lib/steward/steward.db
   ```

5. Start the service:

   ```bash
   systemctl start steward
   ```

6. The backup has no passwords. Set one for an administrator:

   ```bash
   steward recover password alice
   ```

7. Sign in. Passkeys still work, as long as the host name is the same. Then set the passwords of the other users, switch on notifications again on each device, and make new API keys.
8. Remove the unpacked folder: `rm -r "$d"`.

### Move to another machine

1. Install Steward on the new machine as in [Installation](13-installation.md).
2. Copy `/etc/steward`, `/home/steward` and the attachments. Keep the files `env` and `installer.state` of the new machine, because they describe that machine. Check the owners: `/etc/steward` belongs to root and the group `steward`, the other folders belong to `steward`. Then correct `self.addresses` in `steward.toml`.
3. Restore the last backup.
4. Let the host name point to the new machine. Keep the same name, otherwise all passkeys stop working. With a local certificate authority, the devices keep their trust, because the authority is in `/etc/steward/tls`.

### The state file of Claude Code

Claude Code keeps its own state in the file `.claude.json`. Steward makes a copy of it every 6 hours: the 10 newest and one per day for 14 days, in `/var/lib/steward/back-ups/claude-json`. If the file is damaged, the status page shows an error with the button **Restore last good copy**.

## Certificate

The line **Certificate** on the page **Status** shows how long the certificate is valid. By default it becomes a warning at 7 days and an error at 1 day.

To look at the certificate in `/etc/steward/tls`, or to put a new one in place, use the command `steward-cert`:

```bash
steward-cert check steward.example.lan
steward-cert install steward.example.lan /path/to/fullchain.pem /path/to/privkey.pem
```

`install` checks the files first, and Steward uses the new certificate at once. See [The steward-cert command](13-installation.md#the-steward-cert-command). To see when the certificate of a local authority was last checked, use `systemctl list-timers steward-cert.timer`.

If you replace the files in the folder of `server.tls.cert_dir` yourself, load them:

```bash
systemctl reload steward
```

If the page still shows the old date, look in the log for a message about the certificate. Check that the group `steward` can read the files, and that the key belongs to the certificate. Automatic renewal is in [Renew automatically](13-installation.md#renew-automatically).

## Somebody cannot get in

### Forgotten password

For an ordinary user: `steward user passwd bob`, or let an administrator set a new password on the page **Users**. For an administrator when nobody else can help: `steward recover password alice`.

### Lost passkey or lost device

1. If the device is lost or stolen, remove its passkeys. This also ends the sessions:

   ```bash
   steward recover passkeys-clear bob
   ```

2. Open the enrolment, and let the user sign in with the password and make a new passkey:

   ```bash
   steward user passkey-enroll bob
   ```

If the user has another device with a working passkey, they can remove the lost one themselves in [Settings](08-settings.md#passkeys).

### Too many failed attempts

By default, after 5 failed attempts from one address, that address has to wait 15 minutes. Wait, or sign in from another address. A restart is not needed.

### Nobody can sign in

1. Check that the service runs: `systemctl status steward`.
2. Check the certificate and the host name. Passkeys only work at the exact name in `auth.rp_id`.
3. Set a password: `steward recover password alice`.
4. If the passkeys do not work, clear them and open the enrolment.
5. Only as a last resort: `steward recover mfa-off`. Sign in with the password, make a new passkey, and run `steward recover mfa-on` at once.

## Log and history

The system log contains start-up messages, errors and warnings:

```bash
journalctl -u steward -n 100
journalctl -u steward -f
journalctl -u steward -p warning --since today
```

For more detail, set `level = "debug"` in the section `[log]`, and restart. Set it back afterwards.

Important events, such as sign-ins, permissions, changes of settings and errors, are also in the database. An administrator sees them under **History** on the page **Status**; see [History](10-status-and-usage.md#history). They are kept for 400 days.

| Place | What is there |
|---|---|
| `journalctl -u steward` | Messages of the service |
| `journalctl -u steward-herstart-rustig` | Calm restarts |
| `/var/log/steward-lever.log` | Deliveries of new versions |
| `/var/log/steward-install.log` | Output of the installer |
| `journalctl -u steward-cert` | Renewals by the local certificate authority |
| `/var/lib/steward/change-log.md` | Lines of the change log helper |

For a monitoring system, there is an address that needs no sign-in: `https://steward.example.lan/healthz`. It answers with status 200 when Steward is healthy and 503 when it is not. The monitoring system must be in a permitted network.

### Where everything is

| Place | What is there |
|---|---|
| `/opt/steward/app` | The program |
| `/etc/steward` | The configuration, the credentials and the certificate |
| `/var/lib/steward/steward.db` | Chats, actions with their output, users, public keys of passkeys, sessions, hashes of passwords, settings and events |
| `/var/lib/steward/attachments` | Attachments and screenshots |
| `/var/lib/steward/back-ups` | Backups and their queue |
| `/home/steward/.claude` | Sign-in, transcripts and memory of Claude Code |
| `paths.workplans` and `paths.reports` | Work plans and their reports; see [Folders and helpers](14-configuration-reference.md#folders-and-helpers) |

Nothing here is encrypted. Protect the disk of the machine and the places where you keep backups.

## Remove Steward

### Installed with the installer

This works only for a Steward that was installed with the installer. Start it from the source folder:

```bash
sudo ./install.sh --uninstall
```

After your confirmation, it stops the services and removes the program, the commands, the service files and the sudoers file. Your configuration, all chats and users, and the user `steward` stay. If you run the installer again later, Steward comes back with them. If you use `certbot`, then add `--tls certbot`, so that the renewal is set up again.

To remove everything:

```bash
sudo ./install.sh --uninstall --purge
```

> **Warning:** `--purge` also removes `/etc/steward`, `/var/lib/steward`, `/home/steward` and the copies of the delivery helper in `/var/backups/steward-lever`: all chats, users, backups on this machine, SSH keys and the sign-in to Claude. There is no way back. Copy what you want to keep first.

The system packages and the logs in `/var/log` stay in both cases. Add `--dry-run` to see what would happen. If you used a local certificate authority, also remove its certificate from your devices.

### Installed by hand

Stop the services, and remove the service files, the sudoers file and the commands:

```bash
systemctl disable --now steward claude-ttyd claude-tmux steward-machines.timer steward-cert.timer
cd /etc/systemd/system
rm -f steward.service claude-ttyd.service claude-tmux.service
rm -f steward-machines.service steward-machines.timer steward-cert.service steward-cert.timer
rm -f /etc/sudoers.d/steward /usr/local/sbin/steward /usr/local/sbin/steward-*
rm -f /usr/local/sbin/claude-tmux-start /usr/local/sbin/claude-terminal
systemctl daemon-reload
```

A message that a service does not exist is no problem: you did not install that part. What is left is in [Where everything is](15-maintenance-and-recovery.md#where-everything-is), with copies of earlier versions in `/var/backups/steward-lever`. Remove those folders and the user `steward` when you are sure that you need nothing from them.

In both cases, also remove the public SSH keys of Steward from the machines that it could reach.

## Security upkeep

Do these checks regularly:

| How often | What |
|---|---|
| Every week | Look at the page **Status**, and solve warnings |
| Every month | Install the updates of your distribution and of Node.js. Look at **History** for failed sign-ins and refused actions |
| Every month | Check **Users**, **Passkeys** and **Login sessions**, and remove what is no longer needed |
| Every three months | Test a restore on a separate machine |
| When someone leaves | `steward user disable bob`, and remove their API keys |

A few lines on the status page guard the installation itself:

- **Trust anchors** gives an error when the user `steward` can change the program, the configuration or a helper. A chat could then change its own rules. Give the files back to root: `chown -R root:root /opt/steward/app`.
- **Claude permission rules** warns when the settings of Claude Code allow actions without asking Steward. See [Claude configuration](11-memory-users-and-claude-configuration.md#claude-configuration).
- **Dependency scan** reports known security problems in the libraries, if you switched it on:

  ```toml
  [dep_scan]
  enabled = true
  ```

  If you accept a risk, write it in the file named by `dep_scan.accepted_file`, with the package, the reason and an end date. The message returns after that date.

### Take away access at once

If you think that somebody else is using an account:

1. `steward user disable bob` ends all sessions of that user, blocks the account and stops the running work of that user.
2. If you do not know which account it is, use `steward sessions-clear`, and set new passwords.
3. To stop everything, including running chats: `systemctl stop steward`.
4. Then look at **History**, replace the API keys, and replace the SSH keys on your machines if needed.
