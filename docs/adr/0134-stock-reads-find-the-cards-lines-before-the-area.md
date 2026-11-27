---
status: accepted
date: Nov 27, 2026
---

# A read of some cards' stock finds their lines first, and only then keeps those at counted shops

`cardsStock`, the deck check's stock read, and `cardStock`, a card's page's, read the in-stock lines of the cards' shown printings at every shop as a set of their own (a `MATERIALIZED` CTE in `countingLines`, `src/db/stock.ts`), and only then join that set to the counted shops. Postgres plans the set without the shops, so its guess about a search area can't choose how the stock is read.

**Why:** Linear LOC-60. PostGIS's estimate for `ST_DWithin` on `shop.location` gives one shop in the area however many it holds, with or without `ANALYZE shop`. Joined in one go, Postgres started from that one shop and read every line the area's 16 shops hold, 88,461 on a copy of the development database, then looked up each line's printing. Measured on Nov 27, 2026 with `npm run stock-reads` on that copy, in alternating runs on a busy machine (the quietest runs here), the deck read with a search area for the 14 cards of `test/fixtures/moxfield-deck.json`:

- 190 ms before, 19 ms after; without an area, 17 ms both ways. The whole deck check with an area went from 195 to 334 ms to 35 to 80 ms.
- With 5 times the stock (442,305 lines), 405 to 523 ms before, 56 to 67 ms after. A card's stock for Plains, with 833 shown printings, went from 760 to 1,040 ms to 45 to 62 ms.
- Both reads returned the same lines before and after, for the deck, 300 stocked cards cut at 500 lines, and each of the deck's cards, with a 15-mile area, a 3-mile one and none.

**Considered options:**

Each was written as SQL for the same 14 cards and area and timed on the same copy, on a busy machine, against the old read and the chosen form.

- Rejected: only the cards' printings in a `MATERIALIZED` CTE, as LOC-60 suggested. Postgres still started from the area's one guessed shop and hashed every line it holds. One `EXPLAIN ANALYZE` each: 82 ms, against 442 ms for the old read and 37 ms for the chosen form.
- Rejected: reading the counted shops' IDs first and passing them as a list. Over 5 alternating rounds of 15 runs it was as fast, 34 ms against 37 ms (the old read: 362 ms), but each read would take a second statement and match each line to its shop's slug and distance in code.
- Rejected: making Postgres look up each printing's lines by `stock_line_scryfall_id_idx` (`enable_seqscan` off). In the same rounds it was slower at this size, 48 ms, and it needs a setting inside the read's transaction.

The costs:

- The set holds the cards' lines at every shop, inside the area or not. When there are shops far beyond any area, it reads lines a read starting from the area's shops would skip.
- With Postgres's default `random_page_cost` of 4, it still reads the whole stock table to build the set, at 88,461 lines and at 442,305. That is the cheaper plan at those sizes: looking up each printing instead took as long or longer. It grows with the whole stock table, not with the stock in the area, until Postgres judges the index cheaper.
