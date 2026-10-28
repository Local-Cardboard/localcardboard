# MTGJSON price data: research for M3 (issue #10)

Checked on 2026-10-28 (about 22:00 UTC) against MTGJSON build `5.3.0+20261028` ([Meta.json][meta]), the builder at commit [`9561e5a`][b] (2026-10-24) and the docs site at commit [`19d7600`][w] (2026-10-21). Figures marked "measured" come from the files themselves, downloaded and counted on that day. Nothing here is a decision.

## Summary for Ronny

Every night MTGJSON collects prices from five card sellers (TCGplayer, Cardmarket, Card Kingdom, Mana Pool and, for online Magic, Cardhoarder) and publishes them as one file per day. Each price belongs to one card printing and one finish (normal, foil or etched). We can match nearly every printing on our site to MTGJSON's prices.

The facts that matter most for the decisions:

1. **TCGplayer's number is its "Market Price"**, which TCGplayer works out from recent sales on its site. It is not the lowest listing or the average asking price. MTGJSON publishes only this one TCGplayer number per printing and finish, and no TCGplayer buylist (the price a store pays for a card).
2. **Today's prices are cheap to load. History is not.** Today's file is a 5 MB download. MTGJSON keeps only the last 90 days of history: a 140 MB download that unpacks to 1.2 GB, which is too big to load the simple way on our server. History older than 90 days exists only if we save it ourselves, night by night.
3. **About 1 printing in 10 has no TCGplayer price.** Of the 110,527 paper printings in Scryfall's file, 99,398 had a TCGplayer price today. The gaps are mostly art cards, old oddities and cards nobody has bought lately. MTGJSON also has bad nights: in the last 90 days it skipped three whole days and lost Cardmarket for three more.

Surprises: the published docs are out of date (they list a seller that no longer supplies prices and miss one that does); some prices are copied onto both faces of double-faced cards, or onto both of a pair of foil and non-foil "twin" printings; and there is an undocumented CSV version of today's prices that is much easier to read line by line.

## 1. Price files on offer

All files live under `https://mtgjson.com/api/v5/`, behind Cloudflare ([file server index][idx], [csv/][idx-csv], [parquet/][idx-pq]). The [downloads page][dl-page] documents only `AllPrices` ("for the past 90 days") and `AllPricesToday` ("for the current day"), each as `.json` plus `.bz2`, `.gz`, `.xz` and `.zip` ([downloads source][dl-src], [format picker][dl-vue]). The other price files below are on the file server and are written by the builder ([price_builder.py L1150–1159][b-today-out], [parquet.py][b-parquet]), but the downloads page does not list them.

Sizes from HEAD `Content-Length` and the server index, 2026-10-28:

| File | Format | Compressed (bytes / MiB) | Uncompressed | History | On downloads page? |
|---|---|---|---|---|---|
| `AllPricesToday.json` | JSON, one object | `.gz` 5,558,215 (5.3) · `.xz` 4,348,848 (4.1) · `.bz2` 3,510,477 (3.3) · `.zip` 5,558,313 (5.3) | 53,817,840 B (51.3 MiB) measured | Build day only | Yes |
| `AllPrices.json` | JSON, one object | `.gz` 146,672,012 (139.9) · `.xz` 47,724,204 (45.5) · `.bz2` 99,117,078 (94.5) · `.zip` 146,672,105 (139.9) | 1,230,685,171 B (1.15 GiB) measured | 90-day window: 88 dates present (see §4) | Yes |
| `csv/cardPrices.csv` | CSV, one price per line | `.gz` 18,240,277 (17.4) · `.xz` 9.3 · `.bz2` 14.4 · `.zip` 17.4 | 66,191,527 B (63.1 MiB) measured | Build day only (measured) | No |
| `AllPricesToday.psql` | PostgreSQL dump (`COPY … FROM stdin`) | `.gz` 17.4 · `.xz` 9.2 · `.bz2` 14.3 · `.zip` 17.4 | 63.1 MiB | Build day only | No |
| `AllPricesToday.sql` | SQL `INSERT`s | `.gz` 18.1 · `.xz` 14.1 | 160.8 MiB | Build day only | No |
| `AllPricesToday.sqlite` | SQLite | `.gz` 31.6 · `.xz` 16.1 | 131.9 MiB | Build day only | No |
| `parquet/AllPricesToday.parquet` | Parquet | — | 14.0 MiB | Build day only | No |
| `parquet/AllPrices.parquet` | Parquet | — | 1.1 GiB | 90 days | No |

`TcgplayerSkus.json` (34.9 MiB `.gz`) holds TCGplayer SKU IDs by condition and language, not prices ([downloads source L182][dl-skus]).

**Shape, which decides how Node can read it:**

