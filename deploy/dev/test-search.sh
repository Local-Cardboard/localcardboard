#!/usr/bin/env bash
# Real Git and files, with stand-ins for the API, builds, database and user services.
# Name a part (publishing, rebuilds or recovery) to run it alone, as the API tests do.
set -euo pipefail
part=${1:-all}
[[ $part =~ ^(all|publishing|rebuilds|recovery)$ ]] || { echo "Unknown part $part"; exit 2; }
runs() { [[ $part == all || $part == "$1" ]]; }
here=$(cd "$(dirname "$0")" && pwd -P)
sandbox=$(mktemp -d)
trap 'rm -rf -- "$sandbox"' EXIT
export HOME="$sandbox" PATH="$sandbox/bin:$PATH" GIT_CONFIG_NOSYSTEM=1 SEARCH_HEALTH_WAIT=0
export GIT_CONFIG_GLOBAL="$sandbox/.gitconfig"
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
dir="$HOME/.local/share/localcardboard/search"
mkdir -p "$dir" "$HOME/bin" "$HOME/api/deploy/dev" "$HOME/api/apps/api/"{searchd,drizzle}
cp "$here/search.sh" "$HOME/api/deploy/dev/"
cd "$HOME"
git config --global user.email dev@example.invalid
git config --global user.name Test
git config --global maintenance.auto false
git init -qb main api
echo code >api/apps/api/searchd/main.rs
echo schema >api/apps/api/drizzle/schema
commit() { git -C api add . && git -C api commit -qm "$1"; }
commit base

# Files hold the state. status is what health reports, and publishing sets it to ok.
cat >bin/curl <<'SH'
#!/bin/sh
for last; do :; done
[ "$last" = http://127.0.0.1:3000/api/health ] && [ ! -f "$HOME/api-down" ] || exit 7
IFS= read -r st <"$HOME/status"
printf '{"checks":[{"name":"postgres","status":"ok"},{"name":"daemon","status":"%s"}]}' "$st"
SH
cat >bin/systemctl <<'SH'
#!/bin/sh
[ "$*" = '--user start lcb-searchd.service' ] || [ "$*" = '--user stop lcb-searchd.service' ] || exit 1
printf '%s\n' "$2" >>"$HOME/log"
SH
# Like Cargo with an older checkout, keep the last binary until it is cleaned.
cat >bin/cargo <<'SH'
#!/bin/sh
built="$CARGO_TARGET_DIR/release/lcb-search"
case $* in
  'clean --release --locked -p lcb-search --manifest-path searchd/Cargo.toml')
    echo clean >>"$HOME/log"
    rm -f "$built" ;;
  'build --release --locked --manifest-path searchd/Cargo.toml')
    echo build >>"$HOME/log"
    [ ! -f "$HOME/fail-build" ] || exit 1
    mkdir -p "${built%/*}"
    [ -f "$built" ] || cp searchd/main.rs "$built" ;;
  *) exit 1 ;;
esac
SH
cat >bin/node <<'SH'
#!/bin/sh
search="$HOME/.local/share/localcardboard/search"
[ "$1" = "--env-file=$HOME/.config/systemd/user/lcb-player-api.env" ] && [ "$2 $3" = '--import tsx' ] || exit 1
# Set but empty, or Node would read an old value from the private file.
[ "${LCB_SEARCH_SNAPSHOT-file}${LCB_SEARCH_STANDBY_SOCKET-file}" = '' ] || exit 1
[ -z "${DATABASE_URL:-}" ] && [ "$USER" = "$(id -un)" ] && [ "$LCB_SEARCH_SOCKET" = "$search/search.sock" ] || exit 1
tool=$4
shift 4
case $tool in
  src/db/search/closed-sql.ts) cat "$HOME/plan" ;;
  src/db/search-edits.ts)
    IFS= read -r d <"$HOME/data" || d=
    [ "$d" = "${1:-}" ] || echo stale >"$HOME/status"
    printf '%s\n' "$d" ;;
  src/tools/searchd-snapshot.ts)
    [ "$*" = "--binary $search/lcb-search --out $search/next.bin" ] || exit 1
    echo snapshot >>"$HOME/log"
    IFS= read -r bin_src <"$2"
    printf 'built by %s\n' "$bin_src" >"$search/next.bin" ;;
  src/db/publish-search.ts)
    [ "$*" = "--binary $search/lcb-search --out $search/search.lcb-snap.bin --socket $search/search.sock" ] || exit 1
    echo publish >>"$HOME/log"
    if [ -s "$HOME/busy" ]; then sed -i 1d "$HOME/busy"; exit 1; fi
    echo ok >"$HOME/status" ;;
  *) exit 1 ;;
