# Security policy

Steward lets an AI agent run commands on your machines. A flaw in it can be serious, so please report one privately.

## Reporting a vulnerability

Use **Security → Report a vulnerability** on the GitHub page of this repository. That opens a private report which only the
maintainers can read. Do not open a public issue or pull request.

Please include the version (`VERSION`), what an attacker needs (network, login, role), the steps, and what happens. Remove
your own host names, addresses, tokens and chat texts.

Steward is maintained in spare time and comes as is, without support or warranty. Reports will be looked at, but there is no
guaranteed response time, no promise of a fix and no bug bounty.

## Supported versions

Security fixes, if any, go into the newest release only.

## In scope

- getting past the login, the passkey step, the roles or the network check
- an action that runs without the permission its level and rules require, or a window that names the wrong machine
- a command that is treated as reading only but writes, runs or sends something
- an answer, file or web page that takes over part of the interface
- secrets that end up in a log, export, notification or backup
- root rights through the sudo rules or the root helpers

## Known limits

These are design limits, described in [the permission flow](docs/architecture/permission-flow.md):

- The Claude Code CLI runs as the same OS user as Steward. Steward guards its own state, but that is no hard wall.
- On *Everything free*, and on a machine with a *free* rule, nothing asks. That is what those settings mean.
- The agent can be misled by text it reads (prompt injection). The permission window is the defence, so read it.
- Steward is not meant to be reachable from the internet. Use a VPN.

Vulnerabilities in Claude Code itself go to [Anthropic](https://code.claude.com/docs/en/legal-and-compliance).
