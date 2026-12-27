#!/usr/bin/env bash
# Real Git and release directories, with no network, database or user services.
# Name a part (recovery, records, skips or holds) to run it alone, as the API tests do. Without one,
# all four run on the same releases, each where the last left off.
set -euo pipefail
part=${1:-all}
[[ $part =~ ^(all|recovery|records|skips|holds)$ ]] || { echo "Unknown part $part"; exit 2; }
runs() { [[ $part == all || $part == "$1" ]]; }
here=$(cd "$(dirname "$0")" && pwd -P)
sandbox=$(mktemp -d)
trap 'rm -rf -- "$sandbox"' EXIT
export HOME="$sandbox" PATH="$sandbox/bin:$PATH" GIT_CONFIG_NOSYSTEM=1
export GIT_ALLOW_PROTOCOL=file GIT_CONFIG_GLOBAL="$sandbox/.gitconfig"
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
export root="$HOME/.local/share/localcardboard/dev"
mkdir -p "$root" "$HOME/bin" "$HOME/api/docs/api" "$HOME"/api/apps/api/{src/tools,drizzle}
# The user can put the large builds on another disk.
mv "$root" "$HOME/dev-storage"
ln -sT "$HOME/dev-storage" "$root"
cp "$here"/{sync,tell}.sh "$HOME/bin/"
# Keep the deployment matrix independent of the updater file set.
ln -s /usr/bin/true "$root/guard.sh"
cd "$HOME"
git config --global user.email dev@example.invalid
git config --global user.name Test
# A commit starts maintenance in the background. Its lock can vanish while cp reads the repository.
git config --global maintenance.auto false
git init -qb main api
git config --global "url.file://$HOME/api.insteadOf" https://github.com/Local-Cardboard/localcardboard.git
commit() { git -C api add . && git -C api commit -qm "$1"; }
echo schema >api/apps/api/drizzle/schema
echo contract > api/docs/api/contract.ts
cat >api/apps/api/src/tools/lcb-verify.sh <<'SH'
#!/bin/sh
set -eu
here_p=$(pwd -P)
checkout=${here_p%/apps/api}
[ -d drizzle ]
[ -f "$checkout/installed" ]
[ "${LCB_VERIFY_HOME:-}" = "${checkout%/api}/verify" ] || { echo 'wrong verification home'; exit 1; }
if [ "$1" = launch ] && [ "${2:-}" = --empty ]; then
  printf '%s\n' "$here_p" >"$HOME/disposable"
  : >"$LCB_VERIFY_HOME/evidence"
fi
if [ "$1" = run ]; then
  IFS= read -r d <"$HOME/disposable"
  [ "$d" = "$here_p" ]
  if [ "$2" = places ]; then
    [ "$3" = -- ]
    [ "$5" = --candidate ]
    "$4" "$5"
  fi
fi
if [ "$1" = cleanup ]; then
  IFS= read -r d <"$HOME/disposable"
  [ "$d" = "$here_p" ]
  if [ -f "$HOME/fail-cleanup" ]; then echo 'cleanup failed'; exit 1; fi
  rm "$HOME/disposable"
fi
if [ "$1" = run ] && [ "$2" = build ]; then
  [ "$*" = 'run build -- npm run -s dev:drift -- --fix' ]
  head_sha=$(git rev-parse HEAD)
  printf '%s\n' "$head_sha" >>"$HOME/builds"
  if [ -f "$HOME/fail-build" ]; then echo 'build failed'; exit "${BUILD_STATUS:-1}"; fi
  if [ -f "$HOME/late-failure" ]; then : >"$HOME/red"; fi
  if [ -f "$HOME/move-api" ]; then
    git -C "$HOME/api" rev-parse HEAD >"$HOME/pinned"
    git -C "$HOME/api" commit -q --allow-empty -m moved
    pinned=$head_sha
    git fetch -q origin main
    [ "$(git rev-parse FETCH_HEAD)" = "$pinned" ] || { echo 'fetched unchecked main'; exit 1; }
  fi
  mkdir .next
  echo built >.next/BUILD_ID
  echo "built $head_sha hash" >.next/lcb-dev-build
fi
SH
chmod +x api/apps/api/src/tools/lcb-verify.sh
commit base
cp -R api bootstrap
export bootstrap="$HOME/bootstrap/apps/api"
mkdir "$bootstrap/.next"
echo first >"$bootstrap/.next/BUILD_ID"
echo "first $(git -C api rev-parse HEAD) hash" >"$bootstrap/.next/lcb-dev-build"
ln -s "$bootstrap" "$root/current"

cat >bin/journalctl <<'SH'
#!/bin/sh
cat "$HOME/log"
SH
cat >bin/gh <<'SH'
#!/bin/sh
if [ "$1" = workflow ] && [ "$2" = run ] && [ "$3" = dev-sync-alert.yml ]; then
  printf '%s\n' "$*" >>"$HOME/alerts"
  exit 0