esac
SH
chmod +x bin/*
echo plan >plan
echo unedited >data
: >busy
# Compare the steps taken, in order.
expect() {
  local result=0
  : >log
  api/deploy/dev/search.sh >out 2>&1 || result=$?
  [[ $result == "$1" && $(xargs <log) == "$2" ]] || { echo "Expected $1 [$2], got $result [$(xargs <log)]"; cat out; exit 1; }
}
full='stop clean build snapshot start publish'
snap_only='stop snapshot start publish'

echo ok >status
expect 0 "$full"
[[ $(cat "$dir/lcb-search") == code && $(cat "$dir/search.lcb-snap.bin") == 'built by code' ]]
expect 0 ''
if runs publishing; then
# Saved data only needs publishing. A busy or repeated import gets another try.
echo stale >status
expect 0 'start publish'
printf 'x\nx\n' >busy
echo stale >status
expect 0 'start publish start publish start publish'
echo failed >status
expect 0 'start publish'
# So does a direct SQL edit, though health was ok. A failed publish leaves it unseen.
echo ok >status
echo edited >data
printf 'x\nx\nx\n' >busy
expect 1 'start publish start publish start publish'
cmp <(echo unedited) "$dir/seen"
expect 0 'start publish'
cmp data "$dir/seen"
expect 0 ''
fi
if runs rebuilds; then
# A daemon source change rebuilds both binary and snapshot; drizzle and SQL-only changes skip
# cargo clean and cargo build and rebuild only the snapshot. Other code doesn't rebuild either.
echo newer >api/apps/api/searchd/main.rs
commit daemon
expect 0 "$full"
[[ $(cat "$dir/lcb-search") == newer ]]
echo newer >api/apps/api/drizzle/schema
commit schema
expect 0 "$snap_only"
[[ $(cat "$dir/lcb-search") == newer && $(cat "$dir/search.lcb-snap.bin") == 'built by newer' ]]
echo newer >plan
expect 0 "$snap_only"
[[ $(cat "$dir/search.lcb-snap.bin") == 'built by newer' ]]
# Upgrading from an older built receipt without built-daemon still skips cargo clean on SQL-only edits.
rm -f "$dir/built-daemon"
echo newer2 >plan
expect 0 "$snap_only"
echo newer >plan
expect 0 "$snap_only"
echo note >api/README.md
commit note
expect 0 ''
# A failed build leaves searches to Postgres and tries again next time.
echo broken >api/apps/api/searchd/main.rs
commit broken
touch fail-build
expect 1 'stop clean build'
[[ ! -e $dir/search.lcb-snap.bin ]] # An API restart cannot bring the old daemon back.
rm fail-build
expect 0 "$full"
fi
if [[ $part == recovery ]]; then
  # Start from the last build that rebuilds makes.
  echo broken >api/apps/api/searchd/main.rs
  commit broken
  echo newer >plan
  expect 0 "$full"
fi
if runs recovery; then
# A daemon that stays behind fails and rebuilds its snapshot until it works, even after going
# back to the last release that did, without repeating cargo clean/build when searchd didn't change.
echo again >plan
echo stale >status
for _ in 1 2; do
  printf 'x\nx\nx\n' >busy
  expect 1 "$snap_only start publish start publish"
  grep -q 'still stale' out
done
echo newer >plan
expect 0 "$snap_only"
# A publisher that is still writing finishes before a rebuild replaces its snapshot.
echo later >plan
exec 8>>"$dir/search.lcb-snap.bin.lock"
flock 8
{ sleep 0.5; echo stock >"$dir/search.lcb-snap.bin"; } &
exec 8>&-
expect 0 "$snap_only"
wait
[[ $(cat "$dir/search.lcb-snap.bin") == 'built by broken' ]]
# Leave the daemon alone when the API doesn't use it or doesn't answer.
echo unused >status
echo other >plan
expect 0 ''
touch api-down
expect 1 ''
grep -q 'did not report' out
fi
echo 'Search refresh tests passed.'
