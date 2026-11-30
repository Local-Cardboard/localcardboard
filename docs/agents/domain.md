# Terms and decisions

For any agent whose work settles what something is called or how something is decided. `GLOSSARY.md` holds the product's terms and `docs/adr/` its decisions. Both are kept current in the PR that changes them, whichever skill or playbook the work runs under.

## Before design work

- Read `GLOSSARY.md`, and the ADRs that touch the area: decision 4 is `docs/adr/0004-<name>.md`, and code and docs cite it as "decision 4".
- Work that contradicts an ADR says so before it goes ahead, naming the decision and why it is worth reopening. Ronny re-decides features, costs and outside rules; a technical decision is changed with its reason recorded.

## A term

- Add or change a term in `GLOSSARY.md` as soon as a conversation with Ronny settles it, in the same PR as the code that uses it.
- An entry is one paragraph under its section's heading: `**Term**:` on the first line, its meaning on the next, then, where other words were in use for it, `_Avoid_: word, word (why)`.
- Code, tests, comments, docs and what you write to Ronny use the glossary's term. Needing a word the glossary doesn't have is a sign: either the project already has a term for it, or there is a gap to settle with Ronny.
- `test/glossary.test.ts` reads the `_Avoid_` lines and fails on an avoided word in code, tests and agent docs. A new avoided word is checked from then on; one too ordinary to check goes in the test's `UNCHECKED` with its reason, and reviewers check those words by hand.
- Renaming a term renames it in code and docs in the same PR, and lists the old word under `_Avoid_`.

## A decision

Record a decision when a choice had a real alternative and someone would later ask why: a trade-off, a rule from outside (Scryfall, MTGJSON, a shop), or something measured. A choice the code makes obvious needs none.

- **New:** the next number, `docs/adr/00NN-<short-name>.md`, laid out like the others: `status: accepted` and `date` front matter, a `#` title that states the decision, the decision in one paragraph, then `**Why:**` with the reason and where it was agreed or measured, and `**Considered options:**` when alternatives were weighed.
- **Changed:** the file stays. Edit the decision and add a dated line under `**Changes:**`, such as "Nov 4, 2026, widened: …".
- **Withdrawn or replaced:** `status: withdrawn`, or `status: superseded by 00NN`, with a dated `**Changes:**` line.
- A rule in `AGENTS.md` or its linked guides, or a passage of `docs/architecture.md`, that restates a changed decision changes in the same PR, and `docs/architecture.md`'s "Last updated" line with it.
- `test/decision-references.test.ts` checks the layout, and that every decision cited anywhere has its file.
- `test/doc-names.test.ts` checks backticked repo paths and code names in `AGENTS.md`, `DESIGN.md`, `docs/architecture.md`, `docs/agents/`, repo skills other than vendor ones and each accepted ADR's decision, plus `npm run` scripts in all of them except ADRs.
