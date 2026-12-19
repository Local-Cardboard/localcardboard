#!/usr/bin/env bash
# Run the documented command in a disposable checkout and user home.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd -P)
sandbox=$(mktemp -d)
trap 'rm -rf -- "$sandbox"' EXIT
export HOME="$sandbox" PATH="$sandbox/bin:$PATH" XDG_RUNTIME_DIR="$sandbox/run"
export GIT_ALLOW_PROTOCOL=file GIT_CONFIG_GLOBAL="$sandbox/.gitconfig" GIT_CONFIG_NOSYSTEM=1
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE DBUS_SESSION_BUS_ADDRESS
cd "$HOME"
root="$HOME/.local/share/localcardboard/dev"
conf="$HOME/.config/systemd/user"
mkdir -p bin run api/deploy/dev "$root/bin" "$root/current" "$conf"
echo keep >"$root/failed"
echo keep >"$conf/lcb-dev-sync.env"
git config --global user.email dev@example.invalid
git config --global user.name Test
git config --global "url.file://$HOME/api.insteadOf" https://github.com/Local-Cardboard/localcardboard.git
git init -qb main api
cp "$here"/{upgrade.sh,sync.sh,tell.sh,check.sh,check.mjs,lcb-dev-sync.service,lcb-dev-sync.timer} api/deploy/dev/
git -C api add .
git -C api commit -qm base
git clone -q api source

cat >bin/gh <<'SH'
#!/bin/bash
sha=$(git -C "$HOME/api" rev-parse HEAD)
[[ $1 == api && $2 == "repos/Local-Cardboard/localcardboard/actions/workflows/ci.yml/runs?branch=main&event=push&head_sha=$sha&per_page=1" ]] || exit 1
if [[ -f $HOME/move ]]; then git -C "$HOME/api" commit -q --allow-empty -m moved; fi
printf '{"workflow_runs":[{"head_sha":"%s","head_branch":"main","event":"push","status":"%s","conclusion":"success"}]}' "$sha" "${RUN_STATUS:-completed}"
SH
cat >bin/systemctl <<'SH'
#!/bin/bash
set -eu
case "$*" in
  '--user show lcb-dev-sync.timer -p ActiveState --value') cat "$HOME/active" ;;
  '--user show lcb-dev-sync.timer -p UnitFileState --value') cat "$HOME/enabled" ;;
  '--user disable --now lcb-dev-sync.timer')
    echo disable >>"$HOME/events"
    echo inactive >"$HOME/active"
    if [[ -f $HOME/edit ]]; then echo changed >>"$HOME/source/deploy/dev/check.sh"; fi
    echo disabled >"$HOME/enabled" ;;
  '--user show lcb-dev-sync.service -p ActiveState --value') echo "${SERVICE_STATE:-inactive}" ;;
  '--user daemon-reload') echo reload >>"$HOME/events" ;;
  '--user start lcb-dev-sync.service')
    echo start >>"$HOME/events"
    [[ ! -f $HOME/fail-start ]] ;;
  '--user enable --now lcb-dev-sync.timer')
    echo resume >>"$HOME/events"
    echo active >"$HOME/active"
    echo enabled >"$HOME/enabled" ;;
  '--user list-timers lcb-dev-sync.timer') ;;
  *) exit 1 ;;
esac
SH
cat >bin/systemd-analyze <<'SH'
#!/bin/bash
echo verify >>"$HOME/events"
[[ -f $3 && -f $4 && ! -f $HOME/fail-verify ]]
SH
ln -s /usr/bin/true bin/journalctl
chmod +x bin/{systemctl,systemd-analyze,gh}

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

# A change while the timer stops cannot alter the files we install.
touch "$HOME/edit"
deploy/dev/upgrade.sh
git show HEAD:deploy/dev/check.sh | cmp - "$root/bin/check.sh"
git restore deploy/dev/check.sh
rm "$HOME/edit"

# Only an active, enabled timer gets a service run and automatic resume.
for active in active inactive; do
  for enabled in enabled disabled; do
    timer "$active" "$enabled"
    deploy/dev/upgrade.sh
    if [[ $active/$enabled == active/enabled ]]; then
      [[ $(xargs <"$HOME/events") == 'disable verify reload start resume' ]]
      [[ $(cat "$HOME/active") == active && $(cat "$HOME/enabled") == enabled ]]
    else
      [[ $(xargs <"$HOME/events") == 'disable verify reload' ]]
      [[ $(cat "$HOME/active") == inactive && $(cat "$HOME/enabled") == disabled ]]
    fi
  done
done
for file in sync.sh tell.sh check.sh check.mjs; do cmp "deploy/dev/$file" "$root/bin/$file"; done
[[ $(cat "$root/failed") == keep && $(cat "$conf/lcb-dev-sync.env") == keep ]]

# A failed service start or installation needs explicit recovery, even on retry.
timer active enabled
SERVICE_STATE=unexpected failed_upgrade 'unexpected sync state'
[[ $(xargs <"$HOME/events") == disable ]]
for fault in fail-verify fail-start; do
  timer active enabled
  touch "$HOME/$fault"
  failed_upgrade 'systemctl --user enable --now lcb-dev-sync.timer'
  grep -Fq 'no automatic retry' "$HOME/log"
  [[ $(cat "$HOME/active") == inactive && $(cat "$HOME/enabled") == disabled ]]
  rm "$HOME/$fault"
  : >"$HOME/events"
  deploy/dev/upgrade.sh
  [[ $(xargs <"$HOME/events") == 'disable verify reload' ]]
done
echo 'Passed upgrade source, CI, timer state, failure and retry checks.'
