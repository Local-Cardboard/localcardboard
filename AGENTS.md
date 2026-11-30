# Local Cardboard

Local Cardboard helps Magic players in Tulsa find a card in stock at a local game shop and sends them to the shop.

Install dependencies with `bun install --frozen-lockfile`, never `npm install` or `npm ci`. Run scripts with npm on Node. `npm run typecheck` generates Next.js route types and runs Bun's checker. `npm run build` runs in GitHub Actions, not on the development server.

## Every task

- Before editing an area the session's Mem0 results didn't cover, search it with `search_memories`. After a handoff, compaction or provider switch, read the thread with `t3_thread_read` before the next edit. See [session context](docs/agents/memory.md).
- Code, tests, comments and docs use the words in [the glossary](GLOSSARY.md); `test/glossary.test.ts` fails on an avoided word.
- Decision 49 is `docs/adr/0049-*.md`. Read the decisions an area cites before changing it, and cite the one your code departs from.
- Never fix a side finding in the same thread. File it as the [Linear guide](docs/agents/linear.md) says, or list it in the finish report when the thread has no Linear tools.
- Stop only a process you started or one inside your worktree, by PID. Never kill by name or pattern (`pkill`, `killall`) or pause with `kill -STOP`: other agents share the machine. The one host exception is in the [shell guard guide](docs/agents/agent-guard.md).

## Read for your task

- Product language, architecture or hosting decisions — [terms and decisions](docs/agents/domain.md), [architecture](docs/architecture.md).
- Finding code and its dependencies — [code graph](docs/agents/code-graph.md).
- Shop stock, external requests, card images or credentials — [data sources](docs/agents/data-sources.md). For manual Scryfall queries, read [asking Scryfall](docs/agents/scryfall.md).
- Imports, migrations or SQL — [database and import rules](docs/agents/database.md). For search syntax, read [building a search word](docs/agents/search-words.md).
- Player or shop interfaces — [frontend](docs/agents/frontend.md). For Paper boards, read [designing with Ronny](docs/agents/design.md).
- Running commands or tests — [commands](docs/agents/commands.md). When writing or debugging tests, read [test isolation](docs/agents/testing.md).
- Pushing, reviewing or merging — [Git and CI](docs/agents/git.md).
- Shared-server limits, processes or blocked commands — [shell guard and host instructions](docs/agents/agent-guard.md).
