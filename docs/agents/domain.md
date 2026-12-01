# Terms and decisions

For any agent whose work settles what something is called or how something is decided. `GLOSSARY.md` holds the product's terms and `docs/adr/` its decisions. Both are kept current in the PR that changes them, whichever skill or playbook the work runs under.

## Before design work

- Read `GLOSSARY.md`, and the ADRs that touch the area: decision 4 is `docs/adr/0004-<name>.md`, and code and docs cite it as "decision 4".
- Work that contradicts an ADR says so before it goes ahead, naming the decision and why it is worth reopening. Ronny re-decides features, costs and outside rules; a technical decision is changed with its reason recorded.

## A term

- Add or change a term in `GLOSSARY.md` as soon as a conversation with Ronny settles it, in the same PR as the code that uses it.
- Use the [glossary format](../domain-modeling/GLOSSARY-FORMAT.md) for the entry, its cross-references and its avoided synonyms.
- Code, tests, comments, docs and what you write to Ronny use the glossary's term. Needing a word the glossary doesn't have is a sign: either the project already has a term for it, or there is a gap to settle with Ronny.
- `test/glossary.test.ts` reads the `_Avoid_` lines and fails on an avoided word in code, tests and agent docs. A new avoided word is checked from then on; one too ordinary to check goes in the test's `UNCHECKED` with its reason, and reviewers check those words by hand.
- Renaming a term renames it in code and docs in the same PR, and lists the old word under `_Avoid_`.

## A decision

Use [Matt Pocock’s ADR format](../domain-modeling/ADR-FORMAT.md). Offer an ADR only when changing course would cost real work, a reader would need context to understand the choice, and the team chose between genuine alternatives.

For a new decision, increment the highest existing number in `docs/adr/`. Give it a short title and one paragraph of one to three sentences explaining the context, choice and reason. Add Considered Options or Consequences only when a rejected approach or a downstream effect is worth remembering.

When the implementation outgrows a decision, write its replacement, put the former approach in Considered Options and delete the old file. Delete a record that fails the filing criteria. Git preserves both. Update citations in code and docs to point readers to the current decision or to the guide that now owns the information.

`test/decision-references.test.ts` checks the numbered files, layout and citations. `test/doc-names.test.ts` checks references to current code in the decision. Reviewers judge the trade-off and whether an optional section earns its place.
