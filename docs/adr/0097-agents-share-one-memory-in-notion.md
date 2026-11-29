---
status: superseded by 0146
date: Nov 23, 2026
---

# Agents share one memory, kept in Notion's built-in Memories

What Ronny has told an agent about how to work, project state the repo does not record, and pointers to where things live are kept in one place that Claude, Codex and both Antigravity accounts read and write: the Memories of a Notion workspace used only for Local Cardboard. Each agent connects to Notion's hosted MCP server by browser sign-in, saves and searches notes with Notion's own memory tools, and searches the memory before it starts a task. Ronny reads and edits the same notes in Notion. Agents add and update notes. A note is removed only once Ronny confirms it, which Notion's delete tool requires. On Ronny's own pages in the workspace they only comment. Decisions, the glossary, `DESIGN.md` and `AGENTS.md` stay in the repo. Server facts, and anything that names an address, a host, a key or an account, stay in `SERVER.local.md` on the server. Claude Code's own memory folder is switched off once its notes have moved. How an agent uses the memory is in `docs/agents/memory.md`.

**Why:** Ronny decided it on Nov 23, 2026. Only Claude kept notes, in a folder the other agents never read, so a correction given to one agent did not reach the others, and Ronny could not read or fix the notes himself. Notion's Memories are shared by every tool signed in to the same account, Ronny can edit them where he already works, and they are kept off this server, whose files are not backed up.

**Considered options:**

- Rejected: one folder of Markdown notes on the server, loaded into every agent. It adds nothing to run, but Ronny could not read or edit it outside a terminal, and it is not backed up.
- Rejected: a database of our own in Notion, reached with a token that needs no browser sign-in. Notion gives its memory tools only to a connection a person signed in to, so we would write the saving and searching rules ourselves, and Notion's own AI would treat the notes as ordinary pages. It stays the fallback if the sign-ins do not hold.
- Rejected: a script that lists the notes into every session at its start. Ronny turned it down on Nov 23, 2026. A standing rule to search before a task takes its place.
- Rejected: an outside memory tool (claude-mem, agentmemory, Memorix, basic-memory). The first three record what agents did and have a second agent summarise it, where the gap is hand-written notes. The fourth keeps Markdown notes but leaves the reading to the model's choice, as Notion does, without Notion's editing for Ronny.
- Not chosen now: a short "Now" page loaded into every session, saying what is in flight. A stale one misleads every agent. Looked at again after two weeks of use.

The costs:

- An agent learns a note only if it searches. A rule can be skipped where text already in the session cannot. If agents miss notes, the fix is the script above.
- Project notes are held by an outside service. Server details stay out of it for that reason.
- Three browser sign-ins on a server with no browser (Claude, Codex, and one that both Antigravity accounts share), each repeated when it lapses. Notion's docs do not say how long one lasts.
- Notion fixes the kinds of note: Profile, Preference, Work, People and Notes.
- Ronny took Notion's Business plan, $20 a member a month on Notion's pricing page on Nov 23, 2026. The Memories work on every plan; the fallback's token needs Business.

**Changes:**

- Nov 29, 2026, superseded by decision 146: Mem0 keeps the shared memory, recalled by its plugin's hooks in Claude, Codex and Antigravity. Notion's MCP servers come off every agent once that lands.
