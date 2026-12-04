# One inventory decides what every agent loads

Claude Code, Codex and Antigravity each kept their own skills, plugins and MCP configs on the server, and they drifted apart. So `src/tools/agent-inventory/inventory.toml` lists every skill, plugin and MCP server all three load under T3, `npm run agents:apply` makes the server match it, and `npm run host:check` fails when they differ (Dec 2, 2026). T3 hands its shared MCP list to all three agents, so a server on it goes to each of them, and Antigravity may keep a web server in its own `mcp_config.json` instead. Linear and Paper sit in Claude's and Codex's own configs, and the UI and motion skills go to Claude and Codex only, because Antigravity's prompt drops tools and skills past a fixed size (Dec 4, 2026).

## Considered Options

A plain file in `~/.agents` would have had no history or review. API keys in T3's secret store would have saved per-agent sign-ins, but that store is plaintext, so each agent signs in over OAuth. Linear and Paper could have stayed on T3's list, but T3 can't leave one agent out of a server on its list.

## Consequences

Moving a server between T3's list and Claude's own config can cost Claude one new sign-in, since `claude mcp remove` deletes the stored sign-in with the entry.
