# Map tiles for shop pages: research for issue #209

Checked on 2026-11-05 (map #205). Every quote below was read on that day from the page named next to it. The fetch tool limits quotes to about 125 characters, so long clauses are quoted in part and paraphrased otherwise; paraphrases are marked "(paraphrase)". Nothing here is a decision.

## Summary for Ronny

Each shop page needs a small map with the shop's pin, plus a "Directions" button. The map picture has to come from somewhere. The question is who serves it to us for free, and whether an LLC may use it.

1. **OpenStreetMap's own tile server is not meant for us.** It is run by volunteers, has no guarantee, and its policy says access can be withdrawn without notice. It is fine for trying things out, not for a business's pages.
2. **OpenFreeMap is the closest fit.** It is free, needs no sign-up or key, puts no limit on map views, and says commercial use is allowed ("Yes"). The catch: it is one small donation-funded service with no promise it stays up. Its own site says it has been the production map of one other site (MapHub) since June 2024.
3. **Self-hosting is the safe fallback and costs almost nothing.** A region (Oklahoma, or the US) can be one file (PMTiles) on our own server or on Cloudflare storage. No outside service can switch us off. The price is some setup work and a file to refresh now and then.
4. **Most "free tiers" ban commercial use or cap it low.** Stadia Maps and MapTiler free plans are non-commercial only; CARTO allows 1M commercial tile requests a month on a free key; Thunderforest's free plan is 150k requests a month (its terms say commercial use is "permitted and encouraged"). All need an account, and all show their own credit on the map.
5. **Directions button: no key, no cost.** A plain web link to Google Maps or Apple Maps opens the phone's maps app (or a browser if the app is missing). See section 4.
6. **Every option requires an "OpenStreetMap" credit on the map.** It is a small line in a corner of the map.

Rough leaning (not a decision): start on OpenFreeMap through MapLibre, and keep the self-hosted PMTiles route ready as plan B, because the style and library stay the same either way.

## 1. OpenStreetMap Foundation's own tiles

Source: [Tile Usage Policy](https://operations.osmfoundation.org/policies/tiles/), fetched 2026-11-05.

- URL must be exactly `https://tile.openstreetmap.org/{z}/{x}/{y}.png` (paraphrase).
- Attribution: credit "OpenStreetMap" clearly, typically bottom-right, not hidden behind a toggle (paraphrase).
- Identification: a distinct, stable `User-Agent` naming the app with a contact method; library default User-Agents are prohibited (paraphrase).
- Web: browsers must send a valid `Referer`; do not set a restrictive Referrer-Policy and do not strip it via proxy or CDN (paraphrase).
- Caching: honour cache headers; if you cannot, keep tiles at least 7 days (paraphrase).
- Bulk downloading (fetching tiles before a user views them, pre-seeding areas, wide scans at zoom 14 and up) is prohibited; "Offline use is not permitted on `tile.openstreetmap.org`."
- Heavy use: access may be blocked without notice (paraphrase).
- Commercial: commercial and donation-seeking services are warned that access can be withdrawn at any time; no SLA (paraphrase). The policy does not ban commercial use, but it gives no guarantee.
- It points to alternatives: hosted OSM-based tile providers, switch2osm.org for self-hosting, and vector tiles rendered in the client (paraphrase).

Attribution rule: [OSMF Attribution Guidelines](https://osmfoundation.org/wiki/Licence/Attribution_Guidelines): "Attribution must be to “OpenStreetMap”." and "the credit should typically appear in a corner of the map." The text should link to `openstreetmap.org/copyright` so users can find the licence (ODbL).

Library: Leaflet's own quick start uses this server and warns: "read the Tile Usage Policy of OpenStreetMap if you're going to use the tiles in production" ([Leaflet quick start](https://leafletjs.com/examples/quick-start/), via Context7).

Verdict for us: raster images only, no key, no cost, but no guarantee and a User-Agent/Referer duty. For a business site, treat as a dev fallback only.

## 2. Options

### OpenFreeMap (public instance)

Sources: [home](https://openfreemap.org/), [terms](https://openfreemap.org/tos/), [quick start](https://openfreemap.org/quick_start/), [GitHub README](https://github.com/hyperknot/openfreemap), all 2026-11-05.

- Limits: "there are no limits on the number of map views or requests." Offline downloads are capped at 3,000 tiles or 50 MB per download, at most 4 parallel requests, with a unique User-Agent (terms; paraphrase).
- Key and sign-up: "no registration, no user database, no API keys, and no cookies."
- Commercial use: the FAQ answers the commercial-use question with "Yes." (as relayed by the fetch tool; not re-read on the raw page). The terms page itself says nothing about commercial use.
- Attribution: "Attribution is required." MapLibre adds it automatically; other clients must show "OpenFreeMap" (optional), "© OpenMapTiles" and "Data from OpenStreetMap" (quick start).
- Guarantees: "a completely free service provided “as-is,” with no warranties", and the operator may stop it "at any time without notice" (terms). No SLA.
- Cost if traffic grows: free; the operator asks for monthly donations. A donation or support plan is our own choice.
- Library: MapLibre GL JS, vector tiles. Styles: `https://tiles.openfreemap.org/styles/liberty`, `.../bright`, `.../positron`. Leaflet works through `@maplibre/maplibre-gl-leaflet`.
- Self-host: "You can either self-host or use our public instance"; the production setup is open source (MIT).
- Static images: no static-image API. A static look is `interactive: false` in MapLibre (not checked against OpenFreeMap terms as a screenshot; see section 6).

### Self-hosted Protomaps PMTiles

Sources: [PMTiles docs](https://docs.protomaps.com/pmtiles/), [downloads](https://docs.protomaps.com/basemaps/downloads), [MapLibre usage](https://docs.protomaps.com/basemaps/maplibre), [Cloudflare R2 pricing](https://developers.cloudflare.com/r2/pricing/), all 2026-11-05.

- What it is: "PMTiles is a single-file archive format for pyramids of tiled data."
- Hosting: "A PMTiles archive can be hosted on a storage platform like S3, and enables low-cost, zero-maintenance map applications." Readers use "HTTP Range Requests to fetch only the relevant tile or metadata."
- Size: the planet is "roughly 120 gigabytes" (zoom 0 to 15); `pmtiles extract` cuts a region and `--maxzoom` drops zoom levels, each extra zoom roughly doubling size (paraphrase). A state is a small fraction of that; I did not measure Oklahoma.
- Source data: daily builds at `maps.protomaps.com/builds`; the page says "hotlinking to these downloads are discouraged" and to copy the file to your own storage.
- Licence and attribution: the basemap is an "Open Database License Produced Work"; OpenStreetMap attribution is required. Protomaps' example credit: `Protomaps © OpenStreetMap`.
- Key and sign-up: none. Commercial use: ODbL allows it with attribution; the Protomaps pages read state no further terms.
- Cost: our own server's disk and bandwidth, or Cloudflare R2. R2 free tier: 10 GB storage, 1M Class A and 10M Class B operations a month, egress free; beyond that $0.015/GB-month and $0.36 per million reads. A state-sized file fits the free tier.
- Library: MapLibre GL JS with the `pmtiles` protocol (`pmtiles://https://.../file.pmtiles`); Leaflet also works through the pmtiles library; styles come from the `@protomaps/basemaps` npm package.
- Work for us: fetch an extract, host it, refresh it (say quarterly), and host the glyph and sprite files the style needs (the docs say they come from the basemaps-assets repository). Serving range requests through Cloudflare's free plan was not tested.

### MapTiler Cloud

Sources: [pricing](https://www.maptiler.com/cloud/pricing/), [terms](https://www.maptiler.com/terms/), 2026-11-05.

- Free: "100k/month" API requests; "Suitable for testing, PoC, prototyping, personal, or non-commercial use." Service pauses until next month unless you upgrade.
- Paid: Flex "$30/month (USD)" plus extra usage ("$0.15/1k requests", "$2.50/1k sessions").
- Attribution: free plan requires "MapTiler logo on the map"; terms require "© MapTiler" with the logo for free accounts, always visible.
- Key: sign-up and API key. Library: MapLibre GL JS (also Leaflet raster). A static maps API exists (not read).
- Verdict: free tier is non-commercial; the cheapest legal commercial route is $30/month, the whole site budget.

### Stadia Maps

Sources: [pricing](https://stadiamaps.com/pricing/), [terms](https://stadiamaps.com/terms-of-service/), [auth docs](https://docs.stadiamaps.com/authentication/), 2026-11-05.

- Free: "200,000 credits/month", "Commercial use not allowed." Terms: "Our free tier may only be used for non-commercial or evaluation purposes" (Sec. 13).
- Paid: Starter $20/month, Standard $80, Professional $250.
- Key: sign-up; domain-based authentication available ("the easiest form of authentication for production web apps"); needs a Referer.
- Attribution: required; include Stadia Maps and OpenMapTiles (migration guide).
- Library: MapLibre or Leaflet. A static maps API exists (not read).
- Verdict: free tier unusable for a business; $20/month is the entry price.

### CARTO basemaps

Sources: [README](https://github.com/CartoDB/basemap-styles), [terms](https://carto.com/legal/basemap-terms/), 2026-11-05.

- Free key: "Keys are free for non-commercial use up to 5M tile requests a month and for commercial use up to 1M a month." Above that, a paid Basemaps Commercial plan.
- "Commercial Use" is defined as use "in or for a website, application, product or service that is offered for a fee" (Sec. 1.g). A site free to players but charging shops later could fall under it.
- Free services are "provided on a revocable basis" and CARTO may "block, rate-limit, suspend or revoke any API key at its sole discretion and without prior notice" (Sec. 3.c, 8.b).
- Attribution: "Customer must provide attribution to both OpenStreetMap and CARTO" (Sec. 13.a), prominent.
- Key: needed ("Requests without a key are served with an 'API key required' watermark"). Library: Leaflet raster tiles and MapLibre vector styles.
- I did not read CARTO's current price list.

### Thunderforest

Sources: [pricing](https://www.thunderforest.com/pricing/), [terms](https://www.thunderforest.com/terms/), 2026-11-05.

- Free Hobby plan: "150,000 tile requests per month", limited quota; the pricing page does not address commercial use on it.
- Terms: "Commercial use is permitted and encouraged." and "We reserve the right to modify or withdraw the free plan."
- Paid: Solo Developer $125/month, Small Business $255, Large Business $525.
- Attribution: both "Thunderforest" and "OpenStreetMap contributors" required, may not be removed. Caching proxies not permitted.
- Key: sign-up and key. Library: Leaflet raster (and vector tiles). Styles are cycling/outdoor flavoured, so less suited to a shop pin.

## 3. Libraries

- **Leaflet** (raster tiles, small): `new TileLayer(url, {attribution})` plus a marker. Provider-neutral: "Leaflet doesn't even contain a single provider-specific line of code" (Leaflet docs via Context7). `react-leaflet` gives `MapContainer`, `TileLayer` and `Marker`. Leaflet touches `window`, so in Next.js it must load client-side only (my knowledge; read `node_modules/next/dist/docs/` before building).
- **MapLibre GL JS** (vector tiles, WebGL): `style` takes "a URL to such JSON"; `interactive: false` turns off pan and zoom; `cooperativeGestures` makes the map need two fingers on mobile, so it does not trap page scroll; "Showing the logo of MapLibre is not required"; `attributionControl` is on by default (Context7, `/maplibre/maplibre-gl-js`). OpenFreeMap and PMTiles both need this library (or the Leaflet bridge).
- Static versus interactive: OpenFreeMap and PMTiles offer no static-image service. Stadia and MapTiler sell static-image APIs on their keyed plans (not read). A non-interactive MapLibre map with a pin is the simplest "static" look.

## 4. Directions button without an API key

- **Google Maps**: "You don't need a Google API key to use Maps URLs." Format `https://www.google.com/maps/dir/?api=1&destination=...`, optional `travelmode` (driving, walking, bicycling, two-wheeler, transit); `api=1` is required. On a phone with the app, "the URL launches Google Maps in the Maps app and performs the requested action"; otherwise it opens in a browser ([Maps URLs](https://developers.google.com/maps/documentation/urls/get-started), 2026-11-05; the `api=1` and URL forms were also seen on the raw page).
- **Apple Maps**: Apple's current docs ([Unified Map URLs](https://developer.apple.com/documentation/mapkit/unified-map-urls), read from Apple's documentation JSON, 2026-11-05) say "In iOS 18.4 and later, macOS 15.4 and later" there is a unified set of URLs. Directions: `https://maps.apple.com/directions?destination=<address, lat,lng or name>&mode=driving`, with optional `source`, `destination-place-id`, `waypoint`, and `mode` of `driving`, `walking`, `transit` or `cycling`. Apple's first example is directions "from a person's current location" when `source` is omitted.
- The older `?daddr=` and `dirflg` form is what search results describe; I could not read Apple's archived page that defines it, so it is not confirmed here.
- Neither scheme needs a key or has a fee. Neither guarantees which app opens: Apple links open Apple Maps on iPhones, Google links open Google Maps if installed. A common pattern is to show Apple's link on iOS and Google's elsewhere, or to show both (a design choice for the ticket).
- Use coordinates (we have them per shop) plus the shop name, so the pin does not depend on address spelling.

## 5. Comparison

| Option | Free limit | Key / sign-up | Commercial use | Cost if it grows | Attribution | Library |
|---|---|---|---|---|---|---|
| OSMF tile.openstreetmap.org | none stated; "heavy use" can be blocked | none | not banned, but access can be withdrawn at any time, no SLA | no paid tier | OpenStreetMap, in a corner | Leaflet / any raster |
| OpenFreeMap | no limit on views or requests | none | FAQ says "Yes" | free; donations asked | OpenFreeMap (optional), OpenMapTiles, OpenStreetMap | MapLibre (Leaflet via bridge) |
| PMTiles self-hosted | our server, or R2 (10 GB, 10M reads free) | none | yes (ODbL, with credit) | server or R2 pricing | Protomaps (example), OpenStreetMap | MapLibre, Leaflet |
| MapTiler | 100k requests/month | key | free plan non-commercial | Flex $30/month + usage | MapTiler logo on free | MapLibre, Leaflet |
| Stadia Maps | 200k credits/month | key or domain auth | free plan not allowed | $20/$80/$250 per month | Stadia, OpenMapTiles, OSM | MapLibre, Leaflet |
| CARTO | 1M requests/month commercial, 5M non-commercial | key | allowed up to 1M, revocable | Commercial plan (price not read) | CARTO and OpenStreetMap | Leaflet, MapLibre |
| Thunderforest | 150k requests/month | key | terms: "permitted and encouraged" | $125/$255/$525 per month | Thunderforest and OSM | Leaflet |

## 6. Uncertain

- OpenFreeMap's "commercial use: Yes" came from the FAQ as relayed by the fetch tool; I did not see it on the raw page, and the terms page is silent on commercial use. Ask the operator by email if the LLC wants it in writing.
- OpenFreeMap has no SLA and may stop "at any time without notice". How long it will last cannot be known from the pages.
- Whether Cloudflare's free plan caches and serves PMTiles range requests well from our server, and the size of an Oklahoma (or US) extract at our chosen zoom, were not measured.
- I did not measure how many tile requests one shop-page view makes. An interactive map loads several tiles per view, so a "100k requests" cap is far fewer than 100k page views.
- Whether a site free to players that may later charge shops counts as "commercial" under CARTO's definition ("offered for a fee") is a question for a lawyer, not me.
- Apple's older `daddr`/`dirflg` link form is not verified against Apple's page; only the unified form (iOS 18.4+) is. Behaviour on older iPhones is unknown.
- MapTiler, Stadia, CARTO and Thunderforest terms and prices can change; each page was read once, today. I did not read the static-image API terms of any host, nor CARTO's paid pricing.
- Whether using a screenshot of a hosted map as a static image is allowed under each host's terms was not checked.
