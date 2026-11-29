---
status: accepted
date: Nov 29, 2026
---

# Agents share one memory, kept in Mem0

What Ronny has told agents about how to work, project state the repo does not record, and pointers to where things live are kept in Mem0, through the `mem0` plugin (0.3.3) installed in Claude, Codex and Antigravity on this server. The plugin's hooks record each session and send it to Mem0 in batches, and Mem0 extracts memories from what was said: shared memories for this repository, which every agent reads, and personal ones for the account. The hooks also search Mem0 at a session's first prompt and add what they find to it, and an agent searches again with the plugin's `search_memories` tool. The plugin has no tool that writes a memory, so an agent keeps a fact by stating it plainly in its reply. Decisions, the glossary, `DESIGN.md` and `AGENTS.md` stay in the repo. Server facts stay in `SERVER.local.md`. An approach a task tried and ruled out goes on its Linear issue as a `Ruled out:` comment, where the next agent on that issue reads it. Commits no longer carry a `Memory-search:` trailer. How an agent uses the memory is in `docs/agents/memory.md`.

**Why:** Ronny decided it on Nov 29, 2026, retiring Notion's Memories and decision 133 with them.

- Notion's memory reached an agent only when it searched, and decision 133's trailer existed because agents skipped the search. Mem0's hooks search at the first prompt of every session, in each provider, with no step to skip.
- On Nov 29, 2026, Claude, Codex and Antigravity each recorded events and sent batches to Mem0, all under one `repo_id`, the repository's GitHub address (Linear LCB-242). Status checks in two worktrees gave the same `repo_id`.
- Notion needed three browser sign-ins on a server with no browser, each repeated when it lapsed. Mem0 needs one API key.

**Considered options:**

- Rejected: keep Notion and decision 133. Recall still depends on each agent remembering to search.
- Rejected: run both, Notion for notes Ronny edits and Mem0 for recall. Two stores drift, and an agent can't tell which holds the current note.
- Rejected: keep decision 133's trailer, pointed at `search_memories`. The hooks' search at the first prompt is not a tool call in T3's record, so a thread that relied on it would read `skipped`.
- Rejected: each provider's own memory (Claude's memory folder, Codex's memory feature). Each reaches one provider in three. Both stay off.

The costs:

- Mem0's model writes the memories from the session, so a wrong statement in a reply can become a memory, and a memory can say less than was meant. A correction is a later reply that states the fix plainly. The plugin sends each batch with `infer` on, so Mem0 updates a memory that a new fact contradicts.
- The plugin gives agents no way to edit or delete one memory. Its `forget` skill deletes every memory the account holds for the repository. Mem0's own dashboard and CLI work on one memory at a time, and only Ronny uses them.
- The automatic search runs once, at the first prompt. A task that moves to another area mid-session needs an agent's own `search_memories` call, a rule an agent can skip, as before.
- A fact said in a session reaches other sessions only once its batch is sent: every five exchanges, at a compaction, at the session's end, or after five idle minutes. T3 closes a delegated Antigravity session at once, so its last batch can wait until the next Antigravity session starts (LCB-242).
- Session text leaves the server: prompts, replies, changed file paths and failed commands, after the plugin redacts values that look like credentials. Server facts said in a session are captured too. `SERVER.local.md` stays where they are recorded.
- Antigravity's copy of the plugin runs with two local fixes, one from LCB-242, that reinstalling it undoes.
