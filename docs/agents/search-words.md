# Building a search word

For an M8 ticket that builds Scryfall search words. The ticket says which words; `ticket: <n>` in `src/lib/search/words.ts` finds them.

## Steps

1. **Measure on Scryfall** with `npm run scryfall:search` (usage comment in `src/tools/scryfall-search.ts`). Measure each comparison, a bad value, a pattern (`/…/`), negation, and every value the ticket names. Look up each card you name in the `localcardboard` database first.
2. **Record the measurements** in `docs/research/scryfall-search.md` §2, as a bold-titled block with the date (see "Rarity and EDHREC rank" there). Write what we do differently under "What we do" or "Not followed", with the reason.
3. **Write the tests first**, in the test file for the word group (`test/search-<group>.test.ts`), with fixtures from `test/search-fixtures.ts`.
4. **Mark the words `built`** in `src/lib/search/words.ts`, and remove their entry from `ticketWords` in `test/search-words.ts`. `test/search-word-tickets.test.ts` fails until every built word has a condition.
5. **Add the condition** in the word group's file in `src/db/search/` (see "One file per word group").
6. **Show it on the full card database** with `npm run search`, every search you measured in one `--each` call (usage comment in `src/db/search/command.ts`). When the change touches what every search runs (`engine.ts`, `extras.ts`, `stock.ts`), also run `npm run search -- --every-word`: it must end with 0 slow and 0 refused. Compare counts like for like: ours with `include:unstocked` (and `include:extras` when Scryfall's side has `--extras`), Scryfall's with `game:paper`, since our database holds paper printings and no real stock yet. A research-note block can say "counts compared as in `docs/agents/search-words.md`" instead of spelling this out.

## Reuse these first

- **Reading a value:** `Read<T>` and `problemOf` (`src/lib/search/read.ts`). A word's value rule, aliases and accepted comparisons go in its `WordSpec` in `words.ts`; `treatTerm` then turns away what the word can't take, before the database is reached.
- **Numbers:** `NUMBER`, `LEADING_NUMBER` and `PLUS_SIGNED` (`src/lib/search/stats.ts`) are the one number pattern. A number word carries `comparesNumbers` in `words.ts`.
- **Dates:** `readDate` (`src/lib/search/dates.ts`) reads a day, month or year as a period.
- **Comparisons in SQL:** `operator(comparison)` (`src/db/search/compare.ts`).
- **Sets:** `setsOf` in `src/db/search/set-lookup.ts` finds the printings of the sets tied to the set a term names, by its code or its name, and `setTypeIs` those whose set has one of some set types; set fields come from `card_set` (decision 52).
- **Printing fields several groups read:** `printing-look.ts` (frames, frame effects, borderless, the picture's flags), `promo-types.ts` (`hasPromoType`, the special foils), `layout-lookup.ts` (`layoutIn`, tokens), `type-line.ts` (whole-word type patterns, the front face's type line) and `joke-printings.ts` (is:funny's joke cards), all in `src/db/search/`.
- **Patterns:** `postgresPattern` (`src/lib/search/patterns.ts`) turns a Scryfall `/…/` into a Postgres one.
- **Value lists in SQL:** build the list as a named `const`, then put the name in the query (`CODING_STANDARDS.md`, Layout; lint checks it).

## One file per word group

Each group of words a ticket builds gets its own files, named for what the words search:

- **Conditions:** `src/db/search/<group>.ts` exports a `WordGroup` (`src/db/search/word-group.ts`): each word's condition, and any `checks` only the database can make of a value, such as `date:`'s set code. `src/db/search/dates.ts` is a small example.
- **`is:` words:** a group answers its `is:` words in `isWords`, keyed by the value as `isValues` in `words.ts` lists it (`spotlight`, not its alias `story`). `has:x` is `is:x` and `not:x` is a negated `is:x`, so the one condition answers all three. Mark the value `built` in `isValues`; `test/search-word-tickets.test.ts` checks that exactly one group answers each built `is:` word. `src/db/search/content-warnings.ts` is the smallest example.
- **Routing:** one line in `WORD_GROUPS` in `engine.ts`, which routes each word to its group's `conditions` and each `is:` word to its group's `isWords`.
- **Tests:** `test/search-<group>.test.ts`. A group searching the set fixtures calls `searchSetData()` from `test/search-set-data.ts` for its database and helpers.

A piece two groups need goes in a file both import, as `setsOf` does in `set-lookup.ts`, not in either group's file; `test/search-word-groups.test.ts` checks it. A later ticket that will reuse a condition gets it from such a shared file too. The words built before #77 (names, colours, mana, stats, text) are still routed by their own lines in `termCondition`.

## Side by side

Tickets built at the same time each add a group file, a test file, a line in `WORD_GROUPS`, entries in `words.ts` and research note §2. Keep each addition in its own block, so merging them keeps both sides.
