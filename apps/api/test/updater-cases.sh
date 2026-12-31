#!/usr/bin/env bash
# Runs the real deploy/dev/sync.sh and its rollout scripts where the two
# meet an operator, a branch or a stop at a bad moment. Exits 1 if a case breaks its law or never
# reaches the state it is about. What each case is for is in dev-sync.test.ts.
#   updater-cases.sh <case> ...
set -euo pipefail
# shellcheck source=updater-sandbox.sh disable=SC1091
source "$(dirname "$0")/updater-sandbox.sh"

broken=0
law() {
  local name=$1 kept=$2
  shift 2
  echo "$name $kept: $*"
  if [[ $kept != kept ]]; then broken=1; fi
}
# Main gains M2, which adds migration b. It is applied and recorded by the operator.
offer_change() {
  migration 20260201000000_b
  backend M2
  T=$(tree)
}
apply_and_record() {
  operator migrate "$F" "$T" >block.log 2>&1 || { cat block.log >&2; exit 1; }
  must test "$(applied)" == a,b
  record "$F" "$T"
}
# The approval scripts start the service.
starts_updater() {
  sed -i 's#^  \*) exit 1 ;;#  "--user start lcb-dev-sync.service") cd "$HOME"; exec bin/sync.sh >log 2>\&1 ;;\n&#' bin/systemctl
}
# Runs the updater and kills it right after this mv.
killed_after_mv() {
  cat >bin/mv <<SH
#!/bin/sh
/usr/bin/mv "\$@" || exit
if [ "\$*" = '$*' ]; then kill -s KILL "\$PPID"; fi
SH
  chmod +x bin/mv
  bash -c 'bin/sync.sh >log 2>&1; exit' 2>/dev/null || true
  rm bin/mv
}

# A branch's db:migrate takes no lock. Here it runs during the last question about CI.
moved_history() {
  offer_change
  apply_and_record
  cp -R api branch
  mkdir branch/apps/api/drizzle/20260301000000_branch
  echo branch >branch/apps/api/drizzle/20260301000000_branch/migration.sql
  mv bin/gh bin/gh.real
  cat >bin/gh <<'SH'
#!/bin/sh
if [ -f "$HOME/asked" ] && [ ! -f "$HOME/moved" ]; then
  : >"$HOME/moved"
  (cd "$HOME/branch/apps/api" && node src/db/migrate.ts) >&2
fi
: >"$HOME/asked"
exec "$HOME/bin/gh.real" "$@"
SH
  chmod +x bin/gh
  local status=0 kept=kept
  sync || status=$?
  must test -f moved
  must test "$(applied)" == a,b,branch
  if [[ $status == 0 || $(running) != R1 || $(has migration-checked) != yes ]]; then kept=broken; fi
  law moved-history "$kept" "exit $status, running $(running) on $(applied)"
}

# R1 is tried on the new schema and recorded. Then the manual rollback goes to R0,
# which has the same drizzle folder.
another_build() {
  offer_change
  apply_and_record
  must test "$(running)" == R1
  operator rollback </dev/null >block.log 2>&1
  must test "$(running)" == R0
  local status=0 kept=kept
  sync || status=$?
  if [[ $status == 0 || $(running) != R0 ]] || ! grep -q 'database changes need' log; then kept=broken; fi
  # Once R0 is tried and recorded, M2 goes out over it.
  record "$F" "$T"
  sync || kept=broken
  if [[ $(running) != M2 || $(link previous) != R0 ]]; then kept=broken; fi
  law another-build "$kept" "exit $status, running $(running), to go back to: $(link previous)"
}

# Another run holds the lock while the migrate block waits for it, and main replaces
# migration b with c. The wait is the block's only `flock -w`.
migrate_after_wait() {
  offer_change
  cat >bin/flock <<'SH'
#!/bin/sh
if [ "$1" = -w ]; then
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
  operator migrate "$F" "$T" >block.log 2>&1 || status=$?
  must test "$(git -C api log -1 --format=%s)" == M3
  if [[ $status == 0 || $(applied) != a ]]; then kept=broken; fi
  law migrate-after-wait "$kept" "block exit $status, applied $(applied), main has a,c"
}

# The updater is killed right after `current` moves to C. The build to go back to is still R1.
unfinished_update() {
  starts_updater
  backend C
  killed_after_mv -Tf current.next current
  must test "$(link pending)" == R1
  realpath -e "$root/current" >running # the services start from current
  must test "$(running)" == C
  offer_change
  local kept=kept at left
  left=$(ls -l "$root")
  if operator rollback </dev/null >block.log 2>&1; then kept=broken; fi
  for at in migrate approve-migration approve-contract; do
    if operator "$at" "$F" "$T" >block.log 2>&1; then kept=broken; fi
    grep -q 'Resolve the interrupted update first' block.log || kept=broken
  done
  must test "$(git -C "$root/current" log -1 --format=%s)" == C
  if [[ $(applied) != a || $(ls -l "$root") != "$left" ]]; then kept=broken; fi
  # With the update resolved, the same blocks release M2.
  sync || true
  must test "$(running) $(link pending)" == 'R1 none'
  apply_and_record
  operator approve-migration "$F" "$T" >block.log 2>&1 || kept=broken
  if [[ $(running) != M2 ]]; then kept=broken; fi
  law unfinished-update "$kept" "running $(running) on $(applied)"
}

