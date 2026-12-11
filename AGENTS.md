# Local Cardboard

Local Cardboard helps Magic players find a card in stock at a local game shop and sends them to the shop, starting in Tulsa. This repository holds the backend: PostgreSQL + PostGIS, imports, card search, deck checking, `/api/suggest`, and the Rust search daemon. The player-facing UI lives in a separate repository.

Install dependencies with `bun install --frozen-lockfile`. Install a system package with `sudo agent-pkg-install <name>`, which runs pacman without a password.

After a handoff or a provider switch, read the thread with `t3_thread_read` before editing. After a compaction, read only the parts the summary leaves unclear. Put files another agent must read in the worktree or `~/.t3/userdata/attachments`, never under `$TMPDIR` or `/tmp`.

Add a skill with `npx skills add <repo> -s <skill> -a universal --copy -y`. Remove one with `npx skills remove <skill> -y`.

Use the words in the [glossary](GLOSSARY.md). Write docs and comments in plain, short sentences. Explain unclear technical points in plain words, and lay out open trade-offs so Ronny can answer with short choices. Keep side findings out of the current change and file them as the [Linear guide](docs/agents/linear.md) says.

Before calling a change complete, trace the [player journey](docs/agents/journeys.md). Name the action, the records that own the answer and what uses it next. Check what happens when data is missing or changes. Prove the next action works and name any step the player still cannot take.

## Read for your task

Task guides live in `docs/agents/`:

- Architecture, hosting or a decision: [architecture](docs/architecture.md).
- Shop stock, card images, Scryfall, MTGJSON or Moxfield: [data sources](docs/agents/data-sources.md).
- Imports: [database](docs/agents/database.md). Search syntax: [search words](docs/agents/search-words.md).
- Tests: [testing](docs/agents/testing.md). Proving a change in the real app: the `verify-localcardboard` skill. Changing the search daemon's snapshots or fallback: the `verify-search-fallback` skill.
- Pushing, reviewing or merging: [Git and CI](docs/agents/git.md).
- The server, or proving server work on this machine: [server](docs/agents/server.md).
