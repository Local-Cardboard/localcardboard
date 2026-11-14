# Code review

For any agent reviewing code, on either vendor: what counts as a finding, how severe it is, and where our standards are written. A reviewer started for one ticket or one branch also gets `docs/agents/review-brief.md`.

**A real finding** is one that can happen in the way this repo actually uses the thing. A finding about a form nobody here uses (an input no caller sends, a flag no script passes) is a nit at most; say which caller or command reaches it.

**Severities:**

- **blocker**: the case the change is for comes out wrong, or a hard rule in `AGENTS.md` is broken.
- **should**: a real bug a caller here will hit, or a miss against the ticket or the spec.
- **nit**: the rest: another path, a rare case, a small cost, style.

**Our standards are stated in:**

- `AGENTS.md`: hard rules
- `CODING_STANDARDS.md`: judgement rules agreed after past reviews
- `docs/adr/`: one numbered decision a file; code that departs from one cites its number
- `docs/architecture.md`: the design those decisions add up to
- `GLOSSARY.md`: the product's words, and the team's under "How we work"; flag a new word for a thing that has one, and in a changed doc a word it says to avoid (a nit)
- `DESIGN.md`: the spec for anything on a screen

Leave to the tools what they report (ESLint, Prettier, TypeScript, a failing test). Whether the tests cover the change is still yours to judge.
