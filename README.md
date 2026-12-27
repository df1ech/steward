# Steward

[Documentation](docs/README.md) · [Changelog](CHANGELOG.md) · [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md)

A self-hosted web interface for [Claude Code](https://docs.anthropic.com/en/docs/claude-code) on one Linux machine
that looks after a small network or homelab. You chat with Claude in the browser (also on a phone), and **every
action Claude wants to take** (a shell command, a file write, an SSH call to another machine) is judged by Steward
first: allowed by the level and rules you set for that chat, or shown to you in a permission window that names the
machine it would touch.

> **AI-written software.** Steward's code and documentation were written almost entirely by AI (Claude, through
> Claude Code), directed by one person. It has not had an independent human code review or security audit. It runs
> commands on your machines: read the code and judge the risk before you use it.

What it gives you:

- **Chats** with model choice (or automatic choice per message), attachments, search, export, rewind and forks.
- **Permission per action**: levels *plan* / *strict* / *read-only free* / *everything free*, per-machine rules
  ("free" or "read-only" on one machine), fixed rules for all chats, an emergency brake, and rollback points
  (snapshot or file copy) before risky changes on known machines.
- **Work plans**: a Markdown plan with items, dependencies and machines; Steward runs the items as sub-chats, in
  parallel where allowed, watches session and weekly limits, and can run unattended.
- **Terminal tab**: the Claude Code terminal session (tmux + ttyd) in the browser, for admins.
- **Manual**: built in as **Help** in the ☰ menu, with search; also as [PDF](docs/manual/steward-manual.pdf) and as
  Markdown in [docs/manual](docs/manual/README.md).
- **Users and roles**: admin and user, password plus passkey (WebAuthn), sessions bound to the network they began on.
- Optional: nightly backup to another machine, a local model via llama-server, push notifications, Home Assistant
  notifications, "Report bug" / "Request feature" buttons that file issues in a Forgejo instance.

Steward is written for one operator and a handful of machines. It is not a multi-tenant service, and not meant to be
reachable from the internet: use a VPN from outside.

Steward is an independent project. It is not made, endorsed or supported by Anthropic.

## Claude account

Steward does not include Claude Code or access to Claude. It starts the unmodified Claude Code CLI that you install, with
your own login or API key; that use falls under your own agreement with Anthropic and is billed to you.

