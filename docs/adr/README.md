# Decisions by task

Follow a number to read the decision and its reasons. Gaps reflect the original numbering.
Each rule still applies unless marked **Replaced** or **on hold**. The last column shows what runs, what you can check and what remains planned.
For the current HTTP routes, see the [architecture](../architecture.md#3-system-overview).

## Find a shop and follow its link

| Decision | Rule | What to check today |
| --- | --- | --- |
| [24](0024-shop-map-points-saved-once.md) | Save the verified map point once per shop. | [Search area tests](../../test/counted-shops.test.ts) |
| [27](0027-permanent-shop-slugs.md) | Keep the shop slug when a name changes. | [Shop import tests](../../test/import-shops.test.ts) |
| [28](0028-shop-hours-and-events.md) | Keep weekly hours and recurring Magic events. | [Local time and event tests](../../test/schedule.test.ts) |
| [161](0161-clicks-counted-by-our-own-redirect.md) | Count eligible clicks through our redirect. | [Redirects, prefetches and failed writes](../../test/go-endpoint.test.ts) |
| [164](0164-each-heavy-kind-of-request-gets-a-pool-of-its-own.md) | Give shop lookup and click storage one second together. Reserve a connection for them. | [Route deadline](../../src/db/go-endpoint.ts), [pool tests](../../test/pools.test.ts) and [lost clicks](../../src/lib/request-log.ts) |
| [170](0170-typed-places.md) | Look up a typed city or ZIP area locally. | [Place replies](../../test/places-endpoint.test.ts) and [counted shops](../../test/shops-endpoint.test.ts) |

## Read stock and accept a delivery

| Decision | Rule | What to check today |
| --- | --- | --- |
| [6](0006-no-storefront-scraping.md) | Use only inventory routes the shop agreed to. Never scrape a storefront. | [Shop policy](../agents/data-sources.md#shops-and-images). Live feeds are planned. |
| [7](0007-one-stock-table.md) | Write every stock line against one printing in the same table. | [Stock reader](../../src/db/stock.ts) and [tests](../../test/stock.test.ts). The [card routes](../api/cards.md) show local copies of one printing. |
| [163](0163-a-stock-arrivals-time-is-its-files-modified-time.md) | Preserve the stock file's modified time. It dates the arrival. | [Replays, older files and future dates](../../test/import-stock.test.ts) |
| [80](0080-last-updated-is-when-the-shops-stock-arrived.md) | Use the arrival time as last updated, even for unchanged lines. | [Stock line dates](../../test/stock.test.ts) |
| [142](0142-a-sources-latest-stock-is-the-one-that-arrived-last.md) | An accepted empty delivery withdraws that source's earlier lines. Older files cannot bring them back. | [Empty and out-of-order arrivals](../../test/stock.test.ts) |
| [162](0162-listed-shops-with-no-stock-arrival-are-marked.md) | An accepted empty delivery clears `noStockYet`. A refused first delivery leaves stock unknown. | [Arrival tests](../../test/stock.test.ts), [shop list](../../test/shops-endpoint.test.ts), [search coverage](../../test/search-coverage.test.ts) and [deck coverage](../../test/deck-check.test.ts) |

## Search for a card or copy

| Decision | Rule | What to check today |
| --- | --- | --- |
| [55](0055-scryfall-search-syntax-at-launch.md) | Read Scryfall search syntax and its defaults. | [Search reader](../../test/search-reader.test.ts) and [defaults](../../test/search-default.test.ts) |
| [56](0056-every-answerable-search-word.md) | Run supported terms and warn about the rest. | [Warnings](../../test/search-warnings.test.ts) |
| [58](0058-search-never-calls-scryfall.md) | Answer searches locally. | [Search engine](../../src/db/search/engine.ts) and [daemon parity tests](../../test/search-daemon.test.ts) |
| [60](0060-in-stock-only-by-default.md) | Show cards in stock by default. | [Stock filters](../../test/search-stock.test.ts) |
| [64](0064-nicknames-defined-by-us.md) | Maintain nickname lists and rules locally. | [Nickname tests](../../test/search-printing-nicknames.test.ts) |
| [65](0065-one-copy-must-fit.md) | One copy must meet all copy filters. | [Copy matching](../../test/search-copies.test.ts) |
| [68](0068-shop-and-shopprice-words.md) | Keep shop prices separate from market prices. | [Shop filters](../../test/search-shops.test.ts) and [market prices](../../test/search-prices.test.ts) |
| [69](0069-representative-printing.md) | Choose a representative printing from the matches. | [Printing preferences](../../test/search-representative.test.ts) |
| [71](0071-search-length-and-time-limits.md) | Limit search length and elapsed time. | [Refusals](../../test/search-endpoint.test.ts) |
| [73](0073-search-text-holds-the-search.md) | Share the search text and keep the search area separate. | [Area parameters](../../test/search-endpoint.test.ts) and [display options](../../test/display-options.test.ts) |
| [120](0120-flavour-name-read-through-an-index.md) | Index flavour names only where present. | [Printing indexes](../../src/db/schema.ts) and [name tests](../../test/search-names.test.ts) |
| [123](0123-exact-name-drops-what-a-name-word-drops.md) | Normalize exact names separately from quoted phrases. | [Name matching](../../test/search-names.test.ts) |
| [167](0167-broad-search-speed.md) | Time each broad search on both paths. | [Rehearsal](../agents/server.md#time-broad-searches) |
| [168](0168-search-standby.md) | Let a second daemon answer from the same approved snapshot. | [Reader tests](../../test/search-daemon.test.ts), [publication](../../test/search-publication.test.ts) and [rush hour](../agents/server.md#check-the-search-standby) |

## Refresh search and suggest names

| Decision | Rule | What to check today |
| --- | --- | --- |
| [159](0159-rust-search-daemon.md) | Use a local Rust daemon. Check the published generation before each search and suggestion. | [Publisher](../../src/db/publish-search.ts), [search client](../../src/db/search/daemon-client.ts) and [reload checks](../../.agents/skills/verify-localcardboard/features/search-daemon.md) |
| [165](0165-record-pending-search-changes-with-the-import.md) | Record the required refresh in the transaction that changes search data. | [Concurrent saves and rollback](../../test/import-run.test.ts) and [unchanged card files](../../test/import-scryfall.test.ts). See [159](0159-rust-search-daemon.md) for publication after commit. |
| [160](0160-compact-autocomplete-index-and-weighted-scorer.md) | Use compact name indexes and weighted ranking. | [Candidates](../../src/db/search/suggest-candidates.ts), [ranking tests](../../test/suggest-rank.test.ts) and [daemon parity](../../test/search-daemon.test.ts) |
| [138](0138-autocomplete-finds-names-through-gin-trigram-indexes.md) | Trigram candidates. **Replaced** by [160](0160-compact-autocomplete-index-and-weighted-scorer.md). | [Current candidates](../../src/db/search/suggest-candidates.ts) |
| [154](0154-autocomplete-match-quality.md) | Original ranking rules. **Replaced** by [160](0160-compact-autocomplete-index-and-weighted-scorer.md). | [Current scorer](../../src/lib/search/suggest-rank.ts) |

## Check a deck

| Decision | Rule | What to check today |
| --- | --- | --- |
| [124](0124-moxfield-node-https-boundary.md) | Confine the Moxfield User-Agent to the Moxfield transport. | [Transport tests](../../test/moxfield-read-deck.test.ts) |
| [125](0125-moxfield-postgres-pace-and-monotonic-gate.md) | Pace Moxfield calls across processes and share pauses. | [Pacing tests](../../test/moxfield-read-deck.test.ts) and [pool isolation](../../test/pools.test.ts) |
| [126](0126-moxfield-unlisted-and-post-only.md) | Read public and unlisted links only on submission. Never save the deck. | [Deck requests](../../test/deck-endpoint.test.ts) and [request log](../../src/lib/request-log.ts) |
| [127](0127-deck-matching-existing-tables.md) | Resolve deck entries against the existing catalogue. | [Deck matching](../../test/deck-check.test.ts) |
| [166](0166-limit-concurrent-deck-checks-per-client.md) | In tunnel mode, allow two deck checks per client address. | [Deck tests](../../test/deck-endpoint.test.ts). The pilot tunnel is planned. |
| [171](0171-share-repeated-deck-submissions.md) | Share identical deck posts in one site process during a check and for up to two seconds after it. | [Deck tests](../../test/deck-endpoint.test.ts) and [request log](../../src/lib/request-log.ts) |

## Run an import

| Decision | Rule | What to check today |
| --- | --- | --- |
| [85](0085-import-runs-wait-for-the-same-source.md) | Lock each source until the save finishes. | [Concurrent runs](../../test/import-run.test.ts) |
| [151](0151-separate-postgres-clients.md) | Keep the import lock and save on the same Postgres session. | [Lost connections](../../test/import-connection.test.ts) |
| [35](0035-stream-into-copy-capped-memory.md) | Stream rows into staging with COPY under a memory cap. | [Staging tests](../../test/staging.test.ts) and [command limits](../../package.json) |
| [36](0036-user-agent.md) | Identify the app, version and contact to Scryfall and MTGJSON. | [User-Agent](../../test/scryfall-client.test.ts) and [version rules](../../test/version-bump.test.ts) |
| [139](0139-one-scryfall-request-a-second-from-the-machine.md) | Share one Scryfall request per second across the machine. | [Pacing and pauses](../../test/scryfall-pace.test.ts) |
| [39](0039-shape-checks-and-odd-records.md) | Keep good data for an odd record and reject a broken file format. | [Import failures](../../test/import-scryfall.test.ts) |

## Update the catalogue and tags

| Decision | Rule | What to check today |
| --- | --- | --- |
| [4](0004-scryfall-bulk-files-and-linked-images.md) | Use Scryfall bulk files and link the supplied images. | [Importer](../../src/imports/scryfall.ts) and [image policy](../agents/data-sources.md#shops-and-images). The UI lives separately. |
| [30](0030-default-cards-bulk-file.md) | Load Default Cards. Keep the language of a copy on its stock line. | [Bulk file selection](../../test/scryfall-client.test.ts) and [stock fields](../../src/lib/stock-file.ts) |
| [31](0031-paper-printings-only.md) | Show paper printings only. | [Printing selection](../../test/scryfall-printings.test.ts) |
| [33](0033-never-delete-missing-since.md) | Retain missing records and hide missing printings. | [Missing records](../../test/import-scryfall.test.ts) and [visibility](../../test/shown-printings.test.ts) |
| [34](0034-daily-all-or-nothing-scryfall-import.md) | Apply card changes atomically and skip old files. | [Import tests](../../test/import-scryfall.test.ts). The [nightly check](../../.github/workflows/nightly.yml) uses a disposable database. Production scheduling is planned. |
| [47](0047-reversible-card-oracle-id.md) | Use a shared face oracle ID for a reversible printing when both sides agree. | [Reversible printings](../../test/import-scryfall.test.ts) |
| [49](0049-content-warning-printings.md) | Hide printings with a content warning. | [Shown printings](../../test/shown-printings.test.ts) |
| [52](0052-generated-lookup-columns.md) | Derive lookup columns in Postgres. | [Generated columns](../../src/db/schema.ts) |
| [92](0092-printing-row-serves-search.md) | Store frequently read fields and sort keys on printing rows. | [Printing layout](../../src/db/schema.ts) and [ordering tests](../../test/search-order.test.ts) |
| [57](0057-oracle-and-art-tags.md) | Load function and art tags by ID. Include child tags. | [Tag import](../../test/import-tags.test.ts) and [tag searches](../../test/search-tags.test.ts) |
| [145](0145-a-set-code-names-the-set-scryfall-still-lists.md) | Resolve a reused set code to the listed set. | [Set replacement](../../test/replaced-set.test.ts) |

## Update market prices

| Decision | Rule | What to check today |
| --- | --- | --- |
| [5](0005-mtgjson-prices-with-credit.md) | Credit MTGJSON and TCGplayer. Use only TCGplayer Market Price. | [Price import](../../src/imports/prices.ts) and [credit terms](../architecture.md#5-licensing-and-data-terms). Verify display in the separate UI. |
| [41](0041-latest-price-only.md) | Keep only the latest market price and date per finish. | [Price reader](../../src/db/prices.ts) |
| [42](0042-missing-prices-kept.md) | Keep the previous price and date when the feed omits a price. | [Missing prices](../../test/import-prices.test.ts) |
| [43](0043-mtgjson-csv-folder-nightly.md) | Stream MTGJSON price and identifier CSV files. | [Files](../../test/mtgjson-files.test.ts) and [CSV reader](../../test/mtgjson-csv.test.ts) |
| [45](0045-price-safety-brake.md) | Stop a price import if too much data would be lost. | [Safety brake](../../test/import-prices.test.ts) |

## Run the backend and test a change

| Decision | Rule | What to check today |
| --- | --- | --- |
| [1](0001-typescript-nextjs.md) | Host the TypeScript API in Next.js. | [HTTP routes](../../src/app/api/) |
| [2](0002-postgres-postgis-on-app-server.md) | Run Postgres with PostGIS beside the app. | [Distance queries](../../src/db/geography.ts). Production hosting is planned. |
| [3](0003-one-vultr-server-in-dallas.md) | Host the pilot in Dallas behind Cloudflare. | [Rehearsal box](../agents/server.md#the-rehearsal-box) only. Deployment is planned. |
| [9](0009-drizzle-over-prisma.md) | Use Drizzle with direct SQL where needed. | [Database clients](../../src/db/client.ts) |
| [18](0018-postgres-18-postgis-3-6-ubuntu-26-04.md) | Test on Postgres 18 with PostGIS 3.6. | [CI database](../../.github/workflows/ci.yml) |
| [86](0086-bun-installs-dependencies.md) | Install locked dependencies with Bun. Run the app on Node. | [Package scripts](../../package.json) and [Node version](../../.nvmrc) |
| [93](0093-test-files-share-a-worker.md) | Share modules on Postgres test workers and shuffle files. | [Vitest configuration](../../vitest.config.ts) |
| [95](0095-oxlint-lints-the-code.md) | Run Oxlint with type information. | [Lint rules](../../oxlint.config.ts) and [scripts](../../package.json) |
| [150](0150-linear-solo-agent-workflow.md) | Agent findings enter Linear Triage and Ronny sets priority. **Replaced.** The current rule is the engineering decision [Linear holds work, Git holds the plan](https://github.com/Local-Cardboard/engineering/blob/main/DECISIONS.md#linear-holds-work-git-holds-the-plan). | [Dev sync alert details](../agents/linear.md) |
| [152](0152-bound-ci-time-and-spend.md) | Keep ready PR checks under four minutes at p90 with a five-minute hard stop. Only the $15 monthly spending limit is **on hold**. | [CI policy](../agents/git.md#ci) and [workflow](../../.github/workflows/ci.yml) |
| [153](0153-test-on-real-postgres.md) | Use a throwaway Postgres database when available. | [Database selection](../../test/test-database.ts) |
| [158](0158-retire-mem0-shared-memory.md) | Keep standing instructions in the repository after retiring Mem0. | [Agent guide](../../AGENTS.md) and [Claude settings](../../.claude/settings.json) |
| [169](0169-keep-idle-server-connections-open.md) | Keep idle Postgres pool connections open on the server with `LCB_DB_IDLE_CONNECTIONS=keep`. Close them after 20 s elsewhere. | [Env parser](../../src/lib/env.ts), [pool setup](../../src/db/client.ts) and [tests](../../test/db-client.test.ts) |
