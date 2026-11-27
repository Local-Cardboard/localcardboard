---
status: accepted
date: Nov 27, 2026
---

# Autocomplete finds names through GIN trigram indexes, sets pg_trgm's typo bar in its own statement, and ranks the start of names first

`suggest` (`src/db/search/suggest.ts`) finds names in `card_name` through two GIN trigram indexes: one on `folded`, for a name that is, starts with or holds the text, and one on `spaced`, for each typed word starting a word of the name (`~`) and for typo matches (`<%`). A typo match is a name at least 0.5 near by `word_similarity`, and `<%` reads that bar from `pg_trgm.word_similarity_threshold`. The statement's first step sets it with `set_config(..., true)`, and the typo scan can't start before that step's row is made. The setting lasts until the statement's transaction ends: the statement alone, or the caller's transaction when it has one, as the endpoint does. The one statement first ranks only the names the text is or starts. When 10 come back, they are the answer, and the ranking of every match never runs. No other tier comes before those names, and a face matches the same way for every card that has it, so the answer is the same. Only a text holding a mark, whose match depends on the card's whole name, skips it.

**Why:** Linear LOC-127. `GET /api/suggest` answered in 37 to 41 ms at p95 against LOC-74's 30 ms target. Measured on verify-localcardboard's copy of the full card database (110,861 printings, 35,068 names), Nov 27, 2026:

- `npm run bench:suggest`, main and this change in turn, twice each, on the same copy at 1 to 5 busy cores of 12: warm p95 from 32.7 ms to 6.5 ms (median of 10 runs; 32.0 to 41.0 before, 6.2 to 6.9 after), and for texts under 3 letters from about 76 ms to about 8.5 ms.

- The GiST index on `spaced` took 3 to 6 ms for the word-start pattern, and 6 to 80 ms for the 50 nearest typo names. A short text ties thousands of names at the 50th distance, and Postgres read them all to order them by popularity (`sra` read 9,249). GIN answered each in under 2 ms. A longer GiST signature (siglen 256) brought the pattern to 1.2 ms, but the nearest-names scan stayed at 7 to 9 ms.
- A 2-letter text gives the middle-of-name scan no trigram, so it read all 35,068 names and ranked about 5,600 matches. `th` took 103 ms. 144 of the bench's 150 two-letter texts start 10 names.
- Over 33,328 texts (the bench's 2,834 and LOC-73's one-letter slips of the 1,000 most popular names), the new statements give the same answers and the same cards to `cardsAnswerReads` as before, with decision 135's order for a card whose faces tie (LOC-140) added to main too. Before that order, main picked such a card's face by how Postgres ran the query. `npm run eval:suggest` gives the same scores.

**Considered options:**

- Rejected: GiST's nearest-first scan without the popularity order, falling back to the full scan past 200 names. It needs no setting, but the scan alone took 7 to 15 ms.
- Rejected: ranking the start of names in a statement of its own, and every match in a second when fewer than 10 come back. Postgres starts `statement_timeout` again for each statement, so the endpoint's 200 ms limit (`readsBefore`) would allow nearly twice that (found by LOC-127's independent review).
- Rejected: setting the bar in a transaction of suggest's own. It adds three round trips, and in the caller's transaction a savepoint keeps the setting just as long unless it is rolled back.
- Not taken: skipping the typo scan when 10 names match by more than a typo (LOC-127's idea). With GIN the scan costs little for most texts, and the target was met without it.

The costs:

- Within a caller's transaction, a `<%` after suggest compares at 0.5. Search's own `<%` (`src/db/search/names.ts`) sets its bar each time.
- A text with fewer than 10 names starting it ranks those first for nothing: 0.1 ms for `lightnig bolt` and 0.15 ms for `sol r` (`EXPLAIN ANALYZE` on the full card database).
