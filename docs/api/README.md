# Local Cardboard player API

The player API helps you find Magic cards at local shops. You can search for cards, see which shops have them, compare shop prices, check a deck against shop stock and send players to a shop's website.

Requests and responses use JSON over HTTP, except the [shop link](#follow-a-shop-link), which redirects. No API key or account is needed. Examples here use `http://127.0.0.1:3000`, a server running on your own machine.

This guide covers how the API behaves. [contract.ts](contract.ts) lists every field and type, and [cards.md](cards.md) covers card details and shop offers.

## Quick start

Search for a card.

```sh
curl 'http://127.0.0.1:3000/api/search?q=lightning+bolt'
```

A shortened response:

```json
{
  "ok": true,
  "cards": [
    {
      "cardKey": "00000000-0000-4000-8000-000000000001",
      "oracleId": "00000000-0000-4000-8000-000000000001",
      "name": "Lightning Bolt",
      "printing": {
        "scryfallId": "00000000-0000-4000-8000-000000000002",
        "setCode": "m11",
        "collectorNumber": "149",
        "releasedAt": "2010-07-16",
        "images": []
      },
      "inStock": true,
      "shops": [
        {
          "slug": "test-midtown",
          "name": "Test Midtown",
          "lowestShopPrice": "1.25",
          "goPath": "/api/go?shop=test-midtown&from=search&printing=00000000-0000-4000-8000-000000000002"
        }
      ]
    }
  ],
  "coverage": { "status": "all-reported", "countedShops": 1, "shopsWithArrivals": 1 },
  "total": 1,
  "leftOut": 0,
  "page": 1,
  "pageSize": 175,
  "lastPage": 1,
  "warnings": []
}
```

Then open the card with its `cardKey`.

```sh
curl 'http://127.0.0.1:3000/api/cards/00000000-0000-4000-8000-000000000001'
```

## Endpoints

| Endpoint | What it does |
| --- | --- |
| `GET /api/suggest` | [Suggest card names](#suggest-card-names) as the player types |
| `GET /api/search` | [Search for cards](#search-for-cards) |
| `GET /api/cards/{cardKey}` | [Open a card](#choose-the-printing-to-open) or [check a shop price](cards.md#open-a-picture-or-a-shop-price) |
| `GET /api/printings/{printingId}` | [Open one printing](cards.md#switch-printings) |
| `POST /api/places` | [Look up a city or ZIP code](#choose-a-search-area) |
| `GET /api/shops` | [List shops](#list-shops) |
| `POST /api/deck` | [Check a deck](#check-a-pasted-deck-list) |
| `GET /api/go` | [Send a player to a shop](#follow-a-shop-link) |
| `GET /api/set-symbols/{name}.svg` | [Load a set symbol](#show-a-set-symbol) |
| `GET /api/health` | [Check the server](#check-server-health) |

## Use the contract

[contract.ts](contract.ts) has no imports, so you can copy it into your project as it is. It contains TypeScript types only and does not validate data at runtime.

```ts
import type { Reply, Responses } from "./contract";

// Every response the search endpoint can return.
type SearchReply = Reply<"GET /api/search">;

// Only the 200 responses.
type SearchOk = Responses["GET /api/search"][200];
```

Use `PlacesRequest` and `DeckRequest` for POST bodies. For a complete example, see the [sample client](card-trip.ts).

Inside this repository, add `"@localcardboard/contracts": "workspace:*"` to your package's `devDependencies`, run `bun install` at the root and import from `@localcardboard/contracts`. After changing the [schemas](../../apps/api/src/lib/contract.ts), run `npm run contract:types`.

## Read a reply

Every JSON response from the endpoints in `contract.ts` has an `ok` field. Always check it, even when the HTTP status is 200.

- `ok: true` means you have an answer. Show any `warnings` with it.
- `ok: false` is a refusal. `refusal` is a stable code your app can branch on. `message` is a sentence you can show to the player. Its wording can change.

```json
{ "ok": false, "refusal": "empty", "message": "Type something to search for.", "warnings": [] }
```

The status code tells you who needs to act.

| Status | Meaning |
| --- | --- |
| 200 | The server answered. A refusal here means the player's input needs to change. |
| 400, 404, 409, 413 | Your request needs to change. |
| 502, 503 | The server could not finish. |

If a response is not JSON or has no boolean `ok`, treat it as `unavailable` and keep what the player typed.

### Refusals

| Status | Refusal | Routes | What to do |
| --- | --- | --- | --- |
| 200 | `empty`, `too-long`, `nul-character`, `all-ignored`, `option-in-brackets`, `unpaired-bracket` | Search, cards | Show the warnings and let the player edit the search. On cards this only happens during a [price check](cards.md#open-a-picture-or-a-shop-price). |
| 200 | `too-slow` | Search | Ask the player to narrow the search. Don't resend it automatically. |
| 200 | `unreadable-place` | Places | Let the player edit the city or ZIP code. |
| 200 | `unreadable-list`, `unreadable-link` | Deck | Let the player edit the list or link. |
| 400 | `bad-request` | Search, cards, printings, shops, places, deck | Fix the parameters or body. |
| 400 | `invalid-cursor` | Cards, printings | [Start again without a cursor](cards.md#switch-printings). |
| 404 | `not-found` | Cards, printings, shop link | Refresh the search, suggestions or shop list that gave you the ID. |
| 404 | `not-found-or-private`, `private` | Deck | Ask for a public or unlisted Moxfield link, or a pasted list. |
| 409 | `printing-unavailable` | Cards | Keep the card open and [offer the other printings](cards.md#recover-from-an-error). |
| 409 | `already-submitted` | Deck | This check already started and its reply is gone. [Treat it as a lost reply](#identify-a-deck-submission). |
| 413 | `too-large` | Places, deck | Send a smaller body. The server may close the connection on a very large one. |
| 502 | `mismatch`, `shape`, `upstream-too-large`, `aborted`, `trouble` | Deck | The Moxfield deck could not be used. Offer a pasted list. |
| 503 | `busy` | Search, cards, printings, deck | [Wait and retry once](#wait-and-resend). Leave deck links to the player. |
| 503 | `timed-out` | Cards, printings, shops, shop link, deck | [Wait and retry once](#wait-and-resend) for cards, printings and shops. Leave shop links and decks to the player. |
| 503 | `paused`, `upstream-busy` | Deck | Moxfield links are on hold. Offer a pasted list. |
| 503 | `unavailable` | Suggestions, search, cards, printings, shops, places, shop link, deck | Keep the input and let the player try later. |
| 503 | `unconfigured` | Deck | This server can't read Moxfield links. Offer a pasted list. |

### Wait and resend

Retry a request automatically **at most once**, and send it exactly as before. If the second attempt fails, stop and keep the player's input.

- **After a refusal.** For search, cards, printings and shops, retry only if `retryAfterSeconds` asks for a few seconds. For a pasted deck list, the refusal must also be `busy`. Wait the full delay first. The [sample client](card-trip.ts) gives up if asked to wait more than five seconds.
- **After a lost connection.** You may repeat a GET once, except a shop link. Never repeat a POST. Ask the player to submit again. The one exception is a pasted deck list sent with a [submission ID](#identify-a-deck-submission).
- **Deck links.** Only the player can retry a deck link, even after a busy reply.
- **Shop links.** Never retry one automatically. The click may already have been counted.

`retryAfterSeconds` matches the `Retry-After` header. If it asks for a long wait, or a refusal has none, don't retry automatically.

If the server receives two identical deck requests close together, it may answer both from a single check.

### Identify a deck submission

Browsers can send a POST again by themselves when a connection breaks. Give each deck submission an ID and those copies can't start the check again.

| Header | Value |
| --- | --- |
| `Deck-Submission-ID` | A random UUID from `crypto.randomUUID()`. Make a new one each time the player presses the button. |
| `Deck-Submission-Attempt` | `original` (default) or `recovery`. |

The ID is optional. Send an attempt only with an ID. Without an ID, follow the rules above. Keep IDs out of the body, URLs, logs and storage.

For a **pasted list**, you may use your one automatic retry after a short `busy` refusal or a lost reply. A lost reply means the connection failed, the body was cut off or you got `already-submitted`. Send the same body and ID with `Deck-Submission-Attempt: recovery`. Wait the full `retryAfterSeconds` after `busy`. After a lost reply, send it right away. You get the original result if the server still has it, or one fresh check.

If the recovery fails in any way, stop and let the player submit again with a new ID. That includes `busy` and `already-submitted`. Don't recover from any other refusal.

For a **deck link**, send an ID but never a recovery. The server refuses it with 400. After any failure, only the player can retry, and that press gets a new ID.

- The server remembers an ID for 24 hours. It keeps a finished reply for at most two seconds.
- An ID that shares another submission's check counts as used, even if that check was refused.
- Reusing an ID for a different deck gets 400 `bad-request` or 409 `already-submitted`, or a result the server already has for that deck. Once the first reply is gone, the server can't compare decks, so a recovery checks whatever list you send.
- `unavailable` can mean the server could not record the ID. It checked nothing.

## Suggest card names

`GET /api/suggest?q={text}` returns up to 10 card names while the player types.

```json
{
  "ok": true,
  "mode": "name",
  "query": "lightnig bolt",
  "names": [
    {
      "name": "Lightning Bolt",
      "face": "Lightning Bolt",
      "cardKey": "00000000-0000-4000-8000-000000000001",
      "tier": "fuzzy"
    }
  ],
  "confident": true
}
```

- `mode: "syntax"` means the text looks like a search expression, such as `t:creature`. There are no names to show.
- Suggestions have a 200 ms time limit. If a running search daemon or the database uses it all, you get `ok: true`, an empty list and `Cache-Control: no-store`.
- If the server can't look up names at all, you get a 503 [`unavailable`](#refusals) with `Cache-Control: no-store`. When no search daemon answers and the server has database fallback off, it arrives soon after the 200 ms limit.
- Other `ok: true` responses can be cached for an hour.
- Always let the player submit a search, even with no suggestions.

Open a chosen suggestion with its `cardKey`.

## Search for cards

`GET /api/search` finds cards and the shops that have them.

| Parameter | Required | Description |
| --- | --- | --- |
| `q` | Yes | A card name or search expression, up to 1,000 characters. |
| `page` | No | Page number, starting at 1. |
| `pageSize` | No | Results per page, from 1 to 175. The default is 175. |
| `place`, `miles` | No | A [search area](#choose-a-search-area). Send both or neither. |

Search expressions follow a subset of [Scryfall's syntax](https://scryfall.com/docs/syntax), with a few local additions.

| Example | Finds or does |
| --- | --- |
| `t:creature usd<5` | Creatures with a market price under $5 |
| `is:foil shopprice<10` | Foil copies that a shop sells for under $10 |
| `shop:test-midtown` | Cards at one shop |
| `include:unstocked` | Also lists matches that no shop has reported |
| `unique:prints` | One result per printing instead of one per card |
| `order:shopprice` | Sorts by shop price |

One copy must meet all of the conditions about copies. A cheap nonfoil and an expensive foil can't combine to match `is:foil shopprice<10`.

A part of a search that isn't supported is skipped and listed in `warnings`. A spelling suggestion may arrive as `didYouMean` when nothing matches.

### Name order

Results are sorted A to Z unless the search asks for another order. `!"Lightning Bolt"` matches any card with a face of that name, including “Emeritus of Conflict // Lightning Bolt”. To match the whole name only, use `name:/^Lightning Bolt$/`.

### Page through results

`total` is the number of results and `lastPage` is the final page. Results can move between pages as stock changes. If a saved page no longer exists, [offer the last page](cards.md#open-a-saved-search). The list of printings on a card uses [cursors](cards.md#switch-printings) instead.

Matches with no matching copies reported are left out of `cards` and `total`, and counted in `leftOut`. You could offer “Show 4 more matching cards with no copies reported” and add `include:unstocked` to `q`. Filters about copies, such as `shop:`, still need a matching copy.

**Check `coverage` before you say that something is out of stock.** Search, card and printing responses include it. It reports how many shops in the area have ever sent a stock report.

| `coverage.status` | What to tell the player |
| --- | --- |
| `no-shops` | There are no shops in this area. Offer a wider one. |
| `unknown` | No shop here has reported stock yet. |
| `partial` | Some shops have reported. Stock at the others is unknown. |
| `all-reported` | Every shop here has reported at least once. |

An empty or old report still counts, so coverage says nothing about how recent the stock is. It always covers the whole area, even when the search names one shop. Use `noStockYet` from the [shop list](#list-shops) to check a single shop.

## Choose a search area

An area is a point and a distance in miles. Without one, every listed shop is included.

Turn a city or ZIP code into a point with `POST /api/places`.

```sh
curl -X POST http://127.0.0.1:3000/api/places \
  -H 'Content-Type: application/json' \
  -d '{"q":"Owasso, OK"}'
```

```json
{
  "ok": true,
  "places": [
    {
      "name": "Owasso",
      "state": "OK",
      "kind": "city",
      "city": null,
      "county": null,
      "lat": 36.26954,
      "lng": -95.85471
    }
  ]
}
```

- `q` accepts a city, optionally with its state, or a ZIP code, up to 100 characters. Keep leading zeros. Small typos still find the city.
- Send `q` in the body only. The body can be up to 4,096 bytes.
- You get up to eight places, best match first. An empty list means nothing was found. Always let the player choose, because a misspelled or unknown city can return similar names.
- A ZIP code comes with its `city`. Show it as `74104, Tulsa, OK`.
- `county` is set only when places in the list share a name and state. Show it to tell them apart, as in `Butler, OK (Custer County)`.
- On `unavailable`, let the player try again or use their device location.
- For search-as-you-type, start after two characters, pause briefly between requests and ignore outdated responses.

Then add the point to your requests.

- For search, cards, printings and shops, add `place=36.26954,-95.85471&miles=10` to the query string. An incomplete or invalid pair is a `bad-request`.
- For a deck check, add `"area": {"place": {"lat": 36.26954, "lng": -95.85471}, "miles": 10}` to the body.

With an area, each shop has a `distanceMiles` from the point.

**Protect the player's location and decks.** Don't store typed places or results. Keep locations, deck lists and deck links out of your page URLs, shared links, logs and analytics. API URLs can contain coordinates, so check what your own server logs.

### List shops

`GET /api/shops` lists the shops in an area, nearest first. Without an area they are sorted by `slug`. Each shop includes its address, hours, weekly events and whether it was open when you asked.

`openNow` is `unknown` when we don't have the shop's hours. `eventsThisWeek` covers today and the next six days in the shop's time zone.

## Choose the printing to open

`GET /api/cards/{cardKey}` returns a card with one printing selected. By default it picks a printing that a shop in the area has. [cards.md](cards.md) explains how to choose another printing and check a shop's price.

The default can differ from the picture in search results. Search usually skips extras such as tokens and art cards, and filters such as `set:sta` change the picture. To open the printing the player saw, pass the result's `printing.scryfallId` as `printing`. A shop's lowest price may still belong to a different printing.

## Show a picture

`printing.images` lists each different picture once, in face order. Offer a flip button only when there are two. Some cards with two faces, such as split cards, have a single picture. Show a placeholder when there is none.

Image URLs can be relative. Resolve them against the response URL with `new URL(image.urls.grid, response.url)`, and keep the query string. In production, images come from `https://cards.scryfall.io`.

Show images unaltered, with the artist and copyright visible.

## Show a set symbol

On card replies, `setSymbol` is the path of the set's symbol, for the selected printing and for each entry in `printings`. Resolve it with `new URL(setSymbol, response.url)`, keep the query string and use it as an image's `src`.

The picture is one black SVG, whatever the printing's rarity. Many sets share one, such as a set and its tokens. Browsers can keep it, because a redrawn symbol gets a new address.

`setSymbol` is `null` when the set has no symbol of its own or the server has no copy of it yet. Show the set code instead. The picture's address answers JSON only when it fails, and is not part of `contract.ts`.

## Identify a listing

A listing is one shop's stock of one printing in one finish, condition and language. Identify it by those five values: shop `slug`, `scryfallId`, `finish`, `condition` and `language`.

`quantity: null` means the shop has at least one copy but did not say how many. `lastUpdated` is when the shop's stock report arrived, not when you asked for it.

## Money

Prices are US dollars in strings with two decimals, such as `"0.98"`. You can compare two strings for equality. To sort or add prices, convert them to whole cents first.

```ts
const cents = BigInt(price.replace(".", ""));
```

Use `BigInt` because a large deck total can exceed the safe integer range of a JavaScript number.

`shopPrice` is for one copy. `null` means the price is unknown. Don't show it as zero or replace it with a [market price](cards.md#display-the-selected-printing).

## Check a pasted deck list

`POST /api/deck` reports how much of a deck each shop can supply. Send it only when the player submits.

```sh
curl -X POST http://127.0.0.1:3000/api/deck \
  -H 'Content-Type: application/json' \
  -d '{"list":"4 Shock\n1 Sol Ring"}'
```

| Field | Description |
| --- | --- |
| `list` | A pasted deck list, one card per line. |
| `link` | A public or unlisted Moxfield deck link. Send either `list` or `link`. |
| `mode` | `any` (default) accepts any printing. `exact` requires the printing in the list. |
| `include` | Extra sections to compare: `maybe`, `tokens`, `planes` or `schemes`. |
| `area` | A [search area](#choose-a-search-area). |

The body can be up to 200,000 bytes. Don't add query parameters.

A card named entirely with underscores, such as `_____ (UNH) 23`, is found only by its exact name, set and collector number.

When you show results:

- If `entries` is empty, skip the shop comparison. `shops` still lists every shop, each with `covered: 0`. If `leftOut`, `notCounted` and `basicLandsLeftOut` are empty too, the list had no cards.
- Show the lines in `leftOut` so the player can fix them. A list can succeed even if no line could be read.
- Keep entries whose card was not found visible. Their `card.found` is not `card`.
- Tell the player about `basicLandsLeftOut`. Plains, Island, Swamp, Mountain and Forest are never compared, because some shops don't list them. Snow-covered basics and Wastes are compared.
- `notCounted` holds sections you did not ask for. Offer to include them.
- Unpriced copies count toward `covered` but not toward `pricedSubtotal`. Show `unpricedCopies` next to the total.
- A listing with an unknown quantity counts as one copy. `mayHaveMore` means the shop may cover more than `covered`.
- Check `noStockYet` before you describe what a shop is missing.
- `shopsLeftOut` counts shops the check could not include.

## Follow a shop link

Responses include a `goPath` wherever a player can visit a shop. Resolve it against the response URL and use the result, unchanged, as a normal link.

```ts
const href = new URL(shop.goPath, response.url).href;
```

`GET /api/go` responds with a 302 redirect to the shop's website and counts the click. Each `goPath` records where the player clicked, so use the one that belongs to the action they chose.

| The player clicks | Use `goPath` from | `from` | `printing` |
| --- | --- | --- | --- |
| A shop on a search result | The result's `shops` | `search` | Pictured printing |
| A shop in the card modal | The card response's `shops` | `card` | Selected printing |
| A price match | The match in `offer.matches` | `card` | Match's printing |
| A listing used for a deck | The line in `needs[].lines` | `deck` | Listing's printing |
| A shop in deck results | The entry in `shops` | `deck` | Absent |
| A shop in the shop list | The shop | `shop` | Absent |

The `from` and `printing` columns show what each link already contains. Don't build links yourself.

Only a real click by a player should request a shop link. Never prefetch, automate or replay it. A redirect still works if the click could not be recorded.

## Check server health

`GET /api/health` is for monitoring. It reports the database, the search daemon and place lookup, and is not part of `contract.ts`.

```json
{
  "ok": true,
  "searches": "daemon",
  "checks": [
    { "name": "postgres", "status": "ok" },
    { "name": "daemon", "status": "ok" },
    { "name": "places", "status": "ok" }
  ]
}
```

`searches` says how searches are being answered: `daemon`, `postgres` or `unavailable`. Each check's `status` is `ok`, `failed`, `stale` or `unused`.

Each search daemon, including a standby (`standby`), gets its own small test search. It is `ok` only if it has the latest published data and the API can use its reply. It is `stale` if its data isn't confirmed as the latest, and `failed` if it can't be reached or its reply can't be used. One failed daemon makes `ok` false even while `searches` stays `daemon`.

The HTTP status is 503 when the database check fails and 200 otherwise, so read `searches` and `ok` as well. Results can be up to five seconds old.

## Made-up stock in development

Test servers can contain made-up stock. Label it wherever you show it, and never use it in production.

- Listings, price matches and deck lines carry `madeUp: true`. Shops carry `madeUpStock: true`.
- Search prices have no marker. Run a [price check](cards.md#open-a-picture-or-a-shop-price) and check the listings in `offer.matches`.
- **A missing marker does not prove that stock is real.** Test data loaded from a file is not marked. Check where the data came from.
