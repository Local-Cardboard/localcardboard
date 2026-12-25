#!/usr/bin/env bash
# Run the documented command in a disposable checkout and user home.
# Name a part (updates, sources or startups) to run it alone, as the API tests do.
set -euo pipefail
part=${1:-all}
[[ $part =~ ^(all|updates|sources|startups)$ ]] || { echo "Unknown part $part"; exit 2; }
runs() { [[ $part == all || $part == "$1" ]]; }
here=$(cd "$(dirname "$0")" && pwd -P)
sandbox=$(mktemp -d)
trap 'rm -rf -- "$sandbox"' EXIT
export HOME="$sandbox" PATH="$sandbox/bin:$PATH" XDG_RUNTIME_DIR="$sandbox/run"
export GIT_ALLOW_PROTOCOL=file GIT_CONFIG_GLOBAL="$sandbox/.gitconfig" GIT_CONFIG_NOSYSTEM=1
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE DBUS_SESSION_BUS_ADDRESS
cd "$HOME"
export root="$HOME/.local/share/localcardboard/dev"
conf="$HOME/.config/systemd/user"
mkdir -p bin run api/deploy/dev "$root/bin" "$root/current" "$conf"
echo keep >"$root/failed"
echo keep >"$conf/lcb-dev-sync.env"
git config --global user.email dev@example.invalid
git config --global user.name Test
git config --global maintenance.auto false
git config --global "url.file://$HOME/api.insteadOf" https://github.com/Local-Cardboard/localcardboard.git
git init -qb main api
cp "$here"/{upgrade.sh,guard.sh,sync.sh,tell.sh,check.sh,check.mjs,lcb-dev-*} api/deploy/dev/
git -C api add .
git -C api commit -qm base
git clone -q api source

cat >bin/gh <<'SH'
#!/bin/sh
if [ "$1" = workflow ]; then printf '%s\n' "$*" >>"$HOME/alerts"; exit 0; fi
if [ -f "$HOME/api/.git/refs/heads/main" ]; then
  IFS= read -r sha <"$HOME/api/.git/refs/heads/main"
else
  sha=$(git -C "$HOME/api" rev-parse HEAD)
