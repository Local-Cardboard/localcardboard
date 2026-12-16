# Stock import

A player sees a shop's stock as the shop's latest stock arrival gave it. `npm run import:stock -- <shop slug> <file>` loads one shop's stock arrival from a JSON file of stock lines. The file's modified time is when the stock arrived, and every line the file lists shows that time as last updated. A line from the same source that a newer file leaves out is gone, so a search for that card no longer lists the shop.

## Sub-features

- `stock-load` loads a file for a stored shop, exits 0 and records one succeeded import run for `stock:<slug>` whose `file_updated_at` is the file's modified time.
- `stock-dated` puts the file's modified time on every listed line's `updated_at` and on the shop's `stock_arrival.arrived_at`.
- `stock-left-out` removes a line a newer file leaves out.
- `stock-unchanged` logs a file no newer than the last one loaded as `unchanged`, exits 0 and changes no line.
- `stock-repeat` accepts an identical forced replay without a new revision.
- `stock-invalid` refuses a bad line or an unknown shop without changing stock.
- `stock-published` records the first publication that includes each saved revision.
- `stock-stale` refuses an older file given with `--force`: exit 1, a failed run that names the later arrival time, and no line changed.
- `stock-future` refuses a file modified in the future: exit 1, a failed run that says so, and no line changed.

## How to get to it (user POV)

- Run `npm run import:stock -- <shop slug> <file>`, with `--force` to skip the test against the last file loaded.
- See the result in a search for a card the shop stocks.

## Driving it with lcb-verify

Preconditions:

- Use Bash, jq and a fresh copy with made-up stock. Use `$V launch --daemon` for the publication checks. With `$V launch` alone, Postgres answers and saved revisions stay pending.
- Use a shop with only `made-up` stock and no earlier `stock:<slug>` import. The first file must take over every line before a later file can remove one. Use a different fresh copy for the [card trip](card-trip.md).

### Choose a card

```sh
RUN=$($V doctor | sed -n 's/^run folder //p')
SHOP=trade-routes-tulsa
$V sql sources "SELECT source, arrived_at FROM stock_arrival WHERE shop_id=(SELECT id FROM shop WHERE slug='$SHOP')"
$V sql one-shop "SELECT p.name FROM stock_line l JOIN card_printing p USING (scryfall_id)
  JOIN shop s ON s.id=l.shop_id WHERE l.in_stock AND NOT p.content_warning
  AND p.missing_since IS NULL AND p.name ~ '^[A-Za-z ]+$' GROUP BY p.name
  HAVING count(DISTINCT l.shop_id)=1 AND min(s.slug)='$SHOP' ORDER BY p.name LIMIT 3"
```

Use a name the query returns. Check that search shows just this shop before proceeding. The example uses Abaddon the Despoiler.

```sh
CARD='Abaddon the Despoiler'
QUERY="name:/^$CARD$/ include:unstocked"
$V search "$QUERY"
```

### Load two arrivals

Create each file when needed so its time is later than the previous arrival. Check the run folder and the source before writing.

```sh
(
  vars=$($V env) || exit
  eval "$vars"
  psql -X "$DATABASE_URL" -v ON_ERROR_STOP=1 -Atc "SELECT json_agg(json_build_object(
    'scryfallId', l.scryfall_id, 'finish', l.finish, 'condition', l.condition, 'lang', l.lang,
    'shopPrice', l.shop_price::text, 'quantity', l.quantity, 'name', p.name))
    FROM stock_line l JOIN card_printing p USING (scryfall_id)
    WHERE l.shop_id=(SELECT id FROM shop WHERE slug='$SHOP')" > "$RUN/named.json"
)
jq 'map(del(.name))' "$RUN/named.json" > "$RUN/all.json"
$V run stock-all -- npm run -s import:stock -- "$SHOP" "$RUN/all.json"
$V search "$QUERY"
jq --arg card "$CARD" 'map(select(.name!=$card) | del(.name))' "$RUN/named.json" > "$RUN/without.json"
$V run stock-without -- npm run -s import:stock -- "$SHOP" "$RUN/without.json"
$V search "$QUERY"
```

Expect two successes with every supplied line written. Check the publication result before rebuilding anything. Expect the shop again after the first load, then the same card marked `no matching copies reported` after the second.

### Check the records

```sh
RUNS="SELECT status, file_updated_at, search_revision, published_at, counts, error
  FROM import_run WHERE source='stock:$SHOP' ORDER BY started_at,id"
LINES="SELECT a.arrived_at, count(l.scryfall_id) AS kept,
  count(*) FILTER (WHERE p.name='$CARD') AS removed_card,
  count(*) FILTER (WHERE l.updated_at<>a.arrived_at OR l.source<>a.source) AS mismatches
  FROM stock_arrival a JOIN shop s ON s.id=a.shop_id LEFT JOIN stock_line l ON l.shop_id=s.id
  LEFT JOIN card_printing p USING (scryfall_id)
  WHERE s.slug='$SHOP' AND a.source='import-stock' GROUP BY a.arrived_at"
stat -c %y "$RUN"/{all,without}.json
$V sql runs "$RUNS"
$V sql lines "$LINES"
jq length "$RUN/without.json"
```

Compare both file dates to the millisecond. Expect the second arrival time, the file's line count and two zeroes. Each save has a `search_revision`. A confirmed publication sets `published_at` once. For a failed publication, check the [pending revision and replay](search-daemon.md#check-a-pending-publication).

### Repeat or reject an arrival

```sh
$V run same -- npm run -s import:stock -- "$SHOP" "$RUN/without.json"
$V run force-same -- npm run -s import:stock -- "$SHOP" "$RUN/without.json" --force
```

Expect `unchanged` on the first run. The forced replay succeeds with zero written. Neither gets a new revision. Run the following commands one at a time. Each import should exit 1. Check `$V doctor`, `$V sql runs "$RUNS"` and `$V sql lines "$LINES"` after each refusal. The saved lines, arrival and publication dates must stay put.

```sh
$V run stale-file -- npm run -s import:stock -- "$SHOP" "$RUN/all.json" --force
jq '.[0].finish="invalid"' "$RUN/without.json" > "$RUN/bad.json"
$V run invalid -- npm run -s import:stock -- "$SHOP" "$RUN/bad.json"
$V run unknown -- npm run -s import:stock -- no-such-shop "$RUN/all.json"
$V sql unknown "SELECT status,error FROM import_run WHERE source='stock:no-such-shop'"
touch -d '+1 hour' "$RUN/without.json"
$V run future -- npm run -s import:stock -- "$SHOP" "$RUN/without.json"
rm "$RUN"/{named,all,without,bad}.json
```

Expect failures for the later saved arrival, the bad finish, the unknown shop and the future date respectively. The unknown shop gets its own run log.

## Gotchas

- Use only made-up stock. The command has no stock brake or price check.
- A file no newer than the last success is skipped unless forced. A forced older file still fails.
- Copying a file can change its arrival time. Use `cp -p` to keep the time.
- For a [first empty file](cards.md#compare-a-missing-report-with-an-empty-one), use a shop without any arrival. An empty file cannot remove another source's lines.
- Review [publication failures](../../../../docs/agents/database.md#refresh-search-after-an-import) before retrying. Run `$V cleanup` to discard imported stock.
