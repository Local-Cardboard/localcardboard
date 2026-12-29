#!/usr/bin/env bash
set -euo pipefail
read -rp 'Running blob (from): ' from
read -rp 'Proposed blob (to): ' to
[[ "$from" != "$to" ]] || { echo 'Expected two different blob IDs' >&2; exit 1; }
dir=$(mktemp -d)
trap 'rm -rf -- "$dir"' EXIT
for id in "$from" "$to"; do
  [[ "$id" =~ ^[0-9a-f]{40}$ && $(git cat-file -t "$id") == blob ]] || exit 1
  mkdir "$dir/$id"
  git cat-file blob "$id" >"$dir/$id/contract.ts"
  node_modules/.bin/tsc --ignoreConfig --declaration --emitDeclarationOnly --removeComments \
    --skipLibCheck --outDir "$dir/$id" "$dir/$id/contract.ts"
done
git diff "$from" "$to"
if diff -u "$dir/$from/contract.d.ts" "$dir/$to/contract.d.ts"; then
  echo 'Declarations match'
else
  status=$?
  if (( status != 1 )); then echo 'Comparison failed' >&2; exit "$status"; fi
  echo 'Declarations differ'
fi