fi
[ "$1" = api ] && [ "$2" = "repos/Local-Cardboard/localcardboard/actions/workflows/ci.yml/runs?branch=main&event=push&head_sha=$sha&per_page=1" ] || exit 1
if [ -f "$HOME/move" ]; then git -C "$HOME/api" commit -q --allow-empty -m moved; fi
if [ -f "$HOME/move-next" ]; then mv "$HOME/move-next" "$HOME/move"; fi
printf '{"workflow_runs":[{"head_sha":"%s","head_branch":"main","event":"push","status":"%s","conclusion":"success"}]}' "$sha" "${RUN_STATUS:-completed}"
SH
cat >bin/systemctl <<'SH'
#!/bin/sh
set -eu
case "$*" in
  '--user disable --now lcb-dev-sync.timer')
    echo inactive >"$HOME/active"
    echo disabled >"$HOME/enabled" ;;
  '--user show lcb-dev-sync.timer -p Triggers --value')
    if [ -f "$HOME/wrong-target" ]; then echo other.service; else echo lcb-dev-sync.service; fi ;;
  '--user show lcb-dev-sync.timer -p ActiveState --value') IFS= read -r v <"$HOME/active"; printf '%s\n' "$v" ;;
  '--user show lcb-dev-sync.timer -p UnitFileState --value') IFS= read -r v <"$HOME/enabled"; printf '%s\n' "$v" ;;
  '--user show lcb-dev-sync.service -p ActiveState --value')
    if [ -e "$HOME/busy" ]; then exec sleep 5; fi
    if [ -e "$HOME/sync-active" ]; then echo active; else echo inactive; fi ;;
  '--user stop lcb-dev-sync.service')
    if [ -e "$HOME/hang-stop" ]; then exec sleep 5; fi
    rm -f "$HOME/sync-active" ;;
  '--user enable --now lcb-dev-upgrade.path') : >"$HOME/watching" ;;
  '--user is-active --quiet lcb-dev-upgrade.path') test -e "$HOME/watching" ;;
  '--user is-active --quiet lcb-dev-sync.timer') IFS= read -r v <"$HOME/active"; [ "$v" = active ] ;;
  '--user daemon-reload')
    echo reload >>"$HOME/events"
    if [ -f "$HOME/edit" ]; then echo changed >>"$HOME/source/deploy/dev/check.sh"; fi
    if [ -f "$HOME/fail-reload" ]; then rm "$HOME/fail-reload"; exit 1; fi ;;
  '--user start lcb-dev-upgrade.service') exec "$root/guard.sh" apply ;;
  '--user start lcb-dev-sync.service')
    # A timer elapse has no effect while the last invocation is still active.
    [ ! -e "$HOME/sync-active" ] || exit 0
    if [ ! -e "$root/updater-pending/probe" ]; then
      echo deploy >>"$HOME/events"
      if [ -f "$HOME/fail-deploy" ]; then echo 'deployment failed'; exit 1; fi
      exit 0
    fi
    echo probe >>"$HOME/events"
    if [ -f "$HOME/kill" ]; then kill -KILL "$GUARD_PID"; exit 1; fi
    if [ -f "$HOME/term" ]; then kill -TERM "$GUARD_PID"; exit 1; fi
    if [ -f "$HOME/hang-start" ] || [ -f "$HOME/hang-stop" ]; then exec sleep 5; fi
    if [ -f "$HOME/fail-start" ]; then : >"$HOME/fail-reload"; exit 1; fi
    "$root/bin/sync.sh"
    if grep -qx RemainAfterExit=yes "$HOME/.config/systemd/user/lcb-dev-sync.service"; then
      : >"$HOME/sync-active"
      exit 0
    fi
    SERVICE_RESULT=success "$root/bin/tell.sh" ;;
  '--user restart lcb-dev-sync.timer')
    echo restart >>"$HOME/events"
    if [ -f "$HOME/fail-timer" ]; then rm "$HOME/fail-timer"; echo inactive >"$HOME/active"; exit 1; fi
    echo active >"$HOME/active" ;;
  *) exit 1 ;;
esac
SH
cat >bin/timeout <<'SH'
#!/bin/sh
# Exercise real timeouts on the blocked calls without a minute's wait.
if [ "${4:-}" = systemctl ] && { [ -e "$HOME/busy" ] || [ -e "$HOME/hang-start" ] || [ -e "$HOME/hang-stop" ]; }; then
  shift 3
  exec /usr/bin/timeout -k 1 0.08 "$@"
fi
exec /usr/bin/timeout "$@"
SH
cat >bin/systemd-analyze <<'SH'
#!/bin/sh
echo verify >>"$HOME/events"
[ -f "$3" ] && [ -f "$4" ] && [ ! -f "$HOME/fail-verify" ]
SH
ln -s /usr/bin/true bin/journalctl
chmod +x bin/{systemctl,systemd-analyze,gh,timeout}

cd source
timer() {
  echo "$1" >"$HOME/active"
  echo "$2" >"$HOME/enabled"
  : >"$HOME/events"
}
failed_upgrade() {
  if deploy/dev/upgrade.sh >"$HOME/log" 2>&1; then echo 'Expected upgrade to fail'; exit 1; fi
  grep -Fq "$1" "$HOME/log" || { cat "$HOME/log"; exit 1; }
}

if runs updates; then
# No change to the timer or installed files until the checkout and CI qualify.
timer active enabled
if (cd deploy/dev && ./upgrade.sh) >"$HOME/log" 2>&1; then exit 1; fi
grep -q 'repository root' "$HOME/log"
echo edit >>deploy/dev/tell.sh
failed_upgrade 'clean main'
git restore deploy/dev/tell.sh
git switch -qc other
failed_upgrade 'clean main'
git switch -q main
ln -sT "$PWD" "$root/previous"
failed_upgrade 'separate checkout'
rm "$root/previous"
rmdir "$root/current"
mkdir -p apps/api
for link in current previous pending; do
  ln -sT "$PWD/apps/api" "$root/$link"
  failed_upgrade 'separate checkout'
  rm "$root/$link"
