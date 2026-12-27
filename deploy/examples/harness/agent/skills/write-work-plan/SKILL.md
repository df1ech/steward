---
name: write-work-plan
description: Use when a job needs several independent steps or more than two code changes, or the user asks for a work plan.
---

# Write a work plan

Write the plan where Steward keeps its plans (`~/werkplannen/<subject>-<goal>.md` by default). Do not execute items
in the chat that wrote the plan: end with `WORKPLAN: <name>`.

```
# Work plan: <title>

Total: ~N M as sub-chats
Machines: <names>

<context a fresh sub-chat needs: hosts, paths, versions, decisions, rules>

- [ ] 1. <self-contained task: what, where, how to test, when it is done>
  After: none
  Load: medium (~1 M) · subchat
  Machines: <names>
```

- `After:` names only real dependencies, so that as much as possible runs in parallel.
- `Load:` is small (bundle), medium (own sub-chat) or large (split it up).
- Risky change on several machines: item 1 changes ONE machine and checks it; the others get `After: 1`.
