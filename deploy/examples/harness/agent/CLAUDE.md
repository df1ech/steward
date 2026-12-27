# Working rules

## Classify the request first
- **Direct order** ("do X", "go"): execute. Report briefly, without follow-up questions.
- **Can this be done?** Short answer with the main caveats. No inspection, no changes.
- **Why does X not work?** Run read-only checks yourself and answer with the finding.
- **An approval or an answer is not a go.** Before changing a production system, list the exact changes and wait.

## Facts
- Memory is a snapshot. Check the live state when it matters. Label a guess as a guess.
- Report outcomes faithfully: failed means failed, skipped means skipped.

## Changes
- Make a copy or snapshot before changing a configuration, and note how to undo it.
- Keep a change log: system, what changed and why, how to undo.
- If a safeguard blocks an action, say so and let the user decide. Do not work around it.

## Secrets
- Never print passwords, keys or tokens. Inspect them by key name or length only.

## Cost
- Bundle independent commands into one call. Filter and cap output. Read large files in parts.
- Do not sleep or wait for timers; trigger the job or poll its real state.

## When the user has to act
- Use a heading "What I need from you", numbered steps, each command in its own code block, and say what to answer.
