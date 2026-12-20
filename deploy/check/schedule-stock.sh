#!/usr/bin/env bash
set -euo pipefail
[[ -f /run/.containerenv && -f /checkout/deploy/check/schedule-stock.sh ]] || exit 1
if [[ $# != 1 || ! $1 =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]]; then
  echo 'Usage: schedule-stock.sh <first due date YYYY-MM-DD>' >&2
  exit 1
fi
slug=rehearsal-tulsa
test -r /srv/stock/target
[[ $(date -d "$1" +%F) = "$1" ]]
options=(--uid=rehearsal --working-directory=/checkout/apps/api --timer-property=AccuracySec=1s
  -p Type=oneshot -p EnvironmentFile=/srv/stock/target -p UnsetEnvironment=LCB_SEARCH_FULL_BUILD)
systemd-run "${options[@]}" --unit="lcb-check-$slug" --on-calendar='*-*-* *:01/5:00 America/Chicago' \
  -p StateDirectory=lcb-stock /usr/local/bin/node --import tsx /checkout/deploy/check/check-stock.ts "$slug" "$1"
# A parser error can quote the input file.
systemd-run "${options[@]}" --unit="lcb-import-$slug" --on-calendar='*-*-* 06:00:00 America/Chicago' \
  -p StandardOutput=null -p StandardError=null \
  /usr/local/bin/node --import tsx src/imports/stock.ts "$slug" "/srv/stock/$slug.json"
