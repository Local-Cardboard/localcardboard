# Our search beside Scryfall's: the side-by-side check (issue #50)

About 100 test searches, each run on our full card database and through Scryfall's own search on the same day, with every difference in the counts explained (decision 67). It runs by hand before the build PR is marked ready, never in CI (decision 21). Each ticket that adds searches to the list adds a block under "Results" below, with that day's counts.

## How to run it

On the full card database, on a day its cards, prices and tags were imported (`import_run` shows the files' dates):

```sh
PGHOST=/var/run/postgresql DATABASE_URL=postgresql:///localcardboard npm run side-by-side
PGHOST=/var/run/postgresql DATABASE_URL=postgresql:///localcardboard npm run side-by-side -- --only q01,q02
```

The searches are in `src/tools/side-by-side.txt`, one a line: a label, any of Scryfall's options as `npm run scryfall:search` takes them (`--extras`, `--unique prints`, `--unique art`), then the search as typed on Scryfall. Each ticket adds its own block at the end, headed by a comment naming the ticket. `--only` runs just some labels, such as one block. Scryfall's side goes at about one search a second, so 100 take about two minutes. The command's usage comment (`src/tools/side-by-side.ts`) has the details.

## How to read it

```
Run on 2026-11-02 21:32 (this machine's time)
label  search                      ours  Scryfall  difference
q01    id<=bg t:pest                  8         8           0
```

Each line is one search: our count, Scryfall's, and ours less Scryfall's (`+2` means we found two more). "refused" means that side refused the search, and the difference is left blank. Indented lines under a search say what our search ignored or found matching nothing, and what Scryfall warned about; they are usually where a difference starts. The last line counts the searches that came out the same, different and refused.

**Counted like for like.** Our side runs each search with `include:unstocked` and in an area holding no shop, so it counts printings alone, as Scryfall does (`docs/agents/search-words.md`, step 6 and "Measuring"); with `include:extras` and `unique:` when the line gives Scryfall `--extras` or `--unique`. Scryfall's side adds `game:paper` unless the search names `game:`, since our database holds paper printings only (decision 31). So a difference is never just digital-only cards.

## Results

### #148 (15a): q01–q03, Nov 2, 2026

Run at 21:32 Chicago time on the full card database: Scryfall's Default Cards `default-cards-20261102220652`, Oracle Tags `oracle-tags-20261102220044`, Art Tags `art-tags-20261102220117`, MTGJSON prices `5.3.0+20261102`. User-Agent `LocalCardboard/0.3.1`.

| # | Search | Ours | Scryfall | Difference |
|---|---|---|---|---|
| q01 | `id<=bg t:pest` | 8 | 8 | 0 |
| q02 | `otag:death-trigger` | 1,571 | 1,571 | 0 |
| q03 | `otag:sacrifice-matters` | 129 | 129 | 0 |

All three match. Both sides count child tags (q02: 597 direct taggings, 1,682 cards with the tag's 11 descendant tags in today's file; q03: no direct taggings, 140 cards with its 3 child tags) and leave out the hidden playtest cards, such as the Pest Bin Chicken in q01 (`docs/research/scryfall-search.md` §5.2 and §7).

Scryfall's counts differ from the research note's Oct 28 ones (1,611 and 136) because those searches were sent without `game:paper`. Without it today, Scryfall gives 1,620 for q02 and 136 for q03 (`npm run scryfall:search -- --all-games`, Nov 2), so 49 and 7 of the cards are digital-only, which our database doesn't hold (decision 31). The other 9 in q02 came with five days' newer cards and taggings (the file's count for the tag and its descendants went from 1,677 to 1,682); not traced card by card. q01 has no digital-only Pest and gives 8 either way.
