#!/usr/bin/env bash
set -euo pipefail
[[ -f /run/.containerenv && -f /checkout/deploy/check/schedule-stock.sh ]] || exit 1
if [[ $# != 1 || ! $1 =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]]; then
  echo 'Usage: schedule-stock.sh <first due date YYYY-MM-DD>' >&2
  exit 1
fi
slug=rehearsal-shop
test -r /srv/stock/target
[[ $(date -d "$1" +%F) = "$1" ]]
# A parser error can quote the input file.
systemd-run --uid=rehearsal --working-directory=/checkout/apps/api --timer-property=AccuracySec=1s \
  -p Type=oneshot -p EnvironmentFile=/srv/stock/target -p UnsetEnvironment=LCB_SEARCH_FULL_BUILD \
  --unit="lcb-import-$slug" --on-calendar='*-*-* 06:00:00 America/Chicago' \
  -p StandardOutput=null -p StandardError=null \
  /usr/local/bin/node --import tsx src/imports/stock.ts "$slug" "/srv/stock/$slug.json"

# The check and the sender are copies of the live units, with their live timers.
live=/checkout/deploy/live
/checkout/deploy/check/live-unit.sh lcb-stock-check@ "lcb-stock-check@$slug" <<UNIT
EnvironmentFile=/srv/stock/target
Environment=FIRST_DAY=$1
StateDirectory=lcb-stock
ExecStart=
ExecStart=/usr/local/bin/node --import tsx src/tools/check-stock.ts %i \${FIRST_DAY}
UNIT
/checkout/deploy/check/live-unit.sh lcb-stock-alerts lcb-stock-alerts <<'UNIT'
EnvironmentFile=-/srv/stock/alerts
StateDirectory=lcb-stock
ExecStart=
ExecStart=/usr/local/bin/node --import tsx src/tools/send-stock-alerts.ts
UNIT
install -m 644 "$live/lcb-stock-check@.timer" "/run/systemd/system/lcb-stock-check@$slug.timer"
install -m 644 "$live/lcb-stock-alerts.timer" /run/systemd/system/
systemctl daemon-reload
systemctl start "lcb-stock-check@$slug.timer" lcb-stock-alerts.timer
