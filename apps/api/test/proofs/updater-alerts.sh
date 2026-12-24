#!/usr/bin/env bash
# Disturbs the real deploy/dev/sync.sh once at each point of one run, then checks what it left.
#   updater-alerts.sh <way> <first point> <last point>
#   updater-alerts.sh <way> <how a command begins>, for the point right after it, or for a fault in it
# Ways to disturb it, and what a point is:
#   KILL, TERM         the signal reaches the whole group before the point-th shell command
#   history            the database loses the release's migration before that command
#   rollback           the guide's manual rollback runs, whole, before that command
#   fault-1, fault-75  the point-th program it starts ends with that status and does nothing
#   offer              nothing: the release also changes the updater, and each point is one of the
#                      nine states of its contract and database (the same, changed, recorded)
# The run releases M2, which changes the contract and the database and has both records. KILL,
# rollback and the faults take another run after a hyphen:
#   moved     the same release, and main gains a web file before the next run
#   web       main only moved by a web file, so nothing is built
#   held      a failed release is on hold and M2 comes after it
#   recheck   the running build has no receipt, so it is checked in place
#   recovery  a run was killed after its switch, before its live check
# Prints "broken <law> ..." for each point that breaks one, then "checked <points>". Points past
# the end of the run aren't counted.
set -euo pipefail
way=${1%%-*} first=$2 last=${3:-0} run=release
export COUNT DISTURB POINT STATUS=${1#fault-} AT=
STATUS=${STATUS%%-*}
case $1 in *-web | *-held | *-recheck | *-recovery | *-moved) run=${1##*-} ;; esac
if [[ $first == *[!0-9]* ]]; then AT=$first first=0; fi
# shellcheck source=../updater-sandbox.sh disable=SC1091
source "$(dirname "$0")/../updater-sandbox.sh"
COUNT=$sandbox.count
touch search-on

broken() { echo "broken $1 at $POINT: $(cat "$COUNT.at"), then: $2"; }

if [[ $way == offer ]]; then
  ln -sf "$repo/deploy/dev/guard.sh" "$root/guard.sh"
  cp "$repo"/deploy/dev/{sync,tell,check}.sh "$repo"/deploy/dev/{check.mjs,lcb-dev-sync.service,lcb-dev-sync.timer} api/deploy/dev/
  keep ready
  for ((POINT = first; POINT <= last; POINT++)); do
    restore ready
    contract=$(((POINT - 1) / 3)) database=$(((POINT - 1) % 3))
    was=$(git -C api rev-parse HEAD:docs/api/contract.ts)
    if ((contract)); then echo changed >api/docs/api/contract.ts; fi
    if ((database)); then migration 20260201000000_b; fi
    backend M2
    if ((contract == 2)); then echo "$was $(git -C api rev-parse HEAD:docs/api/contract.ts)" >"$root/contract-checked"; fi
    if ((database == 2)); then record "$F" "$(tree)"; fi
    echo "contract $contract database $database" >"$COUNT.at"
    status=0
    sync || status=$?
    if [[ $status != 75 || ! -d $root/updater-pending || $(running) != R1 ]] || ! grep -q '^Queued updater' log; then
      broken 'a new updater is queued whatever else is on hold' "$status $(tail -1 log)"
    fi
  done
  echo "checked $((last - first + 1))"
  exit 0
fi

case $run in
  recheck) rm "$root/verified" ;;
  web)
    mkdir -p api/apps/web/app
    echo page >api/apps/web/app/page.tsx
    commit M2
    ;;
  held)
    backend M1
    git -C api rev-parse HEAD >"$root/failed"
    backend M2
    ;;
  *)
    from=$(git -C api rev-parse HEAD:docs/api/contract.ts)
    echo changed >api/docs/api/contract.ts
    migration 20260201000000_b
    backend M2
    cp history history.old
    db_migrate >/dev/null
    record "$F" "$(tree)"
    echo "$from $(git -C api rev-parse HEAD:docs/api/contract.ts)" >"$root/contract-checked"
    ;;
esac
old=$(applied)
block 'Manual rollback' >rollback

# Bash reads this first in every script, but only sync.sh and its subshells count commands.
cat >each-command <<'SH'
if [[ $0 == *bin/sync.sh && -n ${COUNT:-} ]]; then
  last=
  before() {
    local at
    read -r at <"$COUNT"
    echo $((at + 1)) >"$COUNT"
    if ((at + 1 == POINT)) || [[ -n $AT && $last == "$AT"* ]]; then
      echo "${1%%$'\n'*}" >"$COUNT.at"
      eval "$DISTURB"
    fi
    last=$1
  }
  set -T
  trap 'before "$BASH_COMMAND"' DEBUG
