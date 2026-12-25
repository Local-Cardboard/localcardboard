#!/usr/bin/env bash
# Waits for one or more background PIDs to exit without blind sleep loops.
#
#   tools/wait-pid.sh [--timeout <seconds>] [--any] [--log <path>] [--tail <lines>] [--quiet] <pid> [pid...]
#
# Uses Linux pidfd_open + poll (zero polling, immediate wakeup even for non-child or unreaped
# zombie processes), falling back to short-interval checks when pidfd_open is unavailable.
# Exit codes: 0 when done, 124 on --timeout, 2 on bad arguments, 1 on error.
set -euo pipefail

usage() {
  cat <<'EOF'
usage: tools/wait-pid.sh [--timeout <seconds>] [--any] [--log <path>] [--tail <lines>] [--quiet] <pid> [pid...]

Options:
  --timeout <seconds>  Stop waiting after <seconds> (exit 124)
  --any                Return as soon as any PID exits (default: wait for all)
  --log <path>         Tail this log file when finished or timed out (repeatable)
  --tail <lines>       Lines to print from each --log file (default: 20)
  -q, --quiet          Suppress wait-pid status lines on stdout
  -h, --help           Show this help
EOF
}

die_usage() {
  echo "wait-pid: $1" >&2
  exit 2
}

timeout_sec=""
mode="all"
quiet=0
tail_lines=20
logs=()
pids=()

while [ $# -gt 0 ]; do
  case "$1" in
    -h|--help)
      usage
      exit 0
      ;;
    --any)
      mode="any"
      shift
      ;;
    -q|--quiet)
      quiet=1
      shift
      ;;
    --timeout)
      [ $# -ge 2 ] || die_usage "--timeout requires a value"
      timeout_sec="$2"
      shift 2
      ;;
    --timeout=*)
      timeout_sec="${1#--timeout=}"
      shift
      ;;
    --log)
      [ $# -ge 2 ] || die_usage "--log requires a path"
      logs+=("$2")
      shift 2
      ;;
    --log=*)
      logs+=("${1#--log=}")
      shift
      ;;
    --tail)
      [ $# -ge 2 ] || die_usage "--tail requires a line count"
      tail_lines="$2"
      shift 2
      ;;
    --tail=*)
      tail_lines="${1#--tail=}"
      shift
      ;;
    --)
      shift
      while [ $# -gt 0 ]; do
        pids+=("$1")
        shift
      done
      ;;
    -*)
      die_usage "unknown option: $1"
      ;;
    *)
      pids+=("$1")
      shift
      ;;
  esac
done