- The JSON files are **one minified object on a single line**: `{"meta":{…},"data":{"<uuid>":{…},…}}`. Measured: `AllPricesToday.json` contains zero newline characters, and so does the first 200 MB of `AllPrices.json`. The FAQ confirms the files are minified ([FAQ L26][faq-min]). They cannot be read "one line at a time".
- `AllPricesToday.json` fits in memory: `JSON.parse` of the whole file under `--max-old-space-size=256 --max-semi-space-size=4` (the M2 importer's caps) succeeded on Node 24.22.1 with 125 MB heap used and 291 MB peak RSS, in under 1 s (measured).
- `AllPrices.json` (1,230,685,171 bytes) and `AllIdentifiers.json` (622.4 MiB) are both longer than Node's maximum string length (536,870,888 characters, measured with `buffer.constants.MAX_STRING_LENGTH`). They cannot be parsed whole. Reading them would need a hand-written streaming JSON tokenizer, or a dependency.
- `csv/cardPrices.csv` has one price per line with header `cardFinish,currency,date,gameAvailability,price,priceProvider,providerListing,uuid`. It streams through `readline` with a 7 MB peak heap (measured). The builder describes it as "CSV matching v1 cardPrices.csv format" ([price_writers.py L335–370][b-csv]). Caveat: it is written straight from the raw day's rows without de-duplication, so it holds **1,822 repeated keys** that the JSON collapses (see §3).
- `AllPricesToday.psql` uses Postgres `COPY` text format with `"price" REAL` ([price_writers.py L305–332][b-psql]). It is line-based like the CSV, but it is SQL from an outside source, and `REAL` holds only about 6 significant digits.
- **Compression Node can read with no dependency:** only `.gz`. Node's `zlib` has gzip, deflate, brotli and zstd but no xz or bzip2 (measured), and `.zip` is a container format. Requesting the plain `.json` with `Accept-Encoding: gzip` returns the identical `.gz` bytes (same ETag `"6ae1ad18-54cfc7"`, `Content-Encoding: gzip`).

## 2. Price data model

**Nested JSON** (`AllPrices`, `AllPricesToday`): `data[uuid][source][provider]`, where `source` is `paper` or `mtgo`. Each provider object has `buylist` and `retail`; each of those has `normal`, `foil` and `etched`, which map an ISO date to a number; each provider also has a `currency` ([docs: Price Formats][d-pf], [Price List][d-pl], [Price Points][d-pp]; [builder price docs][b-docs-json]). The writer always emits `"buylist": {}` and `"retail": {}`, even when they are empty ([price_writers.py L176–183][b-empty]). A real record from today's file:

```json
"0001e0d0-2dcd-5640-aadc-a84765cf5fc9":{"paper":{
  "tcgplayer":{"buylist":{},"retail":{"normal":{"2026-10-28":7.35}},"currency":"USD"},
  "cardkingdom":{"buylist":{"normal":{"2026-10-28":4.0}},"retail":{"normal":{"2026-10-28":7.99}},"currency":"USD"},
  "cardmarket":{"buylist":{},"retail":{"normal":{"2026-10-28":5.01}},"currency":"EUR"}, …}}
```

**Flat schema** (CSV, SQL, Parquet and the builder's internal store): one row per `(uuid, date, source, provider, price_type, finish)` with `price` and `currency` ([price_archive.py L27][b-schema]).

**Providers today**, measured in `AllPricesToday` (113,622 UUIDs, 754,884 price points). The builder runs exactly five providers ([price_builder.py L328–333][b-providers]):

| Provider | Source | Currency | Retail finishes (points) | Buylist | What the number is |
|---|---|---|---|---|---|
| `tcgplayer` | paper | USD | normal 89,550 · foil 63,737 · etched 1,220 | None. The builder says the buylist endpoint is deprecated ([prices.py L1–9][b-tcg-head]) | TCGplayer **Market Price** (see below) |
| `cardmarket` | paper | EUR | normal 90,310 · foil 61,375 · etched 933 | None | Cardmarket price-guide **`trend`** / **`trend-foil`** ([provider.py L446–456][b-mcm-parse]); "Changed CardMarket pricing from 1-Day Average to Trend" in 5.3.0 ([changelog L137][cl-prices]) |
| `cardkingdom` | paper | USD | normal 86,698 · foil 60,175 · etched 1,088 | normal 46,445 · foil 36,023 · etched 882 | Card Kingdom's own sell price, **only when it has stock** (`qty_retail > 0`), and its buy price, **only when it is buying** (`qty_buying > 0`) ([price_builder.py L760–780][b-ck]) |
| `manapool` | paper | USD | normal 89,370 · foil 62,827 · etched 1,215 | None | `price_cents` / `price_cents_foil` / `price_cents_etched` from `manapool.com/api/v1/prices/singles`, divided by 100 ([provider.py L25, L173–215][b-mp]). What Mana Pool means by it: not verified |
| `cardhoarder` | mtgo | USD (as labelled) | normal 63,032 · foil **4** | None | Cardhoarder affiliate price file ([provider.py L45, L319][b-ch]) |
| `cardsphere` | — | — | **None** | — | Identifiers only, no prices ([cardsphere/provider.py L1–8][b-cs]) |

**What TCGplayer's number is.** The builder calls TCGplayer's `pricing/group/{groupId}` API (version `v1.39.0`) for each set, reads only `marketPrice`, and **skips the product when `marketPrice` is null**. Low, mid, high and direct-low are ignored ([prices.py L291–303][b-tcg-market], [provider.py L145–146][b-tcg-ver]). `subTypeName == "Normal"` becomes `normal`, a product found through `tcgplayerEtchedProductId` becomes `etched`, and anything else becomes `foil` ([prices.py L327–336][b-tcg-finish]). TCGplayer defines Market Price as "compiled from recent sales completed on TCGplayer.com … updated as transactions complete and reflects the best suggested retail price of a product" ([TCGplayer help][tcg-help]). MTGJSON's own docs don't say which TCGplayer price it uses; the code is the only source.

**What Cardmarket's number is.** Cardmarket's `trend` value from its price-guide download (`priceGuides[].trend`, `trend-foil`). Foil-only and etched-only products read `trend-foil` first and fall back to `trend` ([provider.py L29–34][b-mcm-prio]; [builder price docs][b-docs-mcm]). Cardmarket's own definition of "trend" was not found in a primary source (see "Not verified").

**Docs that disagree with the data:**

- The docs list `cardsphere` as a paper price provider and leave out `manapool` ([Price Formats L46][d-pf-46]). One page lists both ([Price List L23][d-pl-23]). The real file has Mana Pool and no Cardsphere.
- The builder's own docs say Cardmarket offers "Retail + buylist" ([prices.md L177][b-docs-mcm-buy]). The code and the file have no Cardmarket buylist.
- The builder's docs call `AllPrices.json` "~500MB+" ([prices.md L316][b-docs-500]). It is 1.23 GB.

## 3. Mapping prices to Scryfall printings

**Lightest official mapping:** `csv/cardIdentifiers.csv.gz` (16,111,115 B; 32,293,430 B unpacked) plus `csv/tokenIdentifiers.csv.gz` (908,713 B). Both are line-based with columns `uuid, scryfallId, …, tcgplayerProductId, tcgplayerEtchedProductId, tcgplayerAlternativeFoilProductId, …` ([idx-csv][idx-csv]). The documented way to get these CSVs is inside the `AllPrintingsCSVFiles` archive ([downloads L32–36][dl-csvarchive]); the individual `csv/` files are on the server but not on the downloads page. The documented alternative, `AllIdentifiers.json.gz`, is 234,569,517 B and 622.4 MiB unpacked, as one line ([downloads L50–54][dl-ids]), which is too long to parse in Node (§1). `parquet/cardIdentifiers.parquet` (12.9 MiB) would need a Parquet dependency. We can't compute UUIDs ourselves: MTGJSON uses a cached legacy UUID when one exists and `uuid5(scryfallId, side)` otherwise ([core.py L410–465][b-uuid]).

**Measured overlap.** Today's MTGJSON identifiers against Scryfall's Default Cards (`default-cards-20261028210600.jsonl.gz`), not counting digital-only printings, which our importer skips:

| | Count |
|---|---|
| Scryfall paper printings | 110,527 |
| …with an MTGJSON UUID via `scryfallId` (cards / tokens) | 110,333 (103,846 / 6,487) |
| …with no MTGJSON UUID | 194, every one in a set released 2026-10-19 or later (Star Trek Commander 121, Star Trek 43, Stardates 25, others 5). MTGJSON has not added them yet |
| …mapped, with at least one price today (any provider) | 105,927 |
| …mapped, with a TCGplayer price today | 99,398 |
| …mapped, with no price at all | 4,406 (art series 2,459, normal 1,743, token 91, planar 47, …) |
| …with a Scryfall `tcgplayer_id` but no MTGJSON TCGplayer price | 4,568 (3,406 of them priced by another provider) |
| Price UUIDs that resolve to a card / token / nothing | 109,337 / 4,285 / 0 |
| MTGJSON `scryfallId`s missing from Scryfall's paper printings | 9,171 (9,168 are digital on Scryfall; 3 are absent from Scryfall) |

**Where it stops being one-to-one (all measured):**

- **Faces.** 2,440 Scryfall card IDs have 2–5 MTGJSON UUIDs, one per face (transform 1,060, adventure 457, split 351, modal DFC 327, prepare 124, reversible 82, flip 39). Five IDs have 3 or 5 UUIDs, e.g. *Who // What // When // Where // Why*. Tokens: 2,903 Scryfall IDs have 2 UUIDs (double-faced tokens). TCGplayer and Cardmarket prices are **copied to every face** (2,146 TCGplayer cases, all identical). Card Kingdom and Mana Pool prices sit on **one face only** (2,141 and 2,153 cases), because the builder keeps one UUID per Scryfall ID ([price_builder.py L213–223][b-sf-uuid]). Which face gets them changes from build to build ([open issue #1703][i1703]). Grouping by `scryfallId` handles both cases.
- **Foil and non-foil twin printings.** 1,203 TCGplayer product IDs cover two Scryfall printings each (7ED, 8ED, 9ED: 350 each; 10E: 125; a few others): a non-foil printing and its foil-only "★" twin. Scryfall gives both the same `tcgplayer_id` too. MTGJSON copies the product's normal **and** foil prices to both. Result: 1,089 non-foil-only printings carry a foil price, and 101 foil-only ★ printings carry only a `normal` price (which is really the non-foil card's price). Checking against Scryfall's `finishes` would catch this.
- **Etched** is a finish inside the same UUID, not a separate UUID. It lines up with Scryfall's `etched` finish and `tcgplayer_etched_id`.
- **Languages.** Prices exist only on main card and token UUIDs (all 113,622 price UUIDs resolve to one). The 194 unmatched printings are all from new sets, so Default Cards' non-English-only printings evidently match too.
- **Duplicate prices.** `cardPrices.csv` has 1,822 `(uuid, provider, type, finish)` keys with several rows (Mana Pool 1,601, Card Kingdom 221; 1,736 on token UUIDs), and 1,537 of them disagree on price. The JSON keeps one of them, the last value in group order ([price_writers.py L137–174][b-dedupe]).

**TCGplayer IDs as a cross-check or fallback.** Scryfall's `tcgplayer_id` and MTGJSON's `tcgplayerProductId` agree for 102,916 printings and never conflict. In 158 cases Scryfall has an ID and MTGJSON has none. Etched IDs: 1,218 agree, 7 are Scryfall-only (measured). That makes them a good sanity check. They can't act as a fallback: price files are keyed by MTGJSON UUID only, and MTGJSON assigns TCGplayer prices through its own `tcgplayerProductId` ([price_builder.py L148–175][b-tcgmap]), so a printing without one has no TCGplayer price to find.

## 4. Update timing and change detection

- **Stated schedule:** "Builds kick off at **1:00AM EST** and go live at **9:00AM EST**", with the note that times "may be adjusted to compensate upstream issues" ([FAQ L44–48][faq-time]). Taken literally, 9:00 AM EST is 14:00 UTC.
- **Observed today:** every price file has `Last-Modified` between 08:06 and 08:10 UTC. The server index shows the same files at 04:06–04:10, so the build machine runs on US Eastern daylight time. Cloudflare's (Kansas City) copies of today's files were first cached between 14:13 and 14:30 UTC (`Date` minus `Age`), which fits a 9:00 AM go-live. `Cache-Control: max-age=57600` (16 h).
- **Missed days:** the 90-day file holds 88 dates from 2026-07-30 to 2026-10-28. **2026-08-06, 2026-08-29 and 2026-10-14 are missing for every provider.** **Cardmarket is missing on 2026-08-31 to 2026-09-02**, then has about 141k points a day on 09-03 to 09-08, against about 161k before the gap and about 151k from 09-09 (measured per provider per day). The Cardmarket gap coincides with mapping fixes merged on 2026-08-27 and 2026-09-08 (see §6).
- **Change detection:**
  - `Meta.json` (113 B) holds `{"meta":{"date":"2026-10-28","version":"5.3.0+20261028"},"data":{…same…}}` ([Meta.json][meta]). Every price file carries the same `meta`, and the CSV has a `date` column.
  - Every file and compressed variant has a 64-byte `.sha256` (bare hex). `AllPricesToday.json.gz` and the unpacked `.json` both matched today ([FAQ L58–62][faq-sha]).
  - The server returns ETag and `Last-Modified`. Conditional GETs work: `If-None-Match` and `If-Modified-Since` both returned `304` with 0 bytes (measured).
  - Because `meta` changes every build, the checksum changes every day even if no price moved ([issue #1322][i1322]). A changed checksum means "new build", not "new prices". Comparing `meta.date` with the last loaded date tells us whether a file is new.

## 5. Terms and etiquette

- **Licence:** MIT, "Copyright © 2018 – Present, Zach Halpern" ([license page][lic]; [LICENSE.txt][b-lic]). The FAQ says "MTGJSON is free and open source under the MIT License" ([FAQ][faq-cost]). The README: "a freely available product under the MIT License … free of charge, in perpetuity" ([README L163–164][b-readme-lic]).
- **Attribution:** the brand-assets page says credit "is greatly appreciated, though it is not required" and asks only that we "not alter the assets or use them in any way that implies MTGJSON endorses you or your project" ([brand assets L20][ba-20]). Its embed snippet links the logo to `https://mtgjson.com` with the text "**Powered by MTGJSON**" ([brand assets L32–39][ba-embed]). Our credit is a condition of the developer's own approval, not of the public terms ([architecture §6](../architecture.md)).
- **TCGplayer:** MTGJSON publishes no TCGplayer-specific terms for data users. TCGplayer appears only as a data source and an affiliate partner ([README L42–52][b-readme-partners]; [FAQ L42][faq-source]).
- **Downloads:** MTGJSON publishes no rules on download frequency, User-Agent or CDN use for the file server. The README calls the precompiled files at `/api/v5/` "the recommended way to use our service" ([README L55–57][b-readme-use]). The FAQ recommends the compressed files ([FAQ L30][faq-fmt]). The only published rate limits are for the paid MTGGraphQL API ([MTGGraphQL L65–67][gql]). MTGJSON's own crawler identifies itself as `MTGJSON/5.0 (https://mtgjson.com)` ([utils.py L435][b-ua]).

## 6. Recent changes (2025–2026)

- **v5.3.0** (changelog dated 2026-02-08, [GitHub release][rel] 2026-02-11). A full rewrite of the builder on Polars. Price changes ([changelog L126–137][cl-prices]): added **Mana Pool**; added **etched** prices for Card Kingdom, Cardmarket, TCGplayer and Cardhoarder; Card Kingdom IDs now come from CK's official API; new Cardmarket API; **Cardmarket switched from 1-day average to trend**. File names and the price schema did not change, and the URL is still `/api/v5/`.
- **Not in the changelog but visible in the code and data:** Cardsphere supplies no prices (the 2026-05 commits use it for IDs only, [d909d9f][c-cs]), and TCGplayer buylist is not fetched ([prices.py L1–9][b-tcg-head]).
- **Fixes after 5.3.0:** TCGplayer prices for "alternative" products ([da824f2][c-da8], 2026-08-07); kept etched mappings for distinct cards ([165d050][c-165], 2026-08-11); Cardmarket finish-specific mapping ([e7f8464][c-e7f], 2026-08-27); Cardmarket foil-only prices from `trend-foil` ([a192917][c-a19], 2026-09-08). Mana Pool now uses a single UUID per Scryfall ID ([b787252][c-b78], 2026-02-28).
- **Open and pending:**
  - PR [#1319][i1319] "AllPrices v2 schema", open since 2025-10-05 and last updated 2026-07-07. It would add `AllPricesv2.json` / `AllPricesTodayv2.json` alongside the current files, with every price each provider gives (for TCGplayer: market, low, mid, high and direct low). Not merged.
  - PR [#1637][i1637] adds a CardTrader provider. Open.
  - Data bugs: a bogus Mana Pool price of 22,376,779.59 on three cards for three days ([#1664][i1664]), wrong Cardmarket prices for four cards ([#1642][i1642]), and the face churn above ([#1703][i1703]).
- **Deprecations:** no price file or price field is deprecated. Some card fields are scheduled for removal "in `v6.0.0`" ([changelog L75][cl-v6]), but there is no v6 release or date.

## What this means for the M3 grilling

Each item below lists options and trade-offs. Nothing is decided.

**Which prices to keep (market, low, foil, …)**

- TCGplayer offers one number (Market Price) per finish (normal, foil, etched). Low, mid and high are not available unless PR #1319 ships, so "market vs low" is not a real choice today. The real choice is **which finishes**: normal + foil + etched together are 154,507 points a day. Keeping foil and etched means foil cards show their own price.
- Card Kingdom is the only provider with a **buylist** (the price a store pays). It's useful if we ever show trade-in value, but it is only present while CK is buying. CK retail is only present while CK has stock.
- A sanity check is worth deciding on: round Mana Pool's float noise (10,252 values like `2.0300000000000002`), check prices against the printing's Scryfall `finishes` (the ★ twins), and set a ceiling for absurd values (#1664).

**Today's prices only, or a history**

- *Today only:* `AllPricesToday` (5.3 MB `.gz`, parses within our 256 MB cap) or `csv/cardPrices.csv.gz` (17.4 MB, line-based, undocumented location, has duplicates to drop). Smallest job, nothing to keep.
- *Our own history:* store each night's snapshot. TCGplayer alone is about 154k rows a day (about 56M a year), less if we store only changes. History starts on the first night we run.
- *Backfill 90 days from MTGJSON:* `AllPrices.json.gz` is 140 MB and 1.23 GB unpacked as one line. It can't be parsed whole in Node, so it would need a hand-written streaming parser or a new dependency (Parquet), against the "no new dependencies" rule. It also has gaps (3 missing days, plus the Cardmarket outage). It could also repair a night our job missed, since MTGJSON has no per-day archive beyond the 90-day file.

**What to do when a printing has no price**

- Permanent gaps today: 194 printings with no MTGJSON UUID yet (new sets; they fill in once MTGJSON adds the set), 4,406 matched printings with no price from anyone (mostly art series), and 10,935 matched printings with no TCGplayer price.
- Temporary gaps: a provider (or the whole build) can vanish for a night or several. Options: keep the last known price and show its date; blank it after N days; or treat today's file as the whole truth. A night where a provider is missing should not wipe that provider's prices unless that is chosen deliberately.
- Faces: Card Kingdom and Mana Pool prices land on a random face, so attach by Scryfall ID, not by face.

**Which providers to keep**

| Keep | Enables | Notes |
|---|---|---|
| TCGplayer | `usd` search filter; the price players expect in the US | Required for the agreed credit anyway |
| Cardmarket | `eur` | Trend price in EUR; had a 3-day outage in September |
| Cardhoarder | `tix` | Online Magic; labelled USD, not tickets (see "Not verified"); foil prices almost absent (4 rows) |
| Card Kingdom | Second US retail price; only buylist source | In-stock and buying-only rules above |
| Mana Pool | Second US retail price | Newest provider; float noise; open bad-price bug |

Every extra provider adds rows and screen credit to think about. The developer's condition names only MTGJSON and TCGplayer (architecture §6).

## Not verified

- **What TCGplayer's API `marketPrice` covers.** I could not open TCGplayer's API reference for `pricing/group/{groupId}`, so whether the product-level `marketPrice` is Near Mint only or blended across conditions is unconfirmed. The help-centre definition above is for the website's Market Price.
- **Cardmarket's definition of `trend`.** No Cardmarket primary source was found. Only MTGJSON's code (which field it reads) and changelog are cited.
- **Mana Pool's `price_cents` meaning** (lowest listing? market?). Mana Pool's API docs need a login.
- **Cardhoarder's unit.** MTGJSON labels Cardhoarder prices `USD`. Whether they equal MTGO event tickets (Scryfall's `tix`) is unverified. Of today's Cardhoarder prices, 57,876 attach to paper printings and 5,160 to digital-only ones.
- **Go-live time.** "9:00AM EST" may mean Eastern local time (13:00 UTC in summer) or literally EST (14:00 UTC). Cloudflare copies dated from 14:13 UTC are consistent with both. I could not confirm whether MTGJSON purges Cloudflare's cache at go-live. If it does not, a 16-hour edge cache could serve yesterday's file after 14:00 UTC. A job that checks `meta.date` is safe either way.
- **Why Cardhoarder foil prices are nearly absent** (4 rows). It might be because foil MTGO IDs aren't mapped; I did not trace this.
- **Credit for other providers.** Whether Cardmarket, Card Kingdom, Mana Pool or Cardhoarder expect a credit when we show their prices: MTGJSON publishes nothing on this.
- **Whether MIT's notice requirement applies to the data** (as opposed to the software): a legal question, not answered by MTGJSON's pages.
- **Stability of the undocumented files** (`csv/`, `parquet/`, `AllPricesToday.psql/.sql/.sqlite`). The builder writes them every night, but the downloads page doesn't promise them.

[meta]: https://mtgjson.com/api/v5/Meta.json
[idx]: https://mtgjson.com/api/v5/
[idx-csv]: https://mtgjson.com/api/v5/csv/
[idx-pq]: https://mtgjson.com/api/v5/parquet/
[dl-page]: https://mtgjson.com/downloads/all-files/
[b]: https://github.com/mtgjson/mtgjson/tree/9561e5aaeb95bfb877eea9c3f8b0997ab7a95a72
[w]: https://github.com/mtgjson/mtgjson-website/tree/19d7600137d6b20c3694fabf683fd424e33ac8e8
[dl-src]: https://github.com/mtgjson/mtgjson-website/blob/19d7600137d6b20c3694fabf683fd424e33ac8e8/docs/downloads/all-files/index.md#L56-L66
[dl-skus]: https://github.com/mtgjson/mtgjson-website/blob/19d7600137d6b20c3694fabf683fd424e33ac8e8/docs/downloads/all-files/index.md#L182
[dl-csvarchive]: https://github.com/mtgjson/mtgjson-website/blob/19d7600137d6b20c3694fabf683fd424e33ac8e8/docs/downloads/all-files/index.md#L32-L36
[dl-ids]: https://github.com/mtgjson/mtgjson-website/blob/19d7600137d6b20c3694fabf683fd424e33ac8e8/docs/downloads/all-files/index.md#L50-L54
[dl-vue]: https://github.com/mtgjson/mtgjson-website/blob/19d7600137d6b20c3694fabf683fd424e33ac8e8/docs/.vitepress/theme/components/DownloadNativeSelect.vue#L77-L102
[faq-min]: https://github.com/mtgjson/mtgjson-website/blob/19d7600137d6b20c3694fabf683fd424e33ac8e8/docs/faq/index.md#L26
[faq-fmt]: https://github.com/mtgjson/mtgjson-website/blob/19d7600137d6b20c3694fabf683fd424e33ac8e8/docs/faq/index.md#L30
[faq-source]: https://github.com/mtgjson/mtgjson-website/blob/19d7600137d6b20c3694fabf683fd424e33ac8e8/docs/faq/index.md#L42
[faq-time]: https://github.com/mtgjson/mtgjson-website/blob/19d7600137d6b20c3694fabf683fd424e33ac8e8/docs/faq/index.md#L44-L48
[faq-cost]: https://mtgjson.com/faq/
[faq-sha]: https://github.com/mtgjson/mtgjson-website/blob/19d7600137d6b20c3694fabf683fd424e33ac8e8/docs/faq/index.md#L58-L62
[ba-20]: https://github.com/mtgjson/mtgjson-website/blob/19d7600137d6b20c3694fabf683fd424e33ac8e8/docs/brand-assets/index.md#L20
[ba-embed]: https://github.com/mtgjson/mtgjson-website/blob/19d7600137d6b20c3694fabf683fd424e33ac8e8/docs/brand-assets/index.md#L32-L39
[lic]: https://mtgjson.com/license/
[gql]: https://github.com/mtgjson/mtgjson-website/blob/19d7600137d6b20c3694fabf683fd424e33ac8e8/docs/mtggraphql/index.md#L65-L67
[d-pf]: https://mtgjson.com/data-models/price/price-formats/
[d-pl]: https://mtgjson.com/data-models/price/price-list/
[d-pp]: https://mtgjson.com/data-models/price/price-points/
[d-pf-46]: https://github.com/mtgjson/mtgjson-website/blob/19d7600137d6b20c3694fabf683fd424e33ac8e8/docs/data-models/price/price-formats/index.md#L46
[d-pl-23]: https://github.com/mtgjson/mtgjson-website/blob/19d7600137d6b20c3694fabf683fd424e33ac8e8/docs/data-models/price/price-list/index.md#L23
[cl-prices]: https://github.com/mtgjson/mtgjson-website/blob/19d7600137d6b20c3694fabf683fd424e33ac8e8/docs/changelogs/mtgjson-v5/index.md#L126-L137
[cl-v6]: https://github.com/mtgjson/mtgjson-website/blob/19d7600137d6b20c3694fabf683fd424e33ac8e8/docs/changelogs/mtgjson-v5/index.md#L73-L75
[rel]: https://github.com/mtgjson/mtgjson/releases/tag/5.3.0
[b-lic]: https://github.com/mtgjson/mtgjson/blob/9561e5aaeb95bfb877eea9c3f8b0997ab7a95a72/LICENSE.txt
[b-readme-partners]: https://github.com/mtgjson/mtgjson/blob/9561e5aaeb95bfb877eea9c3f8b0997ab7a95a72/README.md#L42-L52
[b-readme-use]: https://github.com/mtgjson/mtgjson/blob/9561e5aaeb95bfb877eea9c3f8b0997ab7a95a72/README.md#L55-L57
[b-readme-lic]: https://github.com/mtgjson/mtgjson/blob/9561e5aaeb95bfb877eea9c3f8b0997ab7a95a72/README.md#L163-L164
[b-docs-json]: https://github.com/mtgjson/mtgjson/blob/9561e5aaeb95bfb877eea9c3f8b0997ab7a95a72/docs/prices.md#L313-L355
[b-docs-mcm]: https://github.com/mtgjson/mtgjson/blob/9561e5aaeb95bfb877eea9c3f8b0997ab7a95a72/docs/prices.md#L174-L180
[b-docs-mcm-buy]: https://github.com/mtgjson/mtgjson/blob/9561e5aaeb95bfb877eea9c3f8b0997ab7a95a72/docs/prices.md#L177
[b-docs-500]: https://github.com/mtgjson/mtgjson/blob/9561e5aaeb95bfb877eea9c3f8b0997ab7a95a72/docs/prices.md#L316
[b-schema]: https://github.com/mtgjson/mtgjson/blob/9561e5aaeb95bfb877eea9c3f8b0997ab7a95a72/mtgjson5/build/prices/price_archive.py#L27
[b-providers]: https://github.com/mtgjson/mtgjson/blob/9561e5aaeb95bfb877eea9c3f8b0997ab7a95a72/mtgjson5/build/prices/price_builder.py#L328-L333
[b-tcgmap]: https://github.com/mtgjson/mtgjson/blob/9561e5aaeb95bfb877eea9c3f8b0997ab7a95a72/mtgjson5/build/prices/price_builder.py#L148-L175
[b-sf-uuid]: https://github.com/mtgjson/mtgjson/blob/9561e5aaeb95bfb877eea9c3f8b0997ab7a95a72/mtgjson5/build/prices/price_builder.py#L213-L223
[b-ck]: https://github.com/mtgjson/mtgjson/blob/9561e5aaeb95bfb877eea9c3f8b0997ab7a95a72/mtgjson5/build/prices/price_builder.py#L760-L780
[b-today-out]: https://github.com/mtgjson/mtgjson/blob/9561e5aaeb95bfb877eea9c3f8b0997ab7a95a72/mtgjson5/build/prices/price_builder.py#L1150-L1159
[b-parquet]: https://github.com/mtgjson/mtgjson/blob/9561e5aaeb95bfb877eea9c3f8b0997ab7a95a72/mtgjson5/build/formats/parquet.py
[b-dedupe]: https://github.com/mtgjson/mtgjson/blob/9561e5aaeb95bfb877eea9c3f8b0997ab7a95a72/mtgjson5/build/prices/price_writers.py#L137-L174
[b-empty]: https://github.com/mtgjson/mtgjson/blob/9561e5aaeb95bfb877eea9c3f8b0997ab7a95a72/mtgjson5/build/prices/price_writers.py#L176-L183
[b-psql]: https://github.com/mtgjson/mtgjson/blob/9561e5aaeb95bfb877eea9c3f8b0997ab7a95a72/mtgjson5/build/prices/price_writers.py#L305-L332
[b-csv]: https://github.com/mtgjson/mtgjson/blob/9561e5aaeb95bfb877eea9c3f8b0997ab7a95a72/mtgjson5/build/prices/price_writers.py#L335-L370
[b-tcg-head]: https://github.com/mtgjson/mtgjson/blob/9561e5aaeb95bfb877eea9c3f8b0997ab7a95a72/mtgjson5/providers/tcgplayer/prices.py#L1-L9
[b-tcg-market]: https://github.com/mtgjson/mtgjson/blob/9561e5aaeb95bfb877eea9c3f8b0997ab7a95a72/mtgjson5/providers/tcgplayer/prices.py#L291-L303
[b-tcg-finish]: https://github.com/mtgjson/mtgjson/blob/9561e5aaeb95bfb877eea9c3f8b0997ab7a95a72/mtgjson5/providers/tcgplayer/prices.py#L327-L336
[b-tcg-ver]: https://github.com/mtgjson/mtgjson/blob/9561e5aaeb95bfb877eea9c3f8b0997ab7a95a72/mtgjson5/providers/tcgplayer/provider.py#L145-L146
[b-mcm-prio]: https://github.com/mtgjson/mtgjson/blob/9561e5aaeb95bfb877eea9c3f8b0997ab7a95a72/mtgjson5/providers/cardmarket/provider.py#L29-L34
[b-mcm-parse]: https://github.com/mtgjson/mtgjson/blob/9561e5aaeb95bfb877eea9c3f8b0997ab7a95a72/mtgjson5/providers/cardmarket/provider.py#L446-L456
[b-mp]: https://github.com/mtgjson/mtgjson/blob/9561e5aaeb95bfb877eea9c3f8b0997ab7a95a72/mtgjson5/providers/manapool/provider.py#L173-L215
[b-ch]: https://github.com/mtgjson/mtgjson/blob/9561e5aaeb95bfb877eea9c3f8b0997ab7a95a72/mtgjson5/providers/cardhoarder/provider.py#L45
[b-cs]: https://github.com/mtgjson/mtgjson/blob/9561e5aaeb95bfb877eea9c3f8b0997ab7a95a72/mtgjson5/providers/cardsphere/provider.py#L1-L8
[b-uuid]: https://github.com/mtgjson/mtgjson/blob/9561e5aaeb95bfb877eea9c3f8b0997ab7a95a72/mtgjson5/pipeline/core.py#L410-L465
[b-ua]: https://github.com/mtgjson/mtgjson/blob/9561e5aaeb95bfb877eea9c3f8b0997ab7a95a72/mtgjson5/utils.py#L435
[tcg-help]: https://help.tcgplayer.com/hc/en-us/articles/222376867-What-do-the-different-price-points-on-TCGplayer-com-mean
[i1703]: https://github.com/mtgjson/mtgjson/issues/1703
[i1322]: https://github.com/mtgjson/mtgjson/issues/1322
[i1319]: https://github.com/mtgjson/mtgjson/pull/1319
[i1637]: https://github.com/mtgjson/mtgjson/pull/1637
[i1664]: https://github.com/mtgjson/mtgjson/issues/1664
[i1642]: https://github.com/mtgjson/mtgjson/issues/1642
[c-cs]: https://github.com/mtgjson/mtgjson/commit/d909d9f
[c-da8]: https://github.com/mtgjson/mtgjson/commit/da824f2
[c-165]: https://github.com/mtgjson/mtgjson/commit/165d050
[c-e7f]: https://github.com/mtgjson/mtgjson/commit/e7f8464
[c-a19]: https://github.com/mtgjson/mtgjson/commit/a192917
[c-b78]: https://github.com/mtgjson/mtgjson/commit/b787252
