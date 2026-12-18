# Player API contract

The web app reads eight routes. [contract.ts](contract.ts) types every JSON reply they send. This guide gives the rules the types cannot express.

| Route | What the player does | Details |
| --- | --- | --- |
| `GET /api/suggest` | Types a name | [Suggestions](#suggestions-answer-in-time-or-with-no-names) |
| `GET /api/search` | Searches for cards | [Paging](#page-through-results), [name order](#name-order) |
| `GET /api/cards/{cardKey}` | Opens a card or checks a shop price | [Card and printing details](cards.md) |
| `GET /api/printings/{printingId}` | Opens one printing | [Card and printing details](cards.md) |
| `POST /api/places` | Chooses a city or ZIP code | [Search area](#choose-a-search-area) |
| `GET /api/shops` | Lists shops | [Shop links](#follow-a-shop-link) |
| `POST /api/deck` | Checks a deck | [Pasted lists](#check-a-pasted-deck-list), [refusals](#refusals) |
| `GET /api/go` | Follows a link to a shop | [Shop links](#follow-a-shop-link) |

## Use the contract

Copy [contract.ts](contract.ts) into the client as it is. It has no imports and needs no backend package.

```ts
import type { Reply } from "./contract";

const response = await fetch(url);
const reply: Reply<"GET /api/search"> = await response.json();
if (reply.ok) show(reply.cards);
else explain(reply.refusal, reply.message);
```

`Responses` lists each route's replies by HTTP status. `Reply<Route>` is every reply that route can send. The [example client](card-trip.ts) imports only this file and typechecks outside this repository. See [how to run it](cards.md#try-the-client).

The file is generated from the [schemas](../../src/lib/contract.ts) the server's own code is typed by. After a schema change, run `npm run contract:types`. [A test](../../test/contract.test.ts) fails when the published file is out of date. The same test file copies the contract and the example client into an empty folder and typechecks them there. The route tests check each real reply against the schema for its route and status. A reply with a renamed, missing or extra field fails them.

A crash or a proxy can still send a body the contract does not list. Treat a body that is not JSON, or has no boolean `ok`, as `unavailable`.

## Read a reply

Check `ok` first. Every JSON reply has it.

- `ok: true` is the answer.
- `ok: false` is a refusal. It always has a `refusal` code and a `message`, one plain sentence a player can read. Some refusals add fields, such as `warnings` or `printings`.

The HTTP status says who acts next. Each refusal code has one status on every route.

| Status | Meaning | Who acts next |
| --- | --- | --- |
| 200 | The server answered. With `ok: false`, the player's own text can't be used as written, or asks for more than one search may do. | The player edits the search, the pasted list or the deck link. |
| 400, 404, 409, 413 | This request can't be answered as sent. | The client sends something different. |
| 502, 503 | The server did not finish. Nothing is wrong with the request. | The client waits, then resends or lets the player try again. |

`GET /api/search?q=` gives 200 with `ok: false` and `empty`. The player typed that text, and the same text always gets the same refusal. `GET /api/search?q=bolt&page=0` gives 400 with `bad-request`. The client built that page number, and a player cannot fix it. The pasted list and the deck link follow the same split from the body's other fields.

A search that uses up its time gives 200 with `too-slow`. The reply asks the player to narrow the search ([decision 71](../adr/0071-search-length-and-time-limits.md), [decision 164](../adr/0164-each-heavy-kind-of-request-gets-a-pool-of-its-own.md)). The time-out can't tell a broad search from a slow moment on the server, so the same search can succeed later. Still, never resend it by yourself. A full line is different. The server never started that search, so `busy` is a 503 with a wait.

### Refusals

| Status | Refusal | Routes | Next action |
| --- | --- | --- | --- |
| 200 | `empty`, `too-long`, `nul-character`, `all-ignored`, `option-in-brackets`, `unpaired-bracket` | Search, cards | Show `message` and `warnings`. Let the player edit the search. The card route sends these only for the search behind a [shop price check](cards.md#open-a-picture-or-a-shop-price). |
| 200 | `too-slow` | Search | The search used up its time. Show `message` and `warnings`. Let the player narrow the search. Never resend it by yourself. |
| 200 | `unreadable-place` | Places | Show `message` and let the player edit the city or ZIP code. |
| 200 | `unreadable-list`, `unreadable-link` | Deck | Show `message`. Let the player edit the list or the link. |
| 400 | `bad-request` | Search, cards, printings, shops, places, deck | Fix the request. `message` names the parameter. Never resend it unchanged. |
| 400 | `invalid-cursor` | Cards, printings | [Start the list again](#page-through-results) without a cursor. |
| 404 | `not-found` | Cards, printings, shop link | Refresh the search, suggestion or shop list the ID came from. |
| 404 | `not-found-or-private`, `private` | Deck | Moxfield shows no such deck. Ask for a public link or a pasted list. |
| 409 | `printing-unavailable` | Cards | Keep the card open. Offer `printings` from the same reply. See [recovery](cards.md#recover-from-an-error). The printing route gives 404 for a printing that left. |
| 413 | `too-large` | Places, deck | Send a smaller body. Past 8 MiB over the limit the server stops reading and closes the connection, and a client still sending may miss this reply. |
| 502 | `mismatch`, `shape`, `upstream-too-large`, `aborted`, `trouble` | Deck | Moxfield's answer couldn't be used. Offer a pasted list. |
| 503 | `busy` | Search, cards, printings, deck | [Wait and resend once](#wait-and-resend) for a search, card, printing or pasted list. Only the player can retry a deck link. |
| 503 | `timed-out` | Cards, printings, shop link, deck | The server ran out of time. For cards and printings, [wait and resend once](#wait-and-resend) when the reply says how long. For a shop link or deck, let the player try again. |
| 503 | `paused`, `upstream-busy` | Deck | Moxfield reads are on hold. Offer a pasted list. |
| 503 | `unavailable` | Suggestions, search, deck | Keep the player's input. Let them try again later. |
| 503 | `unconfigured` | Deck | This server can't read Moxfield links. Offer a pasted list. |

[One table](../../src/lib/refusal.ts) holds each code's status. [A test](../../test/contract.test.ts) checks it against every route's schema in both directions. It also checks the codes and routes in the table above.

### Wait and resend

A `busy` reply carries `retryAfterSeconds`. So can `timed-out` and `paused`. Wait at least that long before sending the same request again. The wait is advice, and the next try can still be refused. The `Retry-After` header holds the same number.

- For searches, cards and printings, resend once after a wait of a few seconds. `busy` asks for one second.
- Only the player can retry a deck link, even after a busy reply. You may resend a pasted list once, only after waiting the few seconds requested in a `busy` reply. If a reply is lost, require a new player submission for both links and lists.
- For a longer wait, show `message` and keep the player's input. A paused Moxfield read can ask for 15 minutes or more.
- After a refusal without `retryAfterSeconds`, never resend by yourself.
- Never resend a shop link. A lost reply may already have counted the click.

A dropped connection is the one other reason to resend by yourself. If the connection breaks before the whole reply arrives, you may resend a read once. This resend is allowed, not required. Never resend a POST or a shop link this way. The server may already have acted on it.

Each request gets at most one automatic extra attempt in total. It is either the resend after a dropped connection or the resend after a short wait, never both. If the second attempt also fails, stop. After a refusal, take the next action its code names under [Refusals](#refusals). After a lost connection, keep the player's input and let them try again.

The [example client](card-trip.ts) follows this rule. It resends after a wait of five seconds or less.

Browsers can silently repeat deck posts after a connection reset. To save work and Moxfield reads, one process may [share a check for identical body bytes](../../GLOSSARY.md#decks) or reuse its reply for up to two seconds afterward. A restart, another process or early eviction can mean a fresh check. Oversized replies, 503s and aborted checks are never kept for reuse. The retry rules above still apply.

### Suggestions answer in time or with no names

`GET /api/suggest` never refuses for time. After 200 ms it answers 200 with `ok: true` and no names, and `Cache-Control: no-store`. The player is still typing, so the next keystroke asks again. An answer in time can be kept for an hour.

## Choose a search area

Send `POST /api/places` with a JSON body such as `{"q":"Tulsa, OK"}` and no URL parameters. Even development servers can log URLs. Keep the typed place and reply out of URLs, logs, storage and shared searches. Every reply carries `Cache-Control: no-store`.

```json
{"ok":true,"places":[{"name":"Tulsa","state":"OK","kind":"city","lat":36.127949,"lng":-95.902316}]}
```

- Send a city, optionally followed by a two-letter state code, or a five-digit ZIP as text. `Tulsa`, `tulsa ok` and `Tulsa,OK` all work. A curly apostrophe counts as a straight one, and a space counts as a hyphen, so `O’Fallon` and `Winston Salem` work too. A ZIP keeps leading zeros and has `kind: "zip"`, the code as `name` and `state: null`.
- Start suggesting at two characters. Wait for a pause in typing before you send, and drop a reply whose text no longer matches the input. The server sends exact matches first, then names and ZIPs that start with the text, each sorted by name, then state. It sends up to eight choices. A comma ends the city name, and the text after it starts the state. `Tulsa, O` offers Tulsa, OK, and `West, OK` offers nothing. For a common name like Springfield, let the player add a state to reach more choices. Two points can share both name and state. In that case offer a ZIP lookup.
- An unknown place gives `{"ok":true,"places":[]}`. While the player types, show nothing for it. Say the place is unknown only after the player submits. Blank text, more than 100 UTF-16 units, a NUL or unusable text gives `unreadable-place`. Send only the string field `q`. The whole body must fit in 4096 bytes.
- The Census files cover the US and Puerto Rico. A city can also be a town or other Census place. Some postal codes have no Census ZIP area. Distances run from the area's representative point to each shop's own coordinates.

After the player chooses, send `place=36.127949,-95.902316&miles=10` with search, cards, printings or shops, using the chosen distance. On a deck check send `"area":{"place":{"lat":36.127949,"lng":-95.902316},"miles":10}`. Leave the area out of the card search text.

## Money

Every amount is `Money`: US dollars as decimal text with two decimals, such as `"0.98"`. This covers `shopPrice`, `lowestShopPrice`, `currentPrice`, `previousPrice`, `pricedSubtotal`, an event's `fee` and a market `price`.

- Equal text is an equal amount. `"0.98" === "0.98"`.
- For arithmetic, use whole cents: `BigInt(text.replace(".", ""))`.
- `null` means the shop quoted no price. Never show it as zero.
- A deck's `pricedSubtotal` can pass 2^53 cents. A JSON number would lose a cent there. [A test](../../test/deck-endpoint.test.ts) checks such a subtotal to the cent.

Shop prices and market prices never share a field. `shopPrice`, `lowestShopPrice` and an offer's prices are what a shop asks. `printing.marketPrices` holds TCGplayer's market price by finish, with its date.

## Identify a copy

A stock line is one shop's copies of one printing in one finish, condition and language. Those five values identify it on every route.

| Value | Card and printing routes | Shop price matches | Deck lines |
| --- | --- | --- | --- |
| Shop | `shops[].slug` | `offer.shop` | `shops[].shop.slug` |
| Printing | `printing.scryfallId` | `scryfallId` | `scryfallId` |
| Finish, condition, language | `finish`, `condition`, `language` | the same | the same |

`language` is a Scryfall language code, such as `en` or `ja`. No reply uses `lang`. A stock file a shop sends still calls it `lang`. That is the [import format](../agents/database.md), not a reply.

## Show a picture

Every picture is a `CardImage` with a `face`, a `name` and three `urls` (`thumb`, `grid`, `display`).

Search, card and printing replies list each distinct picture once in `printing.images`. In search, read it on each entry in `cards`. The pictures belong to that result's `printing.scryfallId`, including with `unique:prints`, `set:sta` and `include:unstocked`. Use that ID to open the printing.

| Printing | Search result | Card or printing page | `faces[].image` on the page |
| --- | --- | --- | --- |
| One face | One picture | One picture | `faces` is empty |
| Delver of Secrets (ISD 51) | Front and back | Front and back | Each face has its own |
| Fire // Ice (DMR 215) | One shared picture | One shared picture | Both faces carry that picture |
| No picture stored | Empty list | Empty list | `null` on each face |

Pictures stay in face order even when the search matches a back name. Searching for Insectile Aberration still gives Delver of Secrets first. If you offer a flip, check for two pictures. Use each picture's `face` for previews. It keeps the original zero-based face number even if an earlier face has no picture.

Each `UrlReference` can be an absolute URL or a path. Resolve it against the reply URL and keep the cache stamp. If there is no picture, leave a placeholder.

```ts
const front = printing.images.find((picture) => picture.face === 0);
const src = front ? new URL(front.urls.grid, response.url).href : null;
```

The same code works for both sources.

- **Production.** The player API sends absolute URLs on Scryfall's image host, `https://cards.scryfall.io`. Allow that host wherever the web app lists image sources. The player API serves no pictures itself.
- **Local previews.** The [development asset server](../agents/dev-assets.md) sends the same `CardImage` shape with paths such as `/images/{scryfallId}/{face}/grid.webp`. They resolve to the asset server's own address.

Keep the asset server's address in a development-only setting. A production build must never hold it. The player routes never call it.

The printing list on a card page offers one small link per entry in `printings[].thumbnail`.

Show each picture as supplied, with the artist and copyright visible. Never crop or alter it.

## Choose the printing to open

A suggestion gives a card key without a printing. `GET /api/cards/{cardKey}` then opens the card's first printing in this order.

1. Printings a counted shop has in stock come first.
2. Then the [usual order](cards.md#switch-printings): released, English, traditional treatment, latest release.

So a card opens on a printing the player can buy nearby when there is one. With stock unknown or no stock, the usual printing opens.

A plain search for the card pictures the same printing in the same area, with one exception. A plain search leaves out [extras](../../GLOSSARY.md), such as art-series cards and gold-bordered memorabilia. The card route counts every shown printing, so it can open on an extra that is in stock. The plain search then pictures another printing, or leaves the card out when no other printing is in stock. With `include:extras` the search pictures the same one.

To open what the search pictured, send that printing's ID.

- **An explicit choice wins.** `?printing=` or the printing route opens that printing, in stock or not.
- **A filtered search can picture another printing.** `set:sta` pictures the STA printing. Send the pictured ID to keep it.
- **The picture is not the copy behind a price.** A shop's `lowestShopPrice` can belong to another printing. The [shop price check](cards.md#open-a-picture-or-a-shop-price) names the matching printing.
- **The choice follows stock.** A link without `printing` can open another printing tomorrow. To keep what the player saw, save the printing ID.

## Page through results

The two lists page differently on purpose.

| | Search results | A card's printings |
| --- | --- | --- |
| Fields | `page`, `pageSize`, `lastPage`, `total` | `cursor`, `nextCursor` |
| Why | A player jumps to a page and saves its link. | A player only asks for more. |
| When data changes | A page can hold other cards. | The list can skip or repeat a printing. |

**Show unstocked matches.** Read `coverage` before describing a zero or a `leftOut` count. Search uses the [same stock coverage as the card route](cards.md#find-copies-of-the-selected-printing).

| `coverage.status` | What the search checked |
| --- | --- |
| `no-shops` | No listed shops counted. Offer a wider area. |
| `unknown` | Shops counted, but none has sent an accepted stock list. Their stock is unknown. |
| `partial` | Some counted shops sent stock. Show how many. Stock at the others is unknown. |
| `all-reported` | Every counted shop sent at least one accepted list. An empty list counts. |

`coverage.countedShops` counts listed shops in the search area. Without an area, every listed shop counts. `coverage.shopsWithArrivals` counts those with at least one stock arrival on record. A refused first list leaves stock unknown. Neither count tells you whether stock is fresh. Never treat a missing report as zero copies.

Only a found search reply (`ok: true`) carries `coverage`. A found reply never comes from a read that stopped early, even when its page is empty. `unknown` and `partial` describe shops that have never reported. A stock read that runs out of time gives a `too-slow` refusal. No search refusal carries `coverage`.

Coverage depends only on the counted shops and their stock arrivals. Search text, including `shop:`, `unique:` and `include:unstocked`, never changes it. A page past the last has the same coverage. With `shop:`, coverage still describes the whole area, not the named shop. To learn whether one shop has reported, read `noStockYet` in `GET /api/shops`.

By default, `leftOut` counts matches with no matching copies reported. Search omits them from `cards` and `total` and calculates `lastPage` from `total` alone. Both counts use cards by default (`unique:cards`), printings with `unique:prints` and distinct artworks with `unique:art`.

For example, with `leftOut: 4` on a plain search, say "Four more cards match, with no matching copies reported." Offer the same search with `include:unstocked` added to `q`. Those matches then count toward `total` and `leftOut` is zero.

In a deck reply, `leftOut` lists lines the server couldn't read and boards it didn't recognize.

**Reopen a saved search.** A saved link can ask for page 3 after the matches shrink to two pages. The reply keeps `page: 3`, gives `lastPage: 2` and has no cards. Offer `lastPage`. Change nothing else in the link.

**Continue a list of printings.** Send the previous `nextCursor` as `cursor` and stop at `null`. Each request reads current records, and the order puts stocked printings first. So a printing that gains or loses stock between two requests can move across the cursor.

- Drop any printing whose `scryfallId` the list already shows.
- Continue on `/api/printings/{printingId}` with the open printing's ID. The card route without `printing` chooses again on each request, so the picture could change mid-list.
- On `invalid-cursor`, start again without a cursor. The cursor was sent twice or is not a printing ID, its printing left the card, or it now names the last printing in the list.
- To be sure the list is whole, read it again from the start.

Tests cover [a shrunken search](../../test/search-endpoint.test.ts) and [a list continued after stock changes](../../test/card-default-printing.test.ts).

## Name order

A plain search lists cards by name from A to Z. "Emeritus of Conflict // Lightning Bolt" comes before "Lightning Bolt". With `pageSize=1`, page 1 is the Emeritus card.

This is deliberate. [Decision 55](../adr/0055-scryfall-search-syntax-at-launch.md) commits search to Scryfall's syntax and defaults, and Scryfall lists these two cards in the same order. The search daemon and Postgres agree on it.

- Suggestions rank the exact name first. Open a suggestion by its `cardKey`. Never search for its name to find it.
- For one card by exact name, search `name:/^Lightning Bolt$/`. `!"Lightning Bolt"` also matches a face, so it finds both cards.
- An explicit sort such as `order:released` or `direction:desc` is kept as typed.

## Check a pasted deck list

A line the server can't read goes in `leftOut`. Even `{"list":"???"}` gives 200 with `ok: true` and line 1 in `leftOut`. The server refuses the whole list when it can't use the text. For example, `{"list":"1 Shock\u0000"}` holds a NUL character and gives 200 with `ok: false` and `unreadable-list`.

**A mixed paste.** With `{"list":"1 Shock\n???"}`, the server checks one Shock and puts line 2 in `leftOut`. Show the shop comparison and the line the player can edit.

**An empty check.** When `entries` is empty, the reply still has `ok: true`. Every counted shop still appears in `shops` with `covered: 0`, `needs: []` and `pricedSubtotal: "0.00"`. Show no shop comparison.

- Show the lines in `leftOut` so the player can edit the paste.
- If `notCounted` holds cards, say which sections the check left out. Let the player include them on the next check, for example with `"include": ["maybe"]` for the maybeboard.
- If both lists are empty, the paste held no cards. An empty string, blank lines and comments all give this answer.

## Follow a shop link

Every `goPath` is a complete link, as a path on the API's origin. It names the shop, the page and the printing the click is about. Resolve it against the URL of the reply that carried it, and change nothing else.

```ts
const href = new URL(match.goPath, response.url).href;
```

Used unresolved, the path points at the web app's own address. That works only when the web app serves the API under the same origin.

| Where | `goPath` | Printing the click records |
| --- | --- | --- |
| A search result's shop | `/api/go?shop={slug}&from=search&printing={id}` | The pictured printing |
| A card's shop | `/api/go?shop={slug}&from=card&printing={id}` | The open printing |
| A shop price match | `/api/go?shop={slug}&from=card&printing={id}` | That match's printing |
| A deck's stock line | `/api/go?shop={slug}&from=deck&printing={id}` | That line's printing |
| A deck's shop | `/api/go?shop={slug}&from=deck` | None |
| The shop list | `/api/go?shop={slug}&from=shop` | None |

- A shop price match can be another printing than the picture. Use the match's own `goPath`. When several matches tie, each has its own link.
- Let the player follow the link. Fetching it first can count a click the player never made.
- A 302 has no body. On 404 the shop is no longer listed. Refresh the page the link came from.

## Made-up stock in development

Until shops send real stock, development databases hold made-up stock. Replies mark it so a preview can say so.

- A stock line, a shop price match and a deck line carry `madeUp: true`. A real line has no such field.
- A shop in `GET /api/shops` carries `madeUpStock: true` while it holds any made-up line.
- A search result's shop price has no marker of its own. Read the shop's `madeUpStock`, or the line's `madeUp` after opening the card.

The marker follows each line's source. When a shop sends a real file for a line, that line loses `madeUp`. The shop keeps `madeUpStock` until its last made-up line is gone. Production holds no made-up stock, so neither field appears there.
