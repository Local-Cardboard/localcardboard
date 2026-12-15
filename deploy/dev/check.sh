#!/usr/bin/env bash
# Exercise the same read-only requests on a candidate and on the dev service.
set -euo pipefail

base=${1:?expected a dev origin or --candidate}
if [[ $base == --candidate ]]; then
  base=http://127.0.0.1:3099
  node node_modules/next/dist/bin/next start -H 127.0.0.1 -p 3099 &
  pid=$!
  trap 'kill "$pid" 2>/dev/null || true; wait "$pid" || true' EXIT
fi

read_json() {
  curl -qfsS --max-time 8 --noproxy '*' "$@"
}
lookup() {
  read_json -H 'Content-Type: application/json' --data "$1" "$base/api/places"
}

read_json --retry 6 --retry-delay 1 --retry-connrefused "$base/api/health" | jq -e '.ok == true' >/dev/null
if [[ -n ${pid:-} ]]; then
  ss -Hltnp 'src 127.0.0.1:3099' | grep -F "pid=$pid," >/dev/null
fi

point=$(lookup '{"q":"Tulsa, OK"}' | jq -er '
  select(.ok and (.places | length == 1)) | .places[0] |
  select(.name == "Tulsa" and .state == "OK" and .kind == "city") |
  select((.lat|type) == "number" and (.lng|type) == "number") | "\(.lat),\(.lng)"')
lookup '{"q":"00601"}' | jq -e '.ok and .places[0].kind == "zip" and .places[0].name == "00601" and .places[0].state == null' >/dev/null
lookup '{"q":"Zzyzx"}' | jq -e '.ok and .places == []' >/dev/null
lookup '{"q":"???"}' | jq -e '.ok == false and .refusal == "unreadable-place" and (.message | length > 0)' >/dev/null
read_json "$base/api/shops?place=$point&miles=25" | jq -e '
  .ok and (.shops | length > 0) and
  ([.shops[].distanceMiles] | . == sort and all(type == "number" and . >= 0 and . <= 25))' >/dev/null
echo 'Health, city, ZIP, missing place, refusal and nearby shops passed.'
