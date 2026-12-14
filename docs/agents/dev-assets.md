# Get real cards for a frontend preview

Use the development asset server for fixtures and local previews. Keep its address out of the production app.

Set `ASSETS` to the HTTPS origin of the Tailscale service, including port 3011. On the backend machine, `npm run dev:assets` uses `http://127.0.0.1:3011` by default and needs `DATABASE_URL`.

A browser preview can read the service from an HTTP or HTTPS origin on `localhost`, `127.0.0.1` or `[::1]`. If you open the preview by a LAN address or Tailscale hostname, fetch the assets from the preview server or download them first.

## Find a printing

```sh
curl -fsS "$ASSETS/health"
curl -fsSG "$ASSETS/printings" --data-urlencode 'name=Insectile Aberration'
```

Check `count` before reading `printings[0]`. A missing or hidden printing gives an empty list. Choose one lookup per request.

| What you need | Parameters for `GET /printings` |
| --- | --- |
| A particular printing from search | `id` with its `printing.scryfallId` |
| A known set and collector number | `set=khm&number=114` |
| One printing per matching card | `name` with the whole name, either face or a literal substring. Exact names come first. The default limit is 1. |
| A full name or face with accents or punctuation omitted | `q` with `!"Jace, Vryns Prodigy"` or `!"Nazgul"` |
| All printings of a card | `q` with `!"Delver of Secrets" unique:prints` |
| Cards with a front and a back to play | `q` with `is:transform or is:mdfc`. The broader `is:dfc` includes art cards and tokens. |

Use `--data-urlencode` or `URLSearchParams` for names and search text. A `q` search includes unstocked printings and defaults to 10 results. Read `warnings` for terms the search ignored. Set `limit` to 1 through 50. Keep it fixed and increase `page` from 1 until `page * limit >= total`. Use the Scryfall ID to keep the same art across requests.

## Get the pictures

```sh
curl -fsSG "$ASSETS/printings" -d set=khm -d number=114 > valki.json
jq -r '.printings[0].images[] | [.face, .urls.grid] | @tsv' valki.json | while read -r face path; do
  curl -fsS "$ASSETS$path" -o "$face.webp"
done
```

This downloads Valki as `0.webp` and Tibalt as `1.webp`. `images[]` and `faces[].image` have the player API's [`CardImage` shape](../api/README.md#show-a-picture). The paths are relative to the asset server, so resolve each against the reply's URL: `new URL(urls.grid, replyUrl)`. Use `urls.thumb`, `urls.grid` or `urls.display` for the size you need. Keep the artist and copyright visible. Never alter the image.

- Read `faces[]` in order for each face's name, mana cost, text, stats, artist and `image`. A printing with no separate faces has `faces: []` and uses the printing's own fields.
- Use `images[]` to download each distinct picture once. Split and Adventure cards share one picture. A missing picture gives `face.image === null`. Never guess a back URL.
- For meld, find the entry with `component === "meld_result"` in `scryfall.all_parts` and request its `id` as another printing.

## Keep a preview fast

Fetch only the size on screen. A cold image or ruling shares the machine's [one Scryfall request per second](../adr/0139-one-scryfall-request-a-second-from-the-machine.md). A large cold batch can exceed a 30-second client timeout. Check `X-Image-Cache` and `X-Rulings-Cache` for `hit` or `miss`. Browsers can reuse unchanged images after the server checks that the printing is still visible.

For a gallery, download the fixtures once from a shell with `curl` and `jq`. Run this in an empty directory. It keeps two requests in flight and saves each picture by printing ID and face. Use the saved pictures when you reload the preview.

```sh
export ASSETS
curl -fsSG "$ASSETS/printings" --data-urlencode 'q=layout:modal_dfc set:znr' -d limit=10 > cards.json
jq -er '.printings[] | .scryfallId as $id | .images[] | [.urls.grid, "\($id)-\(.face).webp"] | @tsv' cards.json > images.tsv
xargs -n 2 -P 2 sh -ec 'curl -fsS "$ASSETS$1" -o "$2.part" && mv "$2.part" "$2"' _ < images.tsv
```

Fetch the relative `rulings` path when the player opens rulings. The server keeps them for seven days. Use `?refresh=1` only to force a new read. Read `marketPrices` by finish and credit MTGJSON and TCGplayer. An absent price means unknown.
