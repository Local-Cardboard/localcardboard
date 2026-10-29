# Domain Docs

How the engineering skills should consume this repo's domain documentation when exploring the codebase.

## Before exploring, read these

- **`GLOSSARY.md`** at the repo root: the domain vocabulary. This is a single-context repo, with one glossary.
- **The decision log**, `docs/architecture.md` §8: read the decisions that touch the area you're about to work in. It serves as this project's ADRs, in place of `docs/adr/`.

## Recording terms and decisions

The `/domain-modeling` skill (reached via `/grill-with-docs` and `/improve-codebase-architecture`) records as it goes:

- A resolved term goes into `GLOSSARY.md` straight away.
- A decision goes into the decision log as a new numbered row: date, decision, status. Where a skill says to write an ADR, this row is the ADR.
- A changed decision is edited in its own row with a dated note, e.g. "(widened Oct 29, 2026, …)"; a withdrawn one is struck through and marked Withdrawn.
- A Hard rule in `CLAUDE.md` that restates a changed decision changes with it, in the same PR.
- The "Last updated" line at the top of `docs/architecture.md` changes in the same PR.

## Use the glossary's vocabulary

When your output names a domain concept (in an issue title, a refactor proposal, a hypothesis, a test name), use the term as defined in `GLOSSARY.md`. Don't drift to synonyms the glossary explicitly avoids.

If the concept you need isn't in the glossary yet, that's a signal: either you're inventing language the project doesn't use (reconsider) or there's a real gap (note it for `/domain-modeling`).

## Flag decision conflicts

If your output contradicts a decision in the log, surface it explicitly, and ask Ronny before re-deciding it (CLAUDE.md):

> _Contradicts decision 33 (printings are never deleted), but worth reopening because…_
