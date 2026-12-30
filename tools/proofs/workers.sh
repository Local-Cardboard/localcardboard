# shellcheck shell=bash
# Both proof runners launch each worker in its own process group and record its PID
# in active_pids. Keep that slot occupied until the whole group has been cleaned up.
declare -A active_pids=()
declare -A worker_rc=()
kill_pgroup() {
  local pgid=$1 i=0
  kill -0 -- "-$pgid" 2>/dev/null || return 0
  kill -TERM -- "-$pgid" 2>/dev/null || true
  while kill -0 -- "-$pgid" 2>/dev/null && [ "$i" -lt 40 ]; do
    sleep 0.05
    i=$((i + 1))
  done
  if kill -0 -- "-$pgid" 2>/dev/null; then
    kill -KILL -- "-$pgid" 2>/dev/null || true
    i=0
    while kill -0 -- "-$pgid" 2>/dev/null && [ "$i" -lt 40 ]; do
      sleep 0.05
      i=$((i + 1))
    done
  fi
}
# shellcheck disable=SC2329 # Invoked via EXIT trap.
cleanup() {
  local pid
  for pid in "${!active_pids[@]}"; do
    kill -TERM -- "-$pid" 2>/dev/null || true
    pkill -P "$pid" 2>/dev/null || true
    kill "$pid" 2>/dev/null || true
  done
  for pid in "${!active_pids[@]}"; do
    kill_pgroup "$pid"
  done
  wait 2>/dev/null || true
  rm -rf "${work:?}"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

reap_one() {
  local done_pid pid rc=0
  if ((BASH_VERSINFO[0] > 5 || (BASH_VERSINFO[0] == 5 && BASH_VERSINFO[1] >= 1))); then
    wait -n -p done_pid "${!active_pids[@]}" 2>/dev/null || rc=$?
  else
    wait -n 2>/dev/null || true
  fi

  # Bash can already have reported every finished job. Then wait -n returns 127
  # and leaves the -p variable unset, but wait by PID still has the exit status.
  # Older Bash lacks -p, so use the same path to find a finished worker there.
  # A wrapped wait on Bash 5.2 can unset the local -p variable and expose a
  # previous value. Only accept a tracked PID and keep the fallback PID separate.
  if [[ -n ${done_pid:-} && -n ${active_pids[$done_pid]:-} ]]; then
    pid=$done_pid
  else
    for pid in "${!active_pids[@]}"; do
      kill -0 "$pid" 2>/dev/null || break
    done
    rc=0
    wait "$pid" 2>/dev/null || rc=$?
  fi
  # shellcheck disable=SC2034 # Both callers read the status when printing results in order.
  worker_rc["$pid"]=$rc
  kill_pgroup "$pid"
  unset "active_pids[$pid]"
}

throttle() {
  local max=$1
  while [ "${#active_pids[@]}" -ge "$max" ]; do
    reap_one
  done
}

wait_all() {
  throttle 1
}
