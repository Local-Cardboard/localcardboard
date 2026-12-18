# Get cards for a frontend preview

Use the asset server only for development. Keep its address out of production. Set `ASSETS` to the [tailnet HTTPS origin](local-dev.md#persistent-services) on port 3011. On the backend machine, `npm run dev:assets` needs `DATABASE_URL` and defaults to `http://127.0.0.1:3011`.

Cross-origin browser reads work from HTTP or HTTPS previews on `localhost`, `127.0.0.1` or `[::1]`. For a LAN or tailnet preview origin, fetch from the preview server or save fixtures first.

## Choose a printing

Read the server's route examples at `/` and check the database at `/health`.

```sh
curl -fsS "$ASSETS/" | jq
curl -fsS "$ASSETS/health"
curl -fsSG "$ASSETS/printings" --data-urlencode 'name=Insectile Aberration'
```

Use one lookup at a time. Check `count` before reading `printings[0]`. A valid `id` for a missing or hidden printing gives an empty list. Its image and rulings routes return 404.

- `set` and `number` pick one match, preferring the current set when a code was reused. Use `id` with the returned `scryfallId` to keep the same printing.
- `name` treats search words literally. It ranks whole names before faces, then substrings. It returns one printing per card, one card by default.
- `q` runs local search with unstocked matches included. Read `warnings`. Use `unique:prints` for individual printings. Only `q` accepts `page`. Start at page 1 and keep `limit` (1–50, default 10) fixed until `page * limit >= total`.

## Save a gallery

In an empty directory, fetch only the size you need. Save each picture once by printing and face. Reuse the files on reload.

```sh
export ASSETS
curl -fsSG "$ASSETS/printings" --data-urlencode 'q=layout:modal_dfc set:znr' -d limit=10 > cards.json
jq -r '.printings[] | .scryfallId as $id | .images[] | [.urls.grid, "\($id)-\(.face).webp"] | @tsv' cards.json > images.tsv
if test -s images.tsv; then
  xargs -n 2 -P 2 sh -ec 'curl -fsS "$ASSETS$1" -o "$2.part" && mv "$2.part" "$2"' _ < images.tsv
fi
```

Resolve [image paths](../api/README.md#show-a-picture) against the reply URL. Read `faces[]` in order, or use the printing's fields when it's empty. Split and Adventure cards share one picture across faces. A face's `image` can be `null`. Never guess a back URL. For meld, request the `id` of the `meld_result` component in `scryfall.all_parts`.

Keep images [unaltered](data-sources.md#shops-and-images) with artist and copyright visible. Credit MTGJSON and TCGplayer for `marketPrices`. An absent price for a finish is unknown.

## Reuse cached assets

Cold images and rulings share the [Scryfall request limit](data-sources.md#scryfall-and-mtgjson). A large batch can time out. Check `X-Image-Cache` and `X-Rulings-Cache` for `hit` or `miss`.

- Cached images have no age limit. A changed source URL selects a new file. The server rechecks visibility before replying `304` to a browser.
- Fetch the relative `rulings` path on demand. Printings with the same card key share cached rulings. Once the file is seven days old, the next request tries to refresh it. Expiry doesn't delete it. Use `?refresh=1` to bypass the cached answer.
