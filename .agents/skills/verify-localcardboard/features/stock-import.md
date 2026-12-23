# Stock import

Follow one card through two synthetic deliveries. The first takes over this shop's made-up lines. The second omits that card. Check what a player can still find after each load.

## Sub-features

- `stock-load` records a succeeded `stock:<slug>` run for each accepted delivery.
- `stock-dated` checks the file time against `file_updated_at`, the `import-stock` arrival and winning lines.
- `stock-left-out` withdraws omitted lines that source still owns.
- `stock-unchanged` skips reading a file no newer than the newest success.
- `stock-repeat` accepts an identical forced replay without a new revision.
- `stock-conflict` rejects a forced file with the saved arrival's time and different lines.
- `stock-invalid` rejects a bad line or an unknown shop.
- `stock-published` dates each revision at its first confirmed publication.
- `stock-stale` rejects a forced file older than the saved arrival from this source.
- `stock-future` rejects a future file time.

## How to get to it (user POV)

- Load one shop's JSON array with `npm run import:stock -- <shop slug> <file>`. Add `--force` only to bypass the log's date check.
- Search for the card before and after each delivery.

## Driving it with lcb-verify

Preconditions:

- Use Bash, jq and a fresh copy with made-up stock. Use `$V launch --daemon` for the publication checks. With `$V launch` alone, Postgres answers and saved revisions stay pending.
- Use a listed shop with only `made-up` stock and no earlier `stock:<slug>` run. Keep other writers off the copy. Use a different fresh copy for the [card trip](card-trip.md).

### Choose a card

```sh
RUN=$($V doctor | sed -n 's/^run folder //p')
SHOP=trade-routes-tulsa
$V sql sources "SELECT source, arrived_at FROM stock_arrival WHERE shop_id=(SELECT id FROM shop WHERE slug='$SHOP')"
$V sql prior "SELECT status FROM import_run WHERE source='stock:$SHOP'"
$V sql one-shop "SELECT p.name FROM stock_line l JOIN card_printing p USING (scryfall_id)
  JOIN shop s ON s.id=l.shop_id WHERE l.in_stock AND NOT p.content_warning
  AND p.missing_since IS NULL AND p.name ~ '^[A-Za-z ]+$' GROUP BY p.name
  HAVING count(DISTINCT l.shop_id)=1 AND min(s.slug)='$SHOP' ORDER BY p.name LIMIT 3"
```

Require just the `made-up` arrival and no prior runs. Replace the placeholder with a name from `one-shop`. Check that search returns one card with just this shop.

```sh
CARD='<name from one-shop>'
QUERY="name:/^$CARD$/ include:unstocked"
LCB_SEARCH_FALLBACK=off $V search "$QUERY"
```

### Load two arrivals

Check the run folder before writing. Keep the files on this copy because imported lines lose the `made-up` source label. Create each file when needed so its time is later than the preceding arrival. Run one load at a time. With a daemon, require a published stock refresh before each search. A publication error exits 1 after commit. Check the [pending revision and replay](search-daemon.md#check-a-pending-publication) before rebuilding anything.

```sh
(
  vars=$($V env) || exit
  eval "$vars"
  psql -X "$DATABASE_URL" -v ON_ERROR_STOP=1 -Atc "SELECT json_agg(jsonb_build_object(
    'scryfallId', l.scryfall_id, 'finish', l.finish, 'condition', l.condition, 'lang', l.lang,
    'shopPrice', l.shop_price::text, 'name', p.name) ||
    CASE WHEN l.quantity IS NULL THEN jsonb_build_object('inStock', l.in_stock)
         ELSE jsonb_build_object('quantity', l.quantity) END)
    FROM stock_line l JOIN card_printing p USING (scryfall_id)
    WHERE l.shop_id=(SELECT id FROM shop WHERE slug='$SHOP')" > "$RUN/named.json"
)
jq 'map(del(.name))' "$RUN/named.json" > "$RUN/all.json"
$V run stock-all -- npm run -s import:stock -- "$SHOP" "$RUN/all.json"
LCB_SEARCH_FALLBACK=off $V search "$QUERY"
jq --arg card "$CARD" 'map(select(.name!=$card) | del(.name))' "$RUN/named.json" > "$RUN/without.json"
jq length "$RUN"/{all,without}.json
```

Stop unless the second count is smaller than the first and still above zero. The file must omit the chosen card and keep a line for the bad finish test.

```sh
$V run stock-without -- npm run -s import:stock -- "$SHOP" "$RUN/without.json"
LCB_SEARCH_FALLBACK=off $V search "$QUERY"
```

On this fixture expect exit 0 twice. The first file is newer than all the made-up lines, so it wins every line. Require the shop in the first search. The second writes every remaining line and withdraws all lines for the chosen name. Require the same card with `no matching copies reported`. Coverage stays the same.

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
```

Match each `file_updated_at` to its file time truncated to milliseconds. Both runs must have `status=succeeded`, distinct revisions and `counts.lines` and `counts.written` equal to their respective file lengths. Require the second arrival time, the second file's length and two zeroes in `lines`. Expect `published_at` on both runs with confirmed publication and null on Postgres alone.

### Repeat or reject an arrival

```sh
$V run same -- npm run -s import:stock -- "$SHOP" "$RUN/without.json"
$V run force-same -- npm run -s import:stock -- "$SHOP" "$RUN/without.json" --force
$V sql runs "$RUNS"
$V sql lines "$LINES"
```

Expect `unchanged`, then `succeeded` with zero written. Neither run gets a revision. Both can retry publication. Expect `idle` on an up-to-date daemon.

**Conflicting file.** Set `OTHER` to a second name from `one-shop`. Copy the last file with that card at $0.01 and the same file time.

```sh
OTHER='<another name from one-shop>'
jq --arg card "$CARD" --arg other "$OTHER" 'map(select(.name!=$card)
  | if .name==$other then .shopPrice="0.01" else . end | del(.name))' "$RUN/named.json" > "$RUN/conflict.json"
