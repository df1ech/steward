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

> **As is, without support.** Steward is shared as it is: no support, no warranty and no promises. Bug reports are
> welcome and will be looked at. See [Support and warranty](#support-and-warranty).

What it gives you:

- **Chats** with model choice (or automatic choice per message), attachments, search, export, rewind and forks.
- **Permission per action**: levels *plan* / *strict* / *read-only free* / *everything free*, per-machine rules
  ("free" or "read-only" on one machine), fixed rules for all chats, an emergency brake, and rollback points
  (snapshot or file copy) before risky changes on known machines.
- **Work plans**: a Markdown plan with items, dependencies and machines; Steward runs the items as sub-chats, in
  parallel where allowed, watches session and weekly limits, and can run
  unattended once an administrator allows it.
- **Terminal tab**: the Claude Code terminal session (tmux + ttyd) in the browser, for admins.
- **Manual**: built in as **Help** in the ☰ menu, with search; also as [PDF](docs/manual/steward-manual.pdf) and as
  Markdown in [docs/manual](docs/manual/README.md).
- **Sign-in**: one user by default, more (roles admin and user) with an API key; password plus passkey (WebAuthn), sessions bound to the network they began on.
- Optional: nightly backup to another machine, a local model via llama-server, push notifications, Home Assistant
  notifications, "Report bug" / "Request feature" buttons that file issues in a Forgejo instance.

Steward is written for one operator and a handful of machines. It is not a multi-tenant service, and not meant to be
reachable from the internet: use a VPN from outside.

Steward is an independent project. It is not made, endorsed or supported by Anthropic.

## Claude account

Steward does not include Claude Code or access to Claude. It starts the unmodified Claude Code CLI that you install, with
your own login or API key; that use falls under your own agreement with Anthropic and is billed to you.

- You sign in with the CLI itself, never through a Steward page: `claude auth login` for a subscription,
  `claude auth login --console` for API billing. An `ANTHROPIC_API_KEY` in `/etc/steward/env` also works; the CLI then uses
  that key, and the commands Claude runs can read it.
- **One user by default.** Everybody on a Steward works through that one login, and a Claude subscription is meant for the
  person who bought it. For more users, sign in with API billing first, check Anthropic's
  [terms for Claude Code](https://code.claude.com/docs/en/legal-and-compliance) (they can change), and then set
  `auth.multi_user = true`. Steward does not check which login you use.
- Steward can ask Anthropic how much of your usage limits is left, with the login of the CLI. This is **off by default**:
  Steward then sends that request itself, not Claude Code, and Anthropic's terms limit the use of a subscription login and
  automated access. Read them first; `limits.usage_fetch = true` turns it on. Without it, usage is taken from what the CLI
  reports during a turn.

What goes to Anthropic and to other services is listed in [What leaves your network](docs/manual/chapters/01-introduction.md#what-leaves-your-network).

## Requirements

- A machine, virtual machine or container with Linux and systemd, on `x86_64` or `aarch64`. The installer works on the Debian,
  Red Hat, Arch and openSUSE families, see [Distributions](#distributions); elsewhere you can install by hand. Steward is
  developed on Debian in a Proxmox container.
- A Claude subscription or an API key, see [Claude account](#claude-account).
- To use Steward from other devices as well: a fixed host name, such as `steward.example.lan`, and a certificate. Passkeys need
  HTTPS and a name, not an IP address. On one computer you need neither, see [On one computer](#on-one-computer).

The installer adds what is missing: Node.js 24 or newer, a certificate, and `tmux` with
[ttyd](https://github.com/tsl0922/ttyd) for the terminal tab. It does **not** install Claude Code: that is a program of
Anthropic with its own terms. You install it yourself, for the OS user that runs Steward (`~/.local/bin/claude`); the
installer shows the command and waits for you.

## Installation

### On one computer

You can run Steward on the computer you sit at. You do not need a server, a domain name, DNS or a certificate: only one of the
[supported distributions](#distributions) and a Claude account.

1. Get the source of Steward ([The installer](#the-installer) shows how), open a terminal in that folder and start the
   installer:

   ```bash
   sudo ./install.sh
   ```

2. The first question is where you will use Steward. Press Enter for choice 1, **Only on this computer**. Then choose a name and
   a password for yourself, and type `y` to start.
3. The installer asks you to install Claude Code. Open a second terminal, run this command, and press Enter in the first one:

   ```bash
   sudo -iu steward bash -c 'curl -fsSL https://claude.ai/install.sh | bash'
   ```

   Then sign in to Claude when the installer asks for it. You can also do both later:

   ```bash
   sudo -iu steward /home/steward/.local/bin/claude auth login
   ```

4. Open <http://localhost:8420> in the browser on this computer, sign in with your name and password, and choose **Create
   passkey**. Do this within 60 minutes. If you are later than that, open the registration again (`alice` is your own name):

   ```bash
   sudo steward user passkey-enroll alice
   ```

**What does not work this way:** other devices. A phone, a tablet or another computer cannot open this Steward, because a
browser only allows passkeys over HTTPS or on the computer itself. Steward therefore refuses to listen on any other address
without a certificate. Other programs on this computer that you open as `localhost` in the same browser share its cookies, so
only open ones you trust.

### Distributions

The installer recognises the family from `ID` and `ID_LIKE` in `/etc/os-release`; a derivative is judged by the release it is
based on. On any other system it stops before it changes anything.

| Family | Needed | Tested (install, repair, upgrade, delivery, uninstall) | Expected to work, not tested |
|---|---|---|---|
| Debian | Debian 12+, Ubuntu 22.04+ | Debian 12 and 13, Ubuntu 22.04 and 24.04, Linux Mint 22.3 | Raspberry Pi OS 64-bit, LMDE, Pop!_OS |
| Red Hat | Fedora 41+, RHEL and rebuilds 9+ | Fedora 44, Rocky Linux 9 and 10, AlmaLinux 9 | RHEL, CentOS Stream, Oracle Linux, Nobara |
| Arch | rolling | Arch Linux, CachyOS (December 2026) | Manjaro, EndeavourOS |
| openSUSE | Leap 15.6+, Tumbleweed | Leap 15.6 and 16.0, Tumbleweed (December 2026) | SLES 15.6+ |

- **How this was tested**: in fresh Proxmox containers on `x86_64`, and for SELinux in virtual machines with Fedora 44 and Rocky
  Linux 9 in enforcing mode. `aarch64` was not tested. A certificate from Let's Encrypt was not requested on any of them; only the
  certbot package and its renewal timer were checked.
- **CI** runs the automated tests on Ubuntu only. It does not run a whole installation on any distribution.
- **SELinux** stays as it is: the installer gives what it installed the standard labels of those places.
- **RHEL, Rocky and AlmaLinux** have certbot only in the EPEL repository. With `--tls certbot` the installer asks before it
  enables EPEL; unattended, add `--epel`.
- **Arch and derivatives** support no partial upgrade. When packages are missing, the installer upgrades the whole system
  along with them, and says so in the plan. In an unprivileged container, `pacman` itself may stop on "Landlock is not
  supported": add `DisableSandbox` under `[options]` in `/etc/pacman.conf`.
- **firewalld or ufw**: the installer changes no firewall; its closing text gives the commands.
- Not supported: Alpine (no systemd), NixOS, and read-only systems such as Fedora Silverblue or openSUSE MicroOS.

### Which certificate do I need?

| Where you use Steward | Choice in the installer | Option | What you do for it |
|---|---|---|---|
| Only on this computer | 1 | `--tls none` | Nothing. The address is `http://localhost:8420` |
| Only on this computer, but with HTTPS | 2, with the name `steward.localhost` | `--tls local` | Import one file in your browser |
| Also on a phone or other devices at home | 2 | `--tls local` | Give the machine a name in your DNS, and import one file on every device: the installer makes a self-signed certificate |
| Under a public name | 3 | `--tls certbot` | Own the domain, and open port 80 to the internet for Let's Encrypt |
| You already have a certificate | 4 | `--tls files` | Name the certificate and its key |

You can change your mind later. Run the installer again with another choice, for example:

```bash
sudo ./install.sh --tls local --host steward.example.lan
```

The name then changes, and a passkey belongs to one name, so everybody registers a new passkey. The installer shows the commands
for that.

### The installer

The installer does everything: packages, Node.js, the OS user, Claude
Code, configuration, certificate, service, terminal tab and the first admin. Clone the repository and run it (a fresh
system may not have `git` yet: `sudo apt install git`, `sudo dnf install git`, `sudo pacman -Syu git` or
`sudo zypper install git`):

```bash
git clone https://github.com/df1ech/steward.git steward
cd steward
sudo ./install.sh
```

It asks a few questions, shows a plan and changes nothing before you agree; `--dry-run` only shows the plan. At the end it
lists what is left for you; which steps those are depends on your choice.

- **Certificate**: `--tls local` makes a self-signed certificate, with an authority on this machine that is valid for this one
  name only (import `/etc/steward/tls/ca/ca.pem` on your devices; `steward-cert.timer` renews the certificate itself). `--tls
  files --cert … --key …` takes your own. Another ACME client can call `deploy/steward-cert` as its renewal hook.
- **Unattended**: `sudo ./install.sh --yes --tls none --admin alice --password-file ~/steward-password` for one computer, or with
  `--host steward.example.lan --tls local` instead of `--tls none`;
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

## Support and warranty

Steward is a spare-time project, shared **as is**. Use it at your own risk.

- **No support.** Do not expect help with installing, configuring or using it, or an answer to questions.
- **Bugs may be reported** as an issue on GitHub. Reports will be looked at, but there is no promise of an answer, a fix or a
  date. Vulnerabilities go through [SECURITY.md](SECURITY.md), not through an issue.
- **No warranty and no liability**, to the extent the law allows: see sections 15 to 17 of the [licence](LICENSE). That includes
  damage to your machines, loss of data, and costs of your Claude account.
- **No claims.** Nothing here, nor an earlier answer or fix, entitles you to support, updates, new features or continued
  development. Features can change or disappear, and the project can stop at any time.

This takes nothing away from the rights the licence gives you.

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
