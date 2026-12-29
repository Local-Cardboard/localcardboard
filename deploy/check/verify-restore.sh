#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
B=deploy/check/box.sh
health_on() {
  local reply
  reply=$($B exec 'curl -qfs --noproxy "*" --max-time 5 --retry 5 --retry-connrefused --retry-delay 1 http://127.0.0.1:3000/api/health') || return 1
  jq -es --arg target "$1" 'select(length == 1) | .[0] | select(.ok == true and .searches == $target)' <<<"$reply"
}

check_card_visit() {
  local before marker trip printing last
  [[ $1 =~ ^(rehearsal|recover_[a-z0-9]{1,24})$ ]] || return 1
  before=$($B exec "runuser -u rehearsal -- psql -XAt -d $1 -c 'SELECT count(*) FROM shop_click'") || return 1
  [[ $before =~ ^(0|[1-9][0-9]{0,17})$ ]] || return 1
  marker=$(</proc/sys/kernel/random/uuid)
  $B exec "runuser -u postgres -- psql -Xq -v ON_ERROR_STOP=1 -d $1" \
    <<<"UPDATE shop SET phone='$marker' WHERE slug='rehearsal-1'" || return 1
  trip=$($B probe docs/api/card-trip.ts http://127.0.0.1:3000 rehearsal-1 "$marker") || return 1
  printf '%s\n' "$trip"
  printing=$(jq -ers 'select(length == 1) | .[0]
    | select(.step == "visit" and .status == 302)
    | .offer.matches[0].scryfallId
    | select(test("\\A[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\\z"))' <<<"$trip") || return 1
  last=$($B exec "runuser -u rehearsal -- psql -XAt -d $1" <<'SQL'
SELECT count(*) OVER (), s.slug, c.page, c.scryfall_id
FROM shop_click c JOIN shop s ON s.id = c.shop_id
ORDER BY c.clicked_at DESC LIMIT 1;
SQL
  ) || return 1
  test "$last" = "$((before + 1))|rehearsal-1|card|$printing"
}

case ${1:-} in
  seed)
    SEED=${2:?Pass a synthetic custom-format dump}
    test -s "$SEED"
    $B put "$SEED" /srv/seed.dump
    $B exec 'bash -se' <<'BOX'
useradd --create-home rehearsal
runuser -u postgres -- createuser rehearsal
# The live services connect as lcb.
runuser -u postgres -- createuser --member-of=rehearsal lcb
runuser -u postgres -- createdb -T template0 -E UTF8 --locale=C.UTF-8 rehearsal
runuser -u postgres -- pg_restore --exit-on-error --no-owner --no-acl -d rehearsal </srv/seed.dump
rm /srv/seed.dump
runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -d rehearsal <<'SQL'
GRANT SELECT ON ALL TABLES IN SCHEMA public TO rehearsal;
GRANT INSERT ON shop_click, import_run TO rehearsal;
GRANT UPDATE(published_at) ON import_run TO rehearsal;
GRANT INSERT, UPDATE, DELETE ON deck_submission TO rehearsal;
GRANT UPDATE(updated_at) ON shop TO rehearsal;
GRANT INSERT, UPDATE ON search_publication, stock_arrival TO rehearsal;
GRANT INSERT, UPDATE, DELETE ON stock_line, dropped_stock_line TO rehearsal;
ANALYZE;
SQL
BOX
    ;;
  source)
    $B exec '/checkout/deploy/check/live-unit.sh lcb-player-api lcb-source' <<'UNIT'
Environment="DATABASE_URL=postgresql:///rehearsal?host=/run/postgresql" LCB_SEARCH_SOCKET= LCB_PHOTON_URL=
UNIT
    health_on postgres
    ;;
  visit)
    check_card_visit "${2:?Pass rehearsal or the database created by recover.sh}"
    ;;
  restart)
    $B exec 'systemctl restart lcb-search-recover_first lcb-site-recover_first'
    health_on daemon
    ;;
  *)
    echo "Usage: $0 seed DUMP | source | visit DATABASE | restart" >&2
    exit 2
    ;;
esac
