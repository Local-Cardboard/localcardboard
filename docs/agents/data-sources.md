# Stock, card data and external requests

## Shops and images

- Obtain stock only through routes the shop agreed to. Never scrape TCGplayer, Shopify or any storefront.
- Display Scryfall images as supplied, with the artist and copyright visible. Never crop, alter, blur or watermark them.
- Keep shop API keys and the database URL in server environment variables. Keep secrets out of the repository.

## Scryfall and MTGJSON

Route server HTTP through `createHttpClient` in `src/lib/http-client/index.ts`, except for Moxfield as described below. Use the client for every manual MTGJSON request. Shell requests with curl or wget bypass it. It sends the app's User-Agent and Accept header and handles rate limits.

For a manual MTGJSON JSON lookup from the repo root, replace the final argument with the requested URL.

```sh
npx tsx --input-type=module -e 'import { createHttpClient } from "./src/lib/http-client/index.ts"; console.log(await createHttpClient().getText(process.argv[1], "application/json"))' 'MTGJSON_URL'
```

For manual Scryfall requests, use `npm run scryfall:get` or `npm run scryfall:search` ([asking Scryfall](scryfall.md)), never curl. Every Scryfall request from code or by hand waits for the machine's turn in `src/lib/http-client/scryfall-pace.ts`, at most one a second across all processes (decision 139).

- Send each paced request once through `src/lib/http-client/scryfall-transport.ts`. The transport must never resend it on its own. Keep Scryfall addresses in the modules that build the requests. Project code must never invoke curl or wget.
- Only tests may give the client a fake network, stand-in server or pace. No test sends to Scryfall. Workers load `test/refuse-scryfall.ts`, child Node processes load `test/refuse-scryfall-lookups.ts`, and commands enforce `src/lib/http-client/scryfall-refusal.ts`.
- Lint restricts global `fetch`. The boundary, timing and transport checks live in `test/scryfall-fences.test.ts`, `test/scryfall-pace.test.ts` and `test/scryfall-transport.test.ts`.

## Moxfield

In app code, use `getMoxfieldDeck` in `src/lib/moxfield/deck.ts` for every Moxfield request. It keeps calls more than a second apart and stops after a refusal. The shared client refuses Moxfield addresses. Only `getMoxfieldDeck` calls its transport. Only the transport, `src/lib/http-client/moxfield.ts`, reads the server secret `MOXFIELD_USER_AGENT`. Only the Moxfield and Scryfall transports import Node's network modules. Lint and `test/moxfield-fences.test.ts` check this boundary.

For a manual request on Ronny's server, first read `~/moxfield-research/README.md`. Use only the tool there and follow its rate, sender and User-Agent rules.
