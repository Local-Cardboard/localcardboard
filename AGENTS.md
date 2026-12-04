# Local Cardboard

Local Cardboard helps Magic players find a card in stock at a local game shop and sends them to the shop, starting in Tulsa.

Install with `bun install --frozen-lockfile` and run scripts with npm on Node. Use `npm run typecheck` to generate Next.js route types and run Bun's checker. GitHub Actions runs `npm run build`. Skip local production builds on the shared server.

After compaction, a handoff or a provider switch, read the thread with `t3_thread_read` before editing. See [session context](docs/agents/memory.md).

Use the [glossary](GLOSSARY.md) in code, tests, comments, docs and replies. Write docs and comments in plain, short sentences; explain unclear technical points in plain words, and lay out open trade-offs clearly so Ronny can answer with short choices. Keep side findings out of the current change and follow the [Linear guide](docs/agents/linear.md) for filing and reporting them.

## Read for your task

- **Architecture, hosting or a design decision** — [architecture](docs/architecture.md) and [recording terms and decisions](docs/agents/domain.md).
- **Finding code and dependencies** — [code graph](docs/agents/code-graph.md).
- **Shop stock, card images, credentials, Scryfall, MTGJSON or Moxfield** — [data sources](docs/agents/data-sources.md). For manual Scryfall queries, use [asking Scryfall](docs/agents/scryfall.md).
- **Imports, migrations, schema or SQL** — [database and imports](docs/agents/database.md). For search syntax, use [building a search word](docs/agents/search-words.md).
- **UI, components, CSS, browser support or Next.js** — the [design-system skill](.claude/skills/design-system/SKILL.md), [frontend](docs/agents/frontend.md) and [design rules](DESIGN.md). Choose a component from the [component index](src/components/INDEX.md). For Paper boards, use [designing with Ronny](docs/agents/design.md).
- **Running, writing or debugging tests** — [testing](docs/agents/testing.md). For other scripts, use [commands](docs/agents/commands.md).
- **Pushing, reviewing, merging or changing CI** — [Git and CI](docs/agents/git.md).
- **Shared-server limits, process cleanup or a blocked shell command** — [shell guard and host instructions](docs/agents/agent-guard.md).
