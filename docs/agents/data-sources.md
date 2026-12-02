# Stock, card data and external requests

## Shops and images

- Obtain stock only through routes the shop agreed to. Never scrape TCGplayer, Shopify or any storefront.
- `data/shops.json` is the shop list. Change it through a PR and load it with `npm run import:shops` (usage comment in `src/imports/shops.ts`). It and the database hold public shop details only. Outreach notes and private contacts stay in the shop tracker. A shop leaves the site with `"listed": false` and is never deleted (glossary, "Listed"). List Magic events only.
- After running `import:shops` by hand, read its warnings. The run loads the whole file even when a shop loses its hours, weekly events or listing, and prints one line for each kind of loss with the shops' slugs. To undo an unintended loss, load the last good file.
- Display Scryfall images as supplied, with the artist and copyright visible. Never crop, alter, blur or watermark them. The one exception is the search palette's foil shimmer over foil printings ([decision 156](../adr/0156-foil-shimmer-over-scryfall-images.md)). Card images are linked from Scryfall (decision 4).
- Show set and card symbols from our own copy, not Scryfall's links. Scryfall advises against hotlinking set symbols because it redraws them. The nightly Scryfall import is to download a symbol only when it is new or redrawn (not built yet; `src/lib/scryfall/import.ts`). The search palette prototype still links them.
- Keep shop API keys and the database URL in server environment variables. Keep secrets out of the repository.

## Prices

Prices are TCGplayer's market price only, for nonfoil, foil and etched, loaded from MTGJSON by `npm run import:prices`. Load no other price provider: MTGJSON's credit, which the site shows (decision 5), names only MTGJSON and TCGplayer. The Scryfall import drops Scryfall's prices and purchase links, as players buy at shops.

## Scryfall and MTGJSON

Route server HTTP through `createHttpClient` in `src/lib/http-client/index.ts`, except for Moxfield as described below. Use the client for every manual MTGJSON request. Shell requests with curl or wget bypass it. It sends the app's User-Agent and Accept header and handles rate limits.

For a manual MTGJSON JSON lookup from the repo root, replace the final argument with the requested URL.

```sh
npx tsx --input-type=module -e 'import { createHttpClient } from "./src/lib/http-client/index.ts"; console.log(await createHttpClient().getText(process.argv[1], "application/json"))' 'MTGJSON_URL'
```

For manual Scryfall requests, use `npm run scryfall:get` or `npm run scryfall:search` ([asking Scryfall](scryfall.md)), never curl. Every Scryfall request from code or by hand waits for the machine's turn in `src/lib/http-client/scryfall-pace.ts`, at most one a second across all processes (decision 139).

- Scryfall locks a client out for 30 seconds after an HTTP 429 and forbids retrying through the lockout. After a 429, the client waits at least 30 seconds, or longer when `Retry-After` asks, up to 60, then retries once. A second 429 stops the whole job and sends none of its later requests (`src/lib/http-client/index.ts`). Never retry a 429 sooner or more often.
- Scryfall asks apps that use its tags to be able to switch one off. To switch off a bad tag, add its tag ID (never its slug) and a one-line reason to `data/hidden-tags.json` in a PR (`src/lib/hidden-tag-file.ts`).
- Send each paced request once through `src/lib/http-client/scryfall-transport.ts`. The transport must never resend it on its own. Keep Scryfall addresses in the modules that build the requests. Project code must never invoke curl or wget.
- Only tests may give the client a fake network, stand-in server or pace. No test sends to Scryfall. Workers load `test/refuse-scryfall.ts`, child Node processes load `test/refuse-scryfall-lookups.ts`, and commands enforce `src/lib/http-client/scryfall-refusal.ts`.
- Lint restricts global `fetch`. The boundary, timing and transport checks live in `test/scryfall-fences.test.ts`, `test/scryfall-pace.test.ts` and `test/scryfall-transport.test.ts`.

## Moxfield

In app code, use `getMoxfieldDeck` in `src/lib/moxfield/deck.ts` for every Moxfield request. It keeps calls more than a second apart and stops after a refusal. The shared client refuses Moxfield addresses. Only `getMoxfieldDeck` calls its transport. Only the transport, `src/lib/http-client/moxfield.ts`, reads the server secret `MOXFIELD_USER_AGENT`. Only the Moxfield and Scryfall transports import Node's network modules. Lint and `test/moxfield-fences.test.ts` check this boundary.

For a manual request on Ronny's server, first read `~/moxfield-research/README.md`. Use only the tool there and follow its rate, sender and User-Agent rules.
