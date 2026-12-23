#!/usr/bin/env bash
# Runs the real deploy/dev/sync.sh and the shell blocks of docs/agents/local-dev.md through cases
# where they break a law they should keep. Prints one line for each case: its name, kept or
# broken, and what was left. Exits 1 if a case never reaches the state it is about.
#   updater-alerts.sh <case> ...
set -euo pipefail
# shellcheck source=../updater-sandbox.sh disable=SC1091
source "$(dirname "$0")/../updater-sandbox.sh"

say() {
  local name=$1 kept=$2
  shift 2
  printf '%s\t%s\t%s\n' "$name" "$kept" "$*"
}
# Main gains M2, which adds migration b. It is applied and recorded as the guide says.
offer_change() {
  migration 20260201000000_b
  backend M2
  T=$(tree)
}
apply_and_record() {
  guide Migrate "$F" "$T" >block.log 2>&1 || { cat block.log >&2; exit 1; }
  must test "$(applied)" == a,b
  record "$F" "$T"
}

# A branch's db:migrate takes no lock. Here it runs during the last question about CI, which
# comes after the drift check.
moved_history() {
  offer_change
  apply_and_record
  cp -R api branch
  mkdir branch/apps/api/drizzle/20260301000000_branch
  echo branch >branch/apps/api/drizzle/20260301000000_branch/migration.sql
  mv bin/gh bin/gh.real
  cat >bin/gh <<'SH'
#!/bin/bash
if [[ -f $HOME/asked && ! -f $HOME/moved ]]; then
  touch "$HOME/moved"
  (cd "$HOME/branch/apps/api" && node src/db/migrate.ts) >&2
fi
touch "$HOME/asked"
exec "$HOME/bin/gh.real" "$@"
SH
  chmod +x bin/gh
  local status=0 kept=kept
  sync || status=$?
  must test -f moved
  if [[ $(running) == M2 && $(applied) != a,b ]]; then kept=broken; fi
  say moved-history "$kept" "exit $status, running $(running) on $(applied)"
}

# R1 is tried on the new schema and recorded. Then the guide's manual rollback goes to R0,
# which has the same drizzle folder.
another_build() {
  offer_change
  apply_and_record
  must test "$(running)" == R1
  guide 'Manual rollback' </dev/null >block.log 2>&1
  must test "$(running)" == R0
  local status=0 kept=kept
  sync || status=$?
  if [[ $(running) == M2 && $(link previous) == R0 ]]; then kept=broken; fi
  say another-build "$kept" "exit $status, running $(running), to go back to: $(link previous)"
}

# Another run holds the lock while the guide's migrate block waits for it, and main replaces
# migration b with c. The wait is the block's only `flock -w`.
migrate_after_wait() {
  offer_change
  cat >bin/flock <<'SH'
#!/bin/bash
if [[ $1 == -w ]]; then
  cd "$HOME/api" || exit
  git rm -rqf apps/api/drizzle/20260201000000_b
  mkdir -p apps/api/drizzle/20260202000000_c
  echo c >apps/api/drizzle/20260202000000_c/migration.sql
  git add . && git commit -qm M3
fi
exec /usr/bin/flock "$@"
SH
  chmod +x bin/flock
  local status=0 kept=kept
  guide Migrate "$F" "$T" >block.log 2>&1 || status=$?
  must test "$(git -C api log -1 --format=%s)" == M3
  if [[ $(applied) == *b* ]]; then kept=broken; fi
  say migrate-after-wait "$kept" "block exit $status, applied $(applied), main has a,c"
}

# Something left in the folder can't undo a release that has passed its live check.
folder_as_record() {
  mkdir "$root/migration-checked"
  backend M2
  sync || true
  local kept=broken
  if [[ $(running) == M2 ]]; then kept=kept; fi
  say folder-as-record "$kept" "running $(running), held $(held)"
}

for case in "$@"; do
  restore start
  "${case//-/_}"
done