fi
if [ -f "$HOME/pinned" ]; then
  IFS= read -r sha <"$HOME/pinned"
elif [ -f "$HOME/api/.git/refs/heads/main" ]; then
  IFS= read -r sha <"$HOME/api/.git/refs/heads/main"
else
  sha=$(git -C "$HOME/api" rev-parse HEAD)
fi
path=repos/Local-Cardboard/localcardboard/actions/workflows/ci.yml/runs
[ "$1" = api ] && [ "$2" = "$path?branch=main&event=push&head_sha=$sha&per_page=1" ] || exit 1
[ ! -f "$HOME/red" ] || exit 1
[ ! -f "$HOME/empty" ] || exit 0
if [ -f "$HOME/no-run" ]; then printf '{"workflow_runs":[]}'; exit 0; fi
if [ -f "$HOME/stale" ]; then sha=older; fi
printf '{"workflow_runs":[{"head_sha":"%s","head_branch":"main","event":"push","status":"%s","conclusion":"%s"}]}' "$sha" "${CI_STATUS:-completed}" "${CI_RESULT:-success}"
SH
cat >bin/systemctl <<'SH'
#!/bin/sh
set -e
case $* in
  '--user is-active --quiet lcb-dev-upgrade.path') exit 0 ;;
  '--user is-enabled --quiet lcb-searchd.service') [ -f "$HOME/search-on" ] ;;
  *MainPID*) echo 123 ;;
  *WorkingDirectory*) echo "$HOME/.local/share/localcardboard/dev/current" ;;
  *restart*)
    [ "$*" = "--user restart lcb-player-api.service lcb-dev-assets.service" ] || exit 1
    cd "$root/current"
    [ -x src/tools/lcb-verify.sh ]
    [ -f .next/lcb-dev-build ]
    running=$(pwd -P)
    printf '%s\n' "$running" >"$HOME/running"
    printf '%s\n' "$running" >>"$HOME/restarts"
    if [ -f "$HOME/fail-restart" ]; then rm "$HOME/fail-restart"; exit 1; fi ;;
  *) exit 1 ;;
esac
SH
cat >bin/readlink <<'SH'
#!/bin/sh
case $* in
  *"/proc/123/cwd") IFS= read -r r <"$HOME/running"; printf '%s\n' "$r" ;;
  *) exec /usr/bin/readlink "$@" ;;
esac
SH
cat >bin/check.sh <<'SH'
#!/bin/sh
[ -x src/tools/lcb-verify.sh ] && [ -f .next/BUILD_ID ] || exit 1
if [ "${1:-}" = --candidate ]; then
  [ ! -f "$HOME/fail-candidate" ] || { echo 'candidate failed'; exit 1; }
  exit 0
fi
if [ -f "$HOME/move-live" ]; then git -C "$HOME/api" commit -q --allow-empty -m moved; fi
# fail-live fails every build but the one it names, or the first checkout when it is empty.
[ ! -f "$HOME/fail-live" ] && exit 0
IFS= read -r good <"$HOME/fail-live" || good=
[ "$(realpath "$root/current")" = "${good:-$bootstrap}" ]
SH
cat >bin/curl <<'SH'
#!/bin/sh
for last; do :; done
[ "$last" = http://127.0.0.1:3011/health ] || exit 1
if [ -f "$HOME/fail-assets" ]; then
  rm "$HOME/fail-assets"
  echo '{"ok":false}'
else
  echo '{"ok":true}'
fi
SH
cat >bin/node <<'SH'
#!/bin/sh
# The dev database has the migrations named in this file. The real check compares each one.
if [ -f "$HOME/applied" ]; then
  IFS= read -r applied <"$HOME/applied" || applied=
  if [ "$(git rev-parse HEAD:./drizzle)" != "$applied" ]; then
    echo 'Migrations: STALE 1 to apply'
    exit 1
  fi
fi
# The socket is set but empty, or Node would read an old value from the private file.
first=$1; shift
case $first in --env-file=*) ;; *) exit 1 ;; esac
[ -z "${DATABASE_URL:-}" ] && [ "${LCB_SEARCH_SOCKET-file}" = '' ] &&
  [ "$*" = '--import tsx src/tools/dev-drift.ts --no-fetch' ] && [ -f .next/lcb-dev-build ]
SH
cat >bin/bun <<'SH'
#!/bin/sh
[ "$*" = 'install --frozen-lockfile' ] && [ -d .git ] || exit 1
: >installed
SH
export DATABASE_URL=wrong LCB_SEARCH_SOCKET=wrong
chmod +x bin/{systemctl,readlink,curl,check.sh,gh,journalctl,node,bun}
realpath "$root/current" >running
: >restarts
refuse() {
  local active
  active=$(realpath -e "$root/current")
  if bin/sync.sh >log 2>&1; then
    cat log
    echo "Expected failure for $1"
    exit 1
  else
    status=$?
  fi
  grep -q "$1" log || { cat log; exit 1; }
  [[ $(realpath -e "$root/current") == "$active" ]]
}

