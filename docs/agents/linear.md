# Linear

For every agent. Local Cardboard's work is tracked in the Linear team `LCB` of the Local Cardboard workspace (decision 150). Claude, Codex and Antigravity each reach it through Linear's MCP server `linear`, signed in as Ronny over OAuth. Claude and Codex get it from T3's shared list, and Antigravity from its own config, as the agent inventory (`src/tools/agent-inventory/inventory.toml`) sets. Codex loads none of ChatGPT's apps on the server, its Linear app included, so Linear's tools don't appear twice.

All three providers act as Ronny, so Linear shows Ronny as the creator of every issue. The issue's body names the provider that filed it.

## What deserves an issue

File side findings through the Linear connector in team `LCB`. Keep side fixes out of the current thread and file no GitHub issue. File an issue only for one of these:

- A bug, where something works wrong for a player, a shop or an agent.
- A check that is broken, or one that passes while the thing it checks is broken.
- A security gap, or a gap in how the server or the agents are set up.
- A product question that needs Ronny's call. It gets the `needs-decision` label.

Related mechanical clean-ups go in one issue. A list of exports Knip reports as unused is one issue, not one per export.

Don't file:

- A log, a status report, or a note that a step was slow. An issue is never a log that comments keep adding to. LCB-209 was one, and it is retired.
- Something the current PR fixes. The PR says what it fixed.
- A finding that is already filed. Comment on the open issue with the new evidence.
- A wording nit that misleads no player and no agent. Mention it in the thread's finish report.
- One finding split into many issues, such as one per file. Unrelated problems get one issue each.
- A question for Ronny with no task behind it. Ask it in the thread.

## Filing an issue

1. Search first. Call `list_issues` with `team: "LCB"` and a `query` of two or three distinctive words, such as a file name, a function or error text. Read the open and closed matches.
2. When an open issue matches, add your evidence to it with `save_comment` and stop.
3. When a Done issue matches and the problem is back, file a new issue and name the old one in `relatedTo`.
4. Create the issue with `save_issue`, with the fields in the next list.
5. Name the new issue, as `LCB-n`, in the thread's finish report.

The fields for `save_issue`:

- `team: "LCB"`.
- `state: "Triage"`. Without it, an issue you create can skip Triage.
- No `priority`. Ronny sets every priority when accepting the issue from Triage.
- `title`: the problem or the ask, short, in `GLOSSARY.md`'s words.
- `description`: the `Agent finding` template below.
- `labels`: one label from each of the `Type`, `Area` and `Visibility` groups. Add `needs-decision` or `search-parity` when one applies.
- `project` only when the issue belongs to the project of the work in hand.
- `relatedTo`, `blockedBy` or `parentId` when one applies.

To change the labels of an existing issue, use `addLabels` and `removeLabels`. Never pass `labels` on an update, as it replaces the issue's whole label set.

When you think a finding is urgent, such as the live site broken for players, say why under **Why it matters** and in the finish report. The priority stays blank.

When a thread has no Linear tools, list each finding in the finish report, with the template's parts, for someone else to file.

## The labels

Use only these labels. Pick exactly one from each group.

| Group | Labels |
| --- | --- |
| `Type` | `Bug` (something is wrong), `Feature` (something new for players or shops), `Improvement` (anything else, such as tooling, docs, speed or clean-up) |
| `Area` | `search`, `stock`, `shops`, `design`, `docs`, `tooling`, `imports` |
| `Visibility` | `player-visible` (a player sees the change, in a screen, its words, search results or the design), `backend` (no player sees it: internal code, data, tests or tooling) |

Two flags are added only when they apply:

- `needs-decision`: Ronny must choose something before work can start.
- `search-parity`: a search answer differs from Scryfall's.

`Visibility` says only whether a player sees the change. It never means that you may start work.

## The template

The team template is `Agent finding`. Write the description in this shape, with the provider that filed it on the **Found while** line:

```markdown
**What's wrong:** <one or two sentences: what is wrong, or what to do>

**Why it matters:** <who notices, and what breaks or slows down>

**Done when:** <a check anyone can run: a test, a command or a page>

**Found while:** <LCB-n or PR #n, and the T3 thread>. Filed by: <Claude, Codex or Antigravity>

+++ Agent notes

- Evidence: <commands run and their output, file:line, links>
- Tried or ruled out: <what was tried and why it failed, with the date>
- Related: <LCB-n, PR #n, decision n>

+++
```

The part above `+++ Agent notes` is for Ronny. Use player and shop words there when the issue is `player-visible`. The collapsible part holds the detail for the next agent.

## Working an issue

- Start an issue without asking only when its status is `Todo` and it has no `needs-decision` label.
- When you start, set the issue to `In Progress` with `save_issue`, passing its `id` and `state: "In Progress"`.
- A draft PR keeps the issue in `In Progress`. A PR opened ready for review moves it to `In Review`, and the merge moves it to `Done`. GitHub's link to Linear makes these moves.
- Never move an issue to `Done` by hand when a PR will close it.
- When an approach fails, add a comment to the issue that starts with `Ruled out:`. Name what was tried, what showed it failed, and the date (`docs/agents/memory.md`).

## Linking a PR

Every PR body has one line for each issue it touches:

- `Fixes LCB-n` when the PR finishes the issue.
- `Refs LCB-n` when the PR does part of it.
- `No Linear issue: <reason>` when no issue applies.

Several issues can share a line, as in `Fixes LCB-1, LCB-2`. A bare `LCB-n` in a PR body links nothing, and neither does a magic word in a PR comment.

## Agents never

- Accept or decline an issue in Triage.
- Set or change a priority.
- Start work on an issue in Triage or Backlog, or on one with `needs-decision`, unless Ronny asks for it in the thread.
- Create, rename, edit, retire or delete a label, project, milestone, view, template or initiative.
- Cancel an issue or mark it Duplicate while it has an open linked PR. Linear then closes that PR.
- File an issue in GitHub Issues.
