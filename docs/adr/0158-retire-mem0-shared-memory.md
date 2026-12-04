# Retire Mem0 shared memory

Mem0 (decision 146) was removed from Claude Code, Codex and Antigravity (Dec 3, 2026). After five days of live capture (35,500+ events, 646 unique injected memories, 84 MB of local SQLite logs), its injected memories were mostly noise: one-off chat requests turned into permanent rules, stale plugin version logs, duplicates of git history and docs, and unmerged experiment branches saved as live repository facts (including a throwaway `/api/shops` route that never landed on `main`). Standing preferences now live in `AGENTS.md`, decisions in `docs/adr/`, terms in `GLOSSARY.md`, failed approaches in `Ruled out:` comments on Linear issues or PRs, and server facts in `SERVER.local.md`.

## Considered Options

Pausing Mem0 capture for a trial week would have kept three plugin installs, hooks, background flush workers and secret rules on the host without solving the extraction noise. Re-enabling per-agent local memory (such as Claude's `autoMemoryEnabled`) would drift across Claude, Codex and Antigravity again.

## Consequences

`npm run host:check` (H14 and H15) now checks that both Notion and Mem0 stay off across Claude, Codex and Antigravity, while keeping read-deny and permission checks in place for any leftover Mem0 credential files until they are deleted.