# Pass the real exit status through the service's offline post-run hook.
check_alert() {
  : >alerts
  SERVICE_RESULT=exit-code EXIT_STATUS=$status bin/tell.sh
  if [[ $1 == wait ]]; then
    [[ $status == 75 && ! -s alerts && ! -e $root/failing ]]
  else
    [[ $(wc -l <alerts) == 1 && -e $root/told ]]
    SERVICE_RESULT=success bin/tell.sh
  fi
}

# An older hold also names a second commit.
legacy=$(printf 'a%.0s' {1..40})
web=api/apps/web/app
endpoint=api/apps/api/src/endpoint.ts

if runs recovery; then
# A timer run can overlap a manual dry run.
(
  flock -n 8
  refuse 'another update is running'
  check_alert wait
) 8>"$root/sync.lock"

touch no-run
refuse 'no successful main CI'
check_alert wait
rm no-run
for state in queued in_progress; do
  CI_STATUS=$state refuse 'no successful main CI'
  check_alert wait
done
for reason in red stale empty; do
  touch "$reason"
  refuse 'no successful main CI run for api'
  rm "$reason"
done
CI_RESULT=failure refuse 'no successful main CI run for api'
check_alert failure
# A damaged hold must stop with a reason and stay available for inspection.
offered=$(git -C api rev-parse HEAD)
for contents in '' "$offered" "$offered $offered" $'bad\n' "$offered"$'\nextra\n'; do
  printf '%s' "$contents" >"$root/failed"
  refuse 'Dev update stopped: invalid failed release record'
  printf '%s' "$contents" | cmp - "$root/failed"
done
rm "$root/failed"
[[ ! -s restarts ]]
echo wrong >"$bootstrap/.next/BUILD_ID"
refuse 'unexpected build ID'
echo first >"$bootstrap/.next/BUILD_ID"
echo different >api/docs/api/contract.ts
commit incompatible
from=$(git -C bootstrap rev-parse HEAD:docs/api/contract.ts)
to=$(git -C api rev-parse HEAD:docs/api/contract.ts)
held="contract changes need a compatibility check, from $from to $to"
refuse "$held"
# Only a record of this exact pair releases the hold.
printf '%s %s\n' "$to" "$from" >"$root/contract-checked"
refuse "$held"
printf '%s\n%s\n' "$from" "$to" >"$root/contract-checked"
refuse "$held"
printf '%s %s\n\n' "$from" "$to" >"$root/contract-checked"
refuse "$held"
printf '%s %s' "$from" "$to" >"$root/contract-checked"
refuse "$held"
printf '%s %s\n' "$from" "$to" >record
ln -sfT "$HOME/record" "$root/contract-checked"
refuse "$held"
rm "$root/contract-checked"
mkfifo "$root/contract-checked"
cat record >"$root/contract-checked" &
refuse "$held"
kill $! 2>/dev/null || true
rm "$root/contract-checked" record
cp api/docs/api/contract.ts bootstrap/docs/api/
refuse 'checkout differs from the running build'
git -C bootstrap restore docs/api/contract.ts
original=$(git -C bootstrap rev-parse HEAD)
git -C bootstrap pull -q --ff-only "$HOME/api" main
refuse 'checkout differs from the running build'
git -C bootstrap switch -q --detach "$original"
echo contract >api/docs/api/contract.ts
commit restore
echo changed >api/apps/api/drizzle/schema
commit migration
refuse 'database changes'
echo schema >api/apps/api/drizzle/schema
commit restored
touch fail-build
refuse 'build failed'
check_alert failure
# A build tool's own temporary failure is still a failed deployment.
BUILD_STATUS=75 refuse 'build failed'
check_alert failure
[[ ! -e disposable ]]
rm fail-build
# A failed cleanup must leave the staged copy available to the next invocation.
touch fail-cleanup
refuse 'cleanup failed'
staged=$(readlink "$root/staged")
[[ -e disposable && -f $staged/verifying && -f $staged/verify/evidence ]]
rm fail-cleanup
touch fail-candidate
refuse 'candidate failed'
check_alert failure
[[ ! -e disposable && ! -e $staged ]]
rm fail-candidate
touch late-failure
refuse 'no successful main CI run for api'
[[ -e red && ! -e disposable ]]
rm late-failure red
touch move-api
refuse 'main moved'
check_alert wait
rm move-api pinned
bin/sync.sh --check
[[ ! -s restarts && ! -e $root/verified ]]
# The initial checkout can already serve the right commit, outside the release directory.
git -C bootstrap pull -q --ff-only "$HOME/api" main
echo "first $(git -C api rev-parse HEAD) hash" >"$bootstrap/.next/lcb-dev-build"
touch fail-live
refuse 'Restoring'
check_alert failure
[[ $(wc -l <restarts) == 2 && $(tail -1 restarts) == "$bootstrap" && ! -e $root/verified ]]
rm fail-live
api=$(git -C api rev-parse HEAD)
[[ $(cat "$root/failed") == "$api" ]]
refuse 'holding a failed release'
# An old two-commit hold must also protect a bootstrap checkout at the offered SHA.
echo "$api $legacy" >"$root/failed"
bin/sync.sh --check
[[ $(cat "$root/failed") == "$api $legacy" ]]
refuse 'holding a failed release'
[[ $(wc -l <restarts) == 2 ]]
rm "$root/failed"
touch fail-restart
refuse 'Restoring'
check_alert failure
[[ $(wc -l <restarts) == 4 && ! -L $root/pending ]]
git -C api commit -q --allow-empty -m retry
cat >bin/realpath <<'SH'
#!/bin/sh
if [ "$*" = "-e current" ] && [ -f "$HOME/fail-path" ] && [ -f "$root/verified" ]; then exit 1; fi
if [ "$*" = "-e $HOME/dev-storage/release.00000000" ]; then exit 1; fi
exec /usr/bin/realpath "$@"
SH
chmod +x bin/realpath
touch fail-path
if bin/sync.sh >log 2>&1; then exit 1; fi
grep -q 'cannot identify the active release' log
rm fail-path
mkdir "$root/release.00000000"
if bin/sync.sh >log 2>&1; then exit 1; fi
grep -q 'cannot identify the release to discard' log
[[ -d $root/release.00000000 && -L $root/staged ]]
rm bin/realpath
first=$(realpath "$root/current")
[[ -f ${first%/api/apps/api}/verify/evidence ]]
[[ -d $first && $first != "$bootstrap" && $(realpath "$root/previous") == "$bootstrap" ]]
[[ ! -e $root/failed ]]
bin/sync.sh
[[ -d $first && $(realpath "$root/current") == "$first" && ! -L $root/staged ]]
[[ ! -d $root/release.00000000 ]]
# An old receipt is rechecked once in place. Failed CI cannot refresh it.
api=$(git -C api rev-parse HEAD)
[[ $(cat "$root/verified") == "$api built" ]]
echo "$api $legacy built" >"$root/verified"
echo "$original $legacy" >"$root/failed"
echo stray >"$root/contract-checked"
if CI_RESULT=failure bin/sync.sh >log 2>&1; then exit 1; fi
grep -q 'no successful main CI run for api' log
[[ $(cat "$root/verified") == "$api $legacy built" && -f $root/contract-checked ]]
bin/sync.sh
[[ $(cat "$root/verified") == "$api built" ]]
[[ ! -e $root/contract-checked && $(cat "$root/failed") == "$original $legacy" ]]
# A record written ahead of time outlives a run with nothing to deploy.
echo ahead >"$root/contract-checked"
bin/sync.sh | grep 'Already serving'
[[ $(cat "$root/contract-checked") == ahead ]]
rm "$root/contract-checked"
[[ $(wc -l <restarts) == 5 && $(realpath "$root/current") == "$first" ]]

