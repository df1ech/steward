---
name: homelab-remote-work
description: Use before ssh, pct exec, reading logs, status checks or "why is X like this" questions about the homelab.
---

# Remote work with few tokens

- `host-health <target>`: first step for a diagnosis.
- `run-on <target> '<command>'` or with a heredoc script: put every step that does not need intermediate output in one call.
- `brief '<command>'`: the same output capping for local commands.
- `history-search <term>`: why something was done before.

If output was cut, read only the needed part of the saved file. Never switch masking off for files with secrets.
The targets are the aliases in `~/.config/homelab-tools/hosts`.
