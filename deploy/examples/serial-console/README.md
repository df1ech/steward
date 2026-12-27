# Optional example: serial console session

A tmux session with the serial console of a firewall or router, next to the session `claude` in the same tmux server,
so it can be opened in Steward's terminal tab. Not part of a normal install.

```bash
install -m 0755 pfsense-console-start /usr/local/sbin/
install -m 0644 pfsense-console.service /etc/systemd/system/
visudo -cf sudoers.example && install -m 0440 sudoers.example /etc/sudoers.d/steward-serial-console
systemctl daemon-reload
```

Port and speed: `PFSENSE_SERIAL` and `PFSENSE_BAUD` in the unit. Add the session name to `tmux_sessions` of the
target in `/etc/steward/targets.toml`, so commands sent to it count as actions on that machine.
