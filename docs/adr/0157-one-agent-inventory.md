# One inventory decides what every agent loads

Claude Code, Codex and Antigravity each kept their own skill folders, plugins and MCP configs on the server, and they drifted apart. So `src/tools/agent-inventory/inventory.toml` now lists every skill, plugin and MCP server all three load under T3. `npm run agents:apply` makes the server match it, and `npm run host:check` fails when they differ (Dec 2, 2026). Claude and Codex take every MCP server from T3's shared list and keep none of their own, while Antigravity keeps its web servers in its own `mcp_config.json`, because agy 1.5.20 drops web servers that T3 hands it. Codex loads none of ChatGPT's apps on the server.

## Considered Options

A plain file in `~/.agents` would have had no history or review, and its only backup would have been apply's own copies on the same disk. API keys for Context7 and Linear in T3's secret store would have avoided per-agent sign-ins, but that store is plaintext, so each agent signs in over OAuth. Routing Antigravity's web servers through T3 waits on agy: `host:check --live` warns once its ACP server accepts them.

## Consequences

`claude mcp remove` deletes the server's stored sign-in along with Claude's entry, so moving a server Claude signed in to onto T3's list costs one new sign-in.
