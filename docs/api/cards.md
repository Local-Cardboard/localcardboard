# Card and printing details

Use a `cardKey` from `GET /api/suggest` or `GET /api/search`. A card opens even when no shop has reported a copy. Both routes return the same reply, `Reply<"GET /api/cards/{cardKey}">` in the [contract](contract.ts). The [contract guide](README.md) covers the rules every route shares: statuses, refusals, money, pictures and shop links.

| GET request | Selected printing |
| --- | --- |
| `/api/cards/{cardKey}` | The [default printing](README.md#choose-the-printing-to-open): one a counted shop has in stock, when there is one |
| `/api/cards/{cardKey}?printing={scryfallId}` | That printing of this card, even if it falls outside the current page |
| `/api/printings/{printingId}` | The printing with this Scryfall ID, together with its card |

All IDs are UUIDs. A card's key is its oracle ID, or its printing ID if it has no oracle ID. Only [shown printings](../../GLOSSARY.md#cards) count. Both routes read Postgres and send `Cache-Control: no-store`. Neither calls the development asset server or an upstream service.

## Open a saved search

On a successful `GET /api/search`, compare `page` with `lastPage`. A saved link can ask for page 3 after the matches shrink to two pages. The reply keeps `page: 3`, gives `lastPage: 2` and has no cards. Offer a link that changes only `page` to 2. Keep the search words, sort, area and page size.

With no matches, `total` is zero and `lastPage` is 1. Show any warnings and spelling suggestion. There is no page of cards to open.

## Try the client

Use Node 24 and a local production build with made-up stock. Set `BASE` to the URL on the [verification copy's](../../.agents/skills/verify-localcardboard/features/card-trip.md) `prod site` line. Run it from that copy's checkout, so `.next/BUILD_ID` names the copy's build. **The client requests one counted visit and stops at the redirect.** It first asks the site for that build's manifest and stops if the site does not serve it. Each production build gets a new ID, so the shared development site cannot pass. Check the new `shop_click` row and look for `clickLost` in the request log to confirm the visit was recorded.

```sh
node docs/api/card-trip.ts "$BASE" board-wipe-owasso "$(cat .next/BUILD_ID)"
```

The [example](card-trip.ts) runs on its own. Its only import is [contract.ts](contract.ts), and it holds no reply types of its own. To typecheck it outside this repository, copy both files into one folder. Use TypeScript with `moduleResolution: "bundler"` and `types: ["node"]` from `@types/node`. Running the example needs no database credentials or application packages.

The client chooses Lightning Bolt for `lightnig bolt`. It opens the card by the suggestion's key with no printing. `opened` is the default printing, `openedAt` its shops and `pictures` one resolved picture URL per face. It then uses the key to find the search result. It opens the picture, switches to another printing if possible and checks the original shop price. It opens the first matching printing to read that shop's name, whether it is open now and its stock. The picture's shops can be different.

The example keeps the exact request and makes [at most one extra attempt](README.md#wait-and-resend) per request, whatever the reason. A resend after a broken connection and a resend after a wait never follow each other. For reads, it waits and resends once when a refusal gives a `retryAfterSeconds` of five or less. It sends only pasted lists for deck checks. It resends a list once only if a `busy` reply asks for a wait of five seconds or less. It waits the full time first. If the connection breaks, it can repeat any read, including a printing switch or a check of the exact copy behind a price. It never resends a deck after a lost reply or repeats a shop visit. A change in price still stops the trip.

The pictured printing can leave the card between the search and the next request. The card route then answers `printing-unavailable`. The example has no player to ask, so it opens the first printing that reply lists and names the missing one as `gone`. It then stops at `step: "replaced"`, before the price check and the visit. The quoted price came from the search that pictured the lost printing. With `unique:prints` or `unique:art` that price covers the lost printing alone. In the web app, say that the printing is gone and let the player choose. Search again before quoting a price.

For the [example offer](#one-picture-and-a-different-printing-at-the-shop), `picture` identifies FDC #163. The client sends `2 Lightning Bolt (STA) 105` with `mode: "exact"` and the same area to `POST /api/deck`. The deck's exact mode fixes the printing. The client checks each deck line against the offer because another finish, condition or language can have the same price. It also checks the count, the price per copy and `pricedSubtotal: "37.10"`. Only then does it request the first match's `goPath`, resolved against the API's origin and otherwise unchanged. That link names the **matched printing**. Expect `step: "visit"`, `status: 302` and a `location`.

In a browser, make the shop visit a normal link. [Resolve the match's `goPath`](README.md#follow-a-shop-link) against the reply's URL and use the result as the link’s `href`. Let the player follow it. Fetching it first can count an extra visit.

When several printings tie, the example asks for two copies of the first one. One copy of each of two printings cannot fill that exact request. Show the tied options so the player can choose.

| If the client stops earlier | What to do |
| --- | --- |
| `step: "search"`, `ok: false` with HTTP 200 | Show the refusal and warnings. For example, `cardTrip(BASE, shop, build, "(")` returns `unpaired-bracket`. |
| `step: "search"`, `refusal: "busy"`, `retryAfterSeconds: 1` | Keep the search. The one automatic extra attempt met a full line. Wait at least one second before trying again. |
| `step: "no-match"` | This response had no match for the card and shop together. Check the search results, warnings and [coverage](#find-copies-of-the-selected-printing) before describing what the shop has. |
| `step: "unpriced"` | Show stock without a price link. |
| `step: "replaced"` with `gone` | The pictured printing left the card. `picture` is the printing opened in its place. Say so, then search again for a current price. |
| `step: "picture"`, `refusal: "printing-unavailable"` | The replacement left the card too. Show the other printings and wait for a choice. |
| `step: "price"` with a changed or unavailable offer | Show the [new price or withdrawal](#open-a-picture-or-a-shop-price). |
| `step: "deck"`, `refusal: "busy"`, `retryAfterSeconds: 1` | Keep the list. The automatic retry also met a full line. Wait at least one second before trying again. |
| `step: "deck"`, `refusal: "unavailable"` | Keep the list and stop automatic retries. On a local copy, check the [deck client setting](../adr/0166-limit-concurrent-deck-checks-per-client.md#when-to-turn-it-on). |
| `step: "deck"` with a different cover, or `step: "refresh"` | Check current stock before making a visit. |

## Switch printings

Each success includes `card`, the selected `printing`, its ordered `faces`, a page of `printings` and `nextCursor`. The page includes the selected printing only at its normal position. Use each summary's `scryfallId` to open that printing. Art variants and languages can have different IDs even when set and collector number agree.

Printings a counted shop has in stock come first. Within each group the page follows [the representative printing order](../../src/db/search/representative.ts) without search filters. Released printings come first. Then prefer English, a traditional treatment and the latest release date. Set code, collector number and finally Scryfall ID settle ties. The first printing in this order is the [default printing](README.md#choose-the-printing-to-open). A filtered search can picture another one. To keep the picture the player saw, send its ID.

Both routes accept `pageSize` from 1 to 48, with 24 by default. Use decimal digits without a leading zero. To continue, keep the same URL and selection and set `cursor` to the previous `nextCursor`. Stop at `null`. The cursor is the last shown ID on the page. A new request sees current records, so a change in stock can [move a printing across the cursor](README.md#page-through-results). Restart without a cursor after a catalogue change or a new release if you need the full list again.

## Display the selected printing

The selected printing owns the art, legalities, finishes and dated market prices. Each face keeps its own text and stats in reading order. A card without separate faces has `faces: []`. The image's `face` is a zero-based index. Each face's `image` is its picture, also listed in `printing.images`. Split and Adventure cards share one picture, so both faces carry the same entry. Missing pictures give `images: []`, `image: null` on each face and a `null` thumbnail. [Resolve each URL](README.md#show-a-picture) against the reply's URL. Display the linked WebP image as supplied with artist and copyright visible.

`marketPrices` holds TCGplayer market prices via MTGJSON, in decimal USD text per finish. `releasedAt` and `priceDate` are calendar dates in `YYYY-MM-DD`. A missing finish has no entry. No recorded market prices gives `{}`. A special treatment such as `galaxyfoil` stays in `promoTypes` and uses the foil market price. Credit MTGJSON and TCGplayer [as required](../architecture.md#5-licensing-and-data-terms).

## Find copies of the selected printing

Add `place=36.154,-95.9928&miles=30` to either route to use the same [search area](../../GLOSSARY.md#search) as search and shops. Keep both parameters when paging or switching printings. Omit both to count every listed shop. Each parameter uses its first value. An invalid or incomplete area gives HTTP 400.

Each summary's `shopCount` counts distinct shops reporting that printing in stock. A shop with several matching lines counts once. A zero means no reported copies. Check `coverage` before describing that result to the player. It applies to the whole page, including the alternatives in a 409.

| `coverage.status` | What the records tell us |
| --- | --- |
| `no-shops` | There are no counted shops. |
| `unknown` | No counted shop has an accepted stock arrival. A refused first file leaves stock unknown. |
| `partial` | Some counted shops have sent stock. The rest are unknown. |
| `all-reported` | Every counted shop has at least one accepted arrival. An empty list counts. |

`coverage.countedShops` is the total. `coverage.shopsWithArrivals` counts shops that have ever sent an accepted list. An old list still counts. Neither count tells you whether a shop's stock is fresh.

On success, `shops` lists only counted shops reporting copies of `printing.scryfallId`, even when that printing falls outside the page. Shops come nearest first, then by slug. Without an area, `distanceMiles` is absent. A shop at the given point has distance zero. `openNow` is `open` or `closed` when the shop lists its hours. Missing hours give `unknown`. The server uses the same instant in each shop's time zone.

Each stock line gives the finish, condition and language of the copies. `inStock: true` with `quantity: null` means the shop reported stock without a count. Zero copies and out-of-stock lines do not appear. `lastUpdated` is the arrival time in UTC, even when the line did not change. `shopPrice` is [decimal USD text](README.md#money) per copy or `null` for no quoted price. The deck check uses the same text. For two copies at `"1.23"`, `pricedSubtotal` is `"2.46"`. A made-up development line carries [`madeUp: true`](README.md#made-up-stock-in-development).

For a player click, [resolve the shop's `goPath`](README.md#follow-a-shop-link) against the reply's URL and change nothing else. It already names this page and the selected printing. The [shop link](../adr/0161-clicks-counted-by-our-own-redirect.md) checks the current listing. Refresh the shops on a 404. For a price click, use the [matching copy's link](README.md#follow-a-shop-link) instead.

## Open a picture or a shop price

For a picture click, open the card with `printing` set to the result's `printing.scryfallId`. For a shop price, start with that same URL and add all three parameters below. Keep the original search area on both links. Use `URLSearchParams` to encode the values.

| Parameter | Value from the search |
| --- | --- |
| `q` | The original search text with its filters and display options |
| `shop` | The exact slug of the shop the player chose |
| `price` | That shop's `lowestShopPrice` as decimal USD text, from `0.01` to `99999999.99` with two decimal places |

When `lowestShopPrice` is `null`, the shop gave no matching price. Don't make a price link or use zero. Only the card route accepts a price selection. It requires `printing`, even for a search grouped by card.

The picture, `shops` and page of alternatives stay the same. A price request adds `offer`, a `ShopOffer` in the [contract](contract.ts). Show its search warnings. The server checks the current stock lines at that counted shop against the original filters. One copy must meet all the conditions of an AND. For example, a cheap nonfoil and a costly foil cannot satisfy `is:foil shopprice<10`.

| `offer.status` | What to show |
| --- | --- |
| `unchanged` | The current lowest matching shop price equals `previousPrice`. Show all copies tied at `currentPrice`. |
| `changed` | Show both amounts and ask the player to confirm the new price before choosing a copy. |
| `unavailable` | No priced match remains. `currentPrice` is `null` and `matches` is empty. Refresh search. The shop may have left the area or stopped quoting a price. |

The old amount never filters stock. A new, cheaper copy can win. An equal amount proves nothing about which printing, finish or condition the shop offered earlier. Search has no historical stock line ID.

With `unique:prints`, only the displayed printing qualifies. With `unique:art`, matches must share its artwork. Search can group different cards with the same artwork, including cards without art. That group's price may come from a different card. The card route keeps only the requested card, so the price can differ or be unavailable even on unchanged data.

Each match names a printing, even off the current page. Ties follow the search's printing preference, then Scryfall ID, finish, condition and language. Open `/api/printings/{match.scryfallId}` with the same area to check its market prices and local stock. For a visit, use that match's own `goPath`. It records the match's printing, not the picture's.

## Recover from an error

Check `ok` before displaying a printing. Each error has `ok: false`, a `refusal` code and a `message`. The [status rule](README.md#read-a-reply) is the same on every route.

| HTTP | Refusal | Next action |
| --- | --- | --- |
| 200 | A search refusal such as `unpaired-bracket` | The `q` of a price request can't run as typed. Show `message` and `warnings`. Correct the search before opening the price again. The body is the one `GET /api/search` sends for that text. |
| 400 | `bad-request` | Check the ID, page size, area and price parameters. Send each option once. Only the card route accepts `printing`, `q`, `shop` and `price`. |
| 400 | `invalid-cursor` | Restart on page one. The cursor is malformed, repeated, or no longer points to a shown printing with a following page on this card. |
| 404 | `not-found` | Refresh suggestions or search. The requested card has no shown printing or the printing path names a missing, unknown or hidden printing. |
| 409 | `printing-unavailable` | Keep the card open. Ask the player to choose from `printings`. The requested ID may have disappeared or belong to another card. Without a `cursor`, the first entry is the card's default printing. With one, the list continues after it, so drop the cursor to find the default. |
| 503 | `busy` or `timed-out` | Keep the selection. Wait `retryAfterSeconds`, one second, then [resend once](README.md#wait-and-resend). |

Only the card route can answer 409, because it knows the card. A saved `/api/printings/{printingId}` link to a printing that disappeared gives 404. Refresh the search it came from.

The [two routes share one connection](../adr/0164-each-heavy-kind-of-request-gets-a-pool-of-its-own.md#card-details). Four requests can be in progress, including waits for that connection. Up to 44 more can wait for a place for up to 750 ms. If the line fills or stops moving for 200 ms, extra requests get `busy`. The one-second deadline includes both waits. A late read returns `timed-out`.

## Response sizes

The page size limits the printing summaries. The selected printing includes its stock lines. A price request also includes all tied matches. Its rules text, art and number of reported lines affect the response size.

## Examples from a local copy

The suggestion for `lightnig bolt` gave Lightning Bolt. One shop in the area sent an empty stock list (`[]`). Both requests select FDC #163 while the page shows only the first printing.

```http
GET /api/cards/4457ed35-7c10-48c8-9776-456485fdf070?printing=0852f9f3-d7ef-4d31-93e3-93bc7c5a4ec9&pageSize=1&place=36.154,-95.9928&miles=0.1
GET /api/printings/0852f9f3-d7ef-4d31-93e3-93bc7c5a4ec9?pageSize=1&place=36.154,-95.9928&miles=0.1
```

Both routes return HTTP 200 with this body.

```json
{
  "ok": true,
  "card": {
    "cardKey": "4457ed35-7c10-48c8-9776-456485fdf070",
    "oracleId": "4457ed35-7c10-48c8-9776-456485fdf070",
    "name": "Lightning Bolt",
    "manaCost": "{R}",
    "typeLine": "Instant",
    "oracleText": "Lightning Bolt deals 3 damage to any target.",
    "manaValue": 1,
    "colors": [
      "R"
    ],
    "power": null,
    "toughness": null,
    "loyalty": null,
    "defense": null,
    "keywords": [],
    "colorIdentity": [
      "R"
    ]
  },
  "printing": {
    "scryfallId": "0852f9f3-d7ef-4d31-93e3-93bc7c5a4ec9",
    "setId": "2a0b24ac-7614-4a08-b58a-b64f7c173361",
    "setCode": "fdc",
    "setName": "Foundations Commander",
    "setType": "commander",
    "collectorNumber": "163",
    "releasedAt": "2026-10-02",
    "rarity": "uncommon",
    "language": "en",
    "layout": "normal",
    "legalities": {
      "tlr": "legal",
      "duel": "legal",
      "brawl": "legal",
      "penny": "not_legal",
      "predh": "legal",
      "future": "not_legal",
      "legacy": "legal",
      "modern": "legal",
      "pauper": "legal",
      "alchemy": "not_legal",
      "pioneer": "not_legal",
      "vintage": "legal",
      "historic": "banned",
      "standard": "not_legal",
      "timeless": "legal",
      "commander": "legal",
      "gladiator": "legal",
      "oldschool": "not_legal",
      "premodern": "legal",
      "oathbreaker": "legal",
      "standardbrawl": "not_legal",
      "paupercommander": "legal",
      "competitivebrawl": "legal"
    },
    "finishes": [
      "nonfoil"
    ],
    "marketPrices": {
      "nonfoil": {
        "price": "0.89",
        "priceDate": "2026-12-07"
      }
    },
    "frame": "2015",
    "promoTypes": [],
    "frameEffects": [],
    "borderColor": "black",
    "fullArt": false,
    "textless": false,
    "variation": false,
    "illustrationId": "013e7eda-ef8e-44cd-9832-4033d9de1c34",
    "artist": "Christopher Moeller",
    "flavorName": null,
    "printedName": null,
    "printedText": null,
    "flavorText": "The sparkmage shrieked, calling on the rage of the storms of his youth. To his surprise, the sky responded with a fierce energy he'd never thought to see again.",
    "images": [
      {
        "face": 0,
        "name": "Lightning Bolt",
        "urls": {
          "thumb": "https://cards.scryfall.io/thumb/front/0/8/0852f9f3-d7ef-4d31-93e3-93bc7c5a4ec9.webp?1789753088",
          "grid": "https://cards.scryfall.io/grid/front/0/8/0852f9f3-d7ef-4d31-93e3-93bc7c5a4ec9.webp?1789753088",
          "display": "https://cards.scryfall.io/display/front/0/8/0852f9f3-d7ef-4d31-93e3-93bc7c5a4ec9.webp?1789753088"
        }
      }
    ]
  },
  "faces": [],
  "shops": [],
  "coverage": { "status": "all-reported", "countedShops": 1, "shopsWithArrivals": 1 },
  "printings": [
    {
      "shopCount": 0,
      "scryfallId": "132dc07f-74e2-4bd7-bdb1-4f5d5253c7f2",
      "setCode": "plst",
      "collectorNumber": "CLB-187",
      "releasedAt": "2026-10-19",
      "language": "en",
      "thumbnail": "https://cards.scryfall.io/thumb/front/1/3/132dc07f-74e2-4bd7-bdb1-4f5d5253c7f2.webp?1787678033"
    }
  ],
  "nextCursor": "132dc07f-74e2-4bd7-bdb1-4f5d5253c7f2"
}
```

A newer file reports two copies of Lightning Bolt STA #105. Here is the `shops` field for that printing at an open shop on the copy.

```http
GET /api/printings/b14fae63-2e82-49c1-8e62-d84a65f27479?place=36.154,-95.9928&miles=0.1
```

```json
[
  {
    "slug": "board-wipe-owasso",
    "name": "Test shop",
    "distanceMiles": 0,
    "openNow": "open",
    "goPath": "/api/go?shop=board-wipe-owasso&from=card&printing=b14fae63-2e82-49c1-8e62-d84a65f27479",
    "lines": [
      {
        "finish": "nonfoil",
        "condition": "near_mint",
        "language": "ja",
        "inStock": true,
        "quantity": 2,
        "shopPrice": "1.23",
        "lastUpdated": "2026-12-07T19:00:00.000Z"
      }
    ]
  }
]
```

Using a printing of Delver of Secrets with the Lightning Bolt key gives HTTP 409. The player can select the first alternative by its ID.

```http
GET /api/cards/4457ed35-7c10-48c8-9776-456485fdf070?printing=11bf83bb-c95b-4b4f-9a56-ce7a1816307a&pageSize=1&place=36.154,-95.9928&miles=0.1
```

```json
{
  "ok": false,
  "refusal": "printing-unavailable",
  "message": "That printing is not one of Lightning Bolt's shown printings. Choose another.",
  "cardKey": "4457ed35-7c10-48c8-9776-456485fdf070",
  "name": "Lightning Bolt",
  "requestedPrintingId": "11bf83bb-c95b-4b4f-9a56-ce7a1816307a",
  "coverage": { "status": "all-reported", "countedShops": 1, "shopsWithArrivals": 1 },
  "printings": [
    {
      "shopCount": 0,
      "scryfallId": "132dc07f-74e2-4bd7-bdb1-4f5d5253c7f2",
      "setCode": "plst",
      "collectorNumber": "CLB-187",
      "releasedAt": "2026-10-19",
      "language": "en",
      "thumbnail": "https://cards.scryfall.io/thumb/front/1/3/132dc07f-74e2-4bd7-bdb1-4f5d5253c7f2.webp?1787678033"
    }
  ],
  "nextCursor": "132dc07f-74e2-4bd7-bdb1-4f5d5253c7f2"
}
```

A missing printing at `GET /api/printings/00000000-0000-4000-8000-000000000001` gives HTTP 404.

```json
{
  "ok": false,
  "refusal": "not-found",
  "message": "No shown card or printing has this ID. Refresh the search or suggestion it came from."
}
```

When the line is full the server returns HTTP 503 with `Retry-After: 1`.

```json
{
  "ok": false,
  "refusal": "busy",
  "message": "The site is busy right now. Try again in a second.",
  "retryAfterSeconds": 1
}
```

### One picture and a different printing at the shop

On a copy with made-up stock, `name:/^Lightning Bolt$/` showed FDC #163. Board Wipe quoted $18.55. The first link opens the picture. The second checks the shop price.

```http
GET /api/cards/4457ed35-7c10-48c8-9776-456485fdf070?printing=0852f9f3-d7ef-4d31-93e3-93bc7c5a4ec9&place=36.154,-95.9928&miles=30
GET /api/cards/4457ed35-7c10-48c8-9776-456485fdf070?printing=0852f9f3-d7ef-4d31-93e3-93bc7c5a4ec9&place=36.154,-95.9928&miles=30&q=name%3A%2F%5ELightning+Bolt%24%2F&shop=board-wipe-owasso&price=18.55
```

Both return FDC #163 in `printing`. The second adds this `offer` for STA #105.

```json
{
  "shop": "board-wipe-owasso",
  "previousPrice": "18.55",
  "warnings": [],
  "status": "unchanged",
  "currentPrice": "18.55",
  "matches": [
    {
      "scryfallId": "b14fae63-2e82-49c1-8e62-d84a65f27479",
      "setCode": "sta",
      "collectorNumber": "105",
      "finish": "nonfoil",
      "condition": "near_mint",
      "language": "ja",
      "quantity": 2,
      "inStock": true,
      "shopPrice": "18.55",
      "lastUpdated": "2026-12-08T03:17:21.830Z",
      "madeUp": true,
      "goPath": "/api/go?shop=board-wipe-owasso&from=card&printing=b14fae63-2e82-49c1-8e62-d84a65f27479"
    }
  ]
}
```

A new arrival from the shop's own file replaces the made-up line. Its match has no `madeUp`. After a new arrival at $19.25, the same link returns `status: "changed"`, `previousPrice: "18.55"` and `currentPrice: "19.25"`. After the shop withdraws the line, the same request returns this `offer`.

```json
{
  "shop": "board-wipe-owasso",
  "previousPrice": "18.55",
  "warnings": [],
  "status": "unavailable",
  "currentPrice": null,
  "matches": []
}
```

Omitting `price` from the second link returns HTTP 400.

```json
{
  "ok": false,
  "refusal": "bad-request",
  "message": "A shop price needs the card route with printing, q, shop and price together, each once, and price as decimal dollars such as 18.55."
}
```
