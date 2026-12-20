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

finish() {
  if (( $? != 0 )) && [[ $pause_started == yes ]]; then
    echo 'Upgrade interrupted. Check the timer and the service journal.' >&2
    echo '  systemctl --user list-timers --all lcb-dev-sync.timer' >&2
    echo '  journalctl --user -u lcb-dev-sync.service -n 30' >&2
    echo 'While paused, there is no automatic retry for a failed update or alert dispatch.' >&2
    echo 'Fix the failure and finish the upgrade. A rerun while paused leaves updates off.' >&2
    echo 'Only when ready to accept main, run systemctl --user enable --now lcb-dev-sync.timer' >&2
  fi
  rm -rf -- "$stage"
}

# Take the files from the checked commit, even if someone pulls while we wait.
pause_started=no
stage=$(mktemp -d)
trap finish EXIT
scripts=(sync.sh tell.sh check.sh check.mjs)
units=(lcb-dev-sync.service lcb-dev-sync.timer)
for file in "${scripts[@]}" "${units[@]}"; do
  git show "$revision:deploy/dev/$file" >"$stage/$file"
done

timer_state=$(systemctl --user show lcb-dev-sync.timer -p ActiveState --value)
unit_state=$(systemctl --user show lcb-dev-sync.timer -p UnitFileState --value)
pause_started=yes
systemctl --user disable --now lcb-dev-sync.timer
while true; do
  state=$(systemctl --user show lcb-dev-sync.service -p ActiveState --value)
  case "$state" in
    inactive|failed) break ;;
    active|activating|deactivating) sleep 2 ;;
    *) stop "unexpected sync state $state" ;;
  esac
done
(
  cd "$stage"
  install -m 700 "${scripts[@]}" "$root/bin/"
  install -m 600 "${units[@]}" "$conf/"
)
systemd-analyze --user verify "$conf"/lcb-dev-sync.{service,timer}
systemctl --user daemon-reload
if [[ $timer_state != active || $unit_state != enabled ]]; then
  echo 'Upgrade complete. The timer is stopped and disabled.'
  exit 0
fi
systemctl --user start lcb-dev-sync.service
systemctl --user enable --now lcb-dev-sync.timer
pause_started=no
echo 'Upgrade complete. The service succeeded and the timer is running.'
journalctl --user -u lcb-dev-sync.service -n 30
systemctl --user list-timers lcb-dev-sync.timer
