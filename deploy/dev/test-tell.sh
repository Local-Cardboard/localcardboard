#!/usr/bin/env bash
# The alert after an hour of failed dev updates, with stand-ins for the journal, Git and GitHub.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd -P)
sandbox=$(mktemp -d)
trap 'rm -rf -- "$sandbox"' EXIT
export HOME="$sandbox" PATH="$sandbox/bin:$PATH"
root="$HOME/.local/share/localcardboard/dev"
api=$(printf '1%.0s' {1..40})
served=$(printf '2%.0s' {1..40})
mkdir -p "$root/current/.next" "$HOME/bin"
cp "$here/tell.sh" "$HOME/bin/"
echo "built $served hash" >"$root/current/.next/lcb-dev-build"
cd "$HOME"

# Only this run's lines of this unit, as the real query returns them.
cat >bin/journalctl <<'SH'
#!/bin/bash
if [[ $* == *_SYSTEMD_INVOCATION_ID=path ]]; then
  echo "Dev update stopped: a unit is not running from $HOME/release.X/api"
fi
[[ $* == "--user -u lcb-dev-sync.service -o cat _SYSTEMD_INVOCATION_ID=this" ]] || exit 0
echo 'Checking API fixture'
echo 'Dev update stopped: main moved during checks'
echo 'Dev update stopped: contract changes need a compatibility check'
SH
cat >bin/git <<SH
#!/bin/bash
[[ ! -f \$HOME/git-fails ]] || exit 1
[[ \$* == "ls-remote --exit-code https://github.com/Local-Cardboard/localcardboard.git refs/heads/main" ]] && printf '%s\trefs/heads/main\n' $api
SH
cat >bin/gh <<'SH'
#!/bin/bash
[[ ! -f $HOME/gh-fails ]] || exit 1
printf '%s\n' "$@" -- >>"$HOME/sent"
SH
chmod +x bin/{journalctl,git,gh}
: >sent
sends() { grep -c '^--$' sent || true; }
tell() { SERVICE_RESULT=$1 EXIT_STATUS=1 INVOCATION_ID=${2:-this} bin/tell.sh; }
hour_old() { touch -d '61 minutes ago' "$root/failing"; }

# A fresh failure starts the streak and sends nothing.
tell exit-code
[[ -f $root/failing && ! -e $root/told && $(sends) == 0 ]]
touch -d '59 minutes ago' "$root/failing"
tell exit-code
[[ ! -e $root/told && $(sends) == 0 ]]
# An hour-old streak sends once, with this run's last stop line.
hour_old
since=$(date -u -r "$root/failing" +%FT%TZ)
tell exit-code
[[ -f $root/told && $(sends) == 1 ]]
expected=(workflow run dev-sync-alert.yml --repo Local-Cardboard/localcardboard --ref main
  -f 'reason=Dev update stopped: contract changes need a compatibility check'
  -f "since=$since" -f "api=$api" -f "served=$served" --)
[[ $(cat sent) == "$(printf '%s\n' "${expected[@]}")" ]]
# The next failed run sends nothing more.
tell exit-code
[[ $(sends) == 1 && $(date -u -r "$root/failing" +%FT%TZ) == "$since" ]]
# The workflow can fail after GitHub accepts it, so a streak sends again each day.
mkdir -p "$root/release/api/apps/api/.next"
mv "$root/current" "$root/old"
ln -sT "$root/release/api/apps/api" "$root/current"
nested=$(printf '3%.0s' {1..40})
echo "built $nested hash" >"$root/current/.next/lcb-dev-build"
touch -d '23 hours ago' "$root/told"
tell exit-code
[[ $(sends) == 1 ]]
touch -d '25 hours ago' "$root/told"
tell exit-code path
[[ $(sends) == 2 && $(grep '^reason=' sent | tail -1) == *'running from ~/release.X/api' ]]
[[ $(tail -2 sent | head -1) == "served=$nested" ]]
tell exit-code
[[ $(sends) == 2 ]]
# The home folder never leaves the machine.
if grep -qF "$HOME" sent; then exit 1; fi
# A success ends the streak.
tell success
[[ ! -e $root/failing && ! -e $root/told ]]

# A new streak alerts again. A failed send leaves told absent and retries on the next run.
tell timeout
hour_old
touch gh-fails
if tell exit-code; then exit 1; fi
[[ ! -e $root/told && $(sends) == 2 ]]
rm gh-fails
touch git-fails
mv "$root/current/.next/lcb-dev-build" build
tell timeout quiet
mv build "$root/current/.next/lcb-dev-build"
rm git-fails
[[ -f $root/told && $(sends) == 3 ]]
# A run with no stop line in the journal sends how it ended instead. A commit it cannot read is unknown.
[[ $(grep '^reason=' sent | tail -1) == 'reason=sync.sh ended as timeout with status 1' ]]
[[ $(tail -4 sent | head -1) == api=unknown && $(tail -2 sent | head -1) == served=unknown ]]

# A run stopped between its steps: told without failing belongs to an old streak.
rm "$root/failing"
tell exit-code
[[ -f $root/failing && ! -e $root/told && $(sends) == 3 ]]
echo 'Passed fresh, hour-old, repeated, daily, failed-send, cleared, renewed and interrupted streaks.'
