#!/usr/bin/env bash
# Installed separately from the builds it checks. Only the two main branches can promote.
set -euo pipefail
umask 077
configured="$HOME/.local/share/localcardboard/dev"
here=$(cd "$(dirname "$0")" && pwd -P)
units=(lcb-player-api.service lcb-dev-assets.service)
cd "$configured"
# The systemd drop-in names the configured path. Keep all release paths physical,
# including when the user symlinks the dev directory to another disk.
root=$(pwd -P)
exec 9>sync.lock
flock -n 9 || exit 1
[[ $# == 0 || ( $# == 1 && $1 == --check ) ]] || exit 2

stop() { echo "Dev update stopped: $*" >&2; exit 1; }
repo() { echo "https://github.com/Local-Cardboard/localcardboard-$1.git"; }
head_of() { git ls-remote --exit-code "$(repo "$1")" refs/heads/main | cut -f1; }

# A green run for an older push, a different workflow or an open PR cannot qualify.
passed() {
  local path="repos/Local-Cardboard/localcardboard-$1/actions/workflows/ci.yml/runs"
  gh api "$path?branch=main&event=push&head_sha=$2&per_page=1" |
    jq -se --arg sha "$2" 'length == 1 and (.[0].workflow_runs[0] |
      .head_sha == $sha and .head_branch == "main" and .event == "push" and
      .status == "completed" and .conclusion == "success")' >/dev/null ||
    stop "no successful main CI run for $1 $2"
}

check_pair() {
  passed api "$api"
  passed web "$web"
  [[ $(head_of api) == "$api" && $(head_of web) == "$web" ]] || stop 'main moved during checks'
}

# Use a fresh link and rename it on the same filesystem. Keep both targets for rollback.
point_to() {
  ln -sfnT "$1" "$2.next"
  mv -Tf "$2.next" "$2"
}

running_from() {
  local unit pid
  for unit in "${units[@]}"; do
    pid=$(systemctl --user show "$unit" -p MainPID --value)
    [[ $(readlink -e "/proc/$pid/cwd") == "$1" ]] || stop "$unit is not running from $1"
  done
}

# On the first install the running checkout can still be someone's working tree.
check_current() {
  local edits
  [[ $(realpath -e current) == "$old" ]] || stop 'another deployment changed current'
  running_from "$old"
  [[ $id == "$(cat current/.next/BUILD_ID)" ]] || stop 'unexpected build ID'
  edits=$(git -C "$old" status --porcelain --untracked-files=no)
  [[ $served =~ ^[a-f0-9]{40}$ && -z $edits && $(git -C "$old" rev-parse HEAD) == "$served" ]] ||
    stop 'checkout differs from the running build'
}

live_check() {
  (cd current && "$here/check.sh" "$1")
  curl -qfsS --max-time 8 --noproxy '*' --retry 5 --retry-connrefused --retry-delay 1 \
    http://127.0.0.1:3011/health | jq -se 'length == 1 and .[0].ok == true' >/dev/null
  running_from "$(realpath -e current)"
}

# The pending link survives a killed process. Only a successful live check turns it into previous.
recover() {
  local target
  target=$(realpath -e pending)
  echo "Restoring $target" >&2
  point_to "$target" current
  systemctl --user restart "${units[@]}"
  live_check http://127.0.0.1:3000
  rm pending
}

finish_verification() {
  (cd "$1/api" && src/tools/lcb-verify.sh cleanup)
  rm "$1/verifying"
}

# A failed lookup must never make an active release look disposable.
discard_release() {
  local dir=$1 active fallback=
  [[ $dir == "$root"/release.???????? && ${dir#"$root/"} =~ ^release\.[a-zA-Z0-9]{8}$ ]] || return 0
  active=$(realpath -e current) || stop 'cannot identify the active release'
  if [[ -L previous ]]; then
    fallback=$(realpath -e previous) || stop 'cannot identify the rollback release'
  fi
  if [[ $dir/api != "$active" && $dir/api != "$fallback" &&
        ! $dir/api -ef $active && ! $dir/api -ef $fallback ]]; then
    if [[ -f $dir/verifying ]]; then finish_verification "$dir"; fi
    rm -rf -- "$dir"
  fi
}

cleanup() {
  if [[ -L pending ]]; then recover; fi
  if [[ -L staged ]]; then
    local dir
    dir=$(readlink staged)
    discard_release "$dir"
    rm staged
  fi
}

if [[ -L pending || -L staged ]]; then
  [[ $# == 0 ]] || stop 'interrupted update needs a normal run'
  cleanup
fi
old=$(realpath -e current)
api=$(head_of api)
web=$(head_of web)
[[ $api =~ ^[a-f0-9]{40}$ && $web =~ ^[a-f0-9]{40}$ ]] || stop 'missing main revision'
echo "Checking API $api and web $web"
read -r id served _ <current/.next/lcb-dev-build
check_current
if [[ $# == 0 && -f failed && $(cat failed) == "$api $web" &&
      ( $served != "$api" || $old != "$root"/release.*/api ) ]]; then
  stop 'holding a failed release until main changes or an operator clears failed'
fi
if [[ $# == 0 && $served == "$api" && -f verified && $(cat verified) == "$api $web $id" ]]; then
  echo 'Already serving the checked pair.'
  exit 0
fi

check_pair
release=$(mktemp -d "$root/release.XXXXXXXX")
ln -sT "$release" staged
trap cleanup EXIT
trap 'exit 1' TERM INT

git clone -q --depth 1 --branch main "$(repo web)" "$release/web"
[[ $(git -C "$release/web" rev-parse HEAD) == "$web" ]] || stop 'web moved during checkout'
candidate=$release/api
if [[ $served == "$api" && $old == "$root"/release.*/api ]]; then
  candidate=$old
else
  git clone -q --depth 1 --branch main "$(repo api)" "$candidate"
  [[ $(git -C "$candidate" rev-parse HEAD) == "$api" ]] || stop 'API moved during checkout'
fi
cmp -s "$candidate/docs/api/contract.ts" "$release/web/src/lib/api/contract.ts" ||
  stop 'web and API contracts differ'
# Compare the two Git trees even if someone pulls during the build. Only an operator's
# record of this exact pair of contract blobs releases a change: one line, byte for byte.
from=$(git -C "$old" rev-parse --verify "$served:docs/api/contract.ts")
to=$(git -C "$candidate" rev-parse --verify "$api:docs/api/contract.ts")
if [[ $from != "$to" ]]; then
  { [[ -f contract-checked && ! -L contract-checked ]] &&
    printf '%s %s\n' "$from" "$to" | cmp -s - contract-checked 2>/dev/null; } ||
    stop "contract changes need a compatibility check, from $from to $to." \
      'See docs/agents/local-dev.md#check-a-changed-contract'
fi
schema=$(git -C "$old" rev-parse --verify "$served:drizzle")
[[ $(git -C "$candidate" rev-parse --verify "$api:drizzle") == "$schema" ]] ||
  stop 'database changes need a separate rollout'

if [[ $candidate != "$old" ]]; then
  (
    cd "$candidate"
    # dev:drift --fix fetches origin/main. Keep it on the approved commit even if main moves.
    git remote set-url origin "$candidate"
    bun install --frozen-lockfile
    # Only this disposable database may be migrated. The real database is checked read-only.
    verify=src/tools/lcb-verify.sh
    touch "$release/verifying"
    "$verify" launch --empty
    "$verify" run build -- npm run -s dev:drift -- --fix
    [[ $(git rev-parse HEAD) == "$api" ]] || stop 'API moved during build'
    "$verify" run places -- "$here/check.sh" --candidate
    finish_verification "$release"
    git remote set-url origin "$(repo api)"
  )
fi
(
  cd "$candidate"
  env -i HOME="$HOME" PATH="$PATH" node --env-file="$HOME/.config/systemd/user/lcb-player-api.env" \
    --import tsx src/tools/dev-drift.ts --no-fetch
)
check_pair
check_current
origin=${LCB_DEV_ORIGIN:-http://127.0.0.1:3000}
if [[ ${1:-} == --check ]]; then
  if [[ $candidate == "$old" ]]; then live_check "$origin"; fi
  echo 'Checks passed. Left the running services alone.'
  exit 0
fi
printf '%s %s %s\n' "$api" "$web" "$(cat "$candidate/.next/BUILD_ID")" >verified.next
if [[ $candidate != "$old" ]]; then
  rm -rf -- "$release/web"
  for unit in "${units[@]}"; do
    [[ $(systemctl --user show "$unit" -p WorkingDirectory --value) == "$configured/current" ]] ||
      stop "$unit does not use the dev release directory"
  done
  printf '%s %s\n' "$api" "$web" >failed.next
  mv -Tf failed.next failed
  ln -sT "$old" pending
  point_to "$candidate" current
  systemctl --user restart "${units[@]}"
fi
live_check "$origin"
# Use up the record while pending still marks the switch as unfinished. A run stopped later
# cannot leave it to release the same pair again after a rollback.
rm -f contract-checked
if [[ -L pending ]]; then
  expired=$(readlink previous || true)
  mv -Tf pending previous
fi
mv -Tf verified.next verified
rm -f failed
echo "Serving API $api verified with web $web"
if [[ ${expired:-} == */api ]]; then discard_release "${expired%/api}"; fi
