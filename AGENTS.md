# Local Cardboard

Local Cardboard helps Magic players in Tulsa find a card in stock at a local game shop and sends them to the shop.

Install dependencies with `bun install --frozen-lockfile`. Run scripts with npm on Node. Use `npm run typecheck` to generate Next.js route types and run Bun's checker. GitHub Actions runs `npm run build` off the development server.

Before editing an area the session's Mem0 results didn't cover, search it with `search_memories`. After a handoff, compaction or provider switch, read the thread with `t3_thread_read` before the next edit. See [session context](docs/agents/memory.md).

## Read for your task

- Product language, architecture or hosting decisions — [glossary](GLOSSARY.md), [terms and decisions](docs/agents/domain.md), [architecture](docs/architecture.md).
- Finding code and its dependencies — [code graph](docs/agents/code-graph.md).
- Shop stock, external requests, card images or credentials — [data sources](docs/agents/data-sources.md). For manual Scryfall queries, read [asking Scryfall](docs/agents/scryfall.md).
- Imports, migrations or SQL — [database and import rules](docs/agents/database.md). For search syntax, read [building a search word](docs/agents/search-words.md).
- Player or shop interfaces — [frontend](docs/agents/frontend.md). For Paper boards, read [designing with Ronny](docs/agents/design.md).
- Running commands or tests — [commands](docs/agents/commands.md). When writing or debugging tests, read [test isolation](docs/agents/testing.md).
- Pushing, reviewing or merging — [Git and CI](docs/agents/git.md). For side findings, issues and PR links, read [Linear](docs/agents/linear.md).
- Shared-server limits, processes or blocked commands — [shell guard and host instructions](docs/agents/agent-guard.md).
