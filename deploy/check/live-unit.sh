#!/bin/bash
# Start a copy of a live service in the rehearsal box, on this checkout and as the rehearsal user.
# Lines on standard input are added to its [Service] section and win over the live ones.
#   live-unit.sh <unit in deploy/live> <name for the copy>
set -euo pipefail
[[ $EUID == 0 && -f /run/.containerenv && $(hostname) == box ]] || { echo 'live-unit: run as root in the rehearsal box' >&2; exit 1; }
[[ $# == 2 && -f /checkout/deploy/live/$1.service ]] || { echo 'Usage: live-unit.sh <live unit> <copy name>' >&2; exit 1; }
copy=/run/systemd/system/$2.service
install -D -m 644 "/checkout/deploy/live/$1.service" "$copy"
install -d "$copy.d"
{
  echo '[Service]'
  echo 'User=rehearsal'
  echo 'WorkingDirectory=/checkout/apps/api'
  # These belong to the live copy: its secrets, and the folders its search daemon owns.
  printf '%s=\n' EnvironmentFile RuntimeDirectory StateDirectory
  cat
} >"$copy.d/rehearsal.conf"
systemctl daemon-reload
systemctl restart "$2"
