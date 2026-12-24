#!/usr/bin/env bash
# Installed separately from the builds it checks.
set -Eeuo pipefail
umask 077
configured="$HOME/.local/share/localcardboard/dev"
here=$(cd "$(dirname "$0")" && pwd -P)
units=(lcb-player-api.service lcb-dev-assets.service)

stop() { echo "Dev update stopped: $*" >&2; exit 1; }
# Keep a wait nonzero for upgrades and dry runs. tell.sh leaves the alert state alone.
defer() { echo "Dev update deferred: $*" >&2; exit 75; }
# Reserve 75 for explicit deferrals, even if a build or service command returns it.
trap 'if (( $? == 75 )); then stop "command failed with status 75"; fi' ERR
repo=Local-Cardboard/localcardboard
url="https://github.com/$repo.git"
main_head() { git ls-remote --exit-code "$url" refs/heads/main | cut -f1; }

# A green run for an older push, a different workflow or an open PR cannot qualify.
check_main() {
  local result head
  result=$(gh api "repos/$repo/actions/workflows/ci.yml/runs?branch=main&event=push&head_sha=$api&per_page=1" |
    jq -ser --arg sha "$api" '
      select(length == 1) | .[0].workflow_runs |
      if . == [] then "wait"
      else .[0] | select(.head_sha == $sha and .head_branch == "main" and .event == "push") |
        if .status == "completed" and .conclusion == "success" then "pass"
        elif (.status | IN("queued","in_progress","waiting","pending","requested")) then "wait"
        else "failed" end
      end') || stop "no successful main CI run for api $api"
  head=$(main_head)
  [[ $head =~ ^[a-f0-9]{40}$ ]] || stop 'missing main revision'
  [[ $head == "$api" ]] || defer 'main moved during checks'
  if [[ $result == wait ]]; then defer "no successful main CI run for api $api yet"; fi
  [[ $result == pass ]] || stop "no successful main CI run for api $api"
}

# The installer already owns the lock during its final CI check.
if [[ $# == 2 && $1 == --check-main ]]; then
  api=$2
  [[ $api =~ ^[a-f0-9]{40}$ ]] || stop 'invalid upgrade revision'
  offered=$(main_head)
  [[ $offered =~ ^[a-f0-9]{40}$ ]] || stop 'missing main revision'
  [[ $offered == "$api" ]] || defer 'upgrade source differs from API main'
  check_main
  exit 0
fi
[[ $# == 0 || ( $# == 1 && $1 == --check ) ]] || exit 2
cd "$configured"
# The systemd drop-in names the configured path. Keep all release paths physical,
# including when the user symlinks the dev directory to another disk.
root=$(pwd -P)
# The independent installer owns sync.lock until it sees both startup receipts.
if [[ $# == 0 && -f updater-pending/probe ]]; then
  touch updater-pending/ready
  exit 0
fi
exec 9>sync.lock
flock -n -E 75 9 || {
  [[ $? == 75 ]] || stop 'cannot acquire the update lock'
  defer 'another update is running'
}

[[ ! -d updater-pending ]] || defer 'updater installation pending'

# Each release contains a whole checkout in api/. Service links point directly
# at its backend, so a switch or rollback also selects the right .next and tools.
api_directory() {
  local tool=src/tools/lcb-verify.sh path
  path=$(git -C "$1" ls-files -- "$tool" "apps/api/$tool") || stop "cannot identify API in $1"
  case $path in
    "$tool") echo "$1" ;;
    "apps/api/$tool") echo "$1/apps/api" ;;
    *) stop "expected one API checkout in $1" ;;
  esac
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

# Leave out waiting search data. The refresh reports it, and the update may be its fix.
check_drift() (
  cd "$1" || exit
  env -i HOME="$HOME" PATH="$PATH" LCB_SEARCH_SOCKET='' node --env-file="$HOME/.config/systemd/user/lcb-player-api.env" \
    --import tsx src/tools/dev-drift.ts --no-fetch
)

# Releases are independent shallow clones. Compare complete Git entries (mode,
# object and path). Match only ordinary web files and the prose listed in ci.yml.
backend_inputs() {
  local file=$'^100644 blob [0-9a-f]+\t'
  git -C "$1" ls-tree -rz --full-tree "$2^{commit}" |
    LC_ALL=C grep -zEv \
      -e "$file"'apps/web/(app|components|test|public)/.+\.(tsx?|jsx?|css|svg|png|jpe?g|webp|ico|woff2?)$' \
      -e "$file"'(README|AGENTS|CLAUDE|GLOSSARY|deploy/dev/README|docs/architecture)\.md$' \
      -e "$file"'docs/(agents|research)/[a-zA-Z0-9_-]+\.md$' \
      -e "$file"'\.agents/skills/[a-z0-9-]+/(SKILL\.md|agents/openai\.yaml)$' \
      -e "$file"'\.agents/skills/verify-localcardboard/features/[a-zA-Z0-9_-]+\.md$' |
    git hash-object --stdin || stop "cannot compare backend inputs at $2"
}

matches_record() {
  [[ -f $1 && ! -L $1 ]] && printf '%s\n' "$2" | cmp -s - "$1"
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

finish_verification() (
  local app
  app=$(api_directory "$1/api")
  cd "$app"
  # An interrupted release from the old updater still uses the default home.
  if [[ -d $1/verify ]]; then export LCB_VERIFY_HOME="$1/verify"; fi
  src/tools/lcb-verify.sh cleanup
  rm "$1/verifying"
)

# A failed lookup must never make an active release look disposable.
discard_release() {
  local dir=$1 active app fallback=
  [[ $dir == "$root"/release.???????? && ${dir#"$root/"} =~ ^release\.[a-zA-Z0-9]{8}$ ]] || return 0
  active=$(realpath -e current) || stop 'cannot identify the active release'
  if [[ -L previous ]]; then
    fallback=$(realpath -e previous) || stop 'cannot identify the rollback release'
  fi
  for app in "$dir/api" "$dir/api/apps/api"; do
    if [[ $app == "$active" || $app == "$fallback" || $app -ef $active || $app -ef $fallback ]]; then
      return 0
    fi
  done
  if [[ -f $dir/verifying ]]; then finish_verification "$dir"; fi
  rm -rf -- "$dir"
}

# Searches fall back to Postgres while the daemon is behind, so a failed refresh never
# blocks an API update that could fix it. Report it once the API is up to date.
search_failed=false
refresh_search() {
  local script
  systemctl --user is-enabled --quiet lcb-searchd.service || return 0
  script=$(git -C "$(realpath -e current)" rev-parse --show-toplevel)/deploy/dev/search.sh
  [[ -x $script ]] || return 0
  search_failed=false
  timeout -k 5 180 "$script" || search_failed=true
}
finish() {
  [[ $search_failed == false ]] ||
    stop 'the search daemon refresh failed, so Postgres may be answering searches. Check the journal'
  exit 0
}

cleanup() {
  if [[ -L pending ]]; then recover; fi
  if [[ -L staged ]]; then
    local dir
    # Also drops the rollback release that this switch replaced, and any a stopped run left.
    # staged goes last. Until then a manual rollback refuses, and a stopped cleanup starts again.
    for dir in "$root"/release.????????; do discard_release "$dir"; done
    rm staged
  fi
}

if [[ -L pending || -L staged ]]; then
  [[ $# == 0 ]] || stop 'interrupted update needs a normal run'
  cleanup
fi
old=$(realpath -e current)
old_checkout=$(git -C "$old" rev-parse --show-toplevel)
[[ $(api_directory "$old_checkout") == "$old" ]] || stop 'current does not point to the API directory'
read -r id served _ <current/.next/lcb-dev-build
check_current
if [[ $# == 0 ]]; then refresh_search; fi
api=$(main_head)
[[ $api =~ ^[a-f0-9]{40}$ ]] || stop 'missing main revision'
echo "Checking API $api"

# Both the old two-commit hold and the current one start with the failed API commit.
failed_api=
if [[ -e failed || -L failed ]]; then
  { [[ -f failed && ! -L failed ]] && IFS= read -r hold <failed &&
    [[ $hold =~ ^[a-f0-9]{40}(\ [a-f0-9]{40})?$ ]] &&
    printf '%s\n' "$hold" | cmp -s - failed; } ||
    stop 'invalid failed release record. Inspect failed before retrying'
  failed_api=${hold%% *}
fi
candidate=$old
migrates=false
origin=${LCB_DEV_ORIGIN:-http://127.0.0.1:3000}
managed=false
if [[ $old_checkout == "$root"/release.*/api ]]; then managed=true; fi
# A run stopped right after its live check passed can leave a hold on the release it put live.
# Don't check again here. If the release broke since, that would block the update that fixes it.
if [[ $# == 0 && $managed == true && $failed_api == "$served" ]]; then
  rm failed
  failed_api=
fi
if [[ $managed == true && $served == "$api" ]]; then
  # Recheck a legacy or missing receipt in place, including after a late failure.
  if [[ $# == 0 && $failed_api != "$api" ]] && matches_record verified "$api $id"; then
    echo 'Already serving the checked API build.'
    finish
  fi
  check_main
else
  if [[ $# == 0 && $failed_api == "$api" ]]; then
    stop 'holding a failed release until backend inputs change or an operator clears failed'
  fi
  # A repeat poll can reuse a successful comparison for this exact running build.
  can_skip=false
  if [[ $managed == true && -z $failed_api ]] && matches_record verified "$served $id"; then
    can_skip=true
    if [[ $# == 0 ]] && matches_record observed "$api $served $id"; then
      echo "Already checked main $api against API $served build $id."
      finish
    fi
  fi
  check_main
  release=$(mktemp -d "$root/release.XXXXXXXX")
  ln -sT "$release" staged
  trap cleanup EXIT
  trap 'exit 1' TERM INT

  checkout=$release/api
  # Keep the parent so we can recognize an explicit empty retry commit.
  git clone -q --depth 2 --branch main "$url" "$checkout"
  cloned=$(git -C "$checkout" rev-parse HEAD)
  [[ $cloned == "$api" ]] || defer 'API moved during checkout'
  if [[ $# == 0 ]]; then
    ./guard.sh offer "$checkout" "$api" || exit $?
  fi
  candidate=$(api_directory "$checkout")
  # Compare the two Git trees even if someone pulls during the build. Only an operator's
  # record of this exact pair of contract blobs releases a change: one line, byte for byte.
  from=$(git -C "$old_checkout" rev-parse --verify "$served:docs/api/contract.ts")
  to=$(git -C "$checkout" rev-parse --verify "$api:docs/api/contract.ts")
  if [[ $from != "$to" ]]; then
    { [[ -f contract-checked && ! -L contract-checked ]] &&
      printf '%s %s\n' "$from" "$to" | cmp -s - contract-checked 2>/dev/null; } ||
      stop "contract changes need a compatibility check, from $from to $to." \
        'See docs/agents/local-dev.md#check-a-changed-contract'
  fi
  # Git resolves :./ relative to each API directory, even across a move.
  from=$(git -C "$old" rev-parse --verify "$served:./drizzle")
  to=$(git -C "$candidate" rev-parse --verify "$api:./drizzle")
  # An operator's record says the running build works on the migrated database, so rollback
  # stays safe. It cannot show the migrations were applied. The drift check below does.
  if [[ $from != "$to" ]]; then
    matches_record migration-checked "$from $to" ||
      stop "database changes need a separate rollout, from $from to $to." \
        'See docs/agents/local-dev.md#release-a-database-change'
    migrates=true
  fi

  inputs=$(backend_inputs "$checkout" "$api")
  if [[ $# == 0 && -n $failed_api ]]; then
    # Rollback discards the failed checkout. Fetch its exact commit if it
    # fell outside the shallow clone, including for legacy two-commit holds.
    git -C "$checkout" cat-file -e "$failed_api^{commit}" 2>/dev/null ||
      git -C "$checkout" fetch -q --no-tags --depth 1 "$url" "$failed_api" ||
      stop 'cannot compare the failed release. Inspect failed before retrying'
    rejected=$(backend_inputs "$checkout" "$failed_api")
    if [[ $inputs == "$rejected" ]]; then
      # An empty child of the failed commit can retry. Reverting intervening
      # web or documentation edits to the same tree must not have that effect.
      failed_tree=$(git -C "$checkout" rev-parse "$failed_api^{tree}")
      [[ $(git -C "$checkout" log -1 --format='%P %T' "$api") == "$failed_api $failed_tree" ]] ||
        stop 'holding a failed release until backend inputs change or an operator clears failed'
    fi
  elif [[ $can_skip == true ]]; then
    deployed=$(backend_inputs "$old_checkout" "$served")
    old_tree=$(git -C "$old_checkout" rev-parse "$served^{tree}")
    new_tree=$(git -C "$checkout" rev-parse "$api^{tree}")
    if [[ $old_tree != "$new_tree" && $inputs == "$deployed" ]]; then
      check_drift "$old"
      live_check "$origin"
      check_main
      check_current
      if [[ $# == 0 ]]; then
        printf '%s %s %s\n' "$api" "$served" "$id" >observed.next
        mv -Tf observed.next observed
      fi
      echo "Only web or documentation changes at main $api. Still serving API $served build $id."
      finish
    fi
  fi

  (
    cd "$checkout"
    # dev:drift --fix fetches origin/main. Keep it on the approved commit even if main moves.
    git remote set-url origin "$checkout"
    bun install --frozen-lockfile
    cd "$candidate"
    # Only this disposable database may be migrated. The real database is checked read-only.
    verify=src/tools/lcb-verify.sh
    export LCB_VERIFY_HOME="$release/verify"
    mkdir "$LCB_VERIFY_HOME"
    touch "$release/verifying"
    "$verify" launch --empty
    "$verify" run build -- npm run -s dev:drift -- --fix
    [[ $(git rev-parse HEAD) == "$api" ]] || stop 'API moved during build'
    "$verify" run places -- "$here/check.sh" --candidate
    finish_verification "$release"
    git remote set-url origin "$url"
  )
fi
check_main
# Ask about CI first. A branch's db:migrate takes no lock, so read the history just before the switch.
check_drift "$candidate" || {
  [[ $migrates == false ]] ||
    stop 'the drift check failed for a release with database changes. Check that its migrations are' \
      'applied. See docs/agents/local-dev.md#release-a-database-change'
  exit 1
}
check_current
if [[ ${1:-} == --check ]]; then
  if [[ $candidate == "$old" ]]; then live_check "$origin"; fi
  echo 'Checks passed. Left the running services alone.'
  exit 0
fi
build=$(cat "$candidate/.next/BUILD_ID")
printf '%s %s\n' "$api" "$build" >verified.next
if [[ $candidate != "$old" ]]; then
  for unit in "${units[@]}"; do
    [[ $(systemctl --user show "$unit" -p WorkingDirectory --value) == "$configured/current" ]] ||
      stop "$unit does not use the dev release directory"
  done
  printf '%s\n' "$api" >failed.next
  mv -Tf failed.next failed
  ln -sT "$old" pending
  point_to "$candidate" current
  systemctl --user restart "${units[@]}"
fi
live_check "$origin"
# Use up the records while pending still marks the switch as unfinished. A run stopped later
# cannot leave them to release the same pair again after a rollback.
rm -rf -- contract-checked migration-checked
if [[ -L pending ]]; then mv -Tf pending previous; fi
mv -Tf verified.next verified
if [[ $candidate != "$old" || $failed_api == "$api" ]]; then rm -f failed; fi
echo "Serving API $api build $build"
refresh_search
finish
