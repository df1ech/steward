# Architecture notes

Short notes on the parts of Steward where a change in one place breaks another. Each note has the same headings:
**In one paragraph**, **Mental model**, **Gotchas** and **If you change this, check that**.

- [permission-flow.md](permission-flow.md): how every tool call of Claude ends in the permission window
- [cli-lifecycle.md](cli-lifecycle.md): one long-lived `claude -p` process per chat
- [workplan-runner.md](workplan-runner.md): work plans, sub-chats and the limit checks
- [sse-replay.md](sse-replay.md): event numbers, the buffer and catching up after a break
- [delivery.md](delivery.md): delivering a new app tree through `steward-lever`

For problems in a running install see [Troubleshooting](../manual/chapters/16-troubleshooting.md). Style rules: [../CODE-STYLE.md](../CODE-STYLE.md).
