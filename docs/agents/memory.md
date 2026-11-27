# The shared memory

For every agent. What Ronny has told agents about how to work, project state the repo does not record, and pointers to where things live are kept in Notion's Memories (decision 97). Claude, Codex and both Antigravity accounts read and write the same notes, and Ronny edits them in Notion.

No agent keeps notes of its own beside it. Claude's own memory folder is switched off for this repo (`autoMemoryEnabled` in `.claude/settings.json`), Codex's memory feature is off, and Antigravity has none.

## Before a task

- Search the memory with `notion-memory-search` for the area you are about to work in, before the first edit. Search again when the work moves to another area.
- The first time in a session, read Notion's own guidance first: the `notion://docs/memory` resource, or `notion-fetch` with that address when your agent cannot read resources.
- A note says what was true when it was written. Check a file, a command or a flag it names before relying on it.
- When your session has no Notion tools, say so in your reply to Ronny and carry on. Never guess what a note says.
- Each commit records whether you searched first (decision 133). A git hook reads T3's record of your thread and adds a `Memory-search:` trailer saying `searched`, `skipped` or `unknown`. `node src/tools/memory-search.ts` prints it for your checkout. CI fails a PR with a `skipped` commit unless its body has a line starting `Memory search skipped:` with the reason, such as "the session had no Notion tools".

## Saving a note

- Save one when Ronny corrects how you work, states a standing preference, or tells you something about the project that the repo does not record and a later session needs.
- The bar: the note would change how an agent works in a later session, and it outlasts the task it came from. What you just did, a plan and a status report do not pass it.
- One topic per note, titled for the topic and not the fact: "Dev site links", not "Send the tailnet link". Search first, and add to the note that is already there instead of making a second.
- Create it with `notion-create-pages` and `parent: "memory"`. Set `Type` to `Preference` for a correction or a standing preference, `Work` for project state, `Notes` for a pointer. Then read the new page back with `notion-fetch`: a search can miss a note for its first minute or two.
- A `Preference` note says why and when it applies. A `Work` note carries its date as a Notion date: `<date start="2026-11-23" />`.
- End the note with the agent that wrote it, such as "Written by Codex." Notion's own "Created by" shows Ronny's account for every agent.
- A decision with a real trade-off goes in `docs/adr/` and a term in `GLOSSARY.md` (`docs/agents/domain.md`). A memory note never takes the place of either.

## After a task

- When your change makes a note wrong (a decision, a file, a command, a flag, or project state it names), update that note before you finish and say which note in your reply.
- When you spot an out-of-date note on the way, fix it the same way.
- Removing a note still waits for Ronny.

## What never goes in

- Server facts, network addresses, host names, SSH targets, paths to keys or tokens, and account names. They belong in `SERVER.local.md`.
- Secrets.
- Anything the repo already records.

## Fixing and removing a note

- A wrong note: update it, and keep what is still true. One that no longer holds: ask Ronny before removing it. `notion-delete-pages` moves a note to Notion's trash only once he has confirmed that note.
- Leave the About page as it is unless Ronny asks for a change to it.

## Ronny's own pages

- The workspace also holds pages Ronny writes: plans, ideas, longer notes. Search and read them with `notion-search` and `notion-fetch` when the task touches them or Ronny points at one.
- Comment on them. Never edit them.
