#!/usr/bin/env bash
# Keep the dev search daemon on this release and the latest saved data.
# sync.sh runs the copy in the release it serves while it holds the update lock.
# Every step can be repeated. A run stopped at any line leaves the next one to finish.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../../apps/api"
dir="$HOME/.local/share/localcardboard/search"
snapshot=$dir/search.lcb-snap.bin
socket=$dir/search.sock
unit=lcb-searchd.service

stop() { echo "Search refresh stopped: $*" >&2; exit 1; }

# Read the database address from the API's private file. Never print it.
# An address without a user name connects as USER, as it does for the API.
# Empty settings override old ones in that file, which search.conf keeps from the API.
tool() {
  env -i HOME="$HOME" PATH="$PATH" USER="$(id -un)" LCB_SEARCH_SOCKET="$socket" \
    LCB_SEARCH_SNAPSHOT='' LCB_SEARCH_STANDBY_SOCKET='' \
    node --env-file="$HOME/.config/systemd/user/lcb-player-api.env" --import tsx "$@"
}

daemon_status() {
  curl -qfsS --max-time 8 --noproxy '*' --retry 5 --retry-connrefused --retry-delay 1 \
    http://127.0.0.1:3000/api/health | jq -er '.checks[] | select(.name == "daemon").status'
}

# Stop the old daemon first. Its answers may not match this release, and health can tell only
# when the release changed the daemon's messages (MESSAGES).
# Postgres answers until the new one is published, even if the build fails.
rebuild() {
  local rebuild_binary=$1
  # Wait for a publisher that is still writing. It would put the old snapshot back.
  exec 8>>"$snapshot.lock"
  flock 8
  # Without these, going back rebuilds and an API restart cannot bring the old daemon back.
  rm -f "$dir/built" "$snapshot"
  systemctl --user stop "$unit"
  if [[ $rebuild_binary == yes ]]; then
    rm -f "$dir/built-daemon" "$dir/lcb-search"
    # Cargo compares file times, so going back to an older checkout would keep the newer binary.
    export CARGO_TARGET_DIR="$dir/target"
    cargo clean --release --locked -p lcb-search --manifest-path searchd/Cargo.toml
    cargo build --release --locked --manifest-path searchd/Cargo.toml
    install -m 700 "$dir/target/release/lcb-search" "$dir/lcb-search"
    echo "$daemon_hash" >"$dir/built-daemon.next"
    mv -Tf "$dir/built-daemon.next" "$dir/built-daemon"
  fi
  tool src/tools/searchd-snapshot.ts --binary "$dir/lcb-search" --out "$dir/next.bin"
  mv -Tf "$dir/next.bin" "$snapshot"
  exec 8>&-
}

status=$(daemon_status) || stop 'the API did not report its search daemon'
if [[ $status == unused ]]; then
  echo 'The API searches Postgres alone. Left the search daemon alone.'
  exit 0
fi

# The daemon's code, the queries that fill its snapshot and the tables they read.
# A change to any of them can alter answers without a new search revision.
# Keep the Rust binary hash separate from SQL/drizzle inputs so SQL-only releases rebuild only
# the snapshot instead of running cargo clean and a full LTO rebuild.
plan=$(tool src/db/search/closed-sql.ts)
plan=$(git hash-object --stdin <<<"$plan")
daemon_hash=$(git rev-parse HEAD:./searchd)
inputs="$daemon_hash $(git rev-parse HEAD:./drizzle) $plan"
# Direct SQL edits leave no search revision, so record one whenever the data changed. Save what we
# saw only once it is served, or a failed run would hide an edit from the next.
seen=$(cat "$dir/seen" 2>/dev/null) || seen=
now=$(tool src/db/search-edits.ts "$seen")
built_daemon=$(cat "$dir/built-daemon" 2>/dev/null) || built_daemon=
if [[ -z $built_daemon && -f $dir/built ]]; then
  read -r built_daemon _ <"$dir/built" || built_daemon=
fi
if [[ ! -x $dir/lcb-search || $built_daemon != "$daemon_hash" ]]; then
  echo 'Rebuilding the search daemon for this release.'
  rebuild yes
elif [[ ! -f $dir/built || $(cat "$dir/built") != "$inputs" ]]; then
  echo 'Rebuilding the search snapshot for this release.'
  rebuild no
elif [[ $status == ok && $now == "$seen" ]]; then
  echo 'The search daemon is up to date.'
  exit 0
fi

# An import can hold the publication lock or save again while we publish.
for _ in 1 2 3; do
  systemctl --user start "$unit"
  tool src/db/publish-search.ts --binary "$dir/lcb-search" --out "$snapshot" --socket "$socket" || true
  sleep "${SEARCH_HEALTH_WAIT:-6}" # The API keeps each health answer for 5 seconds.
  status=$(daemon_status) || status=unknown
  if [[ $status == ok ]]; then
    echo "$daemon_hash" >"$dir/built-daemon.next"
    mv -Tf "$dir/built-daemon.next" "$dir/built-daemon"
    echo "$inputs" >"$dir/built.next"
    mv -Tf "$dir/built.next" "$dir/built"
    echo "$now" >"$dir/seen.next"
    mv -Tf "$dir/seen.next" "$dir/seen"
    echo 'The search daemon serves the latest data.'
    exit 0
  fi
done
stop "the search daemon is still $status after publishing"