# Simulate an abrupt stop just after switching, then a run without GitHub access.
abandoned=$(mktemp -d "$(realpath "$root")/release.XXXXXXXX")
mkdir -p "$abandoned/api/apps/api"
git -C api commit -q --allow-empty -m interrupted
echo "$(git -C api rev-parse HEAD) $legacy" >"$root/failed"
ln -sT "$abandoned" "$root/staged"
ln -sT "$first" "$root/pending"
ln -sfnT "$abandoned/api/apps/api" "$root/current"
if bin/sync.sh --check >log 2>&1; then exit 1; fi
[[ -L $root/pending && $(wc -l <restarts) == 5 ]]
mv api offline
if bin/sync.sh >log 2>&1; then exit 1; fi
mv offline api
if bin/sync.sh >log 2>&1; then exit 1; fi
grep -q 'holding a failed release' log
[[ ! -L $root/pending && $(tail -1 restarts) == "$first" && $(wc -l <restarts) == 6 ]]
[[ ! -e $abandoned && ! -L $root/staged ]]
[[ $(realpath "$root/current") == "$first" && $(realpath "$root/previous") == "$bootstrap" ]]

# No switch at all if the next receipt cannot be staged.
mkdir "$root/verified.next"
git -C api commit -q --allow-empty -m update
if bin/sync.sh >log 2>&1; then exit 1; fi
rmdir "$root/verified.next"
[[ $(realpath "$root/current") == "$first" && $(realpath "$root/previous") == "$bootstrap" ]]
[[ $(wc -l <restarts) == 6 ]]
# Nothing links to the release of an update that was killed as it began. The next one deletes it.
mkdir -p "$root/release.leftover/api"
for n in 1 2; do
  touch "api/new$n"
  commit update
  before=$(realpath "$root/current")
  bin/sync.sh
  [[ $(realpath "$root/previous") == "$before" && $(realpath "$root/current") != "$before" ]]