[ ${#pids[@]} -gt 0 ] || die_usage "at least one PID is required"

for pid in "${pids[@]}"; do
  [[ "$pid" =~ ^[1-9][0-9]*$ ]] || die_usage "invalid PID: $pid"
done

if [ -n "$timeout_sec" ]; then
  [[ "$timeout_sec" =~ ^([0-9]+(\.[0-9]+)?|\.[0-9]+)$ ]] || die_usage "invalid --timeout: $timeout_sec"
  awk -v t="$timeout_sec" 'BEGIN { exit !(t > 0) }' || die_usage "--timeout must be greater than 0, not $timeout_sec"
fi

[[ "$tail_lines" =~ ^[0-9]+$ ]] || die_usage "--tail must be a non-negative whole number, not $tail_lines"

print_logs() {
  [ ${#logs[@]} -gt 0 ] || return 0
  [ "$tail_lines" -gt 0 ] || return 0
  local path
  for path in "${logs[@]}"; do
    if [ -f "$path" ]; then
      printf '==> %s (last %d lines) <==\n' "$path" "$tail_lines"
      tail -n "$tail_lines" -- "$path"
    else
      printf '==> %s (missing) <==\n' "$path"
    fi
  done
}

# Event-driven wait on Linux via kernel pidfd_open + poll (no polling, handles zombies).
wait_with_pidfd() {
  python3 - "$mode" "$timeout_sec" "$quiet" "${pids[@]}" <<'PY'
import errno
import os
import select
import signal
import sys
import time

if not hasattr(os, "pidfd_open") or not hasattr(select, "poll"):
    sys.exit(125)

mode = sys.argv[1]
timeout_raw = sys.argv[2]
quiet = sys.argv[3] == "1"
raw_pids = [int(p) for p in sys.argv[4:]]

# Preserve order while deduplicating repeated PIDs.
pids = list(dict.fromkeys(raw_pids))
timeout_sec = float(timeout_raw) if timeout_raw else None
started = time.monotonic()
deadline = (started + timeout_sec) if timeout_sec is not None else None

def handle_signal(signum, _frame):
    sys.exit(128 + signum)

signal.signal(signal.SIGINT, handle_signal)
signal.signal(signal.SIGTERM, handle_signal)

poller = select.poll()
fd_to_pid = {}
already_exited = []

try:
    for pid in pids:
        try:
            fd = os.pidfd_open(pid, 0)
        except ProcessLookupError:
            already_exited.append(pid)
        except PermissionError:
            print(f"wait-pid: cannot inspect pid {pid} (permission denied)", file=sys.stderr)
            sys.exit(1)
        except OSError as exc:
            if exc.errno == errno.ENOSYS:
                sys.exit(125)
            print(f"wait-pid: pid {pid}: {exc.strerror or exc}", file=sys.stderr)
            sys.exit(1)
        else:
            fd_to_pid[fd] = pid
            poller.register(fd, select.POLLIN)

    for pid in already_exited:
        if not quiet:
            print(f"wait-pid: pid {pid} already-exited (0.00s)", flush=True)

    if mode == "any" and already_exited:
        sys.exit(0)

    while fd_to_pid:
        if deadline is not None:
            remaining_ms = max(0.0, (deadline - time.monotonic()) * 1000.0)
            if remaining_ms == 0.0:
                still = ", ".join(str(p) for p in fd_to_pid.values())
                elapsed = time.monotonic() - started
                print(
                    f"wait-pid: timed out after {elapsed:.2f}s; still running: {still}",
                    file=sys.stderr,
                )
                sys.exit(124)
            events = poller.poll(remaining_ms)
        else:
            events = poller.poll()

        if not events:
            still = ", ".join(str(p) for p in fd_to_pid.values())
            elapsed = time.monotonic() - started
            print(
                f"wait-pid: timed out after {elapsed:.2f}s; still running: {still}",
                file=sys.stderr,
            )
            sys.exit(124)

        now = time.monotonic() - started
        exited_any = False
        for fd, _mask in events:
            pid = fd_to_pid.pop(fd, None)
            if pid is None:
                continue
            poller.unregister(fd)
            os.close(fd)
            exited_any = True
            if not quiet:
                print(f"wait-pid: pid {pid} exited ({now:.2f}s)", flush=True)

        if mode == "any" and exited_any:
            sys.exit(0)

    sys.exit(0)
finally:
    for fd in list(fd_to_pid):
        try:
            poller.unregister(fd)
        except Exception:
            pass
        try:
            os.close(fd)
        except OSError:
            pass
PY
}

# Portable fallback when pidfd_open is unavailable (e.g. macOS or older kernels).
is_running() {
  local pid=$1
  kill -0 "$pid" 2>/dev/null || return 1
  local stat
  stat=$(ps -o stat= -p "$pid" 2>/dev/null | tr -d '[:space:]') || return 1
  [ -n "$stat" ] || return 1
  [[ "$stat" != Z* ]]
}

wait_fallback() {
  local started_ms now_ms deadline_ms=""
  started_ms=$(node -e 'process.stdout.write(String(Date.now()))' 2>/dev/null || date +%s000)
  if [ -n "$timeout_sec" ]; then
    deadline_ms=$(awk -v s="$started_ms" -v t="$timeout_sec" 'BEGIN { printf "%.0f", s + t * 1000 }')
  fi

  local pending=()
  local seen=" "
  local pid
  for pid in "${pids[@]}"; do
    case "$seen" in
      *" $pid "*) continue ;;
    esac
    seen="${seen}${pid} "
    if is_running "$pid"; then
      pending+=("$pid")
    else
      if [ "$quiet" = 0 ]; then
        echo "wait-pid: pid $pid already-exited (0.00s)"
      fi
      if [ "$mode" = "any" ]; then
        return 0
      fi
    fi
  done

  # Use GNU tail --pid with short interval for a single PID without timeout.
  if [ "${#pending[@]}" -eq 1 ] && [ -z "$timeout_sec" ] && grep -q GNU <<< "$(tail --version 2>/dev/null || true)"; then
    pid="${pending[0]}"
    tail --pid="$pid" -s 0.05 -f /dev/null 2>/dev/null || true
    now_ms=$(node -e 'process.stdout.write(String(Date.now()))' 2>/dev/null || date +%s000)
    if [ "$quiet" = 0 ]; then
      awk -v d="$((now_ms - started_ms))" -v p="$pid" 'BEGIN { printf "wait-pid: pid %s exited (%.2fs)\n", p, d/1000 }'
    fi
    return 0
  fi

  while [ "${#pending[@]}" -gt 0 ]; do
    local next=()
    local exited_any=0
    now_ms=$(node -e 'process.stdout.write(String(Date.now()))' 2>/dev/null || date +%s000)
    for pid in "${pending[@]}"; do
      if is_running "$pid"; then
        next+=("$pid")
      else
        exited_any=1
        if [ "$quiet" = 0 ]; then
          awk -v d="$((now_ms - started_ms))" -v p="$pid" 'BEGIN { printf "wait-pid: pid %s exited (%.2fs)\n", p, d/1000 }'
        fi
      fi
    done
    pending=("${next[@]}")
    if [ "$mode" = "any" ] && [ "$exited_any" = 1 ]; then
      return 0
    fi
    [ "${#pending[@]}" -gt 0 ] || return 0
    if [ -n "$deadline_ms" ] && [ "$now_ms" -ge "$deadline_ms" ]; then
      local still
      still=$(IFS=", "; echo "${pending[*]}")
      awk -v d="$((now_ms - started_ms))" -v s="$still" \
        'BEGIN { printf "wait-pid: timed out after %.2fs; still running: %s\n", d/1000, s }' >&2
      return 124
    fi
    sleep 0.05
  done
  return 0
}

status=0
if command -v python3 >/dev/null 2>&1; then
  wait_with_pidfd || status=$?
  if [ "$status" -eq 125 ]; then
    status=0
    wait_fallback || status=$?
  fi
else
  wait_fallback || status=$?
fi

print_logs
exit "$status"
