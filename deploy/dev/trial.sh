#!/usr/bin/env bash
set -euo pipefail
V=apps/api/src/tools/lcb-verify.sh
# Run from a disposable clone. The operator can inspect the old API there until cleanup.
current="$HOME/.local/share/localcardboard/dev/current"
changes=$(git status --porcelain)
[[ -z $changes && ! apps/api -ef $current ]] || { echo 'Use a separate clean clone' >&2; exit 1; }
running=$(git -C "$current" rev-parse HEAD)
$V launch
git switch --detach "$running"
bun install --frozen-lockfile
$V web prod
