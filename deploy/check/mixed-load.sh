#!/usr/bin/env bash
set -euo pipefail
deck=${1:?pass a synthetic deck file}
box=deploy/check/box.sh
sql() { "$box" exec 'runuser -u rehearsal -- psql -XAtq -v ON_ERROR_STOP=1' <<<"$1"; }
lost() { "$box" exec "grep -c '\"clickLost\":true' /srv/logs/web.log || test \$? = 1"; }
shop=board-wipe-owasso
# Check every lowest priced line, including ties, independently of search and the card route.
IFS='|' read -r printing website offers < <(sql "
  WITH priced AS (
    SELECT p.name, coalesce(p.oracle_id, p.scryfall_id) AS key, p.scryfall_id, s.website,
      l.finish, l.condition, l.lang, l.quantity, l.shop_price,
      min(l.shop_price) OVER (PARTITION BY p.name) AS lowest
    FROM shop s JOIN stock_line l ON s.id = l.shop_id JOIN card_printing p USING (scryfall_id)
    WHERE s.listed AND s.slug = '$shop' AND p.name IN ('Lightning Bolt', 'Forest')
      AND p.missing_since IS NULL AND NOT p.content_warning AND l.in_stock
  )
  SELECT min(scryfall_id::text) FILTER (WHERE name = 'Lightning Bolt'), min(website),
    json_agg(json_build_array(name, key, scryfall_id, finish, condition, lang, quantity, shop_price::text)
      ORDER BY name, scryfall_id, finish, condition, lang)
  FROM priced WHERE shop_price = lowest")
clicks="SELECT count(*), count(*) FILTER (WHERE slug = '$shop' AND page = 'card'
  AND scryfall_id = '$printing') FROM shop_click JOIN shop ON shop.id = shop_click.shop_id"
IFS='|' read -r before matching < <(sql "$clicks")
losses=$(lost)
status=0
"$box" probe deploy/check/mixed-load.mjs "$shop" "$printing" "$website" "$offers" < "$deck" || status=$?
IFS='|' read -r after checked < <(sql "$clicks")
lostAfter=$(lost)
printf '{"clicks":%d,"matching":%d,"lost":%d}\n' "$((after-before))" "$((checked-matching))" "$((lostAfter-losses))"
(( status == 0 && after - before == 40 && checked - matching == 40 && lostAfter == losses ))
