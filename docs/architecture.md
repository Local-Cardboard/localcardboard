# Local Cardboard architecture

| | |
| --- | --- |
| **Status** | Draft. Milestones 0–3 (scaffold, shops, card data, prices), M8 (search) and M10 (deepening) are merged. Linear team LCB tracks what comes next. |
| **Owner** | Ronny Huddleston |
| **Last updated** | Dec 9, 2026 |
| **Next review** | Before M4 (stock) starts, once shops have replied about inventory routes |
| **Related** | [Tulsa pilot shop tracker](https://docs.google.com/spreadsheets/d/1c-D6mdN0dKSTujfvXgBUCg5Zgyxf5a3vSnxLmgZ8GkE/edit) |

## 1. Context and scope

Local Cardboard shows Magic: The Gathering players which local game shops have a card in stock, then sends them to the shop to buy it. The pilot covers Tulsa-area shops, and the architecture works nationwide without changes. This repository holds the backend: PostgreSQL + PostGIS, imports, card search, deck checking, the Rust search daemon, and the Next.js API host (`/api/suggest`). The player-facing UI lives in a separate repository.

- **Players** search for a card and see which counted shops stock it, at what price and condition. Searching needs no account.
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

```mermaid
flowchart LR
    Player([Player]) -->|search, browse| CF[Cloudflare free plan<br/>CDN, SSL, DDoS]
    CF --> UI[UI app<br/>separate repository]
    UI --> API[Backend server<br/>search, deck check, /api/suggest]
    API -->|search, autocomplete| Searchd[Rust search daemon<br/>mmap snapshot, Unix socket]
    API -->|fallback, stock, deck check| DB[(PostgreSQL + PostGIS<br/>cards, tags, shops, stock, prices)]
    Import[Nightly import jobs] --> DB
    Import -->|npm run searchd:snapshot| Searchd
    Scryfall[(Scryfall bulk data<br/>cards, tags)] --> Import
    MTGJSON[(MTGJSON prices)] --> Import
    Shops[(Shop inventory<br/>Shopify / export / spreadsheet)] --> Import
    Player -.->|card images load directly| Scryfall
    Player -->|buys in person| Shop([Local shop])

    subgraph Vultr["Vultr server, Dallas (size not chosen)"]
        API
        Searchd
        DB
        Import
    end
```

The player-facing UI lives in a separate repository. This repository provides the backend server, database, imports, and search engine. Search and name suggestions can route to a local Rust search daemon instead of Postgres, which reads a memory-mapped snapshot of Postgres ([decision 159](adr/0159-rust-search-daemon.md)). It runs the 235 benchmark searches in 528 ms end to end (407 ms inside the daemon) where Postgres takes 45.5 s, serves 3,241 raw searches a second across 64 clients, and peaks at 78.9 MiB RSS. `LCB_SEARCH_SOCKET` enables it. When unset, Postgres answers everything. When the daemon cannot answer, Postgres falls back unless `LCB_SEARCH_FALLBACK` is `off`. A full snapshot build takes 8.8 s, a stock-only update takes 0.16 s, and the daemon swaps snapshots without a restart. Nothing waits on Scryfall, MTGJSON or a shop at search time, and search never calls Scryfall ([decision 58](adr/0058-search-never-calls-scryfall.md)). Card images are the one thing a browser loads from Scryfall, per its rules ([decision 4](adr/0004-scryfall-bulk-files-and-linked-images.md)). The search area sits beside the search text, never inside it, so a shared search carries no location ([decision 73](adr/0073-search-text-holds-the-search.md)).

GitHub Actions builds and deploys, which keeps builds off the server.

## 4. Stock ingestion (M4)

Stock arrives only through a route the shop agrees to. Shop replies to the outreach emails decide which importer comes first.

| Route | How it works | Freshness | Likely fit |
| --- | --- | --- | --- |
| Read-only store access | The shop grants read-only API access to its Shopify, Square or Lightspeed store | Near real time | Trade Routes, Board Wipe, Brick & Board, Chronoforge |
| Scheduled export | The shop's inventory system emails or drops a stock file on a schedule | Daily or weekly | Depends on the inventory system |
| Spreadsheet export | The shop exports a file and sends it | As fresh as the last export | Any shop, TCGplayer Pro shops included |

Every route writes the one stock table through the stock module, `src/db/stock.ts` ([decision 7](adr/0007-one-stock-table.md)), and every stock line resolves to an exact Scryfall printing, by TCGplayer product ID when the shop's system has one and by name, set and collector number otherwise. A new route never changes the rest of the site.

Reading a storefront or shop website is ruled out, with or without the shop's permission. Read-only store access means the store system's API, with a key the shop issues. Shop hours and weekly events come from the shops, or from web-search drafts Ronny confirms, never from shop websites, Google Maps or Facebook.

## 5. Licensing and data terms

[`data/source-terms.json`](../data/source-terms.json) lists where each source's terms are, the date they were last read and what changed. It names each approver by role and never by name.

- **Scryfall.** Card data can't be paywalled, and the site must add value beyond repackaging it. Images are never cropped, altered, blurred or watermarked, and keep the artist and copyright line. Every request carries an accurate User-Agent, downloads too since Oct 14, 2026, and the whole machine sends at most one request a second ([decision 139](adr/0139-one-scryfall-request-a-second-from-the-machine.md)). Community tags are tracked by ID so a bad one hides quickly ([decision 57](adr/0057-oracle-and-art-tags.md)).
- **MTGJSON.** Its developer approved our use (Oct 19, 2026) on one condition: the site credits MTGJSON and TCGplayer visibly, with the [brand assets](https://mtgjson.com/brand-assets/) unaltered and no implied endorsement. The developer, not a lawyer, sees no restriction on fees, and asked us to consider their [Patreon](https://patreon.com/mtgjson).
- **Moxfield.** Its Director of Community approved checking a deck from its Moxfield link (Nov 6, 2026) on four terms. We never ask Moxfield for help with the undocumented API. Moxfield data stays free for every player. We send at most 1 call a second, or Moxfield bans our IP. The user-agent it issued stays a server secret. A shop listing fee fits, as long as players never pay (decisions [124](adr/0124-moxfield-node-https-boundary.md)–[127](adr/0127-deck-matching-existing-tables.md)). Other deck sites have no agreement, so players paste a deck list.
- **Wizards of the Coast.** The Fan Content Policy covers card names and images and constrains any future shop fee. Every page's footer shows the Fan Content notice, word for word: "Local Cardboard is unofficial Fan Content permitted under the Fan Content Policy. Not approved/endorsed by Wizards. Portions of the materials used are property of Wizards of the Coast. ©Wizards of the Coast LLC."

## 6. Security, privacy and recovery

**Security**, set up before launch: SSH keys only, a firewall, automatic updates, and Postgres closed to the internet. Shop API credentials live only on the server.

**Privacy.** No player accounts, so no player data at rest. "Near me" uses location only for the query. Shop locations are public business addresses. A click on a shop link keeps the shop, the time, the printing and the page, never an address or a user agent ([decision 161](adr/0161-clicks-counted-by-our-own-redirect.md)).

**Recovery.** Vultr automatic backups plus a nightly database export copied off the server. Test the restore once before launch.

## 7. Decisions

Each [decision record](adr/) explains a choice and why it matters.

## 8. Cost and scale-up path

Pilot cost for the first plan's size, checked Oct 27, 2026 ([Vultr pricing](https://www.vultr.com/pricing/)). The size is open since Nov 21, 2026 ([decision 3](adr/0003-one-vultr-server-in-dallas.md)).

| Item | Cost / month |
| --- | --- |
| Vultr High Performance, 2 vCPU / 4 GB / 100 GB NVMe, Dallas | $24.00 |
| Vultr automatic backups (20%) | $4.80 |
| Cloudflare free plan | $0 |
| Domain (already owned) | paid |
| **Total** | **about $28.80** |

On this size, Postgres CPU is the limit. Deck checks, searches and name suggestions each get 2 connections. Shop links, shop lists, Moxfield pacing and health checks each get 1 by default. A shop link has 1 s to forward the player. It can start even when shop lists are waiting. The site can also share a Moxfield pause while both deck connections are busy ([decision 164](adr/0164-each-heavy-kind-of-request-gets-a-pool-of-its-own.md)).

Scale up only when testing or traffic calls for it, cheapest first:

1. Resize the server (next size: 4 vCPU / 8 GB, $48 a month).
2. Cache more pages at Cloudflare so most visits never reach the server.
3. Move Postgres to its own server or Vultr managed Postgres ($30 a month for 2 GB, $50 with standby).
4. Add read replicas or more app servers behind a load balancer ($10 a month).

Nationwide coverage doesn't change the design. Dallas with Cloudflare serves the US, and shop locations support "near me" from day one.

## 9. Open questions

| Question | Blocks | Needed by | Owner |
| --- | --- | --- | --- |
| Which inventory route each pilot shop will use | First importer; milestone order | After the outreach replies | Ronny |
| How the business makes money (maybe a small shop fee that keeps card data free), and whether to support MTGJSON on Patreon | Nothing in the pilot | After the pilot | Ronny |
| Uptime monitoring and import-failure alerts (M7) | Recovery | Before launch | Ronny |
| Move to TypeScript 7 (decision 95) and Drizzle 1.0 final ([decision 52](adr/0052-generated-lookup-columns.md)) | Nothing | Once each is released | Agents |
| How shop details stay current at scale | Growing beyond Tulsa | Before adding shops outside the pilot | Ronny |
| Host our own copy of Scryfall's card images (about 10–11 GB)? Scryfall has said it will ask large apps to (decision 4) | Nothing | Before a wider launch, or when Scryfall makes it a rule | Ronny |
| How to list a shop with several locations (Oinkers Island is one shop for now) | Nothing yet | A second multi-location shop, or M4 if stock differs by location | Ronny |

## 10. Risks

Ordered by likely impact.

1. **Stock freshness depends on shops.** A stale "in stock" sends a player to a shop for nothing, so every stock line shows when it was last updated.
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
