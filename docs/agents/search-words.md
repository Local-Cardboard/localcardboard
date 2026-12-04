# Building a search word

For a ticket that builds Scryfall search words. Each word has its entry in `searchWords` in `src/lib/search/words.ts`.

## Steps

1. **Measure on Scryfall** with `npm run scryfall:search`. Measure each comparison, a bad value, a pattern (`/…/`), negation, and every value the ticket names. Measure a rule that drops or folds characters for every kind of character the data holds, not just the examples' (#167 dropped every mark, though Scryfall keeps brackets). Look up each card you name in the `localcardboard` database first.
2. **Record the measurements** in `docs/research/scryfall-search.md` §2, as a bold-titled block with the date. Write what we do differently under "What we do" or "Not followed", with the reason. A field value Scryfall silently answers with nothing can still be ignored here with a warning (Ronny, Nov 1, 2026). Follow Scryfall when the comparison makes the term a name word (LCB-168, Ronny, Dec 1, 2026): read `is>land` as `island`.
3. **Write the tests first**, in the word group's test file.
4. **Mark the words `built`** in `src/lib/search/words.ts`.
5. **Add the condition** in the word group's own file in `src/db/search/`, routed by one line in its `WORD_GROUPS`. A piece two groups need goes in a file both import.
6. **Show it on the full card database** with `npm run search`, every search you measured in one `--each` call. When the change touches what every search runs, also run `npm run search -- --every-word`, which must end with 0 slow and 0 refused. Compare counts like for like: ours with `include:unstocked` (and `include:extras` when Scryfall's side has `--extras`), Scryfall's with `game:paper`, because our database holds paper printings and no real stock yet.

## Reuse before writing

Read the existing helpers before writing a new one: value reading in `src/lib/search/read.ts`, numbers in `src/lib/search/stats.ts`, dates in `src/lib/search/dates.ts`, patterns in `src/lib/search/patterns.ts`, comparisons in `src/db/search/compare.ts`, and sets in `src/db/search/set-lookup.ts`. Shown printings and a card's key come only from `src/db/shown-printings.ts`, counted shops only from `src/db/shops.ts`, and market prices only from `src/db/prices.ts`. A word never spells out any of those rules itself. A group searching the set fixtures calls `searchSetData()` from `test/search-set-data.ts`.

The search area always comes beside the search text, never inside it, so a shared search never carries the player's location (decision 73).

## Copy words

A copy word (the finishes, `lang:`, `usd`, `shopprice` and `shop:`) follows the fitting copy rule (decisions 65, 68 and 73). The whole search is tested on each pair of a printing and one of its copies at a counted shop, and a card with no fitting copy on its printings alone. Copies come only from `stockSummaryOfShown` in `src/db/stock.ts` (decision 7), the same lines the card page reads, so search and the card page never disagree about who has a card.

- A copy word answers two conditions: one true of the pairs it matches, and one true of the printings it matches, for a card with no fitting copy.
- A word that can't be met without a copy, as `shop:` and `shopprice` can't, answers the printing side with `NEEDS_A_COPY`. Such a card never matches the term, with a minus sign or without, though another part of an `or` can still find it.
- Every other condition is never null. `NOT` of null drops the pair, so wrap a test of a value that may be missing in `COALESCE(…, false)`: a copy with no shop price never meets `shopprice<5`, so `-shopprice<5` keeps it.
- A copy word changes no shared code, neither the copies module, the stock module nor the engine.
- `usdfoil` is not a copy word. It tests the printing's foil market price, so every copy of a printing that meets it fits, as on Scryfall.
- To count on the printings alone, as Scryfall does, give `npm run search` an area that holds no shop: `--place 0,0 --miles 1`.

## Comparing printings with Scryfall's

For a `prefer:`, `unique:` or `order:` change, compare which printing shows each card, not only the counts:

```sh
q='t:pest prefer:oldest'
npm run -s scryfall:search -- --names all --ids "$q game:paper" > scryfall.txt
npm run -s search -- --page all --ids --place 0,0 --miles 1 "$q include:unstocked" > ours.txt
diff scryfall.txt ours.txt
```

Each line `diff` shows past the counts is a card the two sides show by different printings, or one only one side finds. `--names all` costs one Scryfall search for each 175 cards, so run one at a time.

## Settled search rules

Read the named file and its test before changing a rule.

- **Limits:** up to 1,000 characters, and a search still running after five seconds stops and asks the player to narrow it (decision 71).
- **Extras:** results leave out extras unless the search names them, as on Scryfall. Which words show them lives only in `src/db/search/extras.ts`. Measure a new word on Scryfall with `--extras` too.
- **Default order:** Scryfall's name order, ignoring spaces, punctuation, accents and capitals.
- **Name words:** typed and stored names fold from one list in `src/db/fold.ts`, in TypeScript and in SQL, so both folds must drop the same characters.
- **Did you mean:** the corrected search keeps every display option the player typed, where Scryfall's link drops them.
- **Unpaired brackets:** the engine refuses the search, not the reader, which autocomplete also calls.
- **Hidden tags:** a hidden tag's own name and taggings are left out, but its child tags still count (decision 57).

## Comparing a list of searches

`npm run side-by-side` runs the test searches in `src/tools/side-by-side.txt` on both sides. Explain each difference in `docs/research/search-vs-scryfall.md`.

Tickets built at the same time each add a group file, a test file, a line in `WORD_GROUPS`, entries in `words.ts` and research note §2. Keep each addition in its own block, so merging keeps both sides.
