#!/usr/bin/env bash
set -euo pipefail
root="$HOME/.local/share/localcardboard/dev"
read -rp 'Reviewed running tree: ' from
read -rp 'Migrated proposed tree: ' to
exec 9>>"$root/sync.lock"
flock -n 9 || { echo 'An update is running' >&2; exit 1; }
[[ ! -L "$root/pending" && ! -L "$root/staged" ]] || { echo 'Resolve the interrupted update first' >&2; exit 1; }
for id in "$from" "$to"; do [[ "$id" =~ ^[0-9a-f]{40}$ ]] || exit 1; done
[[ "$from" != "$to" ]] || exit 1
[[ "$from" == "$(git -C "$root/current" rev-parse HEAD:./drizzle)" ]] || exit 1
record=$(mktemp "$root/approval.XXXXXXXX")
trap 'rm -f -- "$record"' EXIT
printf '%s %s\n' "$from" "$to" >"$record"
mv -Tf "$record" "$root/migration-checked"
exec 9>&-
systemctl --user start lcb-dev-sync.service
