# The shared memory

For every agent. What Ronny has told agents about how to work, project state the repo does not record, and pointers to where things live are kept in Notion's Memories (decision 97). Claude, Codex and both Antigravity accounts read and write the same notes, and Ronny edits them in Notion.

## Before a task

- Search the memory with `notion-memory-search` for the area you are about to work in, before the first edit. Search again when the work moves to another area.
- The first time in a session, read Notion's own guidance first: the `notion://docs/memory` resource, or `notion-fetch` with that address when your agent cannot read resources.
- A note says what was true when it was written. Check a file, a command or a flag it names before relying on it.
- When your session has no Notion tools, say so in your reply to Ronny and carry on. Never guess what a note says.

## Saving a note

- Save one when Ronny corrects how you work, states a standing preference, or tells you something about the project that the repo does not record and a later session needs.
- The bar: the note would change how an agent works in a later session, and it outlasts the task it came from. What you just did, a plan and a status report do not pass it.
- One fact per note. Search first, and update the note that is already there instead of adding a second.
- Create it with `notion-create-pages` and `parent: "memory"`. Set `Type` to `Preference` for a correction or a standing preference, `Work` for project state, `Notes` for a pointer.
- A `Preference` note says why and when it applies. A `Work` note carries its date, written in full: Nov 23, 2026.
- End the note with the agent that wrote it, such as "Written by Codex."
- A decision with a real trade-off goes in `docs/adr/` and a term in `GLOSSARY.md` (`docs/agents/domain.md`). A memory note never takes the place of either.

## What never goes in

- Server facts, network addresses, host names, SSH targets, paths to keys or tokens, and account names. They belong in `SERVER.local.md`.
- Secrets.
- Anything the repo already records.

## Fixing and removing a note

- A wrong note: update it. One that no longer holds: move it to Notion's trash, where Ronny can restore it.
- Update the About page when its summary changes, as Notion's guidance says.

## Ronny's own pages

- The workspace also holds pages Ronny writes: plans, ideas, longer notes. Search and read them with `notion-search` and `notion-fetch` when the task touches them or Ronny points at one.
- Comment on them. Never edit them.
