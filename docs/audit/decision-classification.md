# Backend decision records by enforcement

Base revision `8641a9f8`, December 15, 2026. This file is generated. Edit [decisions.jsonl](decisions.jsonl) or [removed-decisions.tsv](removed-decisions.tsv), then run `node docs/audit/decisions.mjs`. The [audit report](backend-architecture-audit.md) ranks the findings.

## Summary

The highest decision number is 170. 71 records are in [docs/adr](../adr/README.md). 79 were removed and 20 numbers were never filed.

| Class | Records | Meaning |
| --- | ---: | --- |
| Enforced | 64 | Architecture, types or tests make the rule hold. 36 of these have a stated gap. |
| Active, not enforced | 5 | People and agents must still follow the rule. Only prose holds it. |
| Historical context | 0 | The record no longer guides work and is kept for its reasons. No current record fits: every record still states a rule in force or was replaced. |
| Superseded | 2 | A later record replaced it. |

Each class answers one question: what stops a change that breaks the rule? A test counts when its title is named and it would fail. A check that runs only in a rehearsal counts too, with the gap stated. A type counts when the wrong state cannot be written. Architecture counts when the code offers no other path, or when lint or CI refuses the change.

The lead checked every evidence pointer below by script. Each file exists, each line is inside the file and each quoted test title is in its test file. The full suite passed at the base revision with the daemon tests required. Reviewers read the tests. They did not run them one by one.

## Find a shop and follow its link

