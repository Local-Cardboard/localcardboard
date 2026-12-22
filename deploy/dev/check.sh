#!/usr/bin/env bash
# Exercise the same read-only requests on a candidate and on the dev service.
set -euo pipefail

base=${1:?expected a dev origin or --candidate}
if [[ $base == --candidate ]]; then
  base=http://127.0.0.1:3099
  next=node_modules/next/dist/bin/next
  if [[ ! -f $next ]]; then next="$(git rev-parse --show-toplevel)/$next"; fi
  # A candidate runs without the service's settings. Look places up where the service does.
  LCB_PHOTON_URL=http://127.0.0.1:2322 node "$next" start -H 127.0.0.1 -p 3099 &
  pid=$!
  trap 'kill "$pid" 2>/dev/null || true; wait "$pid" || true' EXIT
fi

# Postgres answers searches while the daemon waits for new data. search.sh reports a daemon
# that stays behind.
curl -qfsS --max-time 8 --noproxy '*' --retry 6 --retry-delay 1 --retry-connrefused \
  "$base/api/health" | jq -se 'length == 1 and (.[0] | .ok == true or .searches == "postgres")' >/dev/null
if [[ -n ${pid:-} ]]; then
  ss -Hltnp 'src 127.0.0.1:3099' | grep -F "pid=$pid," >/dev/null
fi
node "$(dirname "$0")/check.mjs" "$base"