touch -r "$RUN/without.json" "$RUN/conflict.json"
stat -c '%y %n' "$RUN"/{without,conflict}.json
cmp "$RUN"/{without,conflict}.json
saved() {
  LCB_SEARCH_FALLBACK=off LCB_VERIFY_LABEL="offer-$1" $V search "name:/^$OTHER$/ shop:$SHOP"
  $V sql "stock-$1" "SELECT count(*), md5(string_agg(l::text, ',' ORDER BY l::text)) FROM stock_line l
    WHERE l.shop_id=(SELECT id FROM shop WHERE slug='$SHOP')"
  $V sql "revision-$1" 'SELECT revision, full_revision, published_revision, generation FROM search_publication'
}
saved before | tee "$RUN/before.txt"
$V run conflict -- npm run -s import:stock -- "$SHOP" "$RUN/conflict.json" --force
saved after | tee "$RUN/after.txt"
diff "$RUN"/{before,after}.txt && echo 'offer, stock and revision unchanged'
$V sql runs "$RUNS"
rm "${RUN:?}"/{conflict.json,before.txt,after.txt}
```

Require equal times and different contents before the import. It must exit 1 with `was written before with other lines` and log a `failed` run without a revision. Both searches must show the shop at the same price above $0.01. Require exit 0 from every search and query, then the `unchanged` line.

Run the following commands one at a time. Each import should exit 1. Check `$V doctor`, `$V sql runs "$RUNS"` and `$V sql lines "$LINES"` after each refusal. The saved lines, arrival and publication dates must stay put.

```sh
$V run stale-file -- npm run -s import:stock -- "$SHOP" "$RUN/all.json" --force
jq '.[0].finish="invalid"' "$RUN/without.json" > "$RUN/bad.json"
$V run invalid -- npm run -s import:stock -- "$SHOP" "$RUN/bad.json"
$V run unknown -- npm run -s import:stock -- no-such-shop "$RUN/all.json"
$V sql unknown "SELECT status,error FROM import_run WHERE source='stock:no-such-shop'"
cp "$RUN/without.json" "$RUN/future.json"
touch -d '+1 hour' "$RUN/future.json"
$V run future -- npm run -s import:stock -- "$SHOP" "$RUN/future.json"
LCB_SEARCH_FALLBACK=off $V search "$QUERY"
rm "$RUN"/{named,all,without,bad,future}.json
```

Require a `failed` run naming the later arrival time, bad finish, unknown shop or future date respectively. The unknown shop gets its own run log. Search must still show no matching copies.

## Gotchas

- Change the timestamp only on the synthetic future file. Preserve [real arrival times](../../../../docs/agents/database.md#shops-and-stock).
- For a [first empty file](cards.md#compare-a-missing-report-with-an-empty-one), use a shop without any arrival. Zero written can still mean a new report or a withdrawal.
- Review [publication failures](../../../../docs/agents/database.md#refresh-search-after-an-import) before retrying. Run `$V cleanup` to discard imported stock.