| Record | Class | Held by | Gap |
| --- | --- | --- | --- |
| [0024](#0024) Save each shop’s map point | Enforced | types, tests | Yes |
| [0027](#0027) Keep a shop’s slug when it changes name | Enforced | architecture, tests | Yes |
| [0028](#0028) List confirmed recurring shop events | Enforced | types, tests | Yes |
| [0161](#0161) Count players sent to shops through our own redirect | Enforced | architecture, types, tests | No |
| [0164](#0164) Each heavy kind of request gets a pool of its own | Enforced | architecture, tests | Yes |
| [0170](#0170) Look up a typed city or ZIP area locally | Enforced | architecture, tests | Yes |

### 0024

[Save each shop’s map point](../../docs/adr/0024-shop-map-points-saved-once.md). **Enforced**, held by types, tests.

- **Rule today.** Each shop carries one stored map point from the reviewed shop file, and nearby searches read that point with no geocoder at run time.
- **Original reason.** Street-address estimates put pilot shops 22 to 600 metres from their buildings, so a corrected point kept with each shop preserves the verified location and lets nearby-stock search work without a runtime geocoder.
- **Gaps and exceptions.** The point is required and used, but nothing checks that it was verified. location.source (census or manual) is parsed at src/lib/shop-file.ts:100 and never stored, so the code cannot tell a corrected point from a street estimate.
- **Evidence.**
  - [src/lib/shop-file.ts:97](../../src/lib/shop-file.ts) location is a required field of every shop entry (read)
  - [src/db/schema.ts:44](../../src/db/schema.ts) shop.location is a NOT NULL geography point, one column per shop (read)
  - [src/db/shops.ts:267](../../src/db/shops.ts) the loader writes the file's lat and lng as given (read)
  - [src/db/shops.ts:77](../../src/db/shops.ts) distance is measured from shop.location; no geocoder anywhere in src (rg 'geocod' finds nothing) (read)
  - [test/shop-file.test.ts:27](../../test/shop-file.test.ts) "follows the shop file's rules" (each point inside an Oklahoma box)
  - [test/import-shops.test.ts:165](../../test/import-shops.test.ts) "stores the location as a PostGIS geography point"
  - [test/counted-shops.test.ts:49](../../test/counted-shops.test.ts) "are only the shops inside an area, nearest first, each with its distance"

### 0027

[Keep a shop’s slug when it changes name](../../docs/adr/0027-permanent-shop-slugs.md). **Enforced**, held by architecture, tests.

- **Rule today.** A shop keeps its slug for good: the loader matches shops by slug, a name change updates the same row, and a change that removes a slug from data/shops.json fails a test.
- **Original reason.** The shop import matches an incoming shop by slug and search accepts the slug as a shop identifier, so the slug is set once and a later name change updates the same shop while existing searches still find it.
- **Gaps and exceptions.** Nothing checks how a new slug is formed. The record says it comes from the common name and city; data/shops.json follows that today, but only the lowercase-hyphen pattern at src/lib/shop-file.ts:82 is checked.
- **Doubt.** test/shop-file.test.ts:52 skips when no main branch is available to compare with (test/pr-change.ts:40). CI fetches full history (.github/workflows/ci.yml:161), so it should run on PRs; I did not run it.
- **Drift.** Index row 27 links test/import-shops.test.ts, which has no test that renames a shop or keeps a slug. The guard that holds the rule is test/shop-file.test.ts:52.
- **Follow-up.** Point index row 27 at test/shop-file.test.ts "deletes no shop in this change".
- **Evidence.**
  - [src/db/shops.ts:212](../../src/db/shops.ts) the loader finds the existing row by entry.slug, then updates its name and details (read)
  - [src/db/shops.ts:83](../../src/db/shops.ts) a shop name filter also matches the slug exactly (read)
  - [src/db/schema.ts:36](../../src/db/schema.ts) shop.slug is UNIQUE NOT NULL (read)
  - [test/shop-file.test.ts:52](../../test/shop-file.test.ts) "deletes no shop in this change" (fails when a PR drops a slug from data/shops.json)
  - [test/import-shops.test.ts:132](../../test/import-shops.test.ts) "updates changed details and replaces changed events" (same slug, changed fields, one row)

### 0028

[List confirmed recurring shop events](../../docs/adr/0028-shop-hours-and-events.md). **Enforced**, held by types, tests.

- **Rule today.** The shop file holds only weekly hours and weekly recurring Magic events, with a checked-on date whenever either is listed; one-off dated events cannot be written.
- **Original reason.** The pilot shop list is kept through reviewed file changes, and one-off dates go stale faster than that process can maintain them, so only weekly hours and recurring events confirmed by a shop or by Ronny are kept.
- **Gaps and exceptions.** The shape is enforced. Who confirmed the schedule (the shop or Ronny) is prose only: the file records a checked-on date, not a confirmer.
- **Evidence.**
  - [src/lib/shop-file.ts:57](../../src/lib/shop-file.ts) a weekly event is a strict object of weekday, start time and format, with no date field (read)
  - [src/lib/shop-file.ts:113](../../src/lib/shop-file.ts) scheduleCheckedOn is required when hours or weekly events are listed (read)
  - [src/db/schema.ts:72](../../src/db/schema.ts) shop_weekly_event.day_of_week is checked BETWEEN 1 AND 7 (read)
  - [test/shop-file.test.ts:116](../../test/shop-file.test.ts) "requires a checked-on date when hours or events are listed"
  - [test/shop-file.test.ts:125](../../test/shop-file.test.ts) "rejects unknown fields, bad times and bad time zones"
  - [test/schedule.test.ts:82](../../test/schedule.test.ts) "dates each weekly event once, from the shop's today through six days on, in order"

### 0161

[Count players sent to shops through our own redirect](../../docs/adr/0161-clicks-counted-by-our-own-redirect.md). **Enforced**, held by architecture, types, tests.

- **Rule today.** Shop links go through GET /api/go, which counts one eligible click per full GET to a listed shop through recordShopClick only, and stores no IP address or user agent.
- **Original reason.** We could never tell a shop how many players we sent, and a click not counted when it happens can't be counted later; analytics tools or tagged links would send player data elsewhere or give us no count.
- **Run in this audit.** Lead check on the copy: the example client’s visit added one `shop_click` row with page `card` and the matched printing. A prefetch added none.
- **Evidence.**
  - [oxlint.config.ts:139](../../oxlint.config.ts) lint allows shop_click only in src/db/schema.ts and src/db/clicks.ts (read)
  - [src/db/schema.ts:1014](../../src/db/schema.ts) shop_click has shop, time, printing and page; no address or user-agent column (read)
  - [src/db/clicks.ts:24](../../src/db/clicks.ts) recordShopClick inserts only for a counted (listed) shop and nulls a bad page or printing (read)
  - [src/db/go-endpoint.ts:57](../../src/db/go-endpoint.ts) HEAD, prefetch, router fetch and crawlers are not clicks (read)
  - [test/go-endpoint.test.ts:83](../../test/go-endpoint.test.ts) "forwards a player to a listed shop's stored website, never kept, and counts one click"
  - [test/go-endpoint.test.ts:193](../../test/go-endpoint.test.ts) "forwards HEAD, and counts nothing"
  - [test/go-endpoint.test.ts:128](../../test/go-endpoint.test.ts) "stores a page outside the fixed list as none"
  - [test/clicks.test.ts:46](../../test/clicks.test.ts) "adds no row for an unknown or unlisted shop, and says so"

### 0164

[Each heavy kind of request gets a pool of its own](../../docs/adr/0164-each-heavy-kind-of-request-gets-a-pool-of-its-own.md). **Enforced**, held by architecture, tests.

- **Rule today.** Shop link lookup and click storage share a one-second deadline on the main pool, which no heavy route uses; a lookup timeout answers 503 and a lost click still answers 302 with clickLost in the log.
- **Original reason.** On one shared pool, deck checks made shop links wait about a second and lose clicks; separate pools cap every heavy kind with no sorting policy, so the shop link keeps its connection.
- **Gaps and exceptions.** No test asserts the pool sizes or their total of 11; a change to POOL_SIZES fails only if it breaks a behaviour test. The server allowance (14 connections with an online build and an import) is operator prose.
- **Doubt.** test/pools.test.ts:127 runs only with a real Postgres (describe.runIf(hasRealPostgres)). CI sets DATABASE_URL (.github/workflows/ci.yml:140), so it runs there; it is skipped on PGlite-only runs.
- **Evidence.**
  - [src/db/go-endpoint.ts:9](../../src/db/go-endpoint.ts) TIME_LIMIT_MS = 1_000 covers lookup and write (read)
  - [src/app/api/go/route.ts:5](../../src/app/api/go/route.ts) the redirect uses getDb() (main); search, suggest, shops, cards and health name their own pools (read)
  - [src/db/client.ts:19](../../src/db/client.ts) POOL_SIZES: deck 2, search 2, suggest 2, cards 1, health 1, shops 1, moxfield 1; main defaults to 1 (src/lib/env.ts:22) for 11 in all (read)
  - [src/lib/request-log.ts:18](../../src/lib/request-log.ts) the log line carries clickLost (read)
  - [test/pools.test.ts:446](../../test/pools.test.ts) "leaves the shop link its connections: 302 within its 1 s limit and one counted click"
  - [test/pools.test.ts:400](../../test/pools.test.ts) "forwards and counts a click while three shop lists wait for stock arrivals"
  - [test/go-endpoint.test.ts:200](../../test/go-endpoint.test.ts) "answers 503, never kept, and counts nothing when finding the shop passes its time limit"
  - [test/go-endpoint.test.ts:210](../../test/go-endpoint.test.ts) "still forwards the player when the count write fails, and says the click was lost"

### 0170

[Look up a typed city or ZIP area locally](../../docs/adr/0170-typed-places.md). **Enforced**, held by architecture, tests.

- **Rule today.** A typed city or ZIP is looked up in data/places.tsv held in the server process, sent in a POST body, with no database read, outside request, or logging of the text.
- **Original reason.** Players can choose a place without sharing their device's position, and the text goes in a POST body and is never kept because even a development server trace can keep a URL.
- **Gaps and exceptions.** Rebuilding data/places.tsv (review columns, name endings and terms before changing the year and hashes) is operator prose; src/tools/gazetteer.ts checks only the SHA-256 and the 28 renamed places.
- **Evidence.**
  - [src/app/api/places/route.ts:4](../../src/app/api/places/route.ts) the route exports POST only (read)
  - [src/lib/places-endpoint.ts:22](../../src/lib/places-endpoint.ts) data/places.tsv is read once when the module loads; the file imports no database or HTTP code (read)
  - [test/places-endpoint.test.ts:118](../../test/places-endpoint.test.ts) "refuses unusable text without logging or echoing it"
  - [test/places-endpoint.test.ts:97](../../test/places-endpoint.test.ts) "finds cities by the name players type, not the Census name"
  - [test/places-endpoint.test.ts:130](../../test/places-endpoint.test.ts) "rejects malformed requests and limits the body separately from the text"

## Read stock and accept a delivery

| Record | Class | Held by | Gap |
| --- | --- | --- | --- |
| [0006](#0006) Accept shop stock only through agreed integrations | Active, not enforced | nothing | Yes |
| [0007](#0007) Put stock from every source behind one interface | Enforced | architecture, types, tests | Yes |
| [0163](#0163) A stock arrival's time is its file's modified time | Enforced | tests | Yes |
| [0080](#0080) Date stock by the shop’s latest delivery | Enforced | tests | No |
| [0142](#0142) Apply shop stock by arrival time | Enforced | tests | No |
| [0162](#0162) Mark listed shops whose stock we do not have yet | Enforced | tests | No |

### 0006

[Accept shop stock only through agreed integrations](../../docs/adr/0006-no-storefront-scraping.md). **Active, not enforced**, held by nothing.

- **Rule today.** Take shop stock only through a route the shop agreed to, and never scrape any storefront.
- **Original reason.** Some storefronts prohibit scraping even when an individual shop gives permission, so stock comes only through a route the shop agreed to.
- **Gaps and exceptions.** Today the code offers no network path for stock, so no scraper exists. Nothing would stop one being added: createHttpClient sends to any host but Moxfield.
- **Evidence.**
  - [src/lib/stock-import.ts:50](../../src/lib/stock-import.ts) the only stock path today reads a local JSON file given to import:stock (read)
  - [src/lib/shop-file.ts:4](../../src/lib/shop-file.ts) inventoryRoutes are none, store_access, scheduled_export, spreadsheet_export; every shop in data/shops.json is none (read)
  - [oxlint.config.ts:318](../../oxlint.config.ts) lint sends every fetch in src through createHttpClient (read)
  - [src/lib/http-client/index.ts:100](../../src/lib/http-client/index.ts) createHttpClient refuses Moxfield but has no host allowlist, so a storefront request would pass (read)
  - [docs/agents/data-sources.md:5](../../docs/agents/data-sources.md) "Never scrape TCGplayer, Shopify or any storefront" (read)

### 0007

[Put stock from every source behind one interface](../../docs/adr/0007-one-stock-table.md). **Enforced**, held by architecture, types, tests.

- **Rule today.** Every stock source writes stock lines against one printing in stock_line through src/db/stock.ts, and search, card pages and deck checks read stock only through that module.
- **Original reason.** A new import route can serve both search and the card page without changing either reader when every source writes to one table behind one module.
- **Gaps and exceptions.** The lint boundary covers src/** only. deploy/check/check-stock.ts and deploy/check/recovery.sql name stock_line directly; I did not check whether they only read.
- **Evidence.**
  - [oxlint.config.ts:132](../../oxlint.config.ts) lint allows stock_line, dropped_stock_line and stock_arrival only in src/db/schema.ts and src/db/stock.ts (read)
  - [src/db/schema.ts:876](../../src/db/schema.ts) stock_line keys each line by shop, printing (FK to card_printing), finish, condition and language (read)
  - [src/db/stock.ts:362](../../src/db/stock.ts) the search daemon's snapshot reads stock through snapshotStockLinesQuery in the same module (read)
  - [test/stock.test.ts:1065](../../test/stock.test.ts) "the stock lines that count, in %s" (describe.each over every reader)
  - [test/stock.test.ts:673](../../test/stock.test.ts) "keep one line per printing, finish, condition and language"

### 0163

[A stock arrival's time is its file's modified time](../../docs/adr/0163-a-stock-arrivals-time-is-its-files-modified-time.md). **Enforced**, held by tests.

- **Rule today.** import:stock dates an arrival by its file's modified time, skips a file no newer than the last loaded, and refuses a future-dated or older-than-latest file even with --force.
- **Original reason.** The load time would make a file loaded late look newer than the shop's list was, so the file's own modified time dates the arrival.
- **Gaps and exceptions.** Copying a file with cp -p, and touching it to reload, are operator prose (src/imports/stock.ts:14).
- **Evidence.**
  - [src/lib/stock-import.ts:38](../../src/lib/stock-import.ts) find() takes mtime and refuses a time past now (read)
  - [src/db/import-run.ts:147](../../src/db/import-run.ts) a file no newer than the newest loaded is logged unchanged unless forced (read)
  - [test/import-stock.test.ts:125](../../test/import-stock.test.ts) "stores its lines, dated by the file's modified time, in one succeeded run"
  - [test/import-stock.test.ts:160](../../test/import-stock.test.ts) "when no newer than the last one loaded, is logged unchanged, not read, and re-dates no line"
  - [test/import-stock.test.ts:227](../../test/import-stock.test.ts) "modified in the future, changes no stock line and logs a failed run"
  - [test/import-stock.test.ts:242](../../test/import-stock.test.ts) "older than a later arrival, with force, changes nothing and fails naming the later time"

### 0080

[Date stock by the shop’s latest delivery](../../docs/adr/0080-last-updated-is-when-the-shops-stock-arrived.md). **Enforced**, held by tests.

- **Rule today.** Every stock line a delivery lists takes that delivery's arrival time as last updated, changed or not.
- **Original reason.** A shop can confirm a copy without changing its price or count, and dating only changed lines would make recently confirmed stock look stale.
- **Evidence.**
  - [src/db/stock.ts:196](../../src/db/stock.ts) every winning line is written with updated_at = the arrival time, on insert and on conflict (read)
  - [test/stock.test.ts:613](../../test/stock.test.ts) "is the stock's arrival time on every line written, changed or not"
  - [test/import-stock.test.ts:150](../../test/import-stock.test.ts) "when newer and leaving a line out, removes that line and re-dates the rest (decision 80)"

### 0142

[Apply shop stock by arrival time](../../docs/adr/0142-a-sources-latest-stock-is-the-one-that-arrived-last.md). **Enforced**, held by tests.

- **Rule today.** A source's latest arrival decides its stock: an empty arrival withdraws its earlier lines, an older arrival cannot bring lines back, and across sources the later arrival wins with byte order of source for ties.
- **Original reason.** Deliveries from one source can be written out of order, so recording arrival times, including for removed lines, keeps a late write from rolling a shop back or resurrecting an old copy.
- **Doubt.** In src/db/stock.ts:166 an earlier arrival writes dropped lines and returns stale, but src/lib/stock-import.ts:60 then throws, so import:stock rolls that write back. I did not trace whether another caller keeps it.
- **Run in this audit.** Lead check on the copy: an empty `import-stock` file left the shop’s `made-up` lines in place, because a withdrawal covers one source.
- **Evidence.**
  - [src/db/stock.ts:288](../../src/db/stock.ts) takesOver: later arrival wins, ties go to the source first in C collation (read)
  - [src/db/schema.ts:923](../../src/db/schema.ts) dropped_stock_line keeps when each removed line was last listed (read)
  - [test/stock.test.ts:266](../../test/stock.test.ts) "keeps an empty stock's arrival, so an older stock brings back nothing, new lines included"
  - [test/stock.test.ts:161](../../test/stock.test.ts) "with no lines, deletes the shop's lines from that source"
  - [test/stock.test.ts:314](../../test/stock.test.ts) "gives a line two sources list at the same arrival time to the source first in byte order"
  - [test/stock.test.ts:328](../../test/stock.test.ts) "doesn't let an older stock bring back a line its newer owner dropped; a later one can"

### 0162

[Mark listed shops whose stock we do not have yet](../../docs/adr/0162-listed-shops-with-no-stock-arrival-are-marked.md). **Enforced**, held by tests.

- **Rule today.** A listed shop with no recorded stock arrival is marked noStockYet in /api/shops and deck checks; an accepted empty arrival clears the mark and a refused first arrival keeps it.
- **Original reason.** A shop that sent stock with no lines told us it has none, which is not the same as never sending any, and counting it among shops that cover none would tell a player something we can't know yet.
- **Run in this audit.** Lead check on the copy: `noStockYet` was false after an accepted empty file and true with no `stock_arrival` row.
- **Evidence.**
  - [src/db/stock.ts:568](../../src/db/stock.ts) the mark reads only stock_arrival, never the inventory route (read)
  - [test/stock.test.ts:996](../../test/stock.test.ts) "is marked until it has a stock arrival, from any stock source"
  - [test/stock.test.ts:1003](../../test/stock.test.ts) "keeps the mark when its first arrival is refused"
  - [test/stock.test.ts:1009](../../test/stock.test.ts) "loses the mark with an arrival that held no stock lines"
  - [test/deck-check.test.ts:571](../../test/deck-check.test.ts) "says of a shop with no stock arrival that we do not have its stock yet, not that it covers none"

## Search for a card or copy

| Record | Class | Held by | Gap |
| --- | --- | --- | --- |
| [0055](#0055) Use Scryfall's search language at launch | Enforced | tests | No |
| [0056](#0056) Run the parts of a search the catalogue can answer | Enforced | tests | No |
| [0058](#0058) Run card searches against the local database | Enforced | architecture, tests | Yes |
| [0060](#0060) Show cards with local stock by default | Enforced | tests | No |
| [0064](#0064) Maintain local definitions for Scryfall nicknames | Enforced | tests | Yes |
| [0065](#0065) Require one shop copy to satisfy copy filters | Enforced | tests | No |
| [0068](#0068) Give local stock its own search words | Enforced | tests | No |
| [0069](#0069) Show a matching printing the player can buy | Enforced | tests | No |
| [0071](#0071) Bound work for each search | Enforced | tests | Yes |
| [0073](#0073) Keep query state in the search text and location outside it | Enforced | tests | Yes |
| [0120](#0120) Index the flavour name on the stored card | Enforced | architecture, tests | Yes |
| [0123](#0123) Index exact names using search's normalization rules | Enforced | architecture, tests | No |
| [0167](#0167) Give each broad search a speed target | Enforced | tests | Yes |
| [0168](#0168) Keep a second search daemon ready | Enforced | architecture, tests | Yes |

### 0055

[Use Scryfall's search language at launch](../../docs/adr/0055-scryfall-search-syntax-at-launch.md). **Enforced**, held by tests.

- **Rule today.** Search reads Scryfall's search language and keeps its defaults, including name order and hidden extras.
- **Original reason.** Players already search Scryfall and then check shops, so reading the language they already type lets one local search replace both steps.
- **Doubt.** Scryfall compatibility is checked against fixtures and research notes, not against Scryfall itself. That is by design (tests refuse Scryfall).
- **Drift.** Index row links search-default.test.ts as the 'defaults' check, but that file tests the is:default and is:atypical words. The record's defaults (name order, when extras appear) are tested in search-order, display-options and search-extras.
- **Follow-up.** Point the index row's defaults link at test/search-order.test.ts and test/search-extras.test.ts.
- **Evidence.**
  - [test/search-reader.test.ts:39](../../test/search-reader.test.ts) "reading search text" (syntax: words, quotes, minus, or, brackets)
  - [test/search-order.test.ts:317](../../test/search-order.test.ts) "reverses the name order, with order:name or alone" (line 323 asserts name order with no order word)
  - [test/display-options.test.ts:144](../../test/display-options.test.ts) "is name order without it"
  - [test/search-extras.test.ts:105](../../test/search-extras.test.ts) "are left out by default, and Un-set cards aren't"
  - [test/search-default.test.ts:29](../../test/search-default.test.ts) "match the printings with a traditional frame, border and finish, and only those" (is:default, a different meaning of default)

### 0056

[Run the parts of a search the catalogue can answer](../../docs/adr/0056-every-answerable-search-word.md). **Enforced**, held by tests.

- **Rule today.** Search runs every word its data can answer and warns about unsupported words while running the rest.
- **Original reason.** Refusing the entire search would discard terms that can still find local stock.
- **Drift.** Exception the record does not mention: when every word is ignored the search is refused (test/search-names.test.ts:493 "refuse the search when every word is ignored").
- **Evidence.**
  - [test/search-word-list.test.ts:23](../../test/search-word-list.test.ts) "marks every word and value either built or as having no data"
  - [test/search-reader.test.ts:400](../../test/search-reader.test.ts) "ignores words we have no data for, with the reason"
  - [test/search-reader.test.ts:442](../../test/search-reader.test.ts) "says which words it doesn't know"
  - [test/search-names.test.ts:465](../../test/search-names.test.ts) "come back as warnings naming each word and its reason, and the rest of the search runs"
  - [test/search-warnings.test.ts:48](../../test/search-warnings.test.ts) "marks each warning in a generated search up to 1,000 characters, and keeps both cards where its brackets pair"
  - [src/db/search/command.ts:144](../../src/db/search/command.ts) nightly --every-word runs each built word on the real catalogue (.github/workflows/nightly.yml:98)

### 0058

[Run card searches against the local database](../../docs/adr/0058-search-never-calls-scryfall.md). **Enforced**, held by architecture, tests.

- **Rule today.** Card searches run against the local database and the local daemon and never call Scryfall.
- **Original reason.** A card search needs shop stock that Scryfall does not have, and running it locally keeps search available during a Scryfall outage.
- **Gaps and exceptions.** Nothing bans a search module from importing createHttpClient (src/lib/http-client/index.ts). Today no search file does (rg found none), and the test tripwire would catch a call on any tested path.
- **Drift.** Index row links engine.ts and the daemon parity tests. Neither shows the no-Scryfall rule; the guard is the lint config and test/refuse-scryfall.ts.
- **Follow-up.** Add a lint ban on @/lib/http-client imports under src/db/search/ and src/lib/search/, or link the index row to test/refuse-scryfall.ts.
- **Evidence.**
  - [src/app/api/search/route.ts:1](../../src/app/api/search/route.ts) route imports only the db client, answerSearch and the log wrapper
  - [src/db/search/engine.ts:1](../../src/db/search/engine.ts) engine imports only database, search and daemon modules; no HTTP client
  - [oxlint.config.ts:300](../../oxlint.config.ts) no-restricted-imports bans node network modules outside the named transports
  - [oxlint.config.ts:317](../../oxlint.config.ts) restricted-globals bans fetch outside src/lib/http-client/index.ts
  - [vitest.config.ts:58](../../vitest.config.ts) every test worker loads test/refuse-scryfall.ts first
  - [test/refuse-scryfall.ts:13](../../test/refuse-scryfall.ts) fetch and the Scryfall transport refuse any Scryfall URL, so a search test that called Scryfall would fail

### 0060

[Show cards with local stock by default](../../docs/adr/0060-in-stock-only-by-default.md). **Enforced**, held by tests.

- **Rule today.** Search shows only cards in stock at a listed shop unless the player adds include:unstocked.
- **Original reason.** A catalogue match alone can send a player to a shop that has no copy.
- **Evidence.**
  - [test/search-stock.test.ts:76](../../test/search-stock.test.ts) "shows only cards with at least one copy at a listed shop (decision 60)"
  - [test/search-stock.test.ts:86](../../test/search-stock.test.ts) "counts the matching cards it left out"
  - [test/search-stock.test.ts:95](../../test/search-stock.test.ts) "shows the cards no shop has, each marked as not in stock"
  - [test/display-options.test.ts:27](../../test/display-options.test.ts) "is off without it" (include:unstocked)

### 0064

[Maintain local definitions for Scryfall nicknames](../../docs/adr/0064-nicknames-defined-by-us.md). **Enforced**, held by tests.

- **Rule today.** Land-cycle nicknames come from local name lists and other nicknames from card fields, and both run against local stock.
- **Original reason.** Scryfall publishes nicknames without a complete membership list or rule, so local definitions are needed to run them against local stock.
- **Gaps and exceptions.** The lists and derived rules are tested. The record's ongoing step, checking counts against Scryfall, is manual: no job compares counts with Scryfall, and only five list sizes are pinned as of Nov 2, 2026.
- **Drift.** Index row links only search-printing-nicknames.test.ts; the land-list tests are in search-land-lists.test.ts and land-list-file.test.ts.
- **Follow-up.** Add test/search-land-lists.test.ts to the index row.
- **Evidence.**
  - [test/land-list-file.test.ts:10](../../test/land-list-file.test.ts) "is a valid land list file, and the search's lists"
  - [test/land-list-file.test.ts:15](../../test/land-list-file.test.ts) "holds the five first lists, each of 10 cards as on Scryfall (Nov 2, 2026)"
  - [test/search-land-lists.test.ts:39](../../test/search-land-lists.test.ts) "each find the cards on their list"
  - [test/search-printing-nicknames.test.ts:53](../../test/search-printing-nicknames.test.ts) "finds the printings with a Final Fantasy promo type"
  - [src/db/search/command.ts:165](../../src/db/search/command.ts) nightly --every-word fails when a listed land name matches no card (.github/workflows/nightly.yml:98)

### 0065

[Require one shop copy to satisfy copy filters](../../docs/adr/0065-one-copy-must-fit.md). **Enforced**, held by tests.

- **Rule today.** Finish, language, shop price and the finish-dependent market price must all match the same shop copy, while usdfoil tests the printing.
- **Original reason.** A shop with a cheap nonfoil and an expensive foil cannot satisfy a search for a cheap foil.
- **Evidence.**
  - [test/search-copies.test.ts:137](../../test/search-copies.test.ts) "never split one search across two copies"
  - [test/search-prices.test.ts:165](../../test/search-prices.test.ts) "never splits a search across two copies: is:foil usd<5 needs a foil under $5"
  - [test/search-prices.test.ts:119](../../test/search-prices.test.ts) "tests the printing, so every copy of it fits, whatever its finish" (usdfoil)
  - [test/search-languages.test.ts:77](../../test/search-languages.test.ts) "tests the copy's language, by code, printed code or name"

### 0068

[Give local stock its own search words](../../docs/adr/0068-shop-and-shopprice-words.md). **Enforced**, held by tests.

- **Rule today.** usd keeps its market-price meaning, and shop: and shopprice filter a shop's own copies, needing a fitting copy even when negated.
- **Original reason.** Pasted Scryfall searches use usd for TCGplayer market price, so local stock needs its own words.
- **Evidence.**
  - [test/search-prices.test.ts:142](../../test/search-prices.test.ts) "uses the printing's market price in the copy's finish" (usd)
  - [test/search-prices.test.ts:180](../../test/search-prices.test.ts) "compares the copy's shop price; a copy with no shop price never meets it"
  - [test/search-prices.test.ts:230](../../test/search-prices.test.ts) "never meets shopprice, with a minus sign or without"
  - [test/search-shops.test.ts:74](../../test/search-shops.test.ts) "finds a card only through copies at the shop it names"
  - [test/search-shops.test.ts:98](../../test/search-shops.test.ts) "is never met by a card with no fitting copy, with a minus sign or without"

### 0069

[Show a matching printing the player can buy](../../docs/adr/0069-representative-printing.md). **Enforced**, held by tests.

- **Rule today.** The shown printing matches the search, is one a counted shop has when possible, follows prefer: within those, and otherwise favours a released printing over a preview.
- **Original reason.** The image beside a card should represent a printing that matches the search and, when possible, a fitting copy a counted shop has.
- **Evidence.**
  - [test/search-representative.test.ts:65](../../test/search-representative.test.ts) "is one of the card's printings that match the search"
  - [test/search-representative.test.ts:95](../../test/search-representative.test.ts) "is an unreleased preview only when no released printing matches"
  - [test/search-representative.test.ts:147](../../test/search-representative.test.ts) "is a printing a shop has, though a newer one matches"
  - [test/search-representative.test.ts:197](../../test/search-representative.test.ts) "with prefer:, is still a printing a shop has (#136)"

### 0071

[Bound work for each search](../../docs/adr/0071-search-length-and-time-limits.md). **Enforced**, held by tests.

- **Rule today.** A search over 1,000 characters is refused, and one that runs past its time limit (5 s) asks the player to narrow it.
- **Original reason.** Search follows Scryfall's length limit, and the time limit protects a database shared by other players and the imports.
- **Gaps and exceptions.** The time-limit test uses a 0 ms limit. No test pins the 5 s value that decisions 167 and 168 rely on.
- **Evidence.**
  - [src/lib/search/reader.ts:92](../../src/lib/search/reader.ts) MAX_SEARCH_CHARACTERS = 1000
  - [src/db/search/engine.ts:103](../../src/db/search/engine.ts) TIME_LIMIT_MS = 5_000
  - [test/search-names.test.ts:508](../../test/search-names.test.ts) "refuse text over 1,000 characters (decision 71)"
  - [test/search-endpoint.test.ts:330](../../test/search-endpoint.test.ts) "answers a text over 1,000 characters with the engine's refusal"
  - [test/search-endpoint.test.ts:221](../../test/search-endpoint.test.ts) "asks the player to narrow a search that runs out of time, never showing no cards"

### 0073

[Keep query state in the search text and location outside it](../../docs/adr/0073-search-text-holds-the-search.md). **Enforced**, held by tests.

- **Rule today.** Display options live in the search text, the search area travels as separate place and miles parameters, and with an area set only listed shops inside it count.
- **Original reason.** Sharing a query should keep its options but neither reveal the player's location nor impose it on the recipient.
- **Gaps and exceptions.** The backend half is tested. The half where the search bar, advanced search and display controls write the same text lives in the web repo and was not checked here.
- **Evidence.**
  - [test/display-options.test.ts:144](../../test/display-options.test.ts) "is name order without it" (options read from the text)
  - [test/search-stock.test.ts:165](../../test/search-stock.test.ts) "leaves out and counts a card stocked only outside it"
  - [test/search-stock.test.ts:209](../../test/search-stock.test.ts) "is never written into the search text"
  - [test/search-endpoint.test.ts:106](../../test/search-endpoint.test.ts) "adds each shop's distance for a search area, nearest first"
  - [test/search-endpoint.test.ts:235](../../test/search-endpoint.test.ts) "writes one log line per request, with no typed text and no place"

### 0120

[Index the flavour name on the stored card](../../docs/adr/0120-flavour-name-read-through-an-index.md). **Enforced**, held by architecture, tests.

- **Rule today.** Flavour names are searched through a partial expression index on the stored Scryfall data, built only where a flavour name is present.
- **Original reason.** A partial expression index makes the few flavour names searchable without scanning every stored card, rewriting the printing table or keeping a second copy.
- **Gaps and exceptions.** Results and the index definition are tested. No test checks that Postgres actually uses the index (no EXPLAIN check).
- **Evidence.**
  - [src/db/schema.ts:586](../../src/db/schema.ts) card_printing_folded_flavor_name_idx, gin on flavorNameOf(table).folded where present
  - [src/db/schema.ts:283](../../src/db/schema.ts) flavorNameOf is the one helper both the index and the queries use
  - [src/db/search/names.ts:99](../../src/db/search/names.ts) search builds its condition from flavorNameOf(cardPrinting)
  - [test/schema.test.ts:205](../../test/schema.test.ts) "matches src/db/schema.ts and src/db/card-names.ts on every column type, default, enum, index, constraint, generated expression and view"
  - [test/search-names.test.ts:168](../../test/search-names.test.ts) "matches plain words, quoted phrases and ! against a printing's flavour name, never regex"

### 0123

[Index exact names using search's normalization rules](../../docs/adr/0123-exact-name-drops-what-a-name-word-drops.md). **Enforced**, held by architecture, tests.

- **Rule today.** Exact names (!) are normalized like name words and read through an expression index, while quoted phrases keep marks and accents.
- **Original reason.** Scryfall matches several spellings of one exact name while quoted phrases keep distinctions, and an expression index serves even one-letter lookups without rewriting every printing.
- **Doubt.** The consequence (rebuild the index after a normalization change) is covered because a changed expression needs a migration to pass test/schema.test.ts:205. A change inside an extension function the expression calls would not be caught; I did not trace which functions nameAsMatched calls in Postgres.
- **Evidence.**
  - [src/db/schema.ts:309](../../src/db/schema.ts) exactNamesOf builds the normalized names
  - [src/db/schema.ts:583](../../src/db/schema.ts) card_printing_exact_names_idx uses exactNamesOf(table)
  - [src/db/search/exact-name-check.ts:29](../../src/db/search/exact-name-check.ts) the query uses the same exactNamesOf expression
  - [test/search-names.test.ts:83](../../test/search-names.test.ts) "matches ! with the exact name, or one face's name, ignoring capitals, spaces and accents"
  - [test/search-names.test.ts:74](../../test/search-names.test.ts) "matches a quoted phrase as one piece, keeping marks and accents as written"
  - [test/schema.test.ts:205](../../test/schema.test.ts) schema and migrations must agree on every index expression
  - [src/db/search/command.ts:171](../../src/db/search/command.ts) nightly checkExactNames fails on a missed exact name

### 0167

[Give each broad search a speed target](../../docs/adr/0167-broad-search-speed.md). **Enforced**, held by tests.

- **Rule today.** Each broad search should return its first page in under 50 ms on the daemon and under 750 ms on Postgres at the 95th percentile on the two-CPU rehearsal box.
- **Original reason.** A player who searches for all spells should get a first page promptly even when the daemon cannot answer, and an overall percentile can hide one slow search.
- **Gaps and exceptions.** Held during a box rehearsal only. The probe fails when any one search misses its target, and a test proves the probe fails. No CI or scheduled job runs the probe, so nothing times the searches between rehearsals or on a live server.
- **Doubt.** An earlier draft of this table called the rule active without enforcement. The record sets its targets for the rehearsal server, and the rehearsal has an executable check, so it is counted as enforced with that gap.
- **Follow-up.** Name in docs/agents/server.md which changes require the broad-search probe before merge.
- **Evidence.**
  - [deploy/check/broad-search.mjs:7](../../deploy/check/broad-search.mjs) TARGET_MS = { daemon: 50, postgres: 750 }
  - [deploy/check/broad-search.mjs:94](../../deploy/check/broad-search.mjs) the probe fails when any search is over target
  - [test/broad-search.test.ts:67](../../test/broad-search.test.ts) "reports one slow search even when the other searches hide it in the overall p95"
  - [docs/agents/server.md:118](../../docs/agents/server.md) manual rehearsal steps; no CI or nightly job runs the probe

### 0168

[Keep a second search daemon ready](../../docs/adr/0168-search-standby.md). **Enforced**, held by architecture, tests.

- **Rule today.** With LCB_SEARCH_STANDBY_SOCKET set, a second daemon answers from the same published snapshot, each request uses one reader on the published generation, and waiting players share one read within their own deadlines.
- **Original reason.** A player should get the same search page when the first daemon stops, without Postgres taking the whole load.
- **Gaps and exceptions.** The reader and publication tests skip without the daemon binary and real Postgres. In CI the binary is built only when listed paths change, in a continue-on-error step, and LCB_SEARCH_DAEMON_TESTS is not set to required, so a failed build silently skips them (.github/workflows/ci.yml:286-305). The load results are a manual rehearsal (docs/agents/server.md:71).
- **Doubt.** The gated standby tests point both sockets at one daemon with an offline primary (test/search-daemon.test.ts:610-612). Two independent daemon processes are only exercised in the rehearsal.
- **Evidence.**
  - [src/db/search/daemon-client.ts:20](../../src/db/search/daemon-client.ts) HEAD_START_MS 50, PUBLICATION_WAIT_MS 1250, PUBLICATION_RECHECK_MS 40, CHECK_READER_AFTER_MS 100, READER_CHECK_MS 50 match the record
  - [src/db/search/search-endpoint.ts:25](../../src/db/search/search-endpoint.ts) MAX_WAITING = 480; waitForSearch returns busy without a standby (line 134)
  - [test/search-daemon.test.ts:608](../../test/search-daemon.test.ts) "with a standby" block, e.g. line 743 "never uses a warm standby after the publication changes" (skips without lcb-search and real Postgres)
  - [test/search-publication.test.ts:157](../../test/search-publication.test.ts) "keeps a standby on the installed file for stock and full builds, and repairs it on idle" (skips without lcb-search and real Postgres)
  - [test/search-endpoint.test.ts:436](../../test/search-endpoint.test.ts) "lets each player wait up to their own limit for one shared read" (runs on every run)
  - [test/health.test.ts:136](../../test/health.test.ts) "reports the broken primary even when the standby can serve the latest searches"

## Refresh search and suggest names

| Record | Class | Held by | Gap |
| --- | --- | --- | --- |
| [0159](#0159) Local Rust search daemon beside Postgres | Enforced | architecture, tests | Yes |
| [0165](#0165) Record pending search changes with the import | Enforced | types, architecture, tests | No |
| [0160](#0160) Compact autocomplete index and weighted scorer | Enforced | tests | Yes |
| [0138](#0138) Use trigram indexes for autocomplete candidates | Superseded | nothing | No |
| [0154](#0154) Rank autocomplete by match quality before popularity | Superseded | tests | No |

### 0159

[Local Rust search daemon beside Postgres](../../docs/adr/0159-rust-search-daemon.md). **Enforced**, held by architecture, tests.

- **Rule today.** Search and suggestions may run in the local Rust daemon, and every daemon search and suggestion first reads the publication row and asks only for the acknowledged generation, else falls back to Postgres or returns 503 with fallback off.
- **Original reason.** An importer can stop right after commit or run without a socket, so only a per-request check against Postgres can keep the daemon from serving data the import has changed.
- **Gaps and exceptions.** Architecture holds on every run: no other path reaches the daemon. The tests that prove the generation check and parity skip without lcb-search and real Postgres (test/search-daemon-fixture.ts:59). In CI a failed or skipped Rust build leaves them skipped with only a warning (.github/workflows/ci.yml:286-305).
- **Doubt.** I did not read the Rust side that rejects a stale generation (daemon-client.ts:204 expects the reply 'stale generation').
- **Run in this audit.** Lead check on the copy: with the daemon stopped, search answered from Postgres and health said `searches: postgres`.
- **Follow-up.** Set LCB_SEARCH_DAEMON_TESTS=required in the CI Test step whenever the Rust step ran, once the Rust step stops being warn-only.
- **Evidence.**
  - [src/db/search/daemon-client.ts:222](../../src/db/search/daemon-client.ts) throughDaemon is the one entry for search and suggest; it reads publishedGeneration before any reader (line 238)
  - [src/db/search/daemon-client.ts:51](../../src/db/search/daemon-client.ts) publishedGeneration returns nothing unless revision equals published_revision
  - [test/search-daemon.test.ts:821](../../test/search-daemon.test.ts) "rejects %s search data even with warm tables and after reconnecting" (skips without lcb-search and real Postgres)
  - [test/search-daemon.test.ts:816](../../test/search-daemon.test.ts) "cannot authorize the daemon when the publication row cannot be read" (skips likewise)
  - [test/search-daemon.test.ts:549](../../test/search-daemon.test.ts) "searches $text as Postgres does" (skips likewise)
  - [test/health.test.ts:298](../../test/health.test.ts) "reports a reachable daemon as stale while the publication read is blocked" (runs on every run)
  - [test/search-publication.test.ts:116](../../test/search-publication.test.ts) "holds a full build until allowed, then publishes stock automatically" (skips likewise)

### 0165

[Record pending search changes with the import](../../docs/adr/0165-record-pending-search-changes-with-the-import.md). **Enforced**, held by types, architecture, tests.

- **Rule today.** An import records its required search refresh (stock or full) in the same transaction as its data and run log, advancing search_publication.revision once per change.
- **Original reason.** An import can commit and then stop before the daemon learns of the change, so the pending work must commit or roll back with the data.
- **Run in this audit.** Lead check on the copy: each shop and stock import raised `search_publication.revision` and published a stock refresh. With the daemon stopped the import exited 1 after commit.
- **Evidence.**
  - [src/db/import-run.ts:55](../../src/db/import-run.ts) ImportSave requires refresh: SearchRefresh | null, so every source must state it
  - [src/db/import-run.ts:131](../../src/db/import-run.ts) saveWithRow records the change and logs the run inside the save transaction
  - [src/db/import-run.ts:214](../../src/db/import-run.ts) recordSearchChange holds the row lock through commit
  - [test/import-run.test.ts:319](../../test/import-run.test.ts) "rolls back the revision and the data when commit fails after saving"
  - [test/import-run.test.ts:278](../../test/import-run.test.ts) "keeps a pending full build when two other sources commit stock" (real Postgres only)
  - [test/import-scryfall.test.ts:383](../../test/import-scryfall.test.ts) "leaves an unchanged card file unread, but still refreshes sets, symbols and types, and logs the run as unchanged"
  - [test/import-stock.test.ts:182](../../test/import-stock.test.ts) "requests a stock refresh for a withdrawal with zero lines written, once"
  - [test/import-tags.test.ts:1234](../../test/import-tags.test.ts) "skips each file on its own when it is no newer than the newest of its kind loaded; --force loads both" asserts the tag import’s revision after a first load, a newer file and a forced unchanged load (lead check; a reviewer had reported no such assertion)

### 0160

[Compact autocomplete index and weighted scorer](../../docs/adr/0160-compact-autocomplete-index-and-weighted-scorer.md). **Enforced**, held by tests.

- **Rule today.** Name suggestions read compact name, word and typo-key tables and are ranked by one weighted scorer kept identical in TypeScript and Rust.
- **Original reason.** Trigram candidates missed hard typos and slow prefixes, and one SQL-stated candidate list lets Postgres and the daemon give the same answer.
- **Gaps and exceptions.** The two scorers (src/lib/search/suggest-rank.ts and searchd/src/suggest/rank.rs) stay in step only through the daemon parity test, which skips without the binary and real Postgres. searchd/src/suggest/rank.rs has no #[test] of its own.
- **Drift.** The deploy note names LCBNAT04; the current format is LCBNAT05 (searchd/src/format.rs:14). The note is correct for that change but reads as current.
- **Follow-up.** Mark the LCBNAT03 to LCBNAT04 deploy order in decision 160 as a one-time step.
- **Evidence.**
  - [src/db/search/suggest-candidates.ts](../../src/db/search/suggest-candidates.ts) reads the compact tables; no trigram threshold (rg found no trgm in it)
  - [test/suggest-rank.test.ts:120](../../test/suggest-rank.test.ts) "lists names holding the typed words in order before more popular ones out of order"
  - [test/suggest-rank.test.ts:137](../../test/suggest-rank.test.ts) "finds a name typed with two letters swapped, and is sure of it"
  - [test/suggest-eval.test.ts:38](../../test/suggest-eval.test.ts) "keeps every accuracy floor on the golden list's test cards"
  - [test/search-daemon.test.ts:606](../../test/search-daemon.test.ts) "suggests for %j as Postgres does" (skips without lcb-search and real Postgres)

### 0138

[Use trigram indexes for autocomplete candidates](../../docs/adr/0138-autocomplete-finds-names-through-gin-trigram-indexes.md). **Superseded**, held by nothing.

- **Rule today.** Replaced: autocomplete candidates now come from the compact index tables of decision 160.
- **Original reason.** Autocomplete had to find near matches within its budget while keeping the product's ranking, and trigram indexes narrowed candidates before ranking.
- **Doubt.** The autocomplete part is fully replaced. The original consequence (a transaction-local trigram threshold that other similarity queries must not inherit) still applies to search's did-you-mean, and test/search-names.test.ts:212 "leaves the caller's timeout and similarity threshold in place after a suggestion" checks it.
- **Evidence.**
  - [docs/adr/0160-compact-autocomplete-index-and-weighted-scorer.md:3](../../docs/adr/0160-compact-autocomplete-index-and-weighted-scorer.md) replaces the trigram candidates
  - git a8855fea feat(suggest): replace pg_trgm autocomplete with H8 engine in Postgres and searchd (#907)
  - [src/db/search/suggest-candidates.ts](../../src/db/search/suggest-candidates.ts) no trigram threshold or trgm operator
  - [src/db/search/names.ts:197](../../src/db/search/names.ts) search's did-you-mean still uses <% on card_printing_folded_name_idx (src/db/schema.ts:582) and sets pg_trgm.word_similarity_threshold per read (line 206)

### 0154

[Rank autocomplete by match quality before popularity](../../docs/adr/0154-autocomplete-match-quality.md). **Superseded**, held by tests.

- **Rule today.** Replaced by decision 160's weighted scorer, which still ranks match quality before popularity and marks clear typos confident.
- **Original reason.** The first suggestion should be the name the player most likely meant, and a clear typo winner should be confident.
- **Doubt.** The mechanism is replaced, but both principles of 154 still hold and are tested under 160.
- **Evidence.**
  - [docs/adr/0160-compact-autocomplete-index-and-weighted-scorer.md:3](../../docs/adr/0160-compact-autocomplete-index-and-weighted-scorer.md) replaces the ranking rules of 154
  - [src/lib/search/suggest-rank.ts](../../src/lib/search/suggest-rank.ts) current scorer
  - [test/suggest-rank.test.ts:120](../../test/suggest-rank.test.ts) "lists names holding the typed words in order before more popular ones out of order"
  - [test/suggest-rank.test.ts:137](../../test/suggest-rank.test.ts) "finds a name typed with two letters swapped, and is sure of it"

## Check a deck

| Record | Class | Held by | Gap |
| --- | --- | --- | --- |
| [0124](#0124) Keep Moxfield requests in a dedicated transport | Enforced | architecture, tests | Yes |
| [0125](#0125) Coordinate Moxfield requests across restarts | Enforced | architecture, tests | Yes |
| [0126](#0126) Read unlisted decks only on a deliberate request | Enforced | architecture, tests | Yes |
| [0127](#0127) Match deck entries against the existing catalogue | Enforced | tests | No |
| [0166](#0166) Reserve deck checks for players on other connections | Enforced | tests | Yes |

### 0124

[Keep Moxfield requests in a dedicated transport](../../docs/adr/0124-moxfield-node-https-boundary.md). **Enforced**, held by architecture, tests.

- **Rule today.** Only the Moxfield transport reads MOXFIELD_USER_AGENT, it sends only to api2.moxfield.com, and it refuses to send without a valid value.
- **Original reason.** Moxfield's private User-Agent must not reach another provider, which a mode on a shared client could allow.
- **Gaps and exceptions.** Confinement rests on lint and file layout. No test asserts which User-Agent the Moxfield stand-in receives.
- **Drift.** Index row links test/moxfield-read-deck.test.ts as 'Transport tests'. That file tests readMoxfieldDeck parsing, not the transport or the User-Agent.
- **Follow-up.** Relink the index row to src/lib/http-client/moxfield.ts and test/deck-endpoint.test.ts:691.
- **Evidence.**
  - [src/lib/http-client/moxfield.ts:13](../../src/lib/http-client/moxfield.ts) host fixed to api2.moxfield.com; line 116 sets the private User-Agent
  - [src/lib/http-client/moxfield.ts:67](../../src/lib/http-client/moxfield.ts) readUserAgent is the only reader of MOXFIELD_USER_AGENT in src (rg)
  - [src/lib/http-client/index.ts:20](../../src/lib/http-client/index.ts) the shared client sends the public userAgent only
  - [oxlint.config.ts:58](../../oxlint.config.ts) imports of moxfield modules are banned outside the listed transports (line 86)
  - [test/deck-endpoint.test.ts:691](../../test/deck-endpoint.test.ts) "with MOXFIELD_USER_AGENT unset, answers 503 and sends Moxfield nothing"

### 0125

[Coordinate Moxfield requests across restarts](../../docs/adr/0125-moxfield-postgres-pace-and-monotonic-gate.md). **Enforced**, held by architecture, tests.

- **Rule today.** Moxfield calls take a slot from the moxfield_pace row in Postgres, which stores the shared spacing and pause, while a monotonic in-process gate spaces calls within one process.
- **Original reason.** All players share one call a second and a pause must survive a deploy, without a second service or holding a connection during the network request.
- **Gaps and exceptions.** The stored pause is tested. No test runs two processes or two gates to show calls stay a second apart across them, or that a pause survives a restart.
- **Drift.** Index row links test/moxfield-read-deck.test.ts as 'Pacing tests'. That file has no pacing tests; the pause test is in pools.test.ts and deck-endpoint.test.ts.
- **Follow-up.** Add a test that resets the in-process gate between two link checks and expects the second to wait on the Postgres row.
- **Evidence.**
  - [src/lib/moxfield/pace.ts:24](../../src/lib/moxfield/pace.ts) claimMoxfieldSlot reads and leases the row with clock_timestamp()
  - [src/lib/moxfield/gate.ts:11](../../src/lib/moxfield/gate.ts) GAP_MS = 1_100 with performance.now() spacing
  - [oxlint.config.ts:145](../../oxlint.config.ts) moxfield_pace may be touched only in src/lib/moxfield/pace.ts
  - [test/pools.test.ts:409](../../test/pools.test.ts) "records a Moxfield pause while both deck reads are blocked" (real Postgres only)
  - [test/deck-endpoint.test.ts:707](../../test/deck-endpoint.test.ts) "after Moxfield's trouble, answers a link 503 with Retry-After in seconds, asking Moxfield nothing"

### 0126

[Read unlisted decks only on a deliberate request](../../docs/adr/0126-moxfield-unlisted-and-post-only.md). **Enforced**, held by architecture, tests.

- **Rule today.** A public or unlisted Moxfield deck is read only on a POST, is never stored or cached, and its ID and address never reach the logs.
- **Original reason.** Only an explicit submission may spend the shared provider request, since a GET can be prefetched or crawled.
- **Gaps and exceptions.** No test sends a GET to /api/deck, and no test asserts a deck check writes no rows (watchDatabaseWrites only decides when to reload fixtures).
- **Evidence.**
  - [src/app/api/deck/route.ts:5](../../src/app/api/deck/route.ts) the route exports POST only
  - [src/lib/deck/deck-endpoint.ts:19](../../src/lib/deck/deck-endpoint.ts) deck answers carry Cache-Control: no-store
  - [src/lib/deck/check.ts:1](../../src/lib/deck/check.ts) deck code reads the catalogue and stock; rg found no insert or update under src/lib/deck
  - [test/deck-endpoint.test.ts:859](../../test/deck-endpoint.test.ts) "writes one line per request, holding no deck text, no link, no place and no query string"
  - [test/moxfield-read-deck.test.ts:173](../../test/moxfield-read-deck.test.ts) "a private deck, and a visibility it doesn't know"

### 0127

[Match deck entries against the existing catalogue](../../docs/adr/0127-deck-matching-existing-tables.md). **Enforced**, held by tests.

- **Rule today.** Deck entries resolve by Scryfall printing ID, the digital-to-paper mapping, then set, collector number and name, using only the existing catalogue.
- **Original reason.** Those tables resolved nearly every sampled entry, and a separate nightly feed of Scryfall ID migrations was too much machinery for the few it would add.
- **Drift.** Index row links test/deck-check.test.ts; the resolution rules are tested in test/written-cards.test.ts.
- **Follow-up.** Add test/written-cards.test.ts to the index row.
- **Evidence.**
  - [src/lib/deck/check.ts:6](../../src/lib/deck/check.ts) checkDeck resolves through src/db/written-cards.ts
  - [test/written-cards.test.ts:149](../../test/written-cards.test.ts) "finds its shown printing, which it names"
  - [test/written-cards.test.ts:173](../../test/written-cards.test.ts) "finds a digital-only printing's card by its paper printings"
  - [test/written-cards.test.ts:185](../../test/written-cards.test.ts) "find the shown printing with them and the entry's name when its ID isn't ours"
  - [test/written-cards.test.ts:236](../../test/written-cards.test.ts) "an entry's name" block

### 0166

[Reserve deck checks for players on other connections](../../docs/adr/0166-limit-concurrent-deck-checks-per-client.md). **Enforced**, held by tests.

- **Rule today.** With LCB_DECK_CLIENT_SOURCE=cloudflare-tunnel, each CF-Connecting-IP address gets two deck checks at once inside the global four; with it empty, client headers are ignored.
- **Original reason.** A burst from one address should not take every deck place from players on other connections.
- **Gaps and exceptions.** The app behaviour is tested. The precondition for turning it on (the tunnel is the only way in, Cloudflare sets the header) is an operator check in prose only; the record says the app cannot verify it. The pilot tunnel is planned.
- **Evidence.**
  - [src/lib/deck/deck-endpoint.ts:24](../../src/lib/deck/deck-endpoint.ts) SLOTS_PER_CLIENT = 2
  - [src/lib/deck/deck-endpoint.ts:86](../../src/lib/deck/deck-endpoint.ts) deckClient reads only CF-Connecting-IP and refuses an unknown setting or bad header with unavailable
  - [test/deck-endpoint.test.ts:966](../../test/deck-endpoint.test.ts) "refuses a third check from one %s client before reading its body, while another can check"
  - [test/deck-endpoint.test.ts:943](../../test/deck-endpoint.test.ts) "ignores client and proxy headers with source %j"
  - [test/deck-endpoint.test.ts:819](../../test/deck-endpoint.test.ts) "requires a single plain CF-Connecting-IP in tunnel mode and keeps values out of logs"

## Run an import

| Record | Class | Held by | Gap |
| --- | --- | --- | --- |
| [0085](#0085) Serialize imports by data source | Enforced | architecture, tests | No |
| [0151](#0151) Use separate PostgreSQL clients for queries and imports | Enforced | architecture, tests | No |
| [0035](#0035) Stream bulk files into PostgreSQL staging tables | Enforced | architecture | Yes |
| [0036](#0036) Identify the importer to its data providers | Enforced | tests | Yes |
| [0139](#0139) Share one Scryfall request allowance per machine | Enforced | architecture, tests | Yes |
| [0039](#0039) Preserve a stored row when one input record is bad | Enforced | tests | No |

### 0085

[Serialize imports by data source](../../docs/adr/0085-import-runs-wait-for-the-same-source.md). **Enforced**, held by architecture, tests.

- **Rule today.** Each import run takes a Postgres advisory lock for its source before it finds the file, checks freshness and saves, so a second run of that source waits and then checks freshness itself.
- **Original reason.** A scheduled and a manual run could both pass a freshness check before either saves and let the older snapshot overwrite the newer, so a lock per source covers lookup, staging and commit on one connection.
- **Doubt.** The overlap test runs only on real Postgres (it.runIf(hasRealPostgres)), so a PGlite run skips it.
- **Evidence.**
  - [src/db/import-run.ts:139](../../src/db/import-run.ts) pg_advisory_lock on the source's key comes before find() and the freshness check at :147 (read)
  - [oxlint.config.ts:117](../../oxlint.config.ts) lint allows import_run only in src/db/import-run.ts, so runs go through runImport (read)
  - [test/import-run.test.ts:171](../../test/import-run.test.ts) "waits for an overlapping run of the same source with the $first file first (force=$force), then logs $status" (three cases: the waiting run is logged unchanged behind a newer file, loads behind an older one, and loads when forced)
  - [test/import-connection.test.ts:252](../../test/import-connection.test.ts) "logs a duplicate-key COPY failure and releases a waiting run of that source" (asserts one ungranted advisory lock while the second run waits)

### 0151

[Use separate PostgreSQL clients for queries and imports](../../docs/adr/0151-separate-postgres-clients.md). **Enforced**, held by architecture, tests.

- **Rule today.** Imports run on one dedicated node-postgres session that holds the lock and commits the save, and fail rather than reconnect if that session is lost; the site uses postgres.js.
- **Original reason.** An import needs the same physical session to own its lock and commit the matching snapshot, and a postgres.js queued write once reconnected after the old session had lost its lock.
- **Doubt.** test/import-connection.test.ts:62 runs only with a real Postgres; CI provides one.
- **Evidence.**
  - [src/db/client.ts:79](../../src/db/client.ts) connectForImport opens one pg Client per run and rethrows the disconnect error (read)
  - [src/db/staging.ts:36](../../src/db/staging.ts) ImportDb.withSession: lock, staging and save share one session (read)
  - [oxlint.config.ts:109](../../oxlint.config.ts) lint bans postgres and @/db/client in src/imports/** except command.ts (read)
  - [test/import-connection.test.ts:82](../../test/import-connection.test.ts) "rejects queued work and rolls back a paused save even after a later run commits"

### 0035

[Stream bulk files into PostgreSQL staging tables](../../docs/adr/0035-stream-into-copy-capped-memory.md). **Enforced**, held by architecture.

- **Rule today.** Bulk imports stream file rows into temporary staging tables with COPY through src/db/staging.ts, then apply them in one transaction, under a 256 MB heap cap.
- **Original reason.** A complete card file can exceed Node's maximum string size and the site shares memory with its imports, so streaming into staging under a memory cap lets the site keep serving stock while a large file loads.
- **Gaps and exceptions.** Staging goes through one module, held by lint. The memory cap is only a package.json setting: no test asserts it. The nightly job runs import:scryfall at the cap (.github/workflows/nightly.yml:95); import:prices and import:tags never run at the cap in CI.
- **Doubt.** Classed enforced on the staging boundary. If the lead weighs the memory cap as the rule, this is closer to active-unenforced.
- **Drift.** Index row 35 links test/staging.test.ts as "Staging tests"; those tests check that staged text arrives unchanged, not streaming or the memory cap.
- **Evidence.**
  - [src/db/staging.ts:46](../../src/db/staging.ts) copyRows streams rows into COPY FROM STDIN (read)
  - [oxlint.config.ts:30](../../oxlint.config.ts) lint bans CREATE TEMP TABLE and COPY outside src/db/staging.ts (read)
  - [src/lib/gzip-lines.ts:8](../../src/lib/gzip-lines.ts) bulk files are read line by line (read)
  - [package.json:24](../../package.json) import:scryfall, prices and tags run with --max-old-space-size=256 (read)
  - [test/staging.test.ts:53](../../test/staging.test.ts) "stages text and JSON exactly as given through an import session" (fidelity only, not memory)

### 0036

[Identify the importer to its data providers](../../docs/adr/0036-user-agent.md). **Enforced**, held by tests.

- **Rule today.** Every request to Scryfall and MTGJSON carries Local Cardboard's name, package version and contact, and a change to code those providers can observe raises the version unless the PR states an exemption.
- **Original reason.** Scryfall needs to identify and contact the program making requests, and tying the version to changes providers can observe keeps the version signal useful.
- **Gaps and exceptions.** The header is tested. The version-bump check watches only src/lib/http-client/index.ts, src/lib/scryfall/, src/lib/mtgjson/ and three import commands (test/version-bump.ts:9). Changes to src/lib/http-client/scryfall-transport.ts or scryfall-pace.ts, which change what Scryfall sees, raise no flag.
- **Doubt.** The version-bump test is skipped on push events and reads the PR body for exemptions; I did not run it.
- **Follow-up.** Add src/lib/http-client/ (all of it) to TALKS_TO_SCRYFALL_OR_MTGJSON in test/version-bump.ts.
- **Evidence.**
  - [src/lib/http-client/index.ts:20](../../src/lib/http-client/index.ts) userAgent = LocalCardboard/<version> (+https://localcardboard.com; contact) (read)
  - [oxlint.config.ts:318](../../oxlint.config.ts) lint sends every fetch in src through createHttpClient (read)
  - [test/scryfall-client.test.ts:43](../../test/scryfall-client.test.ts) "names the app, its version and a contact in the User-Agent"
  - [test/scryfall-client.test.ts:396](../../test/scryfall-client.test.ts) "sends our User-Agent to MTGJSON and reads its checksum files as text"
  - [test/version-bump.test.ts:85](../../test/version-bump.test.ts) "raises package.json's version when it changes how we talk to Scryfall or MTGJSON (decision 36)"

### 0139

[Share one Scryfall request allowance per machine](../../docs/adr/0139-one-scryfall-request-a-second-from-the-machine.md). **Enforced**, held by architecture, tests.

- **Rule today.** All Scryfall requests from this machine's processes take turns at most one a second through a shared pace folder, and a 429 pauses every process; a second 429 stops the job.
- **Original reason.** Scryfall sees one public address for this machine's imports, tools and agent sessions, so individually well-behaved clients could together exhaust the allowance.
- **Gaps and exceptions.** In-repo code is held. Agent sessions using curl or other tools outside the repo are covered only by docs/agents/data-sources.md:18 ("use npm run scryfall:get ... never curl").
- **Evidence.**
  - [src/lib/http-client/index.ts:106](../../src/lib/http-client/index.ts) every Scryfall request, retries included, waits for a turn from scryfallPace (read)
  - [oxlint.config.ts:86](../../oxlint.config.ts) only the transports may import Node network modules; fetch elsewhere is banned (read)
  - [test/scryfall-pace.test.ts:88](../../test/scryfall-pace.test.ts) "keeps two processes, each with its own pace on the one folder, at least a second apart"
  - [test/scryfall-client.test.ts:509](../../test/scryfall-client.test.ts) "holds every process's requests to Scryfall through a 429's lockout"
  - [test/scryfall-client.test.ts:672](../../test/scryfall-client.test.ts) "are taken by every request to a Scryfall host, retries and downloads too, and by no other"

### 0039

[Preserve a stored row when one input record is bad](../../docs/adr/0039-shape-checks-and-odd-records.md). **Enforced**, held by tests.

- **Rule today.** An import skips and lists up to 10 odd records, leaving their stored rows as they were, and fails whole when there are more than 10 or a relied-on field or column is missing.
- **Original reason.** A single bad record should not undo every other change in a night's import, while errors that point to a changed file format should reject the snapshot.
- **Evidence.**
  - [src/lib/odd-records.ts:20](../../src/lib/odd-records.ts) the 11th odd record throws "the format may have changed; nothing was changed" (read)
  - [test/import-scryfall.test.ts:898](../../test/import-scryfall.test.ts) "skips and lists up to 10 odd records, and loads the rest"
  - [test/import-scryfall.test.ts:1028](../../test/import-scryfall.test.ts) "leaves a stored printing that fails the shape check as it was, not marked missing"
  - [test/import-scryfall.test.ts:1049](../../test/import-scryfall.test.ts) "fails, changing nothing, when there are more than 10 odd records, logging what it read"
  - [test/mtgjson-csv.test.ts:145](../../test/mtgjson-csv.test.ts) "fails when a column we rely on is missing"
  - [test/import-prices.test.ts:636](../../test/import-prices.test.ts) "leaves a withheld price as it was, re-dating every other, and counts it odd, not kept from before"

## Update the catalogue and tags

| Record | Class | Held by | Gap |
| --- | --- | --- | --- |
| [0004](#0004) Import Scryfall card data and link its card images | Enforced | types, tests | Yes |
| [0030](#0030) Store language on the stock line | Enforced | types, tests | No |
| [0031](#0031) Keep a paper catalogue with selected digital facts | Enforced | tests | No |
| [0033](#0033) Retain printings that disappear from Scryfall | Enforced | tests | Yes |
| [0034](#0034) Publish each card import as one forward-moving snapshot | Enforced | tests | Yes |
| [0047](#0047) Group a reversible printing by its faces' shared oracle ID | Enforced | types, tests | No |
| [0049](#0049) Retain content-warning printings for stock matching | Enforced | tests | No |
| [0052](#0052) Derive lookup columns inside PostgreSQL | Enforced | types, tests | No |
| [0092](#0092) Lay out printing rows for repeated searches | Enforced | tests | No |
| [0057](#0057) Use Scryfall's community tags | Enforced | tests | No |
| [0145](#0145) Identify a printing's set by ID and resolve searches by current set code | Enforced | types, tests | No |

### 0004

[Import Scryfall card data and link its card images](../../docs/adr/0004-scryfall-bulk-files-and-linked-images.md). **Enforced**, held by types, tests.

- **Rule today.** The catalogue loads Scryfall's bulk card file and passes Scryfall's own image links to players instead of storing pictures.
- **Original reason.** A per-card API sync would cost a request per changed printing, and a local image library would add a large download and a recurring sync job.
- **Gaps and exceptions.** The bulk-file and linked-image halves are checked. The third sentence, that the site serves its own copies of set and card symbols, is not built here: the backend stores icon_svg_uri and svg_uri (src/db/schema.ts:643, :665) but serves no symbol and the contract carries no symbol URL.
- **Doubt.** Whether the web app serves symbols itself was not checked; it lives in the other repository. src/tools/dev-assets.ts caches images on disk for the development asset server only (port 3011); I read that as a dev exception, not a local image library.
- **Drift.** Record says "The site will serve its own copies of set and card symbols"; nothing in this backend does, and after the Dec 8 strip (1f36ccae, 4760ef04) any 'site' work lives in the web repository. Index row says 'The UI lives separately', which is accurate but does not flag the symbol promise.
- **Follow-up.** Reword the symbol sentence to say the web app owns symbol copies, or mark it planned.
- **Evidence.**
  - [src/lib/scryfall/shapes.ts:48](../../src/lib/scryfall/shapes.ts) BulkFileType allows only default_cards, oracle_tags, art_tags (read)
  - [src/lib/scryfall/import.ts:42](../../src/lib/scryfall/import.ts) the run asks for the default_cards bulk listing (read)
  - [test/import-scryfall.test.ts:1217](../../test/import-scryfall.test.ts) "reads Scryfall's files and reports what it read, writing nothing" asserts the exact request list: bulk listing, sets, symbology, catalogs, file
  - [src/db/shown-printings.ts:53](../../src/db/shown-printings.ts) image URLs come straight from the stored image_uris (read)
  - [test/contract.test.ts:223](../../test/contract.test.ts) "gives the pictured printing's images in face order, even on a back name match"
  - [src/lib/contract.ts](../../src/lib/contract.ts) no set or card symbol field in any player reply (read, grep for icon/symbol found none)

### 0030

[Store language on the stock line](../../docs/adr/0030-default-cards-bulk-file.md). **Enforced**, held by types, tests.

- **Rule today.** The import loads Default Cards, and each stock line records the language of the copy as part of its key.
- **Original reason.** All Cards would add a row per language; Default Cards keeps the download smaller while a shop can still carry one printing in several languages.
- **Drift.** Index links 'Bulk file selection' to test/scryfall-client.test.ts, but no test there checks which bulk file is chosen; it only calls fetchBulkListing with default_cards. The selection is pinned by the BulkFileType type and test/import-scryfall.test.ts:1217.
- **Follow-up.** Point the index's 'Bulk file selection' link at test/import-scryfall.test.ts or src/lib/scryfall/shapes.ts:48.
- **Evidence.**
  - [src/lib/scryfall/shapes.ts:48](../../src/lib/scryfall/shapes.ts) BulkFileType has no all_cards value, so the client cannot ask for it (read)
  - [src/lib/scryfall/import.ts:42](../../src/lib/scryfall/import.ts) fetchBulkListing(client, "default_cards") (read)
  - [src/db/schema.ts:887](../../src/db/schema.ts) stock_line.lang NOT NULL (read)
  - [src/db/schema.ts:896](../../src/db/schema.ts) primary key includes lang (read)
  - [src/db/schema.ts:901](../../src/db/schema.ts) check stock_line_lang limits it to Scryfall's languages (read)
  - [test/stock.test.ts:673](../../test/stock.test.ts) "keep one line per printing, finish, condition and language"
  - [test/import-scryfall.test.ts:1217](../../test/import-scryfall.test.ts) "reads Scryfall's files and reports what it read, writing nothing" asserts the default_cards listing URL

### 0031

[Keep a paper catalogue with selected digital facts](../../docs/adr/0031-paper-printings-only.md). **Enforced**, held by tests.

- **Rule today.** Only paper printings enter the searchable catalogue; digital-only printings are read for keywords and print counts and then skipped.
- **Original reason.** Shops supply paper copies, but Scryfall search counts digital records when it reads keyword and print-count words, so keeping those facts preserves compatibility without offering digital copies.
- **Evidence.**
  - [src/lib/scryfall/printings.ts:62](../../src/lib/scryfall/printings.ts) skips printing.digital or no 'paper' in games (read)
  - [test/scryfall-printings.test.ts:69](../../test/scryfall-printings.test.ts) "skips digital-only printings and printings not available in paper, keeping their keywords and what the print counts read"
  - [test/scryfall-client.test.ts:68](../../test/scryfall-client.test.ts) "follows the set list's pages and leaves out digital-only sets"
  - [test/import-scryfall.test.ts:441](../../test/import-scryfall.test.ts) "keeps the keywords of every printing it reads, digital-only ones too, for kw:"
  - [test/replaced-set.test.ts:190](../../test/replaced-set.test.ts) "counts in prints, but not in paperprints or papersets, though a paper set took its code (LCB-240)"

### 0033

[Retain printings that disappear from Scryfall](../../docs/adr/0033-never-delete-missing-since.md). **Enforced**, held by tests.

- **Rule today.** The import keeps printings, sets and symbols Scryfall drops, marks them missing, and every search and screen hides a missing printing.
- **Original reason.** A stock line can still refer to a printing after Scryfall removes it, so old stock can be rematched without showing the printing to players.
- **Gaps and exceptions.** Hiding and marking are tested. 'Never delete' has no test of its own; it holds because no code deletes these rows (grep for DELETE on card_printing, card_set, card_symbol in src found none) and stock_line references card_printing (src/db/schema.ts:883).
- **Doubt.** I did not confirm the Rust daemon snapshot excludes missing printings by reading searchd; I rely on the search tests, which may run on Postgres or the daemon.
- **Run in this audit.** Lead check on the copy: after `missing_since` was set and the snapshot rebuilt, the daemon pictured another printing and the card route answered 409 with alternatives.
- **Evidence.**
  - [src/db/schema.ts:572](../../src/db/schema.ts) card_printing.missing_since; :647 card_set; :670 card_symbol (read)
  - [src/db/shown-printings.ts:6](../../src/db/shown-printings.ts) isShown requires missing_since IS NULL (read)
  - [test/import-scryfall.test.ts:427](../../test/import-scryfall.test.ts) "marks a dropped printing missing, and clears it when the printing comes back"
  - [test/shown-printings.test.ts:49](../../test/shown-printings.test.ts) "never show a missing printing (decision 33)"
  - [test/search-names.test.ts:424](../../test/search-names.test.ts) "never show a missing printing, even to a search naming it exactly (decision 33)"
  - [test/search-extras.test.ts:395](../../test/search-extras.test.ts) "never shows a missing printing (decision 33)"
  - [test/import-scryfall.test.ts:584](../../test/import-scryfall.test.ts) "stops a run that would mark 5 of 16 printings missing, changing nothing ..."

### 0034

[Publish each card import as one forward-moving snapshot](../../docs/adr/0034-daily-all-or-nothing-scryfall-import.md). **Enforced**, held by tests.

- **Rule today.** A card import applies all its changes in one transaction or none, and skips a file no newer than the newest one loaded successfully.
- **Original reason.** Loading an older listing could mark newly added printings missing, and shops need new printings as they appear.
- **Gaps and exceptions.** Live: the all-or-nothing, forward-only import (tested) and a daily run in nightly CI on a disposable database (nightly.yml:19, :94). Planned: the daily production schedule; no server exists (docs/agents/server.md:3).
- **Evidence.**
  - [src/db/import-run.ts:147](../../src/db/import-run.ts) skips when the file's updated_at <= newest succeeded load, unless --force (read)
  - [test/import-run.test.ts:130](../../test/import-run.test.ts) "skips a file as old as or older than the newest loaded, without reading it, and logs it as unchanged; --force loads it"
  - [test/import-scryfall.test.ts:1049](../../test/import-scryfall.test.ts) "fails, changing nothing, when there are more than 10 odd records, logging what it read"
  - [test/import-scryfall.test.ts:340](../../test/import-scryfall.test.ts) "changes nothing when the same data comes again"
  - [.github/workflows/nightly.yml:94](../../.github/workflows/nightly.yml) nightly imports Scryfall's card file into a throwaway service database

### 0047

[Group a reversible printing by its faces' shared oracle ID](../../docs/adr/0047-reversible-card-oracle-id.md). **Enforced**, held by types, tests.

- **Rule today.** A reversible printing without its own oracle ID takes its faces' oracle ID when both faces agree, and has none when they differ.
- **Original reason.** When both sides name the same card, a search for that card must find the shop's copy, while different cards on the two sides have no single identity.
- **Evidence.**
  - [src/db/schema.ts:350](../../src/db/schema.ts) oracle_id is a generated column: COALESCE(top-level, faces' ID when the two agree) (read)
  - [test/import-scryfall.test.ts:224](../../test/import-scryfall.test.ts) "leaves a reversible card's oracle ID empty when its sides are different cards"
  - [test/card-details.test.ts:218](../../test/card-details.test.ts) "uses the shared oracle ID of reversible sides or falls back to the printing ID"
  - [test/search-land-lists.test.ts:54](../../test/search-land-lists.test.ts) "find a card through every one of its printings, its reversible one too"
  - [test/shown-printings.test.ts:85](../../test/shown-printings.test.ts) "key a reversible card whose sides are different cards by its printing (decision 47)"

### 0049

[Retain content-warning printings for stock matching](../../docs/adr/0049-content-warning-printings.md). **Enforced**, held by tests.

- **Rule today.** The import keeps content-warning printings for stock matching, and every search and screen excludes them through one visibility rule.
- **Original reason.** A shop may supply a printing whose depiction Wizards removed, so its identity must remain to match stock while players never see it.
- **Doubt.** isShown is imported by about 15 readers (grep), not by every query that touches card_printing; a new reader could skip it. No lint rule requires it.
- **Evidence.**
  - [src/db/schema.ts:362](../../src/db/schema.ts) content_warning generated from the stored object (read)
  - [src/db/shown-printings.ts:6](../../src/db/shown-printings.ts) isShown = NOT content_warning AND missing_since IS NULL (read)
  - [test/shown-printings.test.ts:44](../../test/shown-printings.test.ts) "never show a printing with a content warning (decision 49)"
  - [test/search-names.test.ts:395](../../test/search-names.test.ts) "never show a printing with a content warning, and is:contentwarning matches nothing"

### 0052

[Derive lookup columns inside PostgreSQL](../../docs/adr/0052-generated-lookup-columns.md). **Enforced**, held by types, tests.

- **Rule today.** Lookup columns on catalogue rows are Postgres generated columns computed from the stored Scryfall object, never written by the importer.
- **Original reason.** When the importer computed them, a formula change reached only printings whose Scryfall object changed later; generated columns apply it to every row and keep schema and formula together.
- **Doubt.** Postgres refuses writes to a GENERATED ALWAYS column, so the importer cannot set one; a new plain column computed in TypeScript would still be possible and nothing flags it.
- **Drift.** Decision 159 refines this record (docs/adr/0159-rust-search-daemon.md:24); neither the record nor its index row says so.
- **Evidence.**
  - [src/db/schema.ts:350](../../src/db/schema.ts) example generated column; 82 generatedAlwaysAs uses in the file (read)
  - [test/import-scryfall.test.ts:267](../../test/import-scryfall.test.ts) "works out every lookup column from the stored object (decision 52)"
  - [test/schema.test.ts:164](../../test/schema.test.ts) "has the schema's NOT NULL and generated rules on every column"
  - [test/schema.test.ts:205](../../test/schema.test.ts) "matches src/db/schema.ts and src/db/card-names.ts on every column type, default, enum, index, constraint, generated expression and view"

### 0092

[Lay out printing rows for repeated searches](../../docs/adr/0092-printing-row-serves-search.md). **Enforced**, held by tests.

- **Rule today.** Printing rows keep frequently read lookup columns in the row (storage MAIN), store collector-number sort keys and index the joke-card test.
- **Original reason.** Searches kept decompressing lookup values and computing sort keys across the printing table, and larger rows were worth avoiding that per search.
- **Doubt.** Since decision 159, search and suggestions run in the Rust daemon when LCB_SEARCH_SOCKET is set (docs/adr/0159-rust-search-daemon.md:9); the row layout now mainly serves Postgres fallback, closed-word generation and snapshot builds. The rule still holds but its performance reason is weaker.
- **Drift.** Index row does not mention that decision 159 refines this record (0159:24).
- **Follow-up.** Add 'refined by 159' to the index rows for 52 and 92.
- **Evidence.**
  - [test/schema.test.ts:74](../../test/schema.test.ts) "keeps every lookup column of a printing in its row (storage MAIN)"
  - [src/db/schema.ts:469](../../src/db/schema.ts) numeric collector-number sort key column (read)
  - [src/db/schema.ts:602](../../src/db/schema.ts) card_printing_joke_idx (read)
  - [test/schema.test.ts:205](../../test/schema.test.ts) "matches src/db/schema.ts ... on every ... index ..." pins the index
  - [test/search-order.test.ts:106](../../test/search-order.test.ts) "sorts printings released the same day by set code, then collector number as a number, in the direction"

### 0057

[Use Scryfall's community tags](../../docs/adr/0057-oracle-and-art-tags.md). **Enforced**, held by tests.

- **Rule today.** The import loads Scryfall's function and art tag files by tag ID, a broader tag search includes child tags, a hidden tag is named by ID, and each tag file is an atomic snapshot guarded on both tags and taggings.
- **Original reason.** Approximating tags from card text missed cards and curating them locally would be ongoing work, while a stable ID lets one vandalised tag be disabled even if renamed.
- **Evidence.**
  - [test/search-tags.test.ts:100](../../test/search-tags.test.ts) "finds a tag by its label or alias, with its child tags"
  - [test/search-tags.test.ts:140](../../test/search-tags.test.ts) "finds its children's cards for a tag with no taggings of its own"
  - [test/hidden-tag-file.test.ts:39](../../test/hidden-tag-file.test.ts) "takes a tag's ID, not its slug, and each tag once"
  - [test/import-tags.test.ts:1051](../../test/import-tags.test.ts) "stops a run that would remove more than 5% of the stored tags, changing nothing; ..."
  - [test/import-tags.test.ts:1076](../../test/import-tags.test.ts) "stops a run that would remove more than 5% of the stored taggings, even when as many are added"
  - [test/import-tags.test.ts:1231](../../test/import-tags.test.ts) "skips each file on its own when it is no newer than the newest of its kind loaded; --force loads both"

### 0145

[Identify a printing's set by ID and resolve searches by current set code](../../docs/adr/0145-a-set-code-names-the-set-scryfall-still-lists.md). **Enforced**, held by types, tests.

- **Rule today.** Each printing keeps its own set by ID, at most one listed set holds a code, and a typed code resolves to that listed set.
- **Original reason.** Scryfall can give a retired code to a different set while shops still hold the original's printings, so old rows and code history are kept rather than relabelled.
- **Evidence.**
  - [src/db/schema.ts:652](../../src/db/schema.ts) unique index card_set_current_code_idx on code WHERE missing_since IS NULL (read)
  - [src/db/schema.ts:625](../../src/db/schema.ts) former_codes keeps observed code history (read)
  - [test/import-scryfall.test.ts:799](../../test/import-scryfall.test.ts) "stores no second set that isn't missing under a code, though a missing one may share it"
  - [test/replaced-set.test.ts:130](../../test/replaced-set.test.ts) "reads the release date of the set that holds the code now"
  - [test/replaced-set.test.ts:112](../../test/replaced-set.test.ts) "gives each printing its own set's type, though both carry the code"
  - [test/import-scryfall.test.ts:655](../../test/import-scryfall.test.ts) "keeps a dropped set and its printing when a new set takes its code, and changes nothing when the file comes again"

## Update market prices

| Record | Class | Held by | Gap |
| --- | --- | --- | --- |
| [0005](#0005) Use credited MTGJSON prices as the market reference | Enforced | tests | Yes |
| [0041](#0041) Keep only the latest reference price | Enforced | types, architecture | Yes |
| [0042](#0042) Keep the last price when the feed omits it | Enforced | tests | No |
| [0043](#0043) Stream MTGJSON’s CSV price and identifier files | Enforced | architecture, tests | Yes |
| [0045](#0045) Stop a price load when its coverage collapses | Enforced | tests | No |

### 0005

[Use credited MTGJSON prices as the market reference](../../docs/adr/0005-mtgjson-prices-with-credit.md). **Enforced**, held by tests.

- **Rule today.** Show MTGJSON and TCGplayer credit wherever market prices appear, and import only TCGplayer retail paper Market Price by finish from MTGJSON.
- **Original reason.** MTGJSON's developer approved use of its prices on condition that players see credit to both MTGJSON and TCGplayer, and other markets would add prices outside that credit or of little use to Tulsa players.
- **Gaps and exceptions.** This repository tests that only TCGplayer Market Price is loaded (test/mtgjson-csv.test.ts:36). The visible credit is the condition of MTGJSON’s approval. A web app test holds it (localcardboard-web a95364c9, test/pages.test.tsx:307), and nothing in this repository links to that test.
- **Run in this audit.** Lead check: the web app at a95364c9 asserts the text “TCGplayer market price, via MTGJSON”.
- **Follow-up.** Name the web test that holds the credit in index row 5.
- **Evidence.**
  - [src/lib/mtgjson/csv.ts:88](../../src/lib/mtgjson/csv.ts) only provider tcgplayer, listing retail, paper rows are kept (read)
  - [test/mtgjson-csv.test.ts:36](../../test/mtgjson-csv.test.ts) "keeps TCGplayer's retail paper prices, in Scryfall's finish words, and ignores other providers"
  - [docs/api/cards.md:66](../../docs/api/cards.md) tells the web app to credit MTGJSON and TCGplayer; the API reply carries no credit field (read)
  - [docs/architecture.md:102](../../docs/architecture.md) the credit is the approval's one condition (read)

### 0041

[Keep only the latest reference price](../../docs/adr/0041-latest-price-only.md). **Enforced**, held by types, architecture.

- **Rule today.** card_price holds one market price and its MTGJSON date per printing, provider and finish, and a newer file replaces it; no price history is kept.
- **Original reason.** Keeping only the latest price and its date avoids turning the site into a price tracker that sets shops against TCGplayer.
- **Gaps and exceptions.** Nothing stops a new history table; the key and the lint boundary hold card_price itself.
- **Drift.** Index row 41 links src/db/prices.ts (source), not a test.
- **Evidence.**
  - [src/db/schema.ts:852](../../src/db/schema.ts) card_price primary key is (scryfall_id, provider, finish), so one row per finish (read)
  - [oxlint.config.ts:125](../../oxlint.config.ts) lint allows card_price only in src/db/schema.ts and src/db/prices.ts (read)
  - [src/db/prices.ts:97](../../src/db/prices.ts) updates replace price and date in place (read)
  - [test/import-prices.test.ts:370](../../test/import-prices.test.ts) "never replaces a price with an older one"

### 0042

[Keep the last price when the feed omits it](../../docs/adr/0042-missing-prices-kept.md). **Enforced**, held by tests.

- **Rule today.** A price the feed omits keeps its previous value and its original date.
- **Original reason.** A missing market price can mean a provider had a bad night, so keeping the previous price with its original date neither erases the reference nor makes it look newly confirmed.
- **Evidence.**
  - [src/db/prices.ts:127](../../src/db/prices.ts) the import counts kept prices and deletes none (read)
  - [test/import-prices.test.ts:402](../../test/import-prices.test.ts) "on the next day, updates changed prices, re-dates the rest, and keeps ones that dropped out" (asserts the dropped price keeps 2026-10-28)

### 0043

[Stream MTGJSON’s CSV price and identifier files](../../docs/adr/0043-mtgjson-csv-folder-nightly.md). **Enforced**, held by architecture, tests.

- **Rule today.** The price import downloads MTGJSON's csv/ price and identifier files, streams them line by line, and uses Meta.json's build date to decide whether a snapshot is newer.
- **Original reason.** The listed JSON downloads put the data on one line that exceeded a Node string, and the checksum can change when no price moves, so the CSV folder is streamed and the build date marks a newer snapshot.
- **Gaps and exceptions.** Bounded memory is not tested; only the package.json cap on import:prices (package.json:25) holds it, and CI never runs import:prices at that cap.
- **Drift.** Index row 43 links test/mtgjson-files.test.ts as "Files"; it tests only fetchMeta, not the CSV folder choice.
- **Evidence.**
  - [src/lib/mtgjson/files.ts:13](../../src/lib/mtgjson/files.ts) FILES are the csv/ price and identifier files (read)
  - [src/lib/mtgjson/import.ts:45](../../src/lib/mtgjson/import.ts) the file date is mtgjsonDate(meta.date) (read)
  - [src/lib/mtgjson/csv.ts:2](../../src/lib/mtgjson/csv.ts) rows are read through gzipLines (read)
  - [test/import-prices.test.ts:751](../../test/import-prices.test.ts) "downloads and reads the real files' worth of steps without touching the database" (asserts the csv/ URLs)
  - [test/import-prices.test.ts:158](../../test/import-prices.test.ts) "skips a night MTGJSON hasn't rebuilt after reading only Meta.json and its checksum, naming the build"

### 0045

[Stop a price load when its coverage collapses](../../docs/adr/0045-price-safety-brake.md). **Enforced**, held by tests.

- **Rule today.** A price import rolls back when TCGplayer rows drop more than 5% from the last good run, when more than 1% (and at least 10) of prices link to no printing, or when the file has no TCGplayer prices, unless a person allows it.
- **Original reason.** A partial MTGJSON release can contain too few prices or normal-looking prices with incomplete identifier lists, so both volume and linking are checked before a suspect load is kept.
- **Evidence.**
  - [src/lib/safety-brake.ts:15](../../src/lib/safety-brake.ts) prices share 0.05; unlinkedPrices share 0.01, at least 10 (read)
  - [src/lib/mtgjson/import.ts:84](../../src/lib/mtgjson/import.ts) a file with no TCGplayer rows throws (read)
  - [test/import-prices.test.ts:462](../../test/import-prices.test.ts) "stops when TCGplayer prices drop by more than 5%, changing nothing, unless a person allows it"
  - [test/import-prices.test.ts:500](../../test/import-prices.test.ts) "stops a first run whose ID lists link none of its prices to a printing"
  - [test/import-prices.test.ts:276](../../test/import-prices.test.ts) "fails when the file has no TCGplayer prices at all, even on the first run"

## Run the backend and test a change

| Record | Class | Held by | Gap |
| --- | --- | --- | --- |
| [0001](#0001) Use TypeScript for the backend | Enforced | architecture | Yes |
| [0002](#0002) Run PostgreSQL with PostGIS on the app server | Enforced | architecture, tests | Yes |
| [0003](#0003) Host the pilot in Dallas behind Cloudflare | Active, not enforced | nothing | Yes |
| [0009](#0009) Use Drizzle for database access | Enforced | tests | Yes |
| [0018](#0018) Test on PostgreSQL 18 with PostGIS 3.6 | Enforced | architecture | Yes |
| [0086](#0086) Install with Bun and run the application on Node | Enforced | architecture | Yes |
| [0093](#0093) Share test modules on Postgres workers | Enforced | architecture | Yes |
| [0095](#0095) Use Oxlint with the project's type-aware rules | Enforced | architecture | No |
| [0150](#0150) Give Ronny ownership of issue priority | Active, not enforced | nothing | Yes |
| [0152](#0152) Bound the time and cost of pre-merge CI | Active, not enforced | nothing | Yes |
| [0153](#0153) Use real Postgres for integration tests wherever available | Enforced | tests, architecture | No |
| [0158](#0158) Retire Mem0 shared memory | Active, not enforced | nothing | Yes |
| [0169](#0169) Keep idle Postgres pool connections open on the server | Enforced | tests | Yes |

### 0001

[Use TypeScript for the backend](../../docs/adr/0001-typescript-nextjs.md). **Enforced**, held by architecture.

- **Rule today.** The backend's HTTP API is TypeScript hosted in Next.js route handlers, with the player UI in a separate repository.
- **Original reason.** A future web or mobile client can share search logic written in TypeScript, which Django would have put in a different language.
- **Gaps and exceptions.** Next.js hosting and TypeScript are held by CI's Typecheck and Build steps. 'TypeScript for the backend' is no longer the whole story: decision 159 put search execution in Rust (searchd/); TypeScript still parses queries and compiles them to daemon ops.
- **Doubt.** Could be classed historical: no check would stop a second language being added, as 159 shows. I chose enforced because CI blocks a change that breaks the Next.js API build.
- **Drift.** Record names only `/api/suggest`; there are nine route folders. Its reason (shared TypeScript search logic) is weakened by decision 159, which the record does not mention. The Dec 8 strip (1f36ccae, 4760ef04) left the UI sentence accurate.
- **Follow-up.** Update the record's route mention and add a line pointing to decision 159 for search execution.
- **Evidence.**
  - [package.json:52](../../package.json) next 16.4.5 dependency; package.json:12 build is next build (read)
  - [.github/workflows/ci.yml:263](../../.github/workflows/ci.yml) Typecheck and :330 Build (next build) run in the required CI job, so a change that breaks either cannot merge
  - src/app/api/ holds nine route folders: cards, deck, go, health, places, printings, search, shops, suggest (read)
  - [src/app/layout.tsx:3](../../src/app/layout.tsx) bare root layout only; no UI pages remain after 4760ef04 (read)
  - [docs/adr/0159-rust-search-daemon.md:9](../../docs/adr/0159-rust-search-daemon.md) search and suggestions can run in the Rust lcb-search daemon

### 0002

[Run PostgreSQL with PostGIS on the app server](../../docs/adr/0002-postgres-postgis-on-app-server.md). **Enforced**, held by architecture, tests.

- **Rule today.** Postgres with PostGIS is the only database and answers distance queries; on the planned pilot server it runs on the same machine as the app.
- **Original reason.** The pilot runs imports while players search nearby stock; Postgres handles concurrent writers, PostGIS answers distance, and co-hosting keeps a managed database out of the budget.
- **Gaps and exceptions.** Live: Postgres + PostGIS, required by migrations and distance tests. Planned: co-hosting on the app server; only the rehearsal box (docs/agents/server.md:210) runs both together, and it is a container on the dev machine.
- **Evidence.**
  - [drizzle/20261028034101_enable_extensions/migration.sql:2](../../drizzle/20261028034101_enable_extensions/migration.sql) CREATE EXTENSION postgis (read)
  - [src/db/geography.ts:10](../../src/db/geography.ts) geography(Point, 4326) column type (read)
  - [test/counted-shops.test.ts:49](../../test/counted-shops.test.ts) "are only the shops inside an area, nearest first, each with its distance"
  - [.github/workflows/ci.yml:144](../../.github/workflows/ci.yml) CI database is postgis/postgis:18-3.6
  - [docs/agents/server.md:3](../../docs/agents/server.md) "The real server does not exist yet."

### 0003

[Host the pilot in Dallas behind Cloudflare](../../docs/adr/0003-one-vultr-server-in-dallas.md). **Active, not enforced**, held by nothing.

- **Rule today.** The pilot will run on one 2 CPU, 4 GB Vultr server in Dallas behind Cloudflare; until then a rehearsal box of that size stands in.
- **Original reason.** A central region serves the planned US audience and long imports can share one machine with the site and database, which Vercel's time limits and separate database hosting ruled out.
- **Gaps and exceptions.** Live: the rehearsal box, whose script refuses to run uncapped (deploy/check/box.sh:111-113). Planned: Vultr, Dallas, Cloudflare; nothing is deployed.
- **Doubt.** The record is a plan that still guides the work. Nothing is deployed, so nothing can check the hosting choice yet. An earlier draft of this table called it historical context.
- **Evidence.**
  - [docs/adr/0003-one-vultr-server-in-dallas.md:3](../../docs/adr/0003-one-vultr-server-in-dallas.md) marked Planned; server has yet to launch
  - [docs/agents/server.md:3](../../docs/agents/server.md) "The real server does not exist yet."
  - [deploy/check/box.sh:17](../../deploy/check/box.sh) CPUS=2 and :18 MEMORY=4g, checked against the host cgroup at :111 (read)
  - [docs/agents/server.md:129](../../docs/agents/server.md) a container is not Vultr; :130 Cloudflare, firewall and backups cannot be rehearsed

### 0009

[Use Drizzle for database access](../../docs/adr/0009-drizzle-over-prisma.md). **Enforced**, held by tests.

- **Rule today.** Database access goes through Drizzle, with hand-written SQL where PostGIS or the search parser needs it.
- **Original reason.** PostGIS queries and the search parser need direct control over SQL, and Drizzle gives types while keeping queries close to the SQL that runs.
- **Gaps and exceptions.** The Drizzle schema is pinned to the database by a test. Nothing (lint, knip, CI) stops a second query layer from being added.
- **Doubt.** Could be classed historical: the choice is made and woven in. Marked enforced only because the schema test fails if the database and the Drizzle schema drift.
- **Evidence.**
  - [src/db/client.ts:2](../../src/db/client.ts) drizzle-orm/node-postgres and :3 drizzle-orm/postgres-js; :49 drizzle({ client }) (read)
  - [package.json:51](../../package.json) drizzle-orm 1.0.0-rc.5; no prisma dependency (read)
  - [test/schema.test.ts:205](../../test/schema.test.ts) "matches src/db/schema.ts and src/db/card-names.ts on every column type, default, enum, index, constraint, generated expression and view" ties the migrated database to the Drizzle schema

### 0018

[Test on PostgreSQL 18 with PostGIS 3.6](../../docs/adr/0018-postgres-18-postgis-3-6-ubuntu-26-04.md). **Enforced**, held by architecture.

- **Rule today.** Database tests run on PostgreSQL 18 with PostGIS 3.6 in CI, and a development machine's local Postgres should match.
- **Original reason.** Spatial queries and migrations should behave the same everywhere, so a test that passes on one machine passes on the other.
- **Gaps and exceptions.** CI half is pinned by the workflow image. Local half is prose only: nothing checks the local server's Postgres or PostGIS version, and the nightly PGlite job (nightly.yml:100) runs a different engine by design (decision 153).
- **Drift.** File name mentions Ubuntu 26.04; the record body and index row do not. The rehearsal box is Ubuntu 26.04 (deploy/check/box.sh:2), but CI runners are ubuntu-24.04 images.
- **Run in this audit.** Lead check: the development machine runs Postgres 18.7 with PostGIS 3.7.0, not 3.6.
- **Follow-up.** Add a one-line test or global-setup warning when the local server is not Postgres 18 / PostGIS 3.6.
- **Evidence.**
  - [.github/workflows/ci.yml:144](../../.github/workflows/ci.yml) image postgis/postgis:18-3.6 for the required CI job
  - [.github/workflows/nightly.yml:58](../../.github/workflows/nightly.yml) same image for the every-word job
  - grep for server_version / postgis_lib_version / 'PostgreSQL 18' in test, src and the local-dev and testing guides found no local version check (read)

### 0086

[Install with Bun and run the application on Node](../../docs/adr/0086-bun-installs-dependencies.md). **Enforced**, held by architecture.

- **Rule today.** Dependencies are installed from bun.lock with Bun, while the app, imports and tests run on Node 24.
- **Original reason.** Separate npm installs duplicated hundreds of megabytes per agent worktree, and Bun installs a separate locked tree per checkout from one hard-linked cache.
- **Gaps and exceptions.** CI installs with Bun and runs on Node. Not checked: a committed package-lock.json (not gitignored) or an npm install in a worktree; on PRs bun audit runs only when bun.lock, bunfig.toml or ci.yml change (ci.yml:344).
- **Evidence.**
  - [.github/workflows/ci.yml:250](../../.github/workflows/ci.yml) bun install --frozen-lockfile fails if package.json and bun.lock disagree
  - [.github/workflows/ci.yml:216](../../.github/workflows/ci.yml) Node version from .nvmrc (24)
  - [package.json:5](../../package.json) packageManager bun@1.4.4; :7 engines node >=24 <25 (read)
  - [bunfig.toml:3](../../bunfig.toml) exact = true pins every dependency (read)
  - [.github/workflows/ci.yml:345](../../.github/workflows/ci.yml) bun audit stands in for Dependabot

### 0093

[Share test modules on Postgres workers](../../docs/adr/0093-test-files-share-a-worker.md). **Enforced**, held by architecture.

- **Rule today.** On real Postgres, test files in a worker share loaded modules; PGlite isolates each file; file order is shuffled every run.
- **Original reason.** Reloading modules per file cost about a fifth of the Postgres run, shuffling exposes leaked state reproducibly by seed, and PGlite stays isolated because sharing raised memory and caused timeouts.
- **Gaps and exceptions.** The configuration makes the rule hold, but no test or CI step pins it; an edit to vitest.config.ts could drop it and still merge.
- **Doubt.** Classed enforced/architecture because the config is the implementation, not prose. By the strict bar (violating change cannot merge) it is unguarded.
- **Evidence.**
  - [vitest.config.ts:29](../../vitest.config.ts) isolate: testDatabase.kind === "pglite" (read)
  - [vitest.config.ts:30](../../vitest.config.ts) sequence: { shuffle: true } (read)

### 0095

[Use Oxlint with the project's type-aware rules](../../docs/adr/0095-oxlint-lints-the-code.md). **Enforced**, held by architecture.

- **Rule today.** Oxlint with --type-aware and zero warnings lints the repository in CI, before commit and before push.
- **Original reason.** ESLint was slow enough that developers cached results, which could hide an error after another file changed; Oxlint checks the whole repo in about a warm-cache time.
- **Evidence.**
  - [package.json:14](../../package.json) lint runs oxlint --type-aware --max-warnings 0 (read)
  - [.github/workflows/ci.yml:261](../../.github/workflows/ci.yml) Lint step in the required CI job
  - [package.json:93](../../package.json) lint-staged runs oxlint --type-aware on staged scripts (read)
  - [src/tools/pre-push.ts:125](../../src/tools/pre-push.ts) pre-push runs oxlint --type-aware --max-warnings 0 (read)
  - [oxlint.config.ts:284](../../oxlint.config.ts) typescript/no-floating-promises and other type-aware rules; :225 local rules plugin (read)

### 0150

[Give Ronny ownership of issue priority](../../docs/adr/0150-linear-solo-agent-workflow.md). **Active, not enforced**, held by nothing.

- **Rule today.** Every agent-filed issue goes into LCB's Linear Triage without a priority, and Ronny sets priority when accepting it.
- **Original reason.** Agent filings can outnumber what one person reviews, and a required priority field alone lets an agent set its own priority.
- **Gaps and exceptions.** The automated CI failure alert files to Triage with no priority in code, but no test pins it. Agent filings through the Linear tools rely on the guide alone.
- **Doubt.** Linear workspace settings (for example whether Triage is required or priority is editable by the agents' login) are outside the repository and were not checked.
- **Evidence.**
  - At the audited revision, [docs/agents/linear.md:36](https://github.com/Local-Cardboard/localcardboard-api/blob/8641a9f8c38fb11015b13210fb5d103d23ac0db9/docs/agents/linear.md#L36-L37) state: "Triage"; :37 no priority (read)
  - At the audited revision, [.github/ci-failure-alert.ts:204](https://github.com/Local-Cardboard/localcardboard-api/blob/8641a9f8c38fb11015b13210fb5d103d23ac0db9/.github/ci-failure-alert.ts#L204-L210) CI's own issueCreate input has stateId TRIAGE and no priority (read)
  - At the audited revision, [test/ci-failure-alert.test.ts](https://github.com/Local-Cardboard/localcardboard-api/blob/8641a9f8c38fb11015b13210fb5d103d23ac0db9/test/ci-failure-alert.test.ts) no assertion on stateId, Triage or priority (grep, read)

### 0152

[Bound the time and cost of pre-merge CI](../../docs/adr/0152-bound-ci-time-and-spend.md). **Active, not enforced**, held by nothing.

- **Rule today.** A ready PR's CI answers in under four minutes at p90 with a five-minute hard stop, and the required check reports on every ready PR; the $15 monthly spending limit is on hold.
- **Original reason.** An earlier setup spent about $48 in a month, and checks left until after merge could miss faults on a ready PR.
- **Gaps and exceptions.** The 'reports on every ready PR' half holds by workflow shape (no path filter); the required-check ruleset lives in GitHub, not the repo. The p90 bar is measured by hand only, and the hard stop is configured at 10 minutes, not 5. The spending half is on hold, as the record says.
- **Doubt.** I could not read the protect-main ruleset or real run times; whether p90 is under four minutes today needs the run history.
- **Drift.** Record says 'five-minute hard stop'; ci.yml:137 sets the CI job's timeout to 10 minutes. Tree check (ci.yml:44) can add up to 5 minutes before ci on a push to main, though not on a PR.
- **Run in this audit.** Lead check: `.github/workflows/ci.yml:137` sets `timeout-minutes: 10`.
- **Follow-up.** Set the ci job's timeout-minutes to 5, or reword decision 152 to say the hard stop is a target measured from run times.
- **Evidence.**
  - [.github/workflows/ci.yml:137](../../.github/workflows/ci.yml) the ci job has timeout-minutes: 10, not 5 (read; unchanged since 1c8831be)
  - [.github/workflows/ci.yml:3](../../.github/workflows/ci.yml) comment restates the 4-minute bar and 'no path filter' (read)
  - [.github/workflows/ci.yml:12](../../.github/workflows/ci.yml) no path filter on the workflow, so the check always reports (read)
  - [test/test-file-tripwire.ts:6](../../test/test-file-tripwire.ts) warns on any test file over 60 s; never fails the step (read)
  - [docs/agents/git.md:21](../../docs/agents/git.md) time bar in force, spending limit on hold (read)

### 0153

[Use real Postgres for integration tests wherever available](../../docs/adr/0153-test-on-real-postgres.md). **Enforced**, held by tests, architecture.

- **Rule today.** Database tests run on a throwaway real Postgres database when DATABASE_URL or a local socket exists, and fall back to PGlite only without one or when TEST_DATABASE=pglite.
- **Original reason.** PGlite cannot expose every Postgres driver or extension failure, as a JSON encoding bug caught only in CI showed, and it was slower and heavier on dev machines.
- **Evidence.**
  - [test/test-database.ts:79](../../test/test-database.ts) chooseTestDatabase: DATABASE_URL, then pglite only if asked or no socket, else a per-checkout local database (read)
  - [test/test-database.test.ts:81](../../test/test-database.test.ts) "uses a database named for the checkout through the local socket"
  - [test/test-database.test.ts:88](../../test/test-database.test.ts) "uses PGlite with no DATABASE_URL and no local socket"
  - [test/test-database.test.ts:76](../../test/test-database.test.ts) "uses PGlite when TEST_DATABASE=pglite, though the local socket is there"
  - [.github/workflows/ci.yml:140](../../.github/workflows/ci.yml) CI sets DATABASE_URL to the throwaway service container; nightly.yml:106 PGlite compatibility run

### 0158

[Retire Mem0 shared memory](../../docs/adr/0158-retire-mem0-shared-memory.md). **Active, not enforced**, held by nothing.

- **Rule today.** No shared memory plugin runs for Claude, Codex or Antigravity; standing instructions live in AGENTS.md, decisions in docs/adr/ and terms in GLOSSARY.md.
- **Original reason.** Five days of Mem0 capture showed its injected memories were mostly noise, turning one-off requests and unmerged experiments into permanent rules.
- **Gaps and exceptions.** Claude's own memory is off through a checked-in setting, but nothing checks it stays off, and Codex, Antigravity and Mem0 hooks live on the host, outside the repository.
- **Doubt.** The retirement itself is a past event; I classed the ongoing 'no shared memory' rule. Host plugin state was not inspected.
- **Evidence.**
  - [.claude/settings.json:2](../../.claude/settings.json) "autoMemoryEnabled": false (read)
  - [docs/adr/0158-retire-mem0-shared-memory.md:13](../../docs/adr/0158-retire-mem0-shared-memory.md) consequence names that setting
  - [AGENTS.md](../../AGENTS.md) holds the standing instructions; grep for Mem0 in AGENTS.md, .claude and .agents found nothing (read)

### 0169

[Keep idle Postgres pool connections open on the server](../../docs/adr/0169-keep-idle-server-connections-open.md). **Enforced**, held by tests.

- **Rule today.** LCB_DB_IDLE_CONNECTIONS=keep turns off the 20-second idle close on all eight request pools; unset, empty or close keeps it, and any other value throws.
- **Original reason.** On a quiet pilot server a cold pool makes the next click pay for a new session, PostGIS load and replanning, while dev and test machines must hand connections back.
- **Gaps and exceptions.** Live: the setting and its parsing, tested. Planned: turning it on for a dedicated server; only the rehearsal box sets keep today.
- **Evidence.**
  - [src/lib/env.ts:41](../../src/lib/env.ts) parses close/keep and throws InvalidSetting otherwise (read)
  - [src/db/client.ts:43](../../src/db/client.ts) idle_timeout null on keep, else 20 (read)
  - [test/db-client.test.ts:27](../../test/db-client.test.ts) "closes idle connections after 20 s on every pool when LCB_DB_IDLE_CONNECTIONS=%j"
  - [test/db-client.test.ts:37](../../test/db-client.test.ts) "keeps idle connections open on every pool when LCB_DB_IDLE_CONNECTIONS=keep"
  - [test/db-client.test.ts:49](../../test/db-client.test.ts) "ignores NODE_ENV=production unless LCB_DB_IDLE_CONNECTIONS=keep is set"
  - [test/db-client.test.ts:57](../../test/db-client.test.ts) "rejects an unknown LCB_DB_IDLE_CONNECTIONS value"
  - [vitest.config.ts:43](../../vitest.config.ts) and src/tools/lcb-verify.sh:114 clear the setting; deploy/check/recover.sh:121 sets keep (read)

## Numbers that are no longer in docs/adr

The index says gaps reflect the original numbering. Git history shows most gaps are removed records. The December 1 audit moved or combined many of them. Its inventory was deleted from the tree a week later and survives in history.

```sh
git show 4760ef04^:docs/research/adr-audit.md
```

“Left in” names the commit that removed the file. Read a removed record with `git show <commit>^:docs/adr/<file>`. A destination marked **gone** no longer exists at the base revision.

| Number | Former subject | Left in | What happened | Destination |
| --- | --- | --- | --- | --- |
| 0008 | Claude writes code ronny merges | `c08edac2` | Removed | Removed with the how-we-work rules ahead of pstack. No destination recorded. |
| 0010 | npm installs dependencies | `283d327c` | Retired | [0086](../../docs/adr/0086-bun-installs-dependencies.md) |
| 0011 | One package for the pilot | `283d327c` | Moved | [Package manifest](../../package.json) |
| 0012 | Two PostgreSQL drivers | `283d327c` | Replaced | [0151](../../docs/adr/0151-separate-postgres-clients.md) |
| 0013 | ESLint and Prettier | `283d327c` | Retired | [0095](../../docs/adr/0095-oxlint-lints-the-code.md) and formatter commands (**gone**: `docs/agents/commands.md`) |
| 0014 | Vitest and deferred Playwright | `283d327c` | Retired | 0129 (**gone**: `docs/adr/0129-agent-browser-replaces-playwright.md`) and [test runner](../../docs/agents/testing.md) |
| 0015 | Node 24 LTS | `283d327c` | Moved | [Node version](../../.nvmrc) |
| 0016 | TypeScript compiler pin | `283d327c` | Moved | Checker commands (**gone**: `docs/agents/commands.md`) |
| 0017 | Drizzle release candidate | `283d327c` | Combined | [0009](../../docs/adr/0009-drizzle-over-prisma.md) |
| 0019 | Real Postgres and PGlite in tests | `283d327c` | Replaced | [0153](../../docs/adr/0153-test-on-real-postgres.md) |
| 0020 | Environment-only configuration | `283d327c` | Moved | [Environment configuration](../../src/lib/env.ts) |
| 0021 | CI response time and budget | `283d327c` | Replaced | [0152](../../docs/adr/0152-bound-ci-time-and-spend.md) |
| 0022 | Dependabot security updates | `283d327c` | Moved | [Dependency auditing](../../docs/agents/git.md#ci) |
| 0023 | Repository-owned shop list | `283d327c` | Moved | [Shop list](../../docs/agents/data-sources.md#shops-and-images) |
| 0025 | Public shop data only | `283d327c` | Moved | [Public shop details](../../docs/agents/data-sources.md#shops-and-images) |
| 0026 | Unlist shops and retain their rows | `283d327c` | Moved | [Shop listing](../../docs/agents/data-sources.md#shops-and-images) |
| 0029 | Magic events only | `283d327c` | Moved | [Shop events](../../docs/agents/data-sources.md#shops-and-images) |
| 0032 | Discard Scryfall prices and purchase links | `283d327c` | Combined | [0005](../../docs/adr/0005-mtgjson-prices-with-credit.md) |
| 0037 | Load sets and symbols | `283d327c` | Combined | [0004](../../docs/adr/0004-scryfall-bulk-files-and-linked-images.md) |
| 0038 | Daily changelog watchers | `283d327c` | Retired | [0039](../../docs/adr/0039-shape-checks-and-odd-records.md#considered-options) (rejected watcher) |
| 0040 | TCGplayer Market Price | `283d327c` | Combined | [0005](../../docs/adr/0005-mtgjson-prices-with-credit.md) |
| 0044 | Odd price records | `283d327c` | Combined | [0039](../../docs/adr/0039-shape-checks-and-odd-records.md) |
| 0046 | HTTP 429 handling | `283d327c` | Combined | [0139](../../docs/adr/0139-one-scryfall-request-a-second-from-the-machine.md) and [retry policy](../../docs/agents/data-sources.md#scryfall-and-mtgjson) |
| 0048 | Serve local symbol copies | `283d327c` | Combined | [0004](../../docs/adr/0004-scryfall-bulk-files-and-linked-images.md) |
| 0050 | Scryfall terms and the shop hand-off | `283d327c` | Moved | [Open risk](../../docs/architecture.md#10-risks) |
| 0051 | Fan Content notice | `283d327c` | Moved | Footer text (**gone**: `DESIGN.md`) |
| 0053 | Empty price file on the first run | `283d327c` | Combined | [0045](../../docs/adr/0045-price-safety-brake.md) |
| 0054 | Check MTGJSON downloads | `283d327c` | Moved | Import checks (**gone**: the Imports section of `docs/agents/database.md`) |
| 0059 | Hide extras by default | `283d327c` | Combined | [0055](../../docs/adr/0055-scryfall-search-syntax-at-launch.md) |
| 0061 | Search milestone before pages | `283d327c` | Moved | [Search architecture](../../docs/architecture.md#3-system-overview) |
| 0062 | Stock reads and writes behind one module | `283d327c` | Combined | [0007](../../docs/adr/0007-one-stock-table.md) |
| 0063 | Hide individual tags by stable ID | `283d327c` | Combined | [0057](../../docs/adr/0057-oracle-and-art-tags.md) |
| 0066 | Separate synthetic stock | `283d327c` | Moved | Development stock (**gone**: the Imports section of `docs/agents/database.md`) |
| 0067 | Compare search with Scryfall | `283d327c` | Moved | [Side-by-side verification](../../docs/research/search-vs-scryfall.md) |
| 0070 | Default ordering of search results | `283d327c` | Combined | [0055](../../docs/adr/0055-scryfall-search-syntax-at-launch.md) |
| 0072 | Independent tag-file snapshots | `283d327c` | Combined | [0057](../../docs/adr/0057-oracle-and-art-tags.md) |
| 0074 | Search area stays outside the text | `283d327c` | Combined | [0073](../../docs/adr/0073-search-text-holds-the-search.md) |
| 0075 | Milestone names and numbers | `c08edac2` | Removed | Removed with the how-we-work rules ahead of pstack. No destination recorded. |
| 0076 | Local Postgres for development | `283d327c` | Combined | [0153](../../docs/adr/0153-test-on-real-postgres.md) |
| 0077 | Missing printings stay hidden | `283d327c` | Combined | [0033](../../docs/adr/0033-never-delete-missing-since.md) |
| 0078 | Greptile reviews every push to the draft build pr | `c08edac2` | Removed | Removed with the how-we-work rules ahead of pstack. No destination recorded. |
| 0079 | Advanced search edits only plain conjunctions | `4760ef04` | Removed | Removed when the UI left this repository. The web app repository holds no decision records at a95364c9. |
| 0081 | Each ticket merges to main through its own pr | `c08edac2` | Removed | Removed with the how-we-work rules ahead of pstack. No destination recorded. |
| 0082 | Each model has one job and sol reviews | `c08edac2` | Removed | Removed with the how-we-work rules ahead of pstack. No destination recorded. |
| 0083 | Matts workflow one pr per spec | `c08edac2` | Removed | Removed with the how-we-work rules ahead of pstack. No destination recorded. |
| 0084 | Greptile reviews on request | `283d327c` | Moved | [Greptile review policy](../../docs/agents/git.md#greptile-reviews) |
| 0087 | Cache local ESLint results | `283d327c` | Retired | [0095](../../docs/adr/0095-oxlint-lints-the-code.md) |
| 0088 | Tailwind for enforceable design rules | `4760ef04` | Removed | Removed when the UI left this repository. The web app repository holds no decision records at a95364c9. |
| 0089 | shadcn first, one theme for both kits | `4760ef04` | Removed | Removed when the UI left this repository. The web app repository holds no decision records at a95364c9. |
| 0090 | Frontend guidance precedence | `283d327c` | Moved | Frontend guidance (**gone**: `docs/agents/frontend.md`) |
| 0091 | Browser support and progressive enhancement | `4760ef04` | Removed | Removed when the UI left this repository. The web app repository holds no decision records at a95364c9. |
| 0094 | Oxfmt replaces Prettier | `283d327c` | Moved | Formatter commands (**gone**: `docs/agents/commands.md`) |
| 0096 | Advisory motion score | `283d327c` | Moved | [Motion check](../../docs/agents/git.md#ci) |
| 0097 | Shared memory in Notion | `283d327c` | Retired | [0158](../../docs/adr/0158-retire-mem0-shared-memory.md) |
| 0098 | Reject unusable price mappings | `283d327c` | Combined | [0045](../../docs/adr/0045-price-safety-brake.md) |
| 0099 | Foil price is a printing property | `283d327c` | Combined | [0065](../../docs/adr/0065-one-copy-must-fit.md) |
| 0100 |  |  | Never filed |  |
| 0101 |  |  | Never filed |  |
| 0102 | Keep display options in a corrected search | `283d327c` | Combined | [0073](../../docs/adr/0073-search-text-holds-the-search.md) |
| 0103 |  |  | Never filed |  |
| 0104 |  |  | Never filed |  |
| 0105 |  |  | Never filed |  |
| 0106 |  |  | Never filed |  |
| 0107 |  |  | Never filed |  |
| 0108 |  |  | Never filed |  |
| 0109 |  |  | Never filed |  |
| 0110 |  |  | Never filed |  |
| 0111 |  |  | Never filed |  |
| 0112 |  |  | Never filed |  |
| 0113 |  |  | Never filed |  |
| 0114 |  |  | Never filed |  |
| 0115 |  |  | Never filed |  |
| 0116 |  |  | Never filed |  |
| 0117 |  |  | Never filed |  |
| 0118 |  |  | Never filed |  |
| 0119 |  |  | Never filed |  |
| 0121 | Name-word punctuation and folding | `283d327c` | Combined | [0123](../../docs/adr/0123-exact-name-drops-what-a-name-word-drops.md) and name-word tests (**gone**: the Settled search rules section of `docs/agents/search-words.md`) |
| 0122 |  |  | Never filed |  |
| 0128 | Radix colours and Broadwater Blue | `4760ef04` | Removed | Removed when the UI left this repository. The web app repository holds no decision records at a95364c9. |
| 0129 | Verify with real Safari | `4760ef04` | Removed | Removed when the UI left this repository. The web app repository holds no decision records at a95364c9. |
| 0130 | Design-system lint with outtrue | `4760ef04` | Removed | Removed when the UI left this repository. The web app repository holds no decision records at a95364c9. |
| 0131 | CSS owns executable design tokens | `4760ef04` | Removed | Removed when the UI left this repository. The web app repository holds no decision records at a95364c9. |
| 0132 | Warn on lost shop details | `283d327c` | Moved | [Shop import warnings](../../docs/agents/data-sources.md#shops-and-images) |
| 0133 | Commit trailer for memory searches | `283d327c` | Retired | [0158](../../docs/adr/0158-retire-mem0-shared-memory.md) |
| 0134 | Materialize matching stock before area joins | `283d327c` | Moved | Stock-read measurements (**gone**: `src/tools/stock-reads.ts`) |
| 0135 | Autocomplete ranking and confidence | `283d327c` | Replaced | [0154](../../docs/adr/0154-autocomplete-match-quality.md) |
| 0136 | Browser and server HTTP boundaries | `283d327c` | Replaced | 0155 (**gone**: `docs/adr/0155-browser-and-provider-requests.md`) |
| 0137 | Idle connection timeout | `283d327c` | Moved | [Connection pool](../../src/db/client.ts) |
| 0140 | Serialize heavy jobs on the shared host | `7e0cef81` | Removed | Removed with the homelab tooling and shell guard. No destination recorded. |
| 0141 | Unpaired brackets in search | `283d327c` | Moved | [Bracket behaviour](../../test/search-brackets.test.ts) |
| 0143 | Duplicate printing IDs in card input | `283d327c` | Combined | [0039](../../docs/adr/0039-shape-checks-and-odd-records.md) |
| 0144 | Conflicting MTGJSON identifiers | `283d327c` | Combined | [0039](../../docs/adr/0039-shape-checks-and-odd-records.md) |
| 0146 | Mem0 for shared project memory | `0cbf94e6` | Retired | Retired with Mem0. [0158](../adr/0158-retire-mem0-shared-memory.md) records the retirement. |
| 0147 | One shell guard for all agents | `7e0cef81` | Removed | Removed with the homelab tooling and shell guard. No destination recorded. |
| 0148 | Archive merged T3 branches | `4760ef04` | Removed | Removed when the UI left this repository. The web app repository holds no decision records at a95364c9. |
| 0149 | T3 runtime access on the shared host | `7e0cef81` | Removed | Removed with the homelab tooling and shell guard. No destination recorded. |
| 0155 | Browser and provider requests | `4760ef04` | Removed | Removed when the UI left this repository. The web app repository holds no decision records at a95364c9. |
| 0156 | Foil shimmer over scryfall images | `4760ef04` | Removed | Removed when the UI left this repository. The web app repository holds no decision records at a95364c9. |
| 0157 | One agent inventory | `7e0cef81` | Removed | Removed with the homelab tooling and shell guard. No destination recorded. |

## Check this file

```sh
node docs/audit/decisions.mjs --check
```

The check fails when a record in `docs/adr` is missing from the data or listed twice, when a number from 1 to the highest is unaccounted for, when an evidence pointer does not resolve, or when a link in the two audit files is broken.
