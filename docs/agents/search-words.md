# Build a search word

For local checks use `npm run search` or `npm run side-by-side -- --ours`.

Plain `side-by-side` and `scryfall:search` can [contact Scryfall](data-sources.md#scryfall-and-mtgjson). They reuse [saved answers](../../apps/api/src/lib/scryfall/saved-answers.ts) for the same query and options in the current half-day window. Each uncached page costs a request. `--ask-again` bypasses saved answers. `scryfall:get` requests the URL directly.

1. Check example cards in the local catalogue first. With `npm run scryfall:search`, measure each comparison, a bad value, a pattern (`/…/`), negation and every requested value. For folding, test each kind of character present. Scryfall keeps brackets in set names (#167).
2. Within the data we support and our local stock rules, follow consistent measurements of Scryfall unless a product decision overrides them. Investigate contradictory answers before copying them.
3. Write the group tests first. Register the [word](../../apps/api/src/lib/search/words.ts) and route new groups through [WORD_GROUPS](../../apps/api/src/db/search/engine.ts). Keep shared SQL in [sql-helpers.ts](../../apps/api/src/db/search/sql-helpers.ts).
4. Repeat the measurements on the full local catalogue in one `npm run search -- --each` call. Quote each query separately. This gives summaries only.
5. For changes shared by all searches, run `npm run search -- --every-word`. It times [each listed value the registry implements](../../apps/api/test/properties/tools-code-a-every-word.test.ts) with `include:unstocked`. Display options run on `game:paper`. Test free text, aliases and comparisons separately. Slow or refused searches, unmatched land names and missed exact names fail the check. Investigate zero matches even though they pass.
6. The tools default to `game:paper` on Scryfall's side to match our catalogue. Locally use **both** `--place 0,0 --miles 1` to exclude shop copies and `include:unstocked` to admit matches without copies. Omitting the area counts all listed shops. Verify `Coverage: no-shops` on a single query. Match `--extras` with `include:extras`.

An unsupported value may be ignored with a warning where Scryfall silently finds nothing. Never drop a valid filter just because it finds nothing. An [unknown shop](../../apps/api/test/search-shops.test.ts) keeps its warning and matches nothing. Refuse a search if every term is ignored.

Outside regular expressions, keep the [reader's name rule](../../apps/api/src/lib/search/words.ts) for unsupported `<`, `>`, `<=`, `>=` and `!=` comparisons (LCB-168). `is>land` becomes `island`. The equals sign stays, so `def>=5` searches for `def=5` without warning. `def=3` still warns. The local exceptions `shop>foo` and `include>unstocked` warn instead of becoming names.

## Check both search paths

[One copy](../../apps/api/test/search-copies.test.ts) must fit all required copy filters. A $1 nonfoil and a $6 foil cannot satisfy `is:foil shopprice<5` together.

Add [copy words](../../apps/api/src/db/search/copy-words.ts) through the existing conditions for a copy and for the printing alone. Use [NEEDS_A_COPY](../../apps/api/src/db/search/word-group.ts) for terms like `shop:` that require a copy even when negated. **Otherwise never null** means each SQL condition must return true or false. A null loses the row [even under negation](../../apps/api/test/search-negation.test.ts).

Add the same case to the group tests and [daemon comparisons](../../apps/api/test/search-daemon.test.ts). Give Postgres and the [daemon](../../apps/api/src/db/search/daemon-search.ts) identical text, area and stock. Compare printing IDs, order, shops, shop prices and warnings. For text, patterns and typed numbers, also add the cards found to [daemon pattern laws](../../apps/api/test/search-daemon-patterns.test.ts). The daemon reads patterns itself and ignores a few back references Postgres takes, with a warning. On [throwaway Postgres](testing.md#running-tests), build with `npm run searchd:build` and run the group tests plus `LCB_SEARCH_DAEMON_TESTS=required npm test -- test/search-daemon.test.ts`. [Prove which path answered](../../.agents/skills/verify-localcardboard/features/search-daemon.md), then [follow a result to a shop](journeys.md#find-a-card).

## Measuring against Scryfall

`npm run side-by-side` compares counts for the [query list](../../apps/api/src/tools/side-by-side.txt). It applies step 6 automatically. `--only q01,q02` narrows either mode.

Before attributing a difference to search logic, check `import_run` for the dates and results of the relevant [card, set, type, tag and market price imports](database.md#cards-tags-and-market-prices). Account for the age of any saved Scryfall pages. Confirm whether Postgres or the daemon answered and [which search revision it served](database.md#refresh-search-after-an-import).

For `prefer:`, `unique:` or `order:`, compare every page of one query at a time. Spell out `game:paper` because Scryfall rejects display options inside the helper's brackets. Use `unique:art` in the query. Scryfall's `--unique art` treats extras differently.

```sh
q='t:pest prefer:oldest'
npm run -s scryfall:search -- --names all --ids "$q game:paper" > scryfall.txt
npm run -s search -- --page all --ids --place 0,0 --miles 1 "$q include:unstocked" > ours.txt
```

Check for refusals and warnings even at zero results. Review totals, printing details and cache messages separately. Extract only IDs, keeping duplicates.

```sh
for side in scryfall ours; do
  sed -nE 's/^  ([[:xdigit:]]{8}(-[[:xdigit:]]{4}){3}-[[:xdigit:]]{12})  .*/\1/p' "$side.txt" > "$side.ids"
  LC_ALL=C sort "$side.ids" > "$side.sorted"
done
wc -l scryfall.ids ours.ids
diff -u scryfall.sorted ours.sorted
diff -u scryfall.ids ours.ids
```

Check ID counts against the totals. If only the second diff changes, the same printings moved. A sorted difference means a printing or its frequency changed. For results grouped by card, compare [card keys](../../GLOSSARY.md#cards) for the differing IDs. The same cards can match with different [pictured printings](../../GLOSSARY.md#search-results).

Keep routine measurements and experiments in the PR and Git history. Record consequential decisions and their reasons beside the affected test or implementation. Include the evidence and when to reconsider if the code alone can't explain the choice.

## Historical Scryfall research

For “research note” references in search code and tests, find the cited section or heading in the retired notebook. Use these files for historical evidence only. Follow the [current request rules](data-sources.md#scryfall-and-mtgjson).

- Search notebook, including grammar measurements in §2 — `git show e55e018a:docs/research/scryfall-search.md`
- Side-by-side comparison log — `git show e55e018a:docs/research/search-vs-scryfall.md`
- [Card images and tag matching](data-sources.md#historical-scryfall-notes) have separate notes.
