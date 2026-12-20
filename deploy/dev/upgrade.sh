#!/usr/bin/env bash
# Run manually from a separate API checkout. Never installed with the timer.
set -euo pipefail
umask 077
root="$HOME/.local/share/localcardboard/dev"
conf="$HOME/.config/systemd/user"
stop() { echo "Upgrade stopped: $*" >&2; exit 1; }

[[ . -ef $(git rev-parse --show-toplevel) && $0 -ef deploy/dev/upgrade.sh ]] ||
  stop 'run deploy/dev/upgrade.sh from the API repository root'
for link in current previous pending; do
  [[ ! . -ef $root/$link && ! apps/api -ef $root/$link ]] ||
    stop 'use a separate checkout from the running and rollback builds'
done
revision=$(git rev-parse HEAD)
edits=$(git status --porcelain --untracked-files=normal)
[[ -z $edits && $(git branch --show-current) == main ]] || stop 'use a clean main checkout'
deploy/dev/sync.sh --check-main "$revision"

# Install the independent recovery path first. Never replace it from a
# scheduled run. The same transaction handles the pre-#1106 installation.
stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT
units=(lcb-dev-upgrade.service lcb-dev-upgrade.path)
for file in guard.sh "${units[@]}"; do
  git show "$revision:deploy/dev/$file" >"$stage/$file"
done
bash -n "$stage/guard.sh"
exec 9>"$root/sync.lock"
flock 9
[[ ! -e $root/updater-pending ]] || stop 'finish pending recovery first'
# As in the old installer, either half of a pause means keep updates off.
active=$(systemctl --user show lcb-dev-sync.timer -p ActiveState --value)
enabled=$(systemctl --user show lcb-dev-sync.timer -p UnitFileState --value)
if [[ $active != active || $enabled != enabled ]]; then
  systemctl --user disable --now lcb-dev-sync.timer
fi
install -m 700 "$stage/guard.sh" "$root/guard.sh.next"
mv -Tf "$root/guard.sh.next" "$root/guard.sh"
systemd-analyze --user verify "$stage"/lcb-dev-upgrade.{service,path}
install -m 600 "$stage"/lcb-dev-upgrade.{service,path} "$conf/"
systemctl --user daemon-reload
systemctl --user enable --now lcb-dev-upgrade.path
"$root/guard.sh" offer "$PWD" "$revision" || [[ $? == 75 ]]
flock -u 9
# Join the path-triggered job, even if it has already finished.
systemctl --user start lcb-dev-upgrade.service
[[ ! -e $root/updater-pending && ! -e $root/updater-failed ]] || stop 'check lcb-dev-upgrade.service'
for file in sync.sh tell.sh check.sh check.mjs; do
  git show "$revision:deploy/dev/$file" | cmp - "$root/bin/$file"
done
for file in lcb-dev-sync.service lcb-dev-sync.timer; do
  git show "$revision:deploy/dev/$file" | cmp - "$conf/$file"
done
if [[ $(systemctl --user show lcb-dev-sync.timer -p ActiveState --value) == active &&
      $(systemctl --user show lcb-dev-sync.timer -p UnitFileState --value) == enabled ]]; then
  systemctl --user start lcb-dev-sync.service
fi
echo 'Upgrade complete. Check the sync journal and timer.'
