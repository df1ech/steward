# Configuration reference

This chapter lists every setting in the configuration files of Steward: what it means, which values it accepts and what applies when you leave it out. It is meant for the administrator of the machine. The settings that you change in the browser are in [Settings](08-settings.md).

## How the configuration works

### The files

All files are in `/etc/steward`. They belong to root; the service can read them but not change them. The text format is TOML: a section name between square brackets, followed by lines with `key = value`.

| File or folder | Purpose |
|---|---|
| `steward.toml` | Address, sign-in, network, folders, limits and optional parts |
| `targets.toml` | The machines that Claude may work on, and the MCP servers |
| `conf.d/*.toml` | Drop-ins: small files that add to or change the two files above |
| `instructions.d/*.md` | Your own instructions for Claude and for the local model |
| `credentials/` | Secrets, one per file |
| `machines.toml` and `machines.json` | The optional [machine list](13-installation.md#machine-list) |
| `tls/` | The certificate, when the installer or the command `steward-cert` put it there. See [Certificate](13-installation.md#certificate) |
| `installer.state` | What the installer has written. Do not change this file |
| `env` | Settings for the start of the program itself, not for this chapter's keys. See [The file env](14-configuration-reference.md#the-file-env) |

The installer writes a short `steward.toml` with only the settings that you answered. Every other setting then has its default. Examples of all sections are in `/opt/steward/app/deploy/config`.

A missing `conf.d` folder is fine; one that Steward cannot read is an error. A file may be at most 1 MB. `targets.toml` may contain only `[target.…]` and `[mcp_server.…]` sections. All sections are allowed in a drop-in.

### Order of precedence

The same key can be set in more than one place. The highest layer wins:

1. the built-in default (lowest);
2. `steward.toml`;
3. `targets.toml`;
4. the files in `conf.d`, in alphabetical order;
5. environment variables that start with `STEWARD_` (highest).

Sections are merged key by key. A single value or a list is always replaced as a whole. So a drop-in with `lan_cidrs = ["192.0.2.0/24"]` replaces the complete list; it does not add a network to it.

To use another folder than `/etc/steward`, set the environment variable `STEWARD_CONFIG_DIR`.

### Drop-ins

Use a drop-in for changes that you want to keep apart, for example one per optional part. Start the name with a number so that the order is clear: `20-vpn.toml`, `30-phone.toml`. To switch a part off for a while, add a drop-in with two lines:

```toml
[backup]
enabled = false
```

### Apply a change

Steward reads the configuration only at the start. After a change:

```bash
steward config check
steward restart
```

The restart waits until no chat is busy and no background task is running. See [Restart calmly](15-maintenance-and-recovery.md#restart-calmly).

> **Warning:** An error in the configuration stops the start of the server. This is on purpose: a typing error must not silently switch off a protection. Always run `steward config check` before you restart.

### Types of values

| Type | Example | Rule |
|---|---|---|
| text | `"Steward"` | between double quotes |
| yes/no | `true` | `true` or `false`, without quotes |
| number, or a range such as 1–50 | `3` | whole number, without quotes |
| fraction 0–1 | `0.95` | above 0, at most 1 |
| path | `"/srv/backup"` or `"~/plans"` | absolute, or from the home folder with `~/`; `..` is not allowed |
| IPv4 network | `"192.0.2.0/24"` | address, slash, number of bits. IPv6 networks are not supported |
| web address | `"https://git.example.lan"` | starts with `http://` or `https://` |
| id | `"nas"` | lower-case letters, digits, `-` and `_`; at most 40 characters |
| name | `"HomeAssistant"` | letters, digits, spaces and `()._-`; at most 40 characters |
| pattern | `'''^\w+_get_'''` | regular expression; capitals make no difference |
| date and time | `2026-01-01T00:00:00Z` | |
| list | `["pve", "hypervisor"]` | values between square brackets |

Some keys can also be set with an environment variable. Its name is then at the end of the explanation, after *Variable*. In an environment variable, yes/no values can also be `on`, `off`, `1` or `0`.

In the tables below, **required** means that the server does not start, or that `steward config check` reports an error, when the key is missing. *None* means that there is no value: the part that needs it is then off.

## Check the configuration

`steward config check` reads all files and tells you what is wrong. Nothing is started or changed.

```bash
steward config check
```

An example with three mistakes:

```text
error: steward.toml: server.prot: unknown key (did you mean port?)
error: steward.toml: limits.workplan_parallel: expected an integer from 1 to 50
error: config: backup.target: target "nass" does not exist
config NOT OK
```

- A line with `error` must be solved. The last line is then `config NOT OK` and the exit code is 1.
- A line with `warning` does not stop the server. Examples: a root helper that is not installed, an address with `http://`, or program files that the service user can change.
- The last line `config OK` means that the server can start.

To see which values apply and where they come from:

```bash
steward config show
steward config show --json
```

```text
server.port = 443  [default]
network.vpn_cidrs = ["198.51.100.0/24"]  [conf.d/20-vpn.toml]
limits.workplan_parallel = 2  [steward.toml]
target.nas.name = "NAS"  [targets.toml]
credential.ha-token = "missing"  [credentials]
```

Secret values never appear in this list. A credential only has a state: `present`, `unreadable` (it exists, but this user may not read it) or `missing`.

## Server and sign-in

### General

| Key | Type | Default | Meaning |
|---|---|---|---|
| `schema` | whole number | `1` | Version of the configuration format. Always 1 for this version of Steward. |

### Section server

| Key | Type | Default | Meaning |
|---|---|---|---|
| `bind` | IP address | `0.0.0.0` | Address on which Steward listens. `0.0.0.0` means all addresses of the machine. Variable: `STEWARD_ADDRESS` |
| `port` | port 1–65535 | `443` | HTTPS port. Variable: `STEWARD_PORT` |
| `public_url` | web address | none | The address people type in the browser. It is also the default of `auth.origin`, and `steward config check` warns when its host differs from `auth.rp_id`. |
| `tls.mode` | `files` or `none` | `files` | `files`: HTTPS with the certificate in `tls.cert_dir`. `none`: HTTP without a certificate, for this computer only. Steward then starts only with `bind = "127.0.0.1"` and `auth.rp_id = "localhost"`, and you open it as `http://localhost:<port>`. |
| `tls.cert_dir` | path | **required** | Not needed with `tls.mode = "none"`. Folder with `fullchain.pem` and `privkey.pem`. The installer uses `/etc/steward/tls`. Variable: `STEWARD_CERT` |
| `ttyd_socket` | path | `/run/claude-ttyd/ttyd.sock` | Socket of the terminal program. Variable: `STEWARD_TTYD` |
| `status_services` | list of texts | `steward`, `claude-ttyd`, `claude-tmux`, `nftables`, `certbot.timer` | System services shown on the status page. List only services that exist on your machine; a missing service counts as an error. |

### Section auth

| Key | Type | Default | Meaning |
|---|---|---|---|
| `rp_id` | host name | **required** | The host name to which passkeys belong, for example `steward.example.lan`. If you change it later, all passkeys stop working. Variable: `STEWARD_RP_ID` |
| `rp_name` | text | `Steward` | Display name reserved for passkeys. |
| `origin` | web address | `server.public_url`, else `https://` + `auth.rp_id` | The exact address in the browser, including the port. Requests from another address are refused, and links in notifications start with it. With a correct `public_url`, also one with another port than 443, you need not set it. |
| `first_admin` | user name | `admin` | User name that the command `steward recover password` uses when you do not give one. No account is made automatically. Variable: `STEWARD_FIRST_ADMIN` |
| `multi_user` | yes/no | `false` | Allow more than one active account. Only with an API key, not with a Claude subscription; see [One user or more](11-memory-users-and-claude-configuration.md#one-user-or-more). Variable: `STEWARD_MULTI_USER` |
| `session_max_days` | 1–90 | `30` | A login ends this many days after signing in, however much Steward is used. |
| `login_attempts` | 3–20 | `5` | Wrong passwords from one address before that address has to wait. |
| `login_block_minutes` | 5–1,440 | `15` | How long that address has to wait, in minutes. |
| `password_min_length` | 8–128 | `8` | Shortest new password. Existing passwords stay valid. |
| `passkey_step_minutes` | 2–15 | `5` | Time to give the passkey after the password, in minutes. |

The last five keys are security limits. You can move them inside their range, but not switch them off.

> **Warning:** Choose `auth.rp_id` with care. A passkey belongs to this exact name. With a new name, everyone has to make a new passkey.

### Section self

This section describes the machine on which Steward runs, so that Steward recognises its own name and address in a command.

| Key | Type | Default | Meaning |
|---|---|---|---|
| `ct_id` | whole number | `0` | Number of the container or virtual machine in which Steward runs. 0 = not a guest. Variable: `STEWARD_CT` |
| `live_ct_id` | whole number | `0` | Only for a test installation: the guest number of the real installation. |
| `name` | name | `local` | Name of the Steward machine in permission windows and rules. Rules store this name, so do not change it lightly. |
| `addresses` | list of IP addresses | empty | Addresses of the Steward machine itself. |
| `hostnames` | list of host names | empty | Host names of the Steward machine itself, without domain. |

### Section network

| Key | Type | Default | Meaning |
|---|---|---|---|
| `lan_cidrs` | list of IPv4 networks | empty | Home networks that may reach Steward. With an empty list, no client on the network gets in. |
| `lan_name` | text | `LAN` | Name of the home network on the screen. |
| `vpn_cidrs` | list of IPv4 networks | empty | VPN networks that may reach Steward. They can have their own sign-in period. |
| `vpn_name` | text | `VPN` | Name of the VPN on the screen. |
| `domains` | list of host names | empty | Local domains. A host name in a command is recognised with and without these endings. |
| `reverse_dns` | yes/no | `true` | Look up the name of an unknown address in DNS. Variable: `STEWARD_RDNS` |

Only the machine itself and the networks in `lan_cidrs` and `vpn_cidrs` get an answer from Steward. A network that ends in `/0` takes in every address; `steward config check` warns about it.

## Folders and helpers

You rarely need to change this section.

| Key | Type | Default | Meaning |
|---|---|---|---|
| `data_dir` | path | `/var/lib/steward` | Data of Steward: database, attachments, backups. Variable: `STEWARD_DATA` |
| `home` | path | home folder of the service user | Home folder for all paths that start with `~`. Variable: `STEWARD_HOME` |
| `workdir` | path | `paths.home` | Folder in which Claude Code works. Variable: `STEWARD_WORKDIR` |
| `claude.dir` | path | `~/.claude` | Settings folder of Claude Code. Variable: `STEWARD_CLAUDE_DIR` |
| `claude.json` | path | `~/.claude.json` | State file of Claude Code. Variable: `STEWARD_CLAUDE_JSON` |
| `claude.bin` | path | `~/.local/bin/claude` | The Claude Code program. Variable: `STEWARD_CLAUDE_BIN` |
| `claude.credentials` | path | `.credentials.json` in `paths.claude.dir` | Sign-in data of Claude Code. Claude Code writes this file itself. Variable: `STEWARD_CREDENTIALS` |
| `projects` | path | the project folder of `paths.workdir` in `paths.claude.dir` | Folder with the transcripts of Claude Code. Variable: `STEWARD_PROJECTS` |
| `memory` | path | `memory` in `paths.projects` | Folder with the memory notes. Variable: `STEWARD_MEMORY` |
| `workplans` | path | `~/workplans` | Folder with work plans. If only the older folder `~/werkplannen` exists, Steward keeps using it. Variable: `STEWARD_WORKPLANS` |
| `reports` | path | `reports` in `paths.workplans` | Reports of finished work plans. Variable: `STEWARD_REPORTS` |
| `measurements` | path | `measurements.csv` in `paths.workplans` | Measured use per work plan item. Variable: `STEWARD_MEASUREMENTS` |
| `backups` | path | `~/backups` | Local copies of files, made before a risky change. Variable: `STEWARD_BACKUPS` |
| `handoff` | path | `~/handoffs` | Handoff documents of full chats. Variable: `STEWARD_HANDOFF` |
| `analysis` | path | `~/analyse-tokens` | Folder with token analyses, one of the folders that the local model may read. Variable: `STEWARD_ANALYSIS` |
| `attachments` | path | `attachments` in `paths.data_dir` | Files that were attached to messages. Variable: `STEWARD_ATTACHMENTS` |
| `machines_json` | path | `machines.json` in the configuration folder | The machine list made by the machine list helper. Ignored unless only root can change it. Variable: `STEWARD_MACHINES` |
| `web_log` | path | `local-web.log` in `paths.data_dir` | Log of web searches by the local model. Variable: `STEWARD_WEB_LOG` |
| `intern_socket` | path | `/run/steward/intern.sock` | Internal socket for Steward's own tools. Variable: `STEWARD_INTERN` |
| `permission_socket` | path | `/run/steward/permission.sock` | Internal socket through which Claude Code asks for permission. Variable: `STEWARD_PERMISSION` |
| `ssh_dir` | path | `~/.ssh` | Folder with SSH keys. Variable: `STEWARD_SSH_DIR` |
| `file_view_roots` | list of paths | `~`, the program folder, `/tmp`, `/usr/local/bin`, `/usr/local/sbin` | Folders that an administrator can open in the file viewer. Variable: `STEWARD_FILE_VIEW_ROOTS` |
| `secret_globs` | list of texts | empty | Files in `paths.backups` that the local model may never read. A `*` at the end matches every name that starts this way. |
| `secret_patterns` | list of patterns | empty | Extra patterns for secret paths. Matching files are never shown in the file viewer and never given to the local model. |
| `target_vars` | list of paths | `~/.config/homelab-tools/config` | Files with `KEY=value` lines that fill in the variables of a target declaration in a script. |
| `helpers.fallback` | path | `/usr/local/sbin/steward-fallback` | Helper that makes a rollback point. Missing file = no local copies. Variable: `STEWARD_FALLBACK_HELPER` |
| `helpers.change_log` | path | `/usr/local/sbin/steward-change-log` | Helper that writes the change log. Missing file = change log off. Variable: `STEWARD_CHANGE_LOG_HELPER` |
| `helpers.lever` | path | `/usr/local/sbin/steward-lever` | Helper that installs a new version. |
| `helpers.start_watcher` | path | `/usr/local/sbin/steward-start-watcher` | Helper that restarts Steward as soon as no chat is busy. Variable: `STEWARD_WATCHER_HELPER` |

The built-in list of secret files (keys, tokens, databases, archives and more) always applies; `secret_globs` and `secret_patterns` only add to it. In the variable `STEWARD_FILE_VIEW_ROOTS`, separate the folders with a colon.

### Section target_check

| Key | Type | Default | Meaning |
|---|---|---|---|
| `harmless_settings` | list of texts | `HT_BROWSER_TEST_DIR` | Environment variables that never change where a command goes. Any other unknown variable in front of a command makes its target uncertain, so Steward asks. Available from version 1.96. |

## Limits

| Key | Type | Default | Meaning |
|---|---|---|---|
| `max_message_mb` | 1–4,096 | `60` | Largest message, with attachments, that the server accepts, in MB. Variable: `STEWARD_MAX_MESSAGE_MB` |
| `max_attachment_mb` | 1–30 | `15` | Largest attachment, in MB. |
| `max_attachments` | 1–20 | `10` | Most attachments in one message. |
| `workplan_parallel` | 1–50 | `8` | Most work plan items that run at the same time. Variable: `STEWARD_WORKPLAN_PARALLEL` |
| `fork_poll_ms` | 250–60,000 | `2000` | Time between two checks for new text of a subagent, in milliseconds. Variable: `STEWARD_FORK_POLL_MS` |
| `mcp_auto_off_after` | 0–1,000 | `10` | An MCP server that Steward switched on by itself goes off again after this many turns without use. 0 = never. Variable: `STEWARD_MCP_AUTO_OFF_AFTER` |
| `tool_hang_minutes` | 0–10,080 | `180` | Warn in a work plan when one action gives no output for this many minutes. 0 = off. Variable: `STEWARD_TOOL_HANG_MINUTES` |
| `skill_ask_tokens` | 0–10,000,000 | `10000` | Ask before Claude loads a skill that takes more than this many tokens of context, at every permission level. 0 = never ask. |
| `subchat_compact_tokens` | 40,000–180,000 | `155000` | Context window of a work plan subchat, in tokens. The subchat is summarised about 33,000 tokens before it. |
| `turn_tokens_warning` | 0–100,000,000 | `10000000` | Used tokens in one chat after which Steward suggests a handoff. 0 = never. |
| `busy_silent_max_minutes` | 10–1,440 | `240` | A background task without output keeps the process of a chat open for at most this many minutes. |
| `restart_wait_minutes` | 1–240 | `30` | Longest wait of a calm restart, in minutes. `steward restart --max` goes first. |
| `unattended_limit_resumes` | 0–50 | `8` | How often an item of an unattended work plan goes on after a usage limit before it counts as failed. |
| `restart_resumes` | 0–20 | `5` | How often a work plan item goes on after restarts in quick succession. |
| `wait_watch` | text | empty | Settings of the watchdog for waiting work plans, as `name=value` words. Empty = built-in values. Variable: `STEWARD_WAIT_WATCH` |
| `usage_fetch` | yes/no | `false` | Ask Anthropic for the use of your subscription with the login of the CLI. Anthropic's terms limit that login. Variable: `STEWARD_LIMIT_USAGE` |
| `since` | date and time | none | Ignore older measurements when Steward calculates tokens per percent. Variable: `STEWARD_LIMIT_SINCE` |
| `session_stop` | fraction 0–1 | `0.95` | Part of the 5-hour limit above which no new work plan item starts. Variable: `STEWARD_SESSION_STOP` |
| `session_serial` | fraction 0–1 | `0.6` | Part of the 5-hour limit from which items run one at a time. Must be lower than `session_stop`. Variable: `STEWARD_SESSION_SERIAL` |
| `week_stop` | fraction 0–1 | `0.96` | Part of the weekly limit above which no new work plan item starts. |
| `week_serial` | fraction 0–1 | `0.95` | Part of the weekly limit from which work plan items run one at a time and on Sonnet instead of Opus, if the week is also more than `week_ahead` ahead of schedule. A lower value brakes earlier. |
| `week_ahead` | fraction 0–1 | `0.1` | How far the weekly usage must be ahead of the elapsed part of the week before `week_serial` brakes (`0.1` = 10 points). A higher value brakes later. |

`wait_watch` takes words such as `lock_min=20 load=1 sleep_min=5 factor=3` for the rules, and `alert=1 scan_sec=120 backoff_min=30 backoff_max_min=360 inv_timeout_min=15 max_per_hour=3 forget_min=10` for the alarms. Those are also the built-in values. `alert=0` switches the alarms off.

### Section retention

How long Steward keeps its own copies.

| Key | Type | Default | Meaning |
|---|---|---|---|
| `checkpoint_days` | 1–365 | `30` | Old contents of files that Claude changed, for putting them back, in days. |
| `fallback_days` | 1–365 | `30` | Copies made by **Allow + fallback first**: files on a machine and the configuration of a pfSense firewall, in days. |
| `db_copies` | 1–10 | `2` | Copies of the database from before an update. They contain password hashes, so keep few. |
| `db_copy_days` | 1–365 | `30` | Greatest age of those copies, in days. |
| `claude_json_copies` | 3–100 | `10` | Newest copies of `~/.claude.json`. |
| `claude_json_days` | 1–90 | `14` | Next to those, the last copy of each day for this many days. |
| `send_later_days` | 1–365 | `30` | Entries of **Send later** that were sent or cancelled, without their text, in days. |
| `memory_versions` | 5–500 | `50` | Old versions of each memory note. |
| `file_versions` | 5–200 | `20` | Old versions of each `CLAUDE.md`, skill, command, agent and MCP file that was edited in Steward. |

With a lower value, the older copies are removed at the next clean-up. They cannot be brought back.

### Section fallback

Limits of the button **Allow + fallback first**.

| Key | Type | Default | Meaning |
|---|---|---|---|
| `snapshots_keep` | 1–20 | `3` | Snapshots of Steward per guest. The oldest one goes when there is a new one. |
| `storage_max_percent` | 50–95 | `85` | Steward makes no snapshot on a storage that is fuller than this. |
| `max_copy_mb` | 10–10,000 | `200` | Largest copy of files on a machine, in MB. |
| `timeout_seconds` | 30–1,800 | `180` | Longest wait for a snapshot, in seconds. A copy of files on another machine gets two thirds of it, a copy of one file a third. Use more with slow storage. |

### Section status

When the page **Status** gives a warning.

| Key | Type | Default | Meaning |
|---|---|---|---|
| `certificate_warn_days` | 2–60 | `7` | Warning when the certificate is valid for this many days or less. |
| `certificate_error_days` | 0–14 | `1` | Error from this many days. Must be lower than `certificate_warn_days`. |
| `cleanup_min_days` | 30–3,650 | `90` | Warning when Claude Code deletes its transcripts sooner than this. |
| `cleanup_fix_days` | 30–3,650 | `365` | Period that the button on that line sets. Not lower than `cleanup_min_days`. |

### Section models.auto

Which model the choice **auto** takes. A value is a family and an effort, for example `"sonnet/low"`. The family is `haiku`, `sonnet`, `opus` or `fable`; the effort is `low`, `medium`, `high`, `xhigh` or `max`. Steward uses the newest version of the family that it knows.

| Key | Type | Default | Meaning |
|---|---|---|---|
| `light` | family/effort | `sonnet/low` | A message that asks for a status, a check or something short. |
| `medium` | family/effort | `sonnet/medium` | A message with a question or a request for explanation or advice. |
| `heavy` | family/effort | `opus/medium` | A message that asks to build, change or repair something. |
| `item_small` | family/effort | `sonnet/low` | A work plan item with a small load. |
| `item_medium` | family/effort | `sonnet/medium` | A work plan item with a medium load. |
| `item_large` | family/effort | `sonnet/medium` | A work plan item with a large load. |
| `estimator` | family/effort | `sonnet/low` | The model that weighs a message when the fixed rules leave doubt. |
| `estimator_context` | text of at most 200 characters | `manages a home network and servers` | What the estimator reads about the assistant, after the words "an AI assistant that". |

An item with a signal word, for example about security, still gets the model that belongs to that signal. A model that a plan or a chat chooses itself always goes first.

## Language, log and versions

### Section ui

| Key | Type | Default | Meaning |
|---|---|---|---|
| `time_zone` | time zone | time zone of the machine | Time zone for the cost overview, the backup time and dates in files. Variable: `STEWARD_TIME_ZONE` |
| `locale` | language code | language setting of the machine | Notation of dates and numbers in texts from the server. Variable: `STEWARD_LOCALE` |
| `source_url` | web address | the field `repository` in `package.json` | Address behind the link **Source code** in the menu, which every user sees. No address, or `""` = no link. |

The language of the screen is not set here: each user chooses it in the menu.

If you changed Steward yourself and other people use it, let `source_url` lead to the source code of your version. The [licence](01-introduction.md#licence-and-source-code) asks for that.

### Section log

| Key | Type | Default | Meaning |
|---|---|---|---|
| `level` | `debug`, `info`, `warn`, `error` | `info` | How much Steward writes to the system log. Variable: `STEWARD_LOG_LEVEL` |

### Section change_log

| Key | Type | Default | Meaning |
|---|---|---|---|
| `commands` | list of ids | the name of `paths.helpers.change_log` | Commands whose calls appear under **What has changed**. |

### Section claude_cli

The *Claude CLI* is the Claude Code program that Steward starts for each chat.

| Key | Type | Default | Meaning |
|---|---|---|---|
| `pin_version` | text | none | The only accepted version of Claude Code. |
| `guard` | `warn`, `block` | `warn` | `warn`: an untested version only gives a warning on the status page. `block`: chats are refused until an administrator has run the smoke test. |
| `disable_autoupdater` | yes/no | `true` | Claude Code never updates itself while Steward runs it. |

### Section dep_scan

| Key | Type | Default | Meaning |
|---|---|---|---|
| `enabled` | yes/no | `false` | Check the program libraries for known security problems. Contacts the npm registry and api.osv.dev. |
| `interval_hours` | 1–596 | `168` | Hours between two scans. |
| `npm` | path | the `npm` next to Node.js | The `npm` program for the scan. |
| `accepted_file` | path | `deploy/security/accepted.json` in the program folder | List of risks that you have accepted, with reason and end date. |

## Backup

| Key | Type | Default | Meaning |
|---|---|---|---|
| `enabled` | yes/no | `true` | Switch the backup service on or off. |
| `target` | id | none | Id of the machine that receives the backups. |
| `host` | text | `ssh_user@address` of the target | Explicit `user@host` instead of the target's own address. Variable: `STEWARD_BACKUP_HOST` |
| `path` | path | none | Folder on the target. |
| `time` | time HH:MM | `03:30` | Time of the daily backup. |
| `keep` | 1–1,000 | `21` | Number of archives to keep. |
| `queue_days` | 1–90 | `7` | An archive that cannot be sent waits this many days. Then it is dropped, and you get an alert. |

The backup is active when `target` and `path` are set. Without a target, Steward still makes the nightly backup, but only on its own machine. See [Back up](15-maintenance-and-recovery.md#back-up).

## Notifications

### Section notify

| Key | Type | Default | Meaning |
|---|---|---|---|
| `hold_seconds` | 0–600 | `120` | A notification waits this long while you look at the chat it is about. Then Steward looks again. 0 = never wait. |
| `max_hold_seconds` | 0–3,600 | `300` | Longest wait in total. Not lower than `hold_seconds`. |

### Section notify.push

| Key | Type | Default | Meaning |
|---|---|---|---|
| `enabled` | yes/no | `true` | Switch browser notifications on or off. |
| `vapid_subject` | text | `mailto:admin@localhost` | Contact address that push services receive. |
| `extra_hosts` | list of host names | empty | Push services of other browsers, by their exact name. The services of the well-known browsers are built in and always stay. |

### Section notify.ha

| Key | Type | Default | Meaning |
|---|---|---|---|
| `enabled` | yes/no | `true` | Switch notifications through Home Assistant on or off. |
| `url` | web address | none | Address of Home Assistant. Not set = off. |
| `script` | text | none | Name of the Home Assistant script to call. |
| `token_credential` | text | `ha-token` | Name of the credential with the access token. |
| `token_file` | path | `~/.homeassistant-token` | Older place of the token. Only read when the credential is missing. Variable: `STEWARD_HA_TOKEN_FILE` |
| `allow_insecure` | yes/no | `false` | Accept an `http://` address without a warning. |

### Sections notify.channels

Make one section per channel: `[notify.channels.phone]`. The last word is an id that you choose. A channel sends only a fixed text, the name of the machine and a link, never the text of a question, answer or command.

| Key | Type | Default | Meaning |
|---|---|---|---|
| `enabled` | yes/no | `false` | Switch the channel on. |
| `preset` | `ntfy`, `telegram`, `gotify`, `json-webhook` | none | Type of channel. |
| `url` | web address | none | Address of the service. Leave it out for Telegram. |
| `credential` | text | none | Name of the credential. Optional for ntfy, required for the other types. |
| `chat_id` | text | none | Telegram only: the chat that receives the messages. |
| `kinds` | list of `permission`, `plan`, `error`, `done` | `permission`, `plan`, `error` | Events to send. |
| `include_title` | yes/no | `false` | Also send the title of the chat. |
| `allow_insecure` | yes/no | `false` | Accept an `http://` address. |

Telegram needs `chat_id`; the other types need `url`. Telegram, Gotify and the webhook need a `credential`.

## Voice

| Key | Type | Default | Meaning |
|---|---|---|---|
| `stt_url` | web address | none | Address of the speech-to-text server. Not set = no microphone button. Variable: `STEWARD_VOICE_STT_URL` |
| `max_mb` | 1–4,096 | `10` | Largest recording in MB. |
| `max_seconds` | 10–600 | `120` | Longest recording, in seconds. A longer one must also fit `max_mb` and `timeout_ms`. |
| `timeout_ms` | 1,000–600,000 | `60000` | Longest wait for the text, in milliseconds. |

## Local model

### Section local_llm

| Key | Type | Default | Meaning |
|---|---|---|---|
| `enabled` | yes/no | `true` | Switch the local model on or off. |
| `target` | id | none | Id of the machine that runs the model. Not set = off. |
| `host` | host name | first address of the target | Address for SSH. Variable: `STEWARD_LOCAL_HOST` |
| `ssh_user` | user name | `ssh_user` of the target | User for SSH. Variable: `STEWARD_LOCAL_USER` |
| `url` | web address | `http://` + host + `:8080` | Address of the model server. The host must belong to the target. Variable: `STEWARD_LOCAL_URL` |
| `models_dir` | path | none | Folder with the models on the target. |
| `run_user` | user name | none | User that runs the model server on the target. |
| `helper` | path | `/usr/local/sbin/steward-llm` | Helper on the target that starts and stops models. |
| `compact_window` | 8,000–1,000,000 | `28000` | Context at which a chat with the local model is summarised, in tokens. Never more than the running model has. |
| `unreachable_hint` | text of at most 80 characters | empty | Addition to the message that the machine is unreachable, for example `off at night`. |

### Sections local_llm.model

Make one section per model: `[local_llm.model.example-7b]`. Only models in this list can be started.

| Key | Type | Default | Meaning |
|---|---|---|---|
| `label` | text | **required** | Name on the screen. |
| `script` | text | **required** | Start script on the target. |
| `log` | text | **required** | Log file of the model server. |
| `vram_mib` | 0–10,000,000 | `0` | Graphics memory that the model needs, in MiB. |
| `vision` | yes/no | `false` | The model can read images. |
| `start_max_ms` | 1,000–3,600,000 | `60000` | Longest start time in milliseconds. |

### Section web

| Key | Type | Default | Meaning |
|---|---|---|---|
| `enabled` | yes/no | `true` | Switch web search for the local model on or off. |
| `searxng_url` | web address | none | Address of a SearXNG search server. Not set = no web search. Variable: `STEWARD_SEARXNG` |
| `accept_language` | text | derived from `ui.locale` | Preferred languages for web pages, for example `en,de;q=0.8`. |

### Section memory

| Key | Type | Default | Meaning |
|---|---|---|---|
| `enabled` | yes/no | `true` | Switch the memory service on or off. This is the remote service, not the page **Memory**. |
| `target` | id | none | Id of the machine with the memory service. Not set = off. |
| `host` | text | `ssh_user@address` of the target | Explicit `user@host`. Variable: `STEWARD_MEMORY_HOST` |
| `command` | text | `/usr/local/bin/memory --json` | Fixed command that runs on that machine. |
| `key_dir` | path | `playground.key_dir` | Folder with the SSH key for this service. |

### Section playground

The *playground* is a separate machine on which the local model may try things out.

| Key | Type | Default | Meaning |
|---|---|---|---|
| `enabled` | yes/no | `true` | Switch the playground on or off. |
| `target` | id | none | Id of the machine on which the local model may run commands. Not set = off. |
| `key_dir` | path | `playground` in `paths.data_dir` | Folder with the SSH key for the playground. Variable: `STEWARD_PLAYGROUND` |

## Developer tools

### Section forgejo

| Key | Type | Default | Meaning |
|---|---|---|---|
| `enabled` | yes/no | `true` | Switch the issue tracker on or off. |
| `url` | web address | none | Address of the Forgejo server. Not set = no buttons. Variable: `STEWARD_FORGEJO_URL` |
| `token_credential` | text | `forgejo-token` | Name of the credential with the access token. |
| `ca_file` | path | none | Certificate of your own certificate authority, when the system does not know it. Variable: `STEWARD_FORGEJO_CA` |
| `allow_insecure` | yes/no | `false` | Accept an `http://` address without a warning. |
| `repos` | list of `owner/name` | empty | Repositories that users can choose, as `owner/name`. Empty = no buttons. |
| `default_repo` | `owner/name` | the first of `repos` | Repository that is selected first. Must be in `repos`. |

### Section repo_view

| Key | Type | Default | Meaning |
|---|---|---|---|
| `dirs` | list of paths | empty | Git folders whose changes an administrator can view. They must lie inside `paths.file_view_roots`, and each one must be the top folder of its repository. Variable: `STEWARD_REPO_VIEW_DIRS` |

### Section gemini_review

| Key | Type | Default | Meaning |
|---|---|---|---|
| `enabled` | yes/no | `true` | Switch the review of work plans on or off. |
| `command` | path | none | Program that sends a plan for review. Not set = no button. |
| `rounds_max` | 1–1,000 | `5` | Most rounds per series. |
| `claude_model` | text | `opus` | Claude model that applies the remarks. |
| `claude_effort` | `low`, `medium`, `high`, `xhigh`, `max` | `medium` | Effort of that model. |
| `claude_token_cap` | 1,000–100,000,000 | `400000` | Most tokens per series. |
| `claude_timeout` | 1–86,400 | `600` | Longest time per Claude step, in seconds. |
| `review_timeout` | 1–86,400 | `1140` | Longest time per review call, in seconds. |
| `keep_rounds` | 1–1,000 | `20` | Rounds kept per plan. |
| `series_per_hour` | 1–1,000 | `6` | Most series per hour. |
| `size_margin` | fraction 0–1 | `0.5` | Largest part by which a plan may grow or shrink in one round. |

### Section code_review

| Key | Type | Default | Meaning |
|---|---|---|---|
| `enabled` | yes/no | `true` | Switch the code review on or off. |
| `command` | path | none | Program that sends code for review. Not set = off. |
| `scrub_command` | path | `/usr/local/bin/plan-opschonen` | Program that looks for secrets before anything is sent. |
| `data_dir` | path | `code-review` in `paths.data_dir` | Folder with the reviews. |
| `claude_model` | text | `opus` | Claude model that judges the findings. |
| `claude_effort` | `low`, `medium`, `high`, `xhigh`, `max` | `medium` | Effort of that model. |
| `claude_timeout` | 1–86,400 | `600` | Longest time per Claude step, in seconds. |
| `claude_token_cap` | 1,000–100,000,000 | `300000` | Most tokens per review. |
| `review_timeout` | 1–86,400 | `1140` | Longest time per review call, in seconds. |
| `call_bytes` | 1,024–10,485,760 | `122880` | Most bytes of code per call. |
| `calls_max` | 1–1,000 | `6` | Most calls per review. |
| `tickets_max` | 1–1,000 | `15` | Most new issues per review. |
| `triage_batch` | 1–1,000 | `10` | Findings that Claude judges in one step. |
| `scan_parallel` | 1–50 | `3` | Local scans at the same time. |
| `triage_parallel` | 1–50 | `2` | Claude steps at the same time. |
| `reviews_per_day` | 1–1,000 | `3` | Most reviews per day. |
| `keep_reviews` | 1–1,000 | `20` | Reviews kept per project. |

### Sections code_review.project

Make one section per project: `[code_review.project.website]`. A project stays inactive until an administrator allows it once on the page **Code review**.

| Key | Type | Default | Meaning |
|---|---|---|---|
| `label` | name | none | Name on the screen. |
| `enabled` | yes/no | `true` | Switch the project on or off. |
| `path` | path | none | Folder with the code. |
| `source` | `git`, `copy` | `git` | `git`: compare commits. `copy`: compare saved copies. |
| `copies_dir` | path | none | Folder with the saved copies, for `copy`. |
| `forgejo_repo` | `owner/name` | none | Repository for the issues, as `owner/name`. |
| `forgejo_repo_private_checked` | text | none | Date on which you checked that the repository is private. Without it, no issues are made. |
| `exclude` | list of texts | empty | Extra file patterns to leave out. |
| `extensions` | list of texts | empty | File types to include. Empty = the built-in list. |

### Programs for the reviews

The programs in `gemini_review.command` and `code_review.command` send the text to Gemini with your own account. Steward does not install them. The source on GitHub has working examples with instructions in `deploy/examples/harness/gemini`; you can use those or make your own. Without them, the buttons stay hidden.

> **Warning:** What you send goes to Google. Read the terms of your Gemini account first, use it for yourself only, and turn off **Enable Telemetry** in the settings of the Gemini program if Google may not use your text to improve its products.

- A plan review runs `<command> --out <file> <input file>`. The first line of the output file is `VERDICT: READY` or `VERDICT: CHANGES-NEEDED`, followed by the findings.
- A code review first runs `scrub_command`, which looks for secrets in the code and masks them. Then it runs `<command> --out <file> <input file>`; this program writes its findings as JSON. The exact form is in `lib/code-review.js` and the folder `lib/code-review` of the program.

## Claude's extra tools and access from outside

### Section prompts

| Key | Type | Default | Meaning |
|---|---|---|---|
| `instructions_dir` | path | `instructions.d` in the configuration folder | Folder with your own instructions. See [Your own instructions](14-configuration-reference.md#your-own-instructions). |

### Section offer_file

| Key | Type | Default | Meaning |
|---|---|---|---|
| `roots` | list of paths | empty: `paths.workdir` | Folders from which Claude may offer files for download. |
| `max_mb` | 1–4,096 | `200` | Largest file that Claude may offer, in MB. |

### Section browser_tool

| Key | Type | Default | Meaning |
|---|---|---|---|
| `enabled` | yes/no | `false` | Give Claude a web browser. |
| `command` | path | none | The installed MCP server for the browser. It must exist and be executable. |
| `args` | list of texts | empty | Arguments for that program. |
| `allow_actions` | yes/no | `false` | `false`: only open pages, read them and take screenshots. `true`: also click, type and run code. |

### Section account_connectors

| Key | Type | Default | Meaning |
|---|---|---|---|
| `server_urls` | list of texts | empty | Connectors of the signed-in Claude account that chats may use, by the address of their MCP server; `*` is a wildcard. Empty: no connectors. Every action still asks for approval. Example: `https://drivemcp.googleapis.com/*` for Google Drive. |

### Section api_keys

| Key | Type | Default | Meaning |
|---|---|---|---|
| `enabled` | yes/no | `false` | Allow other systems to start a chat with an API key. Variable: `STEWARD_API_KEYS` |
| `rate_per_minute` | 1–6,000 | `30` | Most calls per key per minute. |

An administrator makes the keys in [Settings](08-settings.md).

## Machines: targets.toml

A *target* is a machine that Claude may work on. Steward uses this list to recognise the machine in a command, so that the permission window can say **On machine: NAS**. Make one section per machine: `[target.nas]`. The word after the dot is the id. The order in the file is the order on the screen.

| Key | Type | Default | Meaning |
|---|---|---|---|
| `name` | name | **required** | Name in permission windows, rules and work plans. Rules store this name, so keep it. |
| `kind` | `host`, `vm`, `ct`, `workstation`, `appliance` | `host` | Type of machine. |
| `enabled` | yes/no | `true` | `false`: Steward still recognises the machine, but makes no connection of its own to it. |
| `guest_id` | whole number | none | Number of the guest on the virtualisation host. |
| `addresses` | list of IP addresses | empty | IP addresses. |
| `hostnames` | list of host names | empty | Host names without domain. The endings in `network.domains` are added. |
| `fqdns` | list of host names | empty | Names that count only in full, with their domain. |
| `ports` | list of ports | empty | Port numbers that point to this machine when they appear in a command. |
| `commands` | list of texts | empty | Commands that act on this machine, for example `pct`. |
| `words` | list of texts | empty | Other words that point to this machine. |
| `script_words` | list of texts | empty | Words in the name of a script that point to this machine. |
| `read_only_commands` | list of texts | empty | Commands on this machine that only read. |
| `serial_devices` | list of paths | empty | Serial ports that lead to this machine. |
| `tmux_sessions` | list of texts | empty | Terminal sessions that lead to this machine. |
| `ssh_user` | user name | none | User for Steward's own connections. |
| `identity_file` | path | none | SSH key, when the normal search order does not fit. |
| `fallback.kind` | `proxmox-snapshot`, `files`, `pfsense-config` | none | How Steward makes a rollback point on this machine. |
| `fallback.paths` | list of paths | empty | Files and folders to save, for `files`. |
| `fallback.match_dirs` | list of paths | the parent folders of `fallback.paths` | A path below one of these folders, named in a command, is also saved. |
| `fallback.remote_dir` | path | none | Folder on the machine for the saved copy. |

An address, host name or name may belong to only one machine; the check reports a double one as an error.

The rollback point (`fallback.kind`) is what Steward saves when you choose **Allow + rollback point first**:

| Value | What is saved |
|---|---|
| `proxmox-snapshot` | A snapshot of the guest on a Proxmox host |
| `files` | The files in `fallback.paths`, packed in the folder `fallback.remote_dir` on the machine |
| `pfsense-config` | The configuration file of a pfSense firewall, copied to `paths.backups`. Copies that Steward made and that are older than `retention.fallback_days` (30) days are removed |

When an action changes a guest itself, such as `qm set` or `pct resize`, Steward makes a snapshot of that guest, whatever the `fallback.kind` of the machine that runs the command.

Steward keeps at most `fallback.snapshots_keep` of its snapshots per guest. To remove those older than seven days as well, run this every day as the user `steward`, for example from a systemd timer. A ready example is in `/opt/steward/app/deploy/examples/snapshot-clean-up`:

```bash
ssh root@192.0.2.240 sh -s < /opt/steward/app/bin/snapshots-clean-up.sh
```

Without more words, the script keeps snapshots for 7 days and at most 3 per guest. Other numbers go behind `sh -s`: first `today`, then the days (1–90) and the number per guest (1–20). For example, for 14 days and 5 snapshots:

```bash
ssh root@192.0.2.240 sh -s today 14 5 < /opt/steward/app/bin/snapshots-clean-up.sh
```

A rollback point is not a backup: a snapshot is on the same disk as the guest.

### MCP servers

An *MCP server* is a program that gives Claude extra tools. With a section `[mcp_server.<name>]` you tell Steward when Claude needs it. Use the same name as in the configuration of Claude Code.

| Key | Type | Default | Meaning |
|---|---|---|---|
| `target` | id | none | Machine that the MCP server works on. |
| `pattern` | pattern | **required** | Pattern on your message. A match means that Claude needs this server. `{self.ct_id}` is replaced by your own guest number. |
| `readonly_tool_pattern` | pattern | none | Pattern on the tool name. Matching tools only read and are allowed as reading. |
| `description` | text | none | What the server is for, in a few words. Helps the automatic model choice. |

### SSH keys

Steward looks for the key of a machine in this order, and takes the first that exists. `<id>` is the id of the target; `<purpose>` is `fallback`, `backup` or `local`.

1. the environment variable `STEWARD_SSH_KEY_<ID>_<PURPOSE>`
2. `~/.ssh/id_ed25519_<id>_<purpose>`
3. the environment variable `STEWARD_SSH_KEY_<ID>`
4. `identity_file` of the target
5. the key in the machine list
6. `~/.ssh/id_ed25519_<id>`
7. the key that `~/.ssh/config` names for the machine, else the default key of SSH

Steward takes only the key and the port from `~/.ssh/config`, so a short name (alias) from that file does not work as an address.

A separate key per purpose lets you limit on the other machine what that key can do.

## Credentials

Passwords and tokens never go in a TOML file. A key that ends in `credential` contains only the *name* of a file. To add a secret:

1. Put the secret in a file that only root can read:

   ```bash
   install -m 0600 /dev/null /etc/steward/credentials/ntfy-token
   nano /etc/steward/credentials/ntfy-token
   ```

2. Give it to the service with a drop-in for systemd, for example `/etc/systemd/system/steward.service.d/credentials.conf`:

   ```ini
   [Service]
   LoadCredential=ntfy-token:/etc/steward/credentials/ntfy-token
   ```

3. Load the change and restart calmly:

   ```bash
   systemctl daemon-reload
   steward restart
   ```

A name may contain letters, digits, `.`, `_` and `-`, at most 64 characters. The service sees only the credentials with a `LoadCredential=` line. If a secret changes, change the file and restart.

> **Note:** Do not add a `LoadCredential=` line for a file that does not exist yet: the service then does not start.

## Your own instructions

Put text files in `/etc/steward/instructions.d` to tell Claude about your site. The name decides who reads the file:

| Name | Used for |
|---|---|
| `10-network.md` (number, dash, name) | Added to the instructions of every Claude chat |
| `local-10-network.md` | Added to the instructions of the local model |
| `health-report.md` | The task text of the template **Weekly health report** |

Other files are ignored. Keep the text short, because it counts in every chat.

## The file env

`/etc/steward/env` holds a few settings that are needed before the configuration is read. Each line is `NAME=value`.

| Name | Meaning |
|---|---|
| `STEWARD_NODE` | Path of the Node.js program, for example `/opt/node/bin/node`. The installer fills this in |
| `STEWARD_USER` | User that runs the application code for the command `steward`. Default `steward` |
| `STEWARD_CHANGE_LOG` | File for the change log helper. Default `/var/lib/steward/change-log.md` |
| `STEWARD_LEVER_KEEP` | How many copies of the program `steward-lever` keeps: 2–50. Default `5` |

You can also put the environment variables from the tables above in this file. They win over all TOML files, so prefer a drop-in in `conf.d`. The command `steward config` does not read this file, so it does not show them.

### Declare the machine of a script

If a script of your own always works on another machine, Steward cannot see that from its name. Add a line near the top of the script (within the first 30 lines) with a command that shows the target:

```bash
#!/bin/sh
# steward-target: ssh steward@192.0.2.10
```

The line counts only when the script belongs to root and nobody else can change it. Variables in the line are filled in from the files in `paths.target_vars`. A change to one of those files always asks for permission.

## Worked examples

### Add a machine

You want Claude to look after the NAS at 192.0.2.10.

1. Make a key for the service user and put the public key on the NAS:

   ```bash
   su - steward
   ssh-keygen -t ed25519 -f ~/.ssh/id_ed25519_nas -N ""
   ssh-copy-id -i ~/.ssh/id_ed25519_nas.pub steward@192.0.2.10
   exit
   ```

2. Add the machine to `/etc/steward/targets.toml`:

   ```toml
   [target.nas]
   name = "NAS"
   kind = "host"
   addresses = ["192.0.2.10"]
   hostnames = ["nas"]
   ssh_user = "steward"
   fallback.kind = "files"
   fallback.paths = ["/etc/exports", "/etc/samba/smb.conf"]
   fallback.remote_dir = "/var/backups/steward-fallback"
   ```

3. Check and restart:

   ```bash
   steward config check
   steward restart
   ```

4. Test it: ask in a chat on level **Strict** "Show the free space on the NAS". The permission window must name **NAS** as the machine.

> **Tip:** Give Claude's user on the other machine only the rights it needs. The permission window is a check by a person, not a replacement for limited rights.

### Allow a VPN network

Telephones outside the house come in through a VPN with addresses in 198.51.100.0/24. Make `/etc/steward/conf.d/20-vpn.toml`:

```toml
[network]
vpn_cidrs = ["198.51.100.0/24"]
vpn_name = "VPN"
```

Check, restart, and open Steward over the VPN. Also open port 443 from the VPN to the Steward machine in your firewall. Under **Settings** you can choose a shorter sign-in period for the VPN. A session belongs to the network on which it began, so expect to sign in again when you switch from the home network to the VPN.

### Add a notification channel

You want messages through your own ntfy server. Make `/etc/steward/conf.d/30-phone.toml`:

```toml
[notify.channels.phone]
enabled = true
preset = "ntfy"
url = "https://ntfy.example.lan/steward"
credential = "ntfy-token"
kinds = ["permission", "plan", "error"]
```

Then add the secret as described under [Credentials](14-configuration-reference.md#credentials), run `steward config check` and restart. Finally, send a test from the browser; see [Notifications and scheduled tasks](09-notifications-and-scheduled-tasks.md).

> **Note:** `steward config check` does not tell you that the secret of a channel is missing. The test message does.
