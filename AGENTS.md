# Local Cardboard

Local Cardboard helps Magic players find a card in stock at a local game shop and sends them to the shop, starting in Tulsa.

Install with `bun install --frozen-lockfile`. Check with `npm run typecheck`, `npm run lint` and `npm test`. GitHub Actions runs `npm run build`, so skip it on the shared server.

Before editing an area the session's Mem0 results missed, use `search_memories`. After compaction, a handoff or a provider switch, read the thread with `t3_thread_read` before editing.

Use the words in the [glossary](GLOSSARY.md). Keep side findings out of the current change and file them as the [Linear guide](docs/agents/linear.md) says.

## Read for your task

- Architecture, hosting or a decision: [architecture](docs/architecture.md).
- Shop stock, card images, Scryfall, MTGJSON or Moxfield: [data sources](docs/agents/data-sources.md).
- Imports, migrations or SQL: [database](docs/agents/database.md). Search syntax: [search words](docs/agents/search-words.md).
- UI: the [design-system skill](.claude/skills/design-system/SKILL.md), [design rules](DESIGN.md), [component index](src/components/INDEX.md) and [frontend](docs/agents/frontend.md). Paper boards: [designing with Ronny](docs/agents/design.md).
- Tests: [testing](docs/agents/testing.md).
- Pushing, reviewing or merging: [Git and CI](docs/agents/git.md).
- Session memory: [memory](docs/agents/memory.md).
