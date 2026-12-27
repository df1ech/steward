# The harness around Steward

Steward is the web interface. Around it I use a set of small tools and agreements that make Claude work the way I want
on my homelab: fewer and shorter commands, a second opinion on plans and code, and clear rules about when it may change
something. This folder is a part of that harness.

Use it **as is**, or take it as an **example** and build your own on top of it. Steward does not need the tools or the
agent files to run. Only the two Gemini review features need the wrappers in [gemini/](gemini/README.md).

| Folder | What is in it | Needed by Steward |
|---|---|---|
| [gemini/](gemini/README.md) | Plan review and code review by Gemini, with local scrubbing before anything is sent | only for those two features |
| [tools/](tools/README.md) | Token-saving shell helpers: remote commands, capped output, health check, history search, publication check | no |
| [agent/](agent/README.md) | Working rules, memory layout and skills for Claude | no |

These are examples from one person's setup, offered without support. Like the rest of Steward they were written with
AI. Read a script before you install it, certainly when it runs as root or reaches other machines.

```bash
./install.sh all --dry-run
```

Licence: the same as Steward, see [LICENSE](../../../LICENSE).
