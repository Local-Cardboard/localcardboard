# Local Cardboard — Architecture

| | |
| --- | --- |
| **Status** | Draft. Repository: [healingpro/localcardboard](https://github.com/healingpro/localcardboard). Milestone 0 (scaffold) under way. |
| **Owner** | Ronny Huddleston |
| **Last updated** | Oct 28, 2026 |
| **Next review** | After shop replies to the Oct 28 outreach, before any code starts |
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
- MTGJSON — market prices.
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
    Web --> DB[(PostgreSQL + PostGIS<br/>cards, shops, stock, prices)]
    Import[Import jobs<br/>nightly, TypeScript] --> DB
    Scryfall[(Scryfall bulk data)] --> Import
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

**How a search works:** the player's request hits Cloudflare, which serves a cached page when it can. Otherwise the Next.js app queries our own Postgres database and renders the result. Nothing waits on Scryfall, MTGJSON or a shop's system at search time; card images are the one thing fetched from Scryfall directly, per their rules.

**How data gets in:** nightly jobs on the same server pull Scryfall's Default Cards bulk file (about 80 MB compressed), MTGJSON's price file, and each shop's stock through its agreed route, then write everything into Postgres.

### Containers

| Container | Technology | Responsibility |
| --- | --- | --- |
| Web app | Next.js (React), TypeScript | Pre-rendered, cached card and shop pages; instant search as you type; "near me" results |
| Database | PostgreSQL with PostGIS | Cards, printings, shops, stock, prices; distance queries; fuzzy name search; Scryfall's nested JSON |
| Import jobs | TypeScript, scheduled on the server | Load Scryfall, MTGJSON and shop stock; match each stock line to its exact Scryfall printing |
| Package manager | npm | Installs dependencies and runs `package.json` scripts; ships with Node |
| Database access | Drizzle | Thin typed layer over SQL, chosen because it stays close to raw SQL for PostGIS and the search parser |
| Edge | Cloudflare free plan | CDN caching, SSL, DDoS protection |
| Design | Paper | Screens and layouts (not part of the running system) |

## 4. Data storage

Three core entities. Full schema lives in the code, not here.

- **Card printing** — one row per Scryfall printing, keyed by Scryfall ID, carrying the nested Scryfall JSON plus the TCGplayer product ID where Scryfall provides one. MTGJSON prices attach here.
- **Shop** — slug, name, address (street, city, state, ZIP), phone, website, geographic point (PostGIS geography), time zone, inventory route, listed flag, weekly opening hours, and the date hours and events were last checked. Public details only; outreach notes and private contacts stay in the shop tracker. The list lives in `data/shops.json` and is loaded by `npm run import:shops`.
- **Weekly event** — a shop's recurring Magic game night: day of week, start time, format (Commander, Modern, Draft, …), optional name, entry fee and note. Other games' nights (Pokémon, Lorcana, …) are not listed. Dated events are a later milestone.
- **Stock item** — the one table every import route writes to: shop, card printing, condition, finish, language, quantity or in-stock flag, price, last updated, source.

Matching rule: every stock line is resolved to an exact Scryfall printing, using TCGplayer product IDs when the shop's system has them and name/set/collector-number matching otherwise. Because every route lands in the same stock table, adding a new import method never changes the rest of the site.

## 5. Stock ingestion

Stock arrives only through a route the shop agrees to. Shop replies to the Oct 28 outreach decide which importer is built first.

| Route | How it works | Freshness | Likely fit |
| --- | --- | --- | --- |
| Read-only store access | Shop grants read-only API access to its Shopify, Square or Lightspeed store | Near real time | Trade Routes, Board Wipe, Brick & Board, Chronoforge |
| Scheduled export | Shop's system emails or drops an inventory file on a schedule | Daily or weekly | Depends on the shop's system |
| Spreadsheet export | Shop exports a file and sends it | As fresh as the last export | Any shop, including TCGplayer Pro shops |

Each shop's route is recorded as one of `none`, `store_access`, `scheduled_export` or `spreadsheet_export`. Every shop starts at `none`, and its stock is loaded only once the route changes.

Ruled out: reading any storefront or shop website, with or without the shop's permission. Read-only store access means the store system's API, with a key the shop issues. The same rule covers shop details: hours and weekly events come from the shops, or from web-search drafts Ronny confirms, never from reading shop websites, Google Maps or Facebook.

Outreach status and per-shop details live in the [shop tracker](https://docs.google.com/spreadsheets/d/1c-D6mdN0dKSTujfvXgBUCg5Zgyxf5a3vSnxLmgZ8GkE/edit), not here.

## 6. Cross-cutting concerns

**Licensing and data rules** (these shape the product, not just the code)

- Scryfall: card data can't be paywalled; the site must add value beyond repackaging; images can't be cropped, altered, blurred or watermarked, and the artist and copyright line must stay visible; every API request needs an accurate User-Agent and Accept header within rate limits.
- MTGJSON: approved by its developer (reply received Oct 27, 2026) on one condition: the site must credit MTGJSON and TCGplayer in some visible way. Use the [MTGJSON brand assets](https://mtgjson.com/brand-assets/). The developer sees no restriction on charging fees but is not a lawyer and guarantees nothing beyond their own data agreements. They ask that we consider supporting the project on [Patreon](https://patreon.com/mtgjson); decide this when the business model is settled (§9).
- Wizards of the Coast Fan Content Policy covers card names and images, and constrains any future shop fee.

**Security** (set up before launch, in its own conversation)

- SSH keys only, firewall, automatic updates, Postgres closed to the internet.
- Shop API credentials stored only on the server, never in the repository.

**Privacy**

- No player accounts, so no player data at rest. "Near me" uses location only for the query.
- Shop locations are public business addresses.
- Analytics tooling, if any, is undecided (see §9).

**Observability and recovery**

- Vultr automatic backups plus a nightly database export copied off the server. The restore procedure should be tested once before launch.
- Uptime monitoring and import-failure alerting are undecided (see §9).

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

## 8. Decision log

| # | Date | Decision | Status |
| --- | --- | --- | --- |
| 1 | Oct 27, 2026 | TypeScript with Next.js for the site and server | Accepted |
| 2 | Oct 27, 2026 | PostgreSQL with PostGIS, self-hosted on the app server for the pilot | Accepted |
| 3 | Oct 27, 2026 | One Vultr High Performance server in Dallas (2 vCPU / 4 GB) with automatic backups; Cloudflare free plan in front | Accepted |
| 4 | Oct 27, 2026 | Scryfall bulk files for card data; images linked directly from Scryfall | Accepted |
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
| 19 | Oct 27, 2026 | Database tests run locally on PGlite; CI runs them against real Postgres + PostGIS and is the source of truth | Accepted |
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

## 9. Open questions

| Question | Blocks | Needed by | Owner |
| --- | --- | --- | --- |
| Which stock route each pilot shop will use | First importer; milestone order | After Oct 28 outreach replies | Ronny |
| How the business makes money (a small shop fee after the pilot is under consideration; must fit Wizards' Fan Content Policy and keep card data free; MTGJSON's developer sees no restriction on fees, see §6) and whether to support MTGJSON on Patreon | Nothing in the pilot build | After pilot | Ronny |
| Analytics: whether to run any, and which tool | Privacy section; Cloudflare config | Before launch | Ronny |
| Uptime monitoring and import-failure alerts | Observability section | Before launch | Ronny + Claude |
| Styling approach (e.g. Tailwind or plain CSS) | First UI milestone | Once Paper designs exist | Ronny + Claude |
| Move to TypeScript 7 | Nothing; TS 6 works | Once typescript-eslint supports it (expected with TS 7.1) | Claude |
| Move to Drizzle 1.0 final | Nothing; RC pinned | Once released, in its own small PR | Claude |
| How shop details stay current at scale (confirmation emails, hours from shop systems, shop self-service) | Growing beyond Tulsa | Before adding shops outside the pilot | Ronny + Claude |
| How to list a shop with several locations (for now Oinkers Island is one shop, and events at its second address carry a note) | Nothing yet | When a second multi-location shop appears, or before M4 if stock differs by location | Ronny + Claude |

## 10. Risks and technical debt

Ordered by likely impact.

1. **Stock freshness depends on shops.** A spreadsheet route can be days stale, and a stale "in stock" sends a player to a shop for nothing. Mitigation: show "last updated" on every stock line.
2. **Single server.** Site, database and imports share one box. An import spike or a crash takes everything down. Accepted for the pilot; see §11.
3. **Fee legality rests on our own reading.** MTGJSON's developer sees no restriction on charging shops, but says so as a non-lawyer. Any shop fee still needs a check against Wizards' Fan Content Policy and TCGplayer's terms.
4. **4 GB may be tight** with Postgres, Next.js and imports resident. Mitigation: builds run on GitHub Actions; server resizes without a rebuild.
5. **Dependence on Scryfall's rules.** A rule change could affect images or data use. Mitigation: all data lives in our database; only images are loaded live.
6. **Hosting and pricing figures** in this doc were checked Oct 27, 2026 and will drift.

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

- **Printing** — one specific version of a card (set, collector number, art). The unit stock is matched to.
- **Finish / condition** — foil vs. non-foil; Near Mint, Lightly Played, etc. Both are per stock line.
- **Bulk file** — Scryfall's daily downloadable dump of all card data, used instead of per-card API calls.
- **PostGIS** — Postgres extension for geographic queries ("shops within 25 miles").
- **TCGplayer product ID** — identifier many shop systems carry; the most reliable key for matching stock to a printing.
- **Slug** — a shop's permanent short name: its common name plus city, e.g. `board-wipe-owasso`. Never changes, even if the shop renames itself or moves.
- **Inventory route** — how a shop's stock reaches us (§5); `none` until the shop agrees to one.
- **Listed** — whether a shop is shown on the site. Shops are hidden, never deleted.
- **Weekly event** — a game night that repeats every week at the same time, e.g. Commander on Thursdays at 6 pm.

## Sources

- [Vultr pricing](https://www.vultr.com/pricing/)
- [Vercel pricing](https://vercel.com/pricing) · [Vercel fair use](https://vercel.com/docs/limits/fair-use-guidelines)
- [Scryfall API rules](https://scryfall.com/docs/api) · [Scryfall bulk data](https://api.scryfall.com/bulk-data)
