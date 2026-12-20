#!/usr/bin/env bash
# Runs after every run of lcb-dev-sync.service, as its ExecStopPost, and cannot change its result.
# The first failure starts the alert workflow, which files one Linear issue.
# The workflow can still fail after GitHub accepts it, so a lasting streak sends again each day.
# Every step can be repeated, so a run stopped at any line leaves the next one to finish.
set -euo pipefail
umask 077
cd "$HOME/.local/share/localcardboard/dev"
if [[ -f updater-pending/probe && ${UPDATER_FAILURE:-} != 1 ]]; then
  touch updater-pending/post
  exit 0
fi
age() { echo $(($(date +%s) - $(stat -c %Y "$1"))); }

# failing's time is when this streak of failures began. told's time is when its alert was last
# sent. told without failing belongs to an old streak, so failing goes first.
if [[ ${SERVICE_RESULT:-} == success ]]; then
  rm -f failing
  rm -f told
  exit 0
fi
# A deferred update (exit 75) neither starts nor clears a failure streak.
if [[ ${SERVICE_RESULT:-} == exit-code && ${EXIT_STATUS:-} == 75 ]]; then exit 0; fi
if [[ ! -e failing ]]; then
  rm -f told
  touch failing
fi
[[ ! -e told ]] || (($(age told) > 86400)) || exit 0

# Only the run's stop line leaves the machine, never the rest of the journal.
reason=$(journalctl --user -u lcb-dev-sync.service -o cat _SYSTEMD_INVOCATION_ID="${INVOCATION_ID:-}" |
  grep '^Dev update stopped:' | tail -1) || true
if [[ ${UPDATER_FAILURE:-} == 1 ]]; then
  reason='Dev update stopped: updater installation failed. Check lcb-dev-upgrade.service.'
fi
reason=${reason//"$HOME"/\~}
api=$(timeout 30 git ls-remote --exit-code https://github.com/Local-Cardboard/localcardboard.git \
  refs/heads/main | cut -f1) || true
read -r _ served _ 2>/dev/null <current/.next/lcb-dev-build || true
timeout 60 gh workflow run dev-sync-alert.yml --repo Local-Cardboard/localcardboard --ref main \
  -f reason="${reason:-sync.sh ended as ${SERVICE_RESULT:-unknown} with status ${EXIT_STATUS:-unknown}}" \
  -f since="$(date -u -r failing +%FT%TZ)" -f api="${api:-unknown}" -f served="${served:-unknown}"
# A failed send leaves told as it was, so the next failed run sends again.
touch told
