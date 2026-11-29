# Local Cardboard — Architecture

| | |
| --- | --- |
| **Status** | Draft. Repository: [Local-Cardboard/localcardboard](https://github.com/Local-Cardboard/localcardboard). Milestones 0–3 (scaffold, shops, card data, prices) and M8 (search, spec #35) are merged, with search deepening (#173). M10 (deepening, spec #187) merged as version 0.5.0 in its build PR (#188). Linear team LCB tracks what comes next, in place of GitHub Issues and milestones. |
| **Owner** | Ronny Huddleston |
| **Last updated** | Nov 29, 2026 (a source's latest stock is the one that arrived last, decision 142) |
| **Next review** | Before M4 (stock) starts, once shops have replied about inventory routes |
| **Related** | [Tulsa pilot shop tracker](https://docs.google.com/spreadsheets/d/1c-D6mdN0dKSTujfvXgBUCg5Zgyxf5a3vSnxLmgZ8GkE/edit) · [Outreach email doc](https://docs.google.com/document/d/1Akeqwilo0qMwb_HbbJJ8WeIVUXJuFF_-adtoXZ-eMDk/edit) |

This document records the architecture of Local Cardboard, the trade-offs behind it, and what is still undecided. It is a design document, not an implementation manual: it says *what* and *why*, and leaves *how* to the code. Update it whenever a decision changes, especially before launch.

## 1. Context and scope

Local Cardboard shows Magic: The Gathering players which local game shops have a given card in stock, then sends them to the shop to buy it. The pilot covers Tulsa-area shops; the design is meant to work nationwide without changes.

**Who uses it**

- **Players** search for a card and see which nearby shops stock it, at what price and condition. No account is needed to search.
- **Shops** supply stock data through a route they agree to, and receive the foot traffic.
- **Ronny** reviews and approves all work. Claude writes all code.

**What it depends on**

- [Scryfall](https://scryfall.com/docs/api) — card data, search syntax, card images.
- MTGJSON — TCGplayer's Market Price for each printing.
- Shop inventory systems (Shopify, Square, Lightspeed, TCGplayer Pro, spreadsheets) — stock.

**Business status:** Local Cardboard LLC is a single-member Oklahoma LLC. The domain localcardboard.com is owned and Cloudflare is already in front of it.

## 2. Goals and non-goals

**Goals**

- Answer "who near me has this card" quickly and accurately.
- Keep searching free and account-free for players (a Scryfall requirement, see §6).
- Add value beyond Scryfall's data: the local stock is the product.
- Keep pilot cost near $30/month.
- Let Claude build the whole system in small, reviewable steps.
- Leave a clean path to an iOS app and to nationwide coverage.

**Non-goals (deliberately out of scope for now)**

- Selling cards on the site. Every purchase happens at the shop.
- Player accounts, wishlists, or any paywall on card data.
- An iOS app during the pilot.
- A managed or highly available database during the pilot.
- Scraping any storefront, including with the shop's permission.
- Real-time stock for every shop. Freshness depends on the route each shop chooses.

## 3. System overview

```mermaid
flowchart LR
    Player([Player]) -->|search, browse| CF[Cloudflare free plan<br/>CDN, SSL, DDoS]
    CF --> Web[Next.js app<br/>TypeScript, React<br/>search, card pages]
    Web --> DB[(PostgreSQL + PostGIS<br/>cards, tags, shops, stock, prices)]
    Import[Import jobs<br/>nightly, TypeScript] --> DB
    Scryfall[(Scryfall bulk data<br/>cards, tags)] --> Import
    MTGJSON[(MTGJSON prices)] --> Import
    Shops[(Shop inventory<br/>Shopify / export / spreadsheet)] --> Import
    Player -.->|card images load directly| Scryfall
    Player -->|buys in person| Shop([Local shop])

    subgraph Vultr["Vultr server, Dallas (size not chosen)"]
        Web
        DB
        Import
    end
```

**How a search works:** the player's request hits Cloudflare, which serves a cached page when it can. Otherwise the Next.js app queries our own Postgres database and renders the result. Nothing waits on Scryfall, MTGJSON or a shop's inventory system at search time; card images are the one thing fetched from Scryfall directly, per their rules.

**How search works** (M8 builds the engine, M5 the first page; [decision 61](adr/0061-search-engine-without-pages.md); terms as in [`GLOSSARY.md`](../GLOSSARY.md)):

- The player types search syntax in the search bar, or advanced search writes it there. The search area (a place and a distance) is set beside the bar, never inside the text, so a shared search carries no location (decisions [73](adr/0073-search-text-holds-the-search.md), [74](adr/0074-search-area-beside-the-text.md)).
- Search reads the text into parts and can write parts back as text. Advanced search, the sort selector and the in-stock switch stand on this (decisions [61](adr/0061-search-engine-without-pages.md), [73](adr/0073-search-text-holds-the-search.md)). The display options module (`src/lib/search/display-options.ts`) reads the display options in effect from the text (the sort and its direction, `prefer:`, `unique:`, whether unstocked cards and extras are shown, and which terms a later one replaces or that sit inside brackets), with no database, for the search engine and, in M5, the page's controls (spec #174). It also sets or clears one display option in the player's own text for the sort selector and the in-stock switch, leaving the rest as typed: setting rewrites the first term for it as `word:value`, removes the others, and takes one inside brackets out to the end. The writer only writes a whole search from its parts.
- Every search word our data can answer works. The rest (`cube:`, `eur`, `tix`, …) are ignored with a warning, and the search still runs ([decision 56](adr/0056-every-answerable-search-word.md)). Search never calls Scryfall ([decision 58](adr/0058-search-never-calls-scryfall.md)).
- Results are one per card, each shown by its representative printing ([decision 69](adr/0069-representative-printing.md)), in Scryfall's name order unless `order:` says otherwise ([decision 70](adr/0070-scryfall-default-order.md)). Extras are hidden unless the search names them ([decision 59](adr/0059-extras-left-out.md)).
- Search and screens read printings through the shown printings module (`src/db/shown-printings.ts`, outside search, beside name folding; spec #187): only shown printings, never one with a content warning ([decision 49](adr/0049-content-warning-printings.md)) or a missing one ([decision 77](adr/0077-missing-printings-left-out-of-search.md)). It gives each card's key, the oracle ID, or for a reversible card whose sides are different cards the printing's own ID ([decision 47](adr/0047-reversible-card-oracle-id.md)), and what a shown printing carries, a search result's display fields with the card's key among them. Market prices are read only through the price module (`src/db/prices.ts`).
- Search, the shop lookup and pages read which shops count from the shops module (`src/db/shops.ts`; spec #187): counted shops are listed shops, inside the search area when there is one, nearest first with an area or else by slug, with a distance only when there's an area (decisions [26](adr/0026-shops-shown-unless-unlisted.md), [74](adr/0074-search-area-beside-the-text.md)). A name narrows them, as `shop:` and the as-you-type list do. It gives them as a subquery for search and as a list for the rest.
- By default, only cards a counted shop has in stock are shown. The rest are counted, and `include:unstocked` shows them (decisions [60](adr/0060-in-stock-only-by-default.md), [74](adr/0074-search-area-beside-the-text.md)). Search reads stock only through the stock module (`src/db/stock.ts`; Stock line, under data storage), which decides which stock lines count. When a search names a finish, a language, a price or a shop, one copy must fit them all (decisions [65](adr/0065-one-copy-must-fit.md), [68](adr/0068-shop-and-shopprice-words.md)).
- Our own search words: `shop:` (a shop's slug or part of its name), `shopprice` and `order:shopprice`, and `include:unstocked` (decisions [68](adr/0068-shop-and-shopprice-words.md), [73](adr/0073-search-text-holds-the-search.md)).
- Function tags and art tags come from Scryfall's tag files, and a tag search includes its child tags ([decision 57](adr/0057-oracle-and-art-tags.md)). Nicknames (`is:fetchland`, `is:commander`, …) are ours, because Scryfall doesn't publish them ([decision 64](adr/0064-nicknames-defined-by-us.md)).
- Search words for glossary terms: `b:` block, `g:` set group, `otag:` function tag, `art:` art tag (the picture), `kw:` keyword ability.
- A search may be up to 1,000 characters, and one still running after 5 seconds is stopped ([decision 71](adr/0071-search-length-and-time-limits.md)).
- The detail is in [`research/scryfall-search.md`](research/scryfall-search.md), the spec (#35) and its tickets.

**How data gets in:** nightly jobs on the same server pull Scryfall's Default Cards bulk file (gzipped JSONL, one card per line, about 76 MB compressed) with its set list and card symbols, Scryfall's Oracle Tags and Art Tags files (function tags and art tags, gzipped JSONL, about 6 MB and 13 MB), MTGJSON's daily TCGplayer prices with the lists linking MTGJSON's card IDs to Scryfall's (about 35 MB from its `csv/` folder), and each shop's stock through its agreed route, then write everything into Postgres.

### Containers

| Container | Technology | Responsibility |
| --- | --- | --- |
| Web app | Next.js (React), TypeScript | Pre-rendered, cached card and shop pages; search with Scryfall's syntax and instant suggestions as you type; "near me" results |
| Database | PostgreSQL with PostGIS | Cards, printings, tags, shops, stock, prices; distance queries; fuzzy name search; Scryfall's nested JSON |
| Import jobs | TypeScript, scheduled on the server | Load Scryfall's cards and tags, MTGJSON's prices and shop stock; match each stock line to its exact Scryfall printing |
| Package manager | Bun for installing, npm for scripts | Bun installs dependencies from `bun.lock`, hard-linked from one cache ([decision 86](adr/0086-bun-installs-dependencies.md)); npm runs `package.json` scripts on Node |
| Database access | Drizzle | Thin typed layer over SQL, chosen because it stays close to raw SQL for PostGIS and the search parser |
| Edge | Cloudflare free plan | CDN caching, SSL, DDoS protection |
| Design | `src/app/globals.css`, `DESIGN.md`, Paper | Executable tokens in `src/app/globals.css` ([decision 131](adr/0131-globals-css-is-token-source-of-truth.md)), status and rules in `DESIGN.md`, and visual workshop sketches in Paper (`01M7VPWFBX6VAVTZSGFEAP44JT`, not part of the running system) |

## 4. Data storage

Three core entities. Full schema lives in the code, not here.

- **Card printing** — one row per paper printing in Scryfall's Default Cards file, keyed by Scryfall ID. Scryfall's whole card object without its prices and purchase links, plus columns for what we look things up by (oracle ID, name, set ID, set code and collector number, language, release date, finishes, TCGplayer product IDs), which Postgres works out from the stored object ([decision 52](adr/0052-generated-lookup-columns.md)). Never deleted: a printing that leaves Scryfall's file gets a "missing since" date. MTGJSON prices attach here.
- **Card set** — Scryfall's set list without digital-only sets: code, name, type, release date, block, parent set, TCGplayer group ID and set symbol, which Postgres works out from the stored set object ([decision 52](adr/0052-generated-lookup-columns.md)). A printing, a digital-only one too, refers to its own set by the set's Scryfall ID; one an import from before decision 145 stored without one goes by its code while only one set has held it. A missing set keeps its code, which a new set may take, and at most one set that isn't missing holds a code, the set a typed code names ([decision 145](adr/0145-a-set-code-names-the-set-scryfall-still-lists.md)).
- **Card name** — a materialized view, `card_name` (`src/db/card-names.ts`): for each card a shown printing stands for, extras left out, a row for each face's name and one for a two-faced card's whole name, folded for matching, with the card's best EDHREC rank. Card-name autocomplete reads it ([decision 135](adr/0135-autocomplete-ranks-by-how-a-name-matches.md)), and the site serves its names at `GET /api/suggest?q=<text>` (`src/db/search/suggest-endpoint.ts`): within 200 ms or with no names, an answer in time marked to be kept for an hour. The Scryfall import refreshes it at the end of its transaction, concurrently, so it stays readable meanwhile; a refresh that fails fails the run ([decision 34](adr/0034-daily-all-or-nothing-scryfall-import.md)). It holds the shown printings and extras rules as they were when its migration built it, so changing either needs a migration building it again, with its indexes.
- **Card symbol** — Scryfall's card symbols ({T}, {W}, {2/G}, …), each with its SVG and English alt text, which Postgres works out from the stored symbol object ([decision 52](adr/0052-generated-lookup-columns.md)).
- **Card price** — the latest TCGplayer Market Price for each printing and finish, from MTGJSON, with its provider, currency and the date MTGJSON gives it. Never deleted: a price that drops out of MTGJSON's file keeps its old date, and screens decide when it's too old to show. No price history is kept.
- **Import run** — one row per import run (one import for one source: the Scryfall card file, MTGJSON's prices, each tag file, the shop file), skipped and failed runs included, with its counts, its peak memory and any error. Runs of the same source wait their turn before looking up the file ([decision 85](adr/0085-import-runs-wait-for-the-same-source.md)). Every import runs through one import run module (`src/db/import-run.ts`; spec #187): the freshness check, staging, one transaction holding the source's snapshot and the success row ([decision 35](adr/0035-stream-into-copy-capped-memory.md)), and a failed run's row with what was read so far ([decision 34](adr/0034-daily-all-or-nothing-scryfall-import.md)). One safety brake (`src/lib/safety-brake.ts`) stops the Scryfall, price and tag imports' runs the same way, inside that transaction, each against limits of its own (decisions [33](adr/0033-never-delete-missing-since.md) for Scryfall, [45](adr/0045-price-safety-brake.md) and [98](adr/0098-price-file-linked-to-no-printing-fails.md) for prices, [72](adr/0072-tag-import-rules.md) for tags). The shop import has none. It deletes no shop, and a shop missing from the file stays as it is. A run changes a shop only as the shop's own entry says, and replaces its stored hours and weekly events with the entry's. What guards that is that the file changes only through PRs (decisions [23](adr/0023-shop-list-in-repository.md), [26](adr/0026-shops-shown-unless-unlisted.md)). A run that leaves a shop without the hours, weekly events or listing it had prints a warning naming each such shop, and loads anyway ([decision 132](adr/0132-shop-import-warns-instead-of-stopping.md)).
- **Shop** — slug, name, address (street, city, state, ZIP), phone, website, geographic point (PostGIS geography), time zone, inventory route, listed flag, weekly opening hours, and the date hours and events were last checked. Public details only; outreach notes and private contacts stay in the shop tracker. The list lives in `data/shops.json` and is loaded by `npm run import:shops`. Which shops count is answered once, in the shops module (above, under search). A shop's schedule (its hours and weekly events) goes through the schedule module (`src/lib/schedule.ts`, no database; spec #187): it says whether the shop is open at a moment and which weekly events fall in the seven days from the shop's today, in the shop's own time zone ([decision 28](adr/0028-shop-hours-and-events.md)), and converts the shop file's form to the stored form and back, so a listed shop's schedule reads back by slug as it was loaded.
- **Weekly event** — a shop's recurring Magic game night: day of week, start time, format (Commander, Modern, Draft, …), optional name, entry fee and note. Other games' nights (Pokémon, Lorcana, …) are not listed. Dated events are M9.
- **Stock line** — one row in the one table every inventory route writes to: shop, card printing, condition, finish, language, quantity or in-stock flag, shop price, last updated, source. Built in M8 so search is written against the real table; M4 fills it ([decision 62](adr/0062-stock-table-built-in-search.md)). One stock module is the only code that writes stock lines: it takes one shop's whole stock from one source (the route or file it came from) at a time and replaces that shop's earlier lines from the source, deleting any the new stock no longer lists and leaving other sources' lines alone, except a line for the same copies (shop, printing, finish, condition and language, the table's key), which the stock that arrived later takes over. Only a stock that arrived after the source's latest one replaces it, an empty one too. A line belongs to the stock that last listed its copies, by arrival time, and is in stock only while that stock is its source's latest, so the stock table ends the same in any order of writing ([decision 142](adr/0142-a-sources-latest-stock-is-the-one-that-arrived-last.md)). Every line written takes the stock's arrival time as its last updated, changed or not ([decision 80](adr/0080-last-updated-is-when-the-shops-stock-arrived.md)), and a line with a count is in stock when the count is above 0. The module also decides which stock lines count: in stock, at a counted shop, on a shown printing. Search reads them only through its narrow summary per printing and shop, and the card page reads a card's lines through it, every field with each shop's slug, name and distance, nearest first, so the two never disagree about who has a card. Made-up stock never reaches the live database ([decision 66](adr/0066-no-test-stock-in-live-database.md)).
- **Tag** — a function tag or art tag from Scryfall's tag files, keyed by Scryfall's tag ID because slugs change, with its slug, label, aliases, description, and parent and child tags. A **tagging** joins a function tag to a card (by oracle ID) or an art tag to an artwork (by illustration ID). Loaded nightly (decisions [57](adr/0057-oracle-and-art-tags.md), [72](adr/0072-tag-import-rules.md)). A tag listed in the repository's hidden-tag file loses its own name and taggings in search; its child tags still count ([decision 63](adr/0063-hidden-tags-file.md)).

Matching rule: every stock line is resolved to an exact Scryfall printing, using TCGplayer product IDs when the shop's inventory system has them and name/set/collector-number matching otherwise. Because every route lands in the same stock table, adding a new import method never changes the rest of the site.

## 5. Stock ingestion

Stock arrives only through a route the shop agrees to. Shop replies to the outreach emails decide which importer is built first.

| Route | How it works | Freshness | Likely fit |
| --- | --- | --- | --- |
| Read-only store access | Shop grants read-only API access to its Shopify, Square or Lightspeed store | Near real time | Trade Routes, Board Wipe, Brick & Board, Chronoforge |
| Scheduled export | Shop's inventory system emails or drops a stock file on a schedule | Daily or weekly | Depends on the shop's inventory system |
| Spreadsheet export | Shop exports a file and sends it | As fresh as the last export | Any shop, including TCGplayer Pro shops |

Each shop's route is recorded as one of `none`, `store_access`, `scheduled_export` or `spreadsheet_export`. Every shop starts at `none`, and its stock is loaded only once the route changes.

Ruled out: reading any storefront or shop website, with or without the shop's permission. Read-only store access means the store system's API, with a key the shop issues. The same rule covers shop details: hours and weekly events come from the shops, or from web-search drafts Ronny confirms, never from reading shop websites, Google Maps or Facebook.

Outreach status and per-shop details live in the [shop tracker](https://docs.google.com/spreadsheets/d/1c-D6mdN0dKSTujfvXgBUCg5Zgyxf5a3vSnxLmgZ8GkE/edit?usp=drivesdk), not here.

## 6. Cross-cutting concerns

**Licensing and data rules** (these shape the product, not just the code)

- Scryfall: card data can't be paywalled; the site must add value beyond repackaging; images can't be cropped, altered, blurred or watermarked, and the artist and copyright line must stay visible; every request needs an accurate User-Agent (file and image downloads too, since Oct 14, 2026) and every API request an Accept header, within rate limits. Ours is stricter: at most one request a second to any Scryfall host from all our processes on the machine together ([decision 139](adr/0139-one-scryfall-request-a-second-from-the-machine.md)). After a 429, Scryfall locks a client out for 30 seconds and doesn't allow retrying through it ([decision 46](adr/0046-http-429-backoff.md)). Checked against Scryfall's docs and data in [`research/scryfall-card-data.md`](research/scryfall-card-data.md). Function tags and art tags are written by Scryfall supporters and moderated by Scryfall, which can't promise they are free of mistakes or abuse. Scryfall asks apps to track tags by ID and to be able to hide one quickly ([decision 63](adr/0063-hidden-tags-file.md); [`research/scryfall-search.md`](research/scryfall-search.md) §5).
- MTGJSON: approved by its developer (reply received Oct 27, 2026) on one condition: the site must credit MTGJSON and TCGplayer in some visible way. Use the [MTGJSON brand assets](https://mtgjson.com/brand-assets/), unaltered and without implying MTGJSON endorses us. MTGJSON's public terms (MIT) make credit optional; ours is the developer's condition. The developer sees no restriction on charging fees but is not a lawyer and guarantees nothing beyond their own data agreements. They ask that we consider supporting the project on [Patreon](https://patreon.com/mtgjson); decide this when the business model is settled (§9).
- Moxfield: checking a deck from its Moxfield link approved by Moxfield's Director of Community (Nov 6, 2026; Ronny agreed in writing from admin@localcardboard.com, the address on our Moxfield account). Moxfield issues us a user-agent for its API on four terms: the API is undocumented and unsupported, so we never ask Moxfield for help with it; Moxfield data on our site is free for every user; at most 1 API call per second, or our server's IP is banned by Moxfield's firewall and the user-agent revoked; the user-agent is kept secret and never shared. Moxfield confirmed that a fee charged to shops for listing their own stock fits these terms, as long as players never pay and checking a deck stays free. So the user-agent is a server secret (environment variable, never in the repo, logs or a browser). Every Moxfield call goes from our server through a transport of its own, on Node's https module with no ALPN, apart from the Scryfall and MTGJSON client ([decision 124](adr/0124-moxfield-node-https-boundary.md)). A gate in each process and a one-row Postgres table keep calls at least 1,100 ms apart and hold a pause across restarts, and no deck is cached ([decision 125](adr/0125-moxfield-postgres-pace-and-monotonic-gate.md)). A player can check a public or an unlisted deck, and only a POST spends a call: the deck list it returns is checked again, without Moxfield, whenever the player changes what counts ([decision 126](adr/0126-moxfield-unlisted-and-post-only.md)). Its cards are found in the printing tables we have, and counted shops are ranked by the copies they cover, then by distance ([decision 127](adr/0127-deck-matching-existing-tables.md)). A pasted deck list stays the fallback when the API changes or refuses ([issue #206](https://github.com/Local-Cardboard/localcardboard/issues/206)). What the API sends is in [`research/moxfield-api.md`](research/moxfield-api.md). The other deck sites still have no agreement, so players paste a deck list from them.
- Wizards of the Coast Fan Content Policy covers card names and images, and constrains any future shop fee. Every page shows its Fan Content notice ([decision 51](adr/0051-fan-content-notice.md)).

**Security** (set up before launch, in its own conversation)

- SSH keys only, firewall, automatic updates, Postgres closed to the internet.
- Shop API credentials stored only on the server, never in the repository.

**Privacy**

- No player accounts, so no player data at rest. "Near me" uses location only for the query, and the search area is never written into the search text, so a shared search carries no location ([decision 74](adr/0074-search-area-beside-the-text.md)).
- Shop locations are public business addresses.
- Analytics tooling, if any, is undecided (see §9).

**Observability and recovery**

- Vultr automatic backups plus a nightly database export copied off the server. The restore procedure should be tested once before launch.
- Uptime monitoring and import-failure alerting are undecided (see §9). Import alerts are planned for M7, starting with "no successful import in 48 hours".

**Delivery**

- Private GitHub repository in the `Local-Cardboard` organization. Work reaches `main` through pull requests.
- GitHub Actions runs tests, builds the site, and deploys to Vultr, keeping memory-heavy Next.js builds off the server.

## 7. Alternatives considered

The options each decision turned down, and why they lost, are in that decision's ADR, under **Considered options**.

## 8. Decision log

Each decision is an ADR in [`adr/`](adr/), one file per decision: decision 4 is `adr/0004-<name>.md`, with its status, date, reason, sources and later changes. [`agents/domain.md`](agents/domain.md) says how to add or change one.

## 9. Open questions

| Question | Blocks | Needed by | Owner |
| --- | --- | --- | --- |
| Which inventory route each pilot shop will use | First importer; milestone order | After Oct 28 outreach replies | Ronny |
| How the business makes money (a small shop fee after the pilot is under consideration; must fit Wizards' Fan Content Policy and keep card data free; MTGJSON's developer sees no restriction on fees, and Moxfield accepts a shop listing fee if players never pay, see §6) and whether to support MTGJSON on Patreon | Nothing in the pilot build | After pilot | Ronny |
| Analytics: whether to run any, and which tool | Privacy section; Cloudflare config | Before launch | Ronny |
| Uptime monitoring and import-failure alerts | Observability section | Before launch | Ronny + Claude |
| Move to TypeScript 7 | Nothing; TS 6 works | Once TS 7.1 is out; typescript-eslint no longer holds it back (decision 95) | Claude |
| Move to Drizzle 1.0 final, and check whether drizzle-kit still drops NOT NULL from a generated column it adds or changes ([decision 52](adr/0052-generated-lookup-columns.md)). If that's fixed, the restoring migrations stop; the schema test stays | Nothing; RC pinned | Once released, in its own small PR | Claude |
| How shop details stay current at scale (confirmation emails, hours from inventory systems, shop self-service) | Growing beyond Tulsa | Before adding shops outside the pilot | Ronny + Claude |
| Host our own copy of Scryfall's card images? For: Scryfall has announced it will ask large apps to (not yet in its docs on Oct 29, 2026); images keep working through Scryfall outages, renames or limits; one domain; players' browsers don't contact Scryfall. Against: about 10–11 GB for `grid` + `thumb` images, a first download of about 220,000 files, and one more nightly job. [Decision 4](adr/0004-scryfall-bulk-files-and-linked-images.md) stands until then; set and card symbols will be copied in M5 ([decision 48](adr/0048-own-copy-of-symbols.md)) | Nothing | Before a wider launch, or sooner if Scryfall makes it a rule | Ronny + Claude |
| How to list a shop with several locations (for now Oinkers Island is one shop, and events at its second address carry a note) | Nothing yet | When a second multi-location shop appears, or before M4 if stock differs by location | Ronny + Claude |

## 10. Risks and technical debt

Ordered by likely impact.

1. **Stock freshness depends on shops.** A spreadsheet route can be days stale, and a stale "in stock" sends a player to a shop for nothing. Mitigation: show "last updated" on every stock line.
2. **Single server.** Site, database and imports share one box. An import spike or a crash takes everything down. Accepted for the pilot; see §11.
3. **Fee legality rests on our own reading.** MTGJSON's developer sees no restriction on charging shops, but says so as a non-lawyer. Any shop fee still needs a check against Wizards' Fan Content Policy and TCGplayer's terms.
4. **Memory may be tight** with Postgres, Next.js and imports resident: the first plan was 4 GB, and the size is now open ([decision 3](adr/0003-one-vultr-server-in-dallas.md)). Mitigation: builds run on GitHub Actions; every import run records its peak memory in the run log, so a creep shows early; server resizes without a rebuild.
5. **Dependence on Scryfall's rules.** A rule change could affect images or data use. Scryfall's Terms of Service also say "You may not use Scryfall to sell, offer, advertise, or trade any products or services, including Magic cards"; we didn't ask, because the site sells nothing to players ([decision 50](adr/0050-scryfall-terms-not-asked.md)). Mitigation: all data lives in our database; only card images are loaded live; imports check the shape of what they receive and fail loudly on a format change ([decision 39](adr/0039-shape-checks-and-odd-records.md)).
6. **Community tags can be wrong or vandalised.** Function tags and art tags are written by Scryfall supporters; Scryfall moderates them but promises nothing. Mitigation: a bad tag is hidden by its ID through a PR ([decision 63](adr/0063-hidden-tags-file.md)).
7. **Scryfall's Jan 1, 2027 image change.** The `small`, `large`, `border_crop` and `art_crop` JPEGs go away, `normal` becomes `jpeg`, and PNGs can no longer be hotlinked. Screens must use the WebP `thumb`, `grid` and `display` images. Mitigation: the Scryfall import's shape check covers those three links, on the card or on each face, so a printing that loses one is an odd record and a change across the whole file fails the run ([decision 39](adr/0039-shape-checks-and-odd-records.md)).
8. **MTGJSON's `csv/` folder isn't on its downloads page.** The price import depends on it ([decision 43](adr/0043-mtgjson-csv-folder-nightly.md)). If it moves, the job fails loudly and prices go stale until it's fixed; M7's "prices more than 3 days old" alert reports it.
9. **Moxfield's API is undocumented and can change or be withdrawn without notice**, and going over 1 call a second bans our server's IP. Mitigation: every Moxfield call waits for one gate and one Postgres row (decision 125); a check that fails tells the player to paste the deck list instead.
10. **Hosting and pricing figures** in this doc were checked Oct 27, 2026 and will drift.

## 11. Cost and scale-up path

Pilot cost for the first plan's size, checked Oct 27, 2026 ([Vultr pricing](https://www.vultr.com/pricing/)). The size is open since Nov 21, 2026 ([decision 3](adr/0003-one-vultr-server-in-dallas.md)), so the server's line and the total change with it:

| Item | Cost / month |
| --- | --- |
| Vultr High Performance, 2 vCPU / 4 GB / 100 GB NVMe, Dallas | $24.00 |
| Vultr automatic backups (20%) | $4.80 |
| Cloudflare free plan | $0 |
| Domain (already owned) | paid |
| **Total** | **about $28.80** |

Each step below is taken only when testing or traffic calls for it, cheapest first:

1. Resize the server (next size: 4 vCPU / 8 GB, $48/mo).
2. Cache more pages at Cloudflare so most visits never reach the server.
3. Move Postgres to its own server or Vultr managed Postgres ($30/mo for 2 GB, $50 with standby).
4. Add database read replicas or more app servers behind a load balancer ($10/mo).

Nationwide coverage doesn't change the design: Dallas with Cloudflare serves the US, and shop locations support "near me" from day one.

## 12. Glossary

Terms are defined in [`GLOSSARY.md`](../GLOSSARY.md) at the repository root.

## Sources

- [Vultr pricing](https://www.vultr.com/pricing/)
- [Vercel pricing](https://vercel.com/pricing) · [Vercel fair use](https://vercel.com/docs/limits/fair-use-guidelines)
- [Scryfall API rules](https://scryfall.com/docs/api) · [Scryfall bulk data](https://api.scryfall.com/bulk-data) · research notes in [`research/scryfall-card-data.md`](research/scryfall-card-data.md) and [`research/scryfall-search.md`](research/scryfall-search.md)
- [MTGJSON](https://mtgjson.com) · [MTGJSON brand assets](https://mtgjson.com/brand-assets/) · research notes in [`research/mtgjson-prices.md`](research/mtgjson-prices.md)
