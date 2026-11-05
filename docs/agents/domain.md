# Domain Docs

How the engineering skills should consume this repo's domain documentation when exploring the codebase.

## Before exploring, read these

- **`GLOSSARY.md`** at the repo root: the domain vocabulary. This is a single-context repo, with one glossary.
- **The ADRs** in `docs/adr/`: read the ones that touch the area you're about to work in. Decision 4 is `docs/adr/0004-<name>.md`, and code and docs cite it as "decision N".

## Recording terms and decisions

The `/domain-modeling` skill (reached via `/grill-with-docs` and `/improve-codebase-architecture`) records as it goes:

- A resolved term goes into `GLOSSARY.md` straight away.
- A decision becomes a new ADR in `docs/adr/`, numbered one past the highest there, laid out like the existing ones: `status` and `date` frontmatter, a short title, the decision, then **Why:** with the reason and a link to where it was agreed, and **Considered options** when alternatives were weighed.
- A changed decision keeps its file: edit the decision and add a dated line under **Changes**, e.g. "Oct 29, 2026, widened: …". A withdrawn one gets `status: withdrawn`, a replaced one `status: superseded by 00NN`, each with a dated Changes line.
- A Hard rule in `CLAUDE.md` that restates a changed decision changes with it, in the same PR.
- When a PR changes `docs/architecture.md`, its "Last updated" line changes in the same PR.

## Use the glossary's vocabulary

When your output names a domain concept (in an issue title, a refactor proposal, a hypothesis, a test name), use the term as defined in `GLOSSARY.md`. Don't drift to synonyms the glossary explicitly avoids.

If the concept you need isn't in the glossary yet, that's a signal: either you're inventing language the project doesn't use (reconsider) or there's a real gap (note it for `/domain-modeling`).

## Flag decision conflicts

If your output contradicts an ADR, surface it explicitly. Ask Ronny before re-deciding one about a feature, a cost or an outside rule; re-decide a technical one yourself and record why (CLAUDE.md):

> _Contradicts decision 33 (printings are never deleted), but worth reopening because…_
