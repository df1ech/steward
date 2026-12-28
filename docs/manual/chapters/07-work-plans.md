# Work plans

A work plan divides a large job into steps that Claude carries out one by one, or side by side. This chapter shows how to have a plan made, check it, start it with the right permissions, follow it, and change it while it runs.

## What a work plan is

A work plan is a text file with a list of items. Steward gives each item its own *sub-chat*: a separate chat below the main chat. An item starts with only the plan's general information and its own task. So Claude does not have to remember the whole job, and one long chat does not fill up.

Use a work plan when:

- the job has several parts that you can describe separately;
- parts can run at the same time;
- the job takes hours, or has to go on while you are away;
- you want a report of each part.

For a small job, an ordinary chat is quicker and uses less of your limit. If you only want to approve the approach first, use the level **Plan first**; see [Approving a plan](06-permissions-and-safety.md#approving-a-plan).

The way from idea to result:

1. Ask Claude for a plan.
2. Read it, and change what you want.
3. Start it and choose what it may do.
4. Answer the questions of the items, or let it run.
5. Read the summary and the reports.

Work plans do not run on the local model.

## Asking Claude for a plan

1. Switch on **📋 Work plan** above the input box.
2. Describe the job: the goal, the machines, and what must not happen.
3. Claude investigates and writes the plan. When it is ready, a line in the chat says so.
4. Choose **📂 Open work plan in new chat**.

![Claude has written a plan; the button under the last line opens it.](../img/07b-run/ready.webp)

A new chat opens with a summary: the general information, the items, and for each item what it waits for. This chat becomes the *main chat* of the plan. Nothing runs yet.

![The summary of a plan in its own chat, with the start button at the bottom right.](../img/07b-run/summary.webp)

Read the items. Then choose **▶ Start work plan**, or first change the plan on the [Work plans page](#the-work-plans-page).

If you say clearly that Claude must start the plan too ("make a plan and start it"), the new chat is opened for you and **↗ Open chat** takes you there. You still choose the access first, unless the plan is [unattended](#unattended-plans) and the chat already has enough access.

You can also switch **📋 Work plan** on or off in a chat that already has answers. That works from your next message.

Plans that exist already do not need the switch. Ask, for example, "open the work plan web-server-upgrade".

### On the phone

**📋 Work plan** is behind ⚙ next to the input box. The dot on ⚙ shows that something is switched on there. The rest is the same.

![The finished plan on the phone.](../img/07b-run/ready-phone.webp)

## The Work plans page

Open ☰ and choose **Work plans**. You see all plans, with the state, the number of finished items and the date of the last change. The numbered circles are the items; a ✓ is a finished one. Type in **Filter by name or title** to find a plan.

![The list of work plans.](../img/07a-page/list.webp)

Choose a plan to open it.

![An open plan.](../img/07a-page/plan.webp)

1. **▶ Start work plan** opens a new main chat with the window for the access. It is off when the plan has errors, is running, or has no open items.
2. **✎ Edit** opens the text of the plan.
3. **⇄ Diff** compares the plan with an earlier version. It is off as long as there is none.
4. **🔍 Gemini Review** has the plan checked by another model; see [A review by Gemini](#a-review-by-gemini).
5. **Reload** reads the file again.
6. **▦ Board** shows the items as cards; see [The board](#the-board).
7. The dot of an item shows its state: open, busy, ready, or failed or stopped. Point at it to read the state.

**← All work plans** goes back to the list. **↗ Main chat** appears when the plan has a main chat.

After a run, an item also shows **↗ sub-chat**, its result, and how full its chat became ("peak 90k"). "2× compacted" means that the chat was summarised twice on the way. **⚠ load estimate too low** appears above 200,000 tokens: divide such an item next time.

A line with ℹ names the items that have no `Check:` line, so that Steward cannot verify their result itself. This is only information.

### Editing a plan

Choose **✎ Edit**, change the text and choose **Save**, or press <kbd>Ctrl</kbd>+<kbd>S</kbd>. **Cancel** leaves the text as it was.

![The editor.](../img/07a-page/edit.webp)

- Every save keeps the previous version.
- If Claude or a running plan changed the file in the meantime, Steward does not overwrite it. Copy your change, choose **Reload** and make it again.
- A plan can be up to 512 kB. An empty plan, or a text with something that looks like a password or key, is refused.
- A plan that already contains such a secret is shown with the secret hidden, and cannot be edited here.

### Comparing versions

Choose **⇄ Diff** and pick a version under **Compare with**. Red lines were removed, green lines were added.

![The difference with the previous version.](../img/07a-page/diff.webp)

To go back to an older version by hand, copy the lines you need from the comparison into the editor.

### Errors in a plan

Steward checks every plan. As long as there are errors, the plan cannot start.

![A plan with two errors.](../img/07a-page/lint.webp)

Each line names the item and what is wrong. Correct the text, or ask Claude to do it. [The plan file](#the-plan-file) explains every line.

### The board

**▦ Board** shows the items in four columns: **Busy**, **Waiting for you**, **Ready** and **Failed or stopped**. The board follows a running plan by itself.

![The board of a running plan: item 2 waits for permission.](../img/07b-run/board.webp)

A card shows the model, the time, the tokens used and the result. Choose a card to open the sub-chat. Items that have not started are not on the board. Choose **▦ Board** again to return to the text.

> **Note:** A person with the `user` role can read plans, compare versions and start a plan. **✎ Edit** is missing, and only an administrator can start a Gemini review.

### On the phone

The page is the same, with the buttons in two columns. On the board, the columns are below each other.

![The list on the phone.](../img/07a-page/list-phone.webp)
![The board on the phone.](../img/07b-run/board-phone.webp)

## The plan file

You do not have to write a plan yourself; Claude does it. This section helps you to read one, and to change one line with confidence.

Plans are text files whose names end in `.md`, in the work plans folder of the server. This is a complete example:

```markdown
# Clean up the NAS

Goal: at least 25% free space on the NAS, without losing a photo.
The photos are in /srv/photos. Never delete anything that has no copy.

Total: ~1.6 M
Machines: NAS, steward
Unattended: no
Level: reading free

- [ ] Measure which folders use the most space
  After: none
  Load: small (~0.1 M) · subchat
  Machines: NAS (read)
- [ ] Find duplicate photos and list them
  Compare the contents of the files, not only the names.
  After: 1
  Load: large (~0.8 M) · subchat
  Machines: NAS (read)
- [ ] Write a script that moves duplicates to /srv/trash
  After: 1
  Load: medium (~0.4 M) · subchat
  Machines: steward
  Kind: code
  Model: opus high (approved) - a mistake here can cost photos
  Check: test -s /home/steward/homelab/scripts/move-duplicates.sh @steward
- [ ] Run the script and check the result
  After: 2, 3
  Load: small (~0.2 M) · subchat
  Machines: NAS
- [ ] Describe the new layout in the notes
  After: 4
  Load: small (~0.1 M) · bundle
  Machines: steward
```

### The head of the plan

The first line is the title. Everything between the title and the first item is the *context*: every item reads it. Put the goal, the facts and the limits there, in at most 24,000 characters. These lines in the head have a special meaning. All of them are optional.

| Line | Meaning | Dutch word that also works |
|---|---|---|
| `Total: ~1.6 M` | Estimate for the whole plan, in millions of tokens. Used when the items have no estimate. | – |
| `Machines: NAS, steward` | Machines that the plan needs in general. They appear in the access window. | – |
| `Unattended: yes` or `no` | `yes`: nobody will answer questions; see [Unattended plans](#unattended-plans). | `Onbewaakt: ja` or `nee` |
| `Level: strict`, `reading free` or `everything free` | The permission level the plan is meant for. It can make the level stricter at the start, never freer. | `Niveau: streng`, `lezen vrij`, `alles vrij` |
| `Retry at end: yes` or `no` | `yes`: in an unattended plan, failed items get one more chance at the end. Without `Unattended: yes` it is an error. | `Opnieuw bij einde: ja` or `nee` |
| `Worktree: /path/to/repository` | For code in Git: each item works in its own copy of this repository. | – |

Other lines, such as `Go:` with what you have agreed to, have no effect of their own. The items read them like the rest of the context. A Gemini review never changes a `Go:` line.

### The items

An item begins with `- [ ]` at the start of a line. A finished item has `- [x]`. The first line is its title. The lines below it belong to the item and must be indented by two spaces.

Items have no number in the file: their place is the number. If you do write a number, it must be the right one.

| Line | Needed | Meaning | Dutch word that also works |
|---|---|---|---|
| `After: 2, 3` | yes | Starts when these items are done. Use numbers, ranges such as `1-4`, or `none`. | `Na:`, `geen` |
| `Load: medium (~0.6 M) · subchat` | yes | How heavy it is: `small`, `medium` or `large`, with an estimate in millions of tokens. `bundle` allows Steward to do small items after each other in one sub-chat; `subchat` gives it its own. | `Last:`, `klein`, `middel`, `groot`, `bundel` |
| `Machines: NAS (read), steward` | yes | The machines it touches, or `none`. `(read)` means that it only reads there. | `(lezen)` |
| `Kind: code` or `admin` | no | `code`: only programming. The item then has no memory, no internet and no extra tools. Without this line it is `admin`. | `Soort:`, `beheer` |
| `Model: opus high (approved) - reason` | no | Forces the model, and if you like the effort. Without `(approved)` it is only a proposal. | – |
| `Effort: high (approved) - reason` | no | Forces only the effort: `low`, `medium`, `high`, `xhigh` or `max`. Without `(approved)` it is only a proposal. | – |
| `Skills: claude-api` | no | Large skills this item may load without [the question about their size](06-permissions-and-safety.md#loading-a-large-skill), separated by commas. Without it, an item of an unattended plan is refused a large skill. The permission level still applies. | – |
| `Check: command @machine` | no | A command that Steward runs itself when the item says it is done. | `Controle:` |

**Items at the same time.** Items that do not wait for each other can run side by side. In the example, items 2 and 3 both wait only for item 1.

**Bundled items.** An item with `bundle` can go on in the sub-chat of the item before it. It then takes over the rules of the main chat, as a new sub-chat would, and the sub-chat says so. Rules for one kind of command that you gave the item before it end.

**Model.** As a rule a plan has no `Model:` or `Effort:` line, and Steward chooses per item: Sonnet as a rule, Opus for difficult or risky work, and Haiku for small reading work, but only if the item itself says that it changes nothing. It does so with words such as "read-only" or "change nothing", or with `(read)` after every machine.

If Claude thinks that an item needs something heavier, it asks you first. Only after your yes, or when you asked for it yourself, the line goes into the plan with `(approved)` behind the model or the effort. A line without that mark is a proposal: the start window shows it as text, and the item runs on the automatic choice. That also holds for older plans.

Write `haiku`, `sonnet`, `opus` or `fable`, or the full name of a model. With only `Effort: xhigh` or `max`, the item takes at least Opus. A line that Steward does not understand gives a warning, and the item uses the automatic choice.

**Check.** The command may only read, and it runs on Steward's own machine for at most two minutes. If it ends without an error, the item is done; otherwise it has failed. A check for another machine is skipped.

> **Tip:** A name that Steward does not know under `Machines:` is not an error, but that machine will ask for every step. Use the names from the machine list.

### Common errors

| Message | What to do |
|---|---|
| Missing "After:" line … | Add `After: none`, or the items it waits for. |
| "After:" names item …, which does not exist … | Correct the number. |
| "After:" forms a cycle … | Two items wait for each other. Remove one of the two. |
| Missing or malformed "Load:" line … | Add the line as in the example. |
| "Load:" has no estimate … | Add for example `(~0.2 M)`. |
| "Retry at end: yes" only works with "Unattended: yes" … | Remove one of the lines, or add the other. |
| Missing "Machines:" line … | Add the machines, or `Machines: none`. |
| "Check:" can never run … | The message gives the reason. Use a command that only reads. |

Text that is not indented, two open items with the same first line, and a context that is too long are errors as well.

### On the phone

The file is the same everywhere. You can read and edit it on the phone on the Work plans page, but long lines wrap. For larger changes, it is easier to ask Claude.

![The start of the example, as shown on the phone.](../img/07a-page/plan-phone.webp)

## A review by Gemini

Another model often sees what Claude has missed. With **🔍 Gemini Review**, Steward sends the plan to Gemini, a model of Google, and lets Claude work the remarks into the plan. Do this before you start an important plan.

> **Administrators only:** Only an administrator can start a review, and the connection with Gemini must be set up on the server; see [Programs for the reviews](14-configuration-reference.md#programs-for-the-reviews).

> **Warning:** The plan goes to an external service. Steward sends a cleaned copy and refuses a plan with something that looks like a password or key. Still check that nothing private is in it.

![The confirmation before the first review of a plan.](../img/07a-page/confirm.webp)

Steward asks this once per plan in each browser. After **Start**, everything goes by itself:

1. Gemini reads the plan and lists its findings.
2. Claude accepts or rejects each finding, with a reason, and changes the plan.
3. The next round begins, until Gemini has no more real remarks. There are at most five rounds of about three minutes, and there is a limit to the tokens that Claude may use.

During the work you see the round and the time. **Stop after this round** ends the series when the current round is finished. You may close the page; the review goes on.

![The result of a review of two rounds, with round 1 open.](../img/07a-page/review.webp)

The box at the top gives the result. Below it is a card for each round:

- **READY** or **CHANGES-NEEDED** is the verdict of Gemini.
- **Findings and decisions** shows which remarks were **accepted**, **partly accepted** or **rejected**, and why.
- **Change in the plan** shows the changed lines.
- **↶ Restore** puts the plan back as it was before this round.
- **Review of Gemini** opens the full text.

**All changes of this series (before ↔ now)** shows all rounds together, with **↶ Restore to before the series**. Restoring also keeps the current version. **Earlier rounds** holds older reviews.

| Result | What it means for you |
|---|---|
| Gemini: plan can be carried out without errors … | You can start. It is advice, not a guarantee. |
| Only minor points are left …, or only repeats … | The series stopped, because more rounds would not help. |
| Discussion needed: … | Claude and Gemini do not agree, or the limit was reached. Read the open findings and decide yourself. |
| The plan was changed in the meantime … | Somebody changed the plan during the review. The review is kept, the change is not. |
| The Gemini quota is used up … | Try again later. |
| ⚠ The plan was changed after this review … | The review is about an older version. Start a new one if the change matters. |

The button is off when the plan runs, has errors or contains a secret, and while another plan is being reviewed. The reason is below the buttons. At most six reviews can start in an hour.

### On the phone

Below the buttons you see the progress, with **Stop after this round**. Tap a round to open it.

![A review in progress on the phone.](../img/07a-page/review-phone.webp)

## Starting a work plan

Choose **▶ Start work plan** on the Work plans page or in the main chat. The window **🔐 Access for this work plan** opens. Here you decide once what all items may do. Nothing runs before you choose **▶ Start**.

![The access window with a choice per machine and a model per item.](../img/07b-run/access.webp)

1. **The permission level** of the main chat and every item: **Strict**, **Reading free** or **Everything free**. The levels are explained in [Permission levels](06-permissions-and-safety.md#permission-levels). **Everything free** asks for confirmation; the choices per machine then disappear, because nothing asks any more. If the plan file asks for a freer level, you see "The plan file asks for …; you decide."
2. **What the plan may do on its machines**:
   - **🙋 Ask per step**: no extra rights; you answer each request. This is where you start.
   - **✅ Everything the plan needs**: all machines of the plan are free.
   - **🎚 Fine-tune**: you choose per machine.
3. **The machines**, with the items that use them. With **🎚 Fine-tune**, move the slider to **ask**, **read-only** or **free**. A machine that Steward does not know has no slider: "unknown name: keeps asking".
4. **Where the plan will wait for you** with these choices. For an unattended plan it says that those questions will be denied.
5. **🧠 Model per item** (click to show or hide): per item, **Auto chooses** shows the model and effort that Steward would take, with the reason. With the two lists beside it you overrule that; the automatic choice then turns grey, and **Will run** shows what the item really gets. Set both back to **auto** to return to the automatic choice. Approved lines from the plan are already filled in; a proposal that was not approved is shown as text. It is a preview: a usage limit or a failed attempt during the run can still change it. A choice here counts for this run only.
6. **An estimate**: what the plan needs, and what is left of your limits. "⚠ Probably not enough left" is a warning; you can still start, and the plan then waits for the next period on the way.
7. **Stop a point at 2× the estimate**: stops an item that uses more than twice its estimate. The plan then stops too. This is off unless you tick it.
8. **Cancel choice** closes the window without starting. ✕ and <kbd>Escape</kbd> do the same.
9. **▶ Start**.

The small **?** at the top right opens [the Help](02-getting-started.md#the-built-in-help) at this section, in a new tab; your choices stay as they are.

If somebody changes the plan while the window is open, Steward shows the new plan and asks you to check your choices again.

> **Tip:** For a plan you know, **Reading free** with **🎚 Fine-tune** works well: free the test machine, and leave the important machines on **ask**.

What you choose becomes the level and the rules of the main chat. You see them at the top of that chat, and you can change them while the plan runs; see [Rules for a machine](06-permissions-and-safety.md#rules-for-a-machine).

A plan can run only once at the same time, and a chat can run one plan. If a plan ended early, start it again: only the open items are done.

> **Note:** A person with the `user` role has no **Everything free** and no **✅ Everything the plan needs**, and the slider goes no further than **read-only**.

### On the phone

The choices are below each other. Scroll down for the machines and the models. The automatic choice is below the title of each item. **▶ Start** stays in view at the bottom.

![The access window on the phone.](../img/07b-run/access-phone.webp)

## Following a running plan

Stay in the main chat to follow the plan.

![A running plan: item 2 waits for permission, item 3 is busy.](../img/07b-run/running.webp)

1. The sub-chats of the items, below the main chat. A mark shows which one is busy or waiting.
2. The state of the plan: which items are active and whether something waits.
3. The items as circles: done, active, failed or open.
4. **⏹ Stop work plan** stops the plan and the running items. Items that are not finished stay open.
5. The requests of the items that wait for you.

| State | Meaning |
|---|---|
| busy | Items are working. |
| waiting for you (permission) | An item asks permission; see below. |
| waiting for you (context full) | The sub-chat of an item is full. Open it and choose. |
| waiting for the usage limit | The plan goes on after the reset. |
| waiting for a restart of Steward | An item continues after the restart. |
| paused | You had an item paused. |
| no activity | An item has been silent for half an hour. Look in its sub-chat. |

The chat gets a line for each event: ▸ started, ✓ done, ✗ failed, ■ stopped, ⏸ waiting, ↻ tried again. **↗ View sub-chat** opens the chat of that item.

Normally at most eight items run at the same time. The administrator can set another number.

### Answering for the items

The box "⏸ … sub-chat(s) waiting for your go" is above the input box. For each request you see the item, the machine and the command.

| Button | What it does |
|---|---|
| **Allow** | Allows this action, once. The button is there only when the whole action is on the card. |
| **Deny** | Refuses it. The item looks for another way, or fails. |
| **Skip question** | For a question from Claude: goes on without an answer. |
| **Open sub-chat** | Opens the chat of the item, with the full [permission window](06-permissions-and-safety.md#the-permission-window). |

If something is missing, the card says "Not shown in full here: open the chat to allow this." That happens when the action is long, when it holds hidden characters, and when a masked password or key holds a space or a sign with a meaning for the shell, because a second command could hide there. You can still deny it here.

The permission window of an item can also open in the main chat, over this list. **Later** puts it aside; the request stays in the list.

In the sub-chat you have more choices, such as a rollback point first. Note that **Allow everything in the whole work plan (every item, full auto)** there counts for all items, but not for the main chat: that keeps its own level.

If the same machine keeps asking, change the level in the main chat: it also applies to the running items. A free rule that you give the main chat counts for items that start later. Taking away a rule also counts for the running items. A stricter level, or a rule that you take away, also counts for the finished items of this run, because a background task may still work there.

The [bell](06-permissions-and-safety.md#everything-that-waits-for-you) shows these requests too, and you can receive them as [notifications](09-notifications-and-scheduled-tasks.md#notifications-on-your-devices).

### In a sub-chat

At the top of a sub-chat you see to which plan and item it belongs. **↩ to the main chat** goes back.

![The sub-chat of item 2, with the link to the main chat (1).](../img/07b-run/sub.webp)

You can type here to give the item a correction. The other items do not see it.

### Watching along and going on by itself

- **👀 Watch along** shows the active sub-chat live beside the main chat.
- **🌙 Decide when full**: when a sub-chat is full, Steward decides itself and the plan goes on. Without it, an item waits for your choice; after you have made room, **➡ Continue the work plan** lets it go on.

### Assistants of Claude

Claude can also start assistants inside one chat to do parts of the work. A block such as "🤖 2 working · 1 done" lists them. Choose a line to see more in the **Tasks** panel; see [Files and tasks from Claude](05-reading-answers-and-results.md#files-and-tasks-from-claude).

### Steering and changing a running plan

There are no separate buttons for this. Tell Claude in the main chat what you want, in your own words. Claude proposes the change and Steward asks your permission as usual.

| You say | What happens |
|---|---|
| "Tell item 3 to leave the old files alone." | The item gets the message during its work. |
| "Pause item 2." | The item pauses at the end of its current turn. If a background task is still running, it pauses when that task is done. It keeps its place, also after a restart of Steward. |
| "Let item 2 go on." | The item continues where it was. |
| "Stop item 4." | Only that item stops. |
| "Add an item that tests the backup, after item 3." | A new item comes at the end of the list. |
| "Drop item 5." | The item is crossed out and will not run. |
| "Let item 5 wait for item 4." | The order changes. |
| "Item 6 should also check the log." | The text of the item changes. |
| "Do item 3 again." | The item runs again in a fresh sub-chat. The old report is kept. |
| "Run only one item at a time." | From 1 to 10 items at once, or "default". |

- Item numbers never change. That is why a new item is always the last one, whatever it waits for.
- An item that has started cannot be rewritten, dropped or moved. Have it stopped and done again with a new text.
- An item that is finished and is being checked can no longer be paused.
- A change that would cause an error in the plan is refused.

If a change does not agree with what is already running, Claude shows the conflict and proposes a way out: undo the change, continue with it, or cancel. Until you have chosen, other changes are refused. Stopping is always possible.

Claude can only do this in the main chat of the plan. To stop everything, use **⏹ Stop work plan**.

### On the phone

The requests are directly above the input box. The state of the plan, the circles and **⏹ Stop work plan** are behind ⚙. **👀 Watch along** does not exist on the phone; use **↗ View sub-chat**. To steer or change the plan, type or dictate your wish in the main chat.

![A request of an item on the phone.](../img/07b-run/running-phone.webp)
![Behind ⚙: the state of the plan and the stop button.](../img/07b-run/options-phone.webp)

## Results and reports

When the last item is finished, the main chat gets a summary.

![The summary of a finished plan.](../img/07b-run/result.webp)

For each item you see the result, the estimate and the real use. The short answers of the items follow below it. Finished items are ticked in the plan file.

Each item also writes a full report in the reports folder of the server, in a folder with the name of the plan: `1.md` for item 1, and so on. If an item ran more than once, the older reports are kept beside it. Ask Claude in the main chat, for example: "What does the report of item 3 say about the errors?"

### When an item fails

An item has failed when Claude says so, when its answer has no result, or when its `Check:` ends with an error. Then:

1. Steward tries it again in a fresh sub-chat, one step higher: from Haiku to Sonnet, and from Sonnet to Opus. An item that already ran on Opus or Fable is not repeated.
2. If it fails there too, no new items start. Items that are already running finish first.
3. The plan ends as "aborted", and the summary says which items are open and why.

Work that a failed or stopped item had left running in the background is ended too. The chat then says 'The background task "…" was ended'.

Read the report or the sub-chat, solve the cause, and start the plan again. Only the open items run.

### On the phone

The summary is in the main chat. Scroll down for the answers of the items.

![The summary on the phone.](../img/07b-run/result-phone.webp)

## Limits and waiting

Your Claude subscription has a limit per five hours and per week; see [Session and weekly limits](10-status-and-usage.md#session-and-weekly-limits). A work plan takes them into account.

| Situation | What the plan does |
|---|---|
| The five-hour limit is used for 60% or more | One item at a time, counted over all running plans together. |
| The running items are expected to fill the five-hour limit | A new item waits until there is room. A smaller item that still fits may go first. |
| 95% used, or the next item would go above it | Starts nothing new. It goes on by itself after the reset. |
| The weekly limit is used for 95% or more, and you are more than 10 points ahead of the time that has passed in the week | One item at a time, and Sonnet instead of Opus. A model that you chose yourself stays. |
| The weekly limit is at 96% | Waits for the weekly reset. |
| The separate weekly limit for Fable is at 96% | Items that run on Fable wait for its reset. Items on other models go on. |
| An item waits for a planned restart of Steward | No plan starts a new item before the restart. |
| An item reaches the limit during its work | It pauses, and goes on in the same sub-chat after the reset. |

You do not have to do anything. The line in the chat gives the time of the reset. The percentages are the defaults; an administrator can change them.

### Waiting too long

Steward also watches for an item that seems to hang. After half an hour without activity you get a ⚠ line. If a wait inside an item can never end, a line with 🔎 says so, and Steward may start a separate chat that investigates without changing anything. If the main chat is on **Strict** or **Plan first**, that chat asks you for each thing it wants to read. Steward stops nothing for this reason in a plan that you watch. You decide.

Sometimes an item has finished its answer while a command, such as a long build, still runs in the background. The item is then judged when that command is done. In a plan that you watch, Steward keeps waiting, and gives a ⚠ line after 60 minutes. In an unattended plan, the item is judged after 60 minutes as it is.

### After a restart of Steward

A running plan goes on after a restart. The items continue in their own sub-chats, and what was paused or waiting stays so. If Steward restarts more than five times in ten minutes, it stops trying. The chat then tells you to check what the items did, and to start the plan again.

## Unattended plans

An unattended plan runs without you, for example at night. Its head contains `Unattended: yes`.

Unattended plans are off on a new installation. An administrator turns them on with **Allow unattended work plans**; see [Without questions](08-settings.md#without-questions). While that is off, such a plan runs as a normal plan and its questions wait for you. The chat of the plan says so.

| Situation | Normal plan | Unattended plan |
|---|---|---|
| An item asks permission | waits for you | denied at once |
| A sub-chat is full | waits for you, unless **🌙 Decide when full** is on | Steward decides |
| An item fails, also after the new attempt | the plan stops | only the items that wait for it are skipped |
| An item is silent for half an hour | a ⚠ line | stopped and resumed once; after that it fails |
| An answer without a result | failed | Claude gets one more turn to finish |

With `Retry at end: yes`, the failed items get another chance when everything else is done.

Because questions are denied, the access must be right **before** the start. Look at the line under the machines in the access window: "⚠ This plan runs unattended: with this choice every question of its items is denied on …". Free those machines, or accept that these items may fail.

When you tell Claude to start an unattended plan, it starts at once if the access is sufficient. If not, it waits with a ⚠ line for your choice in the access window.

> **Warning:** An unattended plan does what it may do without anybody watching. Free only the machines it needs, have the plan write to a test machine first, and make sure there is a recent backup.

Switch on [notifications](09-notifications-and-scheduled-tasks.md#notifications-on-your-devices) to hear when the plan is finished or something goes wrong.

### On the phone

You start and follow an unattended plan in the same way. Check the ⚠ line in the access window, below the machines, before you tap **▶ Start**.

![The warning for an unattended plan on the phone.](../img/07c-unattended/access-phone.webp)
