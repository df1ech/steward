# Shell helpers

Every tool call makes the model read its whole context again. These helpers do more in one call and print less.

| Tool | Purpose |
|---|---|
| `run-on <target>[,...] [command]` | Command or stdin script on hosts, Proxmox containers (`ct:<id>`) or `local` |
| `brief <command>` | Local command with secrets masked and long output capped |
| `wacht-tot <seconds> <command>` | Wait until a command succeeds (the name is Dutch for "wait until") |
| `host-health <target>[,...]` | Load, memory, disks, failed units, recent errors, pending reboot |
| `history-search <term>` | Why is it like this: search your notes and chat transcripts |
| `release-scan <repository>` | Check a repository and its history before publishing it |

Masking is best effort. Do not rely on it for files you know hold secrets.

## Install

Run from the `harness` folder, then copy the two configuration files and fill in your own hosts.

```bash
sudo ./install.sh tools
```

```bash
mkdir -p ~/.config/homelab-tools && cp -n tools/config/config tools/config/hosts ~/.config/homelab-tools/
```

`release-scan` needs its tools on a separate Debian x86_64 machine: copy `release-tools/` there and run
`./install.sh` as root. Keep it off the machine that holds your SSH keys.