done
mkdir "$root/current"
RUN_STATUS=in_progress failed_upgrade 'no successful main CI'
touch "$HOME/move"
failed_upgrade 'main moved'
rm "$HOME/move"
failed_upgrade 'source differs'
[[ ! -s $HOME/events && ! -e $root/bin/sync.sh ]]
git pull -q --ff-only
fi

# Bootstrap directly from the scripts before #1106. In a shallow checkout
# use a stand-in for the old sync's --check-main interface.
legacy=51e94075b71f4e354f8131f2bc5f48c79a0ff1d0
scripts=(sync.sh tell.sh check.sh check.mjs)
units=(lcb-dev-sync.service lcb-dev-sync.timer)
cp deploy/dev/lcb-dev-sync.* "$conf/"
if git -C "$here" cat-file -e "$legacy^{commit}" 2>/dev/null; then
  for file in "${scripts[@]}"; do git -C "$here" show "$legacy:deploy/dev/$file" >"$root/bin/$file"; done
else
  cp deploy/dev/{check.sh,check.mjs,tell.sh} "$root/bin/"
  cat >"$root/bin/sync.sh" <<'SH'
#!/bin/bash
[[ $1 == --check-main ]]
SH
fi
chmod 700 "$root/bin/"*
if runs updates; then
cp "$root/bin/sync.sh" "$HOME/legacy"
touch "$HOME/edit"
timer inactive disabled
deploy/dev/upgrade.sh
cmp "$HOME/legacy" "$root/updater-previous/old/sync.sh"
git show HEAD:deploy/dev/check.sh | cmp - "$root/bin/check.sh"
git restore deploy/dev/check.sh
rm "$HOME/edit"
[[ $(xargs <"$HOME/events") == 'verify reload verify probe' ]]
[[ $(cat "$root/failed") == keep && $(cat "$conf/lcb-dev-sync.env") == keep ]]
for active in active inactive; do
  for enabled in enabled disabled; do
    timer "$active" "$enabled"
    deploy/dev/upgrade.sh
    expected='verify reload'
    if [[ $active/$enabled == active/enabled ]]; then
      expected+=' deploy'
      [[ $(cat "$HOME/active") == active && $(cat "$HOME/enabled") == enabled ]]
    else
      [[ $(cat "$HOME/active") == inactive && $(cat "$HOME/enabled") == disabled ]]
    fi
    [[ $(xargs <"$HOME/events") == "$expected" ]]
  done
done

# A normal application error after successful startup keeps the replacement.
timer active enabled
echo '# upgraded' >>"$HOME/api/deploy/dev/check.sh"
git -C "$HOME/api" commit -qam upgrade
git pull -q --ff-only
touch "$HOME/fail-deploy"
failed_upgrade 'deployment failed'
rm "$HOME/fail-deploy"
cmp deploy/dev/check.sh "$root/bin/check.sh"
[[ ! -e $root/updater-failed && $(cat "$HOME/active") == active ]]
else
  timer active enabled
  deploy/dev/upgrade.sh
fi

