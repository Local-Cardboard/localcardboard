# Local Cardboard architecture

| | |
| --- | --- |
| **Status** | Pilot in development. See the [backend review](backend-review.md) for verified player journeys and proposed work. Linear team LCB tracks the work. |
| **Owner** | Ronny Huddleston |
| **Last updated** | Dec 12, 2026 |
| **Next review** | Before connecting the first agreed inventory route |
| **Related** | [Tulsa pilot shop tracker](https://docs.google.com/spreadsheets/d/1c-D6mdN0dKSTujfvXgBUCg5Zgyxf5a3vSnxLmgZ8GkE/edit) |

## 1. Context and scope

Local Cardboard helps Magic players find a card at a local game shop and sends them to the shop to buy it. The pilot covers the Tulsa area. This repository holds the Next.js API, PostgreSQL with PostGIS, imports and the Rust search daemon. The player-facing UI lives in a separate repository.

- **Players** can search without an account. Search gives each counted shop's lowest matching shop price. [Card details](api/cards.md) show copies of the selected printing by shop, with condition and shop price.
- **Shops** supply stock through a route they agree to, and get the foot traffic.
- **Ronny** reviews and approves all work.

It depends on Scryfall for card data, search syntax and card images, on MTGJSON for TCGplayer's Market Price, and on each shop's inventory system for stock. Local Cardboard LLC, a single-member Oklahoma LLC, owns localcardboard.com, with Cloudflare in front of it.

## 2. Goals and non-goals

**Goals**

- Answer "who near me has this card" quickly and accurately.
- Keep searching free and account-free for players, as Scryfall requires (§5).
- Add value beyond Scryfall's data. The local stock is the product.
- Keep the pilot near $30 a month.
- Build in small, reviewable steps.
- Leave a clean path to an iOS app and to nationwide coverage.

**Non-goals for now**

- Selling cards on the site. Every purchase happens at the shop.
- Player accounts, wishlists, or any paywall on card data.
- An iOS app during the pilot.
- A managed or highly available database during the pilot.
- Scraping any storefront, even with the shop's permission.
- Real-time stock for every shop. Freshness depends on each shop's route.

## 3. System overview

This diagram shows the backend as built. The UI and the shop's website sit outside this repository.

```mermaid
flowchart LR
    UI[Player-facing UI] --> API
    subgraph Backend
        API[Next.js API] -->|search and suggestions when enabled| Daemon[Rust search daemon]
        API -->|cards, shops, links, deck checks and SQL search| DB[(Postgres and PostGIS)]
        Import[Import commands] --> DB
        DB -->|publish after commit| Snapshot[Snapshot file]
        Snapshot -->|start or reload| Daemon
    end
    Sources[Card data, tags and market prices] --> Import
    Files[Shop and stock files] --> Import
    API -->|deck link only| Moxfield
    API -->|redirect via the browser| Website[Shop website]
```

| HTTP route | What it returns | Where the answer comes from |
| --- | --- | --- |
| [`GET /api/suggest`](../src/db/search/suggest-endpoint.ts) | Names, faces and card keys, or a signal that the text is search syntax | Daemon or Postgres |
| [`GET /api/search`](../src/db/search/search-endpoint.ts) | Results, representative printings, shop prices, counts and warnings | Daemon or Postgres |
| [`GET /api/cards/{cardKey}` and `GET /api/printings/{printingId}`](api/cards.md) | One printing, its faces, market prices and stock by shop, coverage and a page of shown printings. The card route also checks a shop price against current copies. | Postgres |
| [`GET /api/shops`](../src/db/shops-endpoint.ts) | Counted shops, contact details, schedules, open now, events this week and shop links | Postgres and the shop's local time |
| [`POST /api/deck`](../src/lib/deck/deck-endpoint.ts) | Matched entries, shops ranked by copies covered, stock lines taken and subtotals | A pasted deck list or one Moxfield read, then Postgres |
| [`GET /api/go` and `HEAD`](../src/db/go-endpoint.ts) | A redirect to a listed shop's website. Eligible GETs also record a click. | Postgres |
| [`GET /api/health`](../src/lib/health/health-endpoint.ts) | Whether Postgres answers and the daemon serves the published generation | Database reads and a daemon stats request |

**Search.** Postgres owns the data. With `LCB_SEARCH_SOCKET` set, searches and suggestions check the published revision in Postgres and ask the daemon for that generation. If the daemon is stale, unreachable or busy, Postgres takes over by default. With `LCB_SEARCH_FALLBACK=off` the site returns 503 instead. See the proposed change to [decision 159](adr/0159-rust-search-daemon.md).

**Freshness.** A configured import [publishes](agents/database.md#refresh-search-after-an-import) after commit. A shop or stock refresh can use a verified snapshot. Full builds wait for a quiet window by default. Health reports a reachable daemon as `stale` during a pending or unverified revision. Its five-second cache never decides which path answers a request.

**Imports.** The [card](../src/imports/scryfall.ts), [tag](../src/imports/tags.ts), [market price](../src/imports/prices.ts), [shop](../src/imports/shops.ts) and [stock](../src/imports/stock.ts) commands share [runImport](../src/db/import-run.ts). It serializes runs for the same source and commits the changes with the run record. A failed run rolls back its changes and logs the failure separately.

**External requests.** Search uses local data ([decision 58](adr/0058-search-never-calls-scryfall.md)). The plan for card images is to link directly to Scryfall ([decision 4](adr/0004-scryfall-bulk-files-and-linked-images.md)). The [development asset server](../src/tools/dev-assets-server.ts) runs separately on loopback. Its printing, image and ruling routes are development tools.

**Deployment.** [GitHub Actions](../.github/workflows/) builds and tests the app. Its nightly import uses a disposable database for search checks. The [rehearsal box](agents/server.md) runs locally. Deployment behind Cloudflare on Vultr and scheduled production imports are planned work.

## 4. Stock ingestion (M4)

[`npm run import:stock`](../src/imports/stock.ts) loads one shop's [JSON file](../src/lib/stock-file.ts) by hand. Each line already needs a Scryfall printing ID. The file's modified time supplies last updated ([decision 163](adr/0163-a-stock-arrivals-time-is-its-files-modified-time.md)). The [stock module](../src/db/stock.ts) applies a whole arrival per shop and source. An accepted empty file [withdraws the source's previous lines](adr/0142-a-sources-latest-stock-is-the-one-that-arrived-last.md). It also [clears `noStockYet`](adr/0162-listed-shops-with-no-stock-arrival-are-marked.md). A refused first arrival leaves that mark in place.

The pilot will take real stock only through a route the shop agrees to. Shop replies decide which route to connect first.

| Route | How it works | Freshness | Likely fit |
| --- | --- | --- | --- |
| Read-only store access | The shop grants read-only API access to its Shopify, Square or Lightspeed store | Near real time | Trade Routes, Board Wipe, Brick & Board, Chronoforge |
| Scheduled export | The shop's inventory system emails or drops a stock file on a schedule | Daily or weekly | Depends on the inventory system |
| Spreadsheet export | The shop exports a file and sends it | As fresh as the last export | Any shop, TCGplayer Pro shops included |

Each planned route will match the shop's records to exact printings before calling the same stock module ([decision 7](adr/0007-one-stock-table.md)). The proposed lookup uses a TCGplayer product ID when present, otherwise name, set and collector number. The current file reader expects that work to be done already.

Reading a storefront or shop website is ruled out, with or without the shop's permission. Read-only store access means the store system's API, with a key the shop issues. Shop hours and weekly events come from the shops, or from web-search drafts Ronny confirms, never from shop websites, Google Maps or Facebook.

## 5. Licensing and data terms

[`data/source-terms.json`](../data/source-terms.json) lists where each source's terms are, the date they were last read and what changed. It names each approver by role and never by name.

- **Scryfall.** Card data can't be paywalled, and the site must add value beyond repackaging it. Images are never cropped, altered, blurred or watermarked, and keep the artist and copyright line. Every request carries an accurate User-Agent, downloads too since Oct 14, 2026, and the whole machine sends at most one request a second ([decision 139](adr/0139-one-scryfall-request-a-second-from-the-machine.md)). Community tags are tracked by ID so a bad one hides quickly ([decision 57](adr/0057-oracle-and-art-tags.md)).
- **MTGJSON.** Its developer approved our use (Oct 19, 2026) on one condition: the site credits MTGJSON and TCGplayer visibly, with the [brand assets](https://mtgjson.com/brand-assets/) unaltered and no implied endorsement. The developer, not a lawyer, sees no restriction on fees, and asked us to consider their [Patreon](https://patreon.com/mtgjson).
- **Moxfield.** Its Director of Community approved checking a deck from its Moxfield link (Nov 6, 2026) on four terms. We never ask Moxfield for help with the undocumented API. Moxfield data stays free for every player. We send at most 1 call a second, or Moxfield bans our IP. The user-agent it issued stays a server secret. A shop listing fee fits, as long as players never pay (decisions [124](adr/0124-moxfield-node-https-boundary.md)–[127](adr/0127-deck-matching-existing-tables.md)). Other deck sites have no agreement, so players paste a deck list.
- **Wizards of the Coast.** The Fan Content Policy covers card names and images and constrains any future shop fee. Every page's footer shows the Fan Content notice, word for word: "Local Cardboard is unofficial Fan Content permitted under the Fan Content Policy. Not approved/endorsed by Wizards. Portions of the materials used are property of Wizards of the Coast. ©Wizards of the Coast LLC."

## 6. Security, privacy and recovery

**Security**, set up before launch: SSH keys only, a firewall, automatic updates, and Postgres closed to the internet. Shop API credentials live only on the server.

**Privacy.** The search area travels separately from the search text so a shared search carries no location ([decision 73](adr/0073-search-text-holds-the-search.md)). The [request log](../src/lib/request-log.ts) keeps the time, route, status, duration and whether the answer was late. If an eligible click write fails or stores no row, the player still gets the redirect and the log adds `clickLost: true`. Search and shop URLs can contain coordinates. Check proxy logs before launch. Deck lists and Moxfield links travel in a POST body. A click keeps the shop, time, printing and page ([decision 161](adr/0161-clicks-counted-by-our-own-redirect.md)).

**Recovery.** The [rehearsal](agents/server.md#rehearse-a-restore) restores a trusted export to a new database inside the box. The operator compares the saved records, rebuilds search and checks the public trip through the counted shop link. Ronny reviews the backup age, later changes and time to the first correct visit before any traffic switch.

Vultr automatic backups, nightly off-server exports and a production restore test remain launch work.

## 7. Decisions

[Find decisions by task](adr/README.md). Each entry links the reasons for the choice to the code, tests or policy that apply today.

## 8. Cost and scale-up path

The [rehearsal box](agents/server.md) uses the pilot target of 2 CPUs and 4 GB. [Decision 3](adr/0003-one-vultr-server-in-dallas.md) records the original hosting trade-off. The estimates below use [Vultr pricing](https://www.vultr.com/pricing/) checked Oct 27, 2026.

| Item | Cost / month |
| --- | --- |
| Vultr High Performance, 2 vCPU / 4 GB / 100 GB NVMe, Dallas | $24.00 |
| Vultr automatic backups (20%) | $4.80 |
| Cloudflare free plan | $0 |
| Domain (already owned) | paid |
| **Total** | **about $28.80** |

The site defaults to [eleven Postgres connections](../src/db/client.ts). Deck checks, searches and name suggestions each get two. Card details, shop links, shop lists, Moxfield pacing and health checks each get one. A shop link has one second for the lookup and click together. The deck line holds 16 requests. When full, it returns busy before reading the body. [Decision 164](adr/0164-each-heavy-kind-of-request-gets-a-pool-of-its-own.md) records the load tests and remaining limits.

Scale up only when testing or traffic calls for it, cheapest first:

1. Resize the server (next size: 4 vCPU / 8 GB, $48 a month).
2. Cache more pages at Cloudflare so most visits never reach the server.
3. Move Postgres to its own server or Vultr managed Postgres ($30 a month for 2 GB, $50 with standby).
4. Add read replicas or more app servers behind a load balancer ($10 a month).

Shop locations already support distance searches. Before expanding beyond Tulsa, measure searches with more counted shops and test how much data the shop list returns.

## 9. Open questions

| Question | Blocks | Needed by | Owner |
| --- | --- | --- | --- |
| Which inventory route each pilot shop will use | First shop integration | After the outreach replies | Ronny |
| How the business makes money (maybe a small shop fee that keeps card data free), and whether to support MTGJSON on Patreon | Nothing in the pilot | After the pilot | Ronny |
| Uptime monitoring and import-failure alerts (M7) | Recovery | Before launch | Ronny |
| Move to TypeScript 7 (decision 95) and Drizzle 1.0 final ([decision 52](adr/0052-generated-lookup-columns.md)) | Nothing | Once each is released | Agents |
| How shop details stay current at scale | Growing beyond Tulsa | Before adding shops outside the pilot | Ronny |
| Host our own copy of Scryfall's card images (about 10–11 GB)? Scryfall has said it will ask large apps to (decision 4) | Nothing | Before a wider launch, or when Scryfall makes it a rule | Ronny |
| How to list a shop with several locations (Oinkers Island is one shop for now) | Accurate directions to events at another address | Before recommending a trip to an event or showing stock by location | Ronny |

## 10. Risks

Ordered by likely impact.

1. **A player may make a wasted trip.** Check both when the shop last supplied stock and whether search has loaded it. A deck check shows last updated on each line it uses. The search summary gives the lowest shop price without that time.
2. **One server.** An import spike or a crash takes the site, database and imports down together. Accepted for the pilot (§8).
3. **Fee legality rests on our own reading.** A shop fee still needs a check against the Fan Content Policy and TCGplayer's terms.
4. **Memory may be tight** with Postgres, the backend server and imports on one server ([decision 3](adr/0003-one-vultr-server-in-dallas.md)). Builds run on GitHub Actions, each import run records its peak memory, and the server resizes without a rebuild.
5. **Scryfall's rules can change.** Its terms say "You may not use Scryfall to sell, offer, advertise, or trade any products or services, including Magic cards". The site sells nothing to players. Imports fail loudly on a format change ([decision 39](adr/0039-shape-checks-and-odd-records.md)).
6. **Community tags can be wrong or vandalised.** Hide a bad tag by its ID.
7. **Scryfall's Jan 1, 2027 image change** drops the JPEG sizes and PNG hotlinking. Picture links use the WebP `thumb`, `grid` and `display` images.
8. **MTGJSON's `csv/` folder isn't on its downloads page** ([decision 43](adr/0043-mtgjson-csv-folder-nightly.md)). If it moves, prices go stale until M7's alert reports it.
9. **Moxfield's API can change or vanish** without notice. A failed check tells the player to paste the deck list.
10. **Hosting and pricing figures** were checked Oct 27, 2026 and will drift.

Terms are defined in [`GLOSSARY.md`](../GLOSSARY.md).
