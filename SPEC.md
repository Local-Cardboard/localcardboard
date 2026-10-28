# Milestone 2: Card data from Scryfall

| | |
| --- | --- |
| **Status** | Agreed with Ronny on Oct 28, 2026, including the four follow-up details and the three guards against Scryfall changes. Read by Ronny the same day; built on this branch. |
| **Branch** | `m2-scryfall` (this file is its first commit) |
| **Issue** | [#9](https://github.com/healingpro/localcardboard/issues/9). The PR body says `Closes #9`. |
| **Source** | Grilling session of Oct 28, 2026, based on [`docs/architecture.md`](docs/architecture.md), issue #9, and Scryfall's API docs and changelog (bulk data, cards, images, manifest, syntax, card symbols, sets; changelog up to Oct 14, 2026) |
| **Containers touched** | Database and import jobs. The web app is not touched. CI is unchanged. |

## Summary

Milestone 2 copies Scryfall's catalogue into our own database: every paper printing of every Magic card (`card_printing`), Scryfall's set list (`card_set`) and its card symbols (`card_symbol`). One job, `npm run import:scryfall`, refreshes all three and records each run in a shared `import_run` log. Every shop's stock will later be matched to a row in `card_printing`, so this comes before any stock.

It does **not** cover: prices (M3); matching stock to printings, or handling Scryfall's card migrations (M4); search, card pages, images or symbols on screen (M5); running the job nightly on the server (M6); Scryfall's Tagger tag files (the milestone that builds advanced search).

In plain terms, M2 is the card catalogue. It knows every version of every card that exists on cardboard, every set, and every symbol printed on cards. Nobody sees it on the website yet.

## What changed at Scryfall since the architecture was written

- **Bulk files are gzipped JSONL** (one card per line, `.jsonl.gz`), fetched from `jsonl_download_uri`. The old JSON format was retired on July 20, 2026.
- **Image names change on Jan 1, 2027.** The `small`, `large`, `border_crop` and `art_crop` JPEGs go away, `normal` becomes `jpeg`, and PNGs can no longer be hotlinked. The WebP versions `thumb`, `grid`, `display`, `crop` and `art` replace them. This matters to M5, not M2.
- **User-Agent rules are now enforced on file and image downloads**, not only the API. The name must be unique to our software, never a generic `node`.
- **Scryfall now asks large apps to consider hosting their own copy of the images.** This isn't required. A new `/cards/manifest` endpoint and an `image_updated_at` field on every card support it.

## Decisions

All agreed on Oct 28, 2026.

| Q | Area | Decision |
| --- | --- | --- |
| 1 | Scope | As in the summary. |
| 2 | Bulk file | **Default Cards** (about 76 MB compressed): every printing once, in English or in its only printed language. Language belongs on the stock line (M4), as the architecture already says, and as TCGplayer does for most sets. All Cards (383 MB, one row per language) was rejected. |
| 3 | Which printings | Skip printings not available in paper (`digital: true`, or `paper` missing from `games`). Keep every paper printing, including tokens, emblems, Art Series, oversized, playtest and gold-bordered cards. Digital-only sets are skipped the same way. |
| 4 | Columns | Only the fields we look things up by get their own columns (see [Database](#database)). The rest of Scryfall's object goes in a `data` JSON column. Four lookup indexes. The fuzzy name-search index waits for M5. |
| 5 | Prices and buy links | Drop `prices` and `purchase_uris` before storing. Our prices come from MTGJSON with credit (decision 5). Shops are the place to buy, not online stores. Without them, a normal night rewrites only cards that really changed. |
| 6 | Removed printings | Never delete. A printing missing from the file gets `missing_since` set; it's cleared if the printing returns. Moving stock off merged printings with Scryfall's migrations list is M4's job. **Safety brake:** if a run would mark more than 1% of a table's rows missing, it changes nothing and fails (floor and override: D4 below). |
| 7 | Skip and log | If the card file's `updated_at` matches the last successful run, the card download is skipped (`--force` overrides). Every run, including skipped and failed ones, gets a row in a shared `import_run` table with its counts. |
| 8 | Memory | Download to a temp file and check its size. Then stream it: unzip, one line at a time, filter and strip, `COPY` into a staging table. Apply everything in one transaction. Cap Node at 256 MB. Delete the temp file whatever happens. No new dependencies. |
| 9 | Proving it | CI tests use a sample file of about 20 real cards and never download from Scryfall. Before the PR is marked ready, a `--check` run on the real file on Claude's machine runs every step except writing to the database, and its numbers go in the PR. The first full load against real Postgres is in M6. |
| 10 | Identifying ourselves | `User-Agent: LocalCardboard/<version> (+https://localcardboard.com; contact@localcardboard.com)` on every request to the API and to file hosts. `Accept: application/json` for the API and `*/*` for files. The version comes from `package.json` and is bumped each milestone (0.2.0 now). On 429, 5xx or a network error, retry up to 3 times with backoff, honouring `Retry-After`. |
| 11 | Sets | Load Scryfall's set list into `card_set` (one API call, about 1,000 sets). It's the only source of block and parent set (needed by search's `b:` and `g:` filters) and of set symbol SVGs. It also gives M4 set names and TCGplayer group IDs. Tagger tags (`otag:`/`atag:`) wait for the advanced-search milestone. |
| 12 | Symbols | Load Scryfall's `/symbology` list (84 symbols) into `card_symbol`, with each SVG link and English alt text, so screens can draw `{T}`, mana costs and so on. Whether we link these SVGs or host copies follows the image-hosting question (§9). |
| 13 | Records | As in [Documentation changes](#documentation-changes) and [Follow-up comments](#follow-up-comments). |

**Follow-up details**, agreed one at a time after Ronny's first look at this file:

| D | Area | Decision |
| --- | --- | --- |
| 1 | Sets and symbols every run | Sets and symbols are refreshed on every run, even when the card file is unchanged. That's two small requests (about 630 KB and 29 KB), and only rows that changed get rewritten. |
| 2 | All or nothing | If any part fails (sets, symbols or cards), the transaction rolls back and nothing changes. The failed run is still logged, in its own small transaction. |
| 3 | No enforced link to sets | `card_printing.set_code` isn't a foreign key to `card_set`, so a set Scryfall hasn't listed yet (or a skipped digital-only set) can't fail the whole night's update. A test checks every sample printing finds its set, and `--check` reports any real printing whose set is missing. Stock (M4) *will* be hard-linked to printings. |
| 4 | Brake floor and override | The brake trips only when a run would mark more than 1% of a table **and** at least 5 rows missing. Cards trip at 1,001, sets at 11, symbols at 5 instead of 1. When a trip turns out to be a genuine removal, a person checks what vanished and runs the job once by hand with `--allow-missing`. Nightly runs never use it. |

**Why daily, when Scryfall says weekly is enough:** Scryfall's note is about gameplay data (names, rules text), which rarely changes. We need two things that change often. New printings arrive every week or two (Secret Lairs, promos, Commander decks, preview season), and a shop's newest stock can't match until its printing is in the catalogue. TCGplayer IDs also often reach Scryfall days after the printing itself. A quiet night costs one 76 MB download and about a minute of work. Ronny confirmed daily. M6 sets the schedule.

**Guarding against Scryfall changes**, agreed after the follow-up details:

| G | Area | Decision |
| --- | --- | --- |
| 1 | Hearing about changes early | A **daily scheduled Claude task, running on Haiku**, reads Scryfall's blog feed (`scryfall.com/blog/feed`, Atom, all posts). For each new **API & Data** post without an issue already, it opens a GitHub issue labelled `needs-triage`. The issue has the post link, a summary, any deadline, the parts of our code it likely affects and what we'd change. Errata and other posts are ignored, since card text changes arrive through the daily import. The task isn't code in the repo; Claude creates it during the M2 build. Notice can be short: 19 days for JSONL, 3 weeks for the `/cards` removal, none for the User-Agent rule. A GitHub Actions schedule was rejected (CI cost rule), and so were a feed-to-email service (every post, no triage) and a check inside the nightly job (no alert channel until M7). **Rule:** every outside data source we depend on gets a watcher like this in the milestone that adds it: MTGJSON in M3, each shop system's API in the milestone that builds its importer. |
| 2 | Failing loudly on shape changes | Every card line is checked (zod) for the fields we rely on: `id`, `name`, `set`, `collector_number`, `lang`, `released_at`, `finishes`, `games`, `digital`, `tcgplayer_id`, `tcgplayer_etched_id`, and `oracle_id` except on `reversible_card`. Each must be present and of the right kind. New fields are fine and stay in `data`. **1–10 failing cards** are skipped and listed (ID and problem) in the run's `counts`; the rest applies. **More than 10** means the format changed: nothing changes, and the error names the field. The bulk-file listing, set list and symbol list are checked the same way, and any problem there fails the run outright (e.g. "`jsonl_download_uri` missing"). |
| 3 | Being told a run failed | Alerts stay in M7 (#14). The first one to build: **"no successful Scryfall import in the last 48 hours"**. It catches failed runs and runs that never happened, and ignores a single bad night that fixes itself. Prices and stock get the same kind of check with their own time limits. |

## What gets built

### Files

```
src/db/client.ts                    # + connectForImport: a one-connection client for import jobs
src/db/schema.ts                    # + card_printing, card_set, card_symbol, import_run, import_status enum
src/db/scryfall.ts                  # staging tables, COPY, the merge SQL, missing/returned marking, brake, run log
src/imports/scryfall.ts             # npm run import:scryfall [--force] [--allow-missing] [--check]
src/lib/scryfall/api.ts             # the bulk listing, set list (all pages) and symbol list, shape-checked
src/lib/scryfall/cards.ts           # one JSONL line → a checked, stripped card; streams the file
src/lib/scryfall/client.ts          # fetch with our headers, retries, Retry-After, size-checked download
src/lib/scryfall/import.ts          # the run itself, and --check
src/lib/scryfall/shapes.ts          # zod shapes for the fields we rely on (cards, bulk listing, sets, symbols)
src/lib/version.ts                  # app version from package.json, used in the User-Agent
drizzle/20261028203540_scryfall/    # generated migration
test/fixtures/scryfall/             # 18 real lines from Default Cards, their sets, all 84 symbols
test/scryfall-fixtures.ts           # loads the fixtures; a fake Scryfall API and file host
test/scryfall-cards.test.ts
test/scryfall-client.test.ts
test/import-scryfall.test.ts
```

`package.json`: version `0.2.0`. `import:scryfall` runs with `--max-old-space-size=256 --max-semi-space-size=4`.

**Why two memory settings:** the first real `--check` peaked at 257 MB with only the 256 MB heap cap. The extra wasn't the heap. Even with a 64 MB heap cap the peak stayed around 245 MB. Node lets its short-lived "young generation" grow with the heap limit, and the heap cap doesn't cover it. Capping that at 4 MB brought the peak to 161 MB, download included, at the same speed (about 15 seconds). About 90 MB of that is Node and `tsx` before any work starts.

### Database

**`card_printing`**: one row per paper printing in Default Cards.

| Column | Type | Notes |
| --- | --- | --- |
| `scryfall_id` | uuid, primary key | Scryfall's `id`. MTGJSON prices (M3) join on it |
| `oracle_id` | uuid, nullable | Null only for the `reversible_card` layout, where it sits on each face |
| `name` | text | Both faces joined with ` // ` for multi-face cards, as Scryfall sends it |
| `set_code` | text | e.g. `m21` |
| `collector_number` | text | Text: can contain letters or `★` |
| `lang` | text | Mostly `en` |
| `released_at` | date | |
| `finishes` | text[] | Any of `nonfoil`, `foil`, `etched` |
| `tcgplayer_id` | integer, nullable | TCGplayer product ID |
| `tcgplayer_etched_id` | integer, nullable | Separate TCGplayer product for the etched version, if any |
| `data` | jsonb | The Scryfall card object without `prices` and `purchase_uris` |
| `missing_since` | date, nullable | Set when the printing disappears from the file; cleared if it returns |
| `created_at`, `updated_at` | timestamptz | `updated_at` changes only when the stored data changes |

Indexes: `tcgplayer_id`, `tcgplayer_etched_id`, `(set_code, collector_number)`, `oracle_id`.

**`card_set`**: Scryfall's set list, digital-only sets skipped.

| Column | Type | Notes |
| --- | --- | --- |
| `scryfall_id` | uuid, primary key | |
| `code` | text, unique | |
| `name` | text | |
| `set_type` | text | e.g. `expansion`, `commander`, `token` |
| `released_at` | date, nullable | |
| `block_code`, `block` | text, nullable | e.g. `zen`, "Zendikar". For `b:` |
| `parent_set_code` | text, nullable | e.g. `blc` → `blb`. For `g:` |
| `tcgplayer_id` | integer, nullable | TCGplayer group ID, for M4 |
| `icon_svg_uri` | text | Set symbol |
| `data` | jsonb | The whole set object |
| `missing_since`, `created_at`, `updated_at` | | As above |

**`card_symbol`**: Scryfall's `/symbology` list.

| Column | Type | Notes |
| --- | --- | --- |
| `symbol` | text, primary key | e.g. `{T}`, `{2/G}` |
| `english` | text | Alt text, e.g. "tap this permanent" |
| `svg_uri` | text, nullable | |
| `represents_mana` | boolean | |
| `data` | jsonb | The whole symbol object (colours, mana value, hybrid, Phyrexian…) |
| `missing_since`, `created_at`, `updated_at` | | As above |

**`import_run`**: one row per run of any import job (M3 and M4 will use it too).

| Column | Type | Notes |
| --- | --- | --- |
| `id` | integer, generated identity | |
| `source` | text | `scryfall` here |
| `status` | enum `import_status` | `succeeded`, `unchanged` (card file same as last success; sets and symbols still checked), `failed` |
| `started_at`, `finished_at` | timestamptz | |
| `file_uri` | text, nullable | The bulk file used |
| `file_updated_at` | timestamptz, nullable | Its `updated_at`; the skip check compares against this |
| `counts` | jsonb | Per table: added, changed, marked missing, returned, plus digital-only skipped and total lines read |
| `error` | text, nullable | For failed runs |

### Job: `npm run import:scryfall`

1. Ask the API for `GET /bulk-data/default_cards`, `GET /sets` and `GET /symbology`, about 100 ms apart, with our headers. The sets list may page; follow `next_page`.
2. If the card file's `updated_at` equals the last successful run's and `--force` isn't set, skip the download.
3. Otherwise download `jsonl_download_uri` to a temp file and check its size against `compressed_size`. Retry the download on mismatch.
4. Fill the staging tables. These are temporary tables on the job's one connection, so nothing anyone can see changes yet:
   - Load sets and symbols.
   - Stream the file: gunzip → one line at a time → parse → check its shape (G2) → skip digital-only → drop `prices` and `purchase_uris` → `COPY` into the card staging table. A line that isn't valid JSON, or fails the shape check, counts as a bad card. 1–10 bad cards are skipped and listed; more than 10 fail the run.
5. In one transaction:
   - For each of the three tables: insert new rows; update rows whose `data` differs (`IS DISTINCT FROM`); set `missing_since` on rows not in staging; clear it on rows that came back. If the card file was skipped, `card_printing` is left alone.
   - Apply the brake (more than 1% and at least 5 rows marked missing in one table → roll back and fail), unless `--allow-missing` is set.
   - Write the `import_run` row.
6. Delete the temp file and drop the staging tables. Print a summary of the counts. Exit 1 on failure, after logging the failed run in its own small transaction.

It needs `DATABASE_URL`, like the other import jobs. Running it nightly is M6's job.

**`--allow-missing`** lets one run past the brake. It's for a person to use by hand after checking that a large removal is genuine. The run's `counts` record that the brake was overridden.

**`--check`** needs no database. It runs steps 1–3 and the streaming part of step 4 against the real file, then prints:
- lines read, kept and skipped as digital-only
- printings without a TCGplayer ID
- lines that failed to parse
- sets and symbols fetched
- cards failing the shape check, with the reason for each
- printings whose set isn't in the set list
- peak memory

### Tests

All run on PGlite here and real Postgres in CI. The `COPY` step runs only on real Postgres (`hasRealPostgres`). On PGlite the staging table is filled with plain inserts, and the same merge SQL is tested.

1. **Card rows** (no database): from the sample file, a double-faced card, a split card, a `reversible_card` (null `oracle_id`), a token, an etched foil with its own TCGplayer ID, a Japanese-only printing and a card without a TCGplayer ID all become the expected rows. A digital-only card is skipped. `prices` and `purchase_uris` are gone from `data`. A card missing `collector_number`, or with a number where text belongs, fails the shape check with a message naming the field. A new unknown field passes and is kept.
2. **Client** (fake fetch, no network): sends our User-Agent and the right Accept header; retries a 429 and a 503 and honours `Retry-After`; gives up after 3 retries; rejects a download whose size doesn't match.
3. **Import** (database):
   - the first load adds everything
   - a second identical load changes nothing
   - a changed card updates only that row
   - a dropped card gets `missing_since`, and putting it back clears it
   - a file dropping more than 1% (and at least 5 rows) fails and changes nothing; the same file with `--allow-missing` succeeds
   - one vanished symbol doesn't trip the brake; five do
   - 10 bad cards are skipped and listed and the rest loads; 11 fail the run and change nothing
   - a bulk listing without `jsonl_download_uri` fails with that name in the error
   - a failure partway (e.g. a bad card line after sets and symbols are staged) changes nothing and logs a failed run
   - an unchanged `updated_at` skips the cards but still refreshes sets and symbols
   - `--force` loads anyway
   - every run writes an `import_run` row with the right status and counts
   - every printing's `set_code` is found in `card_set`

## Documentation changes

**`docs/architecture.md`**
- **§3:** the nightly Scryfall pull is the Default Cards bulk file as gzipped JSONL (about 76 MB compressed), plus the set list and symbols.
- **§4 Data storage:** Card printing lists its lookup columns. It stores Scryfall's object without prices and buy links, and is never deleted (`missing_since`). Add **Card set**, **Card symbol** and **Import run**.
- **§7 Alternatives**, two rows:
  - All Cards instead of Default Cards: five times the size; language lives on the stock line instead.
  - `/cards/manifest` with per-card API calls instead of the bulk file: 10 requests a minute, and about 100,000 cards fetched one by one.
- **§8 Decision log**, rows dated Oct 28, 2026, status Accepted:

  | # | Decision |
  | --- | --- |
  | 30 | Card data comes from Scryfall's Default Cards bulk file; a stock line's language is stored on the stock line, not as a separate printing |
  | 31 | Printings not available in paper, and digital-only sets, are not loaded |
  | 32 | Scryfall's prices and purchase links are dropped on import; prices come only from MTGJSON |
  | 33 | Printings, sets and symbols are never deleted; missing ones get `missing_since`; a run that would mark more than 1% (and at least 5 rows) of a table missing changes nothing and fails, unless a person reruns it with `--allow-missing` |
  | 34 | The Scryfall import runs daily (new printings and TCGplayer IDs arrive often), skips an unchanged bulk file, and is all or nothing; every import run, including failures, is logged in `import_run` |
  | 35 | Imports stream large files from disk into `COPY`, apply changes in one transaction, and run with capped memory (256 MB heap and a 4 MB young generation for Scryfall) |
  | 36 | Every Scryfall request sends `LocalCardboard/<version> (+https://localcardboard.com; contact@localcardboard.com)`, with the version bumped each milestone |
  | 37 | Scryfall's set list and card symbols are loaded alongside the cards |
  | 38 | Every outside data source gets a daily changelog watcher (a scheduled Claude task on Haiku that opens a `needs-triage` issue for each relevant change), set up in the milestone that adds the source |
  | 39 | Imports check the shape of what they receive and fail loudly on a format change; a handful of odd records are skipped and listed instead of blocking the run |

- **§9 Open questions**, new row: "Host our own copy of Scryfall's card images and symbols?"
  - For: Scryfall now asks large apps to; images keep working through Scryfall outages, renames or limits; one domain; players' browsers don't contact Scryfall.
  - Against: about 10–11 GB for `grid` + `thumb`, an initial download of about 220,000 files, and one more nightly job.
  - Blocks nothing. Needed by: before a wider launch, or sooner if Scryfall makes it a rule. Owner: Ronny + Claude. Decision 4 stands until then.
- **§6 Observability:** the Scryfall changelog watcher exists (decision 38). Import-failure alerts are planned for M7, starting with "no successful import in 48 hours".
- **§10 Risks:** Scryfall's Jan 1, 2027 image change. Screens must use WebP `thumb`/`grid`/`display`, never the retired JPEG names, and must not hotlink PNGs.
- **§12 Glossary:** add Oracle ID, Block and Set group. Update Bulk file to say JSONL.
- Update "Last updated". Change nothing else.

**`CLAUDE.md`:** under Commands, `import:scryfall` is no longer a stub. Its rules are unchanged.

## Follow-up comments

Posted by Claude during the build:

- **#12 (M5 screens):**
  - Use the WebP image names (`thumb`, `grid`, `display`), never `small`/`normal`/`large`, and don't hotlink PNGs.
  - Hide printings with `missing_since`.
  - Draw mana costs and rules-text symbols from `card_symbol`, with its English alt text. Set symbols come from `card_set`.
  - For advanced search: `b:` and `g:` have their data in `card_set`. Tagger tags (`otag:`/`atag:`) need their bulk files loaded in that milestone. `cube:` can't be supported (Scryfall doesn't publish cube lists). `lang:` is answered from shop stock, since the catalogue holds one language per printing. Digital-only filters return nothing.
  - The image-hosting open question (§9).
- **#10 (M3 prices):** advanced search's `usd`, `eur` and `tix` filters need those prices. MTGJSON carries TCGplayer (USD), Cardmarket (EUR) and Cardhoarder (TIX), so which to keep is one of M3's grilling questions. M3 also sets up MTGJSON's changelog watcher (decision 38).
- **#11 (M4 stock):** each shop system whose API we call (Shopify, Square, Lightspeed) gets a changelog watcher in the milestone that builds its importer (decision 38). Shopify releases a new API version every quarter and retires each about a year later, so its importer needs planned updates. M4 also moves stock off merged printings using Scryfall's migrations list.
- **#14 (M7 launch prep):** the first import alert is "no successful Scryfall import in the last 48 hours", with matching checks for prices and stock.

## Done when

- [ ] `npm run lint`, `npm run typecheck` and `npm test` pass on this machine (PGlite).
- [ ] CI is green on the PR against real Postgres 18 + PostGIS 3.6.
- [ ] `npm run import:scryfall -- --check` has run against the real Default Cards file, and the PR shows its numbers: lines, kept, digital-only skipped, no TCGplayer ID, parse failures, sets, symbols, and peak memory under 256 MB.
- [ ] `docs/architecture.md` and `CLAUDE.md` are updated as above.
- [ ] #12, #10, #11 and #14 have their comments.
- [ ] The Scryfall changelog watcher exists as a daily scheduled task running on Haiku, and one test run has shown it finds the latest API post and doesn't duplicate an existing issue.

## Follow-ups (not in M2)

- M3: which prices to keep, including what advanced search needs; MTGJSON's changelog watcher.
- M4: language on the stock line; changelog watchers for shop system APIs; moving stock off merged printings using Scryfall's migrations list.
- M5: WebP image names, symbols, hiding missing printings, depth of search syntax, Tagger tags.
- M6: the first full load against real Postgres, then the nightly schedule.
- M7: the "no successful import in 48 hours" alert.
- Before a wider launch: host our own copy of Scryfall's images and symbols? (§9)
