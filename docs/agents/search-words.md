# Building a search word

For a ticket that builds Scryfall search words. The ticket says which words or values; each has its entry in `searchWords` in `src/lib/search/words.ts`, under the word.

## Steps

1. **Measure on Scryfall** with `npm run scryfall:search` (usage comment in `src/tools/scryfall-search.ts`). Measure each comparison, a bad value, a pattern (`/…/`), negation, and every value the ticket names. A rule that drops or folds characters (a set name squashed) is measured for every kind of character the data holds, not just the examples' (#167 dropped every mark, though Scryfall keeps brackets; the review caught it). Look up each card you name in the `localcardboard` database first.
2. **Record the measurements** in `docs/research/scryfall-search.md` §2, as a bold-titled block with the date (see "Rarity and EDHREC rank" there). Write what we do differently under "What we do" or "Not followed", with the reason. A value or comparison Scryfall silently answers with nothing (`s!=`, `lang!=ja`, `usd>abc`) is ignored here with a warning, and goes under "Not followed" (Ronny, Nov 1, 2026).
3. **Write the tests first**, in the test file for the word group (`test/search-<group>.test.ts`), with fixtures from `test/search-fixtures.ts`.
4. **Mark the words `built`** in `src/lib/search/words.ts`. For an `is:` value, `test/search-word-tickets.test.ts` fails until a word group answers it.
5. **Add the condition** in the word group's file in `src/db/search/` (see "One file per word group").
6. **Show it on the full card database** with `npm run search`, every search you measured in one `--each` call (usage comment in `src/db/search/command.ts`). When the change touches what every search runs (`engine.ts`, `extras.ts`, `stock.ts` and `copies.ts` in `src/db/search/`, or the stock, shops and shown printings modules in `src/db/`), also run `npm run search -- --every-word`: it must end with 0 slow and 0 refused. Compare counts like for like: ours with `include:unstocked` (and `include:extras` when Scryfall's side has `--extras`), Scryfall's with `game:paper` (`npm run scryfall:search` adds it unless you pass `--all-games`), since our database holds paper printings and no real stock yet. A research-note block can say "counts compared as in `docs/agents/search-words.md`" instead of spelling this out.

## Reuse these first

- **Reading a value:** `Read<T>` and `problemOf` (`src/lib/search/read.ts`). A word's value rule, aliases and accepted comparisons go in its `WordSpec` in `words.ts`; `treatTerm` then turns away what the word can't take, before the database is reached.
- **Numbers:** `NUMBER`, `LEADING_NUMBER` and `PLUS_SIGNED` (`src/lib/search/stats.ts`) are the one number pattern. A number word carries `comparesNumbers` in `words.ts`, which also makes the reader split its value where the number ends (`cn:84a` is `cn:84 a`).
- **Dates:** `readDate` (`src/lib/search/dates.ts`) reads a day, month or year as a period.
- **Comparisons in SQL:** `operator(comparison)` (`src/db/search/compare.ts`).
- **Sets:** `setsOf` in `src/db/search/set-lookup.ts` finds the printings of the sets tied to the set a term names, by its code or its name, and `setTypeIs` those whose set has one of some set types; set fields come from `card_set` (decision 52).
- **Printing fields several groups read:** `printing-look.ts` (frames, frame effects, borderless, the picture's flags), `promo-types.ts` (`hasPromoType`, the special foils), `layout-lookup.ts` (`layoutIn`, tokens), `type-line.ts` (whole-word type patterns, the front face's type line) and `joke-printings.ts` (is:funny's joke cards), all in `src/db/search/`.
- **Shown printings and a card's key:** `src/db/shown-printings.ts`, outside search, is where shown printings come from: `isShown` (no content warning, not missing; decisions 49 and 77) and `cardKey` (the oracle ID, or the printing's own ID for a reversible card whose sides are different cards; decision 47). A word reads them from there and never spells either out itself.
- **Counted shops:** `src/db/shops.ts` is where counted shops come from (glossary, "counted shop"; decisions 26 and 74): `countedShops`, a subquery given an optional search area and an optional name, and `listCountedShops`, the same as a list, nearest first with an area, else by slug. Every copy comes from them, through the stock module's summary (below), and the shown page's shops get their fields from them; a word never tests a shop's listing or the area itself.
- **A card's printings:** `card-printings.ts` in `src/db/search/`: `cardsWhose` finds the printings whose card's printings, all of them whatever the search matches, together pass an aggregate test (`prints>20`), from shown printings grouped by their card's key. The history test card is `historyLines` in `test/search-fixtures.ts`.
- **Market prices:** `src/db/prices.ts`, the one reader of market prices (`marketPrice`, `printingMarketPrice`, `marketPricesByFinish`); a word never reads `card_price` itself.
- **Patterns:** `postgresPattern` (`src/lib/search/patterns.ts`) turns a Scryfall `/…/` into a Postgres one.
- **Value lists in SQL:** build the list as a named `const`, then put the name in the query (`CODING_STANDARDS.md`, Layout; lint checks it).

## One file per word group

Each group of words a ticket builds gets its own files, named for what the words search:

- **Conditions:** `src/db/search/<group>.ts` exports a `WordGroup` (`src/db/search/word-group.ts`): each word's condition, and any `checks` only the database can make of a value, such as `date:`'s set code. `src/db/search/dates.ts` is a small example.
- **`is:` words:** a group answers its `is:` words in `isWords`, keyed by the value as `isValues` in `words.ts` lists it (`spotlight`, not its alias `story`). `has:x` is `is:x` and `not:x` is a negated `is:x`, so the one condition answers all three. Mark the value `built` in `isValues`; `test/search-word-tickets.test.ts` checks that exactly one group answers each built `is:` word. `src/db/search/content-warnings.ts` is the smallest example.
- **Search context:** conditions, `isWords`, `checks` and `keptWarnings` receive a `SearchContext` (`word-group.ts`) beside the term: what the search request gives besides its text, today the hidden tag IDs (`hiddenTags`, decision 63) and the search area (`area`, decision 74). A `checks` entry may return a list, made in order; the first that fails gives the warning (`tags.ts`).
- **Warning and keeping the term:** a `checks` entry that fails leaves its term out of the search. A word whose term stays in the search but matches nothing, with a warning saying why, answers it in `keptWarnings` instead: given the database, the term and the context, it returns the warning's `kind` and `reason`, or `undefined` when the term may match. The engine adds the term's text and `span`. So `shop:nowhere t:goblin` finds nothing, `shop:nowhere or t:goblin` the goblins, and both warn `no shop matches "nowhere"`. A new kind of kept warning joins `KEPT_TERM_WARNINGS` in `word-group.ts`, which the search command and side-by-side check read to say "matches nothing" instead of "ignored". `src/db/search/shops.ts` is the example; test it through `search()`.
- **Routing:** one line in `WORD_GROUPS` in `engine.ts`, which routes each word to its group's `conditions` and each `is:` word to its group's `isWords`.
- **Tests:** `test/search-<group>.test.ts`. A group searching the set fixtures calls `searchSetData()` from `test/search-set-data.ts` for its database and helpers.

A piece two groups need goes in a file both import, as `setsOf` does in `set-lookup.ts`, not in either group's file; `test/search-word-groups.test.ts` checks it. A later ticket that will reuse a condition gets it from such a shared file too.

## Copy words

A copy word (the finishes, `lang:`, `usd`, `shopprice` and `shop:`; a word is one when its group answers it with copy conditions) follows the fitting copy rule (`src/db/search/copies.ts`; decisions 65, 68 and 74): the whole search is tested on each pair of a printing and one of its copies at a counted shop, and a card with no fitting copy on its printings alone. Copies come only from the stock module's summary (`stockSummary` in `src/db/stock.ts`, decision 62), which holds the stock lines that count: in stock, at a counted shop, on a shown printing; the card page reads the same lines through the same module. So its group answers two conditions for each word, a `CopyCondition` (`src/db/search/word-group.ts`):

- **`pair`**, true of the pairs the term matches. It reads the copy through `copy` from `copies.ts` (`copy.finish`, `copy.lang`, `copy.shopPrice`, `copy.shopId`, `copy.scryfallId`) and the printing through `cardPrinting`, as any condition does. A fact the copy doesn't carry is looked up from it: the market price in the copy's finish from `copy.scryfallId` and `copy.finish` (`marketPrice` in `src/db/prices.ts`; `printingMarketPrice` there is a printing's one price, as Scryfall's `usd` reads it).
- **`printing`**, true of the printings the term matches, for a card with no fitting copy. `NEEDS_A_COPY` (`word-group.ts`) when the word can't be met without a copy, as `shop:` and `shopprice` can't: such a card never matches the term, with a minus sign or without, though another part of an `or` can still find it (`-shop:x or t:goblin` finds unstocked goblins). The engine searches it as null, which `NOT` leaves null and `WHERE` treats as not met.
- **Otherwise never null.** `NEEDS_A_COPY` is the one null part. A negated term is `NOT` of its condition, and `NOT` of null drops the pair, so wrap a test of a value that may be missing in `COALESCE(…, false)`: a copy with no shop price never meets `shopprice<5`, so `-shopprice<5` keeps it.

A word's conditions go in its group's `copyConditions` (`lang`, `usd`), an `is:` word's in `copyIsWords` (`foil`), keyed as `conditions` and `isWords` are; the group's one line in `WORD_GROUPS` routes them. The engine does the rest: negation and `or` pair by pair, the counted shops and the search area, each shop's lowest price, and the cards with no fitting copy. So a copy word changes no shared code: not `copies.ts`, `stock.ts` or the engine's statement. Every pair's shop is already counted, so a condition doesn't test the area. A copy word's warnings that keep its term in the search go in its group's `keptWarnings`, as `shop:`'s do (above). `src/db/search/finishes.ts` is the example.

- **Tests:** a test file of the word's own. `loadStock` (`test/search-fixtures.ts`) writes copies through the stock module; a line is one Near Mint English nonfoil copy at $1.00 unless it says otherwise, and each call replaces the test stock of the shops it names, so give a shop's lines in one call. Test both sides: a card found through a copy (and one whose copies at a shop don't fit, so that shop isn't listed), and with `include:unstocked` a card with no fitting copy.
- **Measuring:** with `include:unstocked`, a card in stock is found through its copies, not its printings. To count on the printings alone, as Scryfall does, give `npm run search` an area that holds no shop: `--place 0,0 --miles 1`.

## Side by side

Tickets built at the same time each add a group file, a test file, a line in `WORD_GROUPS`, entries in `words.ts` and research note §2. Keep each addition in its own block, so merging them keeps both sides.