done
[[ $(wc -l <restarts) == 8 && ! -d $first && -d bootstrap ]]
[[ $(find -H "$root" -maxdepth 1 -type d -name 'release.*' | wc -l) == 2 ]]
# An update killed right after its live check leaves the hold on its release, which is running. The
# hold must not outlive the next update, though a web commit alone would keep it.
git -C api rev-parse HEAD >"$root/failed"
mkdir -p "$web"
echo held >"$web/held.tsx"
commit held
bin/sync.sh | grep 'Only web or documentation changes'
[[ ! -e $root/failed && $(wc -l <restarts) == 8 ]]
rm "$root/observed"
fi

if [[ $part == records ]]; then
  # Start with two checked releases. Later counts include the restarts recovery makes first.
  printf 'recovery\n%.0s' {1..6} >restarts
  for n in 1 2; do
    touch "api/new$n"
    commit update
    bin/sync.sh
  done
fi

if runs records; then
before=$(realpath "$root/current")
# A recorded check releases a contract change. A dry run keeps the record, and the switch uses it up.
from=$(git -C api rev-parse HEAD:docs/api/contract.ts)
echo checked >api/docs/api/contract.ts
commit checked
to=$(git -C api rev-parse HEAD:docs/api/contract.ts)
refuse "contract changes need a compatibility check, from $from to $to"
printf '%s %s\n' "$from" "$to" >"$root/contract-checked"
bin/sync.sh --check
[[ -f $root/contract-checked && $(realpath "$root/current") == "$before" ]]
# A failed switch goes back and keeps the record for the retry.
echo "$before" >fail-live
refuse Restoring
[[ $(tail -2 restarts | head -1) != "$before" && $(cat running) == "$before" ]]
[[ -f $root/contract-checked && $(realpath "$root/current") == "$before" ]]
[[ ! -L $root/pending && ! -L $root/staged ]]
rm fail-live "$root/failed"
# The record is used up as soon as the live check passes. A run stopped before it keeps the
# old build for rollback goes back, and needs a new record.
cat >bin/mv <<'SH'
#!/bin/sh
[ ! -f "$HOME/fail-mv" ] || [ "$*" != "-Tf pending previous" ] || exit 1
exec /usr/bin/mv "$@"
SH
chmod +x bin/mv
touch fail-mv
if bin/sync.sh >log 2>&1; then exit 1; fi
rm fail-mv bin/mv
[[ ! -e $root/contract-checked && $(realpath "$root/current") == "$before" && ! -L $root/pending ]]
rm "$root/failed"
printf '%s %s\n' "$from" "$to" >"$root/contract-checked"
# A run stopped after the switch has already used up the record.
rm "$root/verified"
mkdir -p "$root/verified/blocked"
if bin/sync.sh >log 2>&1; then exit 1; fi
[[ ! -e $root/contract-checked && $(realpath "$root/current") != "$before" ]]
rm -r "$root/verified"
bin/sync.sh
[[ -f $root/verified && ! -e $root/failed ]]
[[ $(wc -l <restarts) == 13 ]]
fallback=$(realpath -e "$root/current")
[[ $(realpath -e "$root/previous") == "$before" ]]
bin/sync.sh | grep 'Already serving'
echo wrong >"$fallback/.next/BUILD_ID"
refuse 'unexpected build ID'
echo built >"$fallback/.next/BUILD_ID"
git -C api commit -q --allow-empty -m next
bin/sync.sh
before=$(realpath -e "$root/current")
[[ $before != "$fallback" ]]
[[ $(realpath -e "$root/previous") == "$fallback" && $(wc -l <restarts) == 14 ]]

# A recorded check releases a database change, but only once its migrations are applied.
from=$(git -C api rev-parse HEAD:apps/api/drizzle)
# A failed drift check also stops a release without database changes.
echo other >applied
git -C api commit -q --allow-empty -m drifted
refuse 'Migrations: STALE'
if grep -q 'release with database changes' log; then exit 1; fi
echo "$from" >applied
echo added >api/apps/api/drizzle/table
commit migration
to=$(git -C api rev-parse HEAD:apps/api/drizzle)
held="database changes need a separate rollout, from $from to $to. See docs/agents/local-dev.md#release-a-database-change"
count=$(wc -l <builds)
refuse "$held"
check_alert failure
# Applying the migrations is not enough. The record must name this exact pair.
echo "$to" >applied
refuse "$held"
for contents in "$to $to" "$from $from" "$from $to extra" "$from  $to"; do
  echo "$contents" >"$root/migration-checked"
  refuse "$held"
