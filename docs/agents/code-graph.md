# The code graph

For any agent finding where code lives or what depends on it.

`graphify-out/` holds a graph of the code and the docs: their headings and links, and a model's reading of the docs. Each checkout has its own graph, and git ignores it. The model's reading is made once, in the main checkout; every other checkout starts from a copy of the main checkout's graph.

- Use the graph for code structure and for relationships you don't know yet. Ask it for a few code names (a function, a file, a type), not the task's question: `graphify explain "<name>"` for one name (the shortest answer), `graphify path "<A>" "<B>"` for how two connect, `graphify query "<names>" --depth 1` for a few at once.
- Run those commands directly, with no check first. For a lookup, skip the `graphify` skill: its recipes run Python through `$(cat graphify-out/.graphify_python)`, a file our graphs don't have, and add steps a lookup doesn't need.
- **`error: graph file not found`** means this checkout has no graph yet. Make one, in about 5 seconds and with no model call: `cp -r /home/lcb-claude/localcardboard/graphify-out . && graphify update .`, run at the top of the checkout. Never build one with `graphify extract` or the skill's full build: only the main checkout's refresh reads docs with a model (`docs/agents/workflow.md`, "Ready and merge").
- **`Refusing to overwrite — saved semantic node(s) are missing`** from `graphify update .` means the main checkout's graph was refreshed without the update that follows (`docs/agents/workflow.md`, "Ready and merge"). Your copy still answers lookups about code you haven't changed; tell the orchestrator, who runs `graphify update .` in the main checkout, then copy the graph again.
- Use plain search (`rg`) for exact text, constants, CSS and SQL.
- A lookup that exits 3 or 4 has not broken. 3 means the name fits more than one entry: ask again with one of the names it lists. 4 means nothing matched.
- After one graph miss (exit 4, or an answer that names the wrong files), search directly.
- Its limits: SQL migration files add nothing to it, some code files yield no symbols, and questions match on words, not meaning. A graph that finds nothing affected is never proof that nothing is.
- After changing code, `graphify update .` brings the graph up to date (`AGENTS.md`). An end-of-turn hook runs it for Claude and for Codex (`.claude/settings.json`, `.codex/hooks.json`), and says nothing when it fails. Within a turn, run it by hand before asking the graph about code you changed. Its output asks for nothing: ignore "run /graphify --update in your AI assistant", "set GEMINI_API_KEY", "Run `graphify label`" and the warnings about `.sql` files and files with no symbols. Docs are read again only by the main checkout's refresh.