cd "$HOME/api"
save() { git add . && git commit -qm change; }
offer() { "$root/guard.sh" offer "$PWD" "$(git rev-parse HEAD)"; }
queue() {
  if offer; then exit 1; else [[ $? == 75 && -d $root/updater-pending ]]; fi
}
apply() {
  local status=0
  (export GUARD_PID=$BASHPID; exec "$root/guard.sh" apply) || status=$?
  if (( status != 0 )); then
    SERVICE_RESULT=exit-code EXIT_STATUS=$status "$root/guard.sh" report
  fi
  return "$status"
}
snapshot() {
  for file in "${scripts[@]}"; do sha256sum "$root/bin/$file"; done
  for file in "${units[@]}"; do sha256sum "$conf/$file"; done
}
reject() {
  if apply >"$HOME/log" 2>&1; then cat "$HOME/log"; exit 1; fi
  [[ -f $root/updater-failed && ! -e $root/updater-pending ]]
  snapshot | cmp - "$HOME/good"
  grep -q 'updater installation failed' "$HOME/alerts"
  SERVICE_RESULT=success "$root/bin/tell.sh"
  rm "$HOME/alerts"
}
if runs updates; then
timer active enabled
offer
[[ ! -s $HOME/events ]]
inode=$(stat -c %i "$root/bin/sync.sh")
echo '# update' >>deploy/dev/check.sh
save
queue
if RUN_STATUS=in_progress apply; then exit 1; else [[ $? == 75 ]]; fi
[[ ! -e $root/updater-failed && ! -e $HOME/alerts ]]
queue
touch "$HOME/move"
if apply; then exit 1; else [[ $? == 75 ]]; fi
rm "$HOME/move"
[[ ! -e $root/updater-failed && ! -e $HOME/alerts ]]
timer active enabled
queue
apply
cmp deploy/dev/check.sh "$root/bin/check.sh"
[[ $(stat -c %i "$root/bin/sync.sh") == "$inode" && $(xargs <"$HOME/events") == 'verify probe' ]]
offer
[[ ! -e $root/updater-pending ]]
snapshot >"$HOME/good"

# A damaged or redirected hold must never clear itself or admit a replacement.
held=$(git rev-parse HEAD)
for contents in '' "$held" $'bad\n' "$held"$'\nextra\n'; do
  printf '%s' "$contents" >"$root/updater-failed"
  if offer; then exit 1; fi
  printf '%s' "$contents" | cmp - "$root/updater-failed"
done
rm "$root/updater-failed"
ln -s missing "$root/updater-failed"
if offer; then exit 1; fi
[[ -L $root/updater-failed && ! -e $root/updater-pending ]]
rm "$root/updater-failed"
env -u SERVICE_RESULT "$root/guard.sh" report
grep -q 'updater installation failed' "$HOME/alerts"
SERVICE_RESULT=success "$root/bin/tell.sh"
rm "$HOME/alerts"

# Main moves during the replacement's check, after the installed one passed.
echo '# new sync' >>deploy/dev/sync.sh
save
queue
touch "$HOME/busy"
if apply; then exit 1; fi
[[ ! -e $root/updater-failed && ! -e $root/updater-pending ]]
snapshot | cmp - "$HOME/good"
rm "$HOME/busy" "$HOME/alerts"
SERVICE_RESULT=success "$root/bin/tell.sh"
queue
touch "$HOME/move-next"
if apply; then exit 1; else [[ $? == 75 ]]; fi
rm "$HOME/move"
[[ ! -e $root/updater-failed && ! -e $HOME/alerts ]]
snapshot | cmp - "$HOME/good"
else
  snapshot >"$HOME/good"
fi

# Invalid source, missing files, startup failure (even a false success),
# partial install and failed reload all keep the complete previous version.
faults=()
if runs sources; then faults+=(broken-check stay-active syntax missing javascript corrupt fail-verify early-exit no-post); fi
if runs startups; then faults+=(wrong-target no-start fail-install fail-reload fail-start hang-start hang-stop fail-timer); fi
for fault in "${faults[@]}"; do
  cp "$root/bin/"* deploy/dev/
  chmod 644 deploy/dev/check.mjs
  cp "$conf"/lcb-dev-sync.{service,timer} deploy/dev/
  echo "# $fault" >>deploy/dev/sync.sh
  echo "# $fault" >>deploy/dev/tell.sh
  echo "# $fault" >>deploy/dev/lcb-dev-sync.service
  echo "# $fault" >>deploy/dev/lcb-dev-sync.timer
  case $fault in
    broken-check) sed -i "2i if [[ \${1:-} == --check-main ]]; then exit 1; fi" deploy/dev/sync.sh ;;
    stay-active) echo RemainAfterExit=yes >>deploy/dev/lcb-dev-sync.service ;;
    syntax) echo 'if' >>deploy/dev/check.sh ;;
    missing) rm deploy/dev/check.mjs ;;
    javascript) echo 'const =' >>deploy/dev/check.mjs ;;
    early-exit) sed -i '2i exit 0' deploy/dev/sync.sh ;;
    no-post) sed -i '2i exit 0' deploy/dev/tell.sh ;;
    no-start) sed -i '1c #!/missing/interpreter' deploy/dev/sync.sh ;;
    fail-install)
      cat >"$HOME/bin/install" <<'SH'
