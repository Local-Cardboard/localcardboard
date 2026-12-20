#!/usr/bin/env bash
# Installed once, outside the set of files it replaces. The path unit runs
# apply even after a reboot or if the sync service itself cannot be loaded.
set -euo pipefail
umask 077
root="$HOME/.local/share/localcardboard/dev"
conf="$HOME/.config/systemd/user"
cd "$root"
service=lcb-dev-sync.service
timer=lcb-dev-sync.timer
files=(sync.sh tell.sh check.sh check.mjs "$service" "$timer")
pending=updater-pending
stop() { echo "Dev update stopped: updater $*" >&2; exit 1; }

destination() {
  case $1 in
    *.service|*.timer) echo "$conf/$1" ;;
    *) echo "$root/bin/$1" ;;
  esac
}

# Called under sync.lock. Hash exactly the six Git entries, including modes
# and deletions. A different application commit cannot release a bad updater.
offer() {
  local checkout=$1 revision=$2 file key stage=updater-next
  local paths=()
  for file in "${files[@]}"; do paths+=("deploy/dev/$file"); done
  [[ ! -e $pending ]] || exit 75
  rm -rf "$stage"
  mkdir "$stage"
  git -C "$checkout" ls-tree "$revision" -- "${paths[@]}" >"$stage/entries"
  key=$(git hash-object "$stage/entries")
  if [[ -e updater-failed || -L updater-failed ]]; then
    local held
    if [[ ! -f updater-failed || -L updater-failed ]] ||
       ! IFS= read -r held <updater-failed || [[ ! $held =~ ^[a-f0-9]{40}$ ]] ||
       ! printf '%s\n' "$held" | cmp -s - updater-failed; then
      stop 'invalid updater-failed record'
    fi
    [[ $held != "$key" ]] || stop "held at $key until its files change or an operator clears updater-failed"
  fi
  echo "$key" >"$stage/key"
  echo "$revision" >"$stage/revision"
  local mode type blob path expected
  if [[ $(wc -l <"$stage/entries") != "${#files[@]}" ]]; then touch "$stage/invalid"; fi
  while read -r mode type blob path; do
    file=${path##*/}
    expected=100644
    if [[ $file == *.sh ]]; then expected=100755; fi
    if [[ $mode != "$expected" || $type != blob ]]; then
      touch "$stage/invalid"
      break
    fi
    git -C "$checkout" cat-file blob "$blob" >"$stage/$file"
    if ! cmp -s "$stage/$file" "$(destination "$file")"; then touch "$stage/changed"; fi
  done <"$stage/entries"
  if [[ ! -e $stage/invalid && ! -e $stage/changed ]]; then
    rm -rf "$stage"
    rm -f updater-failed
    return
  fi
  systemctl --user is-active --quiet lcb-dev-upgrade.path || stop 'recovery path is inactive'
  mv -T "$stage" "$pending"
  echo "Queued updater $key from $revision."
  exit 75
}

# Each rename stays on the destination filesystem. Keep the snapshot intact
# until the entire restore (including the manager reload) has succeeded.
replace() {
  local source=$1 file=$2 target mode=700
  target=$(destination "$file")
  # In a Bash 5.2 EXIT trap a bare return can inherit the failed startup's
  # status and abort restoration before we reach the remaining files.
  if cmp -s "$source/$file" "$target"; then return 0; fi
  if [[ $target == "$conf/"* ]]; then mode=600; fi
  install -m "$mode" "$source/$file" "$target.next"
  mv -Tf "$target.next" "$target"
}

restore() {
  local file status=0
  echo 'Restoring the previous updater.' >&2
  for file in "${files[@]}"; do replace "$pending/old" "$file"; done
  if [[ -e $pending/reload ]]; then systemctl --user daemon-reload; fi
  # Reloading a unit leaves an active probe running. The timer needs it stopped.
  if [[ -e $pending/probe ]]; then
    sync_service 60 stop || status=$?
  fi
  if [[ -e $pending/restart ]]; then
    # A pause during an interrupted install takes precedence over recovery.
    local enabled
    enabled=$(systemctl --user show "$timer" -p UnitFileState --value)
    if [[ $enabled == enabled ]]; then systemctl --user restart "$timer"; fi
  fi
  # Keep the backup and pending marker for another recovery attempt.
  (( status == 0 )) || stop 'could not stop the startup probe'
}

finish() {
  local status=$?
  trap - EXIT TERM INT
  if [[ ${1:-} == interrupted ]]; then
    echo 'Dev update deferred: updater installation interrupted' >&2
    status=75
  elif [[ -e $pending/attempt ]]; then
    # Record a confirmed failure before rollback, which can itself be interrupted.
    mv -Tf "$pending/key" updater-failed
    status=1
  fi
  if [[ -d $pending/old ]]; then restore; fi
  rm -rf updater-next
  mv -T "$pending" updater-next
  exit "$status"
}

# The sync lock is released before systemd runs ExecStopPost. Wait for that
# job to finish before replacing its files or checking its startup receipts.
sync_service() {
  # A oneshot start or stop can block for the entire duration of the job.
  local deadline=$((SECONDS + $1)) remaining state
  if [[ $# == 2 ]]; then
    timeout -k 5 "$1" systemctl --user "$2" "$service" || return $?
  fi
  while true; do
    remaining=$((deadline - SECONDS))
    (( remaining > 0 )) || return 124
    state=$(timeout -k 5 "$remaining" systemctl --user show "$service" -p ActiveState --value) || return $?
    case $state in
      inactive|failed) return 0 ;;
      activating|deactivating) sleep 1 ;;
      *) echo "unexpected sync state $state" >&2; return 1 ;;
    esac
  done
}

