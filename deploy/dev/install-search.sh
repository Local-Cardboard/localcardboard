#!/usr/bin/env bash
set -euo pipefail
umask 077
conf="$HOME/.config/systemd/user"
root="$HOME/.local/share/localcardboard"
env="$conf/lcb-player-api.env"
[[ -f $env && -r $env ]] || { echo "Missing $env" >&2; exit 1; }
if grep -qE '^\s*LCB_SEARCH_' "$env"; then
  echo 'Remove LCB_SEARCH_ settings from lcb-player-api.env. They would override search.conf.' >&2
  exit 1
else
  [[ $? == 1 ]] || exit 1
fi
exec 9>>"$root/dev/sync.lock"
flock -w 300 9
install -d -m 700 "$root/search"
install -m 600 deploy/dev/lcb-searchd.service "$conf/"
for name in lcb-player-api lcb-dev-assets; do
  install -d -m 700 "$conf/$name.service.d"
  install -m 600 deploy/dev/search.conf "$conf/$name.service.d/"
done
systemctl --user daemon-reload
systemctl --user enable lcb-searchd.service
systemctl --user restart lcb-player-api.service lcb-dev-assets.service
flock -u 9
systemctl --user start lcb-dev-sync.service
curl -qfsS --noproxy '*' --max-time 8 --retry 6 --retry-connrefused --retry-delay 1 \
  http://127.0.0.1:3000/api/health | jq -es 'select(length == 1) | .[0] | select(.ok == true and .searches == "daemon")'
curl -qfsS --noproxy '*' --max-time 8 --retry 6 --retry-connrefused --retry-delay 1 \
  http://127.0.0.1:3011/health | jq -se 'length == 1 and .[0].ok == true' >/dev/null