done
echo "$from $to" >record
ln -sfT "$HOME/record" "$root/migration-checked"
refuse "$held"
rm "$root/migration-checked" record
# A contract record cannot stand in for it.
echo "$from $to" >"$root/contract-checked"
refuse "$held"
rm "$root/contract-checked"
[[ $(wc -l <builds) == "$count" ]]
echo "$from $to" >"$root/migration-checked"
echo "$from" >applied
switches=$(wc -l <restarts)
refuse 'the drift check failed for a release with database changes.*#release-a-database-change'
grep -q 'Migrations: STALE' log
[[ -f $root/migration-checked && ! -e $root/failed && ! -L $root/staged ]]
echo "$to" >applied
bin/sync.sh --check
[[ -f $root/migration-checked && $(wc -l <restarts) == "$switches" ]]
# A failed switch goes back to the build that was running and keeps the record for the retry.
echo "$before" >fail-live
refuse Restoring
[[ $(cat running) == "$before" && $(realpath -e "$root/previous") == "$fallback" ]]
[[ -f $root/migration-checked && $(wc -l <restarts) == $((switches+2)) ]]
rm fail-live "$root/failed"
bin/sync.sh
[[ ! -e $root/migration-checked && $(realpath -e "$root/previous") == "$before" ]]
[[ $(git -C "$root/current" rev-parse HEAD:./drizzle) == "$to" ]]
rm applied
fallback=$before
before=$(realpath -e "$root/current")
# The later counts leave these switches out.
head -n "$switches" restarts >kept
mv kept restarts

# An unhealthy asset service rolls both services back. The legacy hold survives a retry.
echo unhealthy >"$endpoint"
commit unhealthy
touch fail-assets
refuse Restoring
check_alert failure
[[ $(realpath "$root/current") == "$before" && ! -e fail-assets ]]
echo "$(git -C api rev-parse HEAD) $legacy" >"$root/failed"
refuse 'holding a failed release'
[[ $(wc -l <restarts) == 16 && $(cat running) == "$before" ]]

# A killed update left its own build selected. Restore the one before it offline.
abandoned=$(mktemp -d "$(realpath "$root")/release.XXXXXXXX")
cp -R bootstrap "$abandoned/api"
ln -sT "$abandoned" "$root/staged"
ln -sT "$before" "$root/pending"
ln -sfnT "$abandoned/api/apps/api" "$root/current"
mv api offline
if bin/sync.sh >log 2>&1; then exit 1; fi
mv offline api
[[ $(cat running) == "$before" && $(realpath -e "$root/current") == "$before" ]]
[[ ! -L $root/pending && ! -L $root/staged && ! -d $abandoned && -f $root/failed ]]
[[ $(realpath -e "$root/previous") == "$fallback" && $(wc -l <restarts) == 17 ]]

git -C api commit -q --allow-empty -m retry
bin/sync.sh
[[ $(wc -l <restarts) == 18 && ! -e $root/failed ]]
[[ $(realpath -e "$root/previous") == "$before" && ! -d $fallback ]]

# A checked web change keeps the deployed identity and rollback target. Dry
# runs, red CI, failed health and a race with main cannot cache a comparison.
mkdir -p "$web"
echo red >"$web/style.css"
commit style
active=$(realpath -e "$root/current")
served=$(git -C "$active" rev-parse HEAD)
count=$(wc -l <builds)
echo keep >"$root/contract-checked"
CI_RESULT=failure refuse 'no successful main CI'
# Even matching partial tree listings cannot prove that a skip is safe.
export real_git
real_git=$(command -v git)
cat >bin/git <<'SH'
#!/bin/sh
if [ "$1" = clone ] && [ -f "$HOME/move-clone" ]; then
  "$real_git" -C "$HOME/api" commit -q --allow-empty -m moved
fi
if [ "${3:-}" = ls-tree ]; then printf 'partial\0'; exit 1; fi
exec "$real_git" "$@"
SH
chmod +x bin/git
refuse 'cannot compare backend inputs'
touch move-clone
refuse 'API moved during checkout'
check_alert wait
rm bin/git move-clone
touch fail-assets
if bin/sync.sh >log 2>&1; then exit 1; fi
[[ ! -e fail-assets ]]
git -C api rev-parse HEAD >pinned
touch move-live
refuse 'main moved'
check_alert wait
rm move-live pinned
bin/sync.sh --check
[[ ! -e $root/observed ]]
bin/sync.sh
[[ $(cat "$root/observed") == "$(git -C api rev-parse HEAD) $served built" ]]
bin/sync.sh | grep 'Already checked main'
[[ $(cat "$root/verified") == "$served built" && $(cat "$active/.next/lcb-dev-build") == "built $served hash" ]]
[[ $(cat running) == "$active" && $(realpath "$root/current") == "$active" ]]
[[ $(realpath "$root/previous") == "$before" && $(cat "$root/contract-checked") == keep ]]
[[ $(wc -l <builds) == "$count" && $(wc -l <restarts) == 18 && ! -L $root/staged ]]

# A comparison for another build or a stale verified receipt cannot skip.
echo "$(git -C api rev-parse HEAD) $served other" >"$root/observed"
CI_RESULT=failure refuse 'no successful main CI'
bin/sync.sh
echo "$served other" >"$root/verified"
touch fail-build
refuse 'build failed'
rm fail-build
echo "$served built" >"$root/verified"

[[ $(find -H "$root" -maxdepth 1 -type d -name 'release.*' | wc -l) == 2 ]]

