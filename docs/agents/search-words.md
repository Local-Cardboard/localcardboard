# Building a search word

## Steps

1. **Measure on Scryfall** with `npm run scryfall:search`. Measure each comparison, a bad value, a pattern (`/…/`), negation, and every value the ticket names. Measure a rule that drops or folds characters for every kind of character the data holds, not just the examples' (#167 dropped every mark, though Scryfall keeps brackets). Look up each card you name in the `localcardboard` database first.
2. **Record the measurements** in `docs/research/scryfall-search.md` §2, as a bold-titled block with the date. Write what we do differently under "What we do" or "Not followed", with the reason. A field value Scryfall silently answers with nothing can still be ignored here with a warning (Ronny, Nov 1, 2026). Follow Scryfall when the comparison makes the term a name word (LCB-168, Ronny, Dec 1, 2026): read `is>land` as `island`.
3. **Write the tests first**, in the word group's test file.
4. **Add the word** in `src/lib/search/words.ts` and its condition in the group file for its kind under `src/db/search/`: `card-words.ts`, `printing-words.ts`, `copy-words.ts`, `sets.ts`, `is-words.ts`, `text.ts` or `names.ts`. A word of a new kind gets its own group file, routed in `WORD_GROUPS`. Put a helper that Postgres and the search daemon both use in `sql-helpers.ts`.
5. **Show it on the full card database** with `npm run search`, every search you measured in one `--each` call. When the change touches what every search runs, also run `npm run search -- --every-word`, which must end with 0 slow and 0 refused. It runs each word on `include:unstocked`, so it finds cards with no shop stock, and counts the searches that found 0 cards. On the full card database those are words with no paper card, such as `st:alchemy`. Compare counts like for like: ours with `include:unstocked` (and `include:extras` when Scryfall's side has `--extras`), Scryfall's with `game:paper`, because our database holds paper printings and no real stock yet.

## Check both search paths

Give the [SQL engine](../../src/db/search/engine.ts) and the [daemon](../../src/db/search/daemon-search.ts) the same text, search area and stock. Add a case to the word group's tests, such as [copy matching](../../test/search-copies.test.ts), and the [daemon comparison](../../test/search-daemon.test.ts). Check the matching printings, shops, shop prices and warnings.

Build with `npm run searchd:build`. Run `LCB_SEARCH_DAEMON_TESTS=required npm test -- test/search-daemon.test.ts` and the group's tests on local Postgres. Follow the [daemon and fallback recipe](../../.agents/skills/verify-localcardboard/features/search-daemon.md) to prove which path answered. Then [follow a result to a shop](journeys.md#find-a-card).

## Copy words

- A copy word (`finishes`, `lang:`, `usd`, `shopprice`, `shop:`) lives in `copy-words.ts` and returns two conditions: one for `(printing, copy)` pairs and one for printings without a fitting copy (decisions 65, 68 and 73).
- A word that can't be met without a copy, such as `shop:` or `shopprice`, answers the printing side with `NEEDS_A_COPY`.
- A copy word changes no shared code in `copies.ts` or `engine.ts`.
- To count on the printings alone, as Scryfall does, pass `--place 0,0 --miles 1` to `npm run search`.

## Comparing printings with Scryfall's

For a `prefer:`, `unique:` or `order:` change, compare which printing shows each card, not only the counts:

```sh
q='t:pest prefer:oldest'
npm run -s scryfall:search -- --names all --ids "$q game:paper" > scryfall.txt
npm run -s search -- --page all --ids --place 0,0 --miles 1 "$q include:unstocked" > ours.txt
diff scryfall.txt ours.txt
```

Each line `diff` shows past the counts is a card the two sides show by different printings, or one only one side finds. `--names all` costs one Scryfall search for each 175 cards, so run one at a time.

## Comparing a list of searches

`npm run side-by-side` runs the test searches in `src/tools/side-by-side.txt` on both sides. Explain each difference in `docs/research/search-vs-scryfall.md`.

Tickets built at the same time each add a block to a group file, a test file, entries in `words.ts` and research note §2. Keep each addition in its own block, so merging keeps both sides.
