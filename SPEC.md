# Milestone 3: Prices from MTGJSON

| | |
| --- | --- |
| **Status** | Agreed with Ronny on Oct 28, 2026 (questions 1–12 below). Built on this branch. |
| **Branch** | `m3-prices` |
| **Issue** | [#10](https://github.com/healingpro/localcardboard/issues/10). The PR body says `Closes #10`. |
| **Source** | Grilling session of Oct 28, 2026, based on [`docs/architecture.md`](docs/architecture.md), issue #10 and its M2 comment, and [`docs/research/mtgjson-prices.md`](docs/research/mtgjson-prices.md) (MTGJSON's docs, builder code and live files, checked the same day) |
| **Containers touched** | Database and import jobs. The web app is not touched. CI is unchanged. |

## Summary

Milestone 3 adds a nightly job, `npm run import:prices`. It downloads MTGJSON's daily prices and the list linking MTGJSON's card IDs to Scryfall's, and attaches each TCGplayer Market Price to its printing in our catalogue, with its finish and date. Each run is logged in `import_run`, like the Scryfall import.

It does **not** cover: showing prices anywhere (M5); shop prices, which arrive with stock (M4); running the job on a schedule on the server (M6); failure alerts (M7); price filters in search (the advanced-search milestone); the Patreon question (§9).

In plain terms, M3 gives the database a reference price for nearly every card printing: what the card has recently sold for on TCGplayer. The price is a reference for players, not a price tracker, and the site doesn't set local shops against TCGplayer. Nobody sees prices on the site yet.

## What the research found

Full notes, with a source for every fact: [`docs/research/mtgjson-prices.md`](docs/research/mtgjson-prices.md).

- **TCGplayer's number is its Market Price**, worked out from recent sales. MTGJSON publishes no low, mid or high price and no TCGplayer buylist.
- **Prices are labelled with MTGJSON's own card IDs**, so a second file is needed to link them to Scryfall's. 99.8% of our printings link. The rest are in sets MTGJSON hasn't added yet.
- **The day's prices change little in number.** Over the last 90 days TCGplayer's count rose from 149,651 to 154,507, and its biggest one-day drop was 0.2%. MTGJSON skipped three whole days in that time.
- **Today's TCGplayer data is clean.** There are no duplicates, no zero prices and nothing past two decimals, and a card's faces never disagree. The highest price is $24,500.
- **Quirks:** TCGplayer prices are copied onto every face of a multi-face card. In old core sets (7th to 10th Edition), a non-foil printing and its ★ foil twin share one TCGplayer listing, so both carry both prices.

## Decisions

All agreed on Oct 28, 2026.

| Q | Area | Decision |
| --- | --- | --- |
| 1 | Scope | As in the summary. |
| 2 | Which prices | **TCGplayer only.** Cardmarket (euros), Cardhoarder (the online game), Card Kingdom and Mana Pool aren't loaded. They add little for Tulsa players, and the agreed credit names only MTGJSON and TCGplayer. Each price is stored with its provider, so adding one later is a small change. Search's `eur` and `tix` filters match nothing until then. TCGplayer has no buylist in MTGJSON, so only the price players pay is kept. |
| 3 | Finishes | All three: **nonfoil, foil and etched**, in Scryfall's words (MTGJSON says `normal` for nonfoil). The glossary's "Finish / condition" is split into **Finish** and **Condition**. |
| 4 | History | **Latest price only**, each with the date MTGJSON gives it. No history: the price is a reference for players, not price tracking, and a history would set local shops against TCGplayer. |
| 5 | Missing prices | A price that drops out of MTGJSON's file **is kept with its old date and never deleted**. One bad night changes nothing. How old a price can get before the site stops showing it is M5's decision. |
| 6 | Files | From MTGJSON's `csv/` folder: `cardPrices.csv.gz` (17 MB), `cardIdentifiers.csv.gz` (16 MB) and `tokenIdentifiers.csv.gz` (1 MB), **read a line at a time** (decision 35). The folder isn't on MTGJSON's downloads page, but its only listed ID file is 622 MB unpacked. If the folder moves, the job fails loudly and the last prices stay. |
| 7 | Skipping and timing | The job reads `Meta.json` (113 bytes) first. If its date isn't newer than the last successful load's, nothing is downloaded and the run is logged `unchanged`. `--force` loads anyway. The job runs overnight with the other imports, so prices are about a day old. M6 sets the time. |
| 8 | Checks on each price | (1) A price for a finish the printing doesn't come in is dropped and counted. This catches the ★ twins, and leaves 101 old ★ foil printings with no price. (2) A price over $100,000, a price that isn't a positive number, an unknown finish, or a currency other than US dollars is an **odd record** (decision 39: up to 10 are skipped and listed; more fail the run). (3) Faces of one printing with different prices for the same finish are an odd record. (4) Prices for cards not in our catalogue are ignored and counted. A skipped price leaves the last known one in place. |
| 9 | Building it | Like the Scryfall job: our User-Agent on every MTGJSON request (decision 36, version 0.3.0); up to 3 retries; download to a temp file, stream into `COPY`, apply in one transaction; same memory caps; every run logged in `import_run`; CI tests on saved real rows, never downloading; a `--check` run against the real files before the PR is ready. Each price records its provider, finish and date, so screens can credit MTGJSON and TCGplayer and show how old it is. |
| 10 | Bad-night brake | If tonight's file has **more than 5% fewer TCGplayer prices** than the last successful load, the job changes nothing and fails, unless a person reruns it with `--allow-missing`. The first run has nothing to compare against. |
| 11 | Alert (for M7) | Alert when our newest MTGJSON prices are **more than 3 days old**. It catches our job failing, the brake tripping, or MTGJSON stopping, and ignores one missed day. |
| 12 | Records | As in [Documentation changes](#documentation-changes) and [Follow-up comments](#follow-up-comments). |

**Details settled while writing this spec** (no product effect):

- **Downloads are checked against MTGJSON's `.sha256` files.** MTGJSON publishes one beside every file. A mismatch is retried like a short download.
- **A file dated differently from `Meta.json` fails the run.** This happens if MTGJSON is midway through publishing. The next night tries again.
- **Prices are stored in dollars and cents.** Anything finer is rounded to the cent.
- **A price is never overwritten by an older one**, even with `--force`.
- **A price file with no TCGplayer prices at all fails the run**, even on the first run, when the brake has nothing to compare against.

## What gets built

### Files

```
src/db/schema.ts                  # + card_price
src/db/prices.ts                  # staging tables, COPY, the checks and merge SQL, the brake
src/db/import-run.ts              # moved from scryfall.ts: last successful run, failed-run log, by source
src/db/query.ts                   # moved from scryfall.ts: row and count helpers for raw SQL
src/db/scryfall.ts                # uses the two shared modules
src/imports/prices.ts             # npm run import:prices [--force] [--allow-missing] [--check]
src/lib/http-client.ts            # moved from src/lib/scryfall/client.ts; downloads checked by size or SHA-256
src/lib/scryfall/client.ts        # Scryfall's settings for it (API request spacing)
src/lib/mtgjson/files.ts          # file addresses, Meta.json, verified downloads
src/lib/mtgjson/csv.ts            # streams a .csv.gz a line at a time; checks price and ID rows
src/lib/mtgjson/import.ts         # the run itself, and --check
drizzle/<timestamp>_prices/       # generated migration
test/fixtures/mtgjson/            # real rows (Oct 28, 2026) for the Scryfall fixture cards
test/mtgjson-fixtures.ts          # a fake MTGJSON file host
test/mtgjson-csv.test.ts
test/import-prices.test.ts
```

`package.json`: version `0.3.0`. `import:prices` runs with the same memory caps as `import:scryfall`.

### Database

**`card_price`**: the latest price for each printing, provider and finish.

| Column | Type | Notes |
| --- | --- | --- |
| `scryfall_id` | uuid, references `card_printing` | Printings are never deleted, so the link is safe |
| `provider` | text | `tcgplayer`, the only one loaded. MTGJSON's word for the marketplace a price comes from |
| `finish` | text | `nonfoil`, `foil` or `etched` (checked) |
| `price` | numeric(10,2) | In `currency`, rounded to the cent |
| `currency` | text | `USD` |
| `price_date` | date | MTGJSON's date for the price. Older than the latest load when the price has dropped out of the file |
| `created_at`, `updated_at` | timestamptz | `updated_at` changes only when the price changes |

Primary key: `(scryfall_id, provider, finish)`.

Runs are logged in **`import_run`** with `source` `mtgjson`, `file_uri` the prices file, and `file_updated_at` MTGJSON's date (midnight UTC). Its `counts` hold:
- rows read
- TCGplayer rows, by finish
- ID rows, and how many have no Scryfall ID
- odd records
- prices not in our catalogue
- finishes the printing doesn't have
- added, changed, re-dated (same price, newer date), and kept from before (not in today's file)
- MTGJSON's version
- any brake override

### Job: `npm run import:prices`

1. Fetch `https://mtgjson.com/api/v5/Meta.json` and check its shape (`data.date`, `data.version`).
2. If its date isn't newer than the newest file a successful run has loaded, and `--force` isn't set, log an `unchanged` run and stop. (Not the last run's date: a stale `Meta.json` or a forced older load would move that backwards.)
3. Download the three files to a temp folder. Check each against its `.sha256`, retrying on a mismatch.
4. Fill the staging tables. These are temporary tables on the job's one connection:
   - Stream both ID files into `(uuid, scryfall_id)`. Rows without a Scryfall ID are skipped and counted.
   - Stream the price file:
     - Its header must have the expected columns, and every row's date must equal `Meta.json`'s.
     - Keep only `tcgplayer` / `retail` / `paper` rows.
     - Check each kept row (Q8) and `COPY` it.
     - More than 10 odd records fail the run.
5. Apply the brake (Q10) against the last successful run's TCGplayer row count.
6. In one transaction:
   - Link each price to its printing, then group by printing and finish.
   - Faces that disagree are odd records, counted against the same limit of 10.
   - Drop finishes the printing doesn't have, and count prices for cards not in the catalogue.
   - Insert new prices. Update changed ones and re-date unchanged ones, never with an older date. Leave prices missing from the file alone.
   - Log the run.
7. Delete the temp folder and staging tables, and print a summary. Exit 1 on failure, after logging the failed run in its own small transaction.

**`--check`** needs no database. It runs steps 1 and 3 and the streaming part of step 4 against the real files, then prints:
- MTGJSON's date and version
- rows read, and TCGplayer rows by finish
- ID rows
- odd records
- peak memory

Linking prices to printings needs the database, so `--check` can't show it.

### Tests

All run on PGlite here and real Postgres in CI. Staging uses `COPY` only on real Postgres (`hasRealPostgres`), and plain inserts on PGlite.

1. **Rows** (no database):
   - A TCGplayer row becomes a staged price, with `normal` as `nonfoil`. Other providers' rows are ignored.
   - An unknown finish, a non-number, zero, a price over $100,000 and a non-USD row are odd records. A price with extra decimals is rounded.
   - A row dated differently from `Meta.json`, or a missing header column, fails with a clear message. More than 10 odd records fail.
   - An ID row without a Scryfall ID is skipped and counted.
2. **Client:**
   - Sends our User-Agent to MTGJSON.
   - A download whose SHA-256 doesn't match is retried, then given up after 3 retries.
   - Scryfall downloads are still checked by size.
3. **Import** (database; the Scryfall fixture cards are loaded first):
   - The first run stores TCGplayer prices for the fixture printings, with provider, finish, currency and date. It stores no other provider's prices, and logs the run.
   - A two-faced card gets one price per finish. Faces that disagree are an odd record, and that price is left as it was.
   - A price for a finish the printing doesn't have is dropped and counted. One for a card not in the catalogue is ignored and counted.
   - An unchanged or older `Meta.json` date skips the downloads and logs `unchanged`. `--force` loads anyway, but never overwrites a newer price with an older one.
   - On the next day, a changed price updates. An unchanged price only gets the new date. A price missing from the file keeps its old date.
   - 10 odd records load the rest; 11 fail the run and change nothing. A failed run is logged.
   - A file with more than 5% fewer TCGplayer prices fails and changes nothing. With `--allow-missing` it loads and records the override. The first run has no brake.
   - A price file dated differently from `Meta.json` fails with a clear message.

## Documentation changes

**`docs/architecture.md`**
- **§3:** the nightly MTGJSON pull is TCGplayer prices plus MTGJSON's ID lists, from its `csv/` folder.
- **§4 Data storage:** add **Card price**: the latest TCGplayer Market Price for each printing and finish, with its provider and date. Never deleted.
- **§6:** MTGJSON's public terms are MIT and make credit optional; our credit is the developer's condition.
- **§7 Alternatives:**
  - other price providers (little use to Tulsa players; the credit names only MTGJSON and TCGplayer)
  - a price history (a reference, not a tracker; it would set shops against TCGplayer)
  - MTGJSON's listed price file (one giant line, read whole)
  - MTGJSON's listed ID file (622 MB unpacked)
- **§8 Decision log**, rows dated Oct 28, 2026, status Accepted:

  | # | Decision |
  | --- | --- |
  | 40 | Prices are TCGplayer's Market Price only, for nonfoil, foil and etched; other providers are not loaded |
  | 41 | Only the latest price is kept, with its MTGJSON date; no history, because the price is a reference for players and must not set local shops against TCGplayer |
  | 42 | A price missing from MTGJSON's file is kept with its old date, never deleted; M5 decides when a price is too old to show |
  | 43 | The price import reads MTGJSON's `csv/` folder (prices and ID lists) a line at a time, skips a night when `Meta.json`'s date isn't newer, and runs overnight with the other imports |
  | 44 | Prices for a finish the printing doesn't have are dropped; prices over $100,000, malformed rows and faces that disagree are odd records (decision 39) |
  | 45 | A price file with more than 5% fewer TCGplayer prices than the last successful load changes nothing and fails, unless a person reruns it with `--allow-missing` |

  Decision 36 is widened from Scryfall to every Scryfall and MTGJSON request.
- **§10 Risks:** MTGJSON's `csv/` folder isn't on its downloads page. If it moves, the price job fails loudly and prices go stale until it's fixed.
- **§12 Glossary:** Market price, Finish and Condition (done during the grilling).
- Update "Last updated".

**`CLAUDE.md`:** `import:prices` is no longer a stub. List its `--check`, `--force` and `--allow-missing` options.

**`docs/research/mtgjson-prices.md`:** the research notes, committed with this spec.

## Follow-up comments

Posted by Claude during the build:

- **#12 (M5 screens):**
  - The price is a reference, not a price tracker. No "cheaper on TCGplayer" comparisons against shops.
  - Show each price's date, and decide when a price is too old to show.
  - Wherever prices appear, credit MTGJSON (its logo unaltered, nothing implying it endorses us) and TCGplayer.
  - The `usd` filters work; `eur` and `tix` match nothing.
  - 101 old ★ foil printings have no price.
- **#13 (M6 server):** schedule `import:prices` overnight with the other imports. MTGJSON's new files go live around 8 AM Tulsa time. This is the first real load.
- **#14 (M7 launch prep):** the price alert is "our newest MTGJSON prices are more than 3 days old".

## Done when

- [x] `npm run lint`, `npm run typecheck` and `npm test` pass on this machine (PGlite): 89 tests.
- [ ] CI is green on the PR against real Postgres 18 + PostGIS 3.6.
- [x] `npm run import:prices -- --check` has run against the real files (Oct 28 build): 124,856 ID rows, 758,815 price rows, 154,507 TCGplayer rows (89,550 nonfoil, 63,737 foil, 1,220 etched), 0 odd records, peak memory 133 MB, 3 seconds. The PR shows these numbers.
- [x] `docs/architecture.md` and `CLAUDE.md` are updated as above.
- [x] #12, #13 and #14 have their comments.

## Follow-ups (not in M3)

- Before M4, agreed with Ronny on Oct 28: a small PR with no change in behaviour, sharing what the Scryfall and MTGJSON imports repeat. That's the staging tables and `COPY`, one set of names for the safety brake and odd records (and one limit of 10), a shared home for `parseOrThrow`, and the command-line start-up. Done on branch `share-import-code`.
- M5: the price cut-off, credits, and no comparisons against shops.
- M6: the first real load, then the overnight schedule.
- M7: the "prices more than 3 days old" alert.
- Optional, for Ronny: ask MTGJSON's developer whether the `csv/` folder is meant to stay.