# A link to another folder of a release, such as an old build with its API at the root, still
# keeps that release, even when its api/ alone has moved elsewhere. The updater cleans up around
# it, then stops if it is the running build.
for state in 'previous here api' 'previous moved api' 'previous moved api/apps/api' \
  'current here api' 'current moved api'; do
  read -r link place folder <<<"$state"
  target=$(realpath -e "$root/$link")
  release=${target%/api/apps/api}
  if [[ $place == moved ]]; then
    mv -T "$release/api" "$sandbox/moved"
    ln -sT "$sandbox/moved" "$release/api"
  fi
  mkdir -p "$root/release.leftover/api"
  ln -sfnT "$release/$folder" "$root/$link"
  ln -sT "$root/release.leftover" "$root/staged"
  if [[ $link == current ]]; then
    refuse "current must point to a build's apps/api"
  else
    bin/sync.sh | grep 'Already checked main'
  fi
  [[ -d $target && ! -e $root/release.leftover && ! -L $root/staged ]]
  if [[ $place == moved ]]; then
    rm "$release/api"
    mv -T "$sandbox/moved" "$release/api"
  fi
  ln -sfnT "$target" "$root/$link"
done
[[ $(wc -l <restarts) == 18 && $(cat running) == "$active" ]]
fi

if [[ $part == skips || $part == holds ]]; then
  # Start from a checked release with another build behind it, and count the earlier restarts.
  printf 'earlier\n%.0s' {1..17} >restarts
  before=$(realpath -e "$root/current")
  mkdir -p "$web" api/docs
  echo start >"$web/start.tsx"
  echo start >api/docs/architecture.md
  commit start
  bin/sync.sh
fi

deploy_once() {
  local old revision builds restarts
  old=$(realpath -e "$root/current")
  revision=$(git -C api rev-parse HEAD)
  builds=$(wc -l <builds)
  restarts=$(wc -l <restarts)
  bin/sync.sh
  [[ $(wc -l <builds) == $((builds+1)) && $(tail -1 builds) == "$revision" ]]
  [[ $(wc -l <restarts) == $((restarts+1)) && $(realpath -e "$root/previous") == "$old" ]]
  [[ $(cat "$root/verified") == "$revision built" && $(git -C "$root/current" rev-parse HEAD) == "$revision" ]]
}

if runs skips; then
# Documentation alone and together with web changes keeps both releases intact.
active=$(realpath -e "$root/current")
served=$(git -C "$active" rev-parse HEAD)
count=$(wc -l <builds)
for file in README.md AGENTS.md CLAUDE.md GLOSSARY.md deploy/dev/README.md docs/architecture.md \
  docs/agents/local-dev.md docs/research/Notes_1.md .agents/skills/verify-localcardboard/SKILL.md \
  .agents/skills/verify-search-fallback/SKILL.md .agents/skills/verify-localcardboard/features/search.md \
  .agents/skills/linear/SKILL.md .agents/skills/linear/agents/openai.yaml; do
  mkdir -p "api/$(dirname "$file")"
  echo prose >"api/$file"
done
commit docs
touch fail-assets
if bin/sync.sh >log 2>&1; then exit 1; fi
[[ ! -e fail-assets && $(cat "$root/observed") != "$(git -C api rev-parse HEAD) $served built" ]]
bin/sync.sh
[[ $(cat "$root/observed") == "$(git -C api rev-parse HEAD) $served built" ]]
[[ $(wc -l <builds) == "$count" && $(wc -l <restarts) == 18 ]]
echo more >>api/README.md
mkdir -p "$web"
echo page >"$web/page.tsx"
commit page
bin/sync.sh
[[ $(cat "$root/observed") == "$(git -C api rev-parse HEAD) $served built" ]]
[[ $(cat "$root/verified") == "$served built" && $(cat running) == "$active" ]]
[[ $(realpath -e "$root/previous") == "$before" && $(realpath -e "$root/current") == "$active" ]]
[[ $(wc -l <builds) == "$count" && $(wc -l <restarts) == 18 ]]
echo new >"$endpoint"
commit missed
echo update >>api/README.md
commit docs
deploy_once
[[ $(cat "$root/current/src/endpoint.ts") == new ]]
echo newer >"$endpoint"
commit missed
echo blue >"$web/style.css"
commit style
deploy_once
[[ $(cat "$root/current/src/endpoint.ts") == newer ]]
git -C api mv apps/api/src/endpoint.ts apps/web/app/moved.ts
commit moved
echo green >"$web/style.css"
commit style
deploy_once
[[ ! -e $root/current/src/endpoint.ts ]]
echo mixed >"$endpoint"
echo mixed >>api/README.md
echo purple >"$web/style.css"
commit mixed
deploy_once

for file in bun.lock apps/web/package.json tsconfig.json apps/web/unknown packages/contracts/index.ts \
  docs/api/README.md docs/api/card-trip.ts docs/agents/nested/unknown.md docs/research/run.sh unknown.md \
  .agents/skills/linear/unknown.md .agents/skills/linear/check.sh; do
  mkdir -p "api/$(dirname "$file")"
  echo changed >"api/$file"
  commit "$file"
  deploy_once