fi
SH
mkdir fault
cat >fault/shim <<'SH'
#!/bin/bash
name=${0##*/}
PATH=${PATH#*:}
if [[ $(tr '\0' ' ' </proc/$PPID/cmdline 2>/dev/null) == *bin/sync.sh* ]]; then
  exec 7>>"$COUNT.lock"
  /usr/bin/flock 7
  read -r at <"$COUNT"
  echo $((at + 1)) >"$COUNT"
  exec 7>&-
  if ((at + 1 == POINT)) || [[ -n $AT && "$name $*" == "$AT"* ]]; then
    echo "$name ${*//$'\n'/ }" >"$COUNT.at"
    exit "$STATUS"
  fi
fi
exec "$name" "$@"
SH
chmod +x fault/shim
for tool in bun cat cmp curl cut dirname env flock gh git grep jq ln mkdir mktemp mv node readlink realpath rm systemctl timeout touch; do
  ln -s shim "fault/$tool"
done

disturbed() {
  local status=0
  echo 0 >"$COUNT"
  rm -f "$COUNT.at"
  if [[ $way == fault ]]; then
    PATH="$HOME/fault:$PATH" bin/sync.sh >log 2>&1 || status=$?
  else
    BASH_ENV=$HOME/each-command setsid -w bash -c 'exec bin/sync.sh' >log 2>&1 || status=$?
  fi
  echo "$status"
}
state() {
  echo "current=$(name "$(realpath -e "$root/current")") previous=$(link previous) pending=$(link pending)" \
    "running=$(running) held=$(held) records=$(has contract-checked)/$(has migration-checked) applied=$(applied)"
}
# Whether every release that a link names is whole. A killed switch or cleanup must not cost one.
linked() {
  local link app
  for link in current previous pending; do
    [[ -L $root/$link ]] || continue
    app=$(readlink "$root/$link")
    [[ -s $app/.next/BUILD_ID && -s $app/.next/lcb-dev-build ]] &&
      git -C "$app" diff --quiet HEAD 2>/dev/null || return 1
  done
}
# What a run that reports success may leave: M2 released, or R1 kept where nothing is released.
complete() {
  local rest="held=none records=no/no applied=$old"
  [[ $1 == "current=M2 previous=R1 pending=none running=M2 $rest" ]] ||
    [[ $run == @(web|recheck) && $1 == "current=R1 previous=R0 pending=none running=R1 $rest" ]]
}

if [[ $run == recovery ]]; then
  # The services then start from current, as after a reboot.
  way=KILL POINT=0 AT='systemctl --user restart' DISTURB='kill -s KILL 0' disturbed >/dev/null
  must test -L "$root/pending"
  realpath -e "$root/current" >running
fi
keep ready

checked=0
for ((POINT = first; POINT <= last; POINT++)); do
  restore ready
  case $way in
    KILL | TERM) DISTURB="kill -s $way 0" ;;
    history) DISTURB='cp "$HOME/history.old" "$HOME/history"' ;;
    rollback) DISTURB='(cd "$HOME" && env -u BASH_ENV -u COUNT bash "$HOME/rollback" >"$HOME/rollback.log" 2>&1 9>&-) || true' ;;
  esac
  status=$(disturbed)
  [[ -f $COUNT.at ]] || break
  checked=$((checked + 1))
  left=$(state)
  if ! linked; then broken 'a release that a link names stays whole' "$left"; fi
  if [[ $left == 'current=M2 '*' pending=none '*records=*yes* ]]; then
    broken 'a finished switch uses up its records' "$left"
  fi
  if [[ $status == 75 ]] && ! grep -q '^Dev update deferred: ' log; then
    broken 'a failed command never ends the run with 75' "$left"
  fi
  case $way in
    history)
      # updater-cases.sh covers a change during the last question about CI (moved-history).
      if ! grep -q '^Migrations: OK' log && [[ $left != 'current=R1 '*records=yes/yes* ]]; then
        broken 'a release without its migrations is refused and keeps its records' "$left"
      fi
      ;;
    rollback)
      if [[ $left != *"current=$(running) "* ]]; then broken 'the links name the running build' "$left"; fi
      ;;
    fault)
      # Three ask a question that the failure answers with no: is the search daemon on, does the
      # receipt name this build, is there an older previous. The commit a hold names is fetched when
      # it isn't there. A failed refresh of the search daemon is tried again after the switch.
      case $status,$(cat "$COUNT.at") in
        0,'systemctl --user is-enabled'* | 0,'cmp -s - verified' | 0,'readlink previous') ;;
        0,git*' cat-file -e '* | 0,timeout*/search.sh) ;;
        0,*) broken 'a failed program stops the run' "$left" ;;
      esac
      if [[ $status == 0 ]] && ! complete "$left"; then broken 'a run that reports success is complete' "$left"; fi
      ;;
  esac
  if [[ $way != @(KILL|TERM|fault) ]]; then continue; fi

  # A killed service starts from current again.
  if [[ $way != fault ]]; then realpath -e "$root/current" >running; fi
  if [[ $run == moved ]]; then
    mkdir -p api/apps/web/app
    echo page >api/apps/web/app/page.tsx
    commit W
  fi
  sync || true
  next=$(state)
  if [[ $next != *'pending=none'* || $next != *"current=$(running) "* || -L $root/staged ]]; then
    broken 'the next run recovers, whatever the history says' "$left, then $next"
  fi
  on_disk=$(cd "$root" && echo release.????????)
  named=$(for link in current previous; do readlink "$root/$link" | grep -o 'release\.[^/]*'; done | sort -u | xargs)
  if ! linked || [[ $on_disk != "$named" ]]; then
    broken 'the next run leaves the two linked releases and no other' "$next: $on_disk, not $named"
  fi
  if [[ $next == *"running=$(running) held=$(running) "* ]]; then
    broken 'the release that is running is not on hold' "$left, then $next"
  fi
  if [[ $next != 'current=R1 '* && $next == *records=*yes* ]]; then broken 'a finished switch uses up its records' "$next"; fi
  if [[ $run == recovery && $next != 'current=R1 '* ]]; then
    broken 'an unfinished switch goes back to the old build' "$left, then $next"
  fi
  if [[ $run != @(web|recheck) && $next == 'current=R1 '* && $next != *'held=M2'* ]]; then
    broken 'the old build comes back only with a hold' "$left, then $next"
  fi
done
echo "checked $checked"
