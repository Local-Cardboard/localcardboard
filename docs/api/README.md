# Player API contract

Use [contract.ts](contract.ts) for fields and types, this guide for shared behavior and [cards.md](cards.md) for printing choices and shop offers.

| Route | Player action |
| --- | --- |
| `GET /api/suggest` | [Type a name](#suggestions-answer-in-time-or-with-no-names) |
| `GET /api/search` | [Find cards](#name-order) and [page through results](#page-through-results) |
| `GET /api/cards/{cardKey}` | [Open a card](#choose-the-printing-to-open) or [check a shop price](cards.md#open-a-picture-or-a-shop-price) |
| `GET /api/printings/{printingId}` | [Open a specific printing](cards.md#switch-printings) |
| `POST /api/places` | [Choose a city or ZIP code](#choose-a-search-area) |
| `GET /api/shops` | [List shops in the area](#choose-a-search-area) |
| `POST /api/deck` | [Check a pasted list or Moxfield link](#check-a-pasted-deck-list) |
| `GET /api/go` | [Follow a shop link](#follow-a-shop-link) |

## Use the contract

In this repository, declare `"@localcardboard/contracts": "workspace:*"` in the consumer's `devDependencies`. Run `bun install` at the repository root and commit the root lockfile. The [private workspace](../../packages/contracts/index.ts) re-exports only types from [contract.ts](contract.ts). The backend owns the schemas, runtime validation and business logic.

```ts
import type { Reply, Responses } from "@localcardboard/contracts";
```

For a standalone client, copy [contract.ts](contract.ts) unchanged. It has no imports. See the [standalone client](card-trip.ts) and [safe run instructions](cards.md#try-the-client).

`Responses` lists JSON replies by route and status. `Reply<"GET /api/search">` covers all search replies. Use `PlacesRequest` and `DeckRequest` for POST bodies.

After changing the [schemas](../../apps/api/src/lib/contract.ts), run `npm run contract:types`. The [contract tests](../../apps/api/test/contract.test.ts) check generation, typecheck the client in isolation and validate sample replies by route and status. TypeScript alone doesn't validate incoming JSON.

## Read a reply

Check the body's `ok` even on HTTP 200. On `true`, use the answer and show any warnings. On `false`, show `message` and follow `refusal` below. For example, `/api/search?q=` returns 200 `empty` so the player can edit. With `?q=bolt&page=0`, the client must fix the page number (400).

If JSON parsing fails or `ok` isn't a boolean, handle it like `unavailable` and keep the input. The example client throws in these cases. It checks selected values along the way, without validating the full schema. A successful [shop redirect](#follow-a-shop-link) has no JSON body.

### Refusals

| Status | Refusal | Routes | Next action |
| --- | --- | --- | --- |
| 200 | `empty`, `too-long`, `nul-character`, `all-ignored`, `option-in-brackets`, `unpaired-bracket` | Search, cards | Show warnings and let the player edit `q`. On cards this applies only to a [price check](cards.md#open-a-picture-or-a-shop-price). |
| 200 | `too-slow` | Search | Show warnings and ask the player to narrow the search. Never resend automatically, even if the same search might succeed later. |
| 200 | `unreadable-place` | Places | Let the player edit the city or ZIP code. |
| 200 | `unreadable-list`, `unreadable-link` | Deck | Let the player edit the list or link. |
| 400 | `bad-request` | Search, cards, printings, shops, places, deck | Fix the parameters or body before resending. |
| 400 | `invalid-cursor` | Cards, printings | [Restart without a cursor](cards.md#switch-printings). |
| 404 | `not-found` | Cards, printings, shop link | Refresh the search, suggestions or shop list that supplied the ID. |
| 404 | `not-found-or-private`, `private` | Deck | Ask for a public or unlisted Moxfield link or a pasted list. |
| 409 | `printing-unavailable` | Cards | Keep the card open and [offer the returned alternatives](cards.md#recover-from-an-error). |
| 413 | `too-large` | Places, deck | Send a smaller body. More than 8 MiB past the limit, the server closes the connection and the sender may miss the reply. |
| 502 | `mismatch`, `shape`, `upstream-too-large`, `aborted`, `trouble` | Deck | The Moxfield reply couldn't be used. Offer a paste. |
| 503 | `busy` | Search, cards, printings, deck | [Wait and resend once](#wait-and-resend) for search, cards, printings or a pasted list. Leave deck links to the player. |
| 503 | `timed-out` | Cards, printings, shops, shop link, deck | For cards, printings and shops, [check the wait](#wait-and-resend). For a shop link or deck, leave the next attempt to the player. |
| 503 | `paused`, `upstream-busy` | Deck | Moxfield reads are on hold. Offer a paste. |
| 503 | `unavailable` | Suggestions, search, cards, printings, shops, shop link, deck | Keep the input and let the player try later. |
| 503 | `unconfigured` | Deck | This server can't read Moxfield links. Offer a paste. |

### Wait and resend

Allow **one automatic extra attempt per request**. Keep the request identical, including any quote. A dropped connection and a short wait share that one attempt. If it fails, stop and keep the player's input.

- **After a refusal.** For search, cards, printings and shops, resend only if `retryAfterSeconds` asks for a few seconds. For a pasted list, this also requires `busy`. Wait the full delay first. The [example](card-trip.ts) uses a five-second cutoff.
- **Lost reply.** If the connection breaks before a read finishes, you may repeat that GET once, except for a shop link. Never repeat a POST after a lost reply. Require a new player submission for both deck links and lists.
- **Deck links.** Only the player can retry a deck link, even after a busy reply.
- **Shop links.** Never retry a shop link. The click may already have counted even if the reply was lost.

`busy` asks for one second. `timed-out` and `paused` can also carry `retryAfterSeconds`. It matches `Retry-After`. Respect it even for manual retries. For a long delay or a refusal without a delay, never resend automatically. Follow the [refusal table](#refusals).

[Byte-for-byte identical deck submissions](../architecture.md#6-privacy-and-shop-clicks) can share a check within one process, even across players. For up to two seconds after completion, a repeat can reuse the Local Cardboard reply without another stock check or Moxfield read. Repeats don't extend this window. The server never keeps 503s, oversized replies or aborted checks for later reuse. The same retry rules apply.

### Suggestions answer in time or with no names

Send the typed text as `q`. Read `names` only in `mode: "name"`. At the 200 ms limit, suggestions return 200 with `ok: true`, an empty name list and `Cache-Control: no-store`. Timely answers can be cached for an hour. Let the player keep typing or search even when [autocomplete](../../GLOSSARY.md#finding-a-card) has no suggestions.

## Choose a search area

Send `POST /api/places` with only a string field `q` in the JSON body, for example `{"q":"Owasso, OK"}`. Use no query parameters. Keep typed places and replies out of storage. Keep locations, deck contents and deck links out of page URLs, shared searches, logs and analytics. Even development servers can log API URLs.

- Accept a city with optional two-letter state or a five-digit ZIP as text, preserving leading zeros. Start suggestions after two characters, pause briefly and discard stale replies. A comma ends the city name, so `Owasso, O` can suggest Owasso, OK. Curly apostrophes and spaces for hyphens work.
- Show up to eight choices, exact matches before prefixes, ordered by name then state within each group. Offer a state to narrow common names or a ZIP for duplicate city and state pairs. Census places cover the US and Puerto Rico. Some ZIPs have no Census area.
- An unknown place returns `{"ok":true,"places":[]}`. Say so only on submission. Blank or unusable text, NUL or over 100 UTF-16 units gives `unreadable-place`. The body limit is 4,096 bytes. Replies use `no-store`.

Use the chosen point and a positive radius. Distances run from that point to each listed shop.

- For search, cards, printings and shops, send `place=36.287217,-95.835365&miles=10` separately from `q`. The first value of each parameter counts. An invalid or incomplete pair gives 400.
- For a deck, put `"area":{"place":{"lat":36.287217,"lng":-95.835365},"miles":10}` in the body.
- Omit the area to count all listed shops. Then `distanceMiles` is absent. Zero means the shop is at the chosen point.

`GET /api/shops` lists counted shops nearest first, breaking ties by slug. Without an area it sorts by slug. `openNow` uses each shop's local hours at the same instant. Missing hours mean `unknown`. [Events this week](../../GLOSSARY.md#shops) include today and the next six local days.

## Name order

Send up to 1,000 characters in `q`. Search defaults to A–Z unless the player specifies a sort. “Emeritus of Conflict // Lightning Bolt” comes before “Lightning Bolt”. `!"Lightning Bolt"` matches both because it can match a face. Use `name:/^Lightning Bolt$/` for the whole name.

Suggestions rank an exact name first. Open the chosen `cardKey` directly.

## Page through results

Search starts at `page=1`. Use positive whole numbers and a `pageSize` of 1–175 (default 175). The server calculates `lastPage` from `total` and `pageSize`, excluding `leftOut`. Matches can move between requests. [Recover a saved page](cards.md#open-a-saved-search) if it disappears. [Printing lists](cards.md#switch-printings) use cursors instead.

**Read stock coverage before describing zero results or missing stock.** Search, cards and printings report `coverage` on success. The card route also includes it with 409 alternatives. `countedShops` counts listed shops in the area. `shopsWithArrivals` counts those that ever sent an accepted list.

| `coverage.status` | What to tell the player |
| --- | --- |
| `no-shops` | No listed shops in the area. Offer a wider area. |
| `unknown` | Shops are in the area, but none has reported stock. |
| `partial` | Show how many shops reported. Stock at the others is unknown. |
| `all-reported` | Every counted shop has reported at least once. |

An empty or old list counts. A refused first list doesn't. Stock coverage says nothing about freshness. Never infer zero copies from a missing report. A search that runs out of time returns `too-slow`. No search refusal carries coverage.

Stock coverage spans the whole area even with `shop:`, grouping, `include:unstocked` or a page past the end. Check `noStockYet` in `GET /api/shops` for one shop.

By default, `leftOut` counts matches omitted from `cards` and `total` because no [matching copies](../../GLOSSARY.md#search) were reported. Both counts use cards (`unique:cards`), printings (`unique:prints`) or artworks (`unique:art`). For `leftOut: 4` on a plain search, offer “Show four more matching cards with no copies reported.” Add `include:unstocked` to the same `q` to count those matches in `total` and set `leftOut` to zero. Copy filters such as `shop:` still require a matching copy.

## Choose the printing to open

Open a suggestion with `GET /api/cards/{cardKey}`. Without `printing`, the card considers every [shown printing](../../GLOSSARY.md#cards), including extras. It opens the first in [printing order](cards.md#switch-printings), favoring stock at counted shops. With no reported copies, the usual order applies.

Plain search skips [extras](../../GLOSSARY.md#search). If a stocked extra is the default, search in the same area can picture another printing or omit the card when only extras are stocked. `include:extras` and `unique:art` both admit extras. Filters such as `set:sta` can also change the picture.

Stock can change the default. Save `printing.scryfallId` to [open the pictured printing or check a price](cards.md#open-a-picture-or-a-shop-price). The shop's lowest price may belong to a different printing.

## Show a picture

Search results and card pages list each distinct picture once in `printing.images`, in face order even for a back-name match. Use the original zero-based `face` number. An earlier face may lack a picture. Offer a flip only for two pictures. Split and Adventure cards can share one picture across both faces. Use placeholders for missing images.

Resolve references with `new URL(image.urls.grid, response.url)` and keep the cache stamp. Allow `https://cards.scryfall.io` for player images. Relative paths from the [development asset server](../agents/dev-assets.md) resolve against its own reply URL. Keep its address out of production builds. Show images unaltered with artist and copyright visible.

## Identify a listing

Each `StockLine` in a shop's `lines` represents one [listing](../../GLOSSARY.md#stock). Match it by **shop slug, printing Scryfall ID, finish, condition and language**. Several physical copies can share a listing. Replies use `language`. [Stock files](../agents/database.md#shops-and-stock) for `import:stock` use `lang`. `import:shops` loads shop details and schedules.

Use the selected printing and shop for listings on the card page, `offer.shop` and the match's ID for offers, and `shops[].shop.slug` and the listing's printing ID for decks. `inStock: true` with `quantity: null` means at least one copy, count unknown. `lastUpdated` dates the stock arrival in UTC even if nothing changed. Reading a listing today doesn't make it fresh.

## Money

`Money` is USD text with two decimals. Compare the canonical strings directly for equality. For ordering and arithmetic, convert each amount to whole cents with `BigInt(text.replace(".", ""))`. A [deck subtotal](../../apps/api/test/deck-endpoint.test.ts) can exceed the safe integer range in cents.

`shopPrice` is per copy. A null price means the shop price is unknown. Never replace it with zero or a [market price](cards.md#display-the-selected-printing).

## Check a pasted deck list

Send `POST /api/deck` only on explicit submission. Use a JSON body of at most 200,000 bytes with exactly one of `list` and `link`. No query parameters. See `DeckRequest` for options and [retry rules](#wait-and-resend) before resending.

- `{"list":"1 Shock\n???"}` checks one Shock and puts line 2 in `leftOut`. Show unreadable lines and unknown boards for editing. Even `{"list":"???"}` succeeds. A NUL in the paste refuses the whole list with `unreadable-list`.
- If `entries` is empty, skip the shop comparison. Every counted shop still appears with `covered: 0`, `needs: []` and `pricedSubtotal: "0.00"`. Explain `notCounted` sections and let the player include them next time, for example with `"include":["maybe"]`. If `leftOut`, `notCounted` and `basicLandsLeftOut` are empty too, the paste held no cards.
- Plains, Island, Swamp, Mountain and Forest never count toward coverage, the subtotal, `exactShortfall` or the order of shops, in either mode, because some shops may not list them. The check decides by the card it found, so a set and number or another name changes nothing. Show `basicLandsLeftOut` so the player knows the check skipped them. Snow-covered basics and Wastes count like any other card.
- Keep unresolved entries visible. The default `any` mode allows other printings of the card. `exact` requires the resolved printing. Check the actual [listing](#identify-a-listing) before applying a quote.
- `shopsLeftOut` counts shops the check didn't reach. Check `shop.noStockYet` before describing a shortfall. An unknown quantity covers one copy per listing and `mayHaveMore` flags possible undercounts. Unpriced copies count toward [deck coverage](../../GLOSSARY.md#decks) but stay out of `pricedSubtotal`. Show `unpricedCopies` with it.

## Follow a shop link

Use the `goPath` from the action the player chose, even when several links name the same shop. Resolve it against the API reply URL and use the result unchanged as a normal link's `href`, for example `new URL(match.goPath, response.url).href`.

| Action | `shop` comes from | `from` | `printing` |
| --- | --- | --- | --- |
| Search result's shop | Result shop's slug | `search` | Pictured printing |
| Open printing's shop | Selected printing's shop slug | `card` | Open printing |
| Shop price match | `offer.shop` | `card` | Chosen match's printing |
| Listing used for a deck | `shop.slug` on the shop comparison | `deck` | Listing's printing |
| Deck shop | `shop.slug` on the shop comparison | `deck` | Absent |
| Shop list | Listed shop's slug | `shop` | Absent |

Only the player follows a [shop link](../../GLOSSARY.md#shops). Never prefetch, automate or replay it. A 302 has no body. Its `Location` points to the listed shop's current `website`. A redirect can succeed even if recording the click fails. On 404, refresh the list or page that supplied the link.

## Made-up stock in development

Label test inventory wherever it appears. Keep it out of production.

- `madeUp: true` marks listings, offer matches and deck lines from the `made-up` source used by `dev-stock`.
- `import:stock` records the source as `import-stock` even for a synthetic file. When that file replaces a `made-up` listing, the marker disappears. **An absent marker does not prove the stock is real.**
- `GET /api/shops` shows `madeUpStock: true` while the shop has any `made-up` listings. Search prices have no marker. Check the matching listings in the offer for a specific quote. Verify where the inventory came from before treating it as real.
