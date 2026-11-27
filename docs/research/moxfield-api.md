# Moxfield's deck API: what the website calls and what our server gets back

Checked on 2026-11-24. There are two sources. The first is a HAR file that Ronny exported from Chrome 158 while he opened three public decks on moxfield.com, logged out. The second is 16 requests sent from the dev server with the user-agent Moxfield issued us ([`architecture.md`](../architecture.md), section 6): the main session's probe from the evening before, ten by this research between 01:15 and 01:31 Chicago time, three by reviewers, two at 01:47 and one at 08:38, and two at 09:20 for an unlisted and a private deck of Ronny's own. Every line says **confirmed**, with the HAR entry or the request that showed it, or **inferred**. Nothing here is a decision. A fifth deck, built on 2026-11-24 to test what the others lacked and captured in a browser without our user-agent, is in [The unlisted test deck](#the-unlisted-test-deck). Decisions 124, 125, 126 and 127 rest on these facts.

`HAR 0` to `HAR 8` are the nine entries of the HAR, in order. `R1` to `R16` are the requests in [The requests sent](#the-requests-sent). The tools, the HAR and every raw response are outside the repo, in `~/moxfield-research/` on the dev server. [How to rerun the checks](#how-to-rerun-the-checks) lists the commands.

## Summary for Ronny

1. **One call returns a whole deck.** It is `GET https://api2.moxfield.com/v3/decks/all/{publicId}`, where `{publicId}` is the part of the deck page's address right after `/decks/`. It takes no parameters. It is the only deck call in the capture.
2. **Our user-agent works from this server, and the call needs no other header.** A request that set the `User-Agent` header and nothing else returned the full deck (R3, R14). Whether a request without it is refused is not known, and that request must never be sent.
3. **Node's built-in `fetch` got Cloudflare's block page, and what differed was the TLS handshake, not a header.** `fetch` adds one extension to its TLS hello, named ALPN, and `node:https` does not (measured on a local port). All four requests from a client that sends the extension got the block page, whichever headers they set (R1, R6, R8, R10). All twelve from a client that does not send it got an answer from Moxfield, `fetch` included (R2 to R5, R7, R9, R11 to R16). No hello that went to Moxfield was captured, and what rule Cloudflare applies is not known. `createHttpClient` sends through plain `fetch`, so it would be blocked as it is written today (inferred from R6).
4. **`fetch` can send one request twice.** After a 421 answer it sends the request again by itself, a few milliseconds later (measured on a local server). Its caller sees one call. `node:https` sends once.
5. **Each printing in a deck carries a Scryfall id, and nothing carries an oracle ID.** 478 of the 480 distinct Scryfall ids in the decks' boards are in our card data: 476 in `card_printing`, and two online-only printings in `digital_printing`. The other two are ids that Scryfall merged into other printings in 2024. Scryfall's list of migrations names the new id for each, and both new ids are in our card data. No code in the repo reads that list.
6. **A deck is large.** The 256-card deck is 1.6 MB of plain JSON, and 150 KB when the request asks for compression.
7. **A deck that does not exist returns a JSON 404, and so does a private deck** (R7, R13, R16). The two bodies are the same apart from a trace id, so the import cannot tell a private deck from a missing one. An unlisted deck returns the full deck, as a public one does (R15). The three answers seen differ in a way code can read. A deck is 200 with JSON, a missing or private deck is 404 with JSON, and Cloudflare's block is 403 with its own HTML page.
8. **The same deck does not return the same bytes twice.** Prices change between calls. `version` rises on any edit, also one that leaves the list as it was (R3 against R14). So neither a hash of the body nor `version` says that the list changed.
9. **Every request came from the dev server, and each from a new process.** Production will run at a hosting company, and Cloudflare can treat such an address differently from a home address (inferred). A server that stays up also sends a different TLS hello from its second connection on (measured on a local port). The handshake result needs a check from the production server, with the client the import will use, before the import relies on it. The production server is not built yet, so that check stays open.
10. **A request without our user-agent must never be sent.** Moxfield's approval covers only requests that carry the user-agent, and a request without it would put the API access at risk (Ronny, 2026-11-24). So whether Moxfield refuses such a request stays unknown. [Not tested](#not-tested) lists everything that is open.

## What the deck page calls

The HAR holds nine requests. All nine are `GET` calls to `api2.moxfield.com`, three for each deck page (confirmed, HAR 0 to 8). Every entry is an XHR request, so the HAR shows no page, script or image request.

| Call | What it returns | Needed for import | Evidence |
| --- | --- | --- | --- |
| `GET /v3/decks/all/{publicId}` | The deck | Yes | Confirmed: HAR 1, 4, 7 and the nine replays that returned a deck |
| `GET /v1/startup/anonymous` | One object, `allLists`, that holds sets of Moxfield card ids, such as `massLandDenial` | No | Confirmed that the page calls it: HAR 0, 3, 6. Its purpose is inferred from the key names |
| `GET /v1/affiliates/tcgplayer/articles` | TCGplayer article links for the page | No | Confirmed that the page calls it: HAR 2, 5, 8 |

Each path has one version in the capture. The deck call is `v3` and the other two are `v1` (confirmed, HAR 0 to 8).

## The deck request

| Part | Value | Evidence |
| --- | --- | --- |
| Method and address | `GET https://api2.moxfield.com/v3/decks/all/{publicId}` | Confirmed: HAR 1, 4, 7 |
| `{publicId}` | The id in the deck page's address, `https://moxfield.com/decks/{publicId}`. The response repeats it in `publicId` and in `publicUrl` | Confirmed: HAR 1, 4, 7 |
| Shape of `{publicId}` | 22 characters from `A-Z`, `a-z`, `0-9`, `_` and `-`. Each of the five ids seen decodes from base64url to 16 bytes | Confirmed for five ids: the three decks, R1's and the one inside `originalDeck`. Inferred as a rule |
| Query parameters | None | Confirmed: HAR 1, 4, 7 |
| Request body | None | Confirmed: HAR 1, 4, 7 |

### Headers

One header is enough. It is `User-Agent`, set to the user-agent Moxfield issued us (confirmed, R3 and R14). The HTTP client adds `Host` and `Connection` by itself.

| Header | What the browser sent | Does our server need it | Evidence |
| --- | --- | --- | --- |
| `User-Agent` | Chrome's own | Every request sent ours. No request was sent without it | R2 to R16 |
| `Accept` | `application/json, text/plain, */*` | No | Confirmed: R3 |
| `Accept-Encoding` | `gzip, deflate, br, zstd` | No. With `gzip, deflate, br` the response is Brotli. Without the header the response is plain | Confirmed: R4 and R5 against R2 and R3 |
| `x-moxfield-version` | `2026.11.23.2`, the website's build | No | Confirmed: R2 to R5 |
| `Origin`, `Referer` | `https://moxfield.com` | No | Confirmed: R2 to R5 |
| `Accept-Language`, `Cache-Control`, `Pragma`, `Priority`, `sec-ch-ua*`, `sec-fetch-*` | Chrome's values | No | Confirmed: R2 to R5 |
| `Cookie` | Unknown. Chrome's sanitized HAR export leaves cookies out | No | Confirmed: R2 to R5 sent none |

The headers that `fetch` adds did not get a request blocked either. R11 was a `fetch` call and returned 200 (confirmed). The same call, sent to a server on the dev server, carries `accept-language: *`, `sec-fetch-mode: cors`, `accept-encoding` and `connection: keep-alive` (measured locally. R11's own bytes were not captured).

The browser used HTTP/2. HTTP/1.1 also works (confirmed, R2 to R5).

## What Cloudflare blocks

In these 16 requests, the client's TLS handshake is what separated a block from an answer. Four requests returned Cloudflare's block page (confirmed from the saved pages: R1, R6, R8, R10). Moxfield answered the other twelve (confirmed: R2 to R5, R7, R9, R11 to R16).

ALPN is the part of a TLS hello where a client lists the protocols it can speak next. No hello that went to Moxfield was captured. What each request's hello carried is inferred from the client that sent it:

- R6 and R8 were `fetch` calls. `fetch` sends a hello with an ALPN extension that names `http/1.1` (measured on a local port, below).
- R2 to R5, R7, R9 and R12 to R16 were `node:https` calls, which send no ALPN extension (measured the same way).
- R10 was a `node:https` call that asked for the extension with the `ALPNProtocols` option.
- R11 was a `fetch` call through a connection opened without the extension.
- R1 was the main session's script, sent before the replay tool existed. The script calls `fetch` with `redirect: "manual"`, our user-agent and `Accept`. A copy is in `~/moxfield-research/r1-probe/`. Its two ledger rows were written by hand afterwards, from what the script printed.

| | Hello without ALPN | Hello with ALPN `http/1.1` |
| --- | --- | --- |
| `node:https`, setting `User-Agent` and `Accept` | 200 (R2) | 403 (R10) |
| `fetch`, setting `User-Agent` and `Accept`, plus the headers it adds | 200 (R11) | 403 (R6) |

- **One pair differs in the extension only.** R2 and R10 are `node:https` calls for the same deck with the same headers set, 14 minutes apart. R10 asked for the extension and was blocked (the statuses confirmed). The replay tool's other code was edited between the two, and R2's ledger row lists `Host` twice, from how the tool listed header names at the time (inferred).
- **Without the extension, `fetch` passes.** R6 and R11 are the same `fetch` call with the same headers. R11 went through a connection opened without the extension (the statuses confirmed).
- **Blocks and answers alternated.** R8 was blocked, R9 answered, R10 was blocked and R11 answered, all within four minutes. So the block was not on our address (the statuses confirmed).
- **The headers that `fetch` adds did not matter.** R8 replaced `accept-language: *` with a browser's value and was still blocked. R9 added `sec-fetch-mode: cors` to `node:https` and returned 200. R11 was a plain `fetch` call with its usual headers and returned 200 (the statuses confirmed, the headers of R8 and R11 measured on a local server).

The two hellos were captured on a port of the dev server itself, with Node 24.22.1 (measured, `hello-compare.mjs`):

- `node:https` sends 11 extensions and no ALPN.
- `fetch` sends 12 extensions. The extra one is ALPN with `http/1.1`.
- The 52 ciphers, the groups and the TLS versions are the same, in the same order.
- A second connection from one process can differ again. `node:https` keeps TLS sessions in its agent by default, and the hello of its second connection then has a 12th extension, `pre_shared_key`. With `agent: false`, which the replay tool uses, or with `maxCachedSessions: 0`, the hello keeps its 11 extensions (measured, `hello-second-connection.mjs`). Every request to Moxfield came from a new process, so no request tested that 12-extension hello or a reused keep-alive connection.

`fetch` runs on undici, which Node 24.22.1 carries inside it at version 7.30.1. The hello above is that version's (measured). The reason was read from another copy, the undici 7.30.2 in `node_modules`: it sets `ALPNProtocols` on every TLS connection it opens, after the caller's options, so no option removes it (`lib/core/connect.js:98`). R11 gave Node's `fetch` a `dispatcher` built from that 7.30.2 copy, with a `connect` function that opens the TLS socket itself. So R11 mixed two undici versions, and used a package the repo does not declare.

That Cloudflare decides by the hello is inferred from these outcomes. One added extension separated a block from an answer, so any other change to the hello is an open question. Why Cloudflare treats the two hellos differently is unknown. Neither Moxfield nor Cloudflare states a rule, so the difference can change without notice.

The block page has status 403, `content-type: text/html; charset=UTF-8`, the title `Attention Required! | Cloudflare` and the text "Sorry, you have been blocked" (confirmed from the four saved pages: R1, R6, R8, R10). Each was 4,547 bytes. The page holds the caller's IP address, so its length can differ from another server. A 403 whose body carries that title or that text is Cloudflare refusing the client, and it says nothing about the deck. What any other 403 means is not known, because no request returned one.

These facts about our code bear on this (read from the source, not run):

- `createHttpClient` sends through `fetch` unless the caller passes another function in `options.fetch` (`src/lib/http-client.ts:52`). That option has the type of `fetch` itself, so another transport passed there has to return a `Response` (`src/lib/http-client.ts:26`).
- It sets `User-Agent` to the app's public `userAgent` constant, not to a value the caller gives (`src/lib/http-client.ts:77`).
- It does not set `redirect`, so `fetch` follows a redirect by itself, and each followed redirect is one more call.
- `fetch` sends a request again by itself after a 421 answer. A local server that answers 421 at once got two requests from one `fetch` call, a few milliseconds apart, and one request from `node:https` (measured: `fence-test.sh` prints the time between the two, 6 ms on 2026-11-24, and two reviewers measured 0 to 7 ms). The second request comes from inside `fetch` (read from undici 7.30.2, `lib/web/fetch/index.js:1735`), so `redirect: "manual"` and `maxRetries: 0` do not stop it. Which connection carries it is up to `fetch`'s connection pool.
- It sets no timeout on a request. It retries a network error and a 5xx, and it retries a 429 after at least 30 seconds (`src/lib/http-client.ts:23`, `:108`). `maxRetries: 0` turns its own retries off.
- `spacedHost` and `minIntervalMs` space the starts of one caller's requests. Two calls that run at the same time read the same last-request time, wait the same time and send together (`src/lib/http-client.ts:70` to `:72`). Nov 27, 2026: both options are gone, and so is `answerStatuses`; every request to a Scryfall host takes the machine's turn instead, one a second from all processes together (decision 139).
- `getJson` returns the parsed body only, with no status and no content type. A status outside 2xx throws unless `answerStatuses` lists it, and then `getJson` parses the body as JSON, which fails on Cloudflare's HTML page (`src/lib/http-client.ts:84`, `:114`).
- Lint bans the name `fetch` in `src/lib`, `src/db` and `src/imports` outside `src/lib/http-client.ts` (`oxlint.config.ts:242`). No lint rule covers `node:https`. `AGENTS.md` states the wider rule, that server code's HTTP goes through `createHttpClient`.
- `undici` is not in `package.json`. The copy in `node_modules` comes with `shadcn` (`npm ls undici`).

## The response

| Fact | Evidence |
| --- | --- |
| A deck returns status 200, `content-type: application/json;charset=utf-8` | Confirmed: R2 to R5, R9, R11, R12, R14, R15 |
| An unlisted deck returns status 200 and the full deck, with `visibility` set to `unlisted` | Confirmed: R15, an unlisted deck of Ronny's own |
| A `publicId` that names no deck returns status 404 and `content-type: application/json; charset=utf-8`. The body is 162 bytes and has four keys: `type`, `title` with the value `Not Found`, `status` with the value 404, and `traceId` | Confirmed: R7 and R13, each with a made-up id. Whether Moxfield looked the id up or refused its spelling is not known |
| A private deck returns the same 404. Its body equals R7's apart from `traceId`, and the response has the same header names. So a caller who is not signed in cannot tell a private deck from a deck that does not exist | Confirmed: R16, a private deck of Ronny's own, against R7 |
| `cache-control: no-store`. No `ETag`, no `Last-Modified`, no `Content-Length` | Confirmed: R2 to R5, R7 |
| No rate-limit header and no `Retry-After` | Confirmed: R2 to R5, R7 |
| The browser's copy names `ETag`, `X-Deck-Version`, `X-Public-Deck-ID` and `X-Deck-Has-Changed` in `access-control-expose-headers`, but this call returned none of them | Confirmed: HAR 1 and R2 to R5 |
| Our server gets the same JSON as the browser. R2 differs from HAR 1 in three fields that the deck's author edited in between (`description`, `lastUpdatedAtUtc`, `version`). R5 differs from HAR 4 in `viewCount` only. R12 equals HAR 7 byte for byte | Confirmed |
| `version` counts edits of any kind. It went from 4 to 5 between HAR 1 and R2, and from 5 to 8 between R3 and R14. Both times `description` changed and the board entries stayed the same list | Confirmed: HAR 1 against R2, R3 against R14. Inferred as a rule |
| The same deck does not return the same bytes over time. R14 came seven hours after R3 and differs in 203 values: 198 prices, one `edhrec_rank`, one `image_seq`, and the deck's `description`, `lastUpdatedAtUtc` and `version`. The deck list is the same. So neither a hash of the body nor `version` says that the list changed | Confirmed: R3 against R14 |
| The keys of a map can change order between calls. R2 and R3 hold the same deck, 64 seconds apart, with the keys of `boards.mainboard.cards`, `tokensToCards` and `cardsToTokens` in a different order. R3, R4, R9 and R11 are equal byte for byte | Confirmed: R2, R3 |

| Deck | Copies in all boards | Entries in all boards | Plain JSON | Brotli | Evidence |
| --- | --- | --- | --- | --- | --- |
| Small, `standard`, `nnaIzbacz02B120X0wfRpg` | 60 | 20 | 119,505 bytes | 13,321 bytes | HAR 1, R2 to R4 |
| Huge, format `none`, `oEWXWHM5eEGMmopExLWRCA` | 256 | 256 | 1,647,192 bytes | 150,406 bytes | HAR 4, R5 |
| Commander, `c_qgAS3NcXKn9Drt0N-0Tg` | 211 | 205 | 921,396 bytes | 91,876 bytes | HAR 7, R12 |

The commander deck's 211 copies are 99 in `mainboard`, 1 in `commanders`, 8 in `sideboard` and 103 in `maybeboard`. The huge deck's 256 are 250 in `mainboard` and 6 in `maybeboard`.

That is 4.5 to 6.4 KB of plain JSON for each board entry. How large a deck can get is not known. `isTooBeaucoup` is `false` on all three decks, and what sets it is not known either.

The nine requests that returned a deck took 127 to 188 ms each, from the start of the request to the last byte (measured: R2 to R5, R9, R11, R12, R14, R15). These are nine single requests from the dev server, not a benchmark.

## The response fields

"Always" means that every sample has the field: 3 decks, 36 boards and 481 board entries (confirmed, HAR 1, 4, 7). Three decks cannot prove that a field is never missing, so read "always" as "never seen missing". The counts in this section are from those three decks only.

R15 is a fourth deck, with 82 board entries. It has the same 47 deck keys, the same 12 boards and the same 12 entry keys. It misses no field marked "Always" below and adds no field (confirmed, R15).

### Deck

47 keys are in all three decks. Three more are in one deck each.

| Field | Type | Seen | Note |
| --- | --- | --- | --- |
| `publicId` | string | Always | The id in the page address |
| `id` | string | Always | Moxfield's short id for the deck, 5 or 6 characters |
| `name`, `description` | string | Always | |
| `format` | string | Always | `standard`, `none` and `commander` seen |
| `visibility` | string | Always | `public` on all three. `unlisted` on R15, and inside one `originalDeck` |
| `version` | integer | Always | 0 on R15 |
| `createdAtUtc`, `lastUpdatedAtUtc` | string | Always | A UTC time, such as `2026-11-24T06:31:12.38Z`. The fraction of a second has 2 digits on 735 of the 753 times in the three responses and 3 digits on 18, so its length is not fixed |
| `boards` | object | Always | See [Boards](#boards) |
| `tokens`, `tokensToCards`, `cardsToTokens`, `tokenMappings` | list, objects | Always | Tokens and other printings related to the deck's cards. They are not part of the deck list |
| `main` | object | Always | One printing, with the fields of a board entry's `card`. Inferred to be the deck's cover. One deck's `main` is a Japanese printing that is in none of its boards: `lang` is `ja`, `name` stays in English, and three more fields hold the printed text (`printed_name`, `printed_text`, `printed_type_line`) |
| `createdByUser`, `authors`, `ownerUserId` | object, list, string | Always | Other players' names and picture links |
| `viewSettings`, `originalDeck`, `userBracket` | object, object, integer | 1 of 3 each | |

The other keys in all three decks are `publicUrl`, `likeCount`, `viewCount`, `commentCount`, `sfwCommentCount`, `bookmarkCount`, `areCommentsEnabled`, `isShared`, `authorsCanEdit`, `requestedAuthors`, `hubs`, `exportId`, `authorTags`, `isTooBeaucoup`, `affiliates`, `mainCardIdIsBackFace`, `allowPrimerClone`, `enableMultiplePrintings`, `includeBasicLandsInPrice`, `includeCommandersInPrice`, `includeSignatureSpellsInPrice`, `colors`, `colorPercentages`, `colorIdentity`, `colorIdentityPercentages`, `media`, `autoBracket`, `bracket` and `ignoreBrackets`.

### Boards

`boards` holds the same 12 keys in every deck, whether the board is empty or not: `mainboard`, `sideboard`, `maybeboard`, `commanders`, `companions`, `signatureSpells`, `attractions`, `stickers`, `contraptions`, `planes`, `schemes` and `tokens` (confirmed, HAR 1, 4, 7).

- Each board is an object with two keys, `count` and `cards` (confirmed, 36 boards).
- `count` equals the sum of `quantity` over the board's entries (confirmed, 36 boards).
- `cards` is a map. Each key is Moxfield's id for a card, and equals the entry's `card.uniqueCardId` (confirmed, 481 entries).
- An empty board has `count` 0 and an empty map (confirmed, 29 boards).
- Entries were seen in `mainboard`, `maybeboard`, `sideboard` and `commanders`. The other eight boards were empty in all three decks, so the shape of their entries is inferred.
- The commander deck's commander is the one entry of `commanders`, and it is not in `mainboard` (confirmed, HAR 7). Its `maybeboard` holds 103 entries, more than its `mainboard`.
- R15 has the format `commander` and an empty `commanders` board. All its 100 copies are in `mainboard`. So the format does not promise an entry in `commanders` (confirmed, R15).
- No card is in two boards of one deck in the samples.
- The deck list is in `boards` only. The three whole responses hold 613 distinct `scryfall_id` values, against 480 in their boards, because `tokens`, `tokenMappings` and `main` add printings. The lists overlap: six printings in the huge deck's `tokens` list are also in its `mainboard` (confirmed, HAR 4).

### Board entry

All 12 keys are on all 481 entries.

| Field | Type | Values seen |
| --- | --- | --- |
| `quantity` | integer | 1 to 5. On R15, 9 and 11 on one entry each |
| `boardType` | string | The name of the board that holds the entry |
| `finish` | string | `nonFoil` on 223 entries and `foil` on 258. No entry has an etched value. The one printing with `etched: true` has `finish: "foil"`. Our own card data spells the finishes `nonfoil`, `foil` and `etched`. With `nonFoil` read as `nonfoil`, every finish a deck uses is one of our printing's `finishes`, on all 476 printings that are in `card_printing` (measured) |
| `isFoil` | boolean | `true` exactly when `finish` is `foil` |
| `isAlter`, `isProxy` | boolean | `false` on every entry |
| `card` | object | The printing. See the next section |
| `useCmcOverride`, `useManaCostOverride`, `useColorIdentityOverride`, `usePrimaryTypeOverride` | boolean | `true` on every entry |
| `excludedFromColor` | boolean | `false` on every entry |

### The `card` object

Moxfield's `card` object describes one printing. These are the fields an import can use.

| Field | Type | Seen | Note |
| --- | --- | --- | --- |
| `scryfall_id` | UUID | Always | See [From a Moxfield printing to a Scryfall id](#from-a-moxfield-printing-to-a-scryfall-id) |
| `id` | string | Always | Moxfield's id for the printing, 5 characters |
| `uniqueCardId` | string | Always | Moxfield's id for the card, 5 characters. It is the key in the board's map |
| `name` | string | Always | Equal to Scryfall's name on all 476 printings that are in `card_printing`. Their layouts are `normal`, `transform`, `modal_dfc`, `prepare` and `saga`. See point 7 of the next section for a reversible card |
| `set` | string | Always | Scryfall's set code, in lower case |
| `cn` | string | Always | Scryfall's collector number |
| `lang` | string | Always | `en` on all 481 board entries |
| `layout` | string | Always | `normal` 458, `transform` 14, `modal_dfc` 4, `reversible_card` 2, `prepare` 2, `saga` 1 |
| `digital` | boolean | Always | `true` on 2 |
| `foil`, `nonfoil`, `etched` | boolean | Always | The finishes the printing exists in |
| `isToken` | boolean | Always | `false` on all 481 |
| `card_faces` | list | Always | Empty on 459. Two face objects on the other 22 |
| `tcgplayer_id` | integer | 479 of 481 | Equal to ours on all 476 printings that are in `card_printing` (measured) |
| `type_line` | string | 479 of 481 | Missing on the two reversible cards, whose faces hold it |
| `mana_cost`, `oracle_text` | string | 463 and 459 of 481 | |

The other fields on every `card` are `set_name`, `cmc`, `type`, `colors`, `color_indicator`, `color_identity`, `legalities`, `frame`, `reserved`, `glossy`, `rarity`, `border_color`, `colorshifted`, `latest`, `has_multiple_editions`, `has_arena_legal`, `prices`, `artist`, `promo_types`, `cardHoarderUrl`, `cardMarketUrl`, `tcgPlayerUrl`, `isArenaLegal`, `released_at`, `reprint`, `set_type`, `acorn`, `image_seq`, `content_warning`, `isPauperCommander`, `isCovered`, `allRaritiesMask`, `isTemporary` and `defaultFinish`. `type` is Moxfield's own code, a digit from `2` to `8` in a string. `deck-shape.py` prints the optional fields with their counts.

## The ids

| Id | Shape | What it names | Evidence |
| --- | --- | --- | --- |
| `publicId` | 22 characters | A deck. It is in the page address, and it is the id the deck call takes | Confirmed: HAR 1, 4, 7 |
| Deck `id` | 5 or 6 characters | The same deck, by Moxfield's short id. No request in the HAR uses it | Confirmed that it exists. Whether the deck call accepts it is not tested |
| `exportId` | UUID | Unknown. No request in the HAR uses it | |
| `card.id` | 5 characters | One printing. The samples hold 480 distinct values for 480 distinct `scryfall_id` values, and no `card.id` has two | Confirmed: HAR 1, 4, 7 |
| `card.uniqueCardId` | 5 characters | One card, whatever the printing. Five values appear with two different `scryfall_id` values across the three decks | Confirmed: HAR 1, 4, 7 |
| `card.scryfall_id` | UUID | The printing, by Scryfall's id | See the next section |
| `card_faces[].id` | 5 characters | One face of a printing | Confirmed: 44 faces |

## From a Moxfield printing to a Scryfall id

1. **Every board entry has `card.scryfall_id`, and it is a UUID** (confirmed, 481 entries).
2. **Nothing in the response holds an oracle ID** (confirmed, from the full key list of all 481 `card` objects). The card behind a printing therefore has to come from our own card data.
3. **476 of the 480 distinct ids are in `card_printing`.** For all 476, Moxfield's `name`, `set`, `cn` and `lang` equal Scryfall's name, set code, collector number and language. Measured against the local `localcardboard` database, which held 110,861 printings from the import of 2026-11-04. All 82 printings of R15 are in `card_printing` too, with the same four fields equal (measured).
4. **Two more are in `digital_printing`.** Teferi, Temporal Archmage (`pz1` 34) and Rionya, Fire Dancer (`prm` 90100) have `digital: true`. `card_printing` holds paper printings only. `digital_printing` holds the 9,172 printings the import skips as not in paper, each with its oracle ID. Both ids are there, and each oracle ID has 5 paper printings in `card_printing` (measured).
5. **Two are ids that Scryfall no longer has.** Krark, the Thumbless (`sld` 1543★) and Sakashima of a Thousand Faces (`sld` 1541★) are in neither table, and Scryfall answers 404 for both ids (measured on 2026-11-24 by this research and by three reviewers, at `api.scryfall.com/cards/{id}`).
6. **Scryfall merged both into printings we have.** Its list of migrations, `GET https://api.scryfall.com/migrations`, held 3,512 rows on 2026-11-24. One row names each dead id. Both rows have the strategy `merge`, the date 2024-03-14 and the note "Rainbow foil version did not materialize, merging back together". Their new ids are `67574bb4-c443-40fa-b7e6-05e9965c98b8` and `f973a1f3-6dcb-470d-89d2-6ddbf2426999`, which are our `sld` 1543 and `sld` 1541 rows (measured, from the saved pages and `card_printing`). Each row also holds the old printing's oracle ID. 1,154 of the rows are merges, which name a new id. 2,358 are deletions, which name none. No code in the repo reads this list. [`scryfall-card-data.md`](scryfall-card-data.md) notes that Scryfall can retire or merge ids.

| Way to find the two dead ids in our card data | Result | Evidence |
| --- | --- | --- |
| Scryfall's migration row for the old id | Finds the printing: `sld` 1543 and `sld` 1541 | Measured |
| Set code and collector number | No match. Our rows are `sld` 1543 and `sld` 1541, without the star. 1,973 of our printings have a ★ in their collector number, so dropping the star is not a rule that holds for all | Measured |
| `tcgplayer_id` | No match. Moxfield sends 537698 and 537695. Our rows hold 537386 and 537385 | Measured |
| Name | Finds the card, not the printing. The exact names index (`exactNamesOf` in `src/db/schema.ts`) holds each face name and the full name. `krark, the thumbless` finds 4 printings and `sakashima of a thousand faces` finds 5, each with one oracle ID | Measured |

Moxfield still describes the two as foil-only printings (`foil: true`, `nonfoil: false`), and both entries have `finish: "foil"`. Our `sld` 1543 and `sld` 1541 rows list `nonfoil` and `foil` (measured).

7. **How Moxfield names a reversible card is inferred from those two dead printings.** Moxfield sends `Krark, the Thumbless`. Scryfall's name for the printing it was merged into is `Krark, the Thumbless // Krark, the Thumbless`. What Scryfall called the dead printing can no longer be asked, and no reversible card that Scryfall still has is in the samples. The 20 other two-faced printings in the samples carry the same name as Scryfall, such as `Slicer, Hired Muscle // Slicer, High-Speed Antagonist` (confirmed).

## The unlisted test deck

On 2026-11-24 Ronny had a fifth deck built on his Moxfield account, to hold what the first four lacked: three printings of one card, an etched finish, a Japanese printing, a companion, split, adventure, flip, meld and reversible cards, an attraction, a sticker sheet and one card in two boards. It is unlisted, in the format `commander`. Its id and address are not on this page. Two files hold it, both outside the repo, and no request was sent to Moxfield for them:

- A HAR of the deck page, loaded logged out in Chrome with the cache off. It has 1,017 entries. Cookies and authorization headers were taken out before it reached us.
- The deck call's body from that page load, saved on its own. It equals the HAR's copy byte for byte (measured).

Everything in this section was measured from those two files, and from the local card database, on 2026-11-25. The deck's text exports are in [`decklist-formats.md`](decklist-formats.md#moxfield).

### What the page called

- The page made one deck call, `GET https://api2.moxfield.com/v3/decks/all/{publicId}`. It returned 200 with `content-encoding: br` and `cache-control: no-store`, and its body is 154,171 bytes once decoded (measured).
- The page's only other calls to `api2.moxfield.com` were `/v1/startup/anonymous` and `/v1/affiliates/tcgplayer/articles`, as in HAR 0 to 8. Each of the three has an `OPTIONS` entry beside it that returned 204, and all six used HTTP/2 (measured). The first HAR held XHR entries only, so it showed no `OPTIONS` request.

### Several printings of one card

- The main deck holds four Plains as three printings: two of `m21` 309, one of `rex` 21 and one Japanese `neo` 293 in foil. The deck's `enableMultiplePrintings` is `false` all the same (measured).
- `boards.mainboard.cards` holds one entry for the four, with `quantity` 4, `finish` `nonFoil` and the `m21` 309 printing as its `card`. The three printings are in that entry's `printingData`, a list with one element for each printing (measured).
- The elements' quantities add up to the entry's: 2 + 1 + 1 = 4. The board's `count`, 12, counts the four once (measured).
- Each element carries `quantity`, `finish`, `isFoil`, `isAlter`, `isProxy` and `card`, as a board entry does. It also carries its own `set`, `cn`, `lang`, `rarity`, `prices`, store links and a few more keys. The `neo` element has `finish: "foil"` and `isFoil: true` (measured).
- No other entry has `printingData`. Code that reads only each entry's `card` would count four `m21` 309 Plains and lose two printings (inferred).

### A companion

- Lurrus of the Dream-Den is in `boards.companions` and again in `boards.sideboard`, under the same map key. Both entries have `isCompanion: true`, and no other entry has that key (measured).
- `boards.sideboard.count` is 3: Duress, a Swamp and Lurrus. So the sideboard's count holds the companion (measured), and code that reads both boards counts Lurrus twice (inferred).

### Finishes, languages and card types

| Fact | Evidence |
| --- | --- |
| Path to Exile (`acr` 178) has `finish: "etched"` and `isFoil: false`. Its `card` has `etched: true`, and `foil` and `nonfoil` false. Our `acr` 178 row lists `etched` only | Measured |
| Plains `neo` 293 and Swords to Plowshares `sta` 10 have `lang: "ja"`, with the English `name` | Measured |
| The reversible Plains `rex` 21 has the `name` `Plains`, where Scryfall's is `Plains // Plains`. Its `type_line` is there and empty, `""`, and each of its two `card_faces` holds `Basic Land — Plains`. This confirms point 7 of [From a Moxfield printing to a Scryfall id](#from-a-moxfield-printing-to-a-scryfall-id) on a printing Scryfall still has | Measured |
| The split, adventure, flip and meld cards carry Scryfall's whole name: `Revival // Revenge`, `Order of Midnight // Alter Fate`, `Nezumi Graverobber // Nighteyes the Desecrator` and `Graf Rats` | Measured against `card_printing` |
| The attraction The Superlatorium (`unf` 230a), in `attractions`, has `type: "6"` and `acorn: true` | Measured |
| The sticker sheet Carnival Elephant Meteor (`sunf` 7), in `stickers`, has `type: "11"` and `type_line: "Stickers"`. In the first three decks `type` was a digit from 2 to 8 | Measured |
| The Swamp `scd` 344 is in `mainboard` and in `sideboard`, one copy in each | Measured |
| Every entry has `isAlter` and `isProxy` `false`. Dark Ritual and the main deck's Swamp were meant as an altered copy and a proxy, but whoever built the deck found no control for either on the deck page | Measured; the builder's report |
| `planes`, `schemes`, `tokens`, `signatureSpells` and `contraptions` are empty | Measured |

### Top-level `tokens`

`tokens` holds 10 printings. None of them is in the deck list. It mixes:

- a token, Balloon (`tunf` 7);
- helper cards typed `Card`: Eldritch Moon Checklist (`temn` CH1) and On an Adventure (`teld` 20);
- other printings of cards in the deck: Order of Midnight // Alter Fate (`eld` 288) and The Superlatorium (`unf` 230b to 230f);
- an online-only printing, Tome of the Infinite (`j21` 13, `digital: true`).

Only Balloon and the two helper cards have `isToken: true` (measured).

### Against our card data

With `printingData` expanded, the deck has 19 board entries, Lurrus counted in both boards. They were looked up, read only, in the local `localcardboard` database, which held 110,861 printings from the import of 2026-11-04:

- 18 of the 19 expanded entries' `scryfall_id` values are in `card_printing`, 16 of 17 distinct ids, as a Swamp and Lurrus each appear twice (measured). They include the Japanese Plains `neo` 293, which our card data holds in Japanese only, and the reversible Plains `rex` 21.
- The Japanese Swords to Plowshares (`sta` 10) is in neither `card_printing` nor `digital_printing`. Our card data holds `sta` 10 in English only. Its set code and collector number find that one printing, and its name matches (measured). Scryfall's Default Cards file holds a printing in English, or in its printed language when that is its only one ([`scryfall-card-data.md`](scryfall-card-data.md)), which would explain the miss (inferred).
- None of the 19 is in `digital_printing` (measured).

## Not tested

- **Anything from the production server.** Every request came from the dev server's home address. The production server is not built yet, so this stays open until it is (Ronny, 2026-11-24).
- **A 429 or a 5xx from Moxfield.** None was seen, and a 429 must not be provoked.
- **A request without our user-agent, or with another one.** This must never be sent. Moxfield's approval covers only requests that carry the user-agent it issued, and a request without it would put the API access at risk (Ronny, 2026-11-24). That the user-agent is what lets our server in therefore stays inferred.
- **A TLS hello that offers `h2`.** Chrome's hello does, and Chrome gets the deck, but Chrome differs from our clients in more than that.
- **The hello of a second connection from one process, and a reused keep-alive connection.** Every request came from a new process that opened one connection.
- **A deck with `enableMultiplePrintings: true`.** Every deck seen has `false`. The test deck holds three printings of one card all the same, inside one entry's `printingData` ([Several printings of one card](#several-printings-of-one-card)). Whether `true` changes that shape is not known.
- **A proxy and an altered printing.** None is in the samples. The test deck's builder found no control for either. An etched finish, a board entry in another language and one card in two boards are in [The unlisted test deck](#the-unlisted-test-deck).
- **Entries in `planes`, `schemes`, `tokens`, `signatureSpells` and `contraptions`.** Those boards are empty in every deck seen.
- **Card names for layouts that are not in the samples.** Split, adventure, flip, meld and reversible cards are in [The unlisted test deck](#the-unlisted-test-deck). Other layouts are not.
- **Other forms of a deck's page address.** The capture shows `https://moxfield.com/decks/{publicId}` only. An address with `www.`, with a path after the id such as `/primer`, or with a query string is not in it.
- **How large a deck can get.**
- **The short deck `id` in place of `publicId`.**
- **More than one call a second.** This must never be tested.

## The requests sent

The replay tool sent R2 to R16, one at a time. It never retried a request and never followed a redirect. The smallest gap from the end of one request to the start of the next was 3,000 ms (measured from the tool's ledger). No request returned a 429.

R1, R6, R8 and R11 went through `fetch`, which can repeat a request after a 421. The ledger cannot show whether it did, because `fetch` hands its caller only the last answer. A repeat is unlikely. A server answers 421 when a request reaches it on a connection that was made for another host, and each of these requests opened a connection of its own to `api2.moxfield.com` (inferred). The tool has refused `fetch` for requests to Moxfield since R13.

Ronny's first limits were 30 requests and a stop at the second 403. The main session's probe from 2026-11-23, 23:53 Chicago time, counts as R1, so the second 403 came at R6. He then approved up to 10 more requests, and R7 to R11 used five. Four reviewers then checked this page under the same rules, one after the other. The first sent R12 and R13, and the fourth sent R14. The second and the third sent none. Ronny then gave the addresses of an unlisted and a private deck of his own, and R15 and R16 asked for them. Their ids are in the ledger and not on this page.

| | Time (UTC) | Client | TLS hello, inferred from the client | Deck | Headers set | Status | Body |
| --- | --- | --- | --- | --- | --- | --- | --- |
| R1 | 05:53:50 | `fetch` | ALPN | `AZKbE6E6kUWW2zMfHR41sQ` | `User-Agent`, `Accept` | 403 | Cloudflare's block page, 4,547 bytes |
| R2 | 07:15:27 | `node:https` | No ALPN | Small | `User-Agent`, `Accept` | 200 | 119,505 bytes |
| R3 | 07:16:31 | `node:https` | No ALPN | Small | `User-Agent` | 200 | 119,505 bytes |
| R4 | 07:16:34 | `node:https` | No ALPN | Small | `User-Agent`, `Accept`, `Accept-Encoding` | 200 | 13,321 bytes of Brotli |
| R5 | 07:16:56 | `node:https` | No ALPN | Huge | `User-Agent`, `Accept`, `Accept-Encoding` | 200 | 150,406 bytes of Brotli |
| R6 | 07:17:05 | `fetch` | ALPN | Small | `User-Agent`, `Accept` | 403 | Cloudflare's block page |
| R7 | 07:27:34 | `node:https` | No ALPN | Made-up id `jTDtwlCwQaSTgpORnoVNxw` | `User-Agent`, `Accept` | 404 | 162 bytes of JSON |
| R8 | 07:27:39 | `fetch` | ALPN | Small | `User-Agent`, `Accept`, `Accept-Language` | 403 | Cloudflare's block page |
| R9 | 07:27:50 | `node:https` | No ALPN | Small | `User-Agent`, `Accept`, `sec-fetch-mode` | 200 | 119,505 bytes |
| R10 | 07:29:53 | `node:https` | ALPN | Small | `User-Agent`, `Accept` | 403 | Cloudflare's block page |
| R11 | 07:30:54 | `fetch` | No ALPN | Small | `User-Agent`, `Accept` | 200 | 119,505 bytes after decoding |
| R12 | 07:47:15 | `node:https` | No ALPN | Commander | `User-Agent`, `Accept`, `Accept-Encoding` | 200 | 91,876 bytes of Brotli |
| R13 | 07:47:26 | `node:https` | No ALPN | Made-up id `aaaaaaaaaaaaaaaaaaaaab` | `User-Agent`, `Accept` | 404 | 162 bytes of JSON |
| R14 | 14:38:47 | `node:https` | No ALPN | Small | `User-Agent` | 200 | 119,504 bytes |
| R15 | 15:20:52 | `node:https` | No ALPN | Ronny's unlisted deck | `User-Agent`, `Accept` | 200 | 493,788 bytes |
| R16 | 15:20:56 | `node:https` | No ALPN | Ronny's private deck | `User-Agent`, `Accept` | 404 | 162 bytes of JSON |

## How to rerun the checks

`~/moxfield-research/` on the dev server holds the tools in `tools/`, the HAR in `har-file/`, the HAR's response bodies in `har/`, the replayed bodies in `replays/`, Scryfall's answers in `scryfall/`, R1's script in `r1-probe/` and the ledger of every request in `ledger.jsonl`. The folder is not backed up.

List the HAR's entries with the numbers this page uses:

```sh
python3 -I ~/moxfield-research/tools/har-read.py api ~/moxfield-research/har-file/moxfield.com.har
```

Print the count for each field in [The response fields](#the-response-fields):

```sh
python3 -I ~/moxfield-research/tools/deck-shape.py ~/moxfield-research/har/*decks-all*.json
```

Print the other numbers on this page. They are the board and id counts, the comparisons between the HAR and the replays, the ledger's rows, Scryfall's two migration rows, R15 and R16, and the mapping against the local card database, which it only reads:

```sh
python3 -I ~/moxfield-research/tools/note-numbers.py
```

Print the request log and the smallest gap:

```sh
node ~/moxfield-research/tools/mox-get.mjs --report
```

Compare the TLS hellos of `node:https` and `fetch` on a local port, and then the hello of a second connection from one process:

```sh
node ~/moxfield-research/tools/hello-compare.mjs
node ~/moxfield-research/tools/hello-second-connection.mjs
```

Prove the replay tool's limits against a server on the dev server itself. It sends nothing to Moxfield, and prints PASS or FAIL for each of 51 checks:

```sh
bash ~/moxfield-research/tools/fence-test.sh "$(mktemp -d)"
```

Check that the proof can fail. This breaks one limit at a time in a copy of the tool and runs the test on each copy. On 2026-11-24 the test caught all 36 broken copies:

```sh
python3 -I ~/moxfield-research/tools/mutants.py "$(mktemp -d)/copies"
```

`mox-get.mjs` is the only tool that sends to Moxfield, and `send.sh` runs it. These are its limits:

- It reads the issued user-agent from its own file, so a caller cannot hand it another one, and it refuses a request that does not carry it.
- It sends the deck call only, through `node:https` only, and a caller cannot set `Host`.
- It keeps requests 3 seconds apart. It stops for good at its request cap, at its 403 cap or at the first 429.
- It works out the wait and the caps from the ledger, so it sends nothing while a ledger row is one it cannot read.
- Only the copy in `~/moxfield-research/tools/` sends. A copy somewhere else would keep a ledger of its own.

The two caps are constants at the top of the file, and `--report` prints how much of each is used. The tool was changed between R14 and R15. R15 and R16 are from the tool as it is now.
