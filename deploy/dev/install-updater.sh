#!/usr/bin/env bash
set -euo pipefail
umask 077
: "${LCB_DEV_ORIGIN:?Set the HTTPS dev origin first}"
[[ $LCB_DEV_ORIGIN =~ ^https://[a-zA-Z0-9.-]+:3010$ ]] || { echo 'Expected https://host:3010' >&2; exit 1; }
running="$HOME/localcardboard/apps/api"
[[ -d apps/api && -d $running && ! apps/api -ef $running ]] ||
  { echo 'Use a separate checkout with the original API still at ~/localcardboard/apps/api' >&2; exit 1; }
changes=$(git status --porcelain)
[[ -z $changes ]] || { echo 'Use a clean checkout' >&2; exit 1; }
deploy/dev/sync.sh --check-main "$(git rev-parse HEAD)"
root="$HOME/.local/share/localcardboard/dev"
conf="$HOME/.config/systemd/user"
install -d -m 700 "$root/bin"
# A retry after pending CI can reuse both links. Leave an active release alone.
link_once() {
  if [[ -L $2 ]]; then
    [[ $(readlink "$2") == "$1" ]] || { echo "Check existing $2" >&2; exit 1; }
  else
    ln -sT "$1" "$2"
  fi
}
link_once "$(dirname "$(realpath "$(command -v node)")")" "$root/node-bin"
link_once "$running" "$root/current"
install -m 700 deploy/dev/{sync.sh,tell.sh,check.sh,check.mjs} "$root/bin/"
install -m 700 deploy/dev/guard.sh "$root/"
install -m 600 deploy/dev/lcb-dev-sync.{service,timer} "$conf/"
install -m 600 deploy/dev/lcb-dev-upgrade.{service,path} "$conf/"
printf 'LCB_DEV_ORIGIN=%s\n' "$LCB_DEV_ORIGIN" >"$conf/lcb-dev-sync.env"
systemd-analyze --user verify "$conf"/lcb-dev-sync.{service,timer}
systemd-analyze --user verify "$conf"/lcb-dev-upgrade.{service,path}
"$root/bin/sync.sh" --check
for name in lcb-player-api lcb-dev-assets; do
  install -d -m 700 "$conf/$name.service.d"
  install -m 600 deploy/dev/checkout.conf "$conf/$name.service.d/"
done
systemctl --user daemon-reload
systemctl --user enable --now lcb-dev-upgrade.path
systemctl --user start lcb-dev-sync.service
systemctl --user enable --now lcb-dev-sync.timer
