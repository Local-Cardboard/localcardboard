#!/usr/bin/env bash
set -euo pipefail
root="$HOME/.local/share/localcardboard/dev"
read -rp 'Reviewed running blob: ' from
read -rp 'Reviewed proposed blob: ' to
exec 9>>"$root/sync.lock"
flock -n 9 || { echo 'An update is running' >&2; exit 1; }
[[ ! -L "$root/pending" && ! -L "$root/staged" ]] || { echo 'Resolve the interrupted update first' >&2; exit 1; }
for id in "$from" "$to"; do
  [[ "$id" =~ ^[0-9a-f]{40}$ && $(git cat-file -t "$id") == blob ]] || exit 1
done
[[ "$from" != "$to" ]] || exit 1
[[ "$from" == "$(git -C "$root/current" rev-parse HEAD:docs/api/contract.ts)" ]] || exit 1
[[ "$to" == "$(git rev-parse origin/main:docs/api/contract.ts)" ]] || exit 1
record=$(mktemp "$root/approval.XXXXXXXX")
trap 'rm -f -- "$record"' EXIT
printf '%s %s\n' "$from" "$to" >"$record"
mv -Tf "$record" "$root/contract-checked"
exec 9>&-
systemctl --user start lcb-dev-sync.service
