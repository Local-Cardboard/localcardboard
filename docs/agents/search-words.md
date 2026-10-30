# Building a search word

For an M8 ticket that builds Scryfall search words. The ticket says which words; `ticket: <n>` in `src/lib/search/words.ts` finds them.

## Steps

1. **Measure on Scryfall** with `npm run scryfall:search` (usage comment in `src/tools/scryfall-search.ts`). Measure each comparison, a bad value, a pattern (`/…/`), negation, and every value the ticket names. Look up each card you name in the `localcardboard` database first.
2. **Record the measurements** in `docs/research/scryfall-search.md` §2, as a bold-titled block with the date (see "Rarity and EDHREC rank" there). Write what we do differently under "What we do" or "Not followed", with the reason.
3. **Write the tests first**, in the test file for the word group (`test/search-<group>.test.ts`), with fixtures from `test/search-fixtures.ts`.
4. **Mark the words `built`** in `src/lib/search/words.ts`, and remove their entry from `ticketWords` in `test/search-words.ts`. `test/search-word-tickets.test.ts` fails until every built word has a condition.
5. **Add the condition** in `src/db/search/`, and route the word to it from `termCondition` in `engine.ts`.
6. **Show it on the full card database** with `npm run search` (usage comment in `src/db/search/command.ts`).

## Reuse these first

- **Reading a value:** `Read<T>` and `problemOf` (`src/lib/search/read.ts`). A word's value rule, aliases and accepted comparisons go in its `WordSpec` in `words.ts`; `treatTerm` then turns away what the word can't take, before the database is reached.
- **Numbers:** `NUMBER`, `LEADING_NUMBER` and `PLUS_SIGNED` (`src/lib/search/stats.ts`) are the one number pattern. A number word carries `comparesNumbers` in `words.ts`.
- **Dates:** `readDate` (`src/lib/search/dates.ts`) reads a day, month or year as a period.
- **Comparisons in SQL:** `operator(comparison)` (`src/db/search/compare.ts`).
- **Sets:** `setsOf` in `src/db/search/sets.ts` finds the printings of the sets tied to the set a term names, by its code or its name; set fields come from `card_set` (decision 52).
- **Patterns:** `postgresPattern` (`src/lib/search/patterns.ts`) turns a Scryfall `/…/` into a Postgres one.
- **Value lists in SQL:** build the list as a named `const`, then put the name in the query (`CODING_STANDARDS.md`, Layout; lint checks it).

## Side by side

Tickets built at the same time each add to `words.ts`, `engine.ts` and research note §2. Keep each addition in its own block, so merging them keeps both sides.
