#!/usr/bin/env bash
# Runs after every run of lcb-dev-sync.service, as its ExecStopPost, and cannot change its result.
# After an hour of failed runs it starts the alert workflow once, which files one Linear issue.
# Every step can be repeated, so a run stopped at any line leaves the next one to finish.
set -euo pipefail
umask 077
cd "$HOME/.local/share/localcardboard/dev"

# failing's time is when this streak of failures began. told means its alert was sent.
if [[ ${SERVICE_RESULT:-} == success ]]; then
  rm -f told failing
  exit 0
fi
if [[ ! -e failing ]]; then
  rm -f told
  touch failing
fi
[[ ! -e told ]] && (($(date +%s) - $(stat -c %Y failing) > 3600)) || exit 0

# Only the run's stop line leaves the machine, never the rest of the journal.
reason=$(journalctl --user -u lcb-dev-sync.service -o cat _SYSTEMD_INVOCATION_ID="${INVOCATION_ID:-}" |
  grep '^Dev update stopped:' | tail -1) || true
api=$(git ls-remote --exit-code https://github.com/Local-Cardboard/localcardboard-api.git \
  refs/heads/main | cut -f1) || true
read -r _ served _ <current/.next/lcb-dev-build || true
gh workflow run dev-sync-alert.yml --repo Local-Cardboard/localcardboard-api --ref main \
  -f reason="${reason:-sync.sh exited with status ${EXIT_STATUS:-unknown}}" \
  -f since="$(date -u -r failing +%FT%TZ)" -f api="${api:-unknown}" -f served="${served:-unknown}"
# A failed send leaves told absent, so the next failed run sends again.
touch told
