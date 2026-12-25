#!/usr/bin/env bash
# Runs a heavy command once one of this machine's slots is free, so agents working in many
# worktrees don't start more builds, proofs and benchmarks than the machine can hold.
#
#   tools/heavy.sh <command> [args...]
#
# There are 2 slots. A bigger machine can set LCB_HEAVY_SLOTS for every session on it.
# Exits with the command's own status. Stopping this script stops the command and everything it
# started, and the slot stays taken until they end. Only kill -9 frees the slot with the command
# still going. A command that is already in a slot starts at once, so heavy commands can call
# each other. Without setsid and flock (macOS has neither) it runs the command straight away.
set -euo pipefail

[ $# -gt 0 ] || { echo "usage: tools/heavy.sh <command> [args...]" >&2; exit 2; }
if [ -n "${LCB_HEAVY_SLOT:-}" ] || ! command -v setsid >/dev/null; then exec "$@"; fi

# Under /tmp, not TMPDIR: a session with a TMPDIR of its own would wait in a queue apart.
slots=${LCB_HEAVY_LOCKS:-/tmp/localcardboard-heavy}
count=${LCB_HEAVY_SLOTS:-2}
[[ $count =~ ^[1-9][0-9]?$ ]] || { echo "LCB_HEAVY_SLOTS must be a whole number from 1 to 99, not $count" >&2; exit 2; }
waiting=0
while :; do
  for ((slot = 1; slot <= count; slot++)); do
    exec 9>"$slots-$slot.lock"
    if flock -n 9; then
      # The command doesn't inherit the lock, so a server it leaves running can't hold the slot.
      # It gets a process group of its own, because stopping only a shell script would leave the
      # build or proof that the script started running.
      stopped=
      trap 'stopped=1; [ -n "${!-}" ] || exit 143; kill -- "-$!" 2>/dev/null || kill "$!" 2>/dev/null || :' HUP INT TERM
      LCB_HEAVY_SLOT=$slot setsid "$@" <&0 9>&- &
      status=0
      wait "$!" || status=$?
      if [ -n "$stopped" ]; then
        # The signal cut wait short, so the command's own status is still to come.
        while kill -0 -- "-$!" 2>/dev/null; do sleep 0.1; done
        status=0
        wait "$!" || status=$?
      fi
      exit "$status"
    fi
  done
  if [ "$waiting" = 0 ]; then echo "Waiting for one of $count heavy slots ($slots-*.lock)" >&2; fi
  waiting=1
  sleep 2
done
