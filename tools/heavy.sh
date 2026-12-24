#!/usr/bin/env bash
# Runs a heavy command once one of this machine's 2 slots is free, so agents working in many
# worktrees don't start more builds, proofs and benchmarks than the machine can hold.
#
#   tools/heavy.sh <command> [args...]
#
# Exits with the command's own status. Stopping this script stops the command, and the slot stays
# taken until the command ends. Only kill -9 frees the slot with the command still going. A
# command that is already in a slot starts at once, so heavy commands can call each other.
# Without flock (macOS has none) it runs the command straight away.
set -euo pipefail

[ $# -gt 0 ] || { echo "usage: tools/heavy.sh <command> [args...]" >&2; exit 2; }
if [ -n "${LCB_HEAVY_SLOT:-}" ] || ! command -v flock >/dev/null; then exec "$@"; fi

# Under /tmp, not TMPDIR: a session with a TMPDIR of its own would wait in a queue apart.
slots=${LCB_HEAVY_LOCKS:-/tmp/localcardboard-heavy}
waiting=0
while :; do
  for slot in 1 2; do
    exec 9>"$slots-$slot.lock"
    if flock -n 9; then
      # The command doesn't inherit the lock, so a server it leaves running can't hold the slot.
      # It runs in the background because bash holds a signal back until a foreground one ends.
      LCB_HEAVY_SLOT=$slot "$@" <&0 9>&- &
      command=$!
      trap 'kill "$command" 2>/dev/null || :' HUP INT TERM
      # A signal cuts wait short, so wait again until the command is gone.
      while :; do
        status=0
        wait "$command" || status=$?
        kill -0 "$command" 2>/dev/null || exit "$status"
      done
    fi
  done
  if [ "$waiting" = 0 ]; then echo "Waiting for one of 2 heavy slots ($slots-*.lock)" >&2; fi
  waiting=1
  sleep 2
done