# An update starts while a record block waits for its answers, and is killed halfway. The block must
# look again once it has them, and refuse beside a run.
record_after_wait() {
  offer_change
  local kept=kept at
  for at in approve-migration approve-contract; do
    if printf '%s\n' "$F" "$T" | flock "$root/sync.lock" bash "$rollout/$at.sh" >block.log 2>&1; then kept=broken; fi
    grep -q 'An update is running' block.log || kept=broken
    if {
      sleep 0.5
      ln -s "$R1" "$root/pending"
      printf '%s\n' "$F" "$T"
    } | bash "$rollout/$at.sh" >block.log 2>&1; then kept=broken; fi
    grep -q 'Resolve the interrupted update first' block.log || kept=broken
    must rm "$root/pending"
  done
  if [[ $(has migration-checked) == yes || $(has contract-checked) == yes ]]; then kept=broken; fi
  law record-after-wait "$kept" "database recorded: $(has migration-checked)"
}

unsafe_rollback() {
  local kept=kept id
  must test "$(running) $(link previous)" == "R1 R0"
  record "$F" "$F"
  TIMER_ACTIVE=active operator rollback >block.log 2>&1 && kept=broken
  grep -q 'Pause lcb-dev-sync.timer' block.log || kept=broken
  echo changed >>"$R0/src/endpoint.ts"
  operator rollback >block.log 2>&1 && kept=broken
  git -C "$R0" restore src/endpoint.ts
  id=$(cat "$R0/.next/BUILD_ID")
  echo different >"$R0/.next/BUILD_ID"
  operator rollback >block.log 2>&1 && kept=broken
  echo "$id" >"$R0/.next/BUILD_ID"
  echo "$R0" >running
  operator rollback >block.log 2>&1 && kept=broken
  echo "$R1" >running
  if [[ $(link current) != R1 || $(link previous) != R0 || $(has migration-checked) != yes ]]; then kept=broken; fi
  operator rollback >block.log 2>&1 || kept=broken
  if [[ $(running) != R0 || $(link previous) != R1 || $(has migration-checked) != no ]]; then kept=broken; fi
  law unsafe-rollback "$kept" "running $(running), previous $(link previous)"
}

# Two commands of the rollback follow each other, and a run could start between them.
rollback_beside_run() {
  backend M2
  mv bin/bun bin/bun.real
  cat >bin/bun <<'SH'
#!/bin/sh
echo "$(bash "$HOME/rollback" 9>&- 2>&1 && echo 'rolled back')" >"$HOME/rollback.log"
exec "$HOME/bin/bun.real" "$@"
SH
  chmod +x bin/bun
  # Without its look at the links, only the lock can stop it.
  grep -v 'test ! -L' "$rollout/rollback.sh" >rollback
  local kept=kept
  sync || kept=broken
  must test -s rollback.log
  if [[ $(cat rollback.log) != 'An update is running' ]]; then kept=broken; fi
  if [[ $(running) != M2 || $(link previous) != R1 ]]; then kept=broken; fi
  law rollback-beside-run "$kept" "$(cat rollback.log), running $(running)"
}

# The updater is killed once M2 is live, before it takes its hold off. Then M2 breaks, and M3 is
# the fix.
broken_on_hold() {
  backend M2
  killed_after_mv -Tf verified.next verified
  must test "$(running) $(link pending) $(held)" == 'M2 none M2'
  sed -i '1a [ "$(cat src/endpoint.ts)" != M2 ] || exit 1' bin/check.sh
  backend M3
  local status=0 kept=kept
  sync || status=$?
  if [[ $status != 0 || $(running) != M3 || $(held) != none ]]; then kept=broken; fi
  law broken-on-hold "$kept" "exit $status, running $(running), held $(held)"
}

# Something left in the folder can't undo a release that has passed its live check.
folder_as_record() {
  mkdir "$root/migration-checked"
  backend M2
  sync || true
  local kept=broken
  if [[ $(running) == M2 && $(held) == none && $(has migration-checked) == no ]]; then kept=kept; fi
  law folder-as-record "$kept" "running $(running), held $(held)"
}

for case in "$@"; do
  restore start
  "${case//-/_}"
done
exit "$broken"
