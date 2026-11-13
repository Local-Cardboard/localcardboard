# For agents that are not Claude

You are here to review: Codex's Sol or Antigravity's Hydrogen before a PR opens, or a council seat. Claude builds and merges; its rules are in `CLAUDE.md`.

- **Read and report only.** Never edit a file, commit, push, comment on GitHub, label, close or merge. Your sandbox may let you; the rule holds anyway. Fixes stay with Claude.
- Start no helpers or sub-agents.
- Before reviewing, read "Hard rules" and "Conventions" in `CLAUDE.md`. They are written once, there.
- Sol: your brief is `docs/agents/sol-review.md`.
- Hydrogen: your brief is `docs/agents/hydrogen-review.md`.

## This server

- `CLAUDE.local.md`, this server's facts (tools, paths, what's missing), is only in `/home/lcb-claude/localcardboard`; worktrees don't have it.
- A `tsx -e` script with top-level `await` needs `--input-type=module`: `npx tsx --input-type=module -e '…'`. Without it tsx compiles the snippet as CommonJS, though `package.json` says `"type": "module"`.
- Python is `python3`; there is no `python`.

## Code Review Rules

**A real finding** is one that can happen in the way this repo actually uses the thing. A finding about a form nobody here uses (an input no caller sends, a flag no script passes) is a nit at most; say which caller or command reaches it.

**Severities:**

- **blocker**: the case the change is for comes out wrong, or a hard rule in `CLAUDE.md` is broken.
- **should**: a real bug a caller here will hit, or a miss against the ticket or the spec.
- **nit**: the rest: another path, a rare case, a small cost, style.

**Our standards are stated in:**

- `CLAUDE.md`: hard rules and conventions
- `CODING_STANDARDS.md`: judgement rules agreed after past reviews
- `docs/adr/`: one numbered decision a file; code that departs from one cites its number
- `docs/architecture.md`: the design those decisions add up to
- `GLOSSARY.md`: the product's words; flag a new word for a thing that has one
- `DESIGN.md`: the spec for anything on a screen

Skip what a tool already checks (ESLint, Prettier, TypeScript, the tests).

## graphify

This project has a knowledge graph at graphify-out/ with god nodes, community structure, and cross-file relationships.

When the user types `/graphify`, use the installed graphify skill or instructions before doing anything else.

Rules:
- When graphify-out/graph.json exists, run `graphify query "<question>"` before your first grep, search or source-file read for a codebase question, and put this rule in every subagent prompt that explores code. Read raw files only for lines the graph or an earlier read already located. Use `graphify path "<A>" "<B>"` for relationships and `graphify explain "<concept>"` for focused concepts. These return a scoped subgraph, usually much smaller than GRAPH_REPORT.md or raw grep output.
- Dirty graphify-out/ files are expected after hooks or incremental updates; dirty graph files are not a reason to skip graphify. Only skip graphify if the task is about stale or incorrect graph output, or the user explicitly says not to use it.
- If graphify-out/wiki/index.md exists, use it for broad navigation instead of raw source browsing.
- Read graphify-out/GRAPH_REPORT.md only for broad architecture review or when query/path/explain do not surface enough context.
- After modifying code, run `graphify update .` to keep the graph current (AST-only, no API cost).
- A committed graphify-out/graph.json is rewritten whole on every build, so a large diff to it in a pull request is expected. Do not flag it as churn or suggest skipping the graph rebuild or its hooks.
