# Local Cardboard — Architecture

| | |
| --- | --- |
| **Status** | Draft. Repository: [healingpro/localcardboard](https://github.com/healingpro/localcardboard). Milestones 0–3 (scaffold, shops, card data, prices) are merged. M8 (search) is planned: spec #35, tickets #36–#50. GitHub Issues and milestones track what comes next. |
| **Owner** | Ronny Huddleston |
| **Last updated** | Oct 29, 2026 (M8 search plan, #23: decisions 55–76, 19 widened, 49 narrowed; milestone names: decision 75) |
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

    subgraph Vultr["Vultr server, Dallas (2 vCPU / 4 GB)"]
        Web
        DB
        Import
    end
```

**How a search works:** the player's request hits Cloudflare, which serves a cached page when it can. Otherwise the Next.js app queries our own Postgres database and renders the result. Nothing waits on Scryfall, MTGJSON or a shop's inventory system at search time; card images are the one thing fetched from Scryfall directly, per their rules.

**How search works** (M8 builds the engine, M5 the first page; decision 61; terms as in [`GLOSSARY.md`](../GLOSSARY.md)):

- The player types search syntax in the search bar, or advanced search writes it there. The search area (a place and a distance) is set beside the bar, never inside the text, so a shared search carries no location (decisions 73, 74).
- Search reads the text into parts and can write parts back as text. Advanced search, the sort selector and the in-stock switch stand on this (decisions 61, 73).
- Every search word our data can answer works. The rest (`cube:`, `eur`, `tix`, …) are ignored with a warning, and the search still runs (decision 56). Search never calls Scryfall (decision 58).
- Results are one per card, each shown by its representative printing (decision 69), in Scryfall's name order unless `order:` says otherwise (decision 70). Extras are hidden unless the search names them (decision 59), and so are printings with a content warning (decision 49). Missing printings never show (decision 77).
- By default, only cards a listed shop inside the search area has in stock are shown. The rest are counted, and `include:unstocked` shows them (decisions 60, 74). When a search names a finish, a language, a price or a shop, one copy must fit them all (decisions 65, 68).
- Our own search words: `shop:` (a shop's slug or part of its name), `shopprice` and `order:shopprice`, and `include:unstocked` (decisions 68, 73).
- Function tags and art tags come from Scryfall's tag files, and a tag search includes its child tags (decision 57). Nicknames (`is:fetchland`, `is:commander`, …) are ours, because Scryfall doesn't publish them (decision 64).
- Search words for glossary terms: `b:` block, `g:` set group, `otag:` function tag, `art:` art tag (the picture), `kw:` keyword ability.
- A search may be up to 1,000 characters, and one still running after 5 seconds is stopped (decision 71).
- The detail is in [`research/scryfall-search.md`](research/scryfall-search.md), the spec (#35) and its tickets.

**How data gets in:** nightly jobs on the same server pull Scryfall's Default Cards bulk file (gzipped JSONL, one card per line, about 76 MB compressed) with its set list and card symbols, Scryfall's Oracle Tags and Art Tags files (function tags and art tags, gzipped JSONL, about 6 MB and 13 MB), MTGJSON's daily TCGplayer prices with the lists linking MTGJSON's card IDs to Scryfall's (about 35 MB from its `csv/` folder), and each shop's stock through its agreed route, then write everything into Postgres.

### Containers

| Container | Technology | Responsibility |
| --- | --- | --- |
| Web app | Next.js (React), TypeScript | Pre-rendered, cached card and shop pages; search with Scryfall's syntax and instant suggestions as you type; "near me" results |
| Database | PostgreSQL with PostGIS | Cards, printings, tags, shops, stock, prices; distance queries; fuzzy name search; Scryfall's nested JSON |
| Import jobs | TypeScript, scheduled on the server | Load Scryfall's cards and tags, MTGJSON's prices and shop stock; match each stock line to its exact Scryfall printing |
| Package manager | npm | Installs dependencies and runs `package.json` scripts; ships with Node |
| Database access | Drizzle | Thin typed layer over SQL, chosen because it stays close to raw SQL for PostGIS and the search parser |
| Edge | Cloudflare free plan | CDN caching, SSL, DDoS protection |
| Design | Paper | Screens and layouts (not part of the running system) |

## 4. Data storage

Three core entities. Full schema lives in the code, not here.

- **Card printing** — one row per paper printing in Scryfall's Default Cards file, keyed by Scryfall ID. Scryfall's whole card object without its prices and purchase links, plus columns for what we look things up by (oracle ID, name, set code and collector number, language, release date, finishes, TCGplayer product IDs), which Postgres works out from the stored object (decision 52). Never deleted: a printing that leaves Scryfall's file gets a "missing since" date. MTGJSON prices attach here.
- **Card set** — Scryfall's set list without digital-only sets: code, name, type, release date, block, parent set, TCGplayer group ID and set symbol, which Postgres works out from the stored set object (decision 52). Printings refer to sets by code.
- **Card symbol** — Scryfall's card symbols ({T}, {W}, {2/G}, …), each with its SVG and English alt text, which Postgres works out from the stored symbol object (decision 52).
- **Card price** — the latest TCGplayer Market Price for each printing and finish, from MTGJSON, with its provider, currency and the date MTGJSON gives it. Never deleted: a price that drops out of MTGJSON's file keeps its old date, and screens decide when it's too old to show. No price history is kept.
- **Import run** — one row per run of any import job, including skipped and failed runs, with its counts and any error.
- **Shop** — slug, name, address (street, city, state, ZIP), phone, website, geographic point (PostGIS geography), time zone, inventory route, listed flag, weekly opening hours, and the date hours and events were last checked. Public details only; outreach notes and private contacts stay in the shop tracker. The list lives in `data/shops.json` and is loaded by `npm run import:shops`.
- **Weekly event** — a shop's recurring Magic game night: day of week, start time, format (Commander, Modern, Draft, …), optional name, entry fee and note. Other games' nights (Pokémon, Lorcana, …) are not listed. Dated events are M9.
- **Stock line** — one row in the one table every inventory route writes to: shop, card printing, condition, finish, language, quantity or in-stock flag, shop price, last updated, source. Built in M8 so search is written against the real table; M4 fills it (decision 62). Search reads it through one narrow summary per printing and shop. Made-up stock never reaches the live database (decision 66).
- **Tag** — a function tag or art tag from Scryfall's tag files, keyed by Scryfall's tag ID because slugs change, with its slug, label, aliases, description, and parent and child tags. A **tagging** joins a function tag to a card (by oracle ID) or an art tag to an artwork (by illustration ID). Loaded nightly (decisions 57, 72). A tag listed in the repository's hidden-tag file adds nothing to search (decision 63).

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

- Scryfall: card data can't be paywalled; the site must add value beyond repackaging; images can't be cropped, altered, blurred or watermarked, and the artist and copyright line must stay visible; every request needs an accurate User-Agent (file and image downloads too, since Oct 14, 2026) and every API request an Accept header, within rate limits. After a 429, Scryfall locks a client out for 30 seconds and doesn't allow retrying through it (decision 46). Checked against Scryfall's docs and data in [`research/scryfall-card-data.md`](research/scryfall-card-data.md). Function tags and art tags are written by Scryfall supporters and moderated by Scryfall, which can't promise they are free of mistakes or abuse. Scryfall asks apps to track tags by ID and to be able to hide one quickly (decision 63; [`research/scryfall-search.md`](research/scryfall-search.md) §5).
- MTGJSON: approved by its developer (reply received Oct 27, 2026) on one condition: the site must credit MTGJSON and TCGplayer in some visible way. Use the [MTGJSON brand assets](https://mtgjson.com/brand-assets/), unaltered and without implying MTGJSON endorses us. MTGJSON's public terms (MIT) make credit optional; ours is the developer's condition. The developer sees no restriction on charging fees but is not a lawyer and guarantees nothing beyond their own data agreements. They ask that we consider supporting the project on [Patreon](https://patreon.com/mtgjson); decide this when the business model is settled (§9).
- Wizards of the Coast Fan Content Policy covers card names and images, and constrains any future shop fee. Every page shows its Fan Content notice (decision 51).

**Security** (set up before launch, in its own conversation)

- SSH keys only, firewall, automatic updates, Postgres closed to the internet.
- Shop API credentials stored only on the server, never in the repository.

**Privacy**

- No player accounts, so no player data at rest. "Near me" uses location only for the query, and the search area is never written into the search text, so a shared search carries no location (decision 74).
- Shop locations are public business addresses.
- Analytics tooling, if any, is undecided (see §9).

**Observability and recovery**

- Vultr automatic backups plus a nightly database export copied off the server. The restore procedure should be tested once before launch.
- Uptime monitoring and import-failure alerting are undecided (see §9). Import alerts are planned for M7, starting with "no successful import in 48 hours".

**Delivery**

- Private GitHub repository. Claude works one milestone at a time on its own branch; Ronny reviews and approves before merge.
- GitHub Actions runs tests, builds the site, and deploys to Vultr, keeping memory-heavy Next.js builds off the 4 GB server.

## 7. Alternatives considered

| Area | Chosen | Rejected | Why it lost |
| --- | --- | --- | --- |
| Language / framework | TypeScript + Next.js | Python + Django | Solid, but TypeScript shares logic with a later React Native iOS app |
| Database | PostgreSQL | SQLite | One writer at a time, so imports would block the site; weaker location search |
| Database | PostgreSQL | Notion as a database | Rate limits, no real search |
| Database access | Drizzle | Prisma | Heavier and further from SQL; Drizzle suits PostGIS and the search parser |
| Hosting | Vultr VPS | Vercel | Free plan bans commercial use; Pro is $20/mo per developer plus uncapped usage; function time limits break large imports; no database included ([pricing](https://vercel.com/pricing), [fair use](https://vercel.com/docs/limits/fair-use-guidelines)) |
| Database hosting | Postgres on the app server | Vultr managed Postgres | $30/mo for 2 GB, $50 with standby. Worth it once customers depend on uptime, not for the pilot |
| Server size | 2 vCPU / 4 GB | 1 vCPU / 2 GB ($14.40 with backups) | Too tight to run Next.js, Postgres and imports together |
| Region | Dallas | Other regions | Central, so one server answers most of the US quickly; Cloudflare caches the rest |
| Shop hours source | Shops, or web-search drafts Ronny confirms | Google Places API | Results can't be stored (only place IDs may be kept); hours are in the Place Details Enterprise tier, 1,000 free requests a month; results may only be shown on a Google map ([policies](https://developers.google.com/maps/documentation/places/web-service/policies), checked Oct 28, 2026) |
| Shop hours source | Shops, or web-search drafts Ronny confirms | Reading shop websites | No scraping of any shop website, even with permission; several shops' terms ban it outright |
| Shop map points | US Census geocoder, once, saved in the file | Geocoding at run time | Same answer every time; adds an outside dependency, rate limits and keys for nothing |
| Scryfall bulk file | Default Cards (one row per printing) | All Cards (one row per printing per language) | Five times the size (383 MB); a stock line's language is stored on the stock line instead |
| Scryfall sync | Bulk file, daily | `/cards/manifest` plus per-card API calls | The manifest is limited to 10 requests a minute, and every changed card would then be fetched one by one |
| Price providers | TCGplayer only | Cardmarket, Card Kingdom, Mana Pool, Cardhoarder | Euro and online-game prices add little for Tulsa players, Card Kingdom and Mana Pool add a second US price nobody asked for, and the agreed credit names only MTGJSON and TCGplayer |
| Price history | Latest price only | A dated history | The price is a reference for players, not a price tracker; a history would set local shops against TCGplayer |
| MTGJSON price file | `csv/cardPrices.csv.gz`, a line at a time | `AllPricesToday.json.gz` (the listed file) | One 51 MB line that must be read whole; the CSV streams in flat memory, and the ID list comes from the same folder anyway |
| MTGJSON ID list | `csv/cardIdentifiers.csv.gz` + `csv/tokenIdentifiers.csv.gz` | `AllIdentifiers.json.gz` (the listed file) | 622 MB unpacked on one line, longer than Node can hold as a string |
| Where search runs | Our own database | Passing searches to Scryfall's search API | Scryfall doesn't know our stock, limits search to 2 requests a second, and an outage would take our search down (decision 58) |
| Function tags | Scryfall's Oracle Tags file, nightly | Rules-text patterns only; writing our own tags | In the research test, a rules-text pattern found 249 of the 581 black-green "rewarded when creatures die" cards that tags and pattern found together; writing our own tags would repeat years of Scryfall's community work |
| When the stock table is built | In M8 (search) | In M4 (stock) | Search would be written against a stand-in and rewritten once the real table arrived (decision 62) |
| Development database | Postgres 18 + PostGIS installed on the development machine (Ronny's choice) | Postgres in the account's home folder; PGlite saved to disk; a CI run | PGlite is untested at the full card file's size, and a CI run costs Actions minutes (decision 76) |

## 8. Decision log

| # | Date | Decision | Status |
| --- | --- | --- | --- |
| 1 | Oct 27, 2026 | TypeScript with Next.js for the site and server | Accepted |
| 2 | Oct 27, 2026 | PostgreSQL with PostGIS, self-hosted on the app server for the pilot | Accepted |
| 3 | Oct 27, 2026 | One Vultr High Performance server in Dallas (2 vCPU / 4 GB) with automatic backups; Cloudflare free plan in front | Accepted |
| 4 | Oct 27, 2026 | Scryfall bulk files for card data; images linked directly from Scryfall (narrowed Oct 29, 2026: set and card symbols come from our own copy, decision 48) | Accepted |
| 5 | Oct 27, 2026 | MTGJSON for prices, loaded nightly; site credits MTGJSON and TCGplayer | Accepted |
| 6 | Oct 27, 2026 | No scraping of any storefront | Accepted |
| 7 | Oct 27, 2026 | All stock routes write to one stock table matched to Scryfall printings | Accepted |
| 8 | Oct 27, 2026 | Claude writes all code, one milestone per branch, Ronny approves merges; CI on GitHub Actions | Accepted |
| 9 | Oct 2026 | Drizzle over Prisma for database access | Accepted |
| 10 | Oct 27, 2026 | npm as the package manager (ships with Node, nothing extra to install on the server or in CI) | Accepted |
| 11 | Oct 27, 2026 | One npm package at the repo root (`src/app`, `src/db`, `src/imports`, `src/lib`); split into workspaces when an iOS app starts | Accepted |
| 12 | Oct 27, 2026 | postgres.js as the Postgres driver under Drizzle (built-in `COPY` for bulk imports) | Accepted |
| 13 | Oct 27, 2026 | ESLint (Next.js config) + Prettier for lint and formatting | Accepted |
| 14 | Oct 27, 2026 | Vitest for tests; Playwright deferred to the first UI milestone | Accepted |
| 15 | Oct 27, 2026 | Node 24 LTS pinned everywhere | Accepted |
| 16 | Oct 27, 2026 | TypeScript 6.0.x until typescript-eslint supports TS 7 | Accepted |
| 17 | Oct 27, 2026 | Drizzle 1.0 RC, pinned exactly (`1.0.0-rc.5`); move to 1.0 final when released | Accepted |
| 18 | Oct 27, 2026 | PostgreSQL 18 + PostGIS 3.6 everywhere; server on Ubuntu 26.04 LTS | Accepted |
| 19 | Oct 27, 2026 | Database tests run locally on PGlite; CI runs them against real Postgres + PostGIS and is the source of truth (widened Oct 29, 2026: on the development machine they may also run against its local Postgres, decision 76) | Accepted |
| 20 | Oct 27, 2026 | Config only from environment variables, `.env.example` committed, validated when first used | Accepted |
| 21 | Oct 27, 2026 | CI: one workflow and one job with cost guardrails, required on `main`, Actions budget $0 with stop usage | Accepted |
| 22 | Oct 27, 2026 | Dependabot security alerts and security-update PRs only; no routine version-update PRs | Accepted |
| 23 | Oct 28, 2026 | The shop list lives in `data/shops.json`, loaded by `npm run import:shops`; changes go through PRs | Accepted |
| 24 | Oct 28, 2026 | Shop map points are looked up once (Census geocoder, or placed by hand) and saved in the file; nothing is geocoded at run time | Accepted |
| 25 | Oct 28, 2026 | The database holds public shop details only; outreach and private contacts stay in the shop tracker | Accepted |
| 26 | Oct 28, 2026 | Every loaded shop is shown unless `listed` is false; shops are never deleted | Accepted |
| 27 | Oct 28, 2026 | A shop's slug is its common name plus city and never changes | Accepted |
| 28 | Oct 28, 2026 | Shops carry weekly hours, weekly events and a "checked on" date, from the shops or from web-search drafts Ronny confirms, never from reading shop websites | Accepted |
| 29 | Oct 28, 2026 | Only Magic events are listed; Pokémon and other card games may come later, not soon | Accepted |
| 30 | Oct 28, 2026 | Card data comes from Scryfall's Default Cards bulk file; a stock line's language is stored on the stock line, not as a separate printing | Accepted |
| 31 | Oct 28, 2026 | Printings not available in paper, and digital-only sets, are not loaded | Accepted |
| 32 | Oct 28, 2026 | Scryfall's prices and purchase links are dropped on import; prices come only from MTGJSON | Accepted |
| 33 | Oct 28, 2026 | Printings, sets and symbols are never deleted; missing ones get `missing_since`; a run that would mark more than 1% (and at least 5 rows) of a table missing changes nothing and fails, unless a person reruns it with `--allow-missing` | Accepted |
| 34 | Oct 28, 2026 | The Scryfall import runs daily (new printings and TCGplayer IDs arrive often), skips a bulk file no newer than the newest one loaded (widened Oct 29, 2026, from "unchanged", so a stale listing of an older file can't roll cards back), and is all or nothing; every import run, including failures, is logged in `import_run` | Accepted |
| 35 | Oct 28, 2026 | Imports stream large files from disk into `COPY`, apply changes in one transaction, and run with capped memory (for Scryfall: a 256 MB heap, and Node's young generation held to two 4 MB halves) | Accepted |
| 36 | Oct 28, 2026 | Every Scryfall and MTGJSON request sends `LocalCardboard/<version> (+https://localcardboard.com; contact@localcardboard.com)`, with the version bumped each milestone (MTGJSON added in M3), and its last number bumped for any fix that changes how we talk to Scryfall or MTGJSON (widened Oct 29, 2026, as Scryfall recommends) | Accepted |
| 37 | Oct 28, 2026 | Scryfall's set list and card symbols are loaded alongside the cards | Accepted |
| 38 | Oct 28, 2026 | ~~Every outside data source gets a daily changelog watcher~~. Withdrawn the same day: not worth the setup for the risk. Format changes fail loudly through shape checks (decision 39), and M7's import alert reports failed runs | Withdrawn |
| 39 | Oct 28, 2026 | Imports check the shape of what they receive and fail loudly on a format change; a handful of odd records (up to 10) are skipped and listed instead of blocking the run, and a skipped record's stored row is left as it was | Accepted |
| 40 | Oct 28, 2026 | Prices are TCGplayer's Market Price only, for nonfoil, foil and etched; other providers are not loaded | Accepted |
| 41 | Oct 28, 2026 | Only the latest price is kept, with its MTGJSON date; no history, because the price is a reference for players and must not set local shops against TCGplayer | Accepted |
| 42 | Oct 28, 2026 | A price missing from MTGJSON's file is kept with its old date, never deleted; M5 decides when a price is too old to show | Accepted |
| 43 | Oct 28, 2026 | The price import reads MTGJSON's `csv/` folder (prices and ID lists) a line at a time, skips a night when `Meta.json`'s date isn't newer, and runs overnight with the other imports | Accepted |
| 44 | Oct 28, 2026 | Prices for a finish the printing doesn't have are dropped; prices over $100,000, malformed rows and faces that disagree are odd records (decision 39) | Accepted |
| 45 | Oct 28, 2026 | A price file with more than 5% fewer TCGplayer prices than the last successful load changes nothing and fails, unless a person reruns it with `--allow-missing` | Accepted |
| 46 | Oct 29, 2026 | After an HTTP 429, imports wait at least 30 seconds (Scryfall's lockout), or longer if `Retry-After` asks, up to 60, then retry once; a second 429 in the same run stops it until the next night | Accepted |
| 47 | Oct 29, 2026 | A reversible card's printing takes the oracle ID its sides share; it has none only if the sides are different cards | Accepted |
| 48 | Oct 29, 2026 | Set symbols and card symbols are shown from our own copy, downloaded from Scryfall, which asks this for set symbols; card images stay linked directly (decision 4) until the §9 question is settled. Built in M5 | Accepted |
| 49 | Oct 29, 2026 | Printings with a content warning are loaded, so a shop's copy still matches, but screens don't show them; M5 works out how (narrowed Oct 29, 2026: search leaves them out entirely, and `is:contentwarning` matches nothing) | Accepted |
| 50 | Oct 29, 2026 | Scryfall isn't asked about the line in its Terms of Service "You may not use Scryfall to sell, offer, advertise, or trade any products or services, including Magic cards": the site sells nothing to players, who pay nothing and buy at the shop; any fee is charged to shops | Accepted |
| 51 | Oct 29, 2026 | Every page shows Wizards' Fan Content notice in its footer, from the first public screens (M5): "Local Cardboard is unofficial Fan Content permitted under the Fan Content Policy. Not approved/endorsed by Wizards. Portions of the materials used are property of Wizards of the Coast. ©Wizards of the Coast LLC." | Accepted |
| 52 | Oct 29, 2026 | Lookup columns on printings, sets and card symbols are generated columns: Postgres works each one out from the stored Scryfall object with its built-in functions, so the import saves only the object and a changed formula reaches every stored row. Finishes are kept as Scryfall's JSON list. The import's shape check stays the gatekeeper and is at least as strict as the formulas (decision 39). drizzle-kit drops NOT NULL from a generated column it adds or changes, so a hand-written migration restores it, and a test fails whenever the database and the schema disagree | Accepted |
| 53 | Oct 29, 2026 | A price file with no TCGplayer prices at all changes nothing and fails, even on the first run, when decision 45's brake has no earlier load to compare against (built in M3, PR #18; confirmed Oct 29) | Accepted |
| 54 | Oct 29, 2026 | Every file downloaded from MTGJSON is checked against the `.sha256` checksum MTGJSON publishes beside it; a file that doesn't match is downloaded again, and if it still doesn't match the run fails, so a broken or partial download changes nothing (built in M3, PR #18; confirmed Oct 29) | Accepted |
| 55 | Oct 28, 2026 | Search with Scryfall's search syntax must work at launch, because the site exists to replace "search Scryfall, then check each shop's website". It is its own milestone, M8 (#23), built before M5 | Accepted |
| 56 | Oct 29, 2026 | Every search word our data can answer works at launch. Words we have no data for (`cube:`, `eur`, `tix`, `order:review`, `display:`, and `is:` words with no card field behind them) are ignored with a warning naming them, and the rest of the search runs, as on Scryfall | Accepted |
| 57 | Oct 29, 2026 | Function tags and art tags come from Scryfall's Oracle Tags and Art Tags bulk files, loaded nightly; searching for a tag includes its child tags, as Scryfall's search does | Accepted |
| 58 | Oct 29, 2026 | Search never calls Scryfall: every search runs against our own database (§3) | Accepted |
| 59 | Oct 29, 2026 | Results leave out extras by default, as Scryfall's do: tokens, emblems, art-series cards, planes, schemes, vanguards, memorabilia, and playtest and holiday cards. Un-set cards are shown. A search that names them (their type, their set, `is:funny`) shows them, and `include:extras` shows everything | Accepted |
| 60 | Oct 29, 2026 | Results show only cards in stock at a listed shop by default; the page counts the matching cards it left out and shows them on one click, each marked as not in stock | Accepted |
| 61 | Oct 29, 2026 | M8 (search, #23) builds the search engine, tested as "search text in, cards out": typo-forgiving name matching ("did you mean"), reading a search into its parts and writing parts back out as search text (what advanced search stands on), and a command for trying searches. It builds no page: M5 builds the first page, the advanced search popup's look and boxes, and the as-you-type suggestion list | Accepted |
| 62 | Oct 29, 2026 | The stock table is built in search, with the columns in §4, so search is written against the real table; M4 keeps the first importer, the matching rule and the report of lines that didn't match. Search reads stock through one narrow summary per printing and shop, so a later change to the table touches only that summary | Accepted |
| 63 | Oct 29, 2026 | A bad tag is switched off by listing its Scryfall tag ID in a file in the repository, changed through a PR, as Scryfall asks of apps that use its tags; searching for a hidden tag is ignored with a warning | Accepted |
| 64 | Oct 29, 2026 | Nicknames are defined by us. Land nicknames (`is:fetchland`, …) are lists of card names kept in the repository, first filled from Scryfall's cycle tags; the others (`is:commander`, …) are rules written from card fields. Each is checked against Scryfall's count | Accepted |
| 65 | Oct 29, 2026 | When a search names a finish, a language or a `usd` price, a shop counts as having the card only if one of its copies fits: that finish, that language, a market price in range for that copy's finish. Without `lang:`, copies in any language count. `in:` with a language and `new:language` are ignored with a warning (they need Scryfall's all-languages file) | Accepted |
| 66 | Oct 29, 2026 | Test stock lives only in tests and on the development machine; the live database never holds made-up stock | Accepted |
| 67 | Oct 29, 2026 | Search is checked two ways: tests on hand-made cards for every search word, in CI; and, before the build PR is marked ready, about 100 test searches run against the full card file and compared with Scryfall's counts from the same day, each difference explained in a note in `docs/research/` | Accepted |
| 68 | Oct 29, 2026 | Two search words of our own: `shop:` (a shop's slug or part of its name) and `shopprice` (with comparisons, and `order:shopprice`). Like decision 65's words, they must fit the same copy. `usd` stays TCGplayer's market price, as on Scryfall. A condition word waits for M4 | Accepted |
| 69 | Oct 29, 2026 | A card's representative printing comes from its printings that match the search, narrowed to those a shop has a fitting copy of when there are any. `prefer:` picks when the search has it; otherwise the newest released printing with an ordinary frame (Scryfall's `is:default`), else the newest released; English first, unreleased previews only if nothing else matches. We don't try to match Scryfall's own pick | Accepted |
| 70 | Oct 29, 2026 | Results are in Scryfall's default order, by name A to Z, ignoring spaces, punctuation, accents and capitals; `order:` and `direction:` change it | Accepted |
| 71 | Oct 29, 2026 | A search may be up to 1,000 characters (Scryfall's limit); one still running after 5 seconds is stopped and the player is asked to narrow it, so one search can't slow the shared server | Accepted |
| 72 | Oct 29, 2026 | The tag import works like the other imports: it skips files no newer than the last loaded, checks shapes, allows up to 10 odd records (decision 39), and its safety brake stops a run that would drop more than 5% of taggings | Accepted |
| 73 | Oct 29, 2026 | The search text holds the whole search except the player's location. The sort selector and the "show cards no shop has" switch (M5) write search words into the bar (`order:`, `direction:`, and our own `include:unstocked`) and read them back, as advanced search does. Every sort the selector can offer is an `order:` word | Accepted |
| 74 | Oct 29, 2026 | Search takes a search area (a place and a straight-line distance) beside the search text, never inside it, so a shared search never carries the player's location. With one set, only listed shops inside it count as having a card (decision 60), for `shopprice` and for the representative printing; `shop:` naming a shop outside it matches nothing, with a warning giving the shop's distance; suggestions offer only shops inside it. With none set, every listed shop counts. M5 decides how a player sets it and the default distance | Accepted |
| 75 | Oct 29, 2026 | Milestones are named `M<n>: <short name>`, and a number, once given, never changes: new milestones take the next free number, whatever order they are built in, so a number never means two things. Search is M8 and dated events M9, though Search is built before M4. Each milestone's plan issue carries the same title, and its issues and PRs sit in a GitHub milestone of that name. The app version still goes up one step per finished milestone (decision 36), so from M8 on it no longer matches the number: M8 ships as 0.4.0 | Accepted |
| 76 | Oct 29, 2026 | The development machine runs its own Postgres 18 + PostGIS 3.6, installed system-wide and reachable only from that machine. One database holds the full card file, prices and shops, loaded by the normal imports, for the search command and decision 67's side-by-side check. A separate database is for tests, which reset what they touch. Nothing there is backed up: it is rebuilt from the imports, and holds only development data (decision 66). Ronny chose this over Postgres in the account's home folder, PGlite saved to disk, or a CI run | Accepted |
| 77 | Oct 29, 2026 | Search always leaves out missing printings (decision 33), with no word to show them, since Scryfall no longer lists them. Stock that points at a missing printing drops out of search with it, and the import report flags that stock so it can be matched to the right printing; how is settled in M4 | Accepted |

## 9. Open questions

| Question | Blocks | Needed by | Owner |
| --- | --- | --- | --- |
| Which inventory route each pilot shop will use | First importer; milestone order | After Oct 28 outreach replies | Ronny |
| How the business makes money (a small shop fee after the pilot is under consideration; must fit Wizards' Fan Content Policy and keep card data free; MTGJSON's developer sees no restriction on fees, see §6) and whether to support MTGJSON on Patreon | Nothing in the pilot build | After pilot | Ronny |
| Analytics: whether to run any, and which tool | Privacy section; Cloudflare config | Before launch | Ronny |
| Uptime monitoring and import-failure alerts | Observability section | Before launch | Ronny + Claude |
| Styling approach (e.g. Tailwind or plain CSS) | First UI milestone | Once Paper designs exist | Ronny + Claude |
| Move to TypeScript 7 | Nothing; TS 6 works | Once typescript-eslint supports it (expected with TS 7.1) | Claude |
| Move to Drizzle 1.0 final, and check whether drizzle-kit still drops NOT NULL from a generated column it adds or changes (decision 52). If that's fixed, the restoring migrations stop; the schema test stays | Nothing; RC pinned | Once released, in its own small PR | Claude |
| How shop details stay current at scale (confirmation emails, hours from inventory systems, shop self-service) | Growing beyond Tulsa | Before adding shops outside the pilot | Ronny + Claude |
| Host our own copy of Scryfall's card images? For: Scryfall has announced it will ask large apps to (not yet in its docs on Oct 29, 2026); images keep working through Scryfall outages, renames or limits; one domain; players' browsers don't contact Scryfall. Against: about 10–11 GB for `grid` + `thumb` images, a first download of about 220,000 files, and one more nightly job. Decision 4 stands until then; set and card symbols will be copied in M5 (decision 48) | Nothing | Before a wider launch, or sooner if Scryfall makes it a rule | Ronny + Claude |
| How to list a shop with several locations (for now Oinkers Island is one shop, and events at its second address carry a note) | Nothing yet | When a second multi-location shop appears, or before M4 if stock differs by location | Ronny + Claude |

## 10. Risks and technical debt

Ordered by likely impact.

1. **Stock freshness depends on shops.** A spreadsheet route can be days stale, and a stale "in stock" sends a player to a shop for nothing. Mitigation: show "last updated" on every stock line.
2. **Single server.** Site, database and imports share one box. An import spike or a crash takes everything down. Accepted for the pilot; see §11.
3. **Fee legality rests on our own reading.** MTGJSON's developer sees no restriction on charging shops, but says so as a non-lawyer. Any shop fee still needs a check against Wizards' Fan Content Policy and TCGplayer's terms.
4. **4 GB may be tight** with Postgres, Next.js and imports resident. Mitigation: builds run on GitHub Actions; server resizes without a rebuild.
5. **Dependence on Scryfall's rules.** A rule change could affect images or data use. Scryfall's Terms of Service also say "You may not use Scryfall to sell, offer, advertise, or trade any products or services, including Magic cards"; we didn't ask, because the site sells nothing to players (decision 50). Mitigation: all data lives in our database; only card images are loaded live; imports check the shape of what they receive and fail loudly on a format change (decision 39).
6. **Community tags can be wrong or vandalised.** Function tags and art tags are written by Scryfall supporters; Scryfall moderates them but promises nothing. Mitigation: a bad tag is hidden by its ID through a PR (decision 63).
7. **Scryfall's Jan 1, 2027 image change.** The `small`, `large`, `border_crop` and `art_crop` JPEGs go away, `normal` becomes `jpeg`, and PNGs can no longer be hotlinked. Screens must use the WebP `thumb`, `grid` and `display` images.
8. **MTGJSON's `csv/` folder isn't on its downloads page.** The price import depends on it (decision 43). If it moves, the job fails loudly and prices go stale until it's fixed; M7's "prices more than 3 days old" alert reports it.
9. **Hosting and pricing figures** in this doc were checked Oct 27, 2026 and will drift.

## 11. Cost and scale-up path

Pilot cost, checked Oct 27, 2026 ([Vultr pricing](https://www.vultr.com/pricing/)):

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