# ExecStopPost also runs if the guard was killed or restoration itself failed.
if [[ $1 == report ]]; then
  if [[ ${SERVICE_RESULT:-} == success || ( ${SERVICE_RESULT:-} == exit-code && ${EXIT_STATUS:-} == 75 ) ]]; then
    exit 0
  fi
  echo 'Dev update stopped: updater installation failed. Check lcb-dev-upgrade.service.' >&2
  reporter=bin/tell.sh
  if [[ -d $pending/old ]]; then reporter=$pending/old/tell.sh; fi
  UPDATER_FAILURE=1 exec "$reporter"
fi
if [[ $1 == offer ]]; then offer "$2" "$3"; exit 0; fi
[[ $1 == apply ]] || exit 2
exec 9>sync.lock
flock 9
[[ -d $pending ]] || exit 0
trap finish EXIT
trap 'finish interrupted' TERM INT
[[ ! -e $pending/attempt ]] || finish interrupted
sync_service 120 || stop 'previous sync did not finish'
revision=$(cat "$pending/revision")
touch "$pending/attempt"
[[ ! -e $pending/invalid ]] || stop 'missing file or invalid Git mode'
# Recheck the bytes after the handoff, including a reboot between jobs.
[[ $(git hash-object "$pending/entries") == "$(cat "$pending/key")" ]] || stop 'damaged file list'
while read -r _ _ blob path; do
  [[ $(git hash-object "$pending/${path##*/}") == "$blob" ]] || stop "damaged $path"
done <"$pending/entries"
for file in sync.sh tell.sh check.sh; do
  [[ -s $pending/$file ]] || stop "empty $file"
  bash -n "$pending/$file"
done
[[ -s $pending/check.mjs ]] || stop 'empty check.mjs'
node --check "$pending/check.mjs"
systemd-analyze --user verify "$pending/$service" "$pending/$timer"

mkdir "$pending/backup"
for file in "${files[@]}"; do
  cp -p "$(destination "$file")" "$pending/backup/$file"
done
if ! cmp -s "$pending/$service" "$conf/$service" || ! cmp -s "$pending/$timer" "$conf/$timer"; then
  touch "$pending/reload"
fi
if ! cmp -s "$pending/$timer" "$conf/$timer"; then
  state=$(systemctl --user show "$timer" -p ActiveState --value)
  if [[ $state == active ]]; then touch "$pending/restart"; fi
fi
# Only the installed updater decides whether the push still qualifies.
check_main() {
  bin/sync.sh --check-main "$revision" || {
    status=$?
    rm "$pending/attempt"
    exit "$status"
  }
}
check_main
if ! cmp -s bin/sync.sh "$pending/sync.sh"; then
  # The replacement must be able to validate its own successor.
  chmod 700 "$pending/sync.sh"
  timeout -k 5 60 "$pending/sync.sh" --check-main "$revision" || {
    check_main # A late CI wait or moving main must not put the files on hold.
    stop 'replacement failed --check-main'
  }
fi
mv -T "$pending/backup" "$pending/old"
for file in "${files[@]}"; do replace "$pending" "$file"; done
if [[ -e $pending/reload ]]; then
  systemctl --user daemon-reload
  [[ $(systemctl --user show "$timer" -p Triggers --value) == "$service" ]] ||
    stop 'timer no longer triggers the sync service'
fi

# The ordinary systemd entry points must both acknowledge startup. Neither
# the deploy nor alert state changes during this probe, even on a paused host.
touch "$pending/probe"
sync_service 60 start || stop 'startup probe failed or timed out'
[[ -f $pending/ready && -f $pending/post ]] || stop 'startup was not acknowledged'
if [[ -e $pending/restart ]]; then
  systemctl --user restart "$timer"
  systemctl --user is-active --quiet "$timer"
fi
rm -f updater-failed
rm -rf updater-previous
mv -T "$pending" updater-previous
trap - EXIT
echo "Installed updater from $revision."