- You sign in with the CLI itself, never through a Steward page.
- Every Steward user works through that one login. A Claude subscription is meant for the person who bought it: with other
  people on the same Steward, use an API key and check Anthropic's
  [terms for Claude Code](https://code.claude.com/docs/en/legal-and-compliance). They can change.
- To show your usage, Steward asks Anthropic for it with the login of the CLI. `limits.usage_fetch = false` turns that off.

What goes to Anthropic and to other services is listed in [What leaves your network](docs/manual/chapters/01-introduction.md#what-leaves-your-network).

## Requirements

- A machine, virtual machine or container with Linux and systemd. The installer needs Debian 12 or newer, or Ubuntu 22.04 or
  newer, on `x86_64` or `aarch64`; elsewhere you can install by hand. Steward is developed on Debian in a Proxmox container.
- A Claude subscription or an API key, see [Claude account](#claude-account).
- A fixed host name for the browser, such as `steward.example.lan`. Passkeys need HTTPS and a name, not an IP address.

The installer adds what is missing: Node.js 24 or newer, Claude Code for the OS user that runs Steward
(`~/.local/bin/claude`), a certificate, and `tmux` with [ttyd](https://github.com/tsl0922/ttyd) for the terminal tab.

## Installation

The installer does everything: packages, Node.js, the OS user, Claude
Code, configuration, certificate, service, terminal tab and the first admin. Clone the repository and run it (a fresh
system may not have `git` yet: `sudo apt install git`):

```bash
git clone https://github.com/df1ech/steward.git steward
cd steward
sudo ./install.sh
```

It asks a few questions, shows a plan and changes nothing before you agree; `--dry-run` only shows the plan. At the end it
lists what is left for you: DNS, trusting the certificate, signing in to Claude and registering a passkey.

- **Certificate**: `--tls local` makes an authority on this machine that is valid for this one name only (import its
  `ca.pem` on your devices; `steward-cert.timer` renews the certificate itself), `--tls certbot` uses Let's Encrypt,
  `--tls files --cert … --key …` takes your own. Another ACME client can call `deploy/steward-cert` as its renewal hook.
- **Unattended**: `sudo ./install.sh --yes --host steward.example.lan --admin alice --password-file ~/steward-password`;
  remove that file afterwards. `./install.sh --help` has every option.
- **Upgrade or repair**: run the installer of the newer source tree. Configuration, data and files you changed by hand
  stay; when the new version does not start, the previous one comes back with its database.
- **Remove**: `sudo ./install.sh --uninstall` keeps configuration and data, `--purge` removes those too.

The installer does not touch a manual install, and it does not change your firewall. Every question, option and message is
explained in [Installation](docs/manual/chapters/13-installation.md).

### Afterwards

- **By hand**, for another distribution or to do each step yourself: [Install by hand](docs/manual/chapters/13-installation.md#install-by-hand).
  The example unit `deploy/steward.service` joins the group `ssl-cert` to read the certificate; the group comes with the
  package `ssl-cert`, and without it the service does not start (install the package, or remove `SupplementaryGroups=`).
- **Optional parts** (more machines, backup target, notifications, voice, local model, issue tracker):
  [Optional parts](docs/manual/chapters/13-installation.md#optional-parts).
- **Update, back up, restore, recover, remove**: [Maintenance and recovery](docs/manual/chapters/15-maintenance-and-recovery.md). `steward`
  without arguments lists every management command.

## Configuration

Nothing site-specific is in the code. All settings are TOML files in `/etc/steward`, which the service can read but not change;
secrets are systemd credentials and never in the TOML. The installer writes a short `steward.toml`; every other setting has
its default. An unknown key or a wrong value stops the server with a message that names the file and the key.

```bash
sudo steward config check
sudo steward config show
```

Every setting is explained in the [Configuration reference](docs/manual/chapters/14-configuration-reference.md); complete examples are
`deploy/config/steward.example.toml` and `deploy/config/targets.example.toml`.

By default the program is in `/opt/steward/app` (owned by root) and the data in `/var/lib/steward`.

## The harness around it

[deploy/examples/harness/](deploy/examples/harness/README.md) holds a part of the tools, working rules and skills I use
around Steward. Use them as they are or as an example to build your own.

## Security model

Steward drives an agent that can run commands on your machines, so it is built to fail closed.

- **Least privilege.** The service runs as its own unprivileged OS user under a hardened systemd unit. Root actions
  go only through `sudo -n` for the exact commands in `deploy/sudoers.steward` (absolute paths, no shells). The app
  folder belongs to root; a code change is delivered through a root helper that checks the version, the lock file,
  syntax, imports, file types and ownership, makes a backup and restarts calmly.
- **Who can reach it.** Only loopback and the networks in `network.lan_cidrs` / `network.vpn_cidrs` get an answer;
  Steward expects no proxy in front of it, so the socket address is the client address.
- **Login.** Password (scrypt) plus passkey (WebAuthn). A session is bound to the network it began on, and every new
  browser window can be made to ask for the passkey again. Repeated failures from one address are blocked for a while,
  also when they arrive at the same moment. The passkey step gives a new session token. A session ends at most 30 days
  after the login; a page that is only open does not extend it. Turning MFA on logs everyone out.
- **Requests.** Every state-changing request needs the exact Origin; the terminal websocket checks Origin, session,
  window and role before a byte reaches ttyd. Responses carry a strict Content-Security-Policy. A submitted HTML form
  never writes anything.
- **API keys** (off by default) start a chat or a scheduled task as their owner, at Strict or Reading free. A key, and a
  chat it opened, reaches only what that key opened, not the other chats of the owner. Chats that come out of such a chat
  keep that limit; only a fork, which its owner makes, does not.
- **Git in a folder that is not trusted** runs with the options in `lib/git-safe.js`: nothing the repo's own config names
  (filters, hooks, pager, external diff, signature check) is started.
- **Answers are untrusted text.** Markdown from the model, a plan or a review becomes HTML in one place
  (`public/js/safe-html.js`) with an allowlist: no forms, buttons, ids or classes, so an answer cannot imitate or replace
  a part of the page.
- **Roles.** `admin` may do everything; `user` cannot change settings, users, memory, rules that free a machine, or
  open the terminal or use the local model, and sees only their own chats. The role check runs on the matched route pattern, so an encoded
  URL cannot slip past it, and admin handlers check the role a second time.
- **Every action is judged.** Claude Code asks Steward (over a local socket owned by the service) before each tool
  call. The level and rules of the chat decide; anything else opens a permission window. An unknown or uncertain
  target (an internet host, a variable, a script) never gets a rule. An interruption ("stop", "wait", …) during a turn
  is an emergency brake: it stops the running turn at once, and Claude is told to report and wait for a go.
- **Secrets.** Secrets are never stored in the config or the database: they are systemd credentials referenced by
  name. The file viewer only shows files below configured roots and never key files, credentials, transcripts and other raw
  output of Claude Code, or the data folder. Exports, bug reports, notifications, the event history and the server log
  pass through secret masking (`lib/mask.js`): it knows the usual forms of a secret, not every one. A local model can only read an allowlist of
  folders, enforced twice (a hook in the CLI and the permission decision).

Found a vulnerability? Please report it privately, as [SECURITY.md](SECURITY.md) describes, not in a public issue.

## Development

```bash
npm test          # every bin/test-*.mjs, each with its own throwaway data folder
npm run test:fast # without the browser tests
npm run lint      # Biome (installed separately)
```

Tests never touch a live database, `/etc/steward` or the network. See [CONTRIBUTING.md](CONTRIBUTING.md) and
[docs/CODE-STYLE.md](docs/CODE-STYLE.md); how the main parts fit together is in
[docs/architecture/](docs/architecture/README.md).

## License

Copyright (C) 2026 Steward contributors.

Steward is free software under the [GNU Affero General Public License, version 3](LICENSE) (`AGPL-3.0-only`). It comes
without any warranty. In short, and without replacing the licence text:

- You may use, study, change and share it, also commercially.
- Whoever passes on Steward or a changed version does so under this same licence, with the source code.
- Whoever lets others use a **changed** version over a network has to offer those users the source of that version.

Running it for yourself, changed or not, does not oblige you to publish anything.

The ☰ menu has a link **Source code** for every user, next to the version. It leads to `ui.source_url` in `steward.toml`, or else to
`repository` in `package.json`; without either there is no link. If others use your changed version, let it lead to your source.

Bundled and installed software of others: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
