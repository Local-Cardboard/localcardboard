---
status: accepted
date: Nov 27, 2026
---

# Autocomplete finds names through GIN trigram indexes, sets pg_trgm's typo bar in its own statement, and reads the start of names first

`suggest` (`src/db/search/suggest.ts`) finds names in `card_name` through two GIN trigram indexes: one on `folded`, for a name that is, starts with or holds the text, and one on `spaced`, for each typed word starting a word of the name (`~`) and for typo matches (`<%`). A typo match is a name at least 0.5 near by `word_similarity`, and `<%` reads that bar from `pg_trgm.word_similarity_threshold`. The statement's first step sets it with `set_config(..., true)`, and the typo scan can't start before that step's row is made. The setting lasts until the statement's transaction ends: the statement alone, or the caller's transaction when it has one, as the endpoint does. When the text starts 10 names, a first statement that reads only names starting with it gives the answer, and the full statement doesn't run. No other tier comes before those names, and a face matches the same way for every card that has it, so the answer is the same. Only a text holding a mark, whose match depends on the card's whole name, skips it.

**Why:** Linear LOC-127. `GET /api/suggest` answered in 37 to 41 ms at p95 against LOC-74's 30 ms target. Measured on verify-localcardboard's copy of the full card database (110,861 printings, 35,068 names), Nov 27, 2026:

- The GiST index on `spaced` took 3 to 6 ms for the word-start pattern, and 6 to 80 ms for the 50 nearest typo names. A short text ties thousands of names at the 50th distance, and Postgres read them all to order them by popularity (`sra` read 9,249). GIN answered each in under 2 ms. A longer GiST signature (siglen 256) brought the pattern to 1.2 ms, but the nearest-names scan stayed at 7 to 9 ms.
- A 2-letter text gives the middle-of-name scan no trigram, so it read all 35,068 names and ranked about 5,600 matches. `th` took 103 ms. 144 of the bench's 150 two-letter texts start 10 names.
- Over 33,328 texts (the bench's 2,834 and LOC-73's one-letter slips of the 1,000 most popular names), the new statements give the same answers and the same cards to `cardsAnswerReads` as before, once a tie that LOC-127 found was ordered the same way on both sides. `npm run eval:suggest` gives the same scores.

**Considered options:**

- Rejected: GiST's nearest-first scan without the popularity order, falling back to the full scan past 200 names. It needs no setting, but the scan alone took 7 to 15 ms.
- Rejected: setting the bar in a transaction of suggest's own. It adds three round trips, and in the caller's transaction a savepoint keeps the setting just as long unless it is rolled back.
- Not taken: skipping the typo scan when 10 names match by more than a typo (LOC-127's idea). With GIN the scan costs little for most texts, and the target was met without it.

The costs:

- Within a caller's transaction, a `<%` after suggest compares at 0.5. Search's own `<%` (`src/db/search/names.ts`) sets its bar each time.
- A text with fewer than 10 names starting it runs two statements.
