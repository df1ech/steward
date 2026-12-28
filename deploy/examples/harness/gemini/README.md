# Gemini review of plans and code

Steward can ask Gemini for a second opinion on a work plan or on source code. It does so through these wrappers.

**Privacy:** this sends content to Google. `plan-opschonen` replaces addresses, host names, user names and paths with
labels and refuses on secrets and forbidden topics, but that is pattern matching, not a guarantee.

Before you send anything:

- **Turn off Enable Telemetry** if Google may not use what you send to improve its products, and its staff may not read it.
  Start `agy` as the user `gemini`, type `/settings` and check the switch. The choice is kept with your Google account, not
  in a file on this machine. Google still processes what you send to give you the answer.
- **Use your own account, for yourself only.** Google's [terms](https://antigravity.google/terms) (clause 6) allow the
  unmodified `agy` without a window and as a tool of another program, which is what these wrappers do. They forbid sharing or
  pooling an account between people, and using its login or tokens in other software.

Terms change: read the current ones yourself.

| File | Role |
|---|---|
| `bin/gemini-review` | Work plan: scrub, send, map the labels back |
| `bin/gemini-code-review` | Source code or diff: the same, with JSON findings |
| `bin/plan-opschonen` | The local scrubber (the name is Dutch for "plan cleaner") |
| `libexec/*-runner` | Run as a separate user `gemini`; fixed prompt and model, no arguments |

## Requirements

- The `agy` CLI at `/opt/agy/bin/agy`.
- A separate unprivileged user `gemini` with home `/var/lib/gemini`, logged in once with `agy login --no-browser`.
- Model, timeouts and quota limit are constants at the top of `libexec/gemini-review-runner`.

## Install

Run from the `harness` folder.

```bash
sudo ./install.sh gemini
```

```bash
sudo useradd --system --create-home --home-dir /var/lib/gemini --shell /usr/sbin/nologin gemini
```

```bash
sudo install -m 440 -o root -g root gemini/sudoers/steward-gemini-review gemini/sudoers/steward-gemini-code-review /etc/sudoers.d/
sudo visudo -c
```

As the Steward user, make your own scrub configuration and fill in your hosts, domains and users:

```bash
install -D -m 600 gemini/config/plan-opschonen.json ~/.config/plan-opschonen/config.json
```

Then set `command` under `[gemini_review]`, and `command` and `scrub_command` under `[code_review]`, in Steward's
configuration (see `deploy/config/steward.example.toml`) and restart Steward.
