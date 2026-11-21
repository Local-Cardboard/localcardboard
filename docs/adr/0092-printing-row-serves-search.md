---
status: accepted
date: Nov 21, 2026
---

# A printing's row is laid out for search: lookup columns stay in it, and two sort keys and one index are stored for it

Three things about how `card_printing` is stored now follow from what every search reads. Its lookup columns are `STORAGE MAIN`, so Postgres compresses and moves out of the row only the stored card (`data`), and compresses a lookup column only when the row is still over 2 kB without it. A collector number's two sort keys are generated columns, `collector_digits` and `collector_plain`, as decision 52's lookup columns are. And a partial index, `card_printing_joke_idx`, holds what the joke-card rule tests for the printings not legal in Vintage. `test/schema.test.ts` fails when a lookup column of a printing is added without `STORAGE MAIN`.

**Why:** Measured Nov 21, 2026 on the full card database with a 15-mile Tulsa search area (the hillclimb in the PR that added this file). The joke-card rule read every printing in every search, 143 ms of a 150 ms name search; from the index it takes 5 ms. With the default storage Postgres had compressed every printing's legalities and moved one printing in twelve's rules text out of its row, and a search testing either on every printing undid that 110,861 times: a legality test over all printings took 170 ms, and 104 ms after. The collector number's keys were two pattern replacements for every matching printing, 95 ms of `f:commander`'s 890 ms.

**Considered options:**

- Rejected: storing `legalities` alone uncompressed. The longer rows pushed 28,100 printings' rules text out of the row, from 8,723, and text searches got 9% slower.
- Rejected: a table of joke cards kept by the Scryfall import. It answers in under a millisecond, but it is a second copy of the rule's result that an import has to keep right; the index can't be wrong.
- Not done: storing whether a printing is an extra, or is:default, on the printing. They cost a broad search about 110 ms and 50 ms, but each rule reads the set as well as the printing, and decision 59's rule changed five times in its first week; a stored copy would need a migration for each change.

The costs:

- The table's rows are 9% larger (198 MB to 215 MB), since legalities are no longer compressed for half the printings.
- A change to how collector numbers sort is a migration that rewrites the table, as for any generated column.
- The migration that sets the storage rewrites every printing once, about three minutes on the full card database.
