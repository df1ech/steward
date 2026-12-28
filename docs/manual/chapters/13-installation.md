# Installation

This chapter takes you from an empty Linux machine to the first sign-in, and then shows how to add the optional parts. An installer does most of the work; you can also do every step by hand. You can run Steward on the computer you sit at, without a server, a domain name or a certificate: see [On one computer](13-installation.md#on-one-computer). The chapter is meant for the administrator: you need root access and some experience with the command line. Ordinary users only need [Install Steward on your devices](13-installation.md#install-steward-on-your-devices).

## Overview

![The Steward service sits between your browser, Claude Code and your machines. Dashed parts are optional.](../img/13/parts.svg)

- The **Steward service** gives you the web pages. It runs as its own user, `steward`, without administrator rights.
- **Claude Code** is the program of Anthropic that does the work. Steward starts one process for each active chat. Before each action, Claude Code asks Steward whether it is allowed.
- The **data** is in one folder: the database with chats and users, and the attachments.
- The **configuration** and the program files belong to root. A chat can therefore not change its own rules.
- **Root helpers** are small programs for the few jobs that need root, such as a restart. The service may start only those, with fixed arguments.
- **Your machines** are reached over SSH, with keys that you make.

## Requirements

| What | Details |
|---|---|
| Machine | A physical machine, virtual machine or container with Linux and systemd. `x86_64` or `aarch64`. The installer works on the Debian, Red Hat, Arch and openSUSE families: see [Supported distributions](13-installation.md#supported-distributions) |
| Memory and disk | 2 GB of memory or more is advised, and the installer needs 1.5 GB of free space in `/opt`. Every active chat runs its own Claude Code process, so plan several gigabytes if you use work plans with parallel items |
| Claude | A Claude subscription or an API key of your own. You sign in once, for the user `steward` |
| Host name | Only to use Steward from other devices too: a fixed name, for example `steward.example.lan`. An IP address is not enough, because passkeys need a name |
| Certificate | Only to use Steward from other devices too: a TLS certificate for that name that your browsers trust. The installer can make one |
| Internet | The installation downloads from the servers of your distribution, nodejs.org, registry.npmjs.org, claude.ai and, for the terminal, github.com |
| Browser | A current browser that supports passkeys |

Steward also needs Node.js 24 or newer and some packages; the installer adds what is missing. It needs Claude Code as well, a program of Anthropic with its own terms. You install that yourself, with a command that the installer shows.

> **Note:** Steward does not contain Claude Code or access to Claude. It starts the program of Anthropic with your own sign-in, under your own agreement with Anthropic. Everybody who uses this Steward works through that one sign-in, and a subscription is meant for the person who bought it. That is why Steward has one user by default. For more users, use an API key; see [One user or more](11-memory-users-and-claude-configuration.md#one-user-or-more).

> **Warning:** Claude can work on every machine for which you give Steward a key. If other people or other machines depend on it, use a separate machine or container for Steward. Never put it on the internet.

### Supported distributions

| Family | Needed | Tested | Expected to work, not tested |
|---|---|---|---|
| Debian | Debian 12 or newer, Ubuntu 22.04 or newer | Debian 12 and 13; Ubuntu 22.04 and 24.04; Linux Mint 22.3 | Raspberry Pi OS 64-bit, LMDE, Pop!_OS |
| Red Hat | Fedora 41 or newer, RHEL and its rebuilds 9 or newer | Fedora 44; Rocky Linux 9 and 10; AlmaLinux 9 | RHEL, CentOS Stream, Oracle Linux, Nobara |
| Arch | Rolling release | Arch Linux, CachyOS | Manjaro, EndeavourOS |
| openSUSE | Leap 15.6 or newer, Tumbleweed | Leap 15.6 and 16.0; Tumbleweed | SLES 15.6 or newer |

The installer reads `/etc/os-release` and stops on any other system before it changes anything. Alpine, NixOS and read-only systems (Fedora Silverblue, openSUSE MicroOS) are not supported.

- **RHEL, Rocky Linux, AlmaLinux:** certbot comes from the EPEL repository. The installer asks before it enables that; without questions, add `--epel`.
- **Arch:** missing packages are installed together with a full system upgrade, because Arch supports no partial one.
- **SELinux** stays on; installed files get the standard labels of their places.
- **firewalld:** the installer does not change it; the closing text gives the commands.

## On one computer

You can run Steward on the computer you sit at. You do not need a server, a domain name, DNS or a certificate: only one of the [supported distributions](13-installation.md#supported-distributions) and a Claude account.

1. Get the source of Steward as in [Start the installer](13-installation.md#start-the-installer), open a terminal in that folder and start the installer:

   ```bash
   sudo ./install.sh
   ```

2. The first question is where you will use Steward. Press <kbd>Enter</kbd> for choice 1, **Only on this computer**. Then choose a name and a password for yourself, and type `y` to start.
3. The installer asks you to install Claude Code. Open a second terminal, run this command, and press <kbd>Enter</kbd> in the first one:

   ```bash
   sudo -iu steward bash -c 'curl -fsSL https://claude.ai/install.sh | bash'
   ```

   Then sign in to Claude when the installer asks for it. You can also do both later:

   ```bash
   sudo -iu steward /home/steward/.local/bin/claude auth login
   ```

4. Open `http://localhost:8420` in the browser on this computer, sign in with your name and password, and choose **Create passkey**. Do this within 60 minutes. If you are later than that, open the enrolment again (`alice` is your own name):

   ```bash
   sudo steward user passkey-enroll alice
   ```

Always type `localhost` in the address, not the name or the IP address of the computer.

**What does not work this way:** other devices. A phone, a tablet or another computer cannot open this Steward, because a browser allows passkeys only over HTTPS or on the computer itself. Steward therefore refuses to listen on any other address without a certificate. If you want to use other devices later, [run the installer again](13-installation.md#run-the-installer-again) with another choice.

> **Note:** Other programs on this computer that you open as `localhost` in the same browser share its cookies, also on another port. Only open programs that you trust there.

### Which certificate do I need?

| Where you use Steward | Choice in the installer | Option | What you do for it |
|---|---|---|---|
| Only on this computer | 1 | `--tls none` | Nothing. The address is `http://localhost:8420` |
| Only on this computer, but with HTTPS | 2, with the name `steward.localhost` | `--tls local` | Import one file in your browser |
| Also on a phone or other devices at home | 2 | `--tls local` | Give the machine a name in your DNS, and import one file on every device: the installer makes a self-signed certificate |
| Under a public name | 3 | `--tls certbot` | Own the domain, and open port 80 to the internet for Let's Encrypt |
| You already have a certificate | 4 | `--tls files` | Name the certificate and its key |

A name that ends in `.localhost` works only on the computer itself. The installer then asks for no network, and you need no DNS.

### Installer or by hand

| Way | Use it when |
|---|---|
| [The installer](13-installation.md#install-with-the-installer) | The machine runs one of the supported distributions. This is the normal way |
| [By hand](13-installation.md#install-by-hand) | You have another distribution, or want to do each step yourself |

Choose one way and keep to it. The installer does not touch a Steward that was installed by hand.

## Install with the installer

### Start the installer

Get the source of Steward, and start the installer in that folder as root. A fresh system may not have `git` yet; install it with the package manager of your distribution, for example `sudo apt install git` or `sudo dnf install git`.

```bash
git clone https://github.com/df1ech/steward.git steward
cd steward
sudo ./install.sh
```

If you have an archive instead of a repository, unpack it and start `install.sh` in the new folder. To look first, add `--dry-run`: the installer then checks the machine and shows the plan, and changes nothing. In that case it asks nothing either, so say where you will use Steward. For one computer:

```bash
sudo ./install.sh --dry-run --tls none
```

For other devices too, give at least the name:

```bash
sudo ./install.sh --dry-run --host steward.example.lan
```

### The questions

The value between square brackets is what you get with <kbd>Enter</kbd>. The installer asks only what belongs to your first answer.

| Question | What to answer |
|---|---|
| **Where will you use Steward?** | `1` to `4`; see the table below. <kbd>Enter</kbd> gives 1, only on this computer |
| **Name the browser will use** | Not with choice 1. The full host name, for example `steward.example.lan`. Choose it with care: passkeys belong to this name |
| **HTTPS port** | Not with choice 1. Normally `443` |
| **Another port** | Only when another program uses the port: choose a free one |
| **Networks that may reach Steward, separated by commas** | Not with choice 1. Your home network, for example `192.0.2.0/24`. The installer proposes the network of this machine when that is a private network. Other addresses get no access |
| **Name of the first admin** | The user name of the first administrator, for example `alice` |
| **Password for …** | At least 8 characters (by default), typed twice |

| Choice | What it does | What you need |
|---|---|---|
| 1, only on this computer (`none`) | Uses no certificate. Steward answers only this computer, at `http://localhost:8420` | Nothing |
| 2, also on other devices at home (`local`) | Makes a small certificate authority on this machine, only for this one name | You import one certificate on every device that uses Steward |
| 3, under a public name (`certbot`) | Gets a certificate from Let's Encrypt. The installer also asks for your e-mail address | The name must be public, and port 80 of this machine must be reachable from the internet, also for each renewal |
| 4, with your own certificate (`files`) | Uses a certificate that you already have. The installer asks for the file with the certificate and its chain, and for the file with the private key | The key must have no passphrase, and the certificate must be valid for the name |

If you want to use Steward on your phone too, and only at home, choice 2 is the simplest.

Then you see the plan. With choice 2 it looks like this:

```text
==> Plan
  Install Steward 2.05
  Address       https://steward.example.lan
  Reachable by  192.0.2.0/24 (and this machine)
  Certificate   self-signed, made on this machine
  Admin         alice
  Terminal tab  yes
  Folders       /opt/steward/app, /etc/steward, /var/lib/steward, /home/steward
  Also: system packages, Node.js 24 if missing, systemd units, limited sudo rules
  Not: Claude Code. You install that yourself; the installer shows the command of Anthropic at the end
```

Until you answer **Go on?** with `y`, nothing is changed.

### What the installer does

It installs the missing packages, makes the user `steward`, and puts Node.js, the program, the configuration, the certificate, the commands and the services in place. Then it makes the first administrator, starts Steward and waits until it answers.

At the end it asks you to install Claude Code. Open a second terminal on the machine, run the command that you see, and press Enter in the installer. Type `l` to do it later. After that, it can start the sign-in to Claude: it shows a link that you open in a browser.

If a step fails, the installer stops and shows the last lines of the output. The complete output is in `/var/log/steward-install.log`. Solve the cause and start the installer again; it goes on with what is there. The messages are explained in [The installer stops](16-troubleshooting.md#the-installer-stops).

### What you still have to do

The installer ends with a list of what is left. It contains only the items that apply to you:

1. **The name.** Not on one computer. Let your DNS server, or the hosts file of your devices, point the host name to the machine.
2. **The certificate.** With `local`, import the file `/etc/steward/tls/ca/ca.pem` on every device; see [Trust the local certificate authority](13-installation.md#trust-the-local-certificate-authority).
3. **Claude.** If you did not do this during the installation, install Claude Code and sign in:

   ```bash
   sudo -iu steward bash -c 'curl -fsSL https://claude.ai/install.sh | bash'
   sudo -iu steward /home/steward/.local/bin/claude auth login
   ```

4. **The first passkey.** Open Steward, sign in and make a passkey within 60 minutes. See [First sign-in](13-installation.md#first-sign-in). If you are later than that, open the enrolment again:

   ```bash
   sudo steward user passkey-enroll alice
   ```

5. **The firewall.** Not on one computer. The installer does not change your firewall. If `ufw` is on, allow the port of Steward from your network. See [Network and firewall](13-installation.md#network-and-firewall).

Then check the result with [Verify the installation](13-installation.md#verify-the-installation).

### Settings after the installation

The installer writes a short `/etc/steward/steward.toml` with your answers, and an empty `/etc/steward/targets.toml`: Claude then knows only this machine. Add your other machines as in [Add a machine](14-configuration-reference.md#add-a-machine), and the other parts as in [Optional parts](13-installation.md#optional-parts). Examples of every setting are in the folder `/opt/steward/app/deploy/config`; all settings are explained in the [Configuration reference](14-configuration-reference.md).

The installer asks its questions about the name, the port and the networks only once. Change them later in `steward.toml`, and run `steward config check` and `steward restart`. If you change the port, change `server.port` and `server.public_url` together, and also `auth.origin` if it is in the file. The installer writes that line; without it, Steward uses `server.public_url`.

To go from one computer to a certificate, or back, do not change the file yourself but [run the installer again](13-installation.md#run-the-installer-again).

### Install without questions

With `--yes`, the installer asks nothing. Give the options yourself; the installer stops when a necessary one is missing:

```bash
sudo ./install.sh --yes --host steward.example.lan --tls local --admin alice --password-file ~/steward-password
```

For one computer, without a certificate:

```bash
sudo ./install.sh --yes --tls none --admin alice --password-file ~/steward-password
```

The first line of the file `steward-password` is the password of the administrator. Keep that file outside the folder with the source, readable only for you (`chmod 600`), and remove it afterwards.

| Option | Meaning |
|---|---|
| `--tls MODE` | Where you will use Steward: `none`, `local`, `certbot` or `files`. The table in [Which certificate do I need?](13-installation.md#which-certificate-do-i-need) helps you choose. With `--yes`, the default is `local` |
| `--host NAME` | Name that the browser uses. Not with `--tls none` |
| `--port N` | Port. Default 443, or 8420 with `--tls none` |
| `--lan CIDR[,CIDR]` | Networks that may reach Steward. Default: the private network of this machine. Not with `--tls none` or a name that ends in `.localhost` |
| `--cert FILE`, `--key FILE` | With `files`: the certificate with its chain, and the private key |
| `--email ADDRESS` | With `certbot`: address for messages about the certificate |
| `--admin NAME` | First administrator. Default `admin` |
| `--password-file FILE` | File with the password of the first administrator |
| `--epel` | RHEL and its rebuilds with `--tls certbot`: allows the EPEL repository |
| `--no-terminal` | Leaves out the page **Terminal** (`tmux` and `ttyd`) |
| `-y`, `--yes` | Asks nothing |
| `--dry-run` | Shows the plan and changes nothing |
| `--uninstall` | Removes the program; see [Remove Steward](15-maintenance-and-recovery.md#remove-steward) |
| `--purge` | With `--uninstall`: also removes the configuration and all data |
| `-h`, `--help` | Shows the options |

### Run the installer again

You can safely run the installer again:

- from the source of a **newer version**, to update; see [With the installer](15-maintenance-and-recovery.md#with-the-installer);
- from the source of the **same version**, to repair. It puts missing commands and service files back, and restarts Steward at once, without waiting for busy chats;
- to **change where you use Steward**: from only this computer to a certificate, or back. Give the new choice as an option, for example:

  ```bash
  sudo ./install.sh --tls local --host steward.example.lan
  ```

  or, to go back to only this computer:

  ```bash
  sudo ./install.sh --tls none
  ```

After such a change the address is different. A passkey belongs to one name, so everybody makes a new passkey; the installer shows the commands for that. If you changed `steward.toml` by hand, the installer does not write it again. It then changes nothing and shows the lines that you have to change yourself. If the change fails, the old configuration comes back.

Your configuration, data and users stay. If you changed an installed file by hand, for example a service file, the installer keeps your file, puts the new one next to it with the ending `.steward-new`, and tells you so.

## Install by hand

If you used the installer, go on with [First sign-in](13-installation.md#first-sign-in).

Do all steps as root, unless the text says otherwise. The examples use the name `steward.example.lan`, the address 192.0.2.73 and the home network 192.0.2.0/24. Replace them by your own.

### 1. Install the packages and Node.js

The commands of the manual installation are those of Debian and Ubuntu. On another distribution, use its package manager and its package names.

```bash
apt update
apt install sudo git openssh-client openssl tar xz-utils curl ssl-cert build-essential python3
```

`build-essential` and `python3` are only used when the database library has no ready-made version for your system.

Download the Linux archive of Node.js 24 from nodejs.org, check its checksum, and unpack it:

```bash
mkdir -p /opt/node
tar -xJf node-v24.*-linux-x64.tar.xz -C /opt/node --strip-components=1
export PATH=/opt/node/bin:$PATH
node --version
```

The last command must show version 24 or newer.

### 2. Make the user and the data folder

```bash
useradd --system --create-home --home-dir /home/steward --shell /bin/bash steward
install -d -o steward -g steward -m 0700 /var/lib/steward
```

### 3. Install Claude Code and sign in

Work as the user `steward` for this step:

```bash
su - steward
curl -fsSL https://claude.ai/install.sh | bash
~/.local/bin/claude
```

Claude Code starts and asks you to sign in. Follow the steps, close the program with `/exit`, and go back to root with `exit`. Steward uses this sign-in for all chats.

### 4. Install the program

Unpack the Steward release in a temporary folder and go to that folder. Then:

```bash
install -d -m 0755 /opt/steward/app
cp -r . /opt/steward/app/
cd /opt/steward/app
npm ci --omit=dev
```

The folder must belong to root, so that the service cannot change its own program. Stay in this folder for the next steps.

### 5. Make the configuration

```bash
sh deploy/install-config.sh --dry-run
sh deploy/install-config.sh
```

The first command only shows what will happen. The second makes the folder `/etc/steward` with example files. It never overwrites an existing file, so you can run it again safely.

Edit `/etc/steward/steward.toml`. Set at least:

```toml
[server]
public_url = "https://steward.example.lan"
tls.cert_dir = "/etc/steward/tls"
status_services = ["steward"]

[auth]
rp_id = "steward.example.lan"

[self]
name = "steward"
addresses = ["192.0.2.73"]
hostnames = ["steward"]

[network]
lan_cidrs = ["192.0.2.0/24"]
vpn_cidrs = []
domains = ["example.lan"]
```

The example file also contains example values for optional parts, such as a backup target, a local model and Home Assistant. **Remove or comment out the sections that you do not use yet.**

To use Steward only on this computer, without a certificate, set these lines instead of the ones for the certificate and the name, leave `lan_cidrs` empty, and skip step 6:

```toml
[server]
bind = "127.0.0.1"
port = 8420
public_url = "http://localhost:8420"
tls.mode = "none"

[auth]
rp_id = "localhost"
```

Then edit `/etc/steward/targets.toml`: replace the example machines by your own. You can start with one machine and add more later. All settings are explained in the [Configuration reference](14-configuration-reference.md); a complete example is in [Add a machine](14-configuration-reference.md#add-a-machine).

### 6. Install the certificate

Steward needs a folder with the files `fullchain.pem` (certificate with chain) and `privkey.pem` (private key). See [Certificate](13-installation.md#certificate) for ways to get a certificate.

The command `steward-cert` checks your files and puts them in `/etc/steward/tls`:

```bash
install -m 0755 deploy/steward-cert /usr/local/sbin/
steward-cert install steward.example.lan /path/to/fullchain.pem /path/to/privkey.pem
```

If you have no certificate, let this machine make one instead of the second line: `steward-cert local steward.example.lan`. See [Your own certificate authority](13-installation.md#your-own-certificate-authority).

### 7. Install the commands and the helpers

```bash
install -m 0755 deploy/steward-cli /usr/local/sbin/steward
install -m 0755 deploy/steward-start-watcher deploy/steward-lever /usr/local/sbin/
install -m 0755 deploy/helpers/steward-fallback deploy/helpers/steward-change-log /usr/local/sbin/
visudo -cf deploy/sudoers.steward && install -m 0440 deploy/sudoers.steward /etc/sudoers.d/steward
```

| Program | What it is for | Without it |
|---|---|---|
| `steward` | Management command for the administrator | You need this one |
| `steward-start-watcher` | Restarts Steward when no chat is busy | No calm restart |
| `steward-lever` | Installs a new version, with checks and a way back | You update by hand |
| `steward-cert` | Checks and installs the certificate (step 6) | You copy the files by hand |
| `steward-fallback` | Makes the local copy for **Allow + rollback point first** | No copies of files on this machine |
| `steward-change-log` | Adds a line to the change log | No change log |

Tell Steward where Node.js is:

```bash
printf 'STEWARD_NODE=%s\n' "$(command -v node)" > /etc/steward/env
chown root:steward /etc/steward/env
chmod 0640 /etc/steward/env
```

### 8. Check the configuration

```bash
steward config check
```

Solve every line that starts with `error`, until the last line says `config OK`. Warnings do not stop the installation. See [Check the configuration](14-configuration-reference.md#check-the-configuration).

### 9. Make the first administrator

```bash
steward user add alice --admin
```

The command asks for a password of at least 8 characters by default. There is no standard password.

### 10. Start Steward

```bash
install -m 0644 deploy/steward.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now steward
systemctl status steward
```

The service file expects the system group `ssl-cert`, which comes with the package of the same name. The service also limits itself to 3000 processes and slows down above 16 GB of memory. To change this for your machine, make a drop-in, for example `/etc/systemd/system/steward.service.d/local.conf`, and never edit an installed file:

```ini
[Service]
MemoryHigh=6G
```

### 11. Open the enrolment of a passkey

```bash
steward user passkey-enroll alice
```

Alice can now make her first passkey during 15 minutes. For another period, add the number of minutes (1 to 60): `steward user passkey-enroll alice 30`.

## First sign-in

1. Open the address in the browser: `https://steward.example.lan`, or `http://localhost:8420` on [one computer](13-installation.md#on-one-computer). The page **Log in to …** appears, with the name of your Steward.
2. The first time, the page may be in Dutch. Choose **EN** at the top right.
3. Type the **Username** and the **Password**, and choose **Next**.
4. Give the passkey a name, and choose **Create passkey**. Follow the instructions of your device: a fingerprint, face, screen lock or security key.

![The first sign-in: make a passkey on this device.](../img/13-install/enrol.webp)

1. **Name of this passkey**: a name by which you recognise the device later.
2. **Create passkey**: starts the window of your browser or device.
3. The language of the page.

After an installation with the installer, the enrolment is open for 60 minutes. It closes as soon as the first passkey exists. You make more passkeys, for example for your telephone, in [Settings](08-settings.md). Make a second passkey soon: with only one, you are locked out when that device is lost.

Everyone who uses Steward needs an account. An administrator makes the others on the page **Users**, or with `steward user add bob`; a person without `--admin` gets the role *user*.

### On the phone

The same steps work on a telephone. The passkey is then stored in the password manager of the telephone. If your password manager shares passkeys between devices, you can use the same passkey on your computer.

![The sign-in page on a phone.](../img/13-install/signin-phone.webp)
![Making the first passkey on a phone.](../img/13-install/enrol-phone.webp)

## Install Steward on your devices

You can use Steward as an app: with its own icon, in its own window and without the address bar. The app is the same website; nothing is stored on the device except a small page for when there is no connection.

- **Chrome or Edge on a computer:** open Steward, and choose the install icon in the address bar, or the item to install the page in the browser menu.
- **Chrome on Android:** open Steward, open the browser menu (three dots), and choose the item to install the app or add it to the home screen.
- **Safari on an iPhone or iPad:** open Steward, choose the share button, and choose **Add to Home Screen**.

The names of these items belong to the browser and can differ per version.

### On the phone

When you hold the icon of the installed app on Android, two shortcuts appear: **Terminal** and **Status**. The icon can show a number: the chats that wait for you or have a new answer. For messages on your phone, also switch on notifications; see [Notifications and scheduled tasks](09-notifications-and-scheduled-tasks.md).

If the phone is outside the house, it must first connect through your VPN. Without a connection, the app shows a page that says so, with a link to try again.

![The page without a connection. It is partly in Dutch; the English text is at the bottom.](../img/02a-signin/phone-offline.webp)

## Certificate

A browser accepts passkeys only on a page with a certificate that the device trusts. The one exception is `http://localhost` on the computer itself: there you need no certificate, and you can skip this section. Otherwise there are two common ways: a public certificate, or your own certificate authority.

### A public certificate

You own a domain name, and use a name in that domain. With the choice `certbot`, the installer asks Let's Encrypt for the certificate. Let's Encrypt then connects to port 80 of the machine, so that port must be reachable from the internet.

If you do not want that, use a program that proves with a DNS record that the domain is yours. Steward then does not have to be reachable from the internet, and only your own DNS server has to know the name. Give the result to the installer with `--tls files`, and renew it as in [Renew automatically](13-installation.md#renew-automatically).

### Your own certificate authority

With the choice `local`, or the command `steward-cert local steward.example.lan`, the machine makes its own small certificate authority. It signs the certificate of Steward. The authority is valid for ten years and only for this one host name, so it cannot be misused for other websites. Its private key stays in `/etc/steward/tls/ca`, which only root can open.

If you already have a certificate authority at home, use a certificate from that one with `--tls files`.

### Trust the local certificate authority

Every device must trust the authority once. Without that, the browser gives a warning and passkeys do not work, also when you choose to open the page anyway.

1. Show the certificate of the authority on the Steward machine, and save the text as `steward-ca.pem`:

   ```bash
   sudo cat /etc/steward/tls/ca/ca.pem
   ```

2. Copy that file to the device. It is not secret. Never copy the file `ca.key`.
3. Import it on the device as a **trusted certificate authority** (root certificate). The place differs per system: on a computer in the certificate settings of the system or the browser, on Android under the security settings as a CA certificate. On an iPhone or iPad, install the profile and then also switch on full trust for the certificate in the settings.
4. Close the browser, open it again and go to Steward. There must be no warning.

When the certificate of Steward is renewed, the devices need nothing: the authority stays the same.

### The steward-cert command

Use this command as root. It works on the certificate in `/etc/steward/tls`.

| Command | What it does |
|---|---|
| `steward-cert check steward.example.lan` | Says whether the certificate fits the name, and until when it is valid |
| `steward-cert install steward.example.lan CERT KEY` | Checks a certificate with its chain and the private key, and puts them in place |
| `steward-cert local steward.example.lan` | Signs a new certificate with the authority of this machine. Makes the authority if there is none |
| `steward-cert renew` | Renews a certificate of that authority if it ends within 30 days |

`install` refuses a certificate that has expired, that is for another name, or that does not belong to the key. A running Steward reads the new certificate at once, without a restart, so running chats continue.

### Renew automatically

| Certificate | Renewal |
|---|---|
| `local` | A certificate is valid for 397 days. The timer `steward-cert.timer` looks once a week, and renews it when it ends within 30 days. The installer switches this on |
| `certbot` | Certbot renews the certificate, and the installer has made a script that gives the new one to Steward |
| `files` | You arrange this yourself: let your program run `steward-cert install` after each renewal |

If you installed by hand and use your own authority, switch on the timer:

```bash
cd /opt/steward/app
install -m 0644 deploy/steward-cert.service deploy/steward-cert.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now steward-cert.timer
```

If you run certbot yourself, save this script as `/etc/letsencrypt/renewal-hooks/deploy/steward`, and make it executable. Another program for certificates can use the same command:

```bash
#!/bin/sh
exec /usr/local/sbin/steward-cert install steward.example.lan "$RENEWED_LINEAGE/fullchain.pem" "$RENEWED_LINEAGE/privkey.pem"
```

By default the status page gives a warning 7 days before the certificate ends, and an error on the last day.

## Network and firewall

On [one computer](13-installation.md#on-one-computer) without a certificate, Steward answers only that computer: open no port, and skip the rest about the firewall. With other devices:

- **Only open port 443, and only for the home network and the VPN.** Do not forward the port from the internet.
- Steward has its own check as well. It answers only the machine itself and the networks in `network.lan_cidrs` and `network.vpn_cidrs`. Any other address gets **No access from this network.**
- **Do not put a proxy in front of Steward.** Steward would then see the address of the proxy for every visitor, and could no longer tell the networks apart.
- For access outside the house, use a VPN such as WireGuard. Add its network to `vpn_cidrs`; see [Allow a VPN network](14-configuration-reference.md#allow-a-vpn-network).
- Your local DNS server must know the host name.

Steward itself needs these connections to the outside:

| To | Port | For |
|---|---|---|
| Anthropic | 443 | Claude Code and the use of your subscription |
| Your machines | 22 | SSH |
| Push services of the browser makers | 443 | Browser notifications, if you use them |
| Other services that you configure | depends | Optional parts |

An example with nftables on the Steward machine:

```text
table inet filter {
  chain input {
    type filter hook input priority 0; policy drop;
    iif "lo" accept
    ct state established,related accept
    meta l4proto { icmp, ipv6-icmp } accept
    ip saddr { 192.0.2.0/24, 198.51.100.0/24 } tcp dport { 22, 443 } accept
  }
}
```

> **Warning:** Test firewall rules while you still have another way in, for example the console of the virtual machine.

## Optional parts

Everything here can be added later. After each change of the configuration, run `steward config check` and `steward restart`.

### Terminal

The installer sets up the terminal, unless you used `--no-terminal`. To add it by hand: the page **Terminal** needs the programs `tmux` and `ttyd` and two extra services. Put `ttyd` in `/usr/local/bin`.

```bash
apt install tmux
cd /opt/steward/app
install -m 0755 deploy/claude-tmux-start deploy/claude-terminal /usr/local/sbin/
install -m 0644 deploy/claude-tmux.service deploy/claude-ttyd.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now claude-tmux claude-ttyd
```

To see the two services on the status page, add `"claude-tmux"` and `"claude-ttyd"` to `server.status_services`. Without these parts, the rest of Steward works, and the page says that the terminal cannot be reached.

### SSH keys per machine

A separate key per machine, and if you like per purpose, lets you take away access to one machine without touching the others. Run the helper script as the user `steward`. `NODE` is the path of Node.js, which you find in `/etc/steward/env`; after the installer it is often `/opt/steward/node/bin/node`:

```bash
su - steward
NODE=/opt/node/bin/node bash /opt/steward/app/bin/ssh-keys-per-target.sh list
NODE=/opt/node/bin/node bash /opt/steward/app/bin/ssh-keys-per-target.sh generate nas
NODE=/opt/node/bin/node bash /opt/steward/app/bin/ssh-keys-per-target.sh generate nas_backup
```

`list` shows which key each machine uses, `generate` makes a key, and `config` shows a matching SSH configuration. Then add the public key to the other machine. See [SSH keys](14-configuration-reference.md#ssh-keys) for the order in which Steward looks for a key.

### Machine list

The installer does not set up this part. Steward recognises the machines in `targets.toml`. With the machine list, it also recognises other devices and the guests of a Proxmox host, so that the permission window can name them. The list is made by root every night at 02:20.

```bash
cd /opt/steward/app
install -m 0755 deploy/helpers/steward-machines /usr/local/sbin/
install -m 0644 deploy/config/machines.example.toml /etc/steward/machines.toml
install -m 0644 deploy/steward-machines.service deploy/steward-machines.timer /etc/systemd/system/
systemctl daemon-reload
```

Edit `/etc/steward/machines.toml`:

```toml
[proxmox]
ssh = "root@192.0.2.240"

[[machine]]
name = "workstation"
ip = ["192.0.2.200"]
hostnames = ["workstation"]
```

For the part `[proxmox]`, root needs an SSH key for that host and must have connected to it once. Then test the list and switch it on:

```bash
steward-machines --dry-run
systemctl enable --now steward-machines.timer
systemctl start steward-machines
```

If a source cannot be reached, the old list stays. Steward ignores the list if anyone other than root can change it.

### Backup target

Steward makes a backup every night. To copy it to another machine, such as the NAS:

1. On the NAS, install the programs from the folder `deploy/remote` of the release: `steward-backup-root` in `/usr/local/sbin`, `steward-backup-ssh` in `/usr/local/bin`, the settings file as `/etc/default/steward-target`, and the sudoers file as `/etc/sudoers.d/steward-target` (check it first with `visudo -cf`).
2. In `/etc/default/steward-target`, set the folder for the backups (`BACKUP_DIR`), its owner (`BACKUP_OWNER`) and how many to keep (`BACKUP_KEEP`). Whatever Steward asks, the NAS never keeps fewer than `BACKUP_KEEP_MIN` (default 7), and it never overwrites a backup that is there. If the folder is on a separate disk, also set `BACKUP_MOUNT`: without that disk, no backup is written.
3. On the Steward machine, make the key `nas_backup` as described above. In the file `authorized_keys` on the NAS, let this key start only `steward-backup-ssh`:

   ```text
   restrict,command="/usr/local/bin/steward-backup-ssh" ssh-ed25519 AAAA… steward
   ```

4. Add to the configuration of Steward:

   ```toml
   [backup]
   target = "nas"
   path = "/srv/backup/steward"
   time = "03:30"
   keep = 21
   ```

5. After the restart, choose **Back up now** on the page **Status**, and check that the backup arrives.

What a backup contains and how to restore it, is in [Maintenance and recovery](15-maintenance-and-recovery.md#back-up).

### Browser notifications and other channels

Browser notifications need only a contact address for the push services:

```toml
[notify.push]
vapid_subject = "mailto:admin@example.lan"
```

Each administrator then switches notifications on per device in [Settings](08-settings.md). For ntfy, Telegram, Gotify or a webhook, make a channel; see [Add a notification channel](14-configuration-reference.md#add-a-notification-channel).

### Home Assistant

Steward can start a script in Home Assistant, for example to send a message to your telephone. In Home Assistant, make a script and a long-lived access token. Save the token as the credential `ha-token` (see [Credentials](14-configuration-reference.md#credentials)), and add:

```toml
[notify.ha]
url = "https://homeassistant.example.lan"
script = "steward_message"
```

### Issue tracker

With a Forgejo server, users can report a bug or request a feature from the menu. Make an access token that has only the permission to write issues, save it as the credential `forgejo-token`, and add:

```toml
[forgejo]
url = "https://git.example.lan"
repos = ["homelab/steward"]
```

If Forgejo uses a certificate of your own authority, also set `ca_file`.

### Voice

The microphone button appears when you name a speech-to-text server, for example a whisper server on your own network. The recording goes to that server only.

```toml
[voice]
stt_url = "http://192.0.2.200:9000/inference"
```

### Local model

Steward can start and use a language model on your own machine with a graphics card, through the program `llama-server`. On that machine, install `steward-llm` from `deploy/remote` in `/usr/local/sbin`, and fill in the `LLM_` lines in `/etc/default/steward-target`. In the configuration of Steward, add one section per model:

```toml
[local_llm]
target = "workstation"
url = "http://192.0.2.200:8080"
models_dir = "/srv/llm"
run_user = "llm"

[local_llm.model.example-7b]
label = "Example 7B"
script = "start-example.sh"
log = "llama-server-example.log"
vram_mib = 6144
```

Only administrators can use the local model. See [Terminal, local model and developer tools](12-terminal-local-model-and-developer-tools.md).

## Verify the installation

1. Check the configuration and the service:

   ```bash
   steward config check
   systemctl status steward
   journalctl -u steward -n 50
   ```

2. Ask whether the service is healthy. This works without signing in, from a permitted network:

   ```bash
   curl https://steward.example.lan/healthz
   ```

   On one computer without a certificate, the address is `http://localhost:8420/healthz`.

   The answer contains `"ok":true` and the version.

3. Sign in as administrator, open **Status** from the menu, and look at every line. A line with ✓ is in order, `!` needs attention, ✗ is an error, and – means that the part is off.

   ![The status page of a healthy installation: every line has a check mark, and the local model is off.](../img/13-install/status.webp)

4. On the same page, choose **Run the CLI smoke test**. Steward starts Claude Code twice and checks that it asks for permission as it should. The second time it reads a test file without the first of the two locks, to test the other one. Steward refuses both on purpose.
5. If the line **Claude transcripts** gives a warning, choose **Set to 365 days**. Otherwise Claude Code deletes old conversations after 30 days, and you can then no longer rewind or fork them.
6. Start a chat, and ask "What is the name of this machine?". An answer means that Claude Code and your subscription work.
7. Ask in a chat on level **Strict** for something on one of your machines. The permission window must appear and name the right machine.

> **Note:** The line **Claude CLI program** normally gives a warning, because the installer of Claude Code puts the program in the home folder of the user `steward`. A chat could then replace it. If you want to exclude this, install a copy that belongs to root, and name it in `paths.claude.bin`. You then have to update that copy yourself.

If something does not work, go to [Troubleshooting](16-troubleshooting.md#for-administrators).