#!/bin/sh
if [ -e "$HOME/fail-install" ] && [ "${3:-}" = updater-pending/tell.sh ]; then exit 1; fi
exec /usr/bin/install "$@"
SH
      chmod +x "$HOME/bin/install"
      touch "$HOME/$fault" ;;
    *) touch "$HOME/$fault" ;;
  esac
  save
  queue
  if [[ $fault == corrupt ]]; then echo '# changed' >>"$root/updater-pending/check.sh"; fi
  if [[ $fault == fail-start || $fault == hang-stop ]]; then
    # Recovery itself fails. Keep the startup rejection and the backup for a retry.
    : >"$HOME/events"
    if apply; then exit 1; fi
    [[ -d $root/updater-pending/old && -f $root/updater-failed ]]
    grep -q 'updater installation failed' "$HOME/alerts"
    if [[ $fault == hang-stop ]]; then
      grep -qx restart "$HOME/events"
      rm "$HOME/hang-stop"
    fi
  fi
  reject
  [[ $(cat "$HOME/active") == active ]]
  if [[ $fault == broken-check ]]; then
    grep -q 'replacement failed --check-main' "$HOME/log"
    "$root/bin/sync.sh" --check-main "$(git rev-parse HEAD)"
  elif [[ $fault == hang-start ]]; then
    grep -q 'startup probe.*timed out' "$HOME/log"
    [[ $(tail -1 "$HOME/events") == restart ]]
  elif [[ $fault == stay-active ]]; then
    grep -q 'unexpected sync state active' "$HOME/log"
    : >"$HOME/events"
    systemctl --user start lcb-dev-sync.service
    grep -qx deploy "$HOME/events" || { echo 'Timer could not start the restored updater'; exit 1; }
    timer inactive disabled
    echo '# paused' >>deploy/dev/lcb-dev-sync.timer
    save
    queue
    reject
    [[ ! -e $HOME/sync-active && $(cat "$HOME/active") == inactive && $(cat "$HOME/enabled") == disabled ]]
    timer active enabled
  fi
  rm -f "$HOME/$fault" "$HOME/bin/install"
  echo "$fault" >>README.md
  save
  if offer; then exit 1; fi
  [[ ! -e $root/updater-pending ]]
done
if [[ $part == all ]]; then
  rm "$root/updater-failed"
elif [[ $part == updates ]]; then
  # The faults leave a changed timer to install. Without them, change it here.
  echo '# retry' >>deploy/dev/lcb-dev-sync.timer
  save
fi
if runs updates; then
# An interruption alone must allow a retry of the very same files.
queue
touch "$HOME/term"
if apply; then exit 1; else [[ $? == 75 ]]; fi
rm "$HOME/term"
snapshot | cmp - "$HOME/good"
[[ ! -e $root/updater-failed && ! -e $HOME/alerts ]]
queue
touch "$HOME/kill"
if apply; then exit 1; fi
[[ -d $root/updater-pending/old ]]
# Simulate a fresh path activation with an unusable installed entry point.
rm "$root/bin/sync.sh" "$HOME/kill"
if apply; then exit 1; else [[ $? == 75 ]]; fi
snapshot | cmp - "$HOME/good"
[[ ! -e $root/updater-failed && ! -e $root/updater-pending ]]
queue
apply
[[ $(tail -1 "$HOME/events") == restart ]]
timer inactive disabled
echo '# paused' >>deploy/dev/lcb-dev-sync.timer
save
queue
apply
[[ $(xargs <"$HOME/events") == 'verify reload probe' ]]
[[ ! -e $root/updater-failed && $(cat "$HOME/active") == inactive ]]
fi
if [[ $part != all ]]; then
  echo "Passed the $part checks."
  exit 0
fi
echo 'Passed manual and automatic upgrades, holds, rollback, interruption and timer checks.'
