# Local Cardboard architecture

## 1. Context and scope

Local Cardboard helps Magic players find the right printing nearby, compare shop prices and buy at the shop. The local pilot is in development. The maintainer decides product rules and visual direction.

Search is free and account-free. We sell no cards and run no ads. Never favor a shop for payment, clicks or exclusivity. Respect the player's filters and sort choices. Keep the order of shops and results deterministic and explainable.

The [player API](api/README.md) owns inventory, pricing, matching and deck allocation. A reply can omit stock, so a client cannot reconstruct those decisions. The client owns interaction, display, local preferences and private session state. It must meet WCAG 2.2 AA and work on phones and desktops, including older devices and slow connections.

### Launch scope still to verify

Multi-shop deck assembly and trip optimization remain in launch scope. The maintainer still needs to decide whether the local pilot requires both. Today's [deck check](../apps/api/src/lib/deck/cover.ts) scores each shop separately. Adding those totals can count the same request twice.

The API must maximize coverage across shops within the player's budget, stop and travel limits. Honor shop, printing, finish, condition and language choices. Never allocate a copy twice or claim the best plan from incomplete stock. Test small cases against every possible allocation.

The proposed trip comparison shows what each stop adds and weighs savings against stops and driving time. Routing is undecided. Verify stock and coordinates for each branch. Account for local opening hours, unknown hours and time at each stop. Let the player enter a starting point and choose when to navigate. If routing fails, show the basket by shop without travel estimates. Never send deck contents to a mapping provider.

## 2. From a search to a shop

Search counts all listed shops unless the player limits the area. By default, one reported copy must meet all required copy filters. A $1 nonfoil and a $6 foil cannot satisfy `is:foil shopprice<5` together.

The pictured printing may differ from the one behind a shop's lowest price. When the player opens a price, the API [rechecks the offer](api/cards.md#open-a-picture-or-a-shop-price) against current stock using the original area and filters. Even an unchanged price cannot identify the original copy. Ask the player to confirm any price change, choose a match and follow that match's shop link. If the offer disappears, refresh search. Never silently substitute a printing.

## 3. System overview

```mermaid
flowchart LR
    UI[Player browser] --> API
    subgraph Backend
        API[Next.js API] -->|search and suggestions when enabled| Daemon[Rust search daemon]
        API -->|details, deck checks, links and SQL search| DB[(Postgres and PostGIS)]
        API -->|city and ZIP entry| Places[Photon place lookup]
        Import[Import commands] --> DB
        DB -->|publish after commit| Snapshot[Snapshot file]
        Snapshot -->|start or reload| Daemon
    end
    Sources[Scryfall and MTGJSON] --> Import
    Geo[GeoNames and Census files] -->|places:index, by hand| Places
    Files[Shop and stock files] --> Import
    API -->|one deck by ID| Moxfield
    UI -->|image URLs from API| Images[Scryfall images]
    UI -->|API redirect| Website[Shop website]
```

