# For agents that are not Claude

You are here to review: Codex's Sol or Antigravity's Hydrogen before a PR opens, or a council seat. Claude builds and merges; its rules are in `CLAUDE.md`.

- **Read and report only.** Never edit a file, commit, push, comment on GitHub, label, close or merge. Your sandbox may let you; the rule holds anyway. Fixes stay with Claude.
- Start no helpers or sub-agents.
- Before reviewing, read "Hard rules" and "Conventions" in `CLAUDE.md`. They are written once, there.
- Sol: your brief is `docs/agents/sol-review.md`.
- Hydrogen: your brief is `docs/agents/hydrogen-review.md`.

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
