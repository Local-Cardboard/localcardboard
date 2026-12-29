#!/usr/bin/env bash
set -euo pipefail
if (( $# > 1 )) || { (( $# == 1 )) && [[ $1 != --retry-vacuum ]]; }; then
  echo "Usage: $0 [--retry-vacuum]" >&2
  exit 2
fi
umask 077
root="$HOME/.local/share/localcardboard/dev"
read -rp 'Reviewed running tree: ' from
read -rp 'Reviewed proposed tree: ' to
dir=$(mktemp -d)
trap 'rm -rf -- "$dir"' EXIT
git clone -q --depth 1 --branch main https://github.com/Local-Cardboard/localcardboard.git "$dir/api"
cd "$dir/api/apps/api"
exec 9>>"$root/sync.lock"
flock -w 300 9
[[ ! -L "$root/pending" && ! -L "$root/staged" ]] || { echo 'Resolve the interrupted update first' >&2; exit 1; }
[[ "$from" == "$(git -C "$root/current" rev-parse HEAD:./drizzle)" ]] || { echo 'The running tree changed' >&2; exit 1; }
[[ "$to" == "$(git rev-parse HEAD:./drizzle)" ]] || { echo 'The proposed tree changed' >&2; exit 1; }
"$root/bin/sync.sh" --check-main "$(git rev-parse HEAD)"
bun install --frozen-lockfile
tool() {
  env -i HOME="$HOME" PATH="$PATH" USER="$(id -un)" LCB_SEARCH_SOCKET='' \
    node --env-file="$HOME/.config/systemd/user/lcb-player-api.env" --import tsx "$@"
}
# It exits 1 because this clone has no build. Read only its migration line.
status=0
drift=$(tool src/tools/dev-drift.ts --no-fetch) || status=$?
(( status <= 1 )) || exit "$status"
history=$(sed -n 's/^Migrations: //p' <<<"$drift")
[[ $history != *$'\n'* ]] || exit 1
echo "Migrations: $history"
[[ "$history" == 'STALE '* || "$history" == 'OK '* ]] || { echo 'Stopped before migrating' >&2; exit 1; }
tool src/db/migrate.ts "$@"
cd "$root/current"
"$root/bin/check.sh" http://127.0.0.1:3000
echo 'Migrated. The running API still passes its checks.'
