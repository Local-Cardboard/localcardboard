# Card and printing details

Open a card with the `cardKey` from suggestions or search. Both endpoints below return [`CardFound`](contract.ts), even when no shop has reported stock. Their [refusals differ](#recover-from-an-error). Neither response can be cached.

| Request | What it opens |
| --- | --- |
| `/api/cards/{cardKey}` | The card's [current default](README.md#choose-the-printing-to-open) |
| `/api/cards/{cardKey}?printing={scryfallId}` | That printing of this card |
| `/api/printings/{printingId}` | The printing with this Scryfall ID and its card |

| Parameter | Description |
| --- | --- |
| `printing` | The printing to select. Card endpoint only. |
| `pageSize` | Printings per page, from 1 to 48. The default is 24. |
| `printingListings` | `all` (default) includes each printing's `listings`; `none` leaves them empty while keeping `shopCount` and the selected printing's `shops`. |
| `cursor` | The `nextCursor` from the last page. |
| `place`, `miles` | A [search area](README.md#choose-a-search-area). |
| `q`, `shop`, `price` | A [price check](#open-a-picture-or-a-shop-price). Card endpoint only. |

Use the IDs the API returns. Some printings are never shown, such as those with a content warning. Use the same area when you open, switch, page or check a price.

## Open a saved search

A saved search page can disappear when stock changes. Here five matches have shrunk to four, shown two per page.

```json
{ "page": 3, "pageSize": 2, "lastPage": 2, "total": 4, "cards": [] }
```

If `page > lastPage` and `total > 0`, offer the last page. Change only `page` and keep everything else. When there are no results, `lastPage` is 1 and there is no page to offer. Show any warnings, spelling suggestion and [stock coverage](README.md#page-through-results) instead.

## Switch printings

`printings` lists the card's printings. Open one by its `scryfallId`. Set code and collector number are not enough, because different art or languages can share them. The selected printing stays selected even when it is out of stock or on another page.

Printings in stock in the area come first. Within each group, released printings come before unreleased ones, then English, then regular versions (not full art, borderless or another special treatment), then the newest. Without `printing` or `cursor`, the card selects `printings[0]`.

### Filter other printings

Each entry in `printings` has its `setName`, [`setSymbol`](README.md#show-a-set-symbol) and `listings`, with every listing behind its `shopCount`. When the player filters by finish, condition or language, work out each entry again from the listings that still match.

- **Shops.** Count the different `shop` values. A shop can have several listings.
- **Lowest price.** Take the lowest `shopPrice` that isn't `null`. If every price is `null`, the price is unknown. Keep the printing and its shops visible.

```ts
const matching = printing.listings.filter((listing) => listing.finish === "foil");
const shops = new Set(matching.map((listing) => listing.shop)).size;
const prices = matching.flatMap(({ shopPrice }) => shopPrice ?? []);
const cents = (price: string) => BigInt(price.replace(".", ""));
const lowest = prices.reduce<string | null>(
  (best, price) => (best === null || cents(price) < cents(best) ? price : best),
  null,
);
```

`shop` is the shop's `slug`. Get names and distances from the [shop list](README.md#list-shops) for the same area. These listings leave out quantity and `lastUpdated`. Open the printing to get them.

### Load more printings

1. Send `nextCursor` as `cursor` to `/api/printings/{printingId}` with the selected ID. The card endpoint without `printing` may choose a new default each time.
2. Stop when `nextCursor` is `null`.
3. Remove duplicates by `scryfallId`. Stock changes can move a printing between pages, so one can repeat or be skipped. To pick up skipped printings, start again without a cursor.
4. After `invalid-cursor`, start again without a cursor.

## Display the selected printing

Use `printing` for art, finishes, legalities and market prices. When `faces` is not empty, read text, stats and [pictures](README.md#show-a-picture) from each face in order. Otherwise use the `card` and `printing` fields. Images and thumbnails can be missing.

`marketPrices` holds TCGplayer market prices from MTGJSON by finish. A finish without a price has no entry. Special foils such as galaxy foil use the `foil` price. Show each price with its date, and credit both TCGplayer and MTGJSON.

## Show rulings

`rulings` explains how the card works in play, oldest first. It is the same for every printing. Show each `text` as it is, with its date. `source` is `wotc` for Wizards of the Coast and `scryfall` for a note by Scryfall, so don't present those as official.

The list is empty when the card has no rulings or the server hasn't loaded any. The API can't tell you which, so hide the section rather than say that there are none.

## Find copies of the selected printing

`shopCount` on each entry in `printings` is the number of shops that have that printing. Read [stock coverage](README.md#page-through-results) before you explain a zero.

`shops` lists the shops in the area that have the selected printing, nearest first. Clearly show [unknown quantities](README.md#identify-a-listing), [unknown prices](README.md#money) and [made-up stock](README.md#made-up-stock-in-development). To visit a shop, use [its `goPath`](README.md#follow-a-shop-link).

## Open a picture or a shop price

**Picture.** Open the card with `printing` set to the search result's `printing.scryfallId`.

**Shop price.** Prices can change between a search and a click, so check the price again. Use the same card request and add `q`, `shop` and `price`. Send all three with `printing`, each once. `URLSearchParams` handles the encoding.

| Parameter | Value from search |
| --- | --- |
| `q` | The original search, unchanged |
| `shop` | The chosen shop's `slug` |
| `price` | That shop's `lowestShopPrice`, such as `18.55`, from `0.01` to `99999999.99` |

If `lowestShopPrice` is `null`, there is no price to check. Send the original price again if you [retry](README.md#wait-and-resend).

`printing` and `shops` still describe the printing you asked for. The result of the check is in `offer`, which has its own warnings. The server looks at the shop's current stock using your search. One copy must meet every condition, so a cheap nonfoil and an expensive foil can't combine to match `is:foil shopprice<10`.

The `unique:` option in the search decides which printings count.

- **`unique:cards` (default)** allows another matching printing of the card.
- **`unique:prints`** requires the pictured printing.
- **`unique:art`** groups results by artwork, which different cards can share. A search price can come from another card with the same art, but the check only looks at this card. The offer can then be `changed` or `unavailable` even though no stock changed.

`offer.status` tells you how the current price compares. An `unchanged` price does not guarantee that it is the same physical copy.

| `offer.status` | What to do |
| --- | --- |
| `unchanged` | Show every match at the lowest price and let the player choose. |
| `changed` | Show both prices. Ask the player to confirm the new one, even if it is lower. |
| `unavailable` | No priced copy matches. Remove the offer link and refresh the search. |

Matches can be different printings. After the player chooses one, open `/api/printings/{match.scryfallId}` and confirm that the [listing](README.md#identify-a-listing) and price are still there at `offer.shop`. If not, refresh and let the player choose again. To visit the shop, use [the match's own `goPath`](README.md#follow-a-shop-link).

## Recover from an error

- **409 `printing-unavailable`** (card endpoint). The printing is gone, hidden or belongs to another card. Keep the card open, explain what happened and let the player choose from `printings`. The response has no offer, so search again before you check a price for another printing.
- **404 `not-found`**. There is nothing to show for this ID. Refresh the list it came from.
- **A refusal with status 200** during a price check. The search itself can't run. Show the message and warnings and let the player edit it.

For other errors, see [refusals](README.md#refusals).

## Response sizes

`pageSize` only limits `printings`. By default, a response includes every listing for the selected printing and for each printing on the page, and every match in a price check. Clients that don't filter other printings can send `printingListings=none` to leave `printings[].listings` empty while keeping exact `shopCount` and the selected printing's `shops`. Ask for compressed replies. In a test with 16 shops and 3,216 listings on a page of 48 printings, compression cut the response from 444 KB to 25 KB.

## Price check examples

### One picture and a different printing at the shop

Search pictures Lightning Bolt M11 #1, but Test Midtown's $2.01 price is for LEA #2. The match and its shop link point to LEA #2. This is part of the card response.

```json
{
  "printing": { "setCode": "m11", "collectorNumber": "1" },
  "offer": {
    "shop": "test-midtown",
    "status": "unchanged",
    "previousPrice": "2.01",
    "currentPrice": "2.01",
    "matches": [
      {
        "setCode": "lea",
        "collectorNumber": "2",
        "scryfallId": "00000000-0000-4000-8000-000000000002",
        "goPath": "/api/go?shop=test-midtown&from=card&printing=00000000-0000-4000-8000-000000000002"
      }
    ]
  }
}
```

If the price then rises to $3.00, the same check returns `changed` with a `currentPrice` of `"3.00"`. If the shop no longer has a priced match, the card still opens and `offer` looks like this.

```json
{
  "shop": "test-midtown",
  "previousPrice": "2.01",
  "warnings": [],
  "status": "unavailable",
  "currentPrice": null,
  "matches": []
}
```

## Try the client

The [sample client](card-trip.ts) walks through a full visit: suggest, search, open a card, check a price, check a deck and request a shop link. **It records one shop click**, so run it only on a disposable local [verification copy](../../.agents/skills/verify-localcardboard/features/card-trip.md) with made-up stock. Never use a shared or live server. Use Node 26. The client stops under Bun, which can repeat a counted visit after a lost connection.

1. Build and start the copy's API in production mode as in the recipe. Set `BASE` to its HTTP loopback `prod site` URL. Run from that copy's checkout.
2. Count `shop_click` rows on the copy. Save a new random marker as the shop's phone in the copy's database, then run the client once. It stops before anything else unless `GET /api/shops` shows that marker, so a site that reads another database never gets the visit.

   ```sh
   MARKER=$(cat /proc/sys/kernel/random/uuid)
   apps/api/src/tools/lcb-verify.sh sql mark "UPDATE shop SET phone='$MARKER' WHERE slug='board-wipe-owasso'"
   node docs/api/card-trip.ts "$BASE" board-wipe-owasso "$MARKER"
   ```

3. At `step: "visit"` the client stops at the 302. Compare `location` with the shop's website and verify one new click for the shop, page `card` and first match's printing. **Never follow the external redirect or retry the shop link**, even if the reply was lost.

The client opens the suggestion's default and the search picture separately. It tries another printing on the page if available.

- If the picture disappeared, the example tries the first alternative and stops at `replaced` on success, before pricing or visiting. In the app, let the player choose.
- `no-match` means the search result didn't pair this card with this shop. Check warnings and stock coverage. `unpriced` means the shop gave no price.
- A changed or unavailable offer stops at `price`. For an unchanged offer the client requests two copies of the first match's printing with an `exact` pasted deck. One copy each of two different printings won't do.
- The client checks the listings used for the deck against the offer, their count and subtotal before requesting the match's link. On a mismatch, recheck stock before following the shop link. See the [client tests](../../apps/api/test/card-trip.test.ts) for interruptions and lost replies.
