# The code graph

For any agent finding where code lives or what depends on it.

`graphify-out/` holds a graph of the code and the docs: their headings and links, and a model's reading of the docs. Each checkout builds its own graph, and git ignores it. The model's reading is made once, in the main checkout, and copied into each worktree.

- Use the graph for code structure and for relationships you don't know yet. Ask it for a few code names (a function, a file, a type), not the task's question: `graphify query "<names>"`, `graphify explain "<name>"`, `graphify path "<A>" "<B>"`.
- Ask through the `graphify` command, as above. The `graphify` skill's own recipes run Python through `$(cat graphify-out/.graphify_python)`, a file only the skill's full build writes; our graphs are built by the command, so that file is never there and those recipes fail.
- Use plain search (`rg`) for exact text, constants, CSS and SQL.
- After one graph miss, search directly.
- Its limits: SQL migration files add nothing to it, some code files yield no symbols, and questions match on words, not meaning. A graph that finds nothing affected is never proof that nothing is.
- A fresh worktree has no graph until it is set up (`docs/agents/builder-brief.md`, "Start", step 2). After changing code, `graphify update .` brings it up to date (`AGENTS.md`).
