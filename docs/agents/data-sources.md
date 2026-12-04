# Stock, card data and external requests

## Shops and images

- Obtain stock only through routes the shop agreed to. Never scrape TCGplayer, Shopify or any storefront.
- `data/shops.json` is the shop list. Change it through a PR and load it with `npm run import:shops`. It holds public shop details only. Outreach notes and private contacts stay in the shop tracker. A shop leaves the site with `"listed": false` and is never deleted. List Magic events only.
- After running `import:shops` by hand, read its warnings. It loads the whole file even when a shop loses its hours, weekly events or listing. To undo an unintended loss, load the last good file.
- Display Scryfall images as supplied, with the artist and copyright visible. Never crop, alter, blur or watermark them. The one exception is the search palette's foil shimmer over foil printings ([decision 156](../adr/0156-foil-shimmer-over-scryfall-images.md)).
- Show set and card symbols from our own copy, never Scryfall's links, because Scryfall redraws them.
- Keep shop API keys and the database URL in server environment variables, never in the repository.

## Prices

Prices are TCGplayer's market price only, loaded from MTGJSON. Load no other price provider, because MTGJSON's credit, which the site shows (decision 5), names only MTGJSON and TCGplayer. Players buy at shops, so the Scryfall import drops Scryfall's prices and purchase links.

## Scryfall and MTGJSON

Every server request to Scryfall or MTGJSON goes through `createHttpClient` in `src/lib/http-client/index.ts`, which sends the app's User-Agent and keeps the machine's pace of one Scryfall request a second (decision 139). For a manual Scryfall request, use `npm run scryfall:get` or `npm run scryfall:search`, never curl.

- Scryfall locks a client out for 30 seconds after an HTTP 429 and forbids retrying through the lockout. Never retry a 429 sooner or more often than the client does.
- Scryfall asks apps that use its tags to be able to switch one off. Switch off a bad tag by its tag ID, never its slug, with a one-line reason in `data/hidden-tags.json`, through a PR.
- No test sends to Scryfall.

## Moxfield

Moxfield allows at most one call a second and bans our IP for more. The user-agent it issued is a server secret. In app code, every Moxfield request goes through `getMoxfieldDeck` in `src/lib/moxfield/deck.ts`.

For a manual request on Ronny's server, first read `~/moxfield-research/README.md`. Use only the tool there and follow its rate, sender and User-Agent rules.
