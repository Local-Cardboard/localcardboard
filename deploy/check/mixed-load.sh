#!/usr/bin/env bash
set -euo pipefail
deck=${1:?pass a synthetic deck file}
box=deploy/check/box.sh
sql() { "$box" exec 'runuser -u rehearsal -- psql -XAtq -v ON_ERROR_STOP=1' <<<"$1"; }
lost() { "$box" exec "grep -c '\"clickLost\":true' /srv/logs/web.log || test \$? = 1"; }
shop=board-wipe-owasso
IFS='|' read -r printing website < <(sql "
  SELECT scryfall_id, website FROM shop JOIN stock_line ON shop.id = stock_line.shop_id
  JOIN card_printing USING (scryfall_id)
  WHERE listed AND slug = '$shop' AND card_printing.name = 'Lightning Bolt'
  ORDER BY scryfall_id LIMIT 1")
clicks="SELECT count(*), count(*) FILTER (WHERE slug = '$shop' AND page = 'search'
  AND scryfall_id = '$printing') FROM shop_click JOIN shop ON shop.id = shop_click.shop_id"
IFS='|' read -r before matching < <(sql "$clicks")
losses=$(lost)
status=0
"$box" probe deploy/check/mixed-load.mjs "$shop" "$printing" "$website" < "$deck" || status=$?
IFS='|' read -r after checked < <(sql "$clicks")
lostAfter=$(lost)
printf '{"clicks":%d,"matching":%d,"lost":%d}\n' "$((after-before))" "$((checked-matching))" "$((lostAfter-losses))"
(( status == 0 && after - before == 40 && checked - matching == 40 && lostAfter == losses ))
