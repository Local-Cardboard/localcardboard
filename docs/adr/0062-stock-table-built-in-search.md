---
status: accepted
date: Oct 29, 2026
---

# The stock table is built in search

The stock table is built in search, with the columns in §4, so search is written against the real table; M4 keeps the first importer, the matching rule and the report of lines that didn't match. Search reads stock through one narrow summary per printing and shop, so a later change to the table touches only that summary

**Why:**

- “As Ronny, I want search built against the real stock table (decision 62), so that M4 only has to fill it.” ([issue #35](https://github.com/healingpro/localcardboard/issues/35))
- “As the developer building M4, I want search to read stock through one narrow summary, so that a later change to the stock table touches only that summary.” ([issue #35](https://github.com/healingpro/localcardboard/issues/35))
- “Built in M8 so search is written against the real table; M4 fills it (decision 62).” ([`docs/architecture.md`, “4. Data storage”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/architecture.md#4-data-storage))

**Considered options**, from the Alternatives considered table ([`docs/architecture.md` §7](https://github.com/healingpro/localcardboard/blob/136b21d/docs/architecture.md#7-alternatives-considered)):

- Rejected: Building the stock table in M4 (stock). Search would be written against a stand-in and rewritten once the real table arrived