Keep the player API on `next start` for the local pilot. In the [local benchmark](https://linear.app/local-cardboard/issue/LCB-350), a plain Node prototype handled more name searches under load but reduced median latency by only 0.33 ms with one request at a time. Revisit this choice if measurements on the pilot host show players waiting on the API process while Postgres and the search daemon still have capacity.

Bulk imports let search match Scryfall cards and tags against local stock. A Scryfall outage can interrupt [image loading](api/README.md#show-a-picture) while search keeps working.

Postgres is the source of truth. The optional Rust daemon scans a memory-mapped snapshot to speed up broad searches. [Both paths must agree](agents/search-words.md#check-both-search-paths) on printings, order, shops, prices and warnings. Separate [connection pools](../apps/api/src/db/client.ts) keep heavy searches and deck checks from taking the connections needed for shop links.

[Photon](https://github.com/komoot/photon) looks up cities and ZIP codes on our own server. We chose it over a hosted service so typed places never leave our server. [Our index](../apps/api/src/tools/place-file.ts) holds only US towns and ZIP codes, about 60 MB. If Photon stops, place entry returns 503 while everything else keeps working.

### When search can use a snapshot

Imports commit search revisions with the data. If [publication](agents/database.md#refresh-search-after-an-import) fails afterward, the data stays saved and the revision stays pending. Shop and stock changes can refresh a verified snapshot. Catalogue, tag and market price changes need a full build. Imports hold full builds by default to protect deck checks under load.

A full build reads one consistent view of Postgres. The publisher records the snapshot generation only after a reader confirms it. Each new [daemon lookup](../apps/api/src/db/search/daemon-client.ts) requires matching current and published revisions in Postgres. It uses one confirmed generation throughout, even during reloads.

A [standby](agents/server.md#check-the-search-standby) can cover a stopped or frozen reader. Both share the host, file and publication record. Both search paths depend on Postgres.

If publication stays pending or the daemon is unavailable, [search](../apps/api/src/db/search/search-endpoint.ts) tries Postgres by default or returns 503 `unavailable` with fallback off. A full queue can still yield `busy`. On either path, a search that runs out of time returns 200 `too-slow`.

## 4. Shop inventory

The [file importer](../apps/api/src/lib/stock-file.ts) expects exact Scryfall printing IDs. No live feed is connected. All routes should feed one [stock model](../GLOSSARY.md#stock) so search, card details and deck checks agree. Label [made-up stock](api/README.md#made-up-stock-in-development) everywhere in development and keep it out of production.

- **Freshness** depends on the shop's route. A listing's last update is the list's arrival time, even for unchanged copies. For files, preserve the [modified time](agents/database.md#shops-and-stock). Importing, publishing or reading a list later cannot make it fresher. Card and deck replies show this date for each listing. Search prices omit it.
- **[Coverage](api/README.md#page-through-results)** counts listed shops in the area that ever sent an accepted list, even an empty or old one. Distinguish no shops, missing reports and no reported copies. A client once showed zero copies for unchecked shops. When [`shopsLeftOut`](../apps/api/test/deck-endpoint.test.ts) is positive, show how many shops the deck check missed.
- **Availability** comes from the latest report for each listing. A newer complete list withdraws omitted listings that source still owns. An empty list withdraws all of them. Never add counts across sources or restore an earlier report on withdrawal.

An in-stock flag without a count means at least one copy. [Deck checks](../GLOSSARY.md#decks) count one and flag possible undercounts. Unpriced copies help cover a deck but stay out of the subtotal. Never treat an unknown price as zero.

[Market prices](agents/data-sources.md#prices) give context for shop prices. We keep only the latest dated value per printing and finish to avoid tracking shops against the market over time. If [MTGJSON's unlisted CSV files](../apps/api/src/lib/mtgjson/files.ts) move, those prices can go stale.

### Before connecting a real feed

Use only a route the shop agrees to. Store access requires a shop-issued read-only API key kept on the server. Never scrape any storefront, even with permission.

Keep private contacts in the shop tracker. Hours and weekly events come from shops or web-search drafts the maintainer confirms, never from shop websites, Google Maps or Facebook.

Verify printing matches. A [TCGplayer product ID](../GLOSSARY.md#prices) can cover multiple printings. Test unmatched lines and unexpectedly empty exports before they can withdraw real stock. Check [search results and shop links together](agents/journeys.md#publish-stock). Before the first shop goes live, prove [delivery alerts](agents/server.md#stock-alerts) reach the maintainer and set up escalation. Rehearsals against a stand-in receiver stay local.

## 5. Licensing and data terms

The [source record](../apps/api/data/source-terms.json) tracks terms and approvals. The [data guide](agents/data-sources.md) covers request limits and reviews.

- **GeoNames.** Its files supply [towns, ZIP codes and counties](../apps/api/src/tools/places-index.ts) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Next to the place entry box, show “Place data from GeoNames” with a link to [GeoNames](https://www.geonames.org/).
- **US Census Bureau.** The Gazetteer and county files supply the towns GeoNames lacks and the middle of each ZIP Code Tabulation Area.
- **Scryfall.** Keep card data free. Local stock supplies the added value Scryfall asks for. Its terms say "You may not use Scryfall to sell, offer, advertise, or trade any products or services, including Magic cards". Keep artist and copyright visible. Never crop, alter, blur or watermark images, except to round their corners like a printed card. Send an accurate User-Agent on every request and an Accept header on API calls. Our [shared limit](agents/data-sources.md#scryfall-and-mtgjson) also covers downloads. Hide bad community tags by stable ID.
- **MTGJSON and TCGplayer.** We get TCGplayer's Market Price only from MTGJSON files, with no requests to TCGplayer. MTGJSON's approval requires visible credit to both MTGJSON and TCGplayer. Keep [brand assets](https://mtgjson.com/brand-assets/) unaltered and imply no endorsement.
- **Moxfield.** Approval covers reading one deck from a player-submitted link. Never ask Moxfield for help with its undocumented API. Keep Moxfield data free for everyone. Share a limit of one request per second across all players and keep the issued user-agent secret on the server. Offer pasted lists if link reading fails or the deck is elsewhere.
- **Wizards of the Coast.** Fan Content must stay free to access. Show this exact notice in every page's footer.

> Local Cardboard is unofficial Fan Content permitted under the Fan Content Policy. Not approved/endorsed by Wizards. Portions of the materials used are property of Wizards of the Coast. ©Wizards of the Coast LLC.

Funding remains open. Check any proposed shop fee against the Fan Content Policy and TCGplayer's terms. Revisit [tag reuse](agents/data-sources.md#terms-re-reads) before changing sales, paid access or redistribution.

## 6. Privacy and shop clicks

No tracking pixels, fingerprinting or session replay. Keep real player data out of test fixtures.

**Location.** Use device location only when the player chooses it. Always offer [city or ZIP entry](api/README.md#choose-a-search-area). Keep the search area separate from shareable search text. Send typed places in POST bodies, look them up on our own server and never persist them. Search, card, printing and shop API URLs can carry coordinates. Keep locations and decks out of page URLs and shared links. Exclude them, raw queries and URLs from logs and telemetry at every hop.

**Visitor addresses.** With `LCB_SEARCH_CLIENT_SOURCE` on, the website's server passes each visitor's IP address with their search to the player API on the same machine, so that [one visitor can't take every search place](agents/server.md#per-visitor-search-share). With `LCB_DECK_CLIENT_SOURCE` on, the API reads the address of each deck check for the same reason. The API keeps the address in memory only while that visitor's searches or checks wait or run. Never log it, store it or send it to another machine. Both settings are off by default.

**Decks.** POST lists and links only on explicit browser submission. Only players retry links. The site may resend a paste once, after the short wait requested in a [busy reply](api/README.md#wait-and-resend) or after a lost reply if the paste had a [submission ID](api/README.md#identify-a-deck-submission). A link's lost reply requires a new submission.

Browsers can silently repeat a POST. One process can [share a check](../apps/api/src/lib/deck/same-submission.ts) across players for byte-identical submissions. It can hold a salted digest and reply in memory for up to two seconds after completion. Keep submissions, digests and replies off disk and out of logs. Postgres coordinates [Moxfield request timing](agents/data-sources.md#moxfield) across processes without storing decks.

A submission ID extends that protection to late copies, other processes and restarts. The [claim](../apps/api/src/lib/deck/submission-claims.ts) commits to disk before the check or the Moxfield read starts, and nothing starts if Postgres can't confirm it. Each ID can start one original attempt and, for a paste, one recovery. Postgres stores only the random ID and when each attempt started, [for 24 hours](agents/database.md#deck-submission-ids). Keep IDs out of logs too.

**Clicks.** Only the player follows a [shop link](api/README.md#follow-a-shop-link). Never prefetch, automate or replay it. Count eligible clicks, including repeats. Totals measure neither unique players nor visits. Store the shop, time and optional page and printing. Omit IP addresses, user agents and other visitor identifiers. Before collecting any new click field, review whether it could tie clicks to a person. A failed click write preserves the redirect and sets `clickLost` in the [request log](../apps/api/src/lib/request-log.ts). The mark means Postgres never confirmed the click. If the connection drops just as Postgres stores one, that click is stored and marked. The redirect doesn't wait for the disk, so a Postgres or machine crash can also lose about the last 0.6 seconds of clicks (three times `wal_writer_delay`) without a log mark. If the disk was stalled, it can lose every click since the stall began.

## 7. Production readiness

The [planned production server](agents/server.md) is a Vultr shared CPU server in Dallas with 4 vCPUs and 8 GB RAM. Its real capacity is unmeasured, and recovery targets remain undecided. Estimate $40 a month for the server alone, and count other costs separately. This is a planning estimate, not a quoted price or approval to spend. The [local rehearsal box](agents/server.md#the-rehearsal-box) caps workloads at 4 CPUs and 8 GiB without swap to expose contention and exercise recovery at that size. Its timings [do not reliably predict](agents/server.md#what-the-box-cannot-show) production performance. On a shared host, imports can starve requests and a host failure can stop the API, database, search and imports together.

Before deploying, agree on tolerable downtime, data loss and recovery time. Measure concurrent traffic, imports, snapshot builds and SQL fallback with representative shop counts. Include routing and the client in the cost estimate. Time a restore and measure peak memory and disk space. Before expanding beyond the pilot area, measure shop list sizes and decide how to keep shop details current. Resolve multi-location shops before directing players to specific branches for stock or events.

### Before opening traffic

- **Release.** Promote the exact build tested in isolated staging. Verify [player journeys](agents/journeys.md) against proposed and deployed replies, including their meaning. Block release until clients work through rollout and rollback. Only the maintainer approves new spending, irreversible changes and production releases.
- **Access.** Use key-only SSH, a firewall and automatic updates. Keep Postgres off the public internet. Check proxy logs. Leave the limits per visitor for [deck checks](agents/server.md#per-client-deck-check-limit) and [searches](agents/server.md#per-visitor-search-share) off unless the trusted proxy is the only way in and supplies the verified client address.
- **Monitoring.** Schedule production imports to finish before the [nightly publisher](agents/server.md#the-live-services). Monitor uptime, failed imports, missed deliveries and publication separately. Health can return HTTP 200 even when search is unavailable. A healthy reader can still serve old stock or prices.
- **Recovery.** Verify automatic backups, nightly off-server exports, rollback and a production restore. [Rehearse recovery](agents/server.md#rehearse-a-restore) from a trusted export into a fresh database. Compare saved records, rebuild and publish search, then verify the price, redirect and recorded click on an isolated copy. Keep traffic off on failure. The maintainer reviews backup age, changes since export and time to the first correct visit before approving production.
