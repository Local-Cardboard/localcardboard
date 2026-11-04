---
status: accepted
date: Oct 29, 2026
---

# The stock table is built in search

The stock table is built in search, with the columns in §4, so search is written against the real table; M4 keeps the first importer, the matching rule and the report of lines that didn't match. One stock module writes stock lines, taking one shop's whole stock at a time, and reads them: search reads stock only through its narrow summary per printing and shop, and the card page reads a card's stock lines through it, so a later change to the table touches only that module

**Why:**

- “As Ronny, I want search built against the real stock table (decision 62), so that M4 only has to fill it.” ([issue #35](https://github.com/healingpro/localcardboard/issues/35))
- “As the developer building M4, I want search to read stock through one narrow summary, so that a later change to the stock table touches only that summary.” ([issue #35](https://github.com/healingpro/localcardboard/issues/35))
- “Built in M8 so search is written against the real table; M4 fills it (decision 62).” ([`docs/architecture.md`, “4. Data storage”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/architecture.md#4-data-storage))

**Considered options**, from the Alternatives considered table ([`docs/architecture.md` §7](https://github.com/healingpro/localcardboard/blob/136b21d/docs/architecture.md#7-alternatives-considered)):

- Rejected: Building the stock table in M4 (stock). Search would be written against a stand-in and rewritten once the real table arrived

**Changes:**

- Nov 4, 2026, widened (Ronny, in the grilling after the whole-repo architecture review): the summary's module is also the only code that writes stock lines, and the card page reads through it. Decision 66's test checks that only the stock module writes stock lines, and only the dev seeder and tests write made-up ones
