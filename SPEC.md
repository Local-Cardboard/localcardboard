# Milestone 1: Shops

| | |
| --- | --- |
| **Status** | Agreed with Ronny on Oct 28, 2026, and read by him the same day. Built on this branch. |
| **Branch** | `m1-shops` (this file is its first commit) |
| **Issue** | [#8](https://github.com/healingpro/localcardboard/issues/8). The PR body says `Closes #8`. |
| **Source** | Grilling session of Oct 27–28, 2026, based on [`docs/architecture.md`](docs/architecture.md), issue #8 and the [Tulsa pilot shop tracker](https://docs.google.com/spreadsheets/d/1c-D6mdN0dKSTujfvXgBUCg5Zgyxf5a3vSnxLmgZ8GkE/edit) |
| **Containers touched** | Database and import jobs. The web app is not touched. CI is unchanged. |

## Summary

Milestone 1 puts the Tulsa pilot shops in the database with their public details, a map point each, weekly opening hours and weekly events, so "near me" works from day one. It covers four things. A `shop` table and a `shop_weekly_event` table. A file, `data/shops.json`, holding the 15 pilot shops. A loader, `npm run import:shops`, that checks the file and writes it to the database. A `shopsNear` query, tested against real and made-up shops.

It does **not** cover: stock (M4); shop pages or any screen (M5); shop logins or self-service; dated events such as prereleases, monthly events and holiday closures (a new issue); putting anything on the live server (M6).

In plain terms, M1 is the shop address book. It knows where every shop is, when it's open and what it runs each week, and it can measure who is near a player. Nobody can see it on the website yet.

## Decisions

All agreed on Oct 28, 2026.

| Q | Area | Decision |
| --- | --- | --- |
| 1 | Scope | As in the summary. Every shop starts with inventory route `none`; shop replies don't block M1. |
| 2 | Which shops | The 15 shops in the tracker that sell Magic or are getting the interest-check email. Top Deck Games, Critical Hit Table-Top Gaming and ThrillHouse Games ("Not viable") are left out. Top Shelf Hobbies, added to the tracker after the build, became the 16th (it runs weekly Magic nights; card stock unconfirmed). |
| 3 | Public vs private | The database and `data/shops.json` hold public details only: name, address, phone, website, plus map point, route, hours and events. Email, contact name, outreach status, consent, platform research and notes stay in the tracker. Shop API keys (M4) go in environment variables. |
| 4 | Source of truth | `data/shops.json`, loaded by `npm run import:shops`. Every change goes through a PR. |
| 5 | Map points | Looked up once and saved in the file: the US Census geocoder first, a hand-placed point when it misses. The PR shows a map link per shop for Ronny to check. Nothing is geocoded at run time. |
| 6 | Inventory route | One of `none`, `store_access`, `scheduled_export`, `spreadsheet_export`. All 15 start at `none`. |
| 7 | Visibility | Every loaded shop is shown unless `listed` is false. The loader never deletes a shop. |
| 8 | Address | Four parts: street (with suite), city, state, ZIP. Country is US. Three clean-ups: see [The 15 shops](#the-15-shops). |
| 9 | Slug | Common name plus city, lowercase with hyphens, never changed once set. A rename changes the name only; redirects, if ever wanted, are M5's. |
| 10 | Near-me test | `shopsNear` checked at 25 miles and 5 miles from downtown Tulsa, against far-away and hidden test shops. The default search distance is M5's choice. |
| 12 | Events | Weekly events are in M1. Dated events go to a new issue. |
| 13 | Hours | A weekly schedule per shop with split days and after-midnight closing, a time zone per shop, hours optional, and one "checked on" date for hours and events. Holiday closures go to the dated-events issue. |
| 14 | Player reports | A "Report a mistake" link to a pre-filled Google Form on each shop page, built in M5. No backend. |
| 15 | Hours source | The shops themselves, or drafts Claude writes from **web search only**, marked unverified, which Ronny confirms. Only confirmed shops get hours and events in the file. M1 doesn't wait for them. |
| 16 | No scraping | No automated reading of any shop website, Google Maps or Facebook, even with the shop's permission. This includes Firecrawl's scraper and Claude in Chrome. The Google Places API was rejected for hours (see [Documentation changes](#documentation-changes)). |
| 17 | Weekly event | Day, start time, format (fixed list), optional name, fee and note. Weekly only. |
| 18 | Records | As in [Documentation changes](#documentation-changes) and [After Ronny's read](#after-ronnys-read). |
| 19 | Other games | Magic events only. Pokémon and other card games may come later, not soon (decision 29). Agreed after the build. |

Q11 was merged into Q18.

## What gets built

### Files

```
data/shops.json              # the 15 shops; the source of truth
src/db/schema.ts             # shop and shop_weekly_event tables, two enums
src/db/geography.ts          # geography(Point, 4326) column type
src/db/shops.ts              # shopsNear query and loadShops (used by the loader)
src/imports/shops.ts         # npm run import:shops
src/lib/shop-file.ts         # zod schema for data/shops.json, shared by loader and tests
drizzle/<timestamp>_shops/   # generated migration
test/fixtures.ts             # the real file and a made-up test shop
test/shop-file.test.ts
test/import-shops.test.ts
test/shops-near.test.ts
```

`package.json` gains `"import:shops": "tsx src/imports/shops.ts"`.

### Database

**Enums**
- `inventory_route`: `none`, `store_access`, `scheduled_export`, `spreadsheet_export`
- `event_format`: `commander`, `cedh`, `standard`, `pioneer`, `modern`, `legacy`, `vintage`, `pauper`, `draft`, `sealed`, `other`

**`shop`**

| Column | Type | Notes |
| --- | --- | --- |
| `id` | integer, generated identity | Internal only |
| `slug` | text, unique | e.g. `board-wipe-owasso` |
| `name` | text | |
| `street` | text | Includes any suite |
| `city` | text | |
| `state` | char(2) | |
| `postal_code` | text | 5 digits, or ZIP+4 |
| `phone` | text, nullable | Stored as `(918) 376-4369` |
| `website` | text | Shop site, TCGplayer Pro storefront or Facebook page |
| `location` | `geography(Point, 4326)` | GiST index. Drizzle custom type. |
| `time_zone` | text | IANA name; `America/Chicago` for all 15 |
| `inventory_route` | `inventory_route`, default `none` | |
| `listed` | boolean, default true | |
| `hours` | jsonb, nullable | Null means "hours not listed" (shape below) |
| `schedule_checked_on` | date, nullable | When hours and events were last confirmed |
| `created_at`, `updated_at` | timestamptz | |

**`shop_weekly_event`**

| Column | Type | Notes |
| --- | --- | --- |
| `id` | integer, generated identity | |
| `shop_id` | integer, FK to `shop` | |
| `day_of_week` | smallint, 1–7 | ISO: Monday is 1 |
| `starts_at` | time | Shop's local time |
| `format` | `event_format` | |
| `name` | text, nullable | Shown as "<Format> night" when empty |
| `fee_cents` | integer, nullable | 0 means free; null means unknown |
| `note` | text, nullable | One short line |

**Hours shape** (validated by zod before it is stored): all seven days present, each a list of `[opens, closes]` pairs in 24-hour `HH:MM`. An empty list means closed that day. A closing time earlier than its opening time means after midnight.

```json
{ "mon": [], "tue": [["12:00", "21:00"]], "fri": [["12:00", "01:00"]],
  "sat": [["10:00", "14:00"], ["15:00", "23:00"]], "...": "all seven days" }
```

Hours live in a column rather than their own table because they are always read with the shop, and null cleanly means "unknown." "Open now" (M5) is worked out in TypeScript.

### `data/shops.json`

One JSON array, one object per shop, keys in camelCase matching the columns. `location` is `{ "lat": …, "lng": …, "source": "census" | "manual" }`. `source` stays in the file as a record and isn't stored in the database. `hours`, `weeklyEvents` and `scheduleCheckedOn` are omitted until Ronny confirms them. The file is validated with zod:

- slugs are unique and match `^[a-z0-9]+(-[a-z0-9]+)*$`
- state is two capital letters, ZIP is valid, website starts with `https://` or `http://`, phone matches the stored format
- coordinates are inside the US, and time zones are real IANA names
- hours and events follow the shapes above; a shop with hours or events must have `scheduleCheckedOn`

### Loader: `npm run import:shops`

1. Reads `data/shops.json` (or a path given as an argument) and validates the whole file first. On any error it names the shop and field, writes nothing, and exits 1.
2. In one transaction: inserts or updates each shop by slug, and replaces that shop's weekly events with the ones in the file.
3. A shop in the database but missing from the file is left alone and named in a warning. It is never deleted; hiding is done with `listed: false`.
4. Prints a summary: shops added, shops updated, weekly events written.

It needs `DATABASE_URL`, like the other import jobs. It runs by hand after a change to the file; running it on the live server is M6's job.

### Query: `shopsNear(db, point, miles)`

Returns listed shops whose `location` is within `miles` of `point`, nearest first, each with `distanceMiles`. It uses `ST_DWithin` on `geography` (miles × 1609.344 metres) so the GiST index is used, and `ST_Distance` for ordering.

### Map points

For each shop, Claude queries the Census geocoder (`geocoding.geo.census.gov`, onelineaddress, `Public_AR_Current`) with an honest project User-Agent and no personal details. When it misses (it already misses Brick & Board's Glenpool address), Claude tries the same street under the neighbouring city name, then a nearby address on the same block, and marks the result `manual`. The PR lists every shop with a Google Maps link to its coordinates. Ronny checks each pin sits on the right building, and any wrong pin is corrected by hand from Ronny's own Google Maps reading.

**Oct 28, 2026:** Ronny placed all 15 pins by hand (right-click in Google Maps, recorded in the tracker's Shop info tab). They replaced the Census points, which sat 22–600 m off the buildings because the Census estimates a point along the street from house-number ranges. Every shop's `location.source` is now `manual`.

### Tests

All run on PGlite here and real Postgres in CI.

1. **The real file validates:** 16 shops, unique slugs, all `listed`, all `none`, all `America/Chicago`, all inside Oklahoma.
2. **The loader:**
   - loads a small fixture file
   - running it twice gives the same rows, with changed fields updated
   - an invalid file writes nothing
   - removing a shop from the file leaves it in the database and warns
   - reloading replaces that shop's events
3. **`shopsNear`**, from downtown Tulsa (36.1540, −95.9928, near the BOK Center), with the real 15 loaded plus test-only shops in Oklahoma City, in Dallas, and a hidden one next door:
   - 25 miles returns exactly the 16 real shops, nearest first
   - 5 miles returns exactly the in-town shops, in order. The test names them; Claude works out the list from the final coordinates and shows it in the PR.
   - the Oklahoma City and Dallas shops never come back
   - the hidden shop never comes back

## The 15 shops

Display names follow the tracker, minus "LLC". Slugs drop a leading "The". Ronny checks this table in the PR.

| Slug | Name | Address as stored | Phone |
| --- | --- | --- | --- |
| `board-wipe-owasso` | Board Wipe | 12656 E 86th Pl N, Owasso, OK 74055 | (918) 376-4369 |
| `brick-and-board-glenpool` | Brick & Board Games and Cards | 14010 S Peoria Ave Suite 106, **Glenpool**, OK 74033 | (918) 895-5195 |
| `dragonslayer-games-tulsa` | Dragonslayer Games | 3944 S Hudson Ave, Tulsa, OK 74135 | (918) 991-0264 |
| `trade-routes-tulsa` | Trade Routes | 5625 E 41st St, Tulsa, OK 74135 | (918) 771-3811 |
| `chronoforge-broken-arrow` | Chronoforge | **2720 W Kenosha St**, Broken Arrow, OK 74012 | none |
| `dice-addiction-tulsa` | Dice Addiction | 4622 E 11th St, Tulsa, OK 74112 | (918) 932-8226 |
| `planar-games-tulsa` | Planar Games | **8722** E 41st St, Tulsa, OK 74145 (moved recently; confirmed by Ronny) | (918) 300-3636 |
| `safe-room-games-tulsa` | Safe Room Games | 6740 S Lewis Ave, Tulsa, OK 74136 | (539) 867-1493 |
| `2d6-games-tulsa` | 2d6 Games | 6939 E 71st St, Tulsa, OK 74133 | (918) 764-8103 |
| `black-cat-gaming-sperry` | Black Cat Gaming | 104 OK-11, Sperry, OK 74073 | (918) 405-6161 |
| `card-vault-owasso` | The Card Vault | 9220 N Garnett Rd Ste. G, Owasso, OK 74055 | (918) 557-8805 |
| `gaming-hoard-broken-arrow` | The Gaming Hoard | 1825 S Aspen Ave, Broken Arrow, OK 74012 | (918) 282-5941 |
| `wizards-asylum-tulsa` | Wizards Asylum Comics & Games | 7165 S Mingo Rd, Tulsa, OK 74133 | (918) 250-2077 |
| `yesterplay-collectibles-tulsa` | YesterPlay Collectibles | 10301 E 51st St Ste. F, Tulsa, OK 74146 | (539) 867-1866 |
| `oinkers-island-broken-arrow` | Oinkers Island | 745 N Aspen Ave, Broken Arrow, OK 74012 | (918) 957-5613 |
| `top-shelf-hobbies-owasso` | Top Shelf Hobbies | 119 S Main Street, Owasso, OK 74055 | (539) 208-5161 |

Websites are copied from the tracker as of Oct 28, 2026.

## Documentation changes

**`docs/architecture.md`**
- **§8 Decision log**, rows dated Oct 28, 2026, status Accepted:

  | # | Decision |
  | --- | --- |
  | 23 | The shop list lives in `data/shops.json`, loaded by `npm run import:shops`; changes go through PRs |
  | 24 | Shop map points are looked up once (Census geocoder, or placed by hand) and saved in the file; nothing is geocoded at run time |
  | 25 | The database holds public shop details only; outreach and private contacts stay in the shop tracker |
  | 26 | Every loaded shop is shown unless `listed` is false; shops are never deleted |
  | 27 | A shop's slug is its common name plus city and never changes |
  | 28 | Shops carry weekly hours, weekly events and a "checked on" date, from the shops or from web-search drafts Ronny confirms, never from reading shop websites |
  | 29 | Only Magic events are listed; Pokémon and other card games may come later, not soon |

- **§4:** Shop lists its real fields (no "contact"). Add a Weekly event entity.
- **§5:** list the four route values, with every shop starting at `none`. Replace the "Ruled out" line with: "Ruled out: reading any storefront or shop website, with or without the shop's permission. Read-only store access means the store system's API, with a key the shop issues."
- **§7 Alternatives:** add two rows. Shop hours from the Google Places API: results can't be stored (only place IDs may be kept), hours are in the Place Details Enterprise tier with 1,000 free requests a month, and its results may only be shown on a Google map. Shop hours read from shop websites: no scraping, even with permission.
- **§9 Open questions:** add "How shop details stay current at scale (confirmation emails, hours from shop systems, shop self-service)", blocking growth beyond Tulsa, owned by Ronny + Claude.
- **§12 Glossary:** add Slug, Inventory route, Listed, Weekly event.
- Update "Last updated". Change nothing else.

Decision #6 and CI are unchanged. CLAUDE.md gets one line under Commands for `import:shops`; its rules are unchanged.

## After Ronny's read

Done by Claude once Ronny has read this file, before or alongside the build:

- **New issue, "Dated events and holiday closures":** prereleases, tournaments, monthly and every-other-week events, and one-off closures. Each needs a way to stay fresh.
- **Comment on #12 (M5):** M5 now owns the "Report a mistake" Google Form link, the default "near me" distance, showing hours and "open now", and redirects for renamed shops if ever needed.
- **Shop tracker:** three new columns, **Hours**, **Weekly events** and **Checked on** (already added, empty). During the build, Claude pre-fills Hours and Weekly events from web search only, each starting "Unverified, from search:". Ronny confirms or corrects each and fills in Checked on. Confirmed shops go into `data/shops.json` in this PR or a later small one.

## Done when

- [ ] `npm run lint`, `npm run typecheck` and `npm test` pass on this machine (PGlite).
- [ ] CI is green on the PR against real Postgres 18 + PostGIS 3.6.
- [ ] `npm run import:shops` against a real database loads 15 shops, and a second run changes nothing.
- [ ] The PR lists a map link for every shop, the 5-mile result, and the address clean-ups, for Ronny to check.
- [ ] `docs/architecture.md` is updated as above.
- [ ] The dated-events issue exists and #12 has its comment.

## Follow-ups (not in M1)

- Dated events and holiday closures (new issue).
- M5: report link, default distance, hours display and "open now", rename redirects.
- M6: run `import:shops` on the live server.
- Before growing past Tulsa: how shop details stay current (§9).
- Shops with several locations (§9). Oinkers Island is one shop for now; its events at 1408 W Kenosha St carry the note "At 1408 W Kenosha St (Oinkers Island 2)". Agreed after the build.