done
chmod +x api/README.md
commit executable-doc
deploy_once
ln -sfT README.md api/AGENTS.md
commit symlink
deploy_once
chmod +x "$endpoint"
commit executable
deploy_once
fi

if runs holds; then
# Failed asset health rolls back. No prose or web edit or revert can
# promote the same failed backend, even with a legacy hold outside clone depth.
active=$(realpath -e "$root/current")
receipt=$(cat "$root/verified")
echo broken >"$endpoint"
commit broken
touch fail-assets
refuse Restoring
held=$(git -C api rev-parse HEAD)
[[ $(cat "$root/failed") == "$held" && $(cat running) == "$active" ]]
count=$(wc -l <builds)
switches=$(wc -l <restarts)
echo change >>api/docs/architecture.md
commit docs
refuse 'holding a failed release'
echo orange >"$web/style.css"
commit style
refuse 'holding a failed release'
echo "$legacy" >"$root/failed"
refuse 'cannot compare the failed release'
[[ $(cat "$root/failed") == "$legacy" ]]
echo "$held $legacy" >"$root/failed"
git -C api restore --source="$held" apps/web docs/architecture.md
commit revert
refuse 'holding a failed release'
[[ $(cat "$root/failed") == "$held $legacy" && $(cat "$root/verified") == "$receipt" ]]
[[ $(wc -l <builds) == "$count" && $(wc -l <restarts) == "$switches" ]]
[[ ! -L $root/staged && ! -L $root/pending ]]
echo fixed >"$endpoint"
commit repair
deploy_once
[[ ! -e $root/failed && $(cat "$root/current/src/endpoint.ts") == fixed ]]

# An operator can retry the same inputs after a web change.
echo retry >"$endpoint"
commit retry
touch fail-restart
refuse Restoring
echo black >"$web/style.css"
commit style
refuse 'holding a failed release'
rm "$root/failed"
deploy_once

# Refresh the search daemon from the release being served, on every normal run.
mkdir -p api/deploy/dev
cat >api/deploy/dev/search.sh <<'SH'
#!/bin/sh
revision=$(git -C "$(dirname "$0")" rev-parse HEAD)
printf '%s\n' "$revision" >>"$HOME/refreshes"
if [ -f "$HOME/fail-search" ]; then
  IFS= read -r failed <"$HOME/fail-search" || failed=
  [ "$failed" != "$revision" ]
fi
SH
chmod +x api/deploy/dev/search.sh
commit search
: >refreshes
deploy_once
[[ ! -s refreshes ]]
touch search-on
bin/sync.sh | grep 'Already serving'
bin/sync.sh --check
served=$(git -C api rev-parse HEAD)
[[ $(cat refreshes) == "$served" ]]
# Saved data still reaches the daemon while an update waits. The next full run reports a failure.
echo waiting >"$endpoint"
commit waiting
CI_STATUS=in_progress refuse 'no successful main CI'
[[ $(wc -l <refreshes) == 2 ]]
echo "$served" >fail-search
CI_STATUS=in_progress refuse 'no successful main CI'
check_alert wait
# A failing refresh cannot hold back the release that fixes it.
: >refreshes
deploy_once
[[ $(xargs <refreshes) == "$served $(git -C api rev-parse HEAD)" ]]
git -C api rev-parse HEAD >fail-search
refuse 'the search daemon refresh failed'
check_alert failure
echo black-tie >"$web/style.css"
commit style
refuse 'the search daemon refresh failed'
[[ $(cat "$root/observed") == "$(git -C api rev-parse HEAD) $(cat fail-search) built" ]]
refuse 'the search daemon refresh failed'
grep -q 'Already checked main' log
rm fail-search search-on

# Hand off a real automatic upgrade only from a normal, CI-approved run.
rm "$root/guard.sh"
cp "$here/guard.sh" "$root/"
cp "$here"/{sync.sh,tell.sh,check.sh,check.mjs,lcb-dev-sync.*} api/deploy/dev/
commit updater
CI_STATUS=in_progress refuse deferred
CI_RESULT=failure refuse 'no successful main CI'
bin/sync.sh --check
[[ ! -e $root/updater-pending ]]
refuse 'Queued updater'
check_alert wait
[[ ! -L $root/staged && $(cat "$root/updater-pending/revision") == "$(git -C api rev-parse HEAD)" ]]
cmp api/deploy/dev/sync.sh "$root/updater-pending/sync.sh"
refuse 'updater installation pending'
check_alert wait
fi
if [[ $part != all ]]; then
  echo "Passed the $part checks."
  exit 0
fi
echo 'Passed web and documentation skips, search refreshes, immediate alerts, missed and mixed changes, CI, contract, migration, build, moving main, dry run, rollback, holds, recovery, retry and retention checks.'
