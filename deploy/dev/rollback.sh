#!/usr/bin/env bash
set -euo pipefail
cd "$HOME/.local/share/localcardboard/dev"
root=$PWD
exec 9>>sync.lock
flock -n 9 || { echo 'An update is running' >&2; exit 1; }
[[ $(systemctl --user show lcb-dev-sync.timer -p ActiveState --value) == inactive ]] ||
  { echo 'Pause lcb-dev-sync.timer before a manual rollback' >&2; exit 1; }
test ! -L pending && test ! -L staged || exit 1
[[ ! -e pending && ! -e staged && ! -e updater-pending && ! current -ef previous ]] || exit 1

for link in current previous; do
  [[ -L $link ]] || exit 1
  dir=$(realpath -e "$link")
  checkout=$(git -C "$dir" rev-parse --show-toplevel)
  [[ $dir == "$checkout/apps/api" ]] || exit 1
  read -r build revision _ <"$dir/.next/lcb-dev-build"
  head=$(git -C "$dir" rev-parse HEAD)
  edits=$(git -C "$dir" status --porcelain --untracked-files=no)
  [[ -z $edits && -n $build && $build == "$(cat "$dir/.next/BUILD_ID")" && $head == "$revision" ]] ||
    { echo "Check the $link build and checkout" >&2; exit 1; }
done
for unit in lcb-player-api.service lcb-dev-assets.service; do
  pid=$(systemctl --user show "$unit" -p MainPID --value)
  [[ $pid =~ ^[1-9][0-9]*$ && $(readlink -e "/proc/$pid/cwd") == "$(realpath -e current)" ]] ||
    { echo "Check the running build of $unit" >&2; exit 1; }
done
rm -f -- contract-checked migration-checked
mv -T --exchange current previous
systemctl --user restart lcb-player-api.service lcb-dev-assets.service
(cd current && "$root/bin/check.sh" http://127.0.0.1:3000)
curl -qfsS --max-time 8 --noproxy '*' --retry 5 --retry-connrefused --retry-delay 1 \
  http://127.0.0.1:3011/health | jq -se 'length == 1 and .[0].ok == true'
