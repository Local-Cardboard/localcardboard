# Local Cardboard

Local Cardboard helps Magic players find a card in stock at a local game shop and sends them to the shop, starting in Tulsa.

Install with `bun install --frozen-lockfile`. Install a system package with `sudo agent-pkg-install <name>`, which runs pacman and needs no password. Check with `npm run typecheck`, `npm run lint` and `npm test`.

After a handoff or a provider switch, read the thread with `t3_thread_read` before editing. After a compaction, read only the parts the summary leaves unclear.

Skills are in `.agents/skills`, and `.claude/skills` is a link to that folder. Add a skill with `npx skills add <repo> -s <skill> -a universal --copy -y`, which records it in `skills-lock.json`. Remove one with `npx skills remove <skill> -y`. Lint skips `.agents/skills`, so a repo skill keeps its JavaScript or TypeScript in `src/tools`.

Use the words in the [glossary](GLOSSARY.md). Write docs and comments in plain, short sentences; explain unclear technical points in plain words, and lay out open trade-offs clearly so Ronny can answer with short choices. Keep side findings out of the current change and file them as the [Linear guide](docs/agents/linear.md) says.

## Read for your task

- Architecture, hosting or a decision: [architecture](docs/architecture.md).
- Shop stock, card images, Scryfall, MTGJSON or Moxfield: [data sources](docs/agents/data-sources.md).
- Imports, migrations or SQL: [database](docs/agents/database.md). Search syntax: [search words](docs/agents/search-words.md).
- UI: the [design rules](DESIGN.md), [component index](src/components/INDEX.md) and [frontend](docs/agents/frontend.md). Paper boards: [designing with Ronny](docs/agents/design.md).
- Tests: [testing](docs/agents/testing.md). Proving a change in the real app: the `verify-localcardboard` skill. Changing the search daemon's snapshots or fallback: the `verify-search-fallback` skill.
- Pushing, reviewing or merging: [Git and CI](docs/agents/git.md).
- Session handoffs: [memory](docs/agents/memory.md).
